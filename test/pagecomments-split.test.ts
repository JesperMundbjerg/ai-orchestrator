// A group too large for one message goes as several, in order, each within the limits and made of whole comments, all
// stored or none; one comment too long for a message gets the room; and comments an office before this one left failed
// with nothing ever sent are queued again, once.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { InboxError } from "../src/server/errors.ts";
import { Inbox } from "../src/server/inbox.ts";
import { MAX_TEXT } from "../src/server/messages.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { MAX_IMAGES } from "../src/server/uploads.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import type { PageCommentInput } from "../src/shared/pagecomments.ts";
import { noPresence, tempOffice } from "./helpers.ts";

const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const LIMIT = "keep it under 8000 characters";

type Instruct = (teamId: string, input: Parameters<World["messages"]["instruct"]>[1]) => ReturnType<World["messages"]["instruct"]>;

/** A real office on a database file, its lead busy, so what it is given waits to be read. `start` is a restart of it. */
async function office(t: TestContext) {
  const made = tempOffice(t, { file: true });
  const live: LiveAgent[] = [{ paneId: "p1", harness: "pi", sessionId: "s1", cwd: "/lead", status: "working", title: null, name: null }];
  const typed: string[] = [];
  const none = async () => { throw new Error("not in this test"); };
  const source = {
    available: () => true, live: () => live, prompt: async (_pane: string, text: string) => void typed.push(text), notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  };
  let clock = Date.parse("2026-12-31T10:00:00Z");
  const sent: string[] = [];
  const start = (db = made.db, instruct?: Instruct) => {
    const inbox = db === made.db ? made.inbox : new Inbox(db, join(made.dir, "files"), noPresence);
    const world = new World(db, source, () => inbox.state(), undefined, undefined, { uploads: inbox.uploads });
    const comments = new PageComments(db, {
      state: () => world.state(),
      instruct: (teamId, input) => { sent.push(input.clientId!); return (instruct ?? ((id, i) => world.messages.instruct(id, i)))(teamId, input); },
      message: (id) => world.messages.message(id), resolve: (session) => world.resolve({ ...session, cwd: session.cwd ?? undefined }),
      media: (id) => inbox.uploads.media(id)?.kind ?? null,
    }, join(made.dir, "page-comments.json"), () => new Date(clock += 1000), { landingPollMs: 0 });
    return { inbox, world, comments };
  };
  const first = start();
  const team = await first.world.createTeam({ name: "Docs", standing: true });
  const lead = first.world.state().agents.find((a) => a.cwd === "/lead")!;
  first.world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  /** The page-comment messages the office holds, oldest first. */
  const messages = (db = made.db) => db.prepare("SELECT id, client_id, text, images, comment FROM messages WHERE client_id LIKE 'page-comment:%' ORDER BY rowid").all()
    .map((r) => ({ id: String(r.id), clientId: String(r.client_id), text: String(r.text), images: r.images ? JSON.parse(String(r.images)) as string[] : [], facts: JSON.parse(String(r.comment)) as Array<{ comment: string }> }));
  return { ...made, ...first, start, team, lead: { id: lead.id, session: { harness: "pi" as const, sessionId: "s1" } }, live, typed, sent, messages };
}

const words = (i: number, length: number) => `Comment ${i} starts. ${"word ".repeat(length / 5)}`.slice(0, length - 12).trimEnd() + ` ends ${i}.`;
const page = { url: "http://localhost:3000/docs/dev%20lesson_sim.md", title: "lesson_sim" };
const twenty = (length: number): PageCommentInput[] => Array.from({ length: 20 }, (_, i) => ({ text: words(i, length), page }));

test("a group of twenty long comments goes as several messages, in order, each within the limit and made of whole comments", async (t) => {
  const { comments, messages } = await office(t);
  const input = twenty(1500);
  const { comments: got, groupId } = comments.enqueueGroup((await comments.teams()).teams[0]!.id, { comments: input });
  const parts = messages();
  assert.ok(parts.length > 1);
  assert.deepEqual(parts.flatMap((m) => m.facts.map((f) => f.comment)), got.map((c) => c.id), "every comment once, in order");
  let next = 1;
  for (const [i, m] of parts.entries()) {
    assert.ok(m.text.length <= MAX_TEXT, `${m.text.length}`);
    const last = next + m.facts.length - 1;
    assert.ok(m.text.startsWith(`[Page comments: part ${i + 1} of ${parts.length} of group ${groupId}, comment${last > next ? `s ${next}-${last}` : ` ${next}`} of 20]\n`), m.text.slice(0, 120));
    for (const f of m.facts) {
      const c = got.find((x) => x.id === f.comment)!;
      assert.ok(m.text.includes(`${got.indexOf(c) + 1}. Page comment ${c.id}\n`));
      assert.ok(m.text.includes(c.text), "whole");
      assert.equal(comments.get(c.id).messageId, m.id);
    }
    next = last + 1;
  }
  assert.deepEqual(got.map((c) => [c.status, c.attempts, c.note]), got.map(() => ["queued", 1, null]));
  assert.equal(new Set(parts.map((m) => m.clientId)).size, parts.length);
});

