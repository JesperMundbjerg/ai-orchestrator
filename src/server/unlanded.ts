// Unlanded work: an agent that goes idle with changes in its worktree that are not committed, or
// commits the team's landing branch does not have (by patch: one replayed onto it, rebased or cherry-picked, has
// landed), is told once to land them; if nothing changes it
// is the lead's problem, and later the founder's. Deterministic like unpresented.ts: git and office
// presence only, no model; polled, sampled at most every few seconds, rechecked before anything is
// sent, and the history of what was said survives a service restart, so nothing is said twice.
//
//   idle N1 (15 min), state unlanded      -> the agent(s) idle there, once
//   same state, N2 (5 min) after that  -> the team's lead, once
//   same state, N3 (60 min) after that  -> the founder, once, in one line
// Each stage comes due as above, but a reminder is held back while it asks nothing of whoever would read it (20-23 Dec: 164
// in three days, 64 of them within 2 hours of the last one to the same agent): while an open pipeline run holds exactly this
// commit and waits for someone else (the agent and the lead, each judged on its own), and for the agent also within 2 hours
// of its last one, in any worktree. It is said once that is over, if the same state is still there. The founder is told
// nothing while a run holds this commit, whoever it waits for, and their hour starts again when it ends without landing.
//
// A state is the checkout's head plus a fingerprint of what is uncommitted. Any change to it, landing
// it or cleaning it, starts over. An agent seen working (or waiting on the founder, or being switched
// to another harness) restarts the idle clocks, but never repeats what was already said about the same
// state. The main checkout is not watched: only worktrees made beside it, which is where agents work.
//
// An agent, or the lead of the team whose worktree it is, may put the watch on hold for the state as it is
// now, with a reason (`inbox unlanded hold "why"`): it is shown in the team panel and in `inbox unlanded`,
// and the team's lead is told the reason once if the same state still waits an hour later (never of its own hold). The
// founder is sent nothing (22 Dec: 125 such notes in two days). A hold is only ever on one state: any change to it ends the hold and
// starts over, and so does releasing it (`inbox unlanded release`), which restarts the clocks.
//
// The setting that says how to land is the team's merge instruction (unlanded-merge.ts).
//
// What was said is in the nudge ledger (nudges.ts), one episode per state: `unlanded:<checkout>` is the chain,
// stage 1 the agent, 2 the lead (target "" when the lead was passed over), 3 the founder, its next_at the time the
// next stage is due counted from the agent being told; `unlanded-waiting:<checkout>` is the lead told while the
// agent waits on the founder; `unlanded-held:<checkout>` is the lead told of a hold; `unlanded-owed:<checkout>` and
// `unlanded-owed-lead:<checkout>` are open while a reminder is held back, `unlanded-run:<checkout>` while a run holds the state. A new state resolves them all.
// `unlanded-agent:<agent>` is when that agent last read one; unlanded_watch keeps only the state, its hold and release.

import type { DatabaseSync } from "node:sqlite";
import { atomic } from "./store/atomic.ts";
import { basename, isAbsolute, join } from "node:path";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import type { UnlandedAnswer, UnlandedHold, UnlandedStage, UnlandedWork, WorldAgent, WorldState, WorldTeam } from "../shared/types.ts";
import { inboxCommand } from "../shared/pipeline-cli.ts";
import { InboxError } from "./errors.ts";
import { withInboxPath } from "./inboxtext.ts";
import { MERGE_UNREADABLE } from "./unlanded-merge.ts";
import { currentBranch, dirtyState, git, notLanded, type Checkout } from "./worktrees.ts";
import { gitPending, gitNonblocking, runPass, settle } from "./gitcache.ts";
import { Nudges } from "./nudges.ts";
import { byPatch } from "./teams.ts";

const MINUTE = 60_000;

export interface UnlandedTiming {
  /** An agent idle this long with unlanded work is told to land it. */
  agentAfterMs: number;
  /** The same state this long after that, and the agent still idle: its lead is told. */
  leadAfterMs: number;
  /** The same state this long after the agent was told, still idle: the founder is told. */
  founderAfterMs: number;
  /** A checkout is read from git at most this often, except right before something is said. */
  sampleMs: number;
  /** An agent is told of its own unlanded work at most this often, whatever the worktree and the state. */
  agentEveryMs: number;
}

export const DEFAULT_TIMING: UnlandedTiming = { agentAfterMs: 15 * MINUTE, leadAfterMs: 5 * MINUTE, founderAfterMs: 60 * MINUTE, sampleMs: 20_000, agentEveryMs: 120 * MINUTE };

/** An open pipeline run whose candidate is in the checkout, for the nudge to name. */
export interface OpenRun {
  id: string;
  head: string;
  /** Its next step that is not done, such as "verify (ready)"; null when none is left. */
  next: string | null;
}

