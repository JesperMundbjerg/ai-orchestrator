// Conversations on the cards: a Discuss message keeps the item with the founder and waits on the agent, the agent
// answers on the item (`inbox reply`), and whose turn it is follows only from stored facts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { formatReply } from "../src/shared/agent-client.ts";
import type { SessionInput, SubmitInput } from "../src/shared/types.ts";
import { closeServer, listenMade, noPresence } from "./helpers.ts";

function setup() {
  const clock = { t: Date.parse("2026-12-01T10:00:00Z") };
  const dir = mkdtempSync(join(tmpdir(), "item-threads-"));
  const inbox = new Inbox(openDatabase(":memory:"), join(dir, "files"), noPresence, () => new Date(clock.t));
  // Every step a second later, so the order of messages is the order of events.
  const later = () => { clock.t += 1000; };
  return { inbox, clock, later };
}

const alma: SessionInput = { harness: "pi", sessionId: "/sessions/alma.jsonl", cwd: "/repo/lantern" };
const other: SessionInput = { harness: "claude", sessionId: "uuid-other", cwd: "/repo/other" };

function submission(item: Partial<SubmitInput["item"]> = {}, session = alma): SubmitInput {
  return {
    session, project: { name: "lantern", root: "/repo" }, task: { title: "Search" },
    item: { type: "decide", key: "search-panel", title: "Where should the search panel sit?", options: ["Overlay: keep the editor wide (this explanation is long enough for the founder to choose from the card alone)", "Docked: keep every control visible (this explanation is long enough for the founder to choose from the card alone)"], ...item },
  };
}

test("a Discuss message keeps the item in Needs you, unmoved, and the conversation waits on the agent until it answers on the item", () => {
  const { inbox, later } = setup();
  const { itemId } = inbox.submit(submission());
  const before = inbox.item(itemId);
  later();
  const asked = inbox.answer(itemId, { revision: 1, action: "discuss", text: "Could it slide in from the right?" });
  const item = inbox.item(itemId);
  assert.equal(item.state, "needs_attention", "a message is not an answer: the item stays with the founder");
  assert.equal(item.updatedAt, before.updatedAt, "and keeps its place in the queue");
  let thread = inbox.detail(itemId).thread;
  assert.equal(thread.turn, "agent");
  assert.equal(thread.waitingOn, asked.id);
  assert.equal(inbox.state().items[0]!.thread.turn, "agent");
  assert.equal(inbox.officeInputs().items[0]!.awaitingAgent, true, "the agent is not waiting on the founder meanwhile");

  // The message reaches the agent through the existing reply path, telling it how to answer on the item.
  const [pending] = inbox.pendingReplies(alma, "pull");
  assert.equal(pending!.deliveryId, asked.id);
  const prompt = formatReply(pending!);
  assert.match(prompt, /The founder wrote on your decide request "Where should the search panel sit\?" \(key search-panel, revision 1\):\n\nCould it slide in from the right\?/);
  assert.match(prompt, /Answer on the item: \S*inbox reply search-panel "…"/);
  assert.match(prompt, /--interim/);
  assert.match(prompt, /--settles/);
  inbox.acknowledge(alma, asked.id);
  assert.equal(inbox.item(itemId).state, "needs_attention", "delivery does not answer it either");

  later();
  const progress = inbox.replyOnItem(alma, { item: "search-panel", text: "Checking it on a phone first.", interim: true });
  thread = inbox.detail(itemId).thread;
  assert.equal(thread.turn, "agent", "a progress line leaves the answer owed");
  assert.equal(thread.interim?.id, progress.id);

  later();
  const answer = inbox.replyOnItem(alma, { item: itemId, text: "It can: it slides over the note's right margin." });
  const detail = inbox.detail(itemId);
  assert.deepEqual(detail.messages.map((m) => [m.kind, m.text]), [["interim", "Checking it on a phone first."], ["answer", "It can: it slides over the note's right margin."]]);
  assert.equal(detail.thread.turn, "founder", "the agent answered: the turn is the founder's");
  assert.equal(detail.thread.unread, 2);
  assert.equal(detail.thread.lastAgentAt, answer.createdAt);
  assert.equal(detail.item.state, "needs_attention");
  assert.equal(inbox.officeInputs().items[0]!.awaitingAgent, false);
  assert.ok(detail.history.some((e) => e.kind === "item.answered" && e.actor === "agent"));

  assert.deepEqual(inbox.markSeen(itemId), { seen: 2 });
  assert.equal(inbox.state().items[0]!.thread.unread, 0);
  assert.deepEqual(inbox.markSeen(itemId), { seen: 0 });

  // The founder chooses, with a note: the decision is answered and the note goes with it.
  later();
  inbox.answer(itemId, { revision: 1, action: "choose", choice: "b", text: "Docked, then. Keep the slide for phones." });
  assert.equal(inbox.item(itemId).state, "answer_queued");
  assert.equal(inbox.detail(itemId).thread.turn, "answered");
  const [choice] = inbox.pendingReplies(alma, "pull");
  assert.match(formatReply(choice!), /Decision: Docked\n\nDocked, then\. Keep the slide for phones\.\n\nTo answer their note on the item: \S*inbox reply search-panel "…"/);
});

