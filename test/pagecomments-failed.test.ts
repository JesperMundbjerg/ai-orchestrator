// A comment that was not delivered has a state of its own, waits on the founder, and can be tried again by the founder
// only. A message that may have arrived is delivered again as it is; one that cannot have is made anew. It is listed
// beside `awaiting`, never on it: not being delivered holds back no release.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { InboxError } from "../src/server/errors.ts";
import { createInboxServer } from "../src/server/http.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import { markerMoves, markerTurn, waitsOnFounder } from "../src/ui/markerThread.ts";
import { listenMade, tempOffice } from "./helpers.ts";

/** A real office whose lead is busy, so what it is given waits; `refuse` makes the next giving fail with that error. */
async function office(t: TestContext) {
  const { dir, db, inbox } = tempOffice(t);
  const live: LiveAgent[] = [{ paneId: "p1", harness: "pi", sessionId: "s1", cwd: "/lead", status: "working", title: null, name: null }];
  const none = async () => { throw new Error("not in this test"); };
  const world = new World(db, {
    available: () => true, live: () => live, prompt: async () => {}, notify: async () => {}, createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  }, () => inbox.state(), undefined, undefined, { uploads: inbox.uploads });
  let refusal: Error | null = null;
  let clock = Date.parse("2026-12-31T10:00:00Z");
  const comments = new PageComments(db, {
    state: () => world.state(),
    instruct: (id, input) => { if (refusal) throw refusal; return world.messages.instruct(id, input); },
    message: (id) => world.messages.message(id),
  }, join(dir, "page-comments.json"), () => new Date(clock += 1000), { landingPollMs: 0 });
  const team = await world.createTeam({ name: "Docs", standing: true });
  const lead = world.state().agents.find((a) => a.cwd === "/lead")!;
  world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  const messages = () => db.prepare("SELECT m.id, m.client_id, m.text, d.state, d.agent_id FROM messages m JOIN message_deliveries d ON d.message_id = m.id WHERE m.client_id LIKE 'page-comment:%' ORDER BY m.rowid").all()
    .map((r) => ({ id: String(r.id), clientId: String(r.client_id), text: String(r.text), state: String(r.state), agentId: String(r.agent_id) }));
  const fail = (messageId: string) => db.prepare("UPDATE message_deliveries SET state = 'failed', error = 'Not confirmed: the turn ended before it was read' WHERE message_id = ?").run(messageId);
  return { dir, inbox, world, comments, team, messages, fail, refuse: (e: Error | null) => void (refusal = e) };
}

const disk = new Error("the disk is full");

test("a comment that was not delivered says so in one word, and waits on the founder to try it again", async (t) => {
  const { comments, team, refuse } = await office(t);
  refuse(disk);
  const c = comments.enqueue(team.id, { text: "Never got there" });
  assert.deepEqual([c.status, c.state, c.note], ["failed", "failed", "the disk is full"]);
  assert.equal(waitsOnFounder(c), true);
  assert.deepEqual(markerTurn(c), { who: "founder", text: "Not delivered to Docs (the disk is full). Try again" });
  assert.equal(markerMoves(c).retry, "Try again");
  assert.equal(comments.list({ status: "failed" }).comments.length, 1);
  assert.equal(comments.list({ done: false }).comments.length, 1);
});

test("the answer to a send already says that it was not delivered: one comment, a group, a held group", async (t) => {
  const { comments, team, refuse } = await office(t);
  refuse(disk);
  assert.equal(comments.enqueue(team.id, { text: "Alone" }).state, "failed");
  assert.deepEqual(comments.enqueueGroup(team.id, { comments: [{ text: "One" }, { text: "Two" }] }).comments.map((c) => c.state), ["failed", "failed"]);
  const held = comments.enqueue(team.id, { text: "Held", hold: true });
  assert.equal(held.state, "draft");
  assert.deepEqual(comments.sendGroup(held.groupId!).comments.map((c) => c.state), ["failed"]);
});

test("a size limit is said about the whole message, never as if one comment were too long", async (t) => {
  const { comments, team, refuse } = await office(t);
  refuse(new InboxError(413, "keep it under 8000 characters"));
  const { comments: lost } = comments.enqueueGroup(team.id, { comments: [{ text: "One" }, { text: "Two" }, { text: "Three" }] });
  assert.deepEqual([...new Set(lost.map((c) => c.note))], ["the message with all 3 comments was too long"]);
  assert.equal(comments.enqueue(team.id, { text: "Alone" }).note, "the message carrying this comment was too long");
});