export interface UnlandedDeps {
  /** The office state now (World.snapshot: pure, shared, frozen), read again before anything is sent. */
  state(): WorldState;
  checkout(cwd: string): Checkout | null;
  landing(checkout: Checkout): { ref: string; name: string };
  /** The team's merge instruction as an agent is given it (unlanded-merge.ts); null when it has none. */
  merge(team: WorldTeam | null, top: string): string | null;
  runs(teamId: string, top: string): OpenRun[];
  /** Whose turn it is in the open runs that hold exactly this commit in this checkout (Pipelines.waitsFor); null when none does. */
  waitsFor?(teamId: string, top: string, head: string): string[] | null;
  /** Agents being switched to another harness; the office does not touch their checkouts meanwhile. */
  switching(state: WorldState): ReadonlySet<string>;
  /** `v2`: the same for a session on talk v2, naming the office's tools; without it that session reads `text` too. */
  tell(agentId: string, text: string, v2?: string): void;
  tellFounder(text: string, agentIds: string[], at: number): void;
  /** Said when the list shown in the office changed (the snapshot builds afresh). */
  changed?(): void;
}

interface Sample { key: string; head: string; branch: string | null; uncommitted: number; ahead: number; landing: string }
interface Row {
  checkout: string; state_key: string; first_seen: number; agent_at: number | null; lead_at: number | null; founder_at: number | null;
  /** Set while the state is on hold: why, who said so (their name) and when. Gone with the state. */
  hold_reason: string | null; hold_by: string | null; held_at: number | null;
  /** When the hold on this state was released; the clocks of the stages run from no earlier than this. */
  resume_at: number | null;
  /** The agent's reminder is due and held back; the lead's, likewise. */
  agent_owed: boolean; lead_owed: boolean;
}

/** The longest hold reason; it is one line in the team panel. */
export const HOLD_REASON_MAX_CHARS = 300;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (agents: Pick<WorldAgent, "name">[]) => agents.map((a) => a.name).join(" and ");
const IDLE = new Set(["idle", "done"]);

/** What is unlanded, in words: "2 uncommitted files and 1 commit not on dev". */
function what(s: Pick<Sample, "uncommitted" | "ahead" | "landing">): string {
  const parts = [s.uncommitted ? plural(s.uncommitted, "uncommitted file") : "", s.ahead ? `${plural(s.ahead, "commit")} not on ${s.landing}` : ""].filter(Boolean);
  return s.ahead ? parts.join(" and ") : `${parts.join("")}, not on ${s.landing}`;
}

export class Unlanded {
  private db: DatabaseSync;
  private deps: UnlandedDeps;
  private timing: UnlandedTiming;
  private samples = new Map<string, { at: number; value: Sample | null; readAt?: number }>();
  /** Non-blocking office (gitcache.ts): the sample being read per checkout, and since when a fresh one is wanted. */
  private reading = new Map<string, { since: number; done: Promise<void> }>();
  private wanted = new Map<string, number>();
  /** When every agent in a checkout was first seen idle, this stretch. */
  private idle = new Map<string, number>();
  private current: UnlandedWork[] = [];
  private nudges: Nudges;

  constructor(db: DatabaseSync, deps: UnlandedDeps, timing: Partial<UnlandedTiming> = {}, nudges = new Nudges(db)) {
    this.db = db;
    this.deps = deps;
    this.timing = { ...DEFAULT_TIMING, ...timing };
    this.nudges = nudges;
  }

  /** The idle agents' checkouts that hold unlanded work now, for the team panel. */
  list(): UnlandedWork[] {
    return this.current;
  }

  /** The state watched in a checkout, with what was said about it (the ledger) as when it was said. */
  private row(top: string): Row | undefined {
    const row = this.db.prepare("SELECT * FROM unlanded_watch WHERE checkout = ?").get(top) as Row | undefined;
    if (!row) return undefined;
    const chain = this.nudges.open(`unlanded:${top}`);
    const waiting = this.nudges.open(`unlanded-waiting:${top}`);
    const stage = chain?.stage ?? 0;
    // Only "whether" matters once the lead or the founder has been told; the agent's time runs the later clocks.
    const agentAt = stage >= 3 ? 1 : Nudges.saidAt(chain);
    const leadTold = (stage >= 2 && chain!.target !== "") || (!!waiting && waiting.target !== "");
    const leadPassed = stage >= 2 || !!waiting;
    return { ...row, agent_at: stage >= 1 ? agentAt : null, lead_at: leadPassed ? (leadTold ? 1 : 0) : null, founder_at: stage >= 3 ? 1 : null,
      agent_owed: !!this.nudges.open(`unlanded-owed:${top}`), lead_owed: !!this.nudges.open(`unlanded-owed-lead:${top}`) };
  }

