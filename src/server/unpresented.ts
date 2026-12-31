// Deterministic presentation bookkeeping. Git is polled once a minute and rechecked before sending; reminders use
// office presence, never a model's judgement. Reminder history survives a service restart: what was said is in the
// nudge ledger (`presentation:<path>`, the shared 30-minute cooldown; `team-idle:<path>`, the whole-team latch),
// what an explanation is measured against stays here (reminded head, lead and message; the idle episode's cutoff).
import type { DatabaseSync } from "node:sqlite";
import type { OfficeNotice, WorldAgent, WorldState, WorldTeam } from "../shared/types.ts";
import { gitNonblocking, outsidePass, rethrowPending, runPass, settle } from "./gitcache.ts";
import { Nudges } from "./nudges.ts";
import { checkoutOf, git } from "./worktrees.ts";
import { withInboxPath } from "./inboxtext.ts";

// Compatibility for older storage callers; schema implementation belongs only to db.ts.
export { migrateUnpresented } from "./schema/legacy.ts";

export interface PresentedPoint { path: string; head: string }
/** A subfolder still means its whole worktree. Missing/deleted repositories do not break posting. */
export function presentedPoint(path: string | null): PresentedPoint | null {
  const checkout = path ? checkoutOf(path) : null;
  if (!checkout?.linked) return null;
  try { return { path: checkout.top, head: git(checkout.top, ["rev-parse", "HEAD"]) }; }
  catch { return null; }
}

/** Called inside submission's transaction, including revisions; the latest submission wins. */
export function recordPresented(db: DatabaseSync, itemId: string, point: PresentedPoint | null, advance = true): void {
  db.prepare("UPDATE items SET presented_head = ?, presented_path = ? WHERE id = ?").run(point?.head ?? null, point?.path ?? null, itemId);
  if (point && advance) db.prepare(`INSERT INTO unpresented_work (path, presented_head) VALUES (?, ?)
    ON CONFLICT(path) DO UPDATE SET presented_head = excluded.presented_head`).run(point.path, point.head);
}

type History = { presented_head: string | null; reminded_head: string | null; reminded_lead: string | null; reminded_message: number | null };
type Sample = { head: string; count: number; latest: string };
/** What the office's own records say a count is measured against. `asked` also holds the open items' heads: what a reminder depends on. */
type Facts = { presentedHead: string; fixes: string[]; presented: string; asked: string };
/** `readAt` (its git facts are no older), `doneAt` and `order` belong to the background reads: when it began, ended, and which began last. */
type Kept = { at: number; key: string; value: Sample | null; facts: Facts; readAt: number; doneAt: number; order: number };
type TeamIdleHistory = { members: string | null; message_after: number | null; head: string | null };
const MINUTE = 60_000;
/** Both reminders of one project share this cooldown. */
const COOLDOWN_MS = 30 * MINUTE;
/** The same on talk v2: one line naming the tools; what to do then is in the lead's brief. */
const WHOLE_TEAM_IDLE_V2 = "Your whole team has been idle for 5 minutes: present finished work (milestone), ask for what you need (decide), or tell the founder what happens next (say).";
const WHOLE_TEAM_IDLE = "Your whole team has been idle for 5 minutes. Present the work (inbox milestone, short --context and --fixed), or ask the founder for what you wait on (inbox decide, with options or an open question; until it answers keep working on whatever does not depend on it), or say what happens next (inbox say founder).";

export class Unpresented {
  private db: DatabaseSync;
  private samples = new Map<string, Kept>();
  /** Non-blocking office (gitcache.ts): the sample being read per project, and since when a reminder that is due wants a fresh one. */
  private reading = new Map<string, { since: number; asked: string }>();
  private wanted = new Map<string, number>();
  private reads = 0;
  /** A background read changed a count since the last tick: that tick has the office redrawn. */
  private recounted = false;
  private idle = new Map<string, { lead: string; since: number }>();
  private teamIdle = new Map<string, { members: string; since: number }>();
  private teamWorking = new Map<string, Map<string, { since: number; rearmed: boolean }>>();
  /** Said when what a tick keeps for the office (the counts it shows) changed. */
  private changed: () => void;
  private nudges: Nudges;
  constructor(db: DatabaseSync, changed: () => void = () => {}, nudges = new Nudges(db)) { this.db = db; this.changed = changed; this.nudges = nudges; }

