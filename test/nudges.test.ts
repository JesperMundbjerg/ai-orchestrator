// The reminders' ledger (src/server/nudges.ts): latches, cooldowns, escalation stages and overlaps, durable across a
// restart because every instance reads the same table.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/server/db.ts";
import { MessageLoops } from "../src/server/loops.ts";
import { OfficeNotices } from "../src/server/notices.ts";
import { Undelivered } from "../src/server/undelivered.ts";
import { MIGRATIONS } from "../src/server/schema/migrations.ts";
import type { Message, WorldState } from "../src/shared/types.ts";
import { KEEP_RESOLVED_MS, Nudges } from "../src/server/nudges.ts";
import { atomic } from "../src/server/store/atomic.ts";
import { tempDir } from "./helpers.ts";

const MIN = 60_000;

/** A ledger on a database file, and a way to open it again as a restarted office would. */
function ledger(t: TestContext) {
  const file = join(tempDir(t, "nudges"), "inbox.sqlite");
  let db = openDatabase(file);
  t.after(() => db.close());
  return {
    nudges: () => new Nudges(db),
    db: () => db,
    restart: () => { db.close(); db = openDatabase(file); },
  };
}

test("a latch says a stage once per episode, through a restart, and a resolved episode starts again at stage 1", (t) => {
  const l = ledger(t);
  assert.equal(l.nudges().due("undelivered:a1", 0), true, "nothing said yet");
  l.nudges().say("undelivered:a1", { target: "founder", stage: 1, at: 1000, cooldownMs: null });
  assert.equal(l.nudges().due("undelivered:a1", 10 * 24 * 60 * MIN), false, "a latch is never due while its episode is open");
  l.restart();
  assert.equal(l.nudges().due("undelivered:a1", 2000), false, "still latched after a restart");
  l.nudges().resolve("undelivered:a1", 3000);
  assert.equal(l.nudges().due("undelivered:a1", 3001), true, "the episode is over");
  l.nudges().say("undelivered:a1", { target: "founder", stage: 1, at: 4000, cooldownMs: null });
  assert.deepEqual(l.nudges().get("undelivered:a1"), { key: "undelivered:a1", target: "founder", stage: 1, nextAt: null, cooldownMs: null, resolvedAt: null });
});

test("a cooldown is due again once it has run out, also after a restart, and records when the stage was said", (t) => {
  const l = ledger(t);
  l.nudges().say("browser:t1", { target: "t1", stage: 1, at: 0, cooldownMs: 15 * MIN });
  l.restart();
  assert.equal(l.nudges().due("browser:t1", 15 * MIN - 1), false);
  assert.equal(l.nudges().due("browser:t1", 15 * MIN), true);
  assert.equal(Nudges.saidAt(l.nudges().get("browser:t1")), 0);
});

test("a stage recorded inside a transaction that rolls back was never said", (t) => {
  const l = ledger(t);
  assert.throws(() => atomic(l.db(), () => {
    l.nudges().say("loop:x", { target: "a,b", stage: 1, at: 0, cooldownMs: 30 * MIN });
    throw new Error("the notice failed");
  }));
  assert.equal(l.nudges().get("loop:x"), null);
});

test("an open unlanded nudge quiets the unpresented reminder for the same worktree, and only while it is open", (t) => {
  const l = ledger(t);
  assert.equal(l.nudges().quiet("unpresented", "/w/atoms"), false);
  l.nudges().say("unlanded:/w/atoms", { target: "a1", stage: 1, at: 0, cooldownMs: 15 * MIN });
  assert.equal(l.nudges().quiet("unpresented", "/w/atoms"), true);
  assert.equal(l.nudges().quiet("unpresented", "/w/other"), false, "another worktree");
  assert.equal(l.nudges().quiet("unlanded", "/w/atoms"), false, "nothing quiets the unlanded reminder");
  l.nudges().resolve("unlanded:/w/atoms", 1);
  assert.equal(l.nudges().quiet("unpresented", "/w/atoms"), false, "landed, cleaned or changed: the unpresented reminder may speak again");
});

test("the sweep forgets only episodes long over whose cooldown has run out", (t) => {
  const l = ledger(t);
  const n = l.nudges();
  n.say("old", { target: "", stage: 1, at: 0, cooldownMs: null });
  n.resolve("old", 0);
  n.say("open", { target: "", stage: 2, at: 0, cooldownMs: null });
  n.say("recent", { target: "", stage: 1, at: 0, cooldownMs: null });
  n.resolve("recent", KEEP_RESOLVED_MS);
  assert.equal(n.prune(KEEP_RESOLVED_MS + 1), 1);
  assert.deepEqual(["old", "open", "recent"].map((k) => !!n.get(k)), [false, true, true]);
  assert.deepEqual(n.openSubjects("unlanded"), []);
});

/** A database as it was before the ledger (migration 30), with `seed` written into its old latch tables; then upgraded. */
function upgraded(t: TestContext, seed: string): DatabaseSync {
  const file = join(tempDir(t, "nudges-upgrade"), "inbox.sqlite");
  const old = new DatabaseSync(file);
  for (let next = 1; next <= 30; next++) {
    old.exec("BEGIN IMMEDIATE");
    MIGRATIONS[next - 1]!(old);
    old.exec(`PRAGMA user_version = ${next}; COMMIT;`);
  }
  old.exec(seed);
  old.close();
  const db = openDatabase(file);
  t.after(() => db.close());
  return db;
}

