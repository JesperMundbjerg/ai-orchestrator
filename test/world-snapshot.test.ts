import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { World, type LiveAgent, type WorldWiring } from "../src/server/world.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { closeServer, fakeHerdr, listenMade, tempOffice, waitFor } from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;

/** A file-backed office (so a second connection can write to it) with two agents running and a clock the test moves. */
function office(t: TestContext, wiring: WorldWiring | ((dir: string) => WorldWiring) = {}) {
  let at = Date.parse("2026-11-20T09:00:00Z");
  const now = () => new Date(at);
  const { dir, db, inbox } = tempOffice(t, { prefix: "snapshot", file: true, now });
  const cwd = (name: string) => {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const herdr = fakeHerdr({
    live: [
      { paneId: "p1", harness: "claude", sessionId: "s1", cwd: cwd("one"), status: "idle", title: null, name: null },
      { paneId: "p2", harness: "pi", sessionId: "s2", cwd: cwd("two"), status: "working", title: null, name: null },
    ],
  });
  const world = new World(db, herdr.source, () => inbox.state(), now, undefined, typeof wiring === "function" ? wiring(dir) : wiring);
  return { dir, db, inbox, world, herdr, cwd, pass: (ms: number) => { at += ms; } };
}

const changes = (db: DatabaseSync) => Number((db.prepare("SELECT total_changes() AS n").get() as { n: number }).n);

test("reading the office over HTTP writes nothing, even with someone new in herdr; the reaction then records them", async (t) => {
  const o = office(t);
  const team = await o.world.createTeam({ name: "Crew", standing: true });
  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world }));
  t.after(() => closeServer(server));
  const base = `http://127.0.0.1:${port}`;
  const get = async (path: string) => {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 200, path);
    return res.json();
  };
  // The service records what it sees once, as it starts.
  const first = await get("/api/world");
  assert.equal(first.agents.length, 2);

  const newcomer: LiveAgent = { paneId: "p3", harness: "codex", sessionId: "s3", cwd: o.cwd("three"), status: "idle", title: null, name: null };
  o.herdr.live.push(newcomer);
  o.pass(5 * 60_000); // last seen is due again, which a read used to write
  const before = changes(o.db);
  for (const path of ["/api/world", `/api/world/teams/${team.id}/worktrees`, "/api/world", "/api/state"]) await get(path);
  assert.equal(changes(o.db), before, "GETs write nothing");
  assert.equal((await get("/api/world")).agents.length, 2, "a read shows what was recorded, and invents nobody");

  await o.world.react();
  assert.ok(changes(o.db) > before, "the reaction reconciles: registration and last seen are written there");
  const after = await get("/api/world");
  assert.deepEqual(after.agents.map((a: { paneId: string }) => a.paneId).sort(), ["p1", "p2", "p3"]);
});

test("every write shows in the next snapshot, through no office path and from another connection alike", (t) => {
  const o = office(t);
  o.world.reconcile();
  const agent = o.world.snapshot().agents.find((a) => a.paneId === "p1")!;
  // Settled: reads share one projection.
  assert.equal(o.world.snapshot(), o.world.snapshot());

  // A raw write that tells nobody: no atomic, no onChange.
  o.db.prepare("UPDATE world_agents SET name = 'Quietly Renamed' WHERE id = ?").run(agent.id);
  assert.equal(o.world.snapshot().agents.find((a) => a.id === agent.id)!.name, "Quietly Renamed");

  // Another connection to the same file (the CLI's, a migration's).
  const other = openDatabase(join(o.dir, "office.sqlite"));
  t.after(() => other.close());
  other.prepare("UPDATE world_agents SET name = 'Renamed Elsewhere' WHERE id = ?").run(agent.id);
  assert.equal(o.world.snapshot().agents.find((a) => a.id === agent.id)!.name, "Renamed Elsewhere");

  // A write inside a transaction that rolls back is never kept as the office.
  o.db.exec("BEGIN");
  o.db.prepare("UPDATE world_agents SET name = 'Never Was' WHERE id = ?").run(agent.id);
  assert.equal(o.world.snapshot().agents.find((a) => a.id === agent.id)!.name, "Never Was", "inside, the transaction's own writes show");
  o.db.exec("ROLLBACK");
  assert.equal(o.world.snapshot().agents.find((a) => a.id === agent.id)!.name, "Renamed Elsewhere");
});