  private history(path: string): History | undefined {
    return this.db.prepare("SELECT * FROM unpresented_work WHERE path = ?").get(path) as History | undefined;
  }

  count(path: string | null): number { return path ? this.samples.get(path)?.value?.count ?? 0 : 0; }

  /** The commits the team marked as the fix of a page comment: the comment shows them to the founder (markers.ts). */
  private fixes(teamId: string | undefined): string[] {
    return teamId === undefined ? [] : (this.db.prepare(`SELECT DISTINCT e.commit_sha FROM page_comment_entries e JOIN page_comments c ON c.id = e.comment_id
      WHERE c.team_id = ? AND e.kind = 'fix' AND e.commit_sha IS NOT NULL ORDER BY 1`).all(teamId) as Array<{ commit_sha: string }>).map((r) => r.commit_sha);
  }

  /** Whether a fix of the team's waits on its comment for the founder's verdict, as an open card would. */
  private fixWaits(teamId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM page_comments WHERE team_id = ? AND status = 'fixed' AND verification IS NULL LIMIT 1").get(teamId));
  }

  private facts(path: string, teamId: string | undefined): Facts {
    const presentedHead = this.history(path)?.presented_head ?? "";
    const fixes = this.fixes(teamId);
    const presented = [presentedHead, ...fixes].join(",");
    const open = (this.db.prepare(`SELECT DISTINCT presented_head AS head FROM items WHERE presented_path = ? AND presented_head IS NOT NULL
      AND state IN ('needs_attention', 'snoozed') ORDER BY 1`).all(path) as Array<{ head: string }>).map((r) => r.head);
    return { presentedHead, fixes, presented, asked: `${presented};${open.join(",")}` };
  }

  /**
   * The project's commits not shown yet, at most a minute old unless `force`. Null when there is nothing to count (no
   * worktree, or a git that fails). In the non-blocking office git is never run here: the sample is read in the background
   * (read), a plain one is the last one read, and a forced one only one read since it was first asked for, against the
   * presentations and open items as they are now. Undefined is "not read yet", which is never "no work".
   */
  sample(path: string, now: number, force = false, teamId?: string): Sample | null | undefined {
    const previous = this.samples.get(path);
    const facts = this.facts(path, teamId);
    const recent = previous !== undefined && now - previous.at < MINUTE && previous.facts.presented === facts.presented;
    if (gitNonblocking()) {
      if (!force) {
        if (!recent && this.reading.get(path)?.asked !== facts.asked) this.read(path, now, Date.now(), facts);
        return this.samples.get(path)?.value;
      }
      let since = this.wanted.get(path) ?? Date.now();
      if (previous && previous.readAt >= since) {
        if (previous.facts.asked === facts.asked && Date.now() - previous.doneAt < MINUTE) { this.wanted.delete(path); return previous.value; }
        since = Date.now(); // Something was presented or asked since that read, or it is old by now.
      }
      this.wanted.set(path, since);
      const busy = this.reading.get(path);
      if (!busy || busy.since < since || busy.asked !== facts.asked) this.read(path, now, since, facts);
      return undefined;
    }
    if (!force && recent) return previous.value;
    try {
      const measured = this.measure(path, facts);
      if (!measured) { this.samples.delete(path); return null; }
      this.samples.set(path, { at: now, ...measured, facts, readAt: 0, doneAt: 0, order: 0 });
      return measured.value;
    } catch { this.samples.delete(path); return null; }
  }

