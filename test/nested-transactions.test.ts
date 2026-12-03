// The nested-transaction failure class (review issue 4): a write helper that opened its own
// BEGIN IMMEDIATE threw "cannot start a transaction within a transaction" when another module's
// transaction was already open. Every helper now joins it as a savepoint. This file uses no new API,
// so it also runs against the old helpers, where it fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../src/server/db.ts";
import { Undelivered } from "../src/server/undelivered.ts";
import { OfficeNotices } from "../src/server/notices.ts";
import type { WorldState } from "../src/shared/types.ts";

test("a latch-and-notice write inside another module's open transaction joins it, and rolls back with it", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const queuedAt = "2026-01-01T00:00:00.000Z";
  db.prepare("INSERT INTO world_agents (id, identity, name, first_seen_at) VALUES ('a1', 'pi:a1', 'Ada', 'now')").run();
  db.prepare("INSERT INTO messages (id, kind, text, created_at) VALUES ('m1', 'message', 'hi', ?)").run(queuedAt);
  db.prepare("INSERT INTO message_deliveries (message_id, agent_id, state, updated_at) VALUES ('m1', 'a1', 'queued', ?)").run(queuedAt);
  const state = { agents: [{ id: "a1", name: "Ada", status: "idle", teamId: null, project: null }], teams: [] } as unknown as WorldState;
  const undelivered = new Undelivered(db, new Set(["idle"]));
  const at = Date.parse(queuedAt) + 60 * 60_000;
  const episodes = () => (db.prepare("SELECT COUNT(*) AS n FROM nudges WHERE key LIKE 'undelivered:%' AND resolved_at IS NULL").get() as { n: number }).n;

  db.exec("BEGIN IMMEDIATE");
  assert.equal(undelivered.tick(state, at, new OfficeNotices(db)), true);
  db.exec("ROLLBACK");
  assert.equal(episodes(), 0, "the latch went with the outer rollback");
  assert.equal(db.isTransaction, false);

  db.exec("BEGIN IMMEDIATE");
  assert.equal(undelivered.tick(state, at, new OfficeNotices(db)), true);
  db.exec("COMMIT");
  assert.equal(episodes(), 1);
});
