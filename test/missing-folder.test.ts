import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { MISSING_GRACE_MS } from "../src/server/teamstore.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import { fakeHerdr, git, noPresence, tempDir } from "./helpers.ts";

// A project whose folder vanishes for a while (moved to the Trash and back, renamed away and back) is the same team when
// it returns: its id, settings, lanes and agents. It is forgotten only once the folder has been missing for ten minutes
// and no running agent works inside it, and the time it went missing survives a restart.

const MIN = 60_000;

/** A main checkout `repo`, a project worktree `repo-alpha` and a lane worktree `repo-lane` beside it. */
function repository(dir: string) {
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "dev", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const alpha = join(dir, "repo-alpha");
  git(root, "worktree", "add", "-q", "-b", "worktree-alpha", alpha);
  const lane = join(dir, "repo-lane");
  git(root, "worktree", "add", "-q", "-b", "worktree-lane", lane);
  return { root, alpha, lane };
}

const agent = (paneId: string, cwd: string): LiveAgent => ({ paneId, harness: "claude", sessionId: paneId, cwd, status: "idle", title: null, name: null });

/** An office over the database file in `dir`, with a herdr listing `live` and a clock the test moves. */
function office(t: TestContext, dir: string, clock: { at: number }, live: LiveAgent[], up = true) {
  const db = openDatabase(join(dir, "office.sqlite"));
  t.after(() => { try { db.close(); } catch { /* closed by the test */ } });
  const now = () => new Date(clock.at);
  const inbox = new Inbox(db, join(dir, "files"), noPresence, now);
  const herdr = fakeHerdr({ live, up });
  const world = new World(db, herdr.source, () => inbox.officeInputs(), now);
  return { db, world, herdr };
}

/** A project adopted from `alpha` with every setting a team keeps, the lane `lane`, and a standing team it hands to. */
function settledProject(world: World, alpha: string, lane: string) {
  const state = world.state();
  const team = state.teams.find((x) => x.path === alpha);
  assert.ok(team, "the worktree is adopted as a project");
  const reviewers = world.createTeam({ name: "Reviewers", standing: true });
  return Promise.resolve(reviewers).then((r) => {
    world.updateTeam(team.id, { name: "Grace", purpose: "Keep projects through a Trash-and-back", handsTo: r.id, leadRole: "Lead it calmly", mergeInstruction: "land <checkout> <sha>" });
    world.addWorktree(team.id, lane);
    return { id: team.id, reviewers: r.id };
  });
}

const keeps = (world: World, id: string) => {
  const team = world.state().teams.find((x) => x.id === id);
  assert.ok(team, "the team is still there");
  return team;
};

test("a project renamed away and back within ten minutes keeps its id, settings, lanes and agents, and no duplicate is adopted", async (t) => {
  const dir = tempDir(t, "grace-back");
  const { root, alpha, lane } = repository(dir);
  const clock = { at: Date.parse("2026-12-13T10:00:00Z") };
  const live = [agent("p1", alpha)];
  const { db, world } = office(t, dir, clock, live);
  const { id, reviewers } = await settledProject(world, alpha, lane);
  db.prepare("UPDATE teams SET lead_pane = 'p1' WHERE id = ?").run(id);
  const before = world.state();
  const lead = before.agents.find((a) => a.paneId === "p1")!;
  assert.equal(lead.teamId, id);

  // Moved to the Trash, its agent stopping with it.
  renameSync(alpha, join(dir, "trash-alpha"));
  renameSync(lane, join(dir, "trash-lane"));
  live.length = 0;
  for (let m = 1; m <= 9; m++) {
    clock.at += MIN;
    const away = keeps(world, id);
    assert.deepEqual(away.missing?.map((x) => x.path), [alpha, lane], "marked: its folder and its lane are missing");
    assert.deepEqual(away.worktrees, [lane], "the lane is still its own");
  }
  assert.ok(!world.state().teams.some((x) => x.id !== id && x.path === alpha));

  renameSync(join(dir, "trash-alpha"), alpha);
  renameSync(join(dir, "trash-lane"), lane);
  live.push(agent("p1", alpha), agent("p2", lane), agent("p3", alpha));
  clock.at += MIN;
  const back = world.state();
  const team = back.teams.find((x) => x.id === id)!;
  assert.deepEqual(team.missing, [], "nothing is missing any more");
  assert.equal(team.path, alpha);
  assert.deepEqual(
    [team.name, team.purpose, team.handsTo, team.leadRole, team.mergeInstruction, team.worktrees],
    ["Grace", "Keep projects through a Trash-and-back", reviewers, "Lead it calmly", "land <checkout> <sha>", [lane]],
    "the same team: settings and lanes as they were",
  );
  assert.equal((db.prepare("SELECT lead_pane FROM teams WHERE id = ?").get(id) as { lead_pane: string }).lead_pane, "p1");
  assert.equal(back.teams.filter((x) => x.path === alpha).length, 1, "no fresh project is adopted for the path");
  assert.equal(back.teams.length, 2);
  const on = (paneId: string) => back.agents.find((a) => a.paneId === paneId);
  assert.equal(on("p1")?.id, lead.id);
  assert.deepEqual([on("p1")?.teamId, on("p1")?.role], [id, "lead"], "its lead is its lead again");
  assert.equal(on("p2")?.teamId, id, "someone starting in its lane joins it");
  assert.equal(on("p3")?.teamId, id, "someone new in its folder joins it");
  assert.ok(existsSync(root));
});

