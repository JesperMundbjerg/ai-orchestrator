// DESIGN "A page comment is a conversation": a declined or answered comment stays until the founder has seen it. It waits
// (state declined/answered, not done, on the awaiting list) for his OK (verify verified), which makes it done; still wrong
// reopens it. Comments declined or answered before the office asked for an OK stay done: they are history.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/server/db.ts";
import { MIGRATIONS } from "../src/server/schema/migrations.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { isDoneComment, type PageCommentEvent } from "../src/shared/pagecomments.ts";
import { awaitingFounder } from "../src/shared/awaiting.ts";
import type { Message, WorldState } from "../src/shared/types.ts";
import { threadView } from "../src/ui/commentThread.ts";
import { tempDir } from "./helpers.ts";

const NOW = "2026-12-01T10:00:00.000Z";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "inbox-ack-"));
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents: [{ id: "a1", teamId: "t1", role: "lead", cwd: null, name: "Lead", status: "idle" }] } as unknown as WorldState;
  const told: Array<{ text?: string }> = [];
  const db = openDatabase(":memory:");
  const comments = new PageComments(db, {
    state: () => state,
    instruct: (_team, input) => { told.push(input); return { id: `m${told.length}` } as Message; },
    message: (id) => ({ id, deliveries: [{ state: "delivered", agentId: "a1" }] }) as unknown as Message,
  }, join(dir, "page-comments.json"), () => new Date(NOW), { landingPollMs: 0 });
  const send = (text: string) => { const id = comments.enqueue("t1", { text }).id; comments.sync(); return id; };
  return { comments, db, send, told };
}