test("what changes outside the database shows at once: presence, reported activity, an office change", (t) => {
  const o = office(t);
  o.world.reconcile();
  const id = o.world.snapshot().agents.find((a) => a.paneId === "p1")!.id;

  o.herdr.live[0] = { ...o.herdr.live[0]!, status: "working" };
  assert.equal(o.world.snapshot().agents.find((a) => a.id === id)!.status, "working");

  o.world.report({ harness: "claude", sessionId: "s1", paneId: "p1" }, [{ kind: "tool", tool: "edit", input: { path: "/one/src/a.ts" }, callId: "c1" }]);
  assert.ok(o.world.snapshot().agents.find((a) => a.id === id)!.doing, "a tool line shows before the redraw timer");

  const held = o.world.snapshot();
  o.world.onChange("usage");
  assert.notEqual(o.world.snapshot(), held, "any announced change builds afresh");
});

test("a snapshot is shared, so it cannot be changed by whoever reads it", (t) => {
  const o = office(t);
  o.world.reconcile();
  const state = o.world.snapshot();
  assert.throws(() => { (state.agents[0] as { status: string }).status = "blocked"; }, TypeError);
  assert.throws(() => { (state.agents as unknown[]).push({}); }, TypeError);
});

test("a session the office has not recorded yet is reconciled when it calls, not refused", (t) => {
  const o = office(t);
  // No reaction has run: the snapshot does not show it, and resolving reconciles first.
  assert.equal(o.world.snapshot().agents.length, 0);
  const me = o.world.resolve({ harness: "claude", sessionId: "s1", paneId: "p1" });
  assert.equal(me.paneId, "p1");
  assert.ok(o.db.prepare("SELECT 1 FROM world_agents WHERE id = ?").get(me.id));
});

test("last seen is written at most once a minute, not on every reconcile", (t) => {
  const o = office(t);
  o.world.reconcile();
  const seen = () => (o.db.prepare("SELECT last_seen_at FROM world_agents ORDER BY id").all() as Array<{ last_seen_at: string }>).map((r) => r.last_seen_at);
  const first = seen();
  for (let i = 0; i < 5; i++) {
    o.pass(5_000);
    o.world.invalidate();
    o.world.reconcile();
  }
  assert.deepEqual(seen(), first, "25 seconds later, nothing rewritten");
  o.pass(40_000);
  o.world.invalidate();
  o.world.reconcile();
  assert.notDeepEqual(seen(), first, "past a minute, written again");
});

test("a task nobody runs shows its session offline for two weeks, or while it waits on the founder", (t) => {
  const o = office(t);
  const post = (sessionId: string, title: string, type: "milestone" | "decide") => o.inbox.submit({
    session: { harness: "claude", sessionId, cwd: o.cwd(sessionId) },
    item: type === "milestone" ? { type, title, fixed: "Fixed." } : { type, title, options: ["One: what changes, what you get, what it costs, and whether it can be undone", "Two: what changes, what you get, what it costs, and whether it can be undone"] },
  });
  const accepted = (sessionId: string, title: string) => {
    const { itemId, revision } = post(sessionId, title, "milestone");
    o.inbox.answer(itemId, { revision, action: "accept" });
  };
  accepted("recent", "Recent work");
  accepted("old", "Old work");
  post("waiting", "Still waits on you", "decide");
  const old = new Date(Date.parse("2026-11-20T09:00:00Z") - 15 * DAY).toISOString();
  o.db.prepare("UPDATE tasks SET updated_at = ? WHERE session_id IN ('old', 'waiting')").run(old);
  o.world.reconcile();
  const offline = o.world.snapshot().agents.filter((a) => a.status === "offline").map((a) => a.cwd?.split("/").pop()).sort();
  assert.deepEqual(offline, ["recent", "waiting"]);
  // Posting again brings a session back.
  accepted("old", "Back at it");
  o.world.reconcile();
  assert.ok(o.world.snapshot().agents.some((a) => a.cwd?.endsWith("/old")));
});

