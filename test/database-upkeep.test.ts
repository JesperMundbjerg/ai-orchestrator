import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { statSync } from "node:fs";
import { openDatabase } from "../src/server/db.ts";
import { databaseUpkeep, reclaimSpace } from "../src/server/office.ts";
import { tempDir } from "./helpers.ts";

test("the office reclaims freed space once, switching to incremental auto-vacuum, and keeps every row", t => {
  const file = join(tempDir(t, "upkeep"), "inbox.sqlite");
  const db = openDatabase(file); t.after(() => db.close());
  db.exec("CREATE TABLE filler (body TEXT); CREATE TABLE kept (n INTEGER)");
  const fill = db.prepare("INSERT INTO filler VALUES (?)"); for (let i = 0; i < 400; i++) fill.run("x".repeat(4000));
  for (let i = 0; i < 50; i++) db.prepare("INSERT INTO kept VALUES (?)").run(i);
  db.exec("DELETE FROM filler; PRAGMA wal_checkpoint(TRUNCATE)");
  const freed = Number(db.prepare("PRAGMA freelist_count").get()!.freelist_count); const before = statSync(file).size;
  assert.ok(freed > 300);
  const said: string[] = []; reclaimSpace(db, line => said.push(line)); db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  assert.equal(Number(db.prepare("PRAGMA auto_vacuum").get()!.auto_vacuum), 2);
  assert.equal(Number(db.prepare("PRAGMA freelist_count").get()!.freelist_count), 0);
  assert.ok(before - statSync(file).size >= freed * 4096 * 0.9, `${before} -> ${statSync(file).size}, ${freed} pages freed`);
  assert.equal(Number(db.prepare("SELECT count(*) AS n FROM kept").get()!.n), 50);
  assert.equal(said.length, 1);
  reclaimSpace(db, line => said.push(line));
  assert.equal(said.length, 1, "an incremental database is not vacuumed again");
  assert.deepEqual(db.prepare("PRAGMA integrity_check").all().map(r => r.integrity_check), ["ok"]);
});

test("the daily upkeep runs at the first sweep, then once a day, and gives back pages freed since", t => {
  const db = openDatabase(join(tempDir(t, "upkeep"), "inbox.sqlite")); t.after(() => db.close());
  reclaimSpace(db);
  let now = 1_000; const upkeep = databaseUpkeep(db, () => now, 1_000);
  db.exec("CREATE TABLE filler (body TEXT)"); for (let i = 0; i < 100; i++) db.prepare("INSERT INTO filler VALUES (?)").run("x".repeat(4000));
  db.exec("DELETE FROM filler");
  assert.ok(Number(db.prepare("PRAGMA freelist_count").get()!.freelist_count) > 50);
  assert.equal(upkeep(), true);
  assert.equal(Number(db.prepare("PRAGMA freelist_count").get()!.freelist_count), 0);
  now += 999; assert.equal(upkeep(), false);
  now += 1; assert.equal(upkeep(), true);
});
