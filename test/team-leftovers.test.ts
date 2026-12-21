import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { desktopIdentity } from "../src/server/identity.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { git } from "./helpers.ts";

// When a team ends (a project finished, a standing team disbanded), its members leave the office once nothing runs behind
// them, as if the founder had removed them; one still running stays in the lounge until it stops. Running again brings
// anyone back. A one-time pass at migration 37 lets go of the leads of teams that had already ended.

type Tmp = { after: (fn: () => void) => void };

function office(t: Tmp, file = ":memory:") {
  const db = openDatabase(file);
  let live: LiveAgent[] = [];
  let up = true;
  // Presence the way herdr gives it: a task's session found running in a pane.
  const presence: PresenceSource = {
    available: () => up,
    forSession: (harness, sessionId) => {
      const a = live.find((x) => x.harness === harness && x.sessionId === sessionId);
      return a ? { source: "herdr", paneId: a.paneId, status: a.status, name: null, title: null, seenAt: "" } : null;
    },
    resolvePane: () => null,
  };
  const files = mkdtempSync(join(tmpdir(), "team-leftovers-files-"));
  const inbox = new Inbox(db, join(files, "files"), presence);
  const closed: string[] = [];
  const source: AgentSource = {
    available: () => up,
    live: () => (up ? live : []),
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async () => { throw new Error("not in this test"); },
    startAgent: async () => {},
    closePane: async (pane) => void closed.push(pane),
    removeWorktree: async (repoRoot, path) => void git(repoRoot, "worktree", "remove", path),
  };
  const world = new World(db, source, () => inbox.state(), undefined, undefined, { decisions: inbox });
  t.after(() => { try { db.close(); } catch { /* closed by the test */ } rmSync(files, { recursive: true, force: true }); });
  return {
    db, inbox, world, closed,
    setLive: (next: LiveAgent[]) => void (live = next),
    herdrUp: (value: boolean) => void (up = value),
    /** A session outside herdr that posted a question to the inbox: an offline agent the office draws for its task. */
    asker: (sessionId: string, cwd: string) => {
      inbox.submit({ session: { harness: "pi", sessionId, cwd }, item: { type: "decide", title: `Which way, ${sessionId}?`, options: ["A: what changes, what you get, what it costs, and whether it can be undone", "B: what changes, what you get, what it costs, and whether it can be undone"], blocking: true } });
      return world.state().agents.find((a) => a.identity === `pi:${cwd}`)!;
    },
    record: (id: string) => db.prepare("SELECT removed, team_id, left_team_at FROM world_agents WHERE id = ?").get(id) as { removed: number; team_id: string | null; left_team_at: string | null },
  };
}

const pane = (paneId: string, cwd: string, status: LiveAgent["status"] = "idle", harness: LiveAgent["harness"] = "claude"): LiveAgent =>
  ({ paneId, harness, sessionId: paneId, cwd, status, title: null, name: null });

/** A repository on `dev` with one commit, a project worktree `repo-atoms` and a lane worktree `repo-lane` beside it. */
function repository(t: Tmp) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "team-leftovers-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "dev", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const atoms = join(dir, "repo-atoms");
  git(root, "worktree", "add", "-q", "-b", "worktree-atoms", atoms);
  const lane = join(dir, "repo-lane");
  git(root, "worktree", "add", "-q", "-b", "worktree-lane", lane);
  return { dir, root, atoms, lane };
}

const shown = (world: World, id: string) => world.state().agents.some((a) => a.id === id);

