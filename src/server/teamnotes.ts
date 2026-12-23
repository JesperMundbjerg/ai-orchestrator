// Each team's own folder under <data>/handoffs, where the team's lead in the office writes its notes (the founder, 23 Dec:
// "Yes, notes in their own team's folder"; the check of a write is src/shared/lead-seat.ts). The office decides which one it
// is, from the team and never from what a lead says: the team's name as a folder name, the way the folders made by hand
// were named (agent-office, office-visuals). It is kept once decided, so a renamed team keeps its folder and nobody gets it
// by taking the old name.
import type { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { projectSlug } from "../shared/slug.ts";

const KEY = "team.notes:";
/** Folders there that are the office's own (switch.ts). */
const RESERVED = ["switch"];

export class TeamNotes {
  private readonly db: DatabaseSync;
  private readonly root: string;
  constructor(db: DatabaseSync, dataDir: string) {
    this.db = db;
    this.root = join(dataDir, "handoffs");
  }

  /** The team's folder; null for a team the office does not have. */
  folder(teamId: string): string | null {
    const name = this.names().get(teamId);
    return name ? join(this.root, name) : null;
  }

  /** Makes the team's folder, so a lead can look in it before its first note. */
  ready(teamId: string): void {
    const folder = this.folder(teamId);
    if (folder) mkdirSync(folder, { recursive: true });
  }

  /**
   * Every team's folder name. Teams without one get theirs now, the oldest first, so of two names that read alike the older
   * team has the plain one. A finished team's folder goes to a team of the same name, as when a project is started again.
   */
  private names(): Map<string, string> {
    const teams = this.db.prepare("SELECT id, name FROM teams ORDER BY created_at, id").all() as { id: string; name: string }[];
    const kept = this.db.prepare("SELECT value FROM office_settings WHERE key = ?");
    const out = new Map<string, string>();
    for (const t of teams) {
      const row = kept.get(KEY + t.id) as { value: string } | undefined;
      if (row) out.set(t.id, JSON.parse(row.value) as string);
    }
    const taken = new Set([...RESERVED, ...out.values()]);
    for (const t of teams) {
      if (out.has(t.id)) continue;
      const plain = projectSlug(t.name) || "team";
      let name = plain;
      for (let n = 2; taken.has(name); n++) name = `${plain}-${n}`;
      this.db.prepare("INSERT INTO office_settings (key, value, updated_at) VALUES (?, ?, ?)").run(KEY + t.id, JSON.stringify(name), new Date().toISOString());
      taken.add(name);
      out.set(t.id, name);
    }
    return out;
  }
}

/**
 * The notes folder of the team a session leads now (`make`: it is made too). Its agent says which, once the office knows
 * whose the session is; before that, the team it was opened for. None for an agent that leads no team.
 */
export function ledNotes(notes: TeamNotes, agent: (id: string) => { role: string; teamId: string | null } | null) {
  return (session: { agentId: string | null; teamId: string | null }, make: boolean): string | null => {
    const known = session.agentId ? agent(session.agentId) : null;
    const team = session.agentId ? (known?.role === "lead" ? known.teamId : null) : session.teamId;
    if (!team) return null;
    if (make) notes.ready(team);
    return notes.folder(team);
  };
}
