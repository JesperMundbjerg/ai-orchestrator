// A page comment that only asks a question is closed as `answered`: the note is the answer, it is final like declined,
// the page reads the answer in the event, and it waits for the founder's look: his OK (verified) makes it done, still
// unclear sends it back. One answered before the OK existed is done (pagecomments-ack.test.ts has the rest).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { PageComments, commentStatusSchema } from "../src/server/pagecomments.ts";
import { AGENT_COMMENT_STATUSES, CLOSED_COMMENT_STATUSES, attemptKind, isDoneComment } from "../src/shared/pagecomments.ts";
import { awaitingFounder } from "../src/shared/awaiting.ts";
import { commentLine } from "../src/cli/inbox.ts";
import type { Message, WorldState } from "../src/shared/types.ts";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "inbox-answered-"));
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents: [{ id: "a1", teamId: "t1", role: "lead", cwd: null, name: "Lead", status: "idle" }] } as unknown as WorldState;
  const told: Array<{ text?: string; clientId?: string }> = [];
  const comments = new PageComments(openDatabase(":memory:"), {
    state: () => state,
    instruct: (_team, input) => { told.push(input); return { id: `m${told.length}` } as Message; },
    message: (id) => ({ id, deliveries: [{ state: "delivered", agentId: "a1" }] }) as unknown as Message,
  }, join(dir, "page-comments.json"), () => new Date("2026-12-01T10:00:00Z"), { landingPollMs: 0 });
  const id = comments.enqueue("t1", { text: "Why does the moon always show us one face?", page: { url: "http://localhost:3000/moon" }, kind: "question" }).id;
  comments.sync();
  return { comments, id, told };
}

const ANSWER = "Tidal locking: the Earth's pull slowed the moon's spin until one rotation takes exactly one orbit.\nSo the same side faces us.";

test("answered is something the fixer may set, and is closed like declined", () => {
  assert.ok((AGENT_COMMENT_STATUSES as readonly string[]).includes("answered"));
  assert.ok(CLOSED_COMMENT_STATUSES.includes("answered"));
});

test("the team's words are taken whole or refused with the limit, never cut: an answer, a decline, a note while working, a question", () => {
  const { comments, id } = setup();
  const tooLong = (what: string) => (err: Error & { code?: string }) => err.code === "note_too_long" && err.message.startsWith(`${what} is 2001 characters; keep it to 2000 or fewer`);
  const long = "y".repeat(2001);
  assert.throws(() => comments.setStatus(id, { status: "answered", note: long }), tooLong("the answer"));
  assert.throws(() => comments.setStatus(id, { status: "declined", note: long }), tooLong("the note"));
  assert.throws(() => comments.setStatus(id, { status: "working", note: long }), tooLong("the note"));
  assert.throws(() => comments.ask(id, { question: long }), tooLong("the question"));
  assert.equal(comments.thread(id).entries.length, 1, "nothing was written");
  assert.equal(comments.setStatus(id, { status: "answered", note: ` ${long.slice(1)} ` }).note?.length, 2000, "2,000 fit, spaces around it aside");
});

test("answered closes the comment with the note as the answer, no commit, and tells the page", () => {
  const { comments, id } = setup();
  const heard: Array<[string, string | null]> = [];
  comments.listeners.add((e) => heard.push([e.status, e.note]));
  comments.setStatus(id, { status: "working" });
  const c = comments.setStatus(id, { status: "answered", note: ANSWER });
  assert.deepEqual([c.status, c.note, c.commit, c.fixedAt, c.landing, c.verification], ["answered", ANSWER, null, null, null, null], "the answer keeps its lines");
  assert.deepEqual(heard.at(-1), ["answered", ANSWER], "what the page reads is the answer");
  assert.equal(comments.get(id).note, ANSWER);
});

test("answered needs a note and takes no commit", () => {
  const { comments, id } = setup();
  assert.throws(() => comments.setStatus(id, { status: "answered" }), /give the answer/);
  assert.throws(() => comments.setStatus(id, { status: "answered", note: "  " }), /give the answer/);
  assert.throws(() => comments.setStatus(id, { status: "answered", note: ANSWER, commit: "abc1234" }), /no commit/);
  assert.equal(comments.get(id).status, "delivered", "a refused call changes nothing");
  // The same refusals at the HTTP boundary.
  assert.throws(() => commentStatusSchema.parse({ status: "answered" }), /note/);
  assert.throws(() => commentStatusSchema.parse({ status: "answered", note: ANSWER, commit: "abc1234" }), /commit/);
  assert.deepEqual(commentStatusSchema.parse({ status: "answered", note: ANSWER }).note, ANSWER);
});

