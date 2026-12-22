// The unlanded watch (unlanded.ts) counts a crew member's commits by patch, as crew finish does: a commit replayed onto the
// team's landing branch (rebased or cherry-picked, the same patch under another id, `git cherry`'s `-`) has landed, so it is
// never the subject of "Unlanded work" to the agent, "Unlanded work on your team" to its lead, or a line to the founder. A
// commit whose patch is not there (one of its own, or an amended copy) is still told. Both with git read synchronously and
// with the office's nonblocking git (gitcache.ts), whose background read answers later.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { openDatabase } from "../src/server/db.ts";
import { configureGit, defaultRunner, resetGitCache, type GitRunner } from "../src/server/gitcache.ts";
import { Unlanded } from "../src/server/unlanded.ts";
import { checkoutOf, landingRef } from "../src/server/worktrees.ts";
import { git, tempDir, waitFor } from "./helpers.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-03-01T10:00:00Z");

/** A main checkout on `dev`, the team's landing branch, where its lead sits, and a lane where a crew member works. */
function team(t: TestContext) {
  const dir = tempDir(t, "unlanded-replayed-");
  const root = join(dir, "repo");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  const lane = join(dir, "repo-lane");
  git(root, "worktree", "add", "-q", "-b", "lane", lane);
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const agents = [
    { id: "ada", name: "Ada", teamId: "t1", role: "member", paneId: "p1", cwd: lane, status: "idle", waitingOnYou: false },
    { id: "lee", name: "Lee", teamId: "t1", role: "lead", paneId: "p2", cwd: root, status: "idle", waitingOnYou: false },
  ] as unknown as WorldAgent[];
  const state = { agents, teams: [{ id: "t1", name: "Atoms" }], unlanded: [] } as unknown as WorldState;
  const told: Array<{ to: string; text: string }> = [];
  const founder: string[] = [];
  const watch = new Unlanded(db, {
    state: () => state, checkout: (cwd) => checkoutOf(cwd), landing: (c) => landingRef(c.repoRoot, "dev"), merge: () => null, runs: () => [],
    switching: () => new Set<string>(), tell: (to, text) => void told.push({ to, text }), tellFounder: (text) => void founder.push(text),
  });
  /** A commit in the lane; returns its id. */
  const commit = (file: string, body: string, message: string) => {
    writeFileSync(join(lane, file), body);
    git(lane, "add", file);
    git(lane, "commit", "-qm", message);
    return git(lane, "rev-parse", "HEAD");
  };
  /** dev moves on, then takes `sha` as a replayed copy: the same patch under another id. */
  const replay = (sha: string) => {
    writeFileSync(join(root, `other-${sha.slice(0, 7)}.txt`), "other\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", "other work");
    git(root, "cherry-pick", sha);
  };
  /** Ticks through the agent's, the lead's and the founder's stages. */
  const through = () => { for (const m of [0, 15, 20, 75]) watch.tick(state, T0 + m * MIN); };
  return { root, lane, watch, state, told, founder, commit, replay, through };
}

test("a crew member's commit replayed onto the landing branch is landed: nobody is told and nothing is listed", (t) => {
  const s = team(t);
  const own = s.commit("b.txt", "b\n", "b");
  s.replay(own);
  assert.equal(git(s.lane, "rev-list", "--count", "dev..HEAD"), "1", "not on dev by history");
  s.through();
  assert.deepEqual(s.told, [], "neither the agent nor its lead");
  assert.deepEqual(s.founder, []);
  assert.deepEqual(s.watch.list(), []);
});

test("beside a replayed commit, one of its own is told to the agent and then to its lead as one commit not on dev", (t) => {
  const s = team(t);
  s.replay(s.commit("b.txt", "b\n", "b"));
  s.commit("c.txt", "c\n", "c");
  s.through();
  const [agent, lead, ...more] = s.told;
  assert.equal(more.length, 0);
  assert.equal(agent!.to, "ada");
  assert.match(agent!.text, /^Unlanded work: you have been idle .* holds 1 commit not on dev\./);
  assert.equal(lead!.to, "lee");
  assert.match(lead!.text, /^Unlanded work on your team: .* holds 1 commit not on dev\./);
  assert.match(s.founder[0] ?? "", /1 commit not on dev/);
  assert.equal(s.watch.list()[0]!.ahead, 1);
});

test("an amended commit is not a replayed copy: its patch differs, so it is still told", (t) => {
  const s = team(t);
  s.commit("b.txt", "b\n", "b");
  // dev has b.txt with other contents: a different patch.
  writeFileSync(join(s.root, "b.txt"), "b, amended\n");
  git(s.root, "add", ".");
  git(s.root, "commit", "-qm", "b");
  s.through();
  assert.match(s.told[0]?.text ?? "", /holds 1 commit not on dev/);
});

test("with the office's nonblocking git, the background read counts by patch too", async (t) => {
  const s = team(t);
  s.replay(s.commit("b.txt", "b\n", "b"));
  s.commit("c.txt", "c\n", "c");
  const runner: GitRunner = async (call) => { await new Promise((resolve) => setTimeout(resolve, 30)); return defaultRunner(call); };
  configureGit({ nonblocking: true, runner, waitMs: 150 });
  t.after(() => { configureGit({ nonblocking: false, runner: null, waitMs: 150, changed: null }); resetGitCache(); });
  s.watch.tick(s.state, T0);
  await waitFor(() => { s.watch.tick(s.state, T0 + MIN); return s.watch.list().length > 0; }, { ms: 30_000, every: 100 });
  assert.equal(s.watch.list()[0]!.ahead, 1, "two commits by history, one by patch");
});