test("a new revision answers the founder's message; a failed one is the founder's move, and Retry keeps the item in Needs you", () => {
  const { inbox, later } = setup();
  const { itemId } = inbox.submit(submission());
  const asked = inbox.answer(itemId, { revision: 1, action: "discuss", text: "What about a drawer?" });
  inbox.pendingReplies(alma, "pull");
  inbox.acknowledge(alma, asked.id, "the session was closed");
  let thread = inbox.detail(itemId).thread;
  assert.equal(thread.turn, "founder");
  assert.equal(thread.failed, asked.id);
  later();
  inbox.retry(asked.id);
  assert.equal(inbox.item(itemId).state, "needs_attention");
  assert.equal(inbox.detail(itemId).thread.turn, "agent");

  later();
  inbox.submit(submission({ options: ["Overlay: keep the editor wide (this explanation is long enough for the founder to choose from the card alone)", "Docked: keep every control visible (this explanation is long enough for the founder to choose from the card alone)", "Drawer: slides in from the right (this explanation is long enough for the founder to choose from the card alone)"] }));
  thread = inbox.detail(itemId).thread;
  assert.equal(thread.turn, "founder", "the revision is the agent's answer");
  assert.equal(inbox.reply(asked.id).state, "stale");
});

test("a message after an answer follows that answer's delivery, and its conversation still waits on the agent", () => {
  const { inbox, later } = setup();
  const { itemId } = inbox.submit(submission());
  const chosen = inbox.answer(itemId, { revision: 1, action: "choose", choice: "a" });
  inbox.pendingReplies(alma, "pull");
  inbox.acknowledge(alma, chosen.id);
  assert.equal(inbox.item(itemId).state, "delivered");
  later();
  inbox.answer(itemId, { revision: 1, action: "discuss", text: "One more thing: keep the shortcut." });
  assert.equal(inbox.item(itemId).state, "answer_queued");
  assert.equal(inbox.detail(itemId).thread.turn, "agent");
  later();
  inbox.replyOnItem(alma, { item: "search-panel", text: "Kept: Cmd+K still opens it." });
  assert.equal(inbox.detail(itemId).thread.turn, "answered");
});

test("a Discuss message on a snoozed item brings it back to Needs you", () => {
  const { inbox, later } = setup();
  const { itemId } = inbox.submit(submission());
  inbox.snooze(itemId, new Date(Date.parse("2026-12-02T10:00:00Z")).toISOString());
  later();
  inbox.answer(itemId, { revision: 1, action: "discuss", text: "Actually, a question." });
  assert.equal(inbox.item(itemId).state, "needs_attention");
  assert.equal(inbox.item(itemId).snoozedUntil, null);
});