  /** Count HEAD minus both base and presented ancestry (not a linear timestamp comparison), and minus the fixes the team's
   * page comments show: those commits only, never what came before them, so other work stays counted. Merges that are left
   * with nothing but such fixes are no work of their own.
   * Include base, presented HEAD and fixes in the cache key: merges, a new presentation and a new fix clear it too. */
  private measure(path: string, { presentedHead, fixes, presented }: Facts): { key: string; value: Sample } | null {
    const checkout = checkoutOf(path);
    if (!checkout?.linked) return null;
    const head = git(path, ["rev-parse", "HEAD"]);
    const base = git(checkout.repoRoot, ["rev-parse", "HEAD"]);
    const key = `${head}:${base}:${presented}`;
    const previous = this.samples.get(path);
    if (previous?.value && previous.key === key) return { key, value: previous.value };
    // A pruned old presented commit must not prevent detecting new work after a rewrite.
    let known = false;
    if (presentedHead) { try { git(path, ["cat-file", "-e", `${presentedHead}^{commit}`]); known = true; } catch (err) { rethrowPending(err); } }
    const range = [head, "--not", base, ...(known ? [presentedHead] : [])];
    let count = Number(git(path, ["rev-list", "--count", ...range]));
    let latest = "";
    if (count && fixes.length) {
      const left = git(path, ["log", "--format=%H%x09%P%x09%h %s", ...range]).split("\n").map((line) => line.split("\t"))
        .filter(([sha]) => !fixes.some((fix) => sha!.startsWith(fix)));
      const work = left.some(([, parents]) => !parents!.includes(" ")) ? left : [];
      count = work.length;
      latest = work[0]?.slice(2).join("\t") ?? "";
    } else if (count) latest = git(path, ["log", "-1", "--format=%h %s", ...range]);
    return { key, value: { head, count, latest } };
  }

  /** Reads a sample in the background from git facts read since `since` (gitcache.ts). Until it is kept, the last one stands. */
  private read(path: string, now: number, since: number, facts: Facts): void {
    const order = ++this.reads;
    const entry = { since, asked: facts.asked };
    this.reading.set(path, entry);
    const attempt = () => outsidePass(() => runPass(() => this.measure(path, facts), { horizon: since, decide: true }));
    const keep = (pass: ReturnType<typeof attempt>): boolean => {
      if (pass.waits.length) return false;
      // One that began later may have ended first: an older HEAD after a newer one would look like new work.
      if ((this.samples.get(path)?.order ?? 0) > order) return true;
      const before = this.count(path);
      const measured = pass.value ?? null;
      this.samples.set(path, { at: now, key: measured?.key ?? "", value: measured?.value ?? null, facts, readAt: since, doneAt: Date.now(), order });
      if (this.count(path) !== before) { this.recounted = true; this.changed(); }
      return true;
    };
    const ended = () => { if (this.reading.get(path) === entry) this.reading.delete(path); };
    const first = attempt();
    if (keep(first)) ended();
    else void settle(`unpresented:${path}:${order}`, first.waits, () => attempt().waits, () => { keep(attempt()); }).finally(ended);
  }

  private lastMessage(): number {
    return Number((this.db.prepare("SELECT coalesce(max(rowid), 0) AS n FROM messages").get() as { n: number }).n);
  }

