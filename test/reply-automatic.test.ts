import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { AutoApprove } from "../src/server/autoapprove.ts";
import { founderDecision } from "../src/server/pipelines/approval.ts";

// replies.automatic (migration 27) tells approve-all's answer from the founder's own without reading events.
const presence: PresenceSource = { available: () => false, forSession: () => null, resolvePane: () => null };
const session = { harness: "manual" as const, sessionId: "reply-automatic-owner" };

function office(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "reply-automatic-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "inbox.sqlite");
  const db = openDatabase(file);
  // Approve all, wired as the office wires it (office.ts): it answers what is submitted, once committed.
  const inbox = new Inbox(db, join(dir, "files"), presence, undefined, { onSubmitted: (id) => auto.answer(id) });
  const auto: AutoApprove = new AutoApprove(db, inbox);
  // One answered by approve all, one by the founder, one by the founder after approve all is off again.
  auto.setEnabled(true);
  const automatic = inbox.submit({ session, item: { type: "milestone", fixed: "Fixed.", title: "Auto" } }).itemId;
  auto.setEnabled(false);
  const founder = inbox.submit({ session, item: { type: "milestone", fixed: "Fixed.", title: "Founder" } }).itemId;
  inbox.answer(founder, { id: "founder-accept", revision: 1, action: "accept" });
  const changes = inbox.submit({ session, item: { type: "try", title: "Try it", preview: "http://localhost:3000" } }).itemId;
  inbox.answer(changes, { id: "founder-changes", revision: 1, action: "request_changes", text: "Not yet." });
  return { dir, file, db, automatic, founder, changes };
}

test("an approve-all reply and a founder reply are told apart by the reply itself", (t) => {
  const { db, automatic, founder, changes } = office(t);
  t.after(() => db.close());
  const flags = db.prepare("SELECT id, automatic FROM replies ORDER BY id").all().map((r) => [r.id, r.automatic]);
  assert.deepEqual(flags, [[`approve-all:${automatic}:1`, 1], ["founder-accept", 0], ["founder-changes", 0]]);
  // Events no longer decide it: with the history gone, the answer is the same.
  db.exec("DELETE FROM events");
  assert.deepEqual(founderDecision(db, automatic, 1), { action: "accept", automatic: true, stale: false });
  assert.deepEqual(founderDecision(db, founder, 1), { action: "accept", automatic: false, stale: false });
  assert.deepEqual(founderDecision(db, changes, 1), { action: "request_changes", automatic: false, stale: false });
});

test("migration 27 backfills automatic from the events of replies queued before it", (t) => {
  const { file, db, automatic, founder, changes } = office(t);
  // Back to schema 26: no column and no indexes, as every existing office is now.
  db.exec(`DROP INDEX events_kind; DROP INDEX work_state_updated; DROP INDEX deliveries_agent;
    DROP INDEX pipeline_files_run; DROP INDEX pipeline_item_bindings_run;
    ALTER TABLE replies DROP COLUMN automatic; PRAGMA user_version = 26;`);
  db.close();

  const reopened = openDatabase(file);
  t.after(() => reopened.close());
  assert.ok(Number(reopened.prepare("PRAGMA user_version").get()!.user_version) >= 27, "migration 27 ran (later ones may follow)");
  assert.deepEqual(founderDecision(reopened, automatic, 1), { action: "accept", automatic: true, stale: false });
  assert.deepEqual(founderDecision(reopened, founder, 1), { action: "accept", automatic: false, stale: false });
  assert.deepEqual(founderDecision(reopened, changes, 1), { action: "request_changes", automatic: false, stale: false });
  const indexes = reopened.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('events_kind', 'work_state_updated', 'deliveries_agent', 'pipeline_files_run', 'pipeline_item_bindings_run')").all();
  assert.equal(indexes.length, 5);
});

test("the backfill keeps the old rule: any reply queued by the system counts as automatic", (t) => {
  const { file, db, founder } = office(t);
  // A removed QA-era answer: a system event without autoApproved. founderDecision read it as automatic before.
  db.exec("ALTER TABLE replies DROP COLUMN automatic; PRAGMA user_version = 26;");
  db.prepare("UPDATE events SET actor = 'system', detail = json_remove(detail, '$.autoApproved') WHERE kind = 'reply.queued' AND json_extract(detail, '$.deliveryId') = 'founder-accept'").run();
  db.close();
  const reopened = openDatabase(file);
  t.after(() => reopened.close());
  assert.equal(founderDecision(reopened, founder, 1)?.automatic, true);
});