test("an agent's answer replays by client id, belongs to its own session's items, and is refused on a closed item", () => {
  const { inbox } = setup();
  const { itemId } = inbox.submit(submission());
  const first = inbox.replyOnItem(alma, { item: "search-panel", text: "Ready when you are.", clientId: "c-1" });
  assert.equal(inbox.replyOnItem(alma, { item: "search-panel", text: "Ready when you are.", clientId: "c-1" }).id, first.id);
  assert.equal(inbox.detail(itemId).messages.length, 1, "a resend is not a second message");
  assert.throws(() => inbox.replyOnItem(alma, { item: "search-panel", text: "Something else", clientId: "c-1" }), { status: 409, code: "replay_conflict" });
  assert.throws(() => inbox.replyOnItem(other, { item: "search-panel", text: "Not mine" }), { status: 404 });
  assert.throws(() => inbox.replyOnItem(alma, { item: "search-panel", text: "  " }), { status: 400 });
  assert.throws(() => inbox.replyOnItem(alma, { item: "search-panel", text: "Both", interim: true, settles: true }), { status: 400 });
  inbox.closeItem(alma, "search-panel", "withdrawn");
  assert.throws(() => inbox.replyOnItem(alma, { item: "search-panel", text: "Too late" }), { status: 409, message: /withdrawn; to tell the founder something new: inbox say founder "…"$/ });
  assert.throws(() => inbox.replyOnItem(alma, { item: "search-panel", text: "Too late" }, true), { status: 409, message: /something new: say to founder$/ }, "answered with the say tool");
  assert.equal(inbox.detail(itemId).thread.turn, "closed");
  assert.equal(inbox.detail(itemId).messages.length, 1, "messages are never deleted");
});

