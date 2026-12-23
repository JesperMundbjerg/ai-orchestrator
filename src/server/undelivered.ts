// Observation only: never claim, change or retry a delivery. Queue age is its updated_at,
// so an explicit Retry starts a new wait. The latch (the nudge `undelivered:<agent>`) and founder line commit together.
import type { DatabaseSync } from "node:sqlite";
import { atomic } from "./store/atomic.ts";
import { Nudges } from "./nudges.ts";
import type { WorldAgent, WorldState } from "../shared/types.ts";
import type { OfficeNotices } from "./notices.ts";

const WAIT_MS = 10 * 60_000;

/** Queued deliveries to one agent the office knows is gone, with who sent each. `sender` is null for the founder or the office. */
export interface GoneDeliveries {
  agentId: string;
  name: string;
  removed: boolean;
  senders: Array<{ sender: string | null; office: boolean; count: number }>;
  messageIds: string[];
}

/** Whether a queued delivery (`m.*`, `agent_id`) waits by the office's own choice, for a turn something else starts: nobody is told of it. */
export type Holds = (row: Record<string, unknown>) => boolean;

export class Undelivered {
  private db: DatabaseSync;
  private free: ReadonlySet<WorldAgent["status"]>;
  private nudges: Nudges;
  /** Asked once per look, for that look's rule. */
  private holding: () => Holds;
  constructor(db: DatabaseSync, free: ReadonlySet<WorldAgent["status"]>, nudges = new Nudges(db), holding: () => Holds = () => () => false) {
    this.db = db;
    this.free = free;
    this.nudges = nudges;
    this.holding = holding;
  }

  /** What waits for each agent that ought to have been typed: how many, and since when the oldest. */
  private queues(): Map<string, { n: number; oldest: string }> {
    const rows = this.db.prepare("SELECT m.*, d.agent_id, d.updated_at AS queued_at FROM message_deliveries d JOIN messages m ON m.id = d.message_id WHERE d.state = 'queued'").all() as Array<Record<string, unknown>>;
    const out = new Map<string, { n: number; oldest: string }>();
    if (!rows.length) return out;
    const held = this.holding();
    for (const row of rows) {
      if (held(row)) continue;
      const agentId = String(row.agent_id), at = String(row.queued_at);
      const queue = out.get(agentId);
      out.set(agentId, { n: (queue?.n ?? 0) + 1, oldest: queue && queue.oldest < at ? queue.oldest : at });
    }
    return out;
  }

  /** Called by the sender as well as the poll, so a drain between polls rearms immediately: the agent's episode is over. */
  drained(at = Date.now()): void {
    const open = this.nudges.openSubjects("undelivered");
    if (!open.length) return;
    const queued = this.queues();
    for (const agentId of open) if (!queued.has(agentId)) this.nudges.resolve(`undelivered:${agentId}`, at);
  }

  /**
   * Agents whose queued deliveries can never be typed: removed from the office, or not seen
   * running (or holding a task) for `graceMs`, which the office sets to how long a pane keeps its
   * record while nothing runs there. Without a grace period only the removed count.
   * Never an agent that is running, being switched (`held`), a team's lead (which waits to
   * return or be replaced by the founder's choice, leadwatch) or a standing team's member (recovered onto a
   * replacement with `inbox lane`, which then gets what waited). Observation only: the caller fails the rows.
   */
  gone(state: WorldState, at: number, held: ReadonlySet<string>, graceMs: number | null, removing: ReadonlySet<string> = new Set()): GoneDeliveries[] {
    const running = new Set(state.agents.filter((a) => a.paneId).map((a) => a.id));
    const rows = this.db.prepare(`SELECT d.message_id, d.agent_id, a.name, a.removed, a.role, a.team_id, t.standing, a.last_seen_at,
        m.from_agent_id, m.from_office FROM message_deliveries d
      JOIN messages m ON m.id = d.message_id JOIN world_agents a ON a.id = d.agent_id LEFT JOIN teams t ON t.id = a.team_id
      WHERE d.state = 'queued' ORDER BY m.rowid`).all() as Array<Record<string, unknown>>;
    const out = new Map<string, GoneDeliveries>();
    for (const r of rows) {
      const agentId = String(r.agent_id);
      if (!removing.has(agentId) && (running.has(agentId) || held.has(agentId))) continue;
      const removed = Boolean(r.removed) || removing.has(agentId);
      const away = Date.parse(String(r.last_seen_at ?? ""));
      if (!removed && ((r.role === "lead" && r.team_id) || r.standing || graceMs === null || !(away <= at - graceMs))) continue;
      const entry = out.get(agentId) ?? { agentId, name: String(r.name), removed, senders: [], messageIds: [] };
      out.set(agentId, entry);
      entry.messageIds.push(String(r.message_id));
      const sender = r.from_agent_id ? String(r.from_agent_id) : null;
      const office = Boolean(r.from_office);
      const known = entry.senders.find((s) => s.sender === sender && s.office === office);
      if (known) known.count++;
      else entry.senders.push({ sender, office, count: 1 });
    }
    return [...out.values()];
  }

  tick(state: WorldState, at: number, notices: OfficeNotices): boolean {
    let changed = false;
    atomic(this.db, () => {
      this.drained(at);
      for (const [agentId, q] of this.queues()) {
        const agent = state.agents.find((a) => a.id === agentId);
        const age = at - Date.parse(q.oldest);
        if (!agent || !this.free.has(agent.status) || age <= WAIT_MS || !Number.isFinite(age)) continue;
        // Once per episode: until the agent's queue drains.
        if (!this.nudges.due(`undelivered:${agent.id}`, at)) continue;
        this.nudges.say(`undelivered:${agent.id}`, { target: "founder", stage: 1, at, cooldownMs: null });
        const project = state.teams.find((t) => t.id === agent.teamId)?.name ?? agent.project ?? "no project";
        notices.record(`${agent.name}: messages undelivered`,
          `${agent.name} (${project}) is free but ${q.n} messages have waited ${Math.floor(age / 60_000)} minutes undelivered.`, [agent.id], at);
        changed = true;
      }
    });
    return changed;
  }
}