  private saidToFounder(lead: string | null, after: number): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM messages WHERE to_founder = 1 AND from_agent_id = ? AND rowid > ? LIMIT 1").get(lead, after));
  }

  private teamHistory(path: string): TeamIdleHistory | undefined {
    return this.db.prepare("SELECT * FROM whole_team_idle WHERE path = ?").get(path) as TeamIdleHistory | undefined;
  }

  /** Brief replies are not a new work episode: preserve both the durable latch and the
   * explanation cutoff through them. Prompts, crew changes and restarts alone do not rearm. */
  private wholeTeamReady(team: WorldTeam, path: string, members: WorldAgent[], now: number, head: string | null): boolean {
    let history = this.teamHistory(path);
    let working = this.teamWorking.get(path);
    if (!working) { working = new Map(); this.teamWorking.set(path, working); }
    const workers = new Set(members.filter((a) => a.status === "working").map((a) => a.id));
    for (const id of working.keys()) if (!workers.has(id)) working.delete(id);
    let realWork = false;
    for (const id of workers) {
      let stretch = working.get(id);
      if (!stretch) { stretch = { since: now, rearmed: false }; working.set(id, stretch); }
      // Two continuous observed minutes by the same member is longer than a one-line
      // reply; short turns cannot accumulate. A restart conservatively starts observation over.
      if (!stretch.rearmed && now - stretch.since >= 2 * MINUTE) {
        realWork = true;
        stretch.rearmed = true;
      }
    }
    realWork ||= head != null && history?.head != null && head !== history.head;
    if (!history || (head != null && head !== history.head)) {
      this.db.prepare(`INSERT INTO whole_team_idle (path, head) VALUES (?, ?)
        ON CONFLICT(path) DO UPDATE SET head = excluded.head`).run(path, head);
    }
    if (realWork) {
      this.db.prepare("UPDATE whole_team_idle SET members = NULL, message_after = NULL WHERE path = ?").run(path);
      this.nudges.resolve(`team-idle:${path}`, now);
    }
    const lead = members.find((a) => a.role === "lead");
    if (!lead || team.status === "blocked" || members.some((a) => !["idle", "done"].includes(a.status) || a.waitingOnYou)) {
      this.teamIdle.delete(path);
      return false;
    }
    const key = members.map((a) => `${a.id}:${a.role}`).sort().join(",");
    history = this.teamHistory(path);
    if (history?.members !== key) {
      this.db.prepare(`INSERT INTO whole_team_idle (path, members, message_after) VALUES (?, ?, ?)
        ON CONFLICT(path) DO UPDATE SET members = excluded.members, message_after = excluded.message_after`)
        .run(path, key, this.lastMessage());
      history = this.teamHistory(path)!;
    }
    let idle = this.teamIdle.get(path);
    if (idle?.members !== key) { idle = { members: key, since: now }; this.teamIdle.set(path, idle); }
    // A restart begins five fresh minutes of observation but retains the episode's response
    // cutoff and notification latch, so neither an explanation nor a reminder is forgotten.
    if (!this.nudges.due(`team-idle:${path}`, now) || now - idle.since < 5 * MINUTE || this.saidToFounder(lead.id, history!.message_after!) || this.fixWaits(team.id)) return false;
    const taskIds = new Set(members.flatMap((a) => a.taskIds));
    const open = this.db.prepare(`SELECT i.presented_path, i.task_id, t.cwd FROM items i JOIN tasks t ON t.id = i.task_id
      WHERE i.state IN ('needs_attention', 'snoozed')`).all() as Array<{ presented_path: string | null; task_id: string; cwd: string | null }>;
    // Captured project wins; legacy items without a point are matched by membership or cwd.
    return !open.some((i) => i.presented_path ? i.presented_path === path
      : taskIds.has(i.task_id) || i.cwd === path || i.cwd?.startsWith(`${path}/`));
  }

  /** Called by office reactions and the existing 30-second poll. Returns whether counts changed. */
  tick(state: WorldState, now: number, notice: (leadId: string, text: string, v2: OfficeNotice) => void): boolean {
    const changed = this.observe(state, now, notice);
    if (changed) this.changed();
    return changed;
  }

  private observe(state: WorldState, now: number, notice: (leadId: string, text: string, v2: OfficeNotice) => void): boolean {
    let changed = this.recounted;
    this.recounted = false;
    const active = new Set<string>();
    const due = new Set<string>();
    for (const team of state.teams) {
      if (team.standing || !team.path) continue;
      active.add(team.path);
      const before = this.count(team.path);
      let sample = this.sample(team.path, now, false, team.id);
      changed ||= before !== this.count(team.path);
      const members = state.agents.filter((a) => a.teamId === team.id);
      let wholeTeam = this.wholeTeamReady(team, team.path, members, now, sample?.head ?? null);
      const lead = members.find((a) => a.role === "lead");
      if (!lead || !["idle", "done"].includes(lead.status) || lead.waitingOnYou || team.status === "blocked") {
        this.idle.delete(team.path);
        continue;
      }
      let idle = this.idle.get(team.path);
      if (idle?.lead !== lead.id) { idle = { lead: lead.id, since: now }; this.idle.set(team.path, idle); }
      if ((!sample?.count && !wholeTeam) || now - idle.since < 5 * MINUTE) continue;
      const history = this.history(team.path);
      if (!this.nudges.due(`presentation:${team.path}`, now)) continue;
      const reasons: string[] = [];
      const v2: string[] = [];
      if (sample?.count || wholeTeam) {
        // Revalidate before sending: a decision or new commit may have appeared inside the
        // polling window. A whole-team reminder must include newly unpresented work too.
        due.add(team.path);
        const fresh = this.sample(team.path, now, true, team.id);
        // Not read yet: nothing is said or latched, and a later tick asks again.
        if (fresh === undefined) continue;
        changed ||= (sample?.count ?? 0) !== (fresh?.count ?? 0);
        sample = fresh;
        // Consume a HEAD change found by revalidation before latching this reminder;
        // otherwise the next cached poll would mistake it for work done after the reminder.
        wholeTeam = this.wholeTeamReady(team, team.path, members, now, sample?.head ?? null);
        if (wholeTeam) { reasons.push(WHOLE_TEAM_IDLE); v2.push(WHOLE_TEAM_IDLE_V2); }
        const openAtHead = sample && this.db.prepare(`SELECT 1 FROM items WHERE presented_path = ? AND presented_head = ?
          AND state IN ('needs_attention', 'snoozed') LIMIT 1`).get(team.path, sample.head);
        const explained = history?.reminded_head === sample?.head && history?.reminded_message != null
          && this.saidToFounder(history.reminded_lead, history.reminded_message);
        if (sample?.count && !openAtHead && !explained) {
          this.db.prepare(`INSERT INTO unpresented_work (path, reminded_head, reminded_lead, reminded_message) VALUES (?, ?, ?, ?)
            ON CONFLICT(path) DO UPDATE SET reminded_head = excluded.reminded_head,
            reminded_lead = excluded.reminded_lead, reminded_message = excluded.reminded_message`)
            .run(team.path, sample.head, lead.id, this.lastMessage());
          reasons.push(`Unpresented work: ${sample.count} ${sample.count === 1 ? "commit" : "commits"} since you last showed the founder (${sample.latest}). Show it now with inbox milestone (short --context and --fixed, then --screenshot, --page or --video), or say with inbox say founder why it is not ready.`);
          const commits = `${sample.count} ${sample.count === 1 ? "commit" : "commits"}`;
          v2.push(`${commits} since you last showed the founder (${sample.latest}): show ${sample.count === 1 ? "it" : "them"} (milestone), or tell the founder why ${sample.count === 1 ? "it is" : "they are"} not ready (say).`);
        }
      }
      // Set both guards before enqueueing: its broadcast may re-enter office reactions.
      if (wholeTeam) this.nudges.say(`team-idle:${team.path}`, { target: lead.id, stage: 1, at: now, cooldownMs: null });
      if (!reasons.length) continue;
      this.nudges.say(`presentation:${team.path}`, { target: lead.id, stage: 1, at: now, cooldownMs: COOLDOWN_MS });
      notice(lead.id, withInboxPath(reasons.join("\n\n")), { about: wholeTeam ? "team-idle" : "unpresented", text: v2.join(" ") });
    }
    for (const path of this.idle.keys()) if (!active.has(path)) this.idle.delete(path);
    // A reminder that is no longer due asks afresh when it is due again.
    for (const path of this.wanted.keys()) if (!due.has(path)) this.wanted.delete(path);
    for (const path of this.samples.keys()) if (!active.has(path)) this.samples.delete(path);
    for (const path of this.teamIdle.keys()) if (!active.has(path)) this.teamIdle.delete(path);
    for (const path of this.teamWorking.keys()) if (!active.has(path)) this.teamWorking.delete(path);
    return changed;
  }
}