test("a group with too many images for one message is split by them", async (t) => {
  const { comments, inbox, messages, team } = await office(t);
  const images = () => Array.from({ length: 3 }, () => inbox.uploads.save({ data: PIXEL }).id);
  const input = Array.from({ length: 6 }, (_, i) => ({ text: `Short ${i}`, images: images() }));
  const { comments: got } = comments.enqueueGroup(team.id, { comments: input });
  const parts = messages();
  assert.deepEqual(parts.map((m) => [m.facts.length, m.images.length]), [[2, 6], [2, 6], [2, 6]]);
  assert.deepEqual(parts.flatMap((m) => m.images), got.flatMap((c) => c.images));
  assert.deepEqual(got.map((c) => c.status), got.map(() => "queued"));
});

test("a comment with more images than a message holds is refused at the door, never stored to fail later", async (t) => {
  const { comments, inbox, team, messages } = await office(t);
  const images = Array.from({ length: MAX_IMAGES + 1 }, () => inbox.uploads.save({ data: PIXEL }).id);
  assert.throws(() => comments.enqueue(team.id, { text: "Look", images }), (e: InboxError) => e.status === 400 && e.code === "too_many_images");
  assert.throws(() => comments.enqueueGroup(team.id, { comments: [{ text: "Fine" }, { text: "Look", images }] }), /at most 8 images/);
  assert.equal(comments.list().comments.length, 0);
  assert.equal(messages().length, 0);
});

test("one comment too long for a message arrives whole, alone or as a part of its group, and so does what the founder then says", async (t) => {
  const { comments, team, messages } = await office(t);
  const long = { url: `http://localhost:3000/${"a".repeat(470)}`, title: "t".repeat(160), selector: "s".repeat(240), anchor: "h".repeat(120), selectedText: "q".repeat(600), viewport: "v".repeat(160) };
  const openUrl = `http://localhost:3000/${"o".repeat(970)}`;
  const earlier = comments.enqueue(team.id, { text: words(0, 6000), page: long, openUrl });
  comments.setStatus(earlier.id, { status: "declined", note: "n".repeat(2000) });
  const big: PageCommentInput = { text: words(1, 6000), page: long, openUrl, followsUp: earlier.id };

  const alone = comments.enqueue(team.id, big);
  assert.equal(alone.status, "queued", alone.note ?? "");
  const got = messages().find((m) => m.id === alone.messageId)!;
  assert.ok(got.text.length > MAX_TEXT && got.text.includes(alone.text));

  const before = messages().length;
  const group = comments.enqueueGroup(team.id, { comments: [{ text: "Before it" }, big, { text: "After it" }] });
  const parts = messages().slice(before);
  assert.deepEqual(parts.map((m) => m.facts.map((f) => f.comment)), group.comments.map((c) => [c.id]));
  assert.ok(parts[1]!.text.startsWith(`[Page comments: part 2 of 3 of group ${group.groupId}, comment 2 of 3]`));
  assert.ok(parts[1]!.text.includes(group.comments[1]!.text));
  assert.deepEqual(group.comments.map((c) => c.status), ["queued", "queued", "queued"]);

  // The reply carries the founder's words and the comment again: together over 8000, and neither is cut.
  const said = words(2, 6000);
  comments.reply(alone.id, { text: said });
  const reply = messages().at(-1)!;
  assert.ok(reply.text.includes(said) && reply.text.includes(alone.text));
});

test("a crash between two parts leaves nothing sent, and after the restart each part goes once under the same id", async (t) => {
  const made = await office(t);
  let calls = 0;
  const crashing = made.start(made.db, (teamId, input) => {
    if (++calls === 2) { made.db.close(); throw new Error("the office died"); }
    return made.world.messages.instruct(teamId, input);
  });
  assert.throws(() => crashing.comments.enqueueGroup(made.team.id, { comments: twenty(1500) }));
  const tried = [...made.sent];
  assert.equal(tried.length, 2, "died making the second part");

  const db = openDatabase(join(made.dir, "office.sqlite"));
  t.after(() => db.close());
  assert.equal(made.messages(db).length, 0, "the first part went back with the second");
  made.sent.length = 0;
  const again = made.start(db);
  again.comments.sync();
  const parts = made.messages(db);
  assert.ok(parts.length > 1);
  assert.deepEqual(made.sent.slice(0, 2), tried);
  assert.deepEqual(parts.map((m) => m.clientId), made.sent);
  again.comments.sync();
  assert.equal(made.messages(db).length, parts.length, "a part that went is not sent twice");
  assert.equal(parts.flatMap((m) => m.facts).length, 20);
});

