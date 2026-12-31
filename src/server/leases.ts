// The office-run leases: one per repository (its Git common dir) and resource, shared by all of its
// checkouts, lanes and teams. `capture` enforces the founder's rule of one headless checker at a time
// (probe/take captures, npm run check, full browser tests); `land` is the FIFO turn on the integration
// branch (rebase, re-check, land), which the repository's land script opts into: the office never
// enforces it on a push or a gate. Each is mutual exclusion, not a port, and the two never touch.
// Its capacity is how many agents may hold it at once (1 unless the lead raises it). Whoever asks
// while every slot is taken joins a FIFO queue and gets an answer at once; when a slot frees, the
// office tells the next in line through the ordinary delivery path, unless its own `--wait` is still
// asking and collects it. Each hold has its own expiry,
// renewal and release; lowering the capacity never revokes a holder, it only stops granting until
// the holders are below it. A hold expires
// after the project's limit (holder and lead are told), a holder whose pane is gone for good loses
// it, and only the repository's standing-team lead can revoke. State is in SQLite, so a restart
// keeps holder and queue. A hold may be asked for alone (capture, for speed measurements): it waits in the same line, and
// once first in it nobody is let in beside or before it until every place is empty; when they are not in time it is the
// one that gives way, since a lost film costs more than a later measurement. Telemetry and notices go out after the commit and can never change,
// delay or abort a lease operation.

import type { DatabaseSync } from "node:sqlite";
import { atomic } from "./store/atomic.ts";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { ALONE_MINUTES, captureMade, DRAIN_MINUTES, LEASE_KINDS, MAX_CAPACITY, MAX_HOLD_MINUTES, type LeaseResource, type LeaseResult, type LeaseView } from "../shared/leases.ts";
import type { Team, WorldAgent } from "../shared/types.ts";
import { InboxError } from "./errors.ts";
import { CaptureLog } from "./metrics/captures.ts";
import { repository } from "./pipelines/candidate.ts";

/** A holder or waiter the office sees without a pane this long (and could see: whereabouts.ts) is gone for good. */
export const GONE_MS = 5 * 60_000;
/**
 * A waiter that asked again this recently is still asking (`inbox lease acquire --wait`), and a grant it has not collected
 * this long after is told to the agent like any other. `--wait` asks every 5 s at the slowest and gives one request 5 s,
 * so two lost answers in a row still count as waiting. The 30 s tick sends what is due, so a waiter that is gone without
 * collecting its grant is told of it 30 to 60 s after.
 */
export const COLLECT_MS = 30_000;
/** A path's repository is looked up again after this long. */
const REPO_CACHE_MS = 5 * 60_000;

type Repo = { common: string; root: string; top: string };
type Row = Record<string, unknown>;
type Who = { leaseId: string; agentId: string; name: string; runId: string | null; runTeamId: string | null; reason: string | null; alone: boolean };
/** `changed`: something a page shows changed without a note or a notice, which announce by themselves (apply). */
type Effects = { notices: Array<[string, string]>; uncollected: Uncollected[]; collected: string[]; notes: Array<{ runId: string | null; teamId: string | null; detail: Record<string, unknown> }>; changed: boolean };
/** A grant the waiter's own --wait is expected to collect; `text` is what the agent is told when nothing does by `due`. */
type Uncollected = { leaseId: string; agentId: string; text: string; due: number };
type Place = { repo: string; root: string; resource: LeaseResource };
type Office = { agents: WorldAgent[]; teams: Team[] };
/** The answer to a release that named `ifReasonPrefix`: `released` says whether it did (false changes nothing). */
export type ReleaseResult = LeaseResult & { released?: boolean };

export interface LeaseOffice {
  /** The office as it stands (World.snapshot): a pure, shared, frozen read. */
  state(): Office;
  /** Typed to the agent like any office notice. */
  notify(agentId: string, text: string): void;
  /** Whether the office could see this agent run, so that one shown without a pane really has none (whereabouts.ts). */
  presence(agentId: string): boolean;
  /** The pipeline lease telemetry; never consulted by a lease decision. */
  telemetry: { note(kind: "lease", runId: string | null, teamId: string | null, detail: Record<string, unknown>): void } | null;
  repository?: (path: string) => Repo;
}

export interface LeaseInput {
  resource: LeaseResource;
  /** A path inside the repository; the caller's own checkout when omitted. */
  path?: string;
}

const str = (v: unknown): string => (v == null ? "" : String(v));
const opt = (v: unknown): string | null => (v == null ? null : String(v));
const clock = (iso: string): string => `${iso.slice(11, 16)} UTC`;
/** "capture lease", "land lease". */
const leaseName = (place: Place): string => `${place.resource} lease`;

export class Leases {
  private db: DatabaseSync;
  private office: LeaseOffice;
  private now: () => Date;
  private captures: CaptureLog;
  private offlineSince = new Map<string, number>();
  private repos = new Map<string, { at: number; repo: Repo | null }>();
  // Both by lease id and in memory: after a restart a live --wait asks again within seconds. A waiter that died with its
  // grant uncollected right before one is not told, and its hold then ends as any unused one does, by its limit.
  private askedAgain = new Map<string, number>();
  private uncollected = new Map<string, Uncollected>();
  onChange: () => void = () => {};

