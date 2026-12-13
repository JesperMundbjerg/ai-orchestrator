import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NOT_A_CHECKOUT_MS, Repositories } from "../src/server/repositories.ts";
import { checkoutOf } from "../src/server/worktrees.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { git, tempDir, tempOffice } from "./helpers.ts";

// A folder that goes away for a while (moved to the Trash and back) is a checkout again once it is back, and an agent
// working in it is on a project again without anyone editing the database. A folder git knows nothing of is asked
// about again now and then, never on every call.

/** A main checkout `repo` and a project worktree `repo-alpha` beside it. */
function repository(dir: string) {
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "dev", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const alpha = join(dir, "repo-alpha");
  git(root, "worktree", "add", "-q", "-b", "worktree-alpha", alpha);
  return { root, alpha };
}

/** Repositories whose git reads are counted. */
function counted(clock: { at: number }) {
  const asked: string[] = [];
  const repos = new Repositories(() => new Date(clock.at), (cwd) => { asked.push(cwd); return checkoutOf(cwd); });
  return { repos, asked };
}

test("a worktree whose folder goes away and comes back is a checkout again", (t) => {
  const dir = tempDir(t, "checkout-returns");
  const { alpha } = repository(dir);
  const clock = { at: Date.parse("2026-12-13T10:00:00Z") };
  const { repos, asked } = counted(clock);
  assert.equal(repos.checkout(alpha)?.top, alpha);

  renameSync(alpha, join(dir, "trashed"));
  assert.equal(repos.checkout(alpha), null, "gone while it is away");
  const whileAway = asked.length;
  for (let i = 0; i < 5; i++) assert.equal(repos.checkout(alpha), null);
  assert.equal(asked.length, whileAway, "while the folder is away git is not asked on every call");

  renameSync(join(dir, "trashed"), alpha);
  const back = repos.checkout(alpha);
  assert.equal(back?.top, alpha, "a checkout again the first time it is asked about once it is back, with no wait");
  assert.equal(back?.linked, true);
  assert.equal(back?.branch, "worktree-alpha");
});

test("a folder git knows nothing of stays no checkout without asking git on every call, and is asked again after a while", (t) => {
  const dir = tempDir(t, "checkout-none");
  const plain = join(dir, "plain");
  mkdirSync(plain);
  const clock = { at: Date.parse("2026-12-13T10:00:00Z") };
  const { repos, asked } = counted(clock);

  for (let i = 0; i < 20; i++) assert.equal(repos.checkout(plain), null);
  assert.equal(repos.top(plain), plain);
  assert.equal(asked.length, 1, "one git read for many calls");

  execFileSync("git", ["init", "-q", "-b", "dev", plain]);
  git(plain, "commit", "-q", "--allow-empty", "-m", "init");
  clock.at += NOT_A_CHECKOUT_MS - 1;
  assert.equal(repos.checkout(plain), null, "trusted for a while");
  assert.equal(asked.length, 1);

  clock.at += 1;
  assert.equal(repos.checkout(plain)?.top, plain, "asked again once the while is over: now it is a checkout");
  assert.equal(asked.length, 2);
});

test("an agent in a project worktree that went away and came back is on the same project again", (t) => {
  const { dir, db, inbox } = tempOffice(t, { prefix: "checkout-team" });
  const { alpha } = repository(dir);
  const clock = { at: new Date("2026-12-13T10:00:00Z") };
  const tick = () => { clock.at = new Date(clock.at.getTime() + 2000); };
  const live: LiveAgent[] = [{ paneId: "p1", harness: "claude", sessionId: "s1", cwd: alpha, status: "idle", title: null, name: null }];
  const source: AgentSource = {
    available: () => true,
    live: () => live,
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async () => ({ paneId: "w" }),
    startAgent: async () => {},
    closePane: async () => {},
    removeWorktree: async () => {},
  };
  const world = new World(db, source, () => inbox.state(), () => clock.at);

  const before = world.state();
  const team = before.teams.find((x) => x.path === alpha);
  assert.ok(team, "the worktree is adopted as a project");
  assert.equal(before.agents.find((a) => a.paneId === "p1")?.teamId, team.id);

  renameSync(alpha, join(dir, "trashed"));
  tick();
  // Changed deliberately (DESIGN, projects): a folder gone missing is held, not forgotten at once (test/missing-folder.test.ts).
  assert.deepEqual(world.state().teams.find((x) => x.id === team.id)?.missing?.map((m) => m.path), [alpha], "held while it is away, marked missing");
  tick();
  const away = world.state();
  assert.equal(away.agents.find((a) => a.paneId === "p1")?.teamId, team.id, "its agent stays on it while it is away");

  renameSync(join(dir, "trashed"), alpha);
  tick();
  const back = world.state();
  const again = back.teams.find((x) => x.path === alpha);
  assert.equal(again?.id, team.id, "the same project once it is back");
  assert.deepEqual(again.missing, []);
  assert.equal(back.agents.find((a) => a.paneId === "p1")?.teamId, team.id, "its agent is on that project");
});