test("the office reads the same floor from the inbox's lean query as from its whole state", (t) => {
  const o = office(t);
  o.inbox.submit({ session: { harness: "claude", sessionId: "s1", cwd: o.cwd("one") }, item: { type: "decide", title: "Which way?", options: ["One: what changes, what you get, what it costs, and whether it can be undone", "Two: what changes, what you get, what it costs, and whether it can be undone"] } });
  o.inbox.submit({ session: { harness: "codex", sessionId: "away", cwd: o.cwd("away") }, item: { type: "milestone", title: "Shipped", fixed: "Fixed." } });
  o.world.reconcile();
  const lean = new World(o.db, o.herdr.source, () => o.inbox.officeInputs(), () => new Date("2026-11-20T09:00:00Z"));
  const view = (w: World) => w.snapshot().agents.map((a) => ({ id: a.id, status: a.status, waitingOnYou: a.waitingOnYou, project: a.project, taskIds: a.taskIds }));
  assert.deepEqual(view(lean), view(o.world));
  assert.ok(view(lean).some((a) => a.waitingOnYou), "a decision that blocks still marks its agent");
});

test("a session known only by an old task is found when it calls, and stays on the floor while it keeps calling", (t) => {
  const o = office(t);
  const session = { harness: "claude" as const, sessionId: "away", cwd: o.cwd("away") };
  const { itemId, revision } = o.inbox.submit({ session, item: { type: "milestone", title: "Shipped", fixed: "Fixed." } });
  o.inbox.answer(itemId, { revision, action: "accept" });
  o.db.prepare("UPDATE tasks SET updated_at = ? WHERE session_id = 'away'").run(new Date(Date.parse("2026-11-20T09:00:00Z") - 15 * DAY).toISOString());
  o.world.reconcile();
  const onFloor = () => o.world.snapshot().agents.find((a) => a.cwd === session.cwd);
  assert.equal(onFloor(), undefined, "an old task alone keeps nobody on the floor");

  // It never said hello and runs outside herdr: its task is how it is known.
  const me = o.world.resolve({ harness: "claude", sessionId: "away" });
  assert.equal(me.cwd, session.cwd);
  assert.ok(onFloor(), "present again, so what is queued for it is not failed as gone");
  const seen = () => (o.db.prepare("SELECT last_seen_at FROM world_agents WHERE id = ?").get(me.id) as { last_seen_at: string }).last_seen_at;

  o.pass(13 * DAY);
  o.world.reconcile();
  assert.ok(onFloor(), "within two weeks of its call");
  assert.equal(seen(), new Date(Date.parse("2026-11-20T09:00:00Z") + 13 * DAY).toISOString(), "and seen, which is what keeps its deliveries");
  o.world.resolve({ harness: "claude", sessionId: "away" });
  o.pass(13 * DAY);
  o.world.reconcile();
  assert.ok(onFloor(), "each call renews it");
  o.pass(2 * DAY);
  o.world.reconcile();
  assert.equal(onFloor(), undefined, "two weeks without a call, it leaves the floor");
});

test("the service's first reconcile is announced: a lead it appoints is told without waiting for another change", async (t) => {
  const o = office(t, (dir) => ({ crew: new CrewTreeStore(dir, { piStore: join(dir, "none.json") }) }));
  o.world.reconcile();
  const team = await o.world.createTeam({ name: "Mission Control", standing: true });
  o.world.updateTeam(team.id, { leadRole: "Dispatch only." });
  // Placed while nobody watches: the next reconcile appoints a lead, and only a reaction tells it.
  const ids = o.world.snapshot().agents.map((a) => a.id);
  o.db.prepare(`UPDATE world_agents SET team_id = ?, role = 'member' WHERE id IN (${ids.map(() => "?").join(",")})`).run(team.id, ...ids);
  const told = () => o.world.messages.list().filter((m) => m.fromOffice && m.text.startsWith("You are now the lead of your team"));
  assert.equal(told().length, 0);
  const { server } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world }));
  t.after(() => closeServer(server));
  assert.ok(o.world.snapshot().agents.some((a) => a.teamId === team.id && a.role === "lead"), "appointed as the service starts");
  await waitFor(() => told().length === 1, { ms: 5000, what: "the new lead's notice" });
});
