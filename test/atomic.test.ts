// One transaction helper (src/server/store/atomic.ts): nesting, rollback per level, and observers after the outer commit.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { afterCommit, atomic, speculate } from "../src/server/store/atomic.ts";
import { openDatabase } from "../src/server/db.ts";
import { Messages } from "../src/server/messages.ts";
import type { WorldState } from "../src/shared/types.ts";

function scratch(t: { after(fn: () => void): void }): DatabaseSync {
  const db = openDatabase(":memory:");
  db.exec("CREATE TABLE t (v TEXT)");
  t.after(() => db.close());
  return db;
}
const rows = (db: DatabaseSync) => (db.prepare("SELECT v FROM t ORDER BY rowid").all() as Array<{ v: string }>).map((r) => r.v);
const put = (db: DatabaseSync, v: string) => db.prepare("INSERT INTO t (v) VALUES (?)").run(v);
const boom = () => { throw new Error("boom"); };

test("nested atomic calls commit together, and onCommit runs only after the outermost commit", (t) => {
  const db = scratch(t);
  const seen: string[] = [];
  const out = atomic(db, () => {
    put(db, "outer");
    atomic(db, () => {
      put(db, "inner");
      atomic(db, () => put(db, "innermost"), { onCommit: () => seen.push(`innermost saw ${rows(db).length}, open ${db.isTransaction}`) });
      assert.deepEqual(seen, [], "nothing is announced before the outer commit");
    }, { onCommit: () => seen.push("inner") });
    afterCommit(db, () => seen.push("after"));
    return 7;
  }, { onCommit: () => seen.push("outer") });
  assert.equal(out, 7);
  assert.deepEqual(rows(db), ["outer", "inner", "innermost"]);
  // In registration order; by then the commit is done and readable.
  assert.deepEqual(seen, ["outer", "inner", "innermost saw 3, open false", "after"]);
  assert.equal(db.isTransaction, false);
});

test("a throw in a nested level rolls back only that level, drops its observers, and the outer work commits", (t) => {
  const db = scratch(t);
  const seen: string[] = [];
  atomic(db, () => {
    put(db, "kept");
    assert.throws(() => atomic(db, () => {
      put(db, "dropped");
      atomic(db, () => put(db, "dropped too"), { onCommit: () => seen.push("deep") });
      afterCommit(db, () => seen.push("after in dropped"));
      boom();
    }, { onCommit: () => seen.push("dropped") }), /boom/);
    put(db, "also kept");
  }, { onCommit: () => seen.push("outer") });
  assert.deepEqual(rows(db), ["kept", "also kept"]);
  assert.deepEqual(seen, ["outer"]);
});

test("an uncaught throw rolls back everything and announces nothing; the next call starts fresh", (t) => {
  const db = scratch(t);
  const seen: string[] = [];
  assert.throws(() => atomic(db, () => {
    put(db, "a");
    atomic(db, () => put(db, "b"), { onCommit: () => seen.push("inner") });
    boom();
  }, { onCommit: () => seen.push("outer") }), /boom/);
  assert.deepEqual(rows(db), []);
  assert.deepEqual(seen, []);
  assert.equal(db.isTransaction, false);
  atomic(db, () => put(db, "c"), { onCommit: () => (seen as string[]).push("fresh") });
  assert.deepEqual(rows(db), ["c"]);
  assert.deepEqual(seen, ["fresh"]);
});

test("one function registered at several levels runs once per commit", (t) => {
  const db = scratch(t);
  let n = 0;
  const announce = () => { n++; };
  atomic(db, () => {
    atomic(db, () => put(db, "a"), { onCommit: announce });
    atomic(db, () => atomic(db, () => put(db, "b"), { onCommit: announce }), { onCommit: announce });
    afterCommit(db, announce);
  }, { onCommit: announce });
  assert.equal(n, 1);
});

test("afterCommit outside a transaction runs at once; speculate never keeps its writes or observers", (t) => {
  const db = scratch(t);
  const seen: string[] = [];
  afterCommit(db, () => seen.push("now"));
  assert.deepEqual(seen, ["now"]);
  atomic(db, () => {
    put(db, "real");
    const saw = speculate(db, () => { put(db, "what-if"); afterCommit(db, () => seen.push("speculative")); return rows(db); });
    assert.deepEqual(saw, ["real", "what-if"]);
  });
  assert.equal(speculate(db, () => { put(db, "alone"); return rows(db).length; }), 2);
  assert.deepEqual(rows(db), ["real"]);
  assert.deepEqual(seen, ["now"]);
  assert.equal(db.isTransaction, false);
});

test("inside a transaction atomic did not open, writes are a savepoint in it and observers are dropped", (t) => {
  const db = scratch(t);
  const seen: string[] = [];
  db.exec("BEGIN");
  atomic(db, () => put(db, "joined"), { onCommit: () => seen.push("onCommit") });
  afterCommit(db, () => seen.push("afterCommit"));
  db.exec("ROLLBACK");
  assert.deepEqual(rows(db), []);
  assert.deepEqual(seen, [], "its commit cannot be seen, so nothing is announced early");
});

test("an async function is refused and rolled back: an await must never hold a transaction open", (t) => {
  const db = scratch(t);
  assert.throws(() => atomic(db, (async () => { put(db, "x"); }) as () => unknown), /synchronous/);
  assert.deepEqual(rows(db), []);
  assert.equal(db.isTransaction, false);
});

test("no change notice for a message written in a transaction that then rolls back; one after a commit", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  db.prepare("INSERT INTO world_agents (id, identity, name, first_seen_at) VALUES ('a1', 'pi:a1', 'Ada', 'now')").run();
  const world = () => ({ agents: [{ id: "a1", name: "Ada", paneId: null, status: "offline", teamId: null, taskIds: [] }], teams: [], work: [] }) as unknown as WorldState;
  const notices: string[] = [];
  const messages = new Messages(db, null, world, () => new Date(), (redraw) => notices.push(redraw ? "redraw" : "world"));
  assert.throws(() => atomic(db, () => {
    messages.notice("a1", "about to be rolled back");
    boom();
  }), /boom/);
  assert.deepEqual(notices, [], "a rolled-back write is never announced");
  assert.equal(messages.list().length, 0);
  atomic(db, () => {
    messages.notice("a1", "kept");
    assert.deepEqual(notices, [], "not before the outer commit");
  });
  assert.deepEqual(notices, ["world"]);
  assert.equal(messages.list().length, 1);
});
