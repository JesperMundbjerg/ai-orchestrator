import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { PaneInfo, WorkspaceInfo } from "../src/server/finish-cleanup.ts";
import { InboxError } from "../src/server/errors.ts";
import { claudeLock, processStart, removeCrewFolder, worktreeLock } from "../src/server/worktrees.ts";
import { git, tempDir } from "./helpers.ts";

// Finishing a project whose worktree git keeps locked (Claude Code locks the worktrees it makes under .claude/worktrees
// with "claude session <name> (pid N start <lstart>)"), and one whose removal git stops part way. herdr is a fake; the
// repository is a real temporary one.

function setup(t: TestContext, removal: (repoRoot: string, path: string) => void = (repoRoot, path) => git(repoRoot, "worktree", "remove", "--force", path)) {
  const dir = tempDir(t, "finish-locked");
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const forge = join(dir, "repo-forge");
  git(root, "worktree", "add", "-q", "-b", "worktree-forge", forge);
  writeFileSync(join(forge, "b.txt"), "b\n");
  git(forge, "add", ".");
  git(forge, "commit", "-qm", "forge work");
  git(root, "merge", "-q", "--ff-only", "worktree-forge");

  const f = { closed: [] as string[], panes: [{ id: "wF:p1", workspace: "wF", cwd: forge }], workspaces: [{ id: "wF", label: "Forge", checkoutPath: forge, linked: true }] };
  const source: AgentSource = {
    available: () => true,
    live: () => f.panes.map((p): LiveAgent => ({ paneId: p.id, harness: "claude", sessionId: "cc11dd22-ee33-4f44-8a55-bb6677889900", cwd: p.cwd, status: "idle", title: null, name: null })),
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async () => { throw new Error("not in this test"); },
    startAgent: async () => {},
    closePane: async (paneId) => { f.closed.push(paneId); f.panes = f.panes.filter((p) => p.id !== paneId); },
    removeWorktree: async (repoRoot, path) => { removal(repoRoot, path); f.workspaces = f.workspaces.filter((w) => w.checkoutPath !== path); },
    panes: async () => f.panes.map((p): PaneInfo => ({ paneId: p.id, workspaceId: p.workspace, tabId: `${p.workspace}:t1`, cwd: p.cwd, foregroundCwd: p.cwd })),
    workspaces: async () => f.workspaces.map((w): WorkspaceInfo => ({ workspaceId: w.id, label: w.label, paneCount: f.panes.filter((p) => p.workspace === w.id).length, checkoutPath: w.checkoutPath, repoRoot: root, linked: w.linked })),
    closeWorkspace: async (id) => { f.workspaces = f.workspaces.filter((w) => w.id !== id); },
  };
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(dir, "files"), presence);
  const world = new World(db, source, () => inbox.state(), undefined, undefined);
  const team = world.state().teams.find((x) => x.path === forge)!;
  return { root, forge, f, world, team };
}

const lock = (root: string, path: string, reason: string) => git(root, "worktree", "lock", "--reason", reason, path);

/** A pid that has exited, as the lock of a Claude Code session that has ended names it. */
function deadPid(): number {
  return spawnSync("true").pid!;
}

const refused = async (p: Promise<unknown>, code: string, text: RegExp) => {
  await assert.rejects(p, (err: unknown) => err instanceof InboxError && err.status === 409 && err.code === code && text.test(err.message));
};

test("a lock reason names its Claude Code session, pid and start time", async () => {
  assert.deepEqual(claudeLock("claude session mighty-forging-hejlsberg (pid 4242 start Fri Dec 18 14:02:11 2026)"), { session: "mighty-forging-hejlsberg", pid: 4242, start: "Fri Dec 18 14:02:11 2026" });
  assert.equal(claudeLock("kept for the release"), null);
  assert.match((await processStart(process.pid)) ?? "", /\d\d:\d\d:\d\d/, "this process's own start time");
  assert.equal(await processStart(deadPid()), null);
});