  /** A state's episode is over: the next one says each stage afresh. */
  private over(top: string, now: number): void {
    this.nudges.resolve(`unlanded:${top}`, now);
    this.nudges.resolve(`unlanded-waiting:${top}`, now);
    this.nudges.resolve(`unlanded-held:${top}`, now);
    this.nudges.resolve(`unlanded-owed:${top}`, now);
    this.nudges.resolve(`unlanded-owed-lead:${top}`, now);
    this.nudges.resolve(`unlanded-run:${top}`, now);
  }

  private begin(top: string, key: string, now: number): Row {
    this.db.prepare(`INSERT INTO unlanded_watch (checkout, state_key, first_seen) VALUES (?, ?, ?)
      ON CONFLICT(checkout) DO UPDATE SET state_key = excluded.state_key, first_seen = excluded.first_seen,
        hold_reason = NULL, hold_by = NULL, held_at = NULL, resume_at = NULL`).run(top, key, now);
    this.over(top, now);
    return this.row(top)!;
  }

  private digest(merge: string): string {
    return createHash("sha256").update(merge).digest("hex");
  }

  /** Whether this agent already has exactly this merge instruction (text and file as read now) from an earlier nudge here. */
  private told(agentId: string, top: string, merge: string): boolean {
    const r = this.db.prepare("SELECT digest FROM unlanded_merge_told WHERE agent_id = ? AND checkout = ?").get(agentId, top) as { digest: string } | undefined;
    return r?.digest === this.digest(merge);
  }

  private remember(agentId: string, top: string, merge: string): void {
    this.db.prepare(`INSERT INTO unlanded_merge_told (agent_id, checkout, digest) VALUES (?, ?, ?)
      ON CONFLICT(agent_id, checkout) DO UPDATE SET digest = excluded.digest`).run(agentId, top, this.digest(merge));
  }

  private clear(top: string, now = Date.now()): void {
    this.db.prepare("DELETE FROM unlanded_watch WHERE checkout = ?").run(top);
    this.over(top, now);
  }

  /**
   * The checkout as git says it now; at most every few seconds unless `force`. Null when git cannot say.
   * In the non-blocking office git is never run here: the sample is read in the background (read), a plain
   * sample is the last one read, and a forced one only one read since it was first asked for. Until then a
   * forced sample is null (nothing is said yet), or with `wait` a retryable GitPending for a request.
   */
  private sample(checkout: Checkout, now: number, force = false, wait = false): Sample | null {
    const cached = this.samples.get(checkout.top);
    if (gitNonblocking()) {
      if (!force) {
        if ((!cached || now - cached.at >= this.timing.sampleMs) && !this.reading.has(checkout.top)) void this.read(checkout, now, Date.now());
        return cached?.value ?? null;
      }
      const since = this.wanted.get(checkout.top) ?? Date.now();
      this.wanted.set(checkout.top, since);
      if (cached?.readAt !== undefined && cached.readAt >= since) { this.wanted.delete(checkout.top); return cached.value; }
      const done = this.read(checkout, now, since);
      if (wait) throw gitPending(done);
      return null;
    }
    if (!force && cached && now - cached.at < this.timing.sampleMs) return cached.value;
    let value: Sample | null = null;
    try { value = this.measure(checkout); } catch { /* A checkout git cannot read has nothing to say about. */ }
    this.samples.set(checkout.top, { at: now, value });
    return value;
  }

  private measure(checkout: Checkout): Sample {
    const head = git(checkout.top, ["rev-parse", "HEAD"]);
    // A linked node_modules is how a worktree shares the main checkout's dependencies, never work to land (as finishing it).
    const dirty = dirtyState(checkout.top, { dependencyLinks: true });
    const landing = this.deps.landing(checkout);
    // A commit replayed onto the landing branch (rebased or cherry-picked: the same patch under another id) has landed, as crew finish counts it.
    const { ahead } = byPatch(checkout.repoRoot, head, landing.ref, notLanded(checkout.repoRoot, checkout.top, landing.ref));
    return { key: `${head}:${dirty.fingerprint}`, head, branch: currentBranch(checkout), uncommitted: dirty.count, ahead, landing: landing.name };
  }