test("a new decline is not done: it shows as declined and waits for the founder until he says OK", () => {
  const { comments, send } = setup();
  const id = send("Make the sun bigger.");
  const c = comments.setStatus(id, { status: "declined", note: "It is to scale." });
  assert.deepEqual([c.status, c.state, c.awaitsAck, isDoneComment(c)], ["declined", "declined", NOW, false]);
  assert.deepEqual(comments.list({ done: false }).comments.map((x) => x.id), [id], "the page's open pins keep it");
  assert.deepEqual(comments.list({ done: true }).comments, []);
  assert.deepEqual(comments.awaiting().awaiting.map((e) => [e.comment.id, e.action, e.since, e.releaseWithout]), [[id, "judge", NOW, false]], "Needs you lists it like a fix to check");
  assert.throws(() => comments.releaseWithout(id), /declined and waits for the founder's check/);
});

test("the founder's OK (verify verified) makes a decline or an answer done, with a verdict entry; OK again changes nothing", () => {
  const { comments, send } = setup();
  for (const [status, note] of [["declined", "It is to scale."], ["answered", "Because of tidal locking."]] as const) {
    const id = send(`A comment to be ${status}`);
    comments.setStatus(id, { status, note });
    const { comment } = comments.verify(id, { verdict: "verified", note: "OK, understood." });
    assert.deepEqual([comment.status, comment.state, comment.awaitsAck, comment.verification, comment.verifiedAt, isDoneComment(comment)], [status, "done", null, "verified", NOW, true], status);
    const entries = comments.thread(id).entries;
    assert.deepEqual([entries.at(-1)!.kind, entries.at(-1)!.from, entries.at(-1)!.verdict, entries.at(-1)!.text], ["verdict", "founder", "verified", "OK, understood."]);
    assert.equal(comments.verify(id, { verdict: "verified" }).comment.entryCount, comment.entryCount, "OK again adds nothing");
    assert.equal(threadView(entries).at(-1)!.head, "You said OK", "the office reads it as his OK, not as a checked fix");
    assert.deepEqual(comments.list({ done: true, ids: [id] }).comments.map((x) => x.id), [id]);
  }
  assert.deepEqual(comments.awaiting().awaiting, []);
  assert.deepEqual(awaitingFounder(comments.list({}).comments), []);
});

test("still wrong on a decline reopens it for the lead with the founder's note; the decline is kept as an attempt", () => {
  const { comments, send, told } = setup();
  const id = send("Make the sun bigger.");
  comments.setStatus(id, { status: "declined", note: "It is to scale." });
  const { comment } = comments.verify(id, { verdict: "still-wrong", note: "Scale is not the point: nobody can find it." });
  assert.deepEqual([comment.status, comment.state, comment.awaitsAck, comment.note, comment.verification], ["working", "still-wrong", null, null, null]);
  assert.deepEqual([comment.history.length, comment.history[0]!.note, comment.history[0]!.verdictNote], [1, "It is to scale.", "Scale is not the point: nobody can find it."]);
  const message = told.at(-1)!.text!;
  assert.match(message, new RegExp(`^\\[Page comment ${id} decline not accepted\\]`));
  assert.match(message, /It is to scale\./, "the lead sees what it said");
  assert.match(message, /nobody can find it/);
  assert.match(message, new RegExp(`inbox comment fixed ${id} --commit SHA`));
  assert.deepEqual(comments.awaiting().awaiting.map((e) => [e.comment.id, e.action]), [[id, "waiting"]], "back with the team, he waits on it");
  comments.setStatus(id, { status: "declined", note: "Still to scale, but I added a label." });
  assert.equal(comments.get(id).state, "declined", "declined again, it waits for his OK again");
});

test("the stream carries each step: declined (not done), then done after the OK", () => {
  const { comments, send } = setup();
  const id = send("Make the sun bigger.");
  const heard: PageCommentEvent[] = [];
  comments.listeners.add((e) => heard.push(e));
  comments.setStatus(id, { status: "declined", note: "It is to scale." });
  comments.verify(id, { verdict: "verified" });
  assert.deepEqual(heard.map((e) => [e.status, e.state, e.awaitsAck, e.verification]), [["declined", "declined", NOW, null], ["declined", "done", null, "verified"]]);
});

/** A database as the migration before the OK left it, holding a declined and an answered comment. */
function before(t: TestContext): string {
  const file = join(tempDir(t, "ack-migration"), "inbox.sqlite");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON");
  for (let next = 1; next < MIGRATIONS.length; next++) {
    db.exec("BEGIN IMMEDIATE");
    MIGRATIONS[next - 1]!(db);
    db.exec(`PRAGMA user_version = ${next}; COMMIT;`);
  }
  for (const [id, status, note] of [["pc-00000000d1", "declined", "Out of scope"], ["pc-00000000d2", "answered", "Tidal locking."]]) {
    db.prepare(`INSERT INTO page_comments (id, team_id, text, page, status, note, attempts, fingerprint, created_at, updated_at, message_id)
      VALUES (?, 't1', 'old', '{}', ?, ?, 1, ?, ?, ?, 'm1')`).run(id!, status!, note!, `f-${id}`, NOW, NOW);
    db.prepare("INSERT INTO page_comment_entries (comment_id, n, kind, from_side, text, at) VALUES (?, 1, 'comment', 'founder', 'old', ?)").run(id!, NOW);
  }
  db.close();
  return file;
}

test("declines and answers from before the OK stay done after the migration; only an old answer can still be sent back", (t) => {
  const file = before(t);
  const db = openDatabase(file);
  t.after(() => db.close());
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents: [] } as unknown as WorldState;
  const comments = new PageComments(db, { state: () => state, instruct: () => ({ id: "mx" }) as Message, message: (id) => ({ id, deliveries: [] }) as unknown as Message }, join(file, "..", "pc.json"), () => new Date(NOW), { landingPollMs: 0 });
  for (const id of ["pc-00000000d1", "pc-00000000d2"]) {
    const c = comments.get(id);
    assert.deepEqual([c.awaitsAck, c.state, isDoneComment(c)], [null, "done", true], id);
  }
  assert.deepEqual(comments.awaiting().awaiting, []);
  assert.deepEqual(comments.list({ done: false }).comments, []);
  assert.throws(() => comments.verify("pc-00000000d1", { verdict: "verified" }), (err: Error & { code?: string }) => err.code === "comment_closed");
  assert.throws(() => comments.verify("pc-00000000d1", { verdict: "still-wrong", note: "Fix it" }), (err: Error & { code?: string }) => err.code === "comment_closed", "an old decline is history");
  assert.equal(comments.verify("pc-00000000d2", { verdict: "still-wrong", note: "Still unclear" }).comment.status, "working", "an old answer can still be sent back, as before");
});
