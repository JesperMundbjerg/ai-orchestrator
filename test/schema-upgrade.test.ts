// Every recorded schema version upgrades to the current one (src/server/schema/migrations.ts): nothing lost, foreign
// keys and integrity intact, and the same schema as a database built fresh.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/server/db.ts";
import { MIGRATIONS } from "../src/server/schema/migrations.ts";
import { tempDir } from "./helpers.ts";

/** A database file that has had exactly the first `version` migrations, as db.ts would have run them. */
function at(t: TestContext, version: number, name = `v${version}`): { file: string; db: DatabaseSync } {
  const file = join(tempDir(t, "schema-upgrade"), `${name}.sqlite`);
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON");
  for (let next = 1; next <= version; next++) {
    db.exec("BEGIN IMMEDIATE");
    MIGRATIONS[next - 1]!(db);
    db.exec(`PRAGMA user_version = ${next}; COMMIT;`);
  }
  return { file, db };
}

/** sqlite_master as a comparable list: every table, index and trigger with its statement, whitespace aside. */
function schema(db: DatabaseSync): string[] {
  return (db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name != 'sqlite_sequence' ORDER BY type, name").all() as Array<Record<string, string | null>>)
    .map((r) => `${r.type} ${r.name} on ${r.tbl_name}: ${(r.sql ?? "").replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")")}`);
}

function healthy(db: DatabaseSync, what: string): void {
  assert.equal(Number(db.prepare("PRAGMA user_version").get()!.user_version), MIGRATIONS.length, what);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [], `${what}: foreign keys`);
  assert.equal(String(db.prepare("PRAGMA integrity_check").get()!.integrity_check), "ok", `${what}: integrity`);
}

const count = (db: DatabaseSync, table: string) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n);

/** Rows in the tables every version has had since migration 1, consistent with their foreign keys. */
function seed(db: DatabaseSync): void {
  db.exec(`INSERT INTO teams (id, name, standing, created_at) VALUES ('t1', 'Atoms', 1, '2026-01-01T00:00:00Z');
    INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('a1', 'pi:a1', 'Ada', 't1', 'lead', '2026-01-01T00:00:00Z');
    INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('a2', 'pi:a2', 'Bo', 't1', 'member', '2026-01-02T00:00:00Z');
    INSERT INTO messages (id, kind, from_agent_id, team_id, text, created_at) VALUES ('m1', 'message', 'a1', 't1', 'hi', '2026-01-03T00:00:00Z');
    INSERT INTO message_deliveries (message_id, agent_id, state, updated_at) VALUES ('m1', 'a2', 'delivered', '2026-01-03T00:00:00Z');`);
}
const SEEDED = { teams: 1, world_agents: 2, messages: 1, message_deliveries: 1 };

const fresh = (t: TestContext) => {
  const db = openDatabase(join(tempDir(t, "schema-fresh"), "fresh.sqlite"));
  t.after(() => db.close());
  return schema(db);
};

test("an empty database and one at every recorded version upgrade to the current schema, keeping their rows", (t) => {
  const want = fresh(t);
  assert.ok(MIGRATIONS.length >= 30);
  for (let version = 0; version < MIGRATIONS.length; version++) {
    const { file, db } = at(t, version);
    if (version >= 1) seed(db);
    db.close();
    const up = openDatabase(file);
    try {
      healthy(up, `from ${version}`);
      if (version >= 1) for (const [table, n] of Object.entries(SEEDED)) assert.equal(count(up, table), n, `from ${version}: ${table}`);
      assert.deepEqual(schema(up), want, `from ${version}: the same schema as a fresh database`);
    } finally { up.close(); }
  }
});