  /** Reads a sample in the background from git facts read since `since` (gitcache.ts); resolves once it is kept. */
  private read(checkout: Checkout, now: number, since: number): Promise<void> {
    const top = checkout.top;
    const busy = this.reading.get(top);
    if (busy && busy.since >= since) return busy.done;
    const attempt = () => runPass(() => this.measure(checkout), { horizon: since, decide: true });
    const keep = (pass: ReturnType<typeof attempt>): boolean => {
      if (pass.waits.length) return false;
      this.samples.set(top, { at: now, value: "error" in pass ? null : pass.value!, readAt: since });
      return true;
    };
    const first = attempt();
    const done = keep(first) ? Promise.resolve() : settle(`unlanded:${top}:${since}`, first.waits, () => attempt().waits, () => { keep(attempt()); });
    const entry = { since, done: done.finally(() => { if (this.reading.get(top) === entry) this.reading.delete(top); }) };
    this.reading.set(top, entry);
    return entry.done;
  }

  /** The agents with a pane in a checkout. */
  private agentsIn(state: WorldState, top: string): WorldAgent[] {
    return state.agents.filter((a) => a.paneId && a.cwd && this.deps.checkout(a.cwd)?.top === top);
  }

  /**
   * The agents in a checkout when all of them are idle (and not being switched), else null. `held`: one of them
   * waits on the founder's answer, so it is not nagged, but the work is still the lead's to know about.
   */
  private idleIn(state: WorldState, top: string, switching: ReadonlySet<string>): { agents: WorldAgent[]; held: boolean } | null {
    const here = this.agentsIn(state, top);
    if (!here.length || here.some((a) => !IDLE.has(a.status) || switching.has(a.id))) return null;
    return { agents: here, held: here.some((a) => a.waitingOnYou) };
  }

  /** One agent's entry for the team panel. */
  private entry(a: WorldAgent, top: string, sample: Sample, row: Row): UnlandedWork {
    const hold = holdOf(row);
    return {
      agentId: a.id, agentName: a.name, teamId: a.teamId, checkout: top, branch: sample.branch, landing: sample.landing,
      uncommitted: sample.uncommitted, ahead: sample.ahead, since: new Date(row.first_seen).toISOString(), stage: stageOf(row),
      ...(hold ? { held: hold } : {}),
    };
  }

  /**
   * Called by office reactions and the regular poll. Returns whether the list shown in the office
   * changed. `notice` calls are made only after the stage is latched, so a failure cannot repeat one.
   */
  tick(state: WorldState, now: number): boolean {
    const changed = this.observe(state, now);
    if (changed) this.deps.changed?.();
    return changed;
  }

  private observe(state: WorldState, now: number): boolean {
    const switching = this.deps.switching(state);
    const checkouts = new Map<string, Checkout>();
    for (const a of state.agents) {
      if (!a.paneId || !a.cwd) continue;
      const checkout = this.deps.checkout(a.cwd);
      // The main checkout is where work lands, not where it is made.
      if (checkout?.linked) checkouts.set(checkout.top, checkout);
    }
    const next: UnlandedWork[] = [];
    for (const [top, checkout] of checkouts) {
      const idle = this.idleIn(state, top, switching);
      if (!idle) {
        this.idle.delete(top);
        next.push(...this.listHeld(state, top, checkout, now));
        continue;
      }
      if (!this.idle.has(top)) this.idle.set(top, now);
      const sample = this.sample(checkout, now);
      if (!sample) continue;
      if (!sample.uncommitted && !sample.ahead) {
        if (this.row(top)) this.clear(top, now);
        continue;
      }
      let row = this.row(top);
      if (!row || row.state_key !== sample.key) row = this.begin(top, sample.key, now);
      const { agents: here, held } = idle;
      const team = state.teams.find((t) => here.some((a) => a.teamId === t.id)) ?? null;
      const lead = team ? state.agents.find((a) => a.teamId === team.id && a.role === "lead") ?? null : null;
      const idleSince = this.idle.get(top)!;
      // A state on hold is listed; only its lead is told, once, when it still waits after an hour.
      if (row.hold_reason != null) this.stillHeld(top, checkout, lead, sample, row, idleSince, now);
      else row = this.escalate({ top, checkout, here, held, team, lead, sample, row, since: Math.max(idleSince, row.resume_at ?? 0), idleSince }, now) ?? row;
      next.push(...here.map((a) => this.entry(a, top, sample, row)));
    }
    // A checkout that is gone leaves nothing to say. One a team holds missing (teamstore.ts) may come back as it was: its
    // state, hold and what was said stay until the team lets it go, so nothing is said again and missing is never landed.
    const held = new Set(state.teams.flatMap((t) => (t.missing ?? []).map((m) => m.path)));
    for (const r of this.db.prepare("SELECT checkout FROM unlanded_watch").all() as Array<{ checkout: string }>) {
      if (!existsSync(r.checkout) && !held.has(r.checkout)) this.clear(r.checkout, now);
    }
    for (const top of this.idle.keys()) if (!checkouts.has(top)) this.idle.delete(top);
    for (const top of this.samples.keys()) if (!checkouts.has(top)) this.samples.delete(top);
    for (const top of this.wanted.keys()) if (!checkouts.has(top)) this.wanted.delete(top);
    const changed = JSON.stringify(next) !== JSON.stringify(this.current);
    this.current = next;
    return changed;
  }