test("a folder missing for more than ten minutes with no agent inside is forgotten; a lane alone is let go and its team kept", (t) => {
  const dir = tempDir(t, "grace-over");
  const { alpha, lane } = repository(dir);
  const clock = { at: Date.parse("2026-12-13T10:00:00Z") };
  const live = [agent("p1", alpha)];
  const { world } = office(t, dir, clock, live);
  const team = world.state().teams.find((x) => x.path === alpha)!;
  world.addWorktree(team.id, lane);

  renameSync(lane, join(dir, "trash-lane"));
  clock.at += 1000;
  assert.deepEqual(keeps(world, team.id).missing?.map((x) => x.path), [lane]);
  clock.at += MISSING_GRACE_MS - 2000;
  assert.deepEqual(keeps(world, team.id).worktrees, [lane], "held up to the last moment");
  clock.at += 2000;
  const without = keeps(world, team.id);
  assert.deepEqual([without.worktrees, without.missing], [[], []], "the lane is let go; its team stays");

  renameSync(alpha, join(dir, "trash-alpha"));
  live.length = 0;
  clock.at += 1000;
  keeps(world, team.id);
  clock.at += MISSING_GRACE_MS;
  const after = world.state();
  assert.equal(after.teams.some((x) => x.id === team.id), false, "forgotten once the grace is over and nobody runs there");
  assert.ok(existsSync(join(dir, "trash-alpha")), "nothing on disk is touched");
});

test("a folder missing for more than ten minutes is kept while an agent runs inside, then forgotten, and its agents leave in the same pass", (t) => {
  const dir = tempDir(t, "grace-running");
  const { root, alpha } = repository(dir);
  const clock = { at: Date.parse("2026-12-13T10:00:00Z") };
  const live = [agent("p1", alpha), agent("p2", root)];
  const { db, world, herdr } = office(t, dir, clock, live);
  const team = world.state().teams.find((x) => x.path === alpha)!;
  // Someone on the team who works elsewhere (a lead in the main checkout), so the pass that forgets it shows them.
  db.prepare("UPDATE world_agents SET team_id = ? WHERE id = ?").run(team.id, world.state().agents.find((a) => a.paneId === "p2")!.id);

  renameSync(alpha, join(dir, "trash-alpha"));
  clock.at += 1000;
  keeps(world, team.id);
  clock.at += 3 * MISSING_GRACE_MS;
  assert.equal(keeps(world, team.id).missing?.[0]?.path, alpha, "kept: its agent still runs inside");
  assert.equal(world.state().agents.find((a) => a.paneId === "p1")?.teamId, team.id);

  // herdr not answering says nothing about who runs: nothing missing is forgotten on it.
  live.splice(0, 1);
  herdr.state.up = false;
  clock.at += 1000;
  keeps(world, team.id);

  herdr.state.up = true;
  clock.at += 1000;
  const after = world.state();
  assert.equal(after.teams.some((x) => x.id === team.id), false, "forgotten once its agent stops");
  assert.equal(after.agents.find((a) => a.paneId === "p2")?.teamId, null, "its agents are on no team in the pass that forgets it, not the old team");
});

