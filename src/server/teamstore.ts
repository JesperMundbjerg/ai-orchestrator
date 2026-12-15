// The team records: reading them (a folder that has gone missing is held for a while, then forgotten), making one, naming
// one, forgetting one, and adopting a worktree seen for the first time as a project. A team's lead role and merge instruction are kept here with it.
// What a team does (creating through herdr, finishing, merging) is teams.ts; who is on it is the roster.

import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { CrewWorktree, Team } from "../shared/types.ts";
import { atomic } from "./store/atomic.ts";
import { InboxError } from "./errors.ts";
import { LeadRoles } from "./leadrole.ts";
import { MergeInstructions } from "./unlanded-merge.ts";
import type { Pipelines } from "./pipelines/store.ts";
import { nameFor, type Checkout } from "./worktrees.ts";

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));

/**
 * How long a team keeps a folder (its own worktree or a lane) that has gone missing before it may forget it; it keeps it
 * longer while a running agent works inside (founder, 2026-12-13: "keep a vanished project for 10 minutes, and while its
 * agents still run, then forget it").
 */
export const MISSING_GRACE_MS = 10 * 60_000;

/** Whether the folder `cwd` is `path` or inside it. */
export const within = (cwd: string | null | undefined, path: string): boolean => !!cwd && (cwd === path || cwd.startsWith(`${path}/`));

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
   * The teams, each with the folders it holds while they are missing (`missing`). A project's worktree, or a lane, whose
   * folder has gone is not forgotten at once: a folder moved to the Trash and back, or renamed away and back, is the same
   * team again, with its id, settings, lanes, runs and agents. When a folder is first seen missing that time is recorded
   * (`missing_since`, so a restart goes on counting from then), and it is cleared once the folder is back. The team (or
   * only the lane) is forgotten when its folder has been missing for `MISSING_GRACE_MS` **and** no running agent works
   * inside it: only on a reconcile that knows who runs (`running`, the working folders of every running agent); without
   * it nothing is forgotten. A held lane whose path has become another team's own worktree is let go at once.
   */
  teams(write = true, running?: readonly string[]): Team[] {
    const now = this.now().getTime();
    const due = (since: string, path: string) => write && running !== undefined && now - Date.parse(since) >= MISSING_GRACE_MS && !running.some((cwd) => within(cwd, path));
    const rows = this.db.prepare("SELECT * FROM teams ORDER BY standing DESC, created_at, name").all() as Row[];
    const own = new Set(rows.flatMap((r) => (r.path == null ? [] : [str(r.path)])));
    const lanes = new Map<string, string[]>();
    const crew = new Map<string, CrewWorktree[]>();
    const missing = new Map<string, Array<{ path: string; since: string }>>();
    for (const r of this.db.prepare("SELECT path, team_id, missing_since, crew, dev_port FROM team_worktrees ORDER BY added_at, path").all() as Row[]) {
      const [path, teamId] = [str(r.path), str(r.team_id)];
      const since = this.seen("team_worktrees", "path", path, path, r.missing_since, write);
      // A worktree whose record goes frees its dev server port with it.
      if (since && (due(since, path) || (write && own.has(path)))) {
        this.db.prepare("DELETE FROM team_worktrees WHERE path = ?").run(path);
        continue;
      }
      lanes.set(teamId, [...(lanes.get(teamId) ?? []), path]);
      if (Number(r.crew) === 1) crew.set(teamId, [...(crew.get(teamId) ?? []), { path, devPort: r.dev_port == null ? null : Number(r.dev_port) }]);
      if (since) missing.set(teamId, [...(missing.get(teamId) ?? []), { path, since }]);
    }
    const teams: Team[] = [];
    for (const r of rows) {
      const id = str(r.id);
      const path = r.path == null ? null : str(r.path);
      const since = path ? this.seen("teams", "id", id, path, r.missing_since, write) : null;
      const team: Team = {
        id,
        name: str(r.name),
        purpose: str(r.purpose),
        handsTo: r.hands_to == null ? null : str(r.hands_to),
        path,
        branch: r.branch == null ? null : str(r.branch),
        standing: Boolean(r.standing),
        worktrees: lanes.get(id) ?? [],
        crewWorktrees: crew.get(id) ?? [],
        missing: [...(since && path ? [{ path, since }] : []), ...(missing.get(id) ?? [])],
        createdAt: str(r.created_at),
        leadRole: this.leadRoles.get(id).text,
        leadRolePath: this.leadRoles.get(id).path,
        mergeInstruction: this.mergeInstructions.get(id).text,
        mergeInstructionPath: this.mergeInstructions.get(id).path,
      };
      if (since && path && due(since, path)) this.forget(team, { reason: "missing" });
      else teams.push(team);
    }
    return teams;
  }

  /**
   * When `path` (a team's own worktree or a lane, the row `key` = `value` of `table`) was first seen missing: null while
   * it is there. Recorded once and cleared once it is back, when writing; a read of a folder not yet recorded says now.
   */
  private seen(table: "teams" | "team_worktrees", key: "id" | "path", value: string, path: string, recorded: unknown, write: boolean): string | null {
    const there = existsSync(path);
    if (there ? recorded == null : recorded != null) return there ? null : str(recorded);
    const at = there ? null : this.now().toISOString();
    // The board marks it (or stops marking it) at once: announced after the commit, as forgetting is.
    if (write) atomic(this.db, () => { this.db.prepare(`UPDATE ${table} SET missing_since = ? WHERE ${key} = ?`).run(at, value); }, { onCommit: () => this.onChange("world") });
    return at;
  }

  /** The team that owns `path`, as its own worktree or a lane, whether the folder is there or held missing. */
  owner(path: string): Team | undefined {
    return this.teams(false).find((t) => t.path === path || t.worktrees.includes(path));
  }

  insert(t: Omit<Team, "id" | "createdAt" | "worktrees" | "crewWorktrees" | "missing" | "leadRole" | "leadRolePath" | "leadRoleProblem" | "mergeInstruction" | "mergeInstructionPath" | "mergeInstructionProblem">): Team {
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
   * Removes a team; anyone still on it is let go, marked as having left an ended team (`left_team_at`): the roster takes
   * them out of the office once nothing runs behind them, and one still running waits in the lounge until it stops. Its
   * pipeline runs stay, archived: a team going (even a checkout seen missing) never erases history.
   */
  forget(team: Team, why: { reason: "deleted" | "missing" }): void {
    const forget = () => {
      this.pipelines().archiveTeam(team.id, { reason: why.reason, teamName: team.name });
      this.db.prepare("UPDATE world_agents SET team_id = NULL, role = 'member', left_team_at = ? WHERE team_id = ?").run(this.now().toISOString(), team.id);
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