  /** Tells the lead once of a hold it did not place itself, when the same state has waited `founderAfterMs` and nobody works there. */
  private stillHeld(top: string, checkout: Checkout, lead: WorldAgent | null, sample: Sample, row: Row, idleSince: number, now: number): void {
    if (!lead || row.hold_by === lead.name || this.nudges.open(`unlanded-held:${top}`)) return;
    if (now - Math.max(row.held_at ?? 0, idleSince) < this.timing.founderAfterMs) return;
    const fresh = this.sample(checkout, now, true);
    const latest = this.deps.state();
    if (!fresh || fresh.key !== sample.key || !this.idleIn(latest, top, this.deps.switching(latest))) return;
    this.nudges.say(`unlanded-held:${top}`, { target: lead.id, stage: 1, at: now, cooldownMs: null });
    const says = `Unlanded work on hold on your team: ${top} (branch ${fresh.branch ?? "detached"}) still holds ${what(fresh)}, held by ${row.hold_by || "an agent"} for ${Math.floor((now - (row.held_at ?? now)) / MINUTE)} minutes: ${row.hold_reason}\nNothing more is sent about this state. To have the reminders go on: `;
    this.deps.tell(lead.id, withInboxPath(`${says}${inboxCommand(`unlanded release --path ${top}`)}.`), `${says}unlanded {action: release, path: ${top}}.`);
  }

  /** Who may be reminded of this state now: `run`, not while an open run holds exactly this commit (`inRun`) and waits for others only. */
  private ready(team: WorldTeam | null, top: string, sample: Sample): { inRun: boolean; run(agentId: string): boolean; agent(agentId: string, now: number): boolean } {
    const waits = team && !sample.uncommitted ? this.deps.waitsFor?.(team.id, top, sample.head) ?? null : null;
    const run = (id: string) => !waits?.length || waits.includes(id);
    return { inRun: waits !== null, run, agent: (id, now) => run(id) && this.nudges.due(`unlanded-agent:${id}`, now) };
  }