const short = (from: string, to: string, at: number): Message => ({ id: "m", kind: "message", fromAgentId: from, teamId: null, text: "Thanks.", images: [],
  workId: null, createdAt: new Date(at).toISOString(), deliveries: [{ agentId: to, state: "queued", error: null, updatedAt: "" }],
  toFounder: false, fromOffice: false, allLeads: false });

test("upgrading keeps an acknowledgment loop's latch and its escalation: nothing already said is said again", (t) => {
  const pair = JSON.stringify(["a", "b"]);
  const db = upgraded(t, `INSERT INTO message_loops (pair, sender_id, last_at, recent, warned) VALUES ('${pair}', 'b', ${7 * MIN}, '[]', 1);
    INSERT INTO message_loop_trips (pair, last_at, escalated) VALUES ('${pair}', ${7 * MIN}, 1);`);
  const loops = new MessageLoops(db);
  for (let i = 8; i < 16; i++) assert.equal(loops.observe(short(i % 2 ? "b" : "a", i % 2 ? "a" : "b", i * MIN)), null, "the episode stays warned");
  loops.observe({ ...short("a", "b", 16 * MIN), kind: "handoff" });
  const trip = Array.from({ length: 8 }, (_, i) => loops.observe(short(i % 2 ? "b" : "a", i % 2 ? "a" : "b", (17 + i) * MIN)))[7];
  assert.ok(trip, "a new episode trips");
  assert.equal(trip!.escalate, undefined, "the founder was already told in this recurrence");
});

test("upgrading keeps an announced undelivered episode latched until the agent's queue drains", (t) => {
  const queuedAt = "2026-01-01T00:00:00.000Z";
  const db = upgraded(t, `INSERT INTO world_agents (id, identity, name, first_seen_at) VALUES ('a1', 'pi:a1', 'Ada', 'now');
    INSERT INTO messages (id, kind, text, created_at) VALUES ('m1', 'message', 'hi', '${queuedAt}');
    INSERT INTO message_deliveries (message_id, agent_id, state, updated_at) VALUES ('m1', 'a1', 'queued', '${queuedAt}');
    INSERT INTO undelivered_episodes (agent_id) VALUES ('a1');`);
  const state = { agents: [{ id: "a1", name: "Ada", status: "idle", teamId: null, project: null }], teams: [] } as unknown as WorldState;
  const at = Date.parse(queuedAt) + 60 * MIN;
  assert.equal(new Undelivered(db, new Set(["idle"])).tick(state, at, new OfficeNotices(db)), false, "already announced before the upgrade");
  db.exec("UPDATE message_deliveries SET state = 'delivered'");
  const fresh = new Undelivered(db, new Set(["idle"]));
  fresh.drained(at);
  db.exec(`INSERT INTO messages (id, kind, text, created_at) VALUES ('m2', 'message', 'again', '${queuedAt}');
    INSERT INTO message_deliveries (message_id, agent_id, state, updated_at) VALUES ('m2', 'a1', 'queued', '${queuedAt}');`);
  assert.equal(fresh.tick(state, at, new OfficeNotices(db)), true, "once the queue drained, a new episode is announced");
});

test("upgrading keeps a project's reminder cooldown, whichever reminder set it, and a sent whole-team reminder latched", (t) => {
  const db = upgraded(t, `INSERT INTO unpresented_work (path, reminded_at) VALUES ('/w/atoms', ${10 * MIN}), ('/w/bonds', ${10 * MIN});
    INSERT INTO whole_team_idle (path, notified, reminded_at) VALUES ('/w/atoms', 1, ${20 * MIN}), ('/w/cells', 0, NULL);`);
  const n = new Nudges(db);
  assert.equal(n.due("presentation:/w/atoms", 49 * MIN), false, "the later of the two reminders counts");
  assert.equal(n.due("presentation:/w/atoms", 50 * MIN), true);
  assert.equal(n.due("presentation:/w/bonds", 40 * MIN), true);
  assert.equal(n.due("team-idle:/w/atoms", 1e12), false, "latched until the team is seen working");
  assert.equal(n.due("team-idle:/w/cells", 0), true);
});

test("upgrading keeps what was said about the unlanded state watched now: each stage, and when the agent was told", (t) => {
  const db = upgraded(t, `INSERT INTO unlanded_watch (checkout, state_key, first_seen, agent_at, lead_at, founder_at) VALUES
    ('/w/a', 'k', 0, ${5 * MIN}, NULL, NULL), ('/w/b', 'k', 0, ${5 * MIN}, ${20 * MIN}, NULL), ('/w/c', 'k', 0, ${5 * MIN}, 0, ${65 * MIN}),
    ('/w/d', 'k', 0, NULL, ${60 * MIN}, NULL), ('/w/e', 'k', 0, NULL, NULL, NULL);`);
  const n = new Nudges(db);
  const said = (key: string) => { const x = n.get(key); return x && { stage: x.stage, target: x.target, agentAt: Nudges.saidAt(x) }; };
  assert.deepEqual(said("unlanded:/w/a"), { stage: 1, target: "agent", agentAt: 5 * MIN });
  assert.deepEqual(said("unlanded:/w/b"), { stage: 2, target: "lead", agentAt: 5 * MIN });
  assert.deepEqual(said("unlanded:/w/c"), { stage: 3, target: "founder", agentAt: null });
  assert.equal(said("unlanded:/w/d"), null, "the agent was never told");
  assert.deepEqual(said("unlanded-waiting:/w/d"), { stage: 1, target: "lead", agentAt: null });
  assert.equal(said("unlanded:/w/e"), null);
  assert.equal(n.quiet("unpresented", "/w/a"), true, "an unlanded reminder already said covers the unpresented one");
});