test("a lead on the current talk version is typed every comment of a split group, each whole", async (t) => {
  const { comments, world, team, lead, live, typed } = await office(t);
  world.messages.setTalk({ id: lead.id }, 2);
  const { comments: got } = comments.enqueueGroup(team.id, { comments: twenty(1500) });
  live[0]!.status = "idle";
  await world.react();
  const all = typed.join("\n");
  for (const c of got) assert.equal(all.split(c.text).length, 2, `${c.id} once`);
  comments.sync();
  assert.deepEqual(got.map((c) => comments.get(c.id).status), got.map(() => "delivered"));
});

test("a part keeps saying which part it is when a comment of it moves away", async (t) => {
  const { comments, world, team, lead, messages } = await office(t);
  const other = await world.createTeam({ name: "Elsewhere", standing: true });
  const { comments: got, groupId } = comments.enqueueGroup(team.id, { comments: twenty(1500) });
  const [one] = messages();
  comments.move(got[0]!.id, { team: other.id, note: "theirs", session: lead.session });
  const reworded = messages().find((m) => m.id === one!.id)!;
  assert.ok(reworded.text.startsWith(`[Page comments: part 1 of `) && reworded.text.includes(`of group ${groupId}, comments 1-`), reworded.text.slice(0, 120));
  assert.ok(!reworded.text.includes(got[0]!.id));
});

test("comments left failed with nothing ever sent are queued again once, with their ids, order and conversation as they were", async (t) => {
  const made = await office(t);
  const { db, team, start } = made;
  // An office that refused the one message for the whole group, as the one before this did.
  const old = start(db, () => { throw new InboxError(413, LIMIT); });
  const { comments: lost } = old.comments.enqueueGroup(team.id, { comments: twenty(400) });
  const replied = old.comments.enqueue(team.id, { text: "The team answered this one meanwhile" });
  old.comments.reply(replied.id, { text: "Seen it, on it.", session: made.lead.session });
  assert.deepEqual([...lost, replied].map((c) => old.comments.get(c.id).status), [...lost, replied].map(() => "failed"));
  // One whose message was made and did not arrive may have arrived: it is left alone.
  const maybe = old.comments.enqueue(team.id, { text: "This one had a message" });
  db.prepare("UPDATE page_comments SET attempts = 1 WHERE id = ?").run(maybe.id);
  const thread = old.comments.thread(lost[0]!.id).entries;

  const now = start();
  assert.deepEqual(lost.map((c) => now.comments.get(c.id)).map((c) => [c.status, c.note]), lost.map(() => ["queued", null]));
  now.comments.sync();
  const parts = made.messages();
  assert.deepEqual(parts.flatMap((m) => m.facts.map((f) => f.comment)), lost.map((c) => c.id));
  assert.deepEqual(now.comments.thread(lost[0]!.id).entries, thread);
  assert.deepEqual([replied, maybe].map((c) => now.comments.get(c.id).status), ["failed", "failed"]);

  // Once: one that fails again stays failed, whatever restarts.
  db.prepare("UPDATE page_comments SET status = 'failed', message_id = NULL, attempts = 0 WHERE id = ?").run(lost[0]!.id);
  assert.equal(start().comments.get(lost[0]!.id).status, "failed");
});

test("a failed comment its team marks says nothing more of why it was not delivered", async (t) => {
  const made = await office(t);
  const old = made.start(made.db, () => { throw new InboxError(413, LIMIT); });
  const { comments: lost } = old.comments.enqueueGroup(made.team.id, { comments: [{ text: "One" }, { text: "Two" }] });
  assert.equal(lost[0]!.note, "the message with all 2 comments was too long");
  const marked = old.comments.setStatus(lost[0]!.id, { status: "working", session: made.lead.session });
  const asked = old.comments.ask(lost[1]!.id, { question: "Which one?", session: made.lead.session });
  assert.deepEqual([marked.status, marked.note, asked.status, asked.note], ["working", null, "asked", null]);
  // And the office does not queue what its team has taken up.
  assert.deepEqual(made.start().comments.list().comments.map((c) => c.status).sort(), ["asked", "working"]);
});