  /** Says what is due for this state, one stage at a time and each once. Returns the row as it is after. */
  private escalate(c: { top: string; checkout: Checkout; here: WorldAgent[]; held: boolean; team: WorldTeam | null; lead: WorldAgent | null; sample: Sample; row: Row; since: number; idleSince: number }, now: number): Row | null {
    const { top, row } = c;
    // Someone waiting on the founder is not nagged and the founder is not told what they are already holding;
    // the lead hears of the unlanded work after the founder's hour.
    const dueAgent = !c.held && row.agent_at == null && now - c.since >= this.timing.agentAfterMs;
    // The clocks of the later stages run from the agent being told, or from the latest idle stretch.
    const waited = row.agent_at == null ? 0 : now - Math.max(row.agent_at, c.since);
    // The lead has its minutes after the agent read of it, also when that came late.
    const heard = Math.max(0, ...c.here.map((a) => Nudges.saidAt(this.nudges.get(`unlanded-agent:${a.id}`)) ?? 0));
    const waitedLead = Math.min(waited, now - heard);
    const dueLead = c.held ? row.lead_at == null && now - c.since >= this.timing.founderAfterMs
      : row.agent_at != null && row.lead_at == null && waitedLead >= this.timing.leadAfterMs;
    // The founder can do nothing about work a run has: their clock starts when it ends without landing, kept over a restart.
    let waitedFounder = 0;
    if (row.agent_at != null && row.founder_at == null) {
      const key = `unlanded-run:${top}`;
      const open = this.nudges.open(key);
      if (this.ready(c.team, top, c.sample).inRun) { if (!open) this.nudges.say(key, { target: "", stage: 1, at: now, cooldownMs: null }); }
      else {
        if (open) this.nudges.resolve(key, now);
        waitedFounder = Math.min(waited, now - (this.nudges.get(key)?.resolvedAt ?? 0));
      }
    }
    const dueFounder = !c.held && row.agent_at != null && row.founder_at == null && waitedFounder >= this.timing.founderAfterMs;
    // Held back when it came due: said as soon as it may be, to someone idle as long as the stage asks.
    const owedAgent = row.agent_owed && !c.held && now - c.since >= this.timing.agentAfterMs;
    const owedLead = row.lead_owed && now - Math.max(c.since, heard) >= this.timing.leadAfterMs;
    if (!dueAgent && !dueLead && !dueFounder) {
      if (!owedAgent && !owedLead) return null;
      const may = this.ready(c.team, top, c.sample);
      if (!(owedAgent && c.here.some((a) => may.agent(a.id, now))) && !(owedLead && c.lead && may.run(c.lead.id))) return null;
    }
    // The state may have changed, or someone started working, inside the polling window.
    const fresh = this.sample(c.checkout, now, true);
    const latest = this.deps.state();
    const idle = this.idleIn(latest, top, this.deps.switching(latest));
    // Landed since the last sample, as when its run just closed: the next tick clears it.
    if (!fresh || fresh.key !== c.sample.key || (!fresh.uncommitted && !fresh.ahead) || !idle || idle.held !== c.held) return null;
    const here = idle.agents;
    const may = this.ready(c.team, top, fresh);
    const runs = c.team ? this.deps.runs(c.team.id, top) : [];
    const run = runs.length ? ` Pipeline run ${runs.map((r) => `${r.id} (candidate ${r.head.slice(0, 7)}${r.next ? `; next step: ${r.next}` : ""})`).join(", ")} ${runs.length === 1 ? "is" : "are"} open with the candidate not delivered.` : "";
    const where = `${top} (branch ${fresh.branch ?? "detached"})`;
    const minutes = (ms: number) => Math.max(1, Math.floor(ms / MINUTE));
    const told = dueAgent || owedAgent ? here.filter((a) => may.agent(a.id, now)) : [];
    // Latched before it is sent, also when it is held back; the lead is due leadAfterMs after this.
    if (dueAgent) this.nudges.say(`unlanded:${top}`, { target: told.map((a) => a.id).join(","), stage: 1, at: now, cooldownMs: this.timing.leadAfterMs });
    if (dueAgent && !told.length) this.nudges.owe(`unlanded-owed:${top}`, here.map((a) => a.id).join(","), now);
    if (told.length) {
      this.nudges.resolve(`unlanded-owed:${top}`, now);
      for (const a of told) this.nudges.say(`unlanded-agent:${a.id}`, { target: a.id, stage: 1, at: now, cooldownMs: this.timing.agentEveryMs });
      const merge = this.deps.merge(c.team, top);
      const who = c.lead && !here.some((a) => a.id === c.lead!.id) ? c.lead.name : "founder";
      const hold = inboxCommand('unlanded hold "why"');
      const team = c.team?.name ?? "your team";
      const file = c.team?.mergeInstructionPath ?? "";
      const where2 = file && !isAbsolute(file) && existsSync(join(top, file)) ? join(top, file) : file;
      // The first nudge with this merge instruction (or after it changed) carries it; later ones name where it is.
      const text = (inline: boolean) => {
        const how = !merge ? `Commit it and land it on ${fresh.landing} the way your team lands work.`
          : inline ? `Commit it and land it now with ${team}'s merge instruction:\n${merge}`
          : `Commit it and land it with your team's merge instruction (${where2 ? `${where2}; also ` : ""}${inboxCommand("team --brief")}).`;
        return `Unlanded work: you have been idle for ${minutes(now - c.idleSince)} minutes and ${where} holds ${what(fresh)}.${run} ${how}\nIf it must not land yet: ${hold} (${who === "founder" ? "" : `${who} is told the reason once if it still waits after an hour; `}nothing more is sent about this state). To ask instead: inbox say ${who} "…".`;
      };
      // A lead on talk v2 has the unlanded tool; crew have none, so they read the command. No tool prints the whole brief,
      // so a merge instruction without a file is given to a lead there again.
      const toolText = (inline: boolean) => {
        const how = !merge ? `Commit it and land it on ${fresh.landing} the way your team lands work.`
          : inline || !where2 ? `Commit it and land it now with ${team}'s merge instruction:\n${merge}`
          : `Commit it and land it with your team's merge instruction (${where2}).`;
        return `Unlanded work: you have been idle for ${minutes(now - c.idleSince)} minutes and ${where} holds ${what(fresh)}.${run} ${how}\nIf it must not land yet: unlanded {action: hold, path: ${top}, why} (nothing more is sent about this state). To ask instead: say to ${who}.`;
      };
      for (const a of told) {
        // An unreadable merge file is a problem to repeat, not something to point at.
        const known = !!merge && !merge.startsWith(MERGE_UNREADABLE) && this.told(a.id, top, merge);
        this.deps.tell(a.id, withInboxPath(text(!known)), a.role === "lead" ? toolText(!known) : undefined);
        if (merge && !merge.startsWith(MERGE_UNREADABLE)) this.remember(a.id, top, merge);
      }
    }
    // Held back both and free at once: the agent first, its lead after its minutes.
    if (dueLead || (owedLead && !told.length)) {
      const others = c.lead && !here.some((a) => a.id === c.lead!.id) ? c.lead : null;
      const lead = others && may.run(others.id) ? others : null;
      const stage = this.nudges.open(`unlanded:${top}`)?.stage ?? 0;
      // The chain's next stage, the founder, is due founderAfterMs after the agent was told; a lead told while the
      // agent waits on the founder is its own latch, so the agent is still told once the answer comes.
      if (dueLead && c.held) this.nudges.say(`unlanded-waiting:${top}`, { target: lead?.id ?? "", stage: 1, at: now, cooldownMs: null });
      else if (dueLead || stage === 2) this.nudges.say(`unlanded:${top}`, { target: lead?.id ?? "", stage: 2, at: row.agent_at!, cooldownMs: this.timing.founderAfterMs });
      if (lead) this.nudges.resolve(`unlanded-owed-lead:${top}`, now);
      else if (others && dueLead) this.nudges.owe(`unlanded-owed-lead:${top}`, others.id, now);
      const have = here.length === 1 ? "has" : "have";
      const intro = c.held ? `${names(here)} ${have} waited ${minutes(now - c.idleSince)} minutes for the founder's answer with unlanded work.`
        : this.nudges.open(`unlanded-owed:${top}`) ? `${names(here)} ${have} been idle for ${minutes(now - c.idleSince)} minutes with unlanded work.`
        : `${names(here)} ${have} been idle for ${minutes(waitedLead)} minutes since being told to land it, and nothing has changed.`;
      const says = `Unlanded work on your team: ${intro} ${where} holds ${what(fresh)}.${run} Get it landed or find out why: `;
      if (lead) this.deps.tell(lead.id, withInboxPath(`${says}inbox say ${here[0]!.name} "…"; or hold the reminders: ${inboxCommand(`unlanded hold "why" --path ${top}`)}.`),
        `${says}say to ${here[0]!.name}; or hold the reminders: unlanded {action: hold, path: ${top}, why}.`);
    }
    if (dueFounder && !may.inRun) {
      const leadTold = this.row(top)?.lead_at;
      atomic(this.db, () => {
        this.nudges.say(`unlanded:${top}`, { target: "founder", stage: 3, at: now, cooldownMs: null });
        const lead = c.lead && !here.some((a) => a.id === c.lead!.id) ? c.lead : null;
        this.deps.tellFounder(`${names(here)}${c.team ? ` (${c.team.name})` : ""} left unlanded work for ${minutes(waitedFounder)} minutes: ${what(fresh)} in ${basename(top)}${lead && leadTold ? `; ${lead.name} was told` : ""}.`, here.map((a) => a.id), now);
      });
    }
    return this.row(top) ?? null;
  }