test("--settles retires a decision's options once the founder's own words reached the agent, never a try's or a milestone's Accept", () => {
  const { inbox, later } = setup();
  const { itemId, taskId } = inbox.submit(submission());
  assert.throws(() => inbox.replyOnItem(alma, { item: "search-panel", text: "Settled.", settles: true }), { status: 409, message: /none has reached you/ });
  const asked = inbox.answer(itemId, { revision: 1, action: "discuss", text: "Neither: put it in the toolbar." });
  assert.throws(() => inbox.replyOnItem(alma, { item: "search-panel", text: "Settled.", settles: true }), { status: 409, message: /none has reached you/ }, "queued, not yet collected");
  inbox.pendingReplies(alma, "pull");
  inbox.acknowledge(alma, asked.id);
  later();
  const settled = inbox.replyOnItem(alma, { item: "search-panel", text: "Toolbar it is.", settles: true });
  assert.equal(settled.settles, true);
  const detail = inbox.detail(itemId);
  assert.equal(detail.item.state, "delivered", "answered, by the founder's words");
  assert.equal(detail.thread.turn, "answered");
  assert.equal(inbox.task(taskId).lastDecision, "Neither: put it in the toolbar. (Where should the search panel sit?)");
  assert.ok(detail.history.some((e) => e.kind === "item.settled"));
  assert.throws(() => inbox.answer(itemId, { revision: 1, action: "choose", choice: "a" }), { status: 409, message: /settled/ }, "its options are retired");
  inbox.answer(itemId, { revision: 1, action: "discuss", text: "Thanks." });
  assert.throws(() => inbox.replyOnItem(alma, { item: "search-panel", text: "Again.", settles: true }), { status: 409, message: /already answered/ });

  for (const type of ["try", "milestone"] as const) {
    const item = type === "try"
      ? { type, key: "try-it", title: "Try the search", check: "Search for a note.", preview: "http://localhost:5173/" }
      : { type, key: "cut", title: "The cut is ready", fixed: "Fixed the search." };
    const { itemId: id } = inbox.submit(submission(item));
    const words = inbox.answer(id, { revision: 1, action: "discuss", text: "Looks right to me." });
    inbox.pendingReplies(alma, "pull");
    inbox.acknowledge(alma, words.id);
    assert.throws(() => inbox.replyOnItem(alma, { item: item.key, text: "Settled.", settles: true }), { status: 409, message: /founder's own Accept/ });
    assert.equal(inbox.item(id).state, "needs_attention");
  }
});

test("inbox reply answers on the item from the agent's shell, by key, through the documented operation", async (t) => {
  const { inbox } = setup();
  const { itemId } = inbox.submit(submission({}, { harness: "claude", sessionId: "uuid-alma", cwd: "/repo/lantern" }));
  inbox.answer(itemId, { revision: 1, action: "discuss", text: "Why not both?" });
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null }));
  t.after(() => closeServer(server));
  const run = (...args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
    const env = { PATH: process.env.PATH, INBOX_URL: `http://127.0.0.1:${port}`, CLAUDE_CODE_SESSION_ID: "uuid-alma" };
    execFile(process.execPath, ["bin/inbox", ...args], { env }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, out: stdout + stderr }));
  });
  const progress = await run("reply", "search-panel", "Measuring both.", "--interim");
  assert.equal(progress.code, 0, progress.out);
  assert.match(progress.out, /still owed/);
  assert.equal(inbox.detail(itemId).thread.turn, "agent");
  const answered = await run("reply", "search-panel", "Both crowd the editor on a phone.");
  assert.equal(answered.code, 0, answered.out);
  assert.match(answered.out, /the turn is the founder's/);
  assert.equal(inbox.detail(itemId).thread.turn, "founder");
  const refused = await run("reply", "search-panel", "Toolbar.", "--settles");
  assert.equal(refused.code, 1);
  assert.match(refused.out, /none has reached you/);
  const missing = await run("reply", "search-panel");
  assert.equal(missing.code, 1);
  assert.match(missing.out, /inbox reply KEY "text"/);
});

test("the office timeline gets both sides of item conversations, oldest first, with the item and the chosen label, never Approve all's answers", () => {
  const { inbox, later } = setup();
  const { itemId, taskId } = inbox.submit(submission());
  later();
  const asked = inbox.answer(itemId, { revision: 1, action: "discuss", text: "Could it slide in from the right?" });
  inbox.pendingReplies(alma, "pull");
  inbox.acknowledge(alma, asked.id);
  later();
  inbox.replyOnItem(alma, { item: "search-panel", text: "From the right it covers the scrollbar." });
  later();
  inbox.answer(itemId, { revision: 1, action: "choose", choice: "b", text: "Docked then." });
  later();
  const { itemId: cut } = inbox.submit(submission({ type: "milestone", key: "cut", title: "Launch cut", fixed: "Fixed." }));
  inbox.answer(cut, { revision: 1, action: "accept" }, "approve_all");

  const talk = inbox.officeInputs().talk!;
  assert.deepEqual(talk.map((t) => [t.reply?.action ?? t.message?.kind, t.reply?.text ?? t.message?.text]), [
    ["discuss", "Could it slide in from the right?"],
    ["answer", "From the right it covers the scrollbar."],
    ["choose", "Docked then."],
  ], "oldest first, and Approve all's acceptance is not the founder's word");
  assert.ok(talk.every((t) => t.taskId === taskId && t.item.id === itemId && t.item.key === "search-panel" && t.item.title === "Where should the search panel sit?"));
  assert.equal(talk[2]!.choiceLabel, "Docked");
  assert.equal(inbox.itemTalk(2).length, 2, "only the newest lines");
  assert.deepEqual(inbox.itemTalk(2).map((t) => t.reply?.action ?? t.message?.kind), ["answer", "choose"]);
});