test("answered is final: the same close repeats, anything else is refused, it cannot be edited or asked about", () => {
  const { comments, id } = setup();
  comments.setStatus(id, { status: "answered", note: ANSWER });
  assert.equal(comments.setStatus(id, { status: "answered", note: ANSWER }).status, "answered", "repeating the same close is fine");
  assert.throws(() => comments.setStatus(id, { status: "answered", note: "A different answer" }), /already answered/);
  assert.throws(() => comments.setStatus(id, { status: "declined", note: "no" }), /already answered/);
  assert.throws(() => comments.setStatus(id, { status: "fixed", note: "Done" }), /already answered/);
  assert.throws(() => comments.setStatus(id, { status: "working" }), /already answered/);
  assert.throws(() => comments.ask(id, { question: "Which moon?" }), /already answered/);
  assert.throws(() => comments.edit(id, { text: "Why is it so?" }), /already answered/);
});

test("answered waits for the founder's OK, as a fix waits for his check; after the OK he has nothing to act on", () => {
  assert.equal(isDoneComment({ status: "answered", verification: null }), true, "one without the marker (from before the OK existed) is done");
  assert.equal(isDoneComment({ status: "answered", verification: null, awaitsAck: "2026-12-01T10:00:00.000Z" }), false);
  const { comments, id } = setup();
  comments.setStatus(id, { status: "answered", note: ANSWER });
  assert.deepEqual(comments.awaiting().awaiting.map((e) => [e.comment.id, e.action, e.since, e.releaseWithout]), [[id, "judge", "2026-12-01T10:00:00.000Z", false]]);
  assert.deepEqual(awaitingFounder(comments.list({}).comments).map((e) => e.comment.id), [id], "the shared rule agrees");
  comments.verify(id, { verdict: "verified" });
  assert.deepEqual(comments.awaiting().awaiting, []);
  assert.deepEqual(awaitingFounder(comments.list({}).comments), []);
});

test("answered after a send-back waits for the OK again", () => {
  const { comments, id } = setup();
  comments.setStatus(id, { status: "answered", note: ANSWER });
  comments.verify(id, { verdict: "still-wrong", note: "What is tidal locking?" });
  assert.deepEqual(comments.awaiting().awaiting.map((e) => [e.comment.id, e.action]), [[id, "waiting"]], "while it is back with the team it is awaited");
  comments.setStatus(id, { status: "answered", note: "Gravity grips the moon's lopsided bulge, so it spins once per orbit." });
  assert.deepEqual(comments.awaiting().awaiting.map((e) => [e.comment.id, e.action]), [[id, "judge"]], "answered again, it waits for his look again");
  comments.verify(id, { verdict: "verified" });
  assert.deepEqual(awaitingFounder(comments.list({}).comments), []);
});

test("still unclear reopens the same answered comment, keeps the answer and tells the lead", () => {
  const { comments, id, told } = setup();
  const answered = comments.setStatus(id, { status: "answered", note: ANSWER });
  assert.equal(comments.get(id).state, "answered");

  const { comment, followUp } = comments.verify(id, { verdict: "still-wrong", note: "I do not follow the tidal part." });
  assert.equal(followUp, null);
  assert.deepEqual([comment.id, comment.status, comment.note, comment.verification], [id, "working", null, null]);
  assert.equal(comment.history.length, 1);
  assert.deepEqual([comment.history[0]!.note, comment.history[0]!.verdictNote, comment.history[0]!.fixedAt], [answered.note, "I do not follow the tidal part.", null]);
  assert.equal(attemptKind(comment.history[0]!), "answer");

  const message = told.at(-1)!;
  assert.match(message.text!, new RegExp(`^\\[Page comment ${id} still unclear\\]`));
  assert.match(message.text!, /I do not follow the tidal part\./);
  assert.match(message.text!, /Why does the moon always show us one face\?/, "the original question comes with it");
  assert.match(message.text!, new RegExp(`inbox comment answered ${id} --note`), "the lead is told how to answer again");
  assert.doesNotMatch(message.text!, /--commit/, "no fix is asked for");

  // A retried request changes nothing and tells nobody twice.
  const sent = told.length;
  assert.equal(comments.verify(id, { verdict: "still-wrong", note: "I do not follow the tidal part." }).comment.history.length, 1);
  assert.equal(told.length, sent);

  const again = comments.setStatus(id, { status: "answered", note: "Gravity grips the moon's bulge." });
  assert.deepEqual([again.status, again.note, again.history.length], ["answered", "Gravity grips the moon's bulge.", 1]);
});

test("a fix attempt is told from an answer attempt in the history", () => {
  const { comments, id } = setup();
  comments.setStatus(id, { status: "fixed", note: "Reworded" });
  const reopened = comments.verify(id, { verdict: "still-wrong" }).comment;
  assert.equal(attemptKind(reopened.history[0]!), "fix");
});

test("the CLI line shows an answered comment with its answer", () => {
  const { comments, id } = setup();
  const line = commentLine(comments.setStatus(id, { status: "answered", note: ANSWER }));
  assert.match(line, new RegExp(`Comment ${id} to Cosmology: answered \\(Tidal locking`));
});