test("an unversioned database of the old pre-feature shape upgrades with its teams, agents and instructions", (t) => {
  const { file, db } = at(t, 0, "legacy");
  db.exec(`
    CREATE TABLE teams (id TEXT PRIMARY KEY, name TEXT NOT NULL, structure TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE world_agents (id TEXT PRIMARY KEY, identity TEXT NOT NULL UNIQUE, name TEXT NOT NULL, team_id TEXT, role TEXT NOT NULL DEFAULT 'member', first_seen_at TEXT NOT NULL);
    CREATE TABLE team_orders (id TEXT PRIMARY KEY, team_id TEXT NOT NULL, text TEXT NOT NULL, client_id TEXT UNIQUE, created_at TEXT NOT NULL);
    CREATE TABLE order_deliveries (order_id TEXT NOT NULL, agent_id TEXT NOT NULL, state TEXT NOT NULL, error TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (order_id, agent_id));
    INSERT INTO teams VALUES ('t1', 'Mission Control', 'dispatch', '2026-09-27T10:00:00Z');
    INSERT INTO world_agents VALUES ('a1', 'pi:/lead', 'Alma', 't1', 'lead', '2026-09-27T10:00:00Z');
    INSERT INTO world_agents VALUES ('a2', 'pi:/crew', 'Bea', 't1', 'lead', '2026-09-27T09:00:00Z');
    INSERT INTO team_orders VALUES ('o1', 't1', 'Ship the login page', 'c1', '2026-09-27T11:00:00Z');
    INSERT INTO order_deliveries VALUES ('o1', 'a1', 'delivered', NULL, '2026-09-27T11:00:05Z');`);
  db.close();
  const up = openDatabase(file);
  t.after(() => up.close());
  healthy(up, "legacy");
  assert.equal(count(up, "messages"), 1);
  assert.equal(count(up, "message_deliveries"), 1);
  assert.equal(count(up, "world_agents"), 2);
  // Both were leads; adoption gives every old record the same last sighting, so the one seen first stays lead.
  assert.deepEqual(up.prepare("SELECT id, team_id, role FROM world_agents ORDER BY id").all().map((r) => ({ ...r })),
    [{ id: "a1", team_id: "t1", role: "member" }, { id: "a2", team_id: "t1", role: "lead" }]);
});

/** What the service constructors created on every start up to version 28, verbatim (now migration 29). */
const CONSTRUCTOR_DDL = `
  CREATE TABLE IF NOT EXISTS office_workspaces (
    workspace_id TEXT NOT NULL,
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    repo_root TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, team_id)
  );
  CREATE TABLE IF NOT EXISTS desktop_sessions (
      harness TEXT NOT NULL,
      session_id TEXT NOT NULL,
      cwd TEXT NOT NULL,
      registered_at TEXT NOT NULL,
      last_spoke_at TEXT NOT NULL,
      PRIMARY KEY (harness, session_id)
    );
  ALTER TABLE desktop_sessions ADD COLUMN listener_seen_at TEXT;
  CREATE TABLE IF NOT EXISTS team_lead_roles (
      team_id TEXT PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
      text TEXT NOT NULL DEFAULT '',
      path TEXT NOT NULL DEFAULT ''
    );
  CREATE TABLE IF NOT EXISTS team_merge_instructions (
      team_id TEXT PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
      text TEXT NOT NULL DEFAULT '',
      path TEXT NOT NULL DEFAULT ''
    );
  CREATE TABLE IF NOT EXISTS unlanded_watch (
      checkout TEXT PRIMARY KEY,
      state_key TEXT NOT NULL,
      first_seen INTEGER NOT NULL,
      agent_at INTEGER,
      lead_at INTEGER,
      founder_at INTEGER
    );
  ALTER TABLE unlanded_watch ADD COLUMN hold_reason TEXT;
  ALTER TABLE unlanded_watch ADD COLUMN hold_by TEXT;
  ALTER TABLE unlanded_watch ADD COLUMN held_at INTEGER;
  ALTER TABLE unlanded_watch ADD COLUMN resume_at INTEGER;
  CREATE TABLE IF NOT EXISTS agent_switch_handoffs (
    switch_id TEXT PRIMARY KEY REFERENCES agent_switches(id),
    mode TEXT NOT NULL CHECK (mode IN ('factual'))
  );`;

test("a version 28 database the old constructors had completed upgrades to the fresh schema, keeping their rows", (t) => {
  const want = fresh(t);
  const { file, db } = at(t, 28);
  db.exec(CONSTRUCTOR_DDL);
  seed(db);
  db.exec(`INSERT INTO desktop_sessions VALUES ('claude', 's1', '/x', 'now', 'now', 'now');
    INSERT INTO unlanded_watch (checkout, state_key, first_seen, agent_at, hold_reason) VALUES ('/x', 'k', 1, 2, 'snapshot');
    INSERT INTO team_lead_roles VALUES ('t1', 'Lead well', '');
    INSERT INTO office_workspaces VALUES ('w1', 't1', '/r', 'now');`);
  db.close();
  const up = openDatabase(file);
  t.after(() => up.close());
  healthy(up, "28 with constructor tables");
  assert.deepEqual(schema(up), want);
  assert.deepEqual({ ...up.prepare("SELECT agent_at, hold_reason FROM unlanded_watch").get() }, { agent_at: 2, hold_reason: "snapshot" });
  assert.equal(String(up.prepare("SELECT listener_seen_at FROM desktop_sessions").get()!.listener_seen_at), "now");
  assert.equal(String(up.prepare("SELECT text FROM team_lead_roles").get()!.text), "Lead well");
  assert.equal(count(up, "office_workspaces"), 1);
});