test("finishing a project removes its offline members, keeps the one still running in its lane, and someone removed comes back when it runs again", async (t) => {
  const { root, atoms, lane } = repository(t);
  const o = office(t);
  o.setLive([pane("p1", atoms)]);
  const team = o.world.state().teams.find((x) => x.path === atoms)!;
  o.world.addWorktree(team.id, lane);
  o.setLive([pane("p1", atoms), pane("p2", lane)]);
  const lead = o.world.state().agents.find((a) => a.paneId === "p1")!;
  const crew = o.world.state().agents.find((a) => a.paneId === "p2")!;
  assert.deepEqual([lead.teamId, lead.role, crew.teamId], [team.id, "lead", team.id]);
  // Someone on the project nothing runs behind: a session outside herdr, on the floor for its question.
  const asker = o.asker("s3", root);
  o.world.updateAgent(asker.id, { teamId: team.id });
  o.world.messages.say(crew, { to: asker.name, text: "Look at the atoms" });

  await o.world.deleteTeam(team.id);
  // herdr closed the lead's pane; the crew member in the lane is never closed.
  assert.deepEqual(o.closed, ["p1"]);
  o.setLive([pane("p2", lane)]);
  const state = o.world.state();
  assert.ok(!state.agents.some((a) => a.id === asker.id), "the offline member leaves the office");
  assert.ok(!state.agents.some((a) => a.id === lead.id), "so does the lead whose pane was closed");
  assert.equal(o.record(asker.id).removed, 1);
  assert.equal(o.record(lead.id).removed, 1);
  const stays = state.agents.find((a) => a.id === crew.id)!;
  assert.equal(o.record(crew.id).removed, 0, "the crew member still running stays");
  assert.notEqual(stays.teamId, team.id, "its lane is let go, and it is placed again like anyone in an unowned worktree");
  assert.ok(existsSync(lane), "the lane folder is never removed");
  assert.equal(o.record(crew.id).left_team_at, null, "placed on a team again, it no longer leaves when it stops");

  // What waited for the member who left fails as gone, and the sender is told.
  o.world.messages.watch(o.world.state());
  const delivery = o.db.prepare("SELECT state, error FROM message_deliveries WHERE agent_id = ?").get(asker.id) as { state: string; error: string };
  assert.equal(delivery.state, "failed");
  assert.match(delivery.error, /removed from the office/);
  const told = o.db.prepare(`SELECT m.text FROM messages m JOIN message_deliveries d ON d.message_id = m.id WHERE d.agent_id = ? AND m.from_office = 1`).all(crew.id) as Array<{ text: string }>;
  assert.ok(told.some((m) => m.text.includes(`to ${asker.name} was not delivered`)), "the sender hears it was not delivered");

  // Running again brings them back, same id and name, on no team.
  o.setLive([pane("p2", lane), { ...pane("p3", root, "idle", "pi"), sessionId: "s3" }]);
  const back = o.world.state().agents.find((a) => a.id === asker.id)!;
  assert.deepEqual([back.name, back.teamId, o.record(asker.id).removed], [asker.name, null, 0]);
  // Stopping again leaves it on the floor for its question, like anyone on no team: it already left once.
  o.setLive([pane("p2", lane)]);
  assert.ok(shown(o.world, asker.id));
});

test("disbanding a standing team removes its offline members, and a running one leaves once it stops unless it joined a team", async (t) => {
  const { dir } = repository(t);
  const o = office(t);
  o.setLive([pane("p1", join(dir, "a")), pane("p2", join(dir, "b"))]);
  const [a, b] = ["p1", "p2"].map((p) => o.world.state().agents.find((x) => x.paneId === p)!);
  const team = await o.world.createTeam({ name: "Crew", standing: true });
  const other = await o.world.createTeam({ name: "Reviewers", standing: true });
  o.world.updateAgent(a!.id, { teamId: team.id, role: "lead" });
  o.world.updateAgent(b!.id, { teamId: team.id });
  const asker = o.asker("s3", join(dir, "c"));
  o.world.updateAgent(asker.id, { teamId: team.id });

  assert.match((await o.world.deleteTeam(team.id)).note, /disbanded/);
  let state = o.world.state();
  assert.ok(!state.agents.some((x) => x.id === asker.id), "the offline member leaves");
  assert.deepEqual([a!.id, b!.id].map((id) => state.agents.find((x) => x.id === id)?.teamId), [null, null], "the running ones go to the lounge");

  // One joins another team while running; the other stops.
  o.world.updateAgent(a!.id, { teamId: other.id });
  o.setLive([pane("p1", join(dir, "a"))]);
  state = o.world.state();
  assert.equal(o.record(b!.id).removed, 1, "stopped on no team, it leaves");
  o.setLive([]);
  o.world.state();
  assert.deepEqual([o.record(a!.id).removed, o.record(a!.id).team_id], [0, other.id], "on a team again, it stays when it stops");

  // Running again brings it back for good: it left once, and stopping later does not take it out again.
  o.setLive([pane("p2", join(dir, "b"))]);
  assert.ok(shown(o.world, b!.id));
  o.setLive([]);
  o.world.state();
  assert.equal(o.record(b!.id).removed, 0);
});

test("nobody leaves while herdr is configured but not answering, nor while running as a desktop session that collects live", async (t) => {
  const { dir } = repository(t);
  const o = office(t);
  o.setLive([pane("p1", join(dir, "a"))]);
  const a = o.world.state().agents.find((x) => x.paneId === "p1")!;
  const team = await o.world.createTeam({ name: "Crew", standing: true });
  o.world.updateAgent(a.id, { teamId: team.id });
  const desktop = { harness: "claude" as const, sessionId: "d1", cwd: join(dir, "d") };
  const d = o.world.hello(desktop);
  o.world.updateAgent(d.agentId, { teamId: team.id });
  o.world.collectMessages(desktop, "live");
  await o.world.deleteTeam(team.id);

  o.herdrUp(false);
  o.world.state();
  assert.equal(o.record(a.id).removed, 0, "who runs is unknown while herdr is not answering");
  o.herdrUp(true);
  o.world.state();
  assert.equal(o.record(a.id).removed, 0, "still running");
  assert.equal(o.record(d.agentId).removed, 0, "a desktop session collecting live is running");
  o.setLive([]);
  o.world.state();
  assert.equal(o.record(a.id).removed, 1);
});

