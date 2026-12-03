// The team records: reading them (a project whose worktree has gone is over), making one, naming one, forgetting one, and
// adopting a worktree seen for the first time as a project. A team's lead role and merge instruction are kept here with it.
// What a team does (creating through herdr, finishing, merging) is teams.ts; who is on it is the roster.

import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { Team } from "../shared/types.ts";
import { atomic } from "./store/atomic.ts";
import { InboxError } from "./errors.ts";
import { LeadRoles } from "./leadrole.ts";
import { MergeInstructions } from "./unlanded-merge.ts";
import type { Pipelines } from "./pipelines/store.ts";
import { nameFor, type Checkout } from "./worktrees.ts";

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));

export interface TeamStoreDeps {
  /** Its pipeline runs stay, archived, when a team goes (built after the store, so read when needed). */
  pipelines: () => Pick<Pipelines, "archiveTeam">;
  /** Something about the office changed. */
  onChange: (reason: string) => void;
}

export class TeamStore {
  private db: DatabaseSync;
  private now: () => Date;
  private pipelines: () => Pick<Pipelines, "archiveTeam">;
  private onChange: (reason: string) => void;
  /** Each team's lead role setting (leadrole.ts). */
  readonly leadRoles: LeadRoles;
  /** Each team's merge instruction (unlanded-merge.ts). */
  readonly mergeInstructions: MergeInstructions;

  constructor(db: DatabaseSync, now: () => Date, deps: TeamStoreDeps) {
    this.db = db;
    this.now = now;
    this.pipelines = deps.pipelines;
    this.onChange = deps.onChange;
    this.leadRoles = new LeadRoles(db);
    this.mergeInstructions = new MergeInstructions(db);
  }

  /**
   * The teams, without projects whose worktree has gone: removed outside the office, the project is over.
   * A lane whose folder has gone is let go the same way; only the record goes.
   */
  teams(write = true): Team[] {
    const lanes = new Map<string, string[]>();
    for (const r of this.db.prepare("SELECT path, team_id FROM team_worktrees ORDER BY added_at, path").all() as Row[]) {
      if (!existsSync(str(r.path))) {
        if (write) this.db.prepare("DELETE FROM team_worktrees WHERE path = ?").run(str(r.path));
        continue;
      }
      lanes.set(str(r.team_id), [...(lanes.get(str(r.team_id)) ?? []), str(r.path)]);
    }
    const teams = (this.db.prepare("SELECT * FROM teams ORDER BY standing DESC, created_at, name").all() as Row[]).map((r): Team => ({
      id: str(r.id),
      name: str(r.name),
      purpose: str(r.purpose),
      handsTo: r.hands_to == null ? null : str(r.hands_to),
      path: r.path == null ? null : str(r.path),
      branch: r.branch == null ? null : str(r.branch),
      standing: Boolean(r.standing),
      worktrees: lanes.get(str(r.id)) ?? [],
      createdAt: str(r.created_at),
      leadRole: this.leadRoles.get(str(r.id)).text,
      leadRolePath: this.leadRoles.get(str(r.id)).path,
      mergeInstruction: this.mergeInstructions.get(str(r.id)).text,
      mergeInstructionPath: this.mergeInstructions.get(str(r.id)).path,
    }));
    const gone = teams.filter((t) => t.path && !existsSync(t.path));
    if (write) for (const t of gone) this.forget(t, { reason: "missing" });
    return teams.filter((t) => !gone.includes(t));
  }

  insert(t: Omit<Team, "id" | "createdAt" | "worktrees" | "leadRole" | "leadRolePath" | "leadRoleProblem" | "mergeInstruction" | "mergeInstructionPath" | "mergeInstructionProblem">): Team {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO teams (id, name, purpose, hands_to, path, branch, standing, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, t.name, t.purpose, t.handsTo, t.path, t.branch, t.standing ? 1 : 0, this.now().toISOString());
    return this.team(id);
  }

  /** Agents address teams by name, so two teams never share one. */
  name(value: string | undefined, id: string | null): string {
    const name = value?.trim();
    if (!name) throw new InboxError(400, "a project needs a name");
    if (this.teams().some((t) => t.id !== id && t.name.toLowerCase() === name.toLowerCase())) throw new InboxError(409, `there is already a project or team called ${name}`, "name_taken");
    return name;
  }

  /** A worktree seen for the first time becomes a project, named after its folder. */
  adopt(checkout: Checkout, teams: Team[]): Team {
    let name = nameFor(checkout);
    for (let n = 2; teams.some((t) => t.name.toLowerCase() === name.toLowerCase()); n++) name = `${nameFor(checkout)} ${n}`;
    const team = this.insert({ name, purpose: "", handsTo: null, path: checkout.top, branch: checkout.branch, standing: false });
    teams.push(team);
    return team;
  }

  /**
   * Removes a team; anyone still on it goes back to the lounge with their name and face. Its
   * pipeline runs stay, archived: a team going (even a checkout seen missing) never erases history.
   */
  forget(team: Team, why: { reason: "deleted" | "missing" }): void {
    const forget = () => {
      this.pipelines().archiveTeam(team.id, { reason: why.reason, teamName: team.name });
      this.db.prepare("UPDATE world_agents SET team_id = NULL, role = 'member' WHERE team_id = ?").run(team.id);
      this.db.prepare("DELETE FROM teams WHERE id = ?").run(team.id);
    };
    // teams() can be read inside another transaction: then this is a savepoint in it, announced after its commit.
    atomic(this.db, forget, { onCommit: () => this.onChange("world") });
  }

  team(id: string): Team {
    const found = this.teams(false).find((t) => t.id === id);
    if (!found) throw new InboxError(404, `no team ${id}`);
    return found;
  }
}
