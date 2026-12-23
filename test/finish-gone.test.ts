// Finishing a project whose worktree is already gone does with its branch what any finish does: deleted once all its commits
// are on the landing branch and no checkout has it, else kept, and the note says which. With real git repositories.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { World, type AgentSource } from "../src/server/world.ts";
import { branchExists } from "../src/server/worktrees.ts";
import { git, tempDir } from "./helpers.ts";

const BRANCH = "worktree-lamp";

function office(t: TestContext, names = ["repo"]) {
  const dir = realpathSync(tempDir(t, "finish-gone"));
  const commit = (cwd: string, file: string) => { writeFileSync(join(cwd, file), `${file}\n`); git(cwd, "add", "."); git(cwd, "commit", "-qm", file); };
  const roots = names.map((name) => {
    const root = join(dir, name);
    execFileSync("git", ["init", "-q", "-b", "dev", root]);
    commit(root, "a.txt");
    return root;
  });
  const source: AgentSource = {
    available: () => true, live: () => [], prompt: async () => {}, notify: async () => {},
    createWorktree: async () => ({ paneId: "w1:p1" }), startAgent: async () => {}, closePane: async () => {}, removeWorktree: async () => {},
  };
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const world = new World(db, source, () => ({ tasks: [], projects: [], items: [] }));
  const root = roots[0]!;
  const path = join(dir, "repo-lamp");
  return {
    dir, root, roots, path, commit,
    /** A worktree with one commit on its branch, as the project had it. */
    worked: () => { git(root, "worktree", "add", "-q", "-b", BRANCH, path); commit(path, "lamp.txt"); },
    finish: async (at = path, branch: string | null = BRANCH, standing = 0, openedFor: string | null = null) => {
      db.prepare("INSERT INTO teams (id, name, purpose, path, branch, standing, created_at) VALUES ('t-lamp', 'Lamp', '', ?, ?, ?, ?)").run(at, branch, standing, new Date().toISOString());
      if (openedFor) db.prepare("INSERT INTO office_workspaces (workspace_id, team_id, repo_root, opened_at) VALUES ('w9', 't-lamp', ?, ?)").run(openedFor, new Date().toISOString());
      const { note } = await world.deleteTeam("t-lamp");
      assert.equal(world.state().teams.some((x) => x.id === "t-lamp"), false);
      return note;
    },
  };
}

test("its branch is deleted once all its commits are on the landing branch, and its tip is still kept for a revive", async (t) => {
  const o = office(t);
  o.worked();
  const tip = git(o.root, "rev-parse", BRANCH);
  git(o.root, "merge", "-q", "--ff-only", BRANCH);
  git(o.root, "worktree", "remove", o.path);
  assert.match(await o.finish(), /^Lamp is finished; its folder .* is missing\. Branch worktree-lamp was merged and is deleted\./);
  assert.equal(branchExists(o.root, BRANCH), false);
  assert.equal(git(o.root, "rev-parse", "refs/office/finished/t-lamp"), tip);
});

test("its branch is kept while commits are not on the landing branch, and the note counts them", async (t) => {
  const o = office(t);
  o.worked();
  git(o.root, "worktree", "remove", o.path);
  assert.match(await o.finish(), /Branch worktree-lamp is kept: 1 commit is not on dev yet\./);
  assert.ok(branchExists(o.root, BRANCH));
});

test("landed means on the repository's integration branch, not only on what the main checkout has", async (t) => {
  const o = office(t);
  writeFileSync(join(o.root, "orchestrator.json"), JSON.stringify({ integrationBranch: "main" }));
  o.commit(o.root, "b.txt");
  git(o.root, "branch", "main");
  o.worked();
  git(o.root, "merge", "-q", "--ff-only", BRANCH);
  git(o.root, "worktree", "remove", o.path);
  assert.match(await o.finish(), /Branch worktree-lamp is kept: 1 commit is not on main yet\./);
  assert.ok(branchExists(o.root, BRANCH));
});

test("a landed branch is kept while a checkout has it: another worktree, or its own that git still lists though the folder is missing", async (t) => {
  const o = office(t);
  o.worked();
  git(o.root, "merge", "-q", "--ff-only", BRANCH);
  git(o.root, "worktree", "remove", o.path);
  const other = join(o.dir, "elsewhere");
  git(o.root, "worktree", "add", "-q", other, BRANCH);
  assert.ok((await o.finish()).includes(`Branch worktree-lamp is kept: git has it checked out at ${other}.`));
  assert.ok(existsSync(join(other, "lamp.txt")));

  const p = office(t);
  p.worked();
  git(p.root, "merge", "-q", "--ff-only", BRANCH);
  rmSync(p.path, { recursive: true });
  assert.ok((await p.finish()).includes(`Branch worktree-lamp is kept: git has it checked out at ${p.path}, though that folder is missing.`));
  assert.ok(branchExists(p.root, BRANCH));
});

test("the landing branch itself is never deleted, and a branch already gone is said to be", async (t) => {
  const o = office(t);
  git(o.root, "switch", "-q", "--detach");
  writeFileSync(join(o.root, "orchestrator.json"), JSON.stringify({ integrationBranch: "dev" }));
  assert.match(await o.finish(o.path, "dev"), /Branch dev is kept: it is the landing branch\./);
  assert.ok(branchExists(o.root, "dev"));
  assert.match(await office(t).finish(), /Branch worktree-lamp was already gone\./);
});

test("when its repository cannot be told the branch is left alone; the one its workspace was opened for settles it", async (t) => {
  // `repo` and `repo-lamp` both could have made `repo-lamp-x`, and both have the branch.
  const o = office(t, ["repo", "repo-lamp"]);
  for (const root of o.roots) git(root, "branch", BRANCH);
  const at = join(o.dir, "repo-lamp-x");
  assert.match(await o.finish(at), /Branch worktree-lamp is left as it is: the office cannot tell which repository it is in\./);
  for (const root of o.roots) assert.ok(branchExists(root, BRANCH));

  assert.match(await o.finish(at, BRANCH, 0, o.root), /Branch worktree-lamp was merged and is deleted\./);
  assert.deepEqual(o.roots.map((root) => branchExists(root, BRANCH)), [false, true]);
});

test("a project with no branch on record, and a standing team, say nothing of one", async (t) => {
  assert.doesNotMatch(await office(t).finish(undefined, null), /[Bb]ranch/);
  const o = office(t);
  git(o.root, "branch", BRANCH);
  assert.equal(await o.finish(o.path, BRANCH, 1), "Lamp is disbanded.");
  assert.ok(branchExists(o.root, BRANCH));
});