test("a removed desktop session that calls the office again comes back", async (t) => {
  const { dir } = repository(t);
  const o = office(t);
  const desktop = { harness: "claude" as const, sessionId: "d1", cwd: join(dir, "d") };
  const d = o.world.hello(desktop);
  const team = await o.world.createTeam({ name: "Crew", standing: true });
  o.world.updateAgent(d.agentId, { teamId: team.id });
  await o.world.deleteTeam(team.id);
  assert.ok(!shown(o.world, d.agentId), "offline between turns, it leaves with its team");
  assert.equal(o.world.resolve(desktop).id, d.agentId, "calling again, it is known as before");
  assert.ok(shown(o.world, d.agentId));
  assert.equal(o.world.hello(desktop).agentId, d.agentId);
});

test("migration 37 lets go, once, of the leads of teams that are gone and of the drawn sessions whose worktree is gone", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "team-leftovers-db-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "office.sqlite");
  const here = join(dir, "here");
  mkdirSync(here);
  const old = openDatabase(file);
  const inbox = new Inbox(old, join(dir, "files"), { available: () => false, forSession: () => null, resolvePane: () => null });
  const at = "2026-12-01T10:00:00.000Z";
  const agent = (id: string, identity: string, name: string, teamId: string | null = null) =>
    old.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, 'member', ?, ?)")
      .run(id, identity, name, teamId, at, at);
  old.prepare("INSERT INTO teams (id, name, created_at) VALUES ('kept', 'Kept', ?), ('elsewhere', 'Elsewhere', ?)").run(at, at);
  agent("gone-lead", "pi:/gone/one", "Arash");
  agent("running-lead", "claude:/gone/two", "Alonso");
  agent("kept-lead", "pi:/kept", "Kira", "kept");
  agent("moved-on", "pi:/moved", "Mona", "elsewhere");
  agent("stranger", `pi:${here}`, "Sven");
  for (const [team, target] of [["finished-1", "gone-lead"], ["finished-2", "running-lead"], ["kept", "kept-lead"], ["finished-3", "moved-on"]] as const) {
    old.prepare("INSERT INTO nudges (key, target, stage) VALUES (?, ?, 1)").run(`lead:${team}`, target);
  }
  // Sessions the office draws for their task or as a desktop session, and one it no longer draws.
  const ask = (sessionId: string, cwd: string) => inbox.submit({ session: { harness: "pi", sessionId, cwd }, item: { type: "decide", title: `Which way, ${sessionId}?`, options: ["A: what changes, what you get, what it costs, and whether it can be undone", "B: what changes, what you get, what it costs, and whether it can be undone"] } }).taskId;
  ask("s-here", here);
  ask("s-gone", join(dir, "gone-worktree"));
  agent("asker-gone", `pi:${join(dir, "gone-worktree")}`, "Keola");
  const oldTask = ask("s-old", join(dir, "old-gone"));
  old.prepare("UPDATE tasks SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(oldTask);
  old.prepare("UPDATE items SET state = 'resolved' WHERE task_id = ?").run(oldTask);
  agent("asker-old", `pi:${join(dir, "old-gone")}`, "Siri");
  old.prepare("INSERT INTO desktop_sessions (harness, session_id, cwd, registered_at, last_spoke_at) VALUES ('claude', 'd-gone', ?, ?, ?)").run(join(dir, "desk-gone"), at, at);
  agent("desk-gone", desktopIdentity("claude", join(dir, "desk-gone"), "d-gone"), "Sasha");
  // The database as it was before migration 37.
  old.exec("ALTER TABLE world_agents DROP COLUMN left_team_at; PRAGMA user_version = 36;");
  old.close();

  const o = office(t, file);
  const marked = (o.db.prepare("SELECT id FROM world_agents WHERE left_team_at IS NOT NULL ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id);
  assert.deepEqual(marked, ["asker-gone", "desk-gone", "gone-lead", "running-lead"],
    "leads of teams that are gone, on no team now, and drawn sessions whose folder is gone; never one the office no longer draws");

  o.setLive([pane("p1", "/gone/two")]);
  const state = o.world.state();
  for (const id of ["gone-lead", "asker-gone", "desk-gone"]) assert.equal(o.record(id).removed, 1, `nothing runs behind ${id}: it leaves`);
  assert.ok(!state.agents.some((a) => ["asker-gone", "desk-gone"].includes(a.id)), "off the floor");
  assert.equal(o.record("running-lead").removed, 0, "running: it stays until it stops");
  for (const id of ["stranger", "kept-lead", "moved-on", "asker-old"]) assert.equal(o.record(id).removed, 0, `${id} stays`);
  assert.ok(state.agents.some((a) => a.id === "stranger"), "a session whose folder is there stays on the floor");
  o.setLive([]);
  o.world.state();
  assert.equal(o.record("running-lead").removed, 1);
});
