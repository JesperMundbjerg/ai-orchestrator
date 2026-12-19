// The files a lead gave each crew member it started with crew_start, and the office's check of a member's done report
// against them (agent-talk DESIGN §7 step 10d): on talk v2 this is where `inbox surface-check` runs, so a lead reads which
// files a member's commit changed outside its own without running anything. Only git, never the member's word: the files
// its report lists are what it says it changed, the commit is what it did.

import type { DatabaseSync } from "node:sqlite";
import { changedFiles, strayFiles } from "../shared/surface.ts";
import type { CrewReport, ReportCheck, WorldAgent } from "../shared/types.ts";
import { git } from "./worktrees.ts";

const HOW: Record<string, string> = { A: "added", D: "deleted", M: "modified", T: "type changed" };
const short = (sha: string) => sha.slice(0, 7);

/** A git answer, or null when git refuses (no such commit, not an ancestor, not a repository). */
function ask(cwd: string, args: string[]): string | null {
  try { return git(cwd, args); } catch { return null; }
}

export class CrewWrites {
  private db: DatabaseSync;
  private now: () => Date;

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  /** A member's writes, and the commit its checkout `cwd` is at as it starts (the start of its work), replacing any earlier. */
  record(agentId: string, writes: string[], cwd: string): void {
    const base = ask(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]) || null;
    this.db.prepare("INSERT OR REPLACE INTO crew_writes (agent_id, writes, base, created_at) VALUES (?, ?, ?, ?)")
      .run(agentId, JSON.stringify(writes), base, this.now().toISOString());
  }

  /** What crew_start gave this agent, or null for an agent started any other way. */
  of(agentId: string): { writes: string[]; base: string | null } | null {
    const row = this.db.prepare("SELECT writes, base FROM crew_writes WHERE agent_id = ?").get(agentId) as { writes: string; base: string | null } | undefined;
    return row ? { writes: JSON.parse(row.writes) as string[], base: row.base } : null;
  }

  /**
   * A done report's commit against its member's writes: the files it changes from where the member's work starts that no
   * glob covers. Its work starts at the commit its checkout was at when it started, or, when it has since rebased onto its
   * lead's newer work, where its commit meets the lead's checkout, so files others landed meanwhile are not counted as its.
   * In the lead's own checkout (a member started shared) whatever was committed there since it started counts. Nothing for
   * a report that is not done or a member crew_start did not start; `unchecked` says why a done one was not checked.
   */
  check(member: WorldAgent, lead: WorldAgent, report: CrewReport): ReportCheck | undefined {
    if (report.status !== "done") return undefined;
    const given = this.of(member.id);
    if (!given) return undefined;
    const { writes, base } = given;
    const not = (unchecked: string): ReportCheck => ({ writes, stray: [], unchecked });
    if (!report.commit) return report.changed.length ? not("the report names no commit") : undefined;
    if (!member.cwd) return not("the office does not know its checkout");
    if (!base) return not("its checkout had no commit when it started");
    const commit = ask(member.cwd, ["rev-parse", "--verify", "--quiet", `${report.commit}^{commit}`]);
    if (!commit) return not(`its checkout has no commit ${report.commit}`);
    const contains = (ancestor: string, of: string) => ask(member.cwd!, ["merge-base", "--is-ancestor", ancestor, of]) !== null;
    if (!contains(base, commit)) return not(`${short(commit)} does not contain ${short(base)}, the commit it started from`);
    const meet = lead.cwd ? ask(lead.cwd, ["merge-base", commit, "HEAD"]) : null;
    const from = meet && meet !== commit && meet !== base && contains(base, meet) ? meet : base;
    const diff = ask(member.cwd, ["diff", "--name-status", "-z", "-M", `${from}..${commit}`, "--"]);
    if (diff === null) return not(`git could not compare ${short(from)}..${short(commit)}`);
    const files = changedFiles(diff);
    const stray = strayFiles(files, writes).map((f) => `${f.path} (${HOW[f.status] ?? f.status})`);
    return { writes, range: `${short(from)}..${short(commit)}`, changed: files.length, stray };
  }
}

/** The check as the first line of the report says it, after its status and commit: the office's, so nothing a member writes can stand in for it. */
export function checkSummary(c: ReportCheck): string {
  if (c.unchecked) return `office check not run: ${c.unchecked}`;
  const n = c.changed ?? 0;
  if (!n) return "office check: the commit changes no files";
  const files = `${n} changed ${n === 1 ? "file" : "files"}`;
  return c.stray.length ? `office check: ${c.stray.length} of ${files} outside its writes` : `office check: ${files}, all inside its writes`;
}
