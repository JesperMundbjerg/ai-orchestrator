// Who the office can call gone while herdr does not answer. It runs its own sessions, so it knows by itself when one of those
// has ended; whether an agent in a terminal still runs only herdr can say. So each agent's record keeps where it was last
// seen running (`world_agents.ran_in`, written by the roster), and silence from herdr leaves only the others in doubt.

import type { DatabaseSync } from "node:sqlite";
import type { AgentSource } from "./agent-source.ts";

const NOBODY: ReadonlySet<string> = new Set();

/**
 * The agents that may run without the office seeing it: nobody while herdr answers (or there is none configured); otherwise
 * everyone not last seen in the office, and one whose session the office has not taken up again yet (it has just started).
 */
export function mayRunUnseen(db: DatabaseSync, source: Pick<AgentSource, "available"> | null | undefined): ReadonlySet<string> {
  if (!source || source.available()) return NOBODY;
  return new Set(db.prepare(`SELECT id FROM world_agents a WHERE a.ran_in IS NOT 'office'
    OR EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.agent_id = a.id AND s.state NOT IN ('ended', 'cut'))`).all().map((r) => String(r.id)));
}
