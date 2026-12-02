import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { openDatabase } from "../src/server/db.ts";
import { Unlanded, type UnlandedDeps } from "../src/server/unlanded.ts";
import { MERGE_UNREADABLE } from "../src/server/unlanded-merge.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const MIN = 60_000;
const T0 = Date.parse("2026-03-01T10:00:00Z");
const MERGE_FILE = ".claude/commands/worktree-sync.md";

/** A repository whose lane worktree an idle agent works in, and a merge instruction as long as a real one. */
function scene(initial: string | null = `--- begin merge instruction ---\n${"Run `land <checkout> <sha>` from the main checkout, then verify on dev.\n".repeat(50)}--- end merge instruction ---`) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "unlanded-merge-")));
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  mkdirSync(join(root, ".claude", "commands"), { recursive: true });
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  git(root, "branch", "dev");
  const lane = join(dir, "repo-lane");
  git(root, "worktree", "add", "-q", "-b", "lane-b", lane, "dev");
  const db = openDatabase(":memory:");
  const told: Array<{ to: string; text: string }> = [];
  const agents = [{ id: "ada", name: "ADA", paneId: "p-ada", cwd: lane, status: "idle", teamId: "t1", role: "member", waitingOnYou: false }] as unknown as WorldAgent[];
  const state = () => ({ agents, teams: [{ id: "t1", name: "Atoms", mergeInstructionPath: MERGE_FILE }], unlanded: [] }) as unknown as WorldState;
  let merge = initial;
  const deps: UnlandedDeps = {
    state,
    checkout: (cwd) => ({ top: lane, repoName: "repo", repoRoot: root, branch: "lane-b", gitDir: join(root, ".git", "worktrees", "repo-lane"), linked: true }) as ReturnType<UnlandedDeps["checkout"]>,
    landing: () => ({ ref: "refs/heads/dev", name: "dev" }),
    merge: () => merge,
    runs: () => [],
    switching: () => new Set(),
    tell: (to, text) => void told.push({ to, text }),
    tellFounder: () => {},
  };
  const open = () => new Unlanded(db, deps);
  const watch = open();
  let n = 0;
  /** Changes what is uncommitted (a new state), then idles five minutes so the agent is told about it. */
  const nudge = (w: Unlanded, at: number) => {
    writeFileSync(join(lane, `file-${++n}.txt`), "x\n");
    w.tick(state(), T0 + at * MIN);
    w.tick(state(), T0 + (at + 5) * MIN);
    return told[told.length - 1]!.text;
  };
  return { watch, open, nudge, told, setMerge: (m: string | null) => void (merge = m), lane };
}

test("the first reminder carries the merge instruction; later ones for new states name the file", () => {
  const s = scene();
  const first = s.nudge(s.watch, 0);
  assert.match(first, /--- begin merge instruction ---/);
  assert.match(first, /land <checkout> <sha>/);
  const later = s.nudge(s.watch, 20);
  assert.equal(s.told.length, 2, "told again for the new state");
  assert.doesNotMatch(later, /begin merge instruction|land <checkout> <sha>/);
  assert.match(later, /land it with your team's merge instruction \(.*worktree-sync\.md; also .*inbox team --brief\)/);
  assert.ok(later.length < first.length / 3, `later ${later.length} chars against first ${first.length}`);
  assert.match(later, /unlanded hold "why"/, "the hold command is kept");
  assert.equal(s.nudge(s.watch, 40).includes("begin merge instruction"), false);
});

test("a merge instruction that changed is carried in full again, once", () => {
  const s = scene();
  s.nudge(s.watch, 0);
  assert.equal(s.nudge(s.watch, 20).includes("begin merge instruction"), false);
  s.setMerge("--- begin merge instruction ---\nNow land with `ship <sha>`.\n--- end merge instruction ---");
  const changed = s.nudge(s.watch, 40);
  assert.match(changed, /Now land with `ship <sha>`/);
  assert.equal(s.nudge(s.watch, 60).includes("ship <sha>"), false, "and by name again after that");
});

test("what an agent was given is remembered across a service restart", () => {
  const s = scene();
  s.nudge(s.watch, 0);
  const afterRestart = s.nudge(s.open(), 20);
  assert.doesNotMatch(afterRestart, /begin merge instruction/);
});

test("an unreadable merge file is said every time, never pointed at", () => {
  const s = scene(`${MERGE_UNREADABLE} Atoms's merge file ${MERGE_FILE}: no such file. Land the way your team lands work, and tell the founder the file is unreadable.`);
  s.nudge(s.watch, 0);
  assert.match(s.nudge(s.watch, 20), /tell the founder the file is unreadable/);
});

test("without a merge instruction the reminder says to land the way the team does", () => {
  const s = scene(null);
  assert.match(s.nudge(s.watch, 0), /the way your team lands work/);
});

test("migration 26 creates the table that remembers what each agent was given", () => {
  const db = openDatabase(":memory:");
  const columns = (db.prepare("PRAGMA table_info(unlanded_merge_told)").all() as Array<{ name: string }>).map((c) => c.name);
  assert.deepEqual(columns.sort(), ["agent_id", "checkout", "digest"]);
  assert.equal(Number(db.prepare("PRAGMA user_version").get()!.user_version) >= 26, true);
});