  /** The entries for every agent in a checkout whose state is on hold, whatever they are doing; none when it is not (or no longer). */
  private listHeld(state: WorldState, top: string, checkout: Checkout, now: number): UnlandedWork[] {
    const row = this.row(top);
    if (!row || row.hold_reason == null) return [];
    const sample = this.sample(checkout, now);
    if (!sample) return [];
    // Landed or changed: the hold is over, and the next idle stretch begins afresh.
    if ((!sample.uncommitted && !sample.ahead) || sample.key !== row.state_key) {
      this.clear(top, now);
      return [];
    }
    return this.agentsIn(state, top).map((a) => this.entry(a, top, sample, row));
  }

  /** Brings the list up to date for one checkout right after a hold or release, so the answer and the panel agree at once. */
  private refresh(top: string, checkout: Checkout, now: number): void {
    const state = this.deps.state();
    const row = this.row(top);
    const sample = this.sample(checkout, now);
    // Listed as the tick lists it: all its agents idle, or its state on hold.
    const listed = !!row && !!sample && sample.key === row.state_key && (row.hold_reason != null || !!this.idleIn(state, top, this.deps.switching(state)));
    const entries = listed ? this.agentsIn(state, top).map((a) => this.entry(a, top, sample!, row!)) : [];
    this.current = [...this.current.filter((w) => w.checkout !== top), ...entries];
  }

  /** The team whose worktree this is: its own, one of its lanes, or one its agents work in. */
  private ownerOf(state: WorldState, top: string): WorldTeam | null {
    const tops = (paths: Array<string | null | undefined>) => paths.some((p) => p && this.deps.checkout(p)?.top === top);
    return state.teams.find((t) => tops([t.path, ...(t.worktrees ?? [])]) || state.agents.some((a) => a.teamId === t.id && tops([a.cwd]))) ?? null;
  }