test("trying again gives a group that never went to its lead, once", async (t) => {
  const { comments, team, messages, refuse } = await office(t);
  refuse(disk);
  const { comments: lost } = comments.enqueueGroup(team.id, { comments: [{ text: "One" }, { text: "Two" }] });
  refuse(null);
  assert.equal(comments.retry(lost[1]!.id).state, "open");
  assert.equal(messages().length, 1);
  assert.match(messages()[0]!.text, /2 in group[^]*One[^]*Two/);
  assert.throws(() => comments.retry(lost[0]!.id), { status: 409 }, "the same press again is refused and adds nothing");
  comments.sync();
  assert.equal(messages().length, 1);
  assert.deepEqual(lost.map((c) => comments.get(c.id)).map((c) => [c.status, c.note, markerMoves(c).retry]), [["queued", null, null], ["queued", null, null]]);
});

test("a message that may have arrived is delivered again as it is, each time: never a second one", async (t) => {
  const { comments, team, messages, fail } = await office(t);
  const c = comments.enqueue(team.id, { text: "Typed and never confirmed" });
  const first = messages()[0]!;
  for (const round of [1, 2]) {
    fail(first.id);
    comments.sync();
    assert.equal(comments.get(c.id).state, "failed");
    assert.equal(comments.retry(c.id).status, "queued", `round ${round}`);
    assert.deepEqual(messages().map((m) => [m.id, m.clientId, m.state]), [[first.id, first.clientId, "queued"]]);
  }
});

test("a delivery retried on the message in the office takes its comment out of failed", async (t) => {
  const { world, comments, team, messages, fail } = await office(t);
  const c = comments.enqueue(team.id, { text: "Retried from the message" });
  const [message] = messages();
  fail(message!.id);
  comments.sync();
  world.messages.retry(message!.id, message!.agentId);
  comments.sync();
  assert.deepEqual([comments.get(c.id).state, comments.get(c.id).note], ["open", null]);
});

test("a lead that left three times before it arrived: trying again makes the message anew, under new ids", async (t) => {
  const { comments, team, messages, refuse } = await office(t);
  refuse(new InboxError(409, "the team has nobody"));
  const c = comments.enqueue(team.id, { text: "Nobody there" });
  assert.equal(c.state, "open", "nobody on the team is not a failure: it waits");
  refuse(disk);
  comments.sync();
  assert.equal(comments.get(c.id).state, "failed");
  refuse(null);
  comments.retry(c.id);
  assert.equal(messages().length, 1);
  assert.ok(messages()[0]!.clientId.includes(":retry1:"));
});

test("a comment the founder wrote on keeps those words on their way when it is tried again", async (t) => {
  const { comments, team, messages, fail } = await office(t);
  const c = comments.enqueue(team.id, { text: "The first words" });
  fail(messages()[0]!.id);
  comments.sync();
  comments.reply(c.id, { text: "And one thing more" });
  comments.retry(c.id);
  assert.ok(messages().some((m) => m.text.includes("And one thing more")));
  assert.equal(messages().length, 2);
});

test("an undelivered comment is listed beside `awaiting`, which is exactly as it was without it", async (t) => {
  const { comments, team, refuse } = await office(t);
  const before = comments.awaiting({}).awaiting;
  refuse(disk);
  const c = comments.enqueue(team.id, { text: "Holds no release" });
  const after = comments.awaiting({});
  assert.deepEqual(after.awaiting, before);
  assert.deepEqual(after.undelivered.map((u) => [u.id, u.state, u.note]), [[c.id, "failed", "the disk is full"]]);
  assert.equal(comments.awaiting({ team: "no-such-team" }).undelivered.length, 0);
  refuse(null);
  comments.retry(c.id);
  assert.deepEqual(comments.awaiting({}).undelivered, []);
});

test("only the founder tries again: a request without the office's own origin is refused", async (t) => {
  const { dir, inbox, world, comments, team, refuse, messages } = await office(t);
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: dir, world, pageComments: comments }));
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${port}`;
  refuse(disk);
  const c = comments.enqueue(team.id, { text: "Over HTTP" });
  refuse(null);
  const press = (origin?: string) => fetch(`${base}/api/page-comments/${c.id}/retry`, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: "{}" });
  assert.equal((await press()).status, 403, "an agent's command sends no origin");
  assert.equal((await press("http://localhost:3000")).status, 403, "a page on another origin");
  assert.equal(messages().length, 0);
  const own = await press(base);
  assert.equal(own.status, 200);
  assert.equal(((await own.json()) as { state: string }).state, "open");
  assert.equal(messages().length, 1);
});