test("a worktree a running Claude Code session holds is refused before anything closes, naming the session", async (t) => {
  const { root, forge, f, world, team } = setup(t);
  lock(root, forge, `claude session mighty-forging-hejlsberg (pid ${process.pid} start ${await processStart(process.pid)})`);
  await refused(world.deleteTeam(team.id), "finish_locked", /Claude Code session mighty-forging-hejlsberg \(pid \d+\) still holds .*end that session, then finish again\. Nothing was closed or removed/);
  assert.deepEqual(f.closed, [], "no pane closed");
  assert.ok(existsSync(forge));
  assert.ok(worktreeLock(root, forge), "the lock is left on");
  assert.ok(world.state().teams.some((x) => x.id === team.id));
});

test("a lock whose Claude Code session has ended is taken off and the project finishes", async (t) => {
  const { root, forge, world, team } = setup(t);
  lock(root, forge, `claude session mighty-forging-hejlsberg (pid ${deadPid()} start Fri Dec 18 14:02:11 2026)`);
  const done = await world.deleteTeam(team.id);
  assert.ok(!existsSync(forge));
  assert.match(done.note, /Its stale lock from a Claude Code session that has ended was taken off/);
  assert.ok(!world.state().teams.some((x) => x.id === team.id));
});

test("a pid that runs again but started at another time is not the session that locked it", async (t) => {
  const { root, forge, world, team } = setup(t);
  lock(root, forge, `claude session reused (pid ${process.pid} start Thu Jan  1 00:00:00 1970)`);
  await world.deleteTeam(team.id);
  assert.ok(!existsSync(forge));
});

test("a lock the office cannot judge is refused, and nothing is unlocked", async (t) => {
  const { root, forge, f, world, team } = setup(t);
  lock(root, forge, "kept for the release");
  await refused(world.deleteTeam(team.id), "finish_locked", /locked \(kept for the release\), and not by a Claude Code session/);
  assert.deepEqual(f.closed, []);
  assert.equal(worktreeLock(root, forge), "kept for the release");
});

test("a removal git stops part way is finished when all that is left is a .DS_Store", async (t) => {
  // git forgets the worktree, but Finder wrote a .DS_Store into the folder while it was emptied.
  const { forge, world, team } = setup(t, (repoRoot, path) => {
    git(repoRoot, "worktree", "remove", "--force", path);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, ".DS_Store"), "finder");
    throw new Error(`error: failed to delete '${path}': Directory not empty`);
  });
  const done = await world.deleteTeam(team.id);
  assert.ok(!existsSync(forge), "the rest is removed");
  assert.match(done.note, /git stopped part way through removing it \(.*Directory not empty\); what was left was all on [0-9a-f]{7}, so the rest was removed/);
  assert.ok(!world.state().teams.some((x) => x.id === team.id));
});

test("removing what git left of a worktree leaves the office free meanwhile", async (t) => {
  const { root, forge } = setup(t);
  writeFileSync(join(root, ".git", "info", "exclude"), "node_modules\n");
  const head = git(root, "rev-parse", "HEAD");
  git(root, "worktree", "remove", "--force", "--force", forge);
  const packages = Array.from({ length: 150 }, (_, i) => join(forge, "node_modules", `p${i}`));
  for (const p of packages) { mkdirSync(p, { recursive: true }); for (let i = 0; i < 5; i++) writeFileSync(join(p, `${i}.js`), ""); }
  // Whether another turn of the event loop ever comes while some of it is gone and some is still there.
  let done = false, partWay = false;
  const look = () => { const left = packages.filter((p) => existsSync(p)).length; partWay ||= left > 0 && left < packages.length; if (!done) setImmediate(look); };
  look();
  await removeCrewFolder(root, forge, head).finally(() => { done = true; });
  assert.ok(!existsSync(forge));
  assert.ok(partWay, "other work ran while the folder was being removed");
});

test("a half-done removal that left a file not on its commit removes nothing more and says what is left", async (t) => {
  const { forge, world, team } = setup(t, (repoRoot, path) => {
    git(repoRoot, "worktree", "remove", "--force", path);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "notes.txt"), "mine");
    throw new Error("Directory not empty");
  });
  await assert.rejects(world.deleteTeam(team.id), (err: unknown) => err instanceof InboxError && err.status === 502 && /stopped part way \(Directory not empty\); git no longer lists it, and 1 file in it is not on [0-9a-f]+ as it is \(notes\.txt\), so nothing more was removed/.test(err.message));
  assert.ok(existsSync(join(forge, "notes.txt")), "kept");
});
