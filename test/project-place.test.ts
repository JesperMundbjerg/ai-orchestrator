// A new project whose folder or branch is left over from before gets the next free number and keeps its name; what was
// there is never touched. With real git repositories.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { freePlace } from "../src/server/worktrees.ts";
import { git, tempDir } from "./helpers.ts";

function office(t: TestContext) {
  const dir = realpathSync(tempDir(t, "project-place"));
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "dev", root]);
  const commit = (cwd: string, file: string) => { writeFileSync(join(cwd, file), `${file}\n`); git(cwd, "add", "."); git(cwd, "commit", "-qm", file); };
  commit(root, "a.txt");
  const live: LiveAgent[] = [];
  const briefs: string[] = [];
  let panes = 0;
  const source: AgentSource = {
    available: () => true, live: () => live, prompt: async () => {}, notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      // As herdr does it: not at once, so another call can come in between.
      await new Promise((r) => setTimeout(r, 30));
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: `w${++panes}:p1` };
    },
    startAgent: async (paneId, name, harness, args) => {
      briefs.push(args[args.indexOf("--append-system-prompt") + 1]!);
      live.push({ paneId, harness, sessionId: paneId, cwd: null, status: "idle", title: null, name });
    },
    closePane: async () => {}, removeWorktree: async () => {},
  };
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const world = new World(db, source, () => ({ tasks: [], projects: [], items: [] }));
  const release = "Release to main";
  return {
    dir, root, world, briefs, commit,
    start: (name = release) => world.createTeam({ name, purpose: "Release dev.", repository: root }),
    tip: (branch: string) => git(root, "rev-parse", branch),
    at: (n = "") => [join(dir, `repo-release-to-main${n}`), `worktree-release-to-main${n}`],
    projects: () => world.state().teams.filter((x) => x.name.startsWith(release)),
  };
}

test("with nothing left over, a project gets its own folder and branch, and its brief says nothing of others", async (t) => {
  const o = office(t);
  const team = await o.start();
  assert.deepEqual([team.name, team.path, team.branch], ["Release to main", ...o.at()]);
  assert.doesNotMatch(o.briefs[0]!, /Left from before/);
});

test("a branch left over: the project keeps its name on the next number, its brief names its real branch, and the old one stays", async (t) => {
  const o = office(t);
  git(o.root, "branch", "worktree-release-to-main");
  const old = o.tip("worktree-release-to-main");
  o.commit(o.root, "later.txt");
  const team = await o.start();
  assert.deepEqual([team.name, team.path, team.branch], ["Release to main", ...o.at("-2")]);
  assert.equal(git(team.path!, "branch", "--show-current"), "worktree-release-to-main-2");
  assert.equal(o.tip("worktree-release-to-main-2"), o.tip("dev"), "from the main checkout's branch, not from the old one");
  assert.match(o.briefs[0]!, /\(branch worktree-release-to-main-2, from dev\)/);
  assert.doesNotMatch(o.briefs[0]!, /Left from before/, "its work has landed, so there is nothing to say");
  assert.equal(o.tip("worktree-release-to-main"), old);
  await assert.rejects(o.start(), { status: 409, code: "name_taken" }, "the second press finds it by its name");
});

test("a branch left over with commits not landed is told to the lead in one sentence; one replayed onto dev has landed", async (t) => {
  const o = office(t);
  git(o.root, "switch", "-qc", "worktree-release-to-main");
  o.commit(o.root, "kept.txt");
  o.commit(o.root, "too.txt");
  git(o.root, "switch", "-q", "dev");
  o.commit(o.root, "later.txt");
  await o.start();
  assert.match(o.briefs[0]!, /Left from before under this name, and not part of your project: worktree-release-to-main \(2 commits not landed\); leave that branch as it is\./);

  const p = office(t);
  git(p.root, "switch", "-qc", "worktree-release-to-main");
  p.commit(p.root, "kept.txt");
  git(p.root, "switch", "-q", "dev");
  p.commit(p.root, "later.txt");
  git(p.root, "cherry-pick", "worktree-release-to-main");
  await p.start();
  assert.doesNotMatch(p.briefs[0]!, /Left from before/);
});

test("a folder left over, a folder and a branch, and a second leftover: the first number with both free, and the folders as they were", async (t) => {
  const folder = office(t);
  mkdirSync(folder.at()[0]!);
  writeFileSync(join(folder.at()[0]!, "mine.txt"), "mine");
  assert.deepEqual([(await folder.start()).path, folder.projects()[0]!.branch], folder.at("-2"));
  assert.equal(readFileSync(join(folder.at()[0]!, "mine.txt"), "utf8"), "mine");

  const both = office(t);
  git(both.root, "worktree", "add", "-q", "-b", both.at()[1]!, both.at()[0]!);
  assert.deepEqual([(await both.start()).path, both.projects()[0]!.branch], both.at("-2"));
  assert.equal(git(both.at()[0]!, "branch", "--show-current"), both.at()[1]);

  const more = office(t);
  git(more.root, "branch", more.at()[1]!);
  mkdirSync(more.at("-2")[0]!);
  git(more.root, "branch", more.at("-3")[1]!);
  const team = await more.start();
  assert.deepEqual([team.path, team.branch], more.at("-4"));
  assert.ok(!existsSync(more.at("-3")[0]!), "nothing is made on the way");
});

test("a folder git still lists as a worktree, though it is gone and its branch too, is passed over", async (t) => {
  const o = office(t);
  git(o.root, "worktree", "add", "-q", "--detach", o.at()[0]!);
  execFileSync("mv", [o.at()[0]!, join(o.dir, "moved")]);
  assert.equal((await o.start()).path, o.at("-2")[0]);
});

test("two calls at once for one name make one project; two names of one folder get a place each", async (t) => {
  const o = office(t);
  git(o.root, "branch", "worktree-release-to-main");
  const twice = await Promise.allSettled([o.start(), o.start()]);
  assert.deepEqual(twice.map((r) => r.status), ["fulfilled", "rejected"]);
  assert.match(String((twice[1] as PromiseRejectedResult).reason), /Release to main is being started right now/);
  assert.equal(o.projects().length, 1);
  assert.equal(git(o.root, "branch", "--list", "worktree-release*").split("\n").length, 2, "no third branch");

  const p = office(t);
  const [one, two] = await Promise.all([p.start("Release to main"), p.start("Release to main!")]);
  assert.deepEqual([one.branch, two.branch], [p.at()[1], p.at("-2")[1]]);
  assert.notEqual(one.path, two.path);
});

test("a start that fails lets go of its name and place", async (t) => {
  const o = office(t);
  const made = o.world as unknown as { source: AgentSource };
  const { createWorktree } = made.source;
  made.source.createWorktree = async () => { throw new Error("no room"); };
  await assert.rejects(o.start(), /could not make the worktree: no room/);
  made.source.createWorktree = createWorktree;
  assert.deepEqual([(await o.start()).branch], [o.at()[1]]);
});

test("a long name is cut to make room for its number, and one with no letter has no place", (t) => {
  const o = office(t);
  const long = "a name that is so long that nothing of it could be numbered";
  const first = freePlace(o.root, long, () => false)!;
  git(o.root, "branch", first.branch);
  const next = freePlace(o.root, long, () => false)!;
  assert.match(next.branch, /-2$/);
  assert.equal(dirname(next.path), o.dir);
  assert.ok(basename(next.path).endsWith("-2"));
  assert.deepEqual([next.slug, next.left], [first.slug, [first.branch]]);
  assert.equal(freePlace(o.root, "42", () => false), null);
});