test("the time a folder went missing survives a restart: neither reset nor forgotten early", (t) => {
  const dir = tempDir(t, "grace-restart");
  const { alpha } = repository(dir);
  const clock = { at: Date.parse("2026-12-13T10:00:00Z") };
  const live = [agent("p1", alpha)];
  const first = office(t, dir, clock, live);
  const team = first.world.state().teams.find((x) => x.path === alpha)!;
  renameSync(alpha, join(dir, "trash-alpha"));
  live.length = 0;
  clock.at += 1000;
  const since = keeps(first.world, team.id).missing?.[0]?.since;
  assert.equal(since, new Date(clock.at).toISOString());
  first.db.close();

  // Back up five minutes later, herdr not answering yet: still held, from the same moment.
  clock.at += 5 * MIN;
  const second = office(t, dir, clock, live, false);
  assert.equal(keeps(second.world, team.id).missing?.[0]?.since, since, "not reset by the restart");
  second.db.close();

  // Down past the grace and back, herdr not answering yet (it starts after the first reconcile): not forgotten on that.
  clock.at += MISSING_GRACE_MS;
  const third = office(t, dir, clock, live, false);
  assert.equal(keeps(third.world, team.id).missing?.[0]?.since, since);
  third.herdr.state.up = true;
  clock.at += 1000;
  assert.equal(third.world.state().teams.some((x) => x.id === team.id), false, "forgotten once herdr says nobody runs there");
});

test("while a project is held missing nothing new is made at its path, and finishing it forgets it, touches no folder and keeps the branch git still has checked out there", async (t) => {
  const dir = tempDir(t, "grace-held");
  const { root, alpha } = repository(dir);
  const clock = { at: Date.parse("2026-12-13T10:00:00Z") };
  const live = [agent("p1", alpha)];
  const { world } = office(t, dir, clock, live);
  const team = world.state().teams.find((x) => x.path === alpha)!;
  world.updateTeam(team.id, { name: "Grace" });
  renameSync(alpha, join(dir, "trash-alpha"));
  live.length = 0;
  clock.at += 1000;
  keeps(world, team.id);

  await assert.rejects(world.createDesktopTeam({ harness: "claude", sessionId: "desk", cwd: root }, { name: "alpha" }), { status: 409, code: "folder_held" });
  assert.equal(world.state().teams.length, 1, "no other project at its path");

  const done = await world.deleteTeam(team.id);
  assert.match(done.note, /its folder .* is missing\. Branch worktree-alpha is kept: git has it checked out at .*, though that folder is missing\./);
  assert.equal(world.state().teams.length, 0);
  assert.ok(existsSync(join(dir, "trash-alpha")));
  assert.match(git(root, "branch", "--list", "worktree-alpha"), /worktree-alpha/, "its branch is kept");
});

test("with herdr down for good, a missing folder is forgotten once only the office's own agents worked there, and kept for one who may still run in a terminal", (t) => {
  const dir = tempDir(t, "grace-no-herdr");
  const { alpha, lane } = repository(dir);
  const clock = { at: Date.parse("2026-12-13T10:00:00Z") };
  const live = [agent("sdk:1", alpha), agent("p1", lane)];
  const first = office(t, dir, clock, live);
  first.herdr.source.inOffice = (id) => id.startsWith("sdk:");
  const teams = first.world.state().teams;
  const [a, l] = [alpha, lane].map((path) => teams.find((x) => x.path === path)!.id);
  for (const path of [alpha, lane]) renameSync(path, `${path}-trash`);
  clock.at += 1000;
  first.world.state();
  first.db.close();

  // Back long after the folders went: the office has not taken up its own sessions yet, so nothing is forgotten at once.
  live.length = 0;
  clock.at += 3 * MISSING_GRACE_MS;
  const { world } = office(t, dir, clock, live, false);
  const has = (id: string | undefined) => world.state().teams.some((x) => x.id === id);
  assert.ok(has(a) && has(l));
  clock.at += MISSING_GRACE_MS - 1000;
  assert.ok(has(a) && has(l), "nor in the first ten minutes");
  clock.at += 2000;
  assert.deepEqual([has(a), has(l)], [false, true]);
});