  /** The checkout a hold or release is about, once the caller is allowed to speak for it. */
  private target(me: WorldAgent, path: string | undefined): { top: string; checkout: Checkout; team: WorldTeam | null } {
    const where = path?.trim() || me.cwd;
    if (!where) throw new InboxError(400, "which worktree? Run it inside the worktree, or pass --path DIR", "unlanded_path");
    if (!isAbsolute(where)) throw new InboxError(400, `${where} is not an absolute path`, "unlanded_path");
    const checkout = this.deps.checkout(where);
    if (!checkout) throw new InboxError(404, `${where} is not inside a git checkout`, "unlanded_path");
    if (!checkout.linked) throw new InboxError(409, `${checkout.top} is the main checkout, where work lands; only worktrees beside it are watched`, "unlanded_main");
    const state = this.deps.state();
    const team = this.ownerOf(state, checkout.top);
    const mine = me.cwd ? this.deps.checkout(me.cwd)?.top : null;
    if (mine !== checkout.top && !(me.role === "lead" && me.teamId && team?.id === me.teamId)) {
      throw new InboxError(403, `${checkout.top} is not yours: only an agent working there, or the lead of the team whose worktree it is, may hold or release its unlanded-work reminders${team ? ` (it is ${team.name}'s)` : ""}`, "unlanded_not_yours");
    }
    return { top: checkout.top, checkout, team };
  }

  /**
   * Puts the reminders for this worktree's state on hold, with a reason: the agent and the founder hear nothing
   * more about this state, and the lead only once, when it still waits after an hour (stillHeld). A different
   * state, from any change to the head or to what is uncommitted, ends the hold. Holding again with the same
   * reason changes nothing; with another reason it replaces it, and the hour starts again.
   */
  hold(me: WorldAgent, reason: string, path: string | undefined, now = Date.now()): UnlandedAnswer {
    const why = String(reason ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
    if (!why) throw new InboxError(400, 'say why it must wait: inbox unlanded hold "why"', "unlanded_reason");
    if (Array.from(why).length > HOLD_REASON_MAX_CHARS) throw new InboxError(400, `the reason is one line of at most ${HOLD_REASON_MAX_CHARS} characters`, "unlanded_reason");
    const { top, checkout } = this.target(me, path);
    const sample = this.sample(checkout, now, true, true);
    if (!sample) throw new InboxError(409, `git cannot say what ${top} holds right now`, "unlanded_unreadable");
    if (!sample.uncommitted && !sample.ahead) throw new InboxError(409, `${top} holds nothing unlanded, so there is nothing to hold`, "unlanded_nothing");
    atomic(this.db, () => {
      let row = this.row(top);
      if (!row || row.state_key !== sample.key) row = this.begin(top, sample.key, now);
      if (row.hold_reason === why) return;
      this.db.prepare("UPDATE unlanded_watch SET hold_reason = ?, hold_by = ?, held_at = ?, resume_at = NULL WHERE checkout = ?").run(why, me.name, now, top);
      this.nudges.resolve(`unlanded-held:${top}`, now);
    });
    this.refresh(top, checkout, now);
    return this.answer(me, top);
  }

  /** Ends the hold on this worktree's state: the reminders go on, their clocks starting again from now. */
  release(me: WorldAgent, path: string | undefined, now = Date.now()): UnlandedAnswer {
    const { top, checkout } = this.target(me, path);
    const row = this.row(top);
    if (!row || row.hold_reason == null) throw new InboxError(409, `nothing is on hold in ${top}`, "unlanded_not_held");
    this.db.prepare("UPDATE unlanded_watch SET hold_reason = NULL, hold_by = NULL, held_at = NULL, resume_at = ? WHERE checkout = ?").run(now, top);
    this.nudges.resolve(`unlanded-held:${top}`, now);
    this.refresh(top, checkout, now);
    return this.answer(me, top);
  }

  /** What is watched or held for the caller's team (or, without one, the caller's own worktree). */
  answer(me: WorldAgent, top: string | null = null): UnlandedAnswer {
    const mine = me.cwd ? this.deps.checkout(me.cwd)?.top : null;
    const items = this.current.filter((w) => (me.teamId ? w.teamId === me.teamId : w.checkout === mine));
    const row = top ? this.row(top) : undefined;
    return { checkout: top, held: row ? holdOf(row) : null, items };
  }

}

function holdOf(row: Row): UnlandedHold | null {
  return row.hold_reason == null ? null : { reason: row.hold_reason, by: row.hold_by ?? "", at: new Date(row.held_at ?? row.first_seen).toISOString() };
}

function stageOf(row: Row): UnlandedStage {
  return row.founder_at != null ? "founder" : row.lead_at ? "lead" : row.agent_at != null && !row.agent_owed ? "agent" : "watching";
}
