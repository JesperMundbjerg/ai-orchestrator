// How long a lead's answer waits while the member it is for works: a message from a lead to a member of its own team, on a
// thread where the last word between the two was the member's, sent while that member was in a turn. Left out: what its
// sender marked `fyi` (held on purpose) or `urgent` (never held), what failed, and what a stop held (below).
//
// Read only from the office's records: the messages and their deliveries, and the run records (runs.ts) for who was in a
// turn when, so it can be measured again after Claude has removed its transcripts. Nothing of a message's text is read.

import type { DatabaseSync } from "node:sqlite";

/** An answer read later than this after it was sent is late. */
export const LATE_MS = 5 * 60_000;
const DAY = 86_400_000;

export interface LeadAnswer {
  /** The project the member's run is filed under. */
  project: string;
  at: number;
  late: boolean;
}

type Row = Record<string, unknown>;
/** A member's turn: `to` is its end, and `stoppedAt` that end when an error ended it (a usage limit, no connection). */
interface Turn { key: string; teamId: string; project: string | null; from: number; to: number; stoppedAt: number | null; working: boolean }

/** The answers sent in [from, to), as of `asOf`: one not read yet is late once it has waited over LATE_MS, and is no sample before. */
export function readLeadAnswers(db: DatabaseSync, from: number, to: number, asOf: number): LeadAnswer[] {
  // Who leads each team, or did: a finished team's agents are in its finished record and its run records only.
  const leads = new Set((db.prepare(`SELECT team_id, id FROM world_agents WHERE role = 'lead' AND team_id IS NOT NULL
    UNION SELECT team_id, lead_agent_id FROM finished_projects WHERE lead_agent_id IS NOT NULL
    UNION SELECT team_id, agent_id FROM finished_sessions WHERE role = 'lead'
    UNION SELECT team_id, agent_id FROM run_sessions WHERE role = 'lead' AND team_id IS NOT NULL AND agent_id IS NOT NULL`).all() as Row[])
    .map((r) => `${r.team_id} ${r.id}`));
  const turns = new Map<string, Turn[]>();
  // From a day before the window: a turn under way when it opens may have written nothing for a while.
  for (const r of db.prepare(`SELECT s.agent_id, s.team_id, s.project, r.session_key, r.started_at, r.ended_at, r.status FROM runs r JOIN run_sessions s ON s.session_key = r.session_key
    WHERE s.agent_id IS NOT NULL AND s.team_id IS NOT NULL AND r.ended_at >= ? ORDER BY r.started_at`).all(from - DAY) as Row[]) {
    const mine = turns.get(String(r.agent_id)) ?? [];
    const end = Number(r.ended_at);
    mine.push({ key: String(r.session_key), teamId: String(r.team_id), project: r.project == null ? null : String(r.project), from: Number(r.started_at), to: end,
      stoppedAt: r.status === "error" ? end : null, working: r.status === "working" });
    turns.set(String(r.agent_id), mine);
  }
  // A run nothing ended lasts until its session's next prompt, and the latest one until now: its `ended_at` is only its last line.
  for (const mine of turns.values()) mine.forEach((t, i) => { if (t.working) t.to = mine.slice(i + 1).find((n) => n.key === t.key)?.from ?? (i === mine.length - 1 ? Infinity : t.to); });

  const rows = db.prepare(`SELECT m.from_agent_id, m.created_at, d.agent_id, d.state, d.updated_at FROM messages m JOIN message_deliveries d ON d.message_id = m.id
    WHERE m.created_at >= ? AND m.created_at < ? AND m.from_agent_id IS NOT NULL AND m.from_office = 0 AND m.fyi = 0 AND m.urgent = 0 AND d.state != 'failed'
      AND (SELECT p.from_agent_id FROM messages p JOIN message_deliveries pd ON pd.message_id = p.id WHERE p.thread_id = m.thread_id AND p.rowid < m.rowid AND p.from_office = 0
        AND ((p.from_agent_id = d.agent_id AND pd.agent_id = m.from_agent_id) OR (p.from_agent_id = m.from_agent_id AND pd.agent_id = d.agent_id))
        ORDER BY p.rowid DESC LIMIT 1) = d.agent_id`).all(new Date(from).toISOString(), new Date(to).toISOString()) as Row[];
  const out: LeadAnswer[] = [];
  for (const r of rows) {
    const mine = turns.get(String(r.agent_id)) ?? [];
    const at = Date.parse(String(r.created_at));
    const turn = mine.find((t) => t.from <= at && at < t.to);
    if (!turn || turn.project === null || !leads.has(`${turn.teamId} ${r.from_agent_id}`) || leads.has(`${turn.teamId} ${r.agent_id}`)) continue;
    const readAt = r.state === "delivered" ? Date.parse(String(r.updated_at)) : null;
    const until = readAt ?? asOf;
    // Its turn stopped on an error and that alone made the answer late: a usage limit's hold, which no delivery can shorten.
    if (mine.some((t) => t.stoppedAt !== null && t.stoppedAt >= at && until - t.stoppedAt > LATE_MS)) continue;
    const late = until - at > LATE_MS;
    if (readAt !== null || late) out.push({ project: turn.project, at, late });
  }
  return out;
}