  constructor(db: DatabaseSync, office: LeaseOffice, now: () => Date = () => new Date()) {
    this.db = db;
    this.office = office;
    this.captures = new CaptureLog(db);
    this.now = now;
  }

  /**
   * Granted at once when free; otherwise the caller joins the queue and hears its position. Idempotent; a new reason from a holder
   * or waiter replaces the stored one. `alone` asks for every place. `again` is the place a `--wait` keeps asking for: once
   * that is gone the answer is a refusal, never a new place.
   */
  acquire(actor: WorldAgent, input: LeaseInput & { run?: string; reason?: string; alone?: boolean; again?: string }): LeaseResult {
    if (input.alone && input.resource !== "capture") throw new InboxError(400, "only the capture lease is held alone", "lease_alone_resource");
    const state = this.office.state();
    const place = this.place(actor, input);
    const run = input.run ? this.runFor(actor, input.run) : null;
    // Asking again is what --wait does and one acquire does not, so it says somebody is there to hear the answer.
    const inLine = this.entry(place, actor.id);
    if (inLine) this.askedAgain.set(str(inLine.lease_id), this.now().getTime());
    return this.op(state, place, (fx) => {
      const lease = this.lease(place);
      const held = this.holderRow(place, actor.id);
      const waiting = held ? undefined : this.entry(place, actor.id);
      if (input.again && str((held ?? waiting)?.lease_id) !== input.again) throw new InboxError(409, `your request for ${this.project(place)}'s ${leaseName(place)} is no longer in line; ask again later`, "lease_place_gone");
      if (input.alone && (held ?? waiting) && !Number((held ?? waiting)!.alone)) {
        throw new InboxError(409, held ? `you hold one place of ${this.project(place)}'s ${leaseName(place)} already: release it with inbox lease release ${place.resource} (or let your dev server's render end), then ask for it alone`
          : `you are in line for one place of ${this.project(place)}'s ${leaseName(place)} already: leave with inbox lease leave ${place.resource}, then ask for it alone`, "lease_alone_upgrade");
      }
      if (held) fx.collected.push(str(held.lease_id));
      if (held || waiting) return this.rename(fx, place, held ? "capture_lease_holders" : "capture_lease_queue", (held ?? waiting)!, input.reason);
      const who: Who = { leaseId: `cl_${randomUUID()}`, agentId: actor.id, name: actor.name, runId: run?.id ?? null, runTeamId: run?.teamId ?? null, reason: input.reason?.trim() || null, alone: input.alone === true };
      const at = this.now().toISOString();
      // The queue is first come first served: a free slot with someone waiting is filled by the sweep above, or kept empty for one who has it alone next.
      if (!this.queue(place).length && this.open(place, lease, who.alone)) return this.grant(fx, place, who, at, false);
      this.db.prepare(`INSERT INTO capture_lease_queue (repo, resource, lease_id, agent_id, agent_name, run_id, run_team_id, reason, alone, joined_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(place.repo, place.resource, who.leaseId, who.agentId, who.name, who.runId, who.runTeamId, who.reason, who.alone ? 1 : 0, at);
      this.note(fx, place, "join", who, { position: this.queue(place).length });
      this.fill(fx, place);
    }, actor);
  }

  /**
   * A repeated acquire by a holder or waiter that names a different reason replaces the stored one (the daemon and its
   * agent share one identity, so the later words must not be lost). Lease id, grant/join time, expiry and place stay;
   * no reason, or the same one, changes nothing. Noted as a "reason" action carrying the one it replaced.
   */
  private rename(fx: Effects, place: Place, table: "capture_lease_holders" | "capture_lease_queue", row: Row, asked: string | undefined): void {
    const reason = asked?.trim();
    if (!reason || reason === opt(row.reason)) return;
    this.db.prepare(`UPDATE ${table} SET reason = ? WHERE seq = ?`).run(reason, Number(row.seq));
    this.note(fx, place, "reason", { ...this.who(row), reason }, { replaced: opt(row.reason) });
    fx.changed = true;
  }

  /**
   * Only the holder releases; the next in line is granted and told. With `ifReasonPrefix` (a dev server's exit hook that
   * cannot afford a status call first) the release happens only when the caller's stored reason starts with it, case-sensitive
   * and exactly as given; the check and the release are one transaction. Otherwise, or without a hold, nothing changes and
   * nothing is noted: the answer has `released: false` and says why. Without it, not holding is still the 403.
   * `made` is what the holder says was captured (CaptureMade), noted with the release; what cannot be used of it is dropped.
   */
  release(actor: WorldAgent, input: LeaseInput & { ifReasonPrefix?: string; made?: unknown }): ReleaseResult {
    const state = this.office.state();
    const place = this.place(actor, input);
    const prefix = input.ifReasonPrefix;
    if (prefix === "") throw new InboxError(400, "the reason prefix is empty, so it would match every hold: leave it out to release unconditionally", "lease_prefix_empty");
    const skip: { why: string | null } = { why: null };
    const result = this.op(state, place, (fx) => {
      const mine = this.holderRow(place, actor.id);
      if (prefix !== undefined) {
        if (!mine) skip.why = `you hold nothing on ${this.project(place)}'s ${leaseName(place)}`;
        else if (!str(mine.reason).startsWith(prefix)) skip.why = `your hold's reason ${mine.reason == null ? "is empty" : `"${str(mine.reason)}"`} does not start with "${prefix}"`;
        if (skip.why) return;
      }
      if (!mine) this.notHolder(place, actor, "release");
      this.note(fx, place, "release", this.who(mine!), { heldMs: this.since(mine!.granted_at), ...(place.resource === "capture" ? captureMade(input.made).made : {}) });
      this.removeHolder(place, mine!);
      this.fill(fx, place);
    }, actor);
    if (prefix === undefined) return result;
    return skip.why ? { ...result, released: false, text: `Nothing released: ${skip.why}.` } : { ...result, released: true };
  }