test("migration 30: duplicate leads are repaired deterministically, losing nothing, and a second lead is then refused", (t) => {
  const { file, db } = at(t, 29);
  db.exec(`INSERT INTO teams (id, name, standing, created_at) VALUES ('t1', 'Atoms', 1, 'x'), ('t2', 'Bits', 1, 'x');
    INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at, last_seen_at, removed) VALUES
      ('old', 'i1', 'Old', 't1', 'lead', '2026-01-01', '2026-03-01', 0),
      ('recent', 'i2', 'Recent', 't1', 'lead', '2026-02-01', '2026-03-05', 0),
      ('gone', 'i3', 'Gone', 't1', 'lead', '2026-01-01', '2026-03-09', 1),
      ('tie-a', 'i4', 'TieA', 't2', 'lead', '2026-01-02', '2026-03-01', 0),
      ('tie-b', 'i5', 'TieB', 't2', 'lead', '2026-01-01', '2026-03-01', 0),
      ('loose', 'i6', 'Loose', NULL, 'lead', '2026-01-01', NULL, 0),
      ('crew', 'i7', 'Crew', 't1', 'member', '2026-01-01', NULL, 0);`);
  const before = db.prepare("SELECT id, identity, name, team_id, first_seen_at, last_seen_at, removed FROM world_agents ORDER BY id").all().map((r) => ({ ...r }));
  db.close();
  const up = openDatabase(file);
  t.after(() => up.close());
  healthy(up, "duplicate leads");
  const leads = up.prepare("SELECT id FROM world_agents WHERE role = 'lead' ORDER BY id").all().map((r) => r.id);
  // t1: not removed, then the most recently seen; t2: seen as recently, so the one seen first. No team: untouched.
  assert.deepEqual(leads, ["loose", "recent", "tie-b"]);
  assert.deepEqual(up.prepare("SELECT id, identity, name, team_id, first_seen_at, last_seen_at, removed FROM world_agents ORDER BY id").all().map((r) => ({ ...r })), before,
    "only roles changed");
  assert.throws(() => up.prepare("UPDATE world_agents SET role = 'lead' WHERE id = 'crew'").run(), /UNIQUE constraint failed/);
  up.prepare("UPDATE world_agents SET role = 'member' WHERE id = 'recent'").run();
  up.prepare("UPDATE world_agents SET role = 'lead' WHERE id = 'crew'").run();
});

test("migration 67 says an agent last ran in the office only when it was not seen after its last session there ended", (t) => {
  const { file, db } = at(t, 66, "ran-in");
  const agent = (id: string, seen: string) => db.prepare("INSERT INTO world_agents (id, identity, name, first_seen_at, last_seen_at) VALUES (?, ?, ?, '2026-01-01', ?)").run(id, `claude:/${id}`, id, seen);
  const session = (id: string, state: string, ended: string | null) => db.prepare(`INSERT INTO sdk_sessions (id, harness, agent_id, cwd, state, created_at, updated_at, ended_at)
    VALUES (?, 'claude', ?, '/w', ?, '2026-01-01', '2026-01-02T00:00:00Z', ?)`).run(`s-${id}`, id, state, ended);
  agent("ended", "2026-01-01T23:59:00Z"); session("ended", "ended", "2026-01-02T00:00:00Z");
  agent("back", "2026-01-03T00:00:00Z"); session("back", "ended", "2026-01-02T00:00:00Z");
  agent("open", "2026-01-01T23:59:00Z"); session("open", "idle", null);
  agent("terminal", "2026-01-01T23:59:00Z");
  db.close();
  const up = openDatabase(file);
  t.after(() => up.close());
  assert.deepEqual(up.prepare("SELECT id, ran_in FROM world_agents ORDER BY id").all().map((r) => [r.id, r.ran_in]),
    [["back", null], ["ended", "office"], ["open", null], ["terminal", null]]);
});

test("migration 68 keeps a session standing on its usage limit now as a stop with no known reset, and no other", (t) => {
  const { file, db } = at(t, 67, "usage-stop");
  const session = (id: string, state: string, error: string | null) => db.prepare(`INSERT INTO sdk_sessions (id, harness, cwd, state, error, created_at, updated_at)
    VALUES (?, 'claude', '/w', ?, ?, '2026-12-23', '2026-12-23T13:20:00.000Z')`).run(id, state, error);
  session("billing", "error", "billing_error"); session("idle", "idle", null); session("limit", "error", "rate_limit");
  db.close();
  const up = openDatabase(file);
  t.after(() => up.close());
  const stops = up.prepare("SELECT id, usage_stop FROM sdk_sessions ORDER BY id").all().map((r) => [r.id, r.usage_stop ? JSON.parse(String(r.usage_stop)) : null]);
  assert.deepEqual(stops, [["billing", null], ["idle", null], ["limit", { at: "2026-12-23T13:20:00.000Z", resetsAt: null, spent: true, tries: 0, releasedAt: null, held: false }]]);
});