  /**
   * What a tool made under the caller's own capture hold, for one that did not take the hold and so does not release it. It
   * is added to what the hold has said before and changes nothing of the hold: not its expiry, reason or place.
   */
  report(actor: WorldAgent, input: LeaseInput & { made?: unknown }): LeaseResult {
    if (input.resource !== "capture") throw new InboxError(400, "only a hold of the capture lease reports what was made", "lease_report_resource");
    const state = this.office.state();
    const place = this.place(actor, input);
    const { made } = captureMade(input.made);
    return this.op(state, place, (fx) => {
      const mine = this.holderRow(place, actor.id);
      if (!mine) this.notHolder(place, actor, "report on");
      if (Object.keys(made).length) this.note(fx, place, "report", this.who(mine!), { ...made });
    }, actor);
  }

  /** Leaves the queue; nothing to do when not in it. */
  leave(actor: WorldAgent, input: LeaseInput): LeaseResult {
    const state = this.office.state();
    const place = this.place(actor, input);
    return this.op(state, place, (fx) => {
      if (this.holderRow(place, actor.id)) throw new InboxError(409, `you hold the ${leaseName(place)}: release it with inbox lease release ${place.resource}`, "lease_held");
      const entry = this.entry(place, actor.id);
      if (!entry) return;
      this.dropEntry(fx, place, entry, "left");
      this.fill(fx, place);
    }, actor);
  }

  /** The holder extends its hold by the project's limit from now; one that has it alone only while nobody waits. */
  renew(actor: WorldAgent, input: LeaseInput): LeaseResult {
    const state = this.office.state();
    const place = this.place(actor, input);
    return this.op(state, place, (fx) => {
      const mine = this.holderRow(place, actor.id);
      if (!mine) this.notHolder(place, actor, "renew");
      const waiting = this.queue(place).length;
      if (Number(mine!.alone) && waiting) throw new InboxError(409, `${waiting} ${waiting > 1 ? "wait" : "waits"} for ${this.project(place)}'s ${leaseName(place)}, and you have every place of it: it is yours until ${clock(str(mine!.expires_at))}, then ask again`, "lease_alone_waited");
      const expiresAt = new Date(this.now().getTime() + this.holdMs(this.lease(place), !!Number(mine!.alone))).toISOString();
      this.db.prepare("UPDATE capture_lease_holders SET expires_at = ? WHERE seq = ?").run(expiresAt, Number(mine!.seq));
      fx.collected.push(str(mine!.lease_id));
      this.note(fx, place, "renew", this.who(mine!), { expiresAt });
    }, actor);
  }

  /**
   * The repository's lead takes the lease from a holder; holder and queue are told, the next is granted.
   * With several holders the lead names one (agent id or name); with one it is that one.
   */
  revoke(actor: WorldAgent, input: LeaseInput & { reason: string; holder?: string }): LeaseResult {
    const state = this.office.state();
    const place = this.place(actor, input);
    this.requireLead(actor, place, state, "revoke");
    const reason = input.reason.trim();
    return this.op(state, place, (fx) => {
      const all = this.holders(place);
      if (!all.length) throw new InboxError(409, `nobody holds ${this.project(place)}'s ${leaseName(place)}`, "lease_free");
      const named = input.holder?.trim().toLowerCase();
      const target = named ? all.find((h) => str(h.agent_id) === input.holder!.trim() || str(h.agent_name).toLowerCase() === named) : all.length === 1 ? all[0] : undefined;
      if (!target) throw new InboxError(named ? 404 : 400, named ? `${input.holder} does not hold ${this.project(place)}'s ${leaseName(place)}; it is held by ${all.map((h) => str(h.agent_name)).join(", ")}` : `${all.length} agents hold ${this.project(place)}'s ${leaseName(place)} (${all.map((h) => str(h.agent_name)).join(", ")}): name the one to revoke with --holder NAME`, named ? "lease_holder_unknown" : "lease_holder_required");
      const holder = this.who(target);
      this.note(fx, place, "revoke", holder, { heldMs: this.since(target.granted_at), reason, by: actor.name, byAgentId: actor.id });
      if (holder.agentId !== actor.id) fx.notices.push([holder.agentId, `${actor.name} revoked your ${leaseName(place)} on ${this.project(place)}: ${reason}. ${LEASE_KINDS[place.resource].stop}; ask again with inbox lease acquire ${place.resource} when you need it.`]);
      this.removeHolder(place, target);
      const next = this.fill(fx, place);
      for (const w of this.queue(place)) {
        fx.notices.push([str(w.agent_id), `${actor.name} revoked ${holder.name}'s ${leaseName(place)} on ${this.project(place)} (${reason}). ${this.after(place, next, "has it now", "It is free")}; you are #${this.position(place, str(w.agent_id))} in line, and the office tells you when it is yours.`]);
      }
    }, actor);
  }

  /** The repository's lead sets how long a hold lasts; it applies to the next grant or renewal. */
  limit(actor: WorldAgent, input: LeaseInput & { minutes: number }): LeaseResult {
    const state = this.office.state();
    const place = this.place(actor, input);
    this.requireLead(actor, place, state, "set the hold limit");
    if (!Number.isInteger(input.minutes) || input.minutes < 1 || input.minutes > MAX_HOLD_MINUTES) throw new InboxError(400, `the hold limit is 1–${MAX_HOLD_MINUTES} minutes`);
    return this.op(state, place, (fx) => {
      this.lease(place);
      this.db.prepare("UPDATE capture_leases SET hold_ms = ? WHERE repo = ? AND resource = ?").run(input.minutes * 60_000, place.repo, place.resource);
      fx.changed = true;
    }, actor);
  }

  /**
   * The repository's lead sets how many agents may hold the lease at once. Raising it grants waiters at
   * once; lowering it never revokes a holder, it only stops granting until the holders are below it.
   */
  setCapacity(actor: WorldAgent, input: LeaseInput & { capacity: number }): LeaseResult {
    const state = this.office.state();
    const place = this.place(actor, input);
    this.requireLead(actor, place, state, "set the capacity of");
    if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > MAX_CAPACITY) throw new InboxError(400, `the capacity is 1–${MAX_CAPACITY} holders`);
    return this.op(state, place, (fx) => {
      this.lease(place);
      this.db.prepare("UPDATE capture_leases SET capacity = ? WHERE repo = ? AND resource = ?").run(input.capacity, place.repo, place.resource);
      fx.changed = true;
      this.fill(fx, place);
    }, actor);
  }

  status(actor: WorldAgent, input: LeaseInput): LeaseResult {
    const state = this.office.state();
    const place = this.place(actor, input);
    return this.op(state, place, () => {}, actor);
  }

  /** Everyone holding or waiting for a lease now, for what needs to know a project has work in flight while its agents sit idle. */
  participants(): Array<{ agentId: string; runTeamId: string | null }> {
    const rows = this.db.prepare("SELECT agent_id, run_team_id FROM capture_lease_holders UNION ALL SELECT agent_id, run_team_id FROM capture_lease_queue").all() as Row[];
    return rows.map((r) => ({ agentId: str(r.agent_id), runTeamId: opt(r.run_team_id) }));
  }

  /** A project's lease of one resource for its team panel: read-only (expiry waits for the next sweep), null when never used. */
  forTeam(teamId: string, resource: LeaseResource = "capture"): LeaseView | null {
    const state = this.office.state();
    const team = state.teams.find((t) => t.id === teamId);
    if (!team) throw new InboxError(404, "no such team");
    const repo = [team.path, ...team.worktrees].map((p) => (p ? this.repoOf(p) : null)).find(Boolean);
    if (!repo) return null;
    const place: Place = { repo: repo.common, root: repo.root, resource };
    if (!this.db.prepare("SELECT 1 FROM capture_leases WHERE repo = ? AND resource = ?").get(place.repo, place.resource)) return null;
    return this.view(place, state);
  }

  /** Expiry and gone holders/waiters for every lease; the service runs it on its 30 s tick. */
  sweep(): void {
    const places = (this.db.prepare("SELECT repo, root, resource FROM capture_leases WHERE EXISTS (SELECT 1 FROM capture_lease_holders h WHERE h.repo = capture_leases.repo AND h.resource = capture_leases.resource) OR EXISTS (SELECT 1 FROM capture_lease_queue q WHERE q.repo = capture_leases.repo AND q.resource = capture_leases.resource)").all() as Row[])
      .map((r) => ({ repo: str(r.repo), root: str(r.root), resource: str(r.resource) as LeaseResource }));
    if (!places.length) return;
    const state = this.office.state();
    const fx = this.effects();
    atomic(this.db, () => { for (const p of places) this.sweepOne(fx, p, state); }, { onCommit: () => this.apply(fx) });
  }

  // ---------------------------------------------------------------------------------------------

  private effects(): Effects { return { notices: [], uncollected: [], collected: [], notes: [], changed: false }; }

  /** One transaction: this lease's sweep, the change, and the answer; effects only after the commit. */
  private op(state: Office, place: Place, change: (fx: Effects) => void, actor: WorldAgent): LeaseResult {
    const fx = this.effects();
    const out = atomic(this.db, () => {
      this.sweepOne(fx, place, state);
      change(fx);
      return this.result(place, state, actor);
    }, { onCommit: () => this.apply(fx) });
    return out;
  }

  /** Never throws: a failing telemetry write or notice leaves the committed lease as it is. */
  private apply(fx: Effects): void {
    for (const u of fx.uncollected) this.uncollected.set(u.leaseId, u);
    for (const id of fx.collected) this.uncollected.delete(id);
    for (const n of fx.notes) {
      try { this.office.telemetry?.note("lease", n.runId, n.teamId, n.detail); } catch { /* telemetry never blocks a lease */ }
      try { this.captures.note(n.detail, this.now().toISOString(), (id) => n.teamId ?? this.office.state().agents.find((a) => a.id === id)?.teamId ?? null); } catch (err) { console.error(`capture record: ${(err as Error).message}`); }
    }
    for (const [agentId, text] of [...fx.notices, ...this.leftUncollected()]) {
      try { this.office.notify(agentId, text); } catch (err) { console.error(`lease notice: ${(err as Error).message}`); }
    }
    if (fx.changed || fx.notes.length || fx.notices.length) {
      try { this.onChange(); } catch { /* only a redraw */ }
    }
  }

  /** The grants nobody collected in COLLECT_MS, for their agents, while the hold is still theirs; each is told once. */
  private leftUncollected(): Array<[string, string]> {
    const at = this.now().getTime();
    for (const [id, asked] of this.askedAgain) if (at - asked > COLLECT_MS) this.askedAgain.delete(id);
    const due = [...this.uncollected.values()].filter((u) => u.due <= at);
    for (const u of due) this.uncollected.delete(u.leaseId);
    return due.filter((u) => this.db.prepare("SELECT 1 FROM capture_lease_holders WHERE lease_id = ?").get(u.leaseId)).map((u) => [u.agentId, u.text]);
  }

  private sweepOne(fx: Effects, place: Place, state: Office): void {
    const at = this.now().getTime();
    this.lease(place);
    for (const w of this.queue(place)) if (this.gone(str(w.agent_id), state, at)) this.dropEntry(fx, place, w, "gone");
    for (const row of this.holders(place)) {
      const holder = this.who(row);
      if (this.gone(holder.agentId, state, at)) {
        this.note(fx, place, "release", holder, { heldMs: this.since(row.granted_at), reason: "gone" });
        this.removeHolder(place, row);
        this.fill(fx, place);
      } else if (Date.parse(str(row.expires_at)) <= at) {
        const minutes = Math.round(this.since(row.granted_at) / 60_000);
        this.note(fx, place, "expire", holder, { heldMs: this.since(row.granted_at) });
        this.removeHolder(place, row);
        const after = this.after(place, this.fill(fx, place), "", "it is free");
        fx.notices.push([holder.agentId, `Your ${leaseName(place)} on ${this.project(place)} expired after ${minutes} min without a release or renewal, and ${after}. ${LEASE_KINDS[place.resource].stop}; ask again with inbox lease acquire ${place.resource}.`]);
        const lead = this.leadFor(place, state);
        if (lead && lead.agentId !== holder.agentId) fx.notices.push([lead.agentId, `${LEASE_KINDS[place.resource].label} lease: ${holder.name}'s hold on ${this.project(place)} expired after ${minutes} min without a release; ${after}.`]);
      }
    }
    // First in line to have it alone, and the others are not done in time: it gives way, and the line behind it moves on.
    for (let first = this.queue(place)[0]; first && Number(first.alone) && first.first_at != null && this.since(first.first_at) >= DRAIN_MINUTES * 60_000 && this.holders(place).length; first = this.queue(place)[0]) {
      const names = this.holders(place).map((h) => str(h.agent_name)).join(" and ");
      this.dropEntry(fx, place, first, "gave way");
      fx.notices.push([str(first.agent_id), `You left the line for ${this.project(place)}'s ${leaseName(place)}: you asked for it alone, and after ${DRAIN_MINUTES} min ${names} still held it, so those waiting behind you are let in. Do not measure now; ask again later with inbox lease acquire ${place.resource} --alone.`]);
      this.fill(fx, place);
    }
    // Free slots with someone waiting (a raised capacity, a restart): the queue moves on.
    if (this.queue(place).length) this.fill(fx, place);
  }

  /** The office's offline rule (no pane, and none it could miss), held for GONE_MS so a restart or switch does not lose a lease. */
  private gone(agentId: string, state: Office, at: number): boolean {
    if (!this.office.presence(agentId)) { this.offlineSince.delete(agentId); return false; }
    const agent = state.agents.find((a) => a.id === agentId);
    if (agent?.paneId && agent.status !== "offline") { this.offlineSince.delete(agentId); return false; }
    const since = this.offlineSince.get(agentId);
    if (since === undefined) { this.offlineSince.set(agentId, at); return false; }
    return at - since >= GONE_MS;
  }

  /** Whether one more may hold it now: an ordinary hold beside others up to the capacity, one alone only when nobody holds it. */
  private open(place: Place, lease: Row, alone: boolean): boolean {
    const holders = this.holders(place);
    return alone ? !holders.length : holders.length < this.capacityOf(lease) && !holders.some((h) => Number(h.alone));
  }

  /** Runs at every question while anyone waits, so it says nothing changed unless something did (a grant is a note). Grants the first in line while a slot is free for it, never one behind it, telling each whose own --wait is not still asking; returns who got one, in order. */
  private fill(fx: Effects, place: Place): Who[] {
    const granted: Who[] = [];
    for (;;) {
      const next = this.db.prepare("SELECT * FROM capture_lease_queue WHERE repo = ? AND resource = ? ORDER BY seq LIMIT 1").get(place.repo, place.resource) as Row | undefined;
      if (!next) break;
      if (!this.open(place, this.lease(place), !!Number(next.alone))) {
        // From here its time to give way counts.
        if (Number(next.alone) && next.first_at == null) {
          this.db.prepare("UPDATE capture_lease_queue SET first_at = ? WHERE seq = ?").run(this.now().toISOString(), Number(next.seq));
          fx.changed = true;
        }
        break;
      }
      this.db.prepare("DELETE FROM capture_lease_queue WHERE seq = ?").run(Number(next.seq));
      const who = this.who(next);
      this.grant(fx, place, who, str(next.joined_at), true);
      granted.push(who);
    }
    return granted;
  }

  /** What happened to the freed slot, for a notice: "it passed to Bo" / "<free>". */
  private after(place: Place, granted: Who[], passed: string, free: string): string {
    if (!granted.length) {
      const first = this.queue(place)[0];
      if (first && Number(first.alone)) return `${free[0] === free[0]!.toUpperCase() ? "It" : "it"} is kept empty for ${str(first.agent_name)}, who is next and has it alone`;
      if (this.capacityOf(this.lease(place)) === 1 || !this.holders(place).length) return free;
      return free[0] === free[0]!.toUpperCase() ? "A slot is free" : "a slot is free";
    }
    const names = granted.map((g) => g.name).join(" and ");
    return passed ? `${names} ${passed}` : `it passed to ${names}`;
  }

  private removeHolder(place: Place, row: Row): void {
    this.db.prepare("DELETE FROM capture_lease_holders WHERE seq = ?").run(Number(row.seq));
  }

  private grant(fx: Effects, place: Place, who: Who, queuedAt: string, tell: boolean): void {
    const now = this.now();
    const lease = this.lease(place);
    const expiresAt = new Date(now.getTime() + this.holdMs(lease, who.alone)).toISOString();
    this.db.prepare(`INSERT INTO capture_lease_holders (repo, resource, lease_id, agent_id, agent_name, run_id, run_team_id, reason, alone, queued_at, granted_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(place.repo, place.resource, who.leaseId, who.agentId, who.name, who.runId, who.runTeamId, who.reason, who.alone ? 1 : 0, queuedAt, now.toISOString(), expiresAt);
    this.note(fx, place, "grant", who, { waitMs: Math.max(0, now.getTime() - Date.parse(queuedAt)), expiresAt });
    if (tell) {
      const minutes = Math.round(this.holdMs(lease, who.alone) / 60_000);
      const capacity = this.capacityOf(lease);
      const slots = capacity > 1 && !who.alone ? ` (${this.holders(place).length} of ${capacity} slots in use)` : "";
      const kind = LEASE_KINDS[place.resource];
      const text = `${kind.label} lease granted: go ahead; release with inbox lease release ${place.resource}. It is ${this.project(place)}'s ${who.alone ? `${kind.thing}, yours alone` : capacity > 1 ? `${kind.thing}, open to ${capacity} holders at once` : `one ${kind.thing}`} (${kind.does}), yours for ${minutes} min until ${clock(expiresAt)}${who.runId ? ` for run ${who.runId}` : ""}${slots}; extend with inbox lease renew ${place.resource}${who.alone ? " while nobody waits" : ""}.`;
      const asked = this.askedAgain.get(who.leaseId);
      if (asked !== undefined && now.getTime() - asked <= COLLECT_MS) fx.uncollected.push({ leaseId: who.leaseId, agentId: who.agentId, text, due: now.getTime() + COLLECT_MS });
      else fx.notices.push([who.agentId, text]);
    }
  }

  private dropEntry(fx: Effects, place: Place, entry: Row, reason: "left" | "gone" | "gave way"): void {
    this.db.prepare("DELETE FROM capture_lease_queue WHERE seq = ?").run(Number(entry.seq));
    this.note(fx, place, "leave", this.who(entry), { reason, waitedMs: this.since(entry.joined_at) });
  }

  private note(fx: Effects, place: Place, action: string, who: Who, extra: Record<string, unknown>): void {
    fx.notes.push({ runId: who.runId, teamId: who.runTeamId, detail: {
      source: "office", action, lease: who.leaseId, holder: who.name, agentId: who.agentId, resource: place.resource, repo: place.repo, ...(who.reason ? { purpose: who.reason } : {}), ...(who.alone ? { alone: true } : {}), ...extra,
    } });
  }

  private notHolder(place: Place, actor: WorldAgent, what: string): never {
    const position = this.position(place, actor.id);
    const names = this.holders(place).map((h) => str(h.agent_name));
    const holder = names.length ? `${names.join(" and ")} ${names.length > 1 ? "hold" : "holds"} it` : "nobody holds it";
    throw new InboxError(403, `only the holder can ${what} ${this.project(place)}'s ${leaseName(place)}, and ${holder}${position ? `; you are #${position} in line (leave with inbox lease leave ${place.resource})` : ""}`, "lease_not_holder");
  }

  private requireLead(actor: WorldAgent, place: Place, state: Office, what: string): void {
    const lead = this.leadFor(place, state);
    if (lead?.agentId === actor.id) return;
    throw new InboxError(403, lead ? `only ${lead.name}, the lead for ${this.project(place)}, can ${what} its ${leaseName(place)}` : `nobody leads a standing team for ${this.project(place)} (or its main checkout's project), so nobody can ${what} its ${leaseName(place)}`, "lease_lead_required");
  }

  /**
   * The lead of the standing team working in this repository (its path or a lane in it), such as
   * Mission Control; for a repository without one, the lead of the project at its main checkout.
   */
  private leadFor(place: Place, state: Office): { agentId: string; name: string } | null {
    const inRepo = (t: Team) => [t.path, ...t.worktrees].some((p) => p && this.repoOf(p)?.common === place.repo);
    const team = state.teams.find((t) => t.standing && inRepo(t))
      ?? state.teams.find((t) => !t.standing && t.path && this.repoOf(t.path)?.common === place.repo && this.repoOf(t.path)?.top === place.root);
    const lead = team ? state.agents.find((a) => a.teamId === team.id && a.role === "lead") : undefined;
    return lead ? { agentId: lead.id, name: lead.name } : null;
  }

  private runFor(actor: WorldAgent, runId: string): { id: string; teamId: string } {
    const row = this.db.prepare("SELECT team_id, snapshot FROM pipeline_runs WHERE id = ?").get(runId) as Row | undefined;
    if (!row) throw new InboxError(404, `no pipeline run ${runId}`, "lease_run_unknown");
    let teamId = str(row.team_id);
    try { teamId = str((JSON.parse(str(row.snapshot)) as { teamId?: string }).teamId) || teamId; } catch { /* the column says */ }
    if (!actor.teamId || teamId !== actor.teamId) throw new InboxError(403, `run ${runId} belongs to another team`, "lease_run_other_team");
    return { id: runId, teamId };
  }

  private place(actor: WorldAgent, input: LeaseInput): Place {
    const at = input.path ?? actor.cwd;
    if (!at) throw new InboxError(400, "run this inside a checkout of the project, or pass --repo PATH", "lease_repo_unknown");
    const repo = this.repoOf(at);
    if (!repo) throw new InboxError(409, `${at} is not inside a Git checkout`, "lease_repo_unknown");
    return { repo: repo.common, root: repo.root, resource: input.resource };
  }

  private repoOf(path: string): Repo | null {
    const at = this.now().getTime();
    const known = this.repos.get(path);
    if (known && at - known.at < REPO_CACHE_MS) return known.repo;
    let repo: Repo | null = null;
    try { repo = existsSync(path) ? (this.office.repository ?? repository)(path) : null; } catch { repo = null; }
    this.repos.set(path, { at, repo });
    return repo;
  }

  private lease(place: Place): Row {
    this.db.prepare("INSERT OR IGNORE INTO capture_leases (repo, resource, root) VALUES (?, ?, ?)").run(place.repo, place.resource, place.root);
    return this.db.prepare("SELECT * FROM capture_leases WHERE repo = ? AND resource = ?").get(place.repo, place.resource) as Row;
  }

  private queue(place: Place): Row[] {
    return this.db.prepare("SELECT * FROM capture_lease_queue WHERE repo = ? AND resource = ? ORDER BY seq").all(place.repo, place.resource) as Row[];
  }

  private entry(place: Place, agentId: string): Row | undefined {
    return this.db.prepare("SELECT * FROM capture_lease_queue WHERE repo = ? AND resource = ? AND agent_id = ?").get(place.repo, place.resource, agentId) as Row | undefined;
  }

  private position(place: Place, agentId: string): number | null {
    const i = this.queue(place).findIndex((w) => str(w.agent_id) === agentId);
    return i < 0 ? null : i + 1;
  }

  /** Everyone holding the lease, in grant order. */
  private holders(place: Place): Row[] {
    return this.db.prepare("SELECT * FROM capture_lease_holders WHERE repo = ? AND resource = ? ORDER BY seq").all(place.repo, place.resource) as Row[];
  }

  private holderRow(place: Place, agentId: string): Row | undefined {
    return this.db.prepare("SELECT * FROM capture_lease_holders WHERE repo = ? AND resource = ? AND agent_id = ?").get(place.repo, place.resource, agentId) as Row | undefined;
  }

  private capacityOf(lease: Row): number {
    return Math.max(1, Number(lease.capacity ?? 1));
  }

  /** A holder row and a queue row name the same things. */
  private who(row: Row): Who {
    return { leaseId: str(row.lease_id), agentId: str(row.agent_id), name: str(row.agent_name), runId: opt(row.run_id), runTeamId: opt(row.run_team_id), reason: opt(row.reason), alone: !!Number(row.alone) };
  }

  /** The lead's limit, or the resource's own default (capture 30 min, land 45); one who has it alone gets at most ALONE_MINUTES. */
  private holdMs(lease: Row, alone = false): number {
    if (alone) return Math.min(this.holdMs(lease), ALONE_MINUTES * 60_000);
    return lease.hold_ms == null ? LEASE_KINDS[str(lease.resource) as LeaseResource].holdMinutes * 60_000 : Number(lease.hold_ms);
  }

  private since(iso: unknown): number {
    return Math.max(0, this.now().getTime() - Date.parse(str(iso)));
  }

  private project(place: Place): string {
    return basename(place.root);
  }

  private view(place: Place, state: Office): LeaseView {
    const lease = this.lease(place);
    const name = (id: string, stored: string) => state.agents.find((a) => a.id === id)?.name ?? stored;
    const holders = this.holders(place).map((h) => ({ agentId: str(h.agent_id), name: name(str(h.agent_id), str(h.agent_name)), leaseId: str(h.lease_id),
      since: str(h.granted_at), expiresAt: str(h.expires_at), runId: opt(h.run_id), reason: opt(h.reason), ...(Number(h.alone) ? { alone: true as const } : {}) }));
    const first = this.queue(place)[0];
    return {
      resource: place.resource, repo: place.repo, root: place.root, project: this.project(place),
      holder: holders[0] ?? null, holders, capacity: this.capacityOf(lease),
      queue: this.queue(place).map((w, i) => ({ agentId: str(w.agent_id), name: name(str(w.agent_id), str(w.agent_name)), leaseId: str(w.lease_id),
        position: i + 1, since: str(w.joined_at), runId: opt(w.run_id), reason: opt(w.reason), ...(Number(w.alone) ? { alone: true as const } : {}) })),
      ...(first && Number(first.alone) && first.first_at != null ? { draining: { name: name(str(first.agent_id), str(first.agent_name)), until: new Date(Date.parse(str(first.first_at)) + DRAIN_MINUTES * 60_000).toISOString() } } : {}),
      holdMinutes: Math.round(this.holdMs(lease) / 60_000),
      lead: this.leadFor(place, state),
    };
  }

  private result(place: Place, state: Office, actor: WorldAgent): LeaseResult {
    const view = this.view(place, state);
    const mine = view.holders.find((h) => h.agentId === actor.id);
    const waiting = view.queue.find((w) => w.agentId === actor.id);
    const you: LeaseResult["you"] = mine ? { state: "held", position: null, leaseId: mine.leaseId }
      : waiting ? { state: "queued", position: waiting.position, leaseId: waiting.leaseId } : { state: "none", position: null, leaseId: null };
    const line = (w: { name: string; runId: string | null; alone?: true }) => `${w.name}${w.runId ? ` (run ${w.runId})` : ""}${w.alone ? ", alone" : ""}`;
    const queue = view.queue.length ? ` In line: ${view.queue.map((w) => `${w.position}. ${line(w)}`).join(", ")}.${view.draining ? ` Nobody else is let in until ${view.draining.name} has had it alone, or gives way at ${clock(view.draining.until)}.` : ""}` : " Nobody is waiting.";
    const taken = view.holders[0]?.alone ? "no other place is given" : `${view.holders.length} of ${view.capacity} slots in use`;
    const held = view.holders.length === 0 ? `${view.project}'s ${leaseName(place)} is free.`
      : view.capacity === 1 && view.holders.length === 1 ? `${line(view.holder!)} holds ${view.project}'s ${leaseName(place)} since ${clock(view.holder!.since)}, until ${clock(view.holder!.expiresAt)}.`
      : `${view.holders.map((h) => `${line(h)} (since ${clock(h.since)}, until ${clock(h.expiresAt)})`).join(", ")} ${view.holders.length > 1 ? "hold" : "holds"} ${view.project}'s ${leaseName(place)} (${taken}).`;
    const slots = view.capacity > 1 && mine ? ` (${taken})` : "";
    const text = mine
      ? `You hold ${view.project}'s ${leaseName(place)} (since ${clock(mine.since)}, until ${clock(mine.expiresAt)}${mine.runId ? `, run ${mine.runId}` : ""})${slots}: go ahead; release with inbox lease release ${place.resource} as soon as you are done, or extend with inbox lease renew ${place.resource}${mine.alone ? " while nobody waits" : ""}.${queue}`
      : waiting
        ? `${held} You are #${waiting.position} in line: ${LEASE_KINDS[place.resource].wait}; the office tells you when it is yours.${queue}`
        : `${held}${queue}`;
    return { ...view, you, text: `${text} Hold limit ${view.holdMinutes} min${view.capacity > 1 ? `; capacity ${view.capacity}` : ""}${view.lead ? `; lead ${view.lead.name}` : ""}.` };
  }
}
