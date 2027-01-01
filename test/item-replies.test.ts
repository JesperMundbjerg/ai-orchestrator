// A card you answered with words comes back to Needs you once the agent has replied on it, until you have read the
// reply. It is a view: the item stays answered, and nothing that reads its state sees a difference.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Inbox } from "../src/server/inbox.ts";
import { waitingOnFounder } from "../src/ui/mini/model.ts";
import { filterCounts, needsYou } from "../src/ui/queue.ts";
import { replyCard } from "../src/ui/components/decision.ts";
import type { ReplyAction, SessionInput, SubmitInput } from "../src/shared/types.ts";
import { noPresence, tempOffice } from "./helpers.ts";

const alma: SessionInput = { harness: "pi", sessionId: "/sessions/alma.jsonl", cwd: "/repo/lantern" };
const long = "(this explanation is long enough for the founder to choose from the card alone)";

function office(t: TestContext) {
  const clock = { t: Date.parse("2026-12-01T10:00:00Z") };
  const now = () => new Date(clock.t);
  const made = tempOffice(t, { now });
  const later = (ms = 1000) => { clock.t += ms; };
  let n = 0;
  const submit = (item: Partial<SubmitInput["item"]> = {}) => made.inbox.submit({
    session: alma, project: { name: "lantern", root: "/repo" }, task: { title: "Search" },
    item: { type: "decide", key: `card-${++n}`, title: "Where should search sit?", options: [`Overlay: keep the editor wide ${long}`, `Docked: keep every control visible ${long}`], ...item },
  }).itemId;
  const answer = (itemId: string, action: ReplyAction, extra: { choice?: string; text?: string; images?: string[] } = {}) => {
    later();
    return made.inbox.answer(itemId, { revision: made.inbox.item(itemId).revision, action, ...extra });
  };
  const agentSays = (itemId: string, text: string, opts: { interim?: boolean } = {}) => {
    later();
    return made.inbox.replyOnItem(alma, { item: itemId, text, ...opts });
  };
  return { ...made, now, later, submit, answer, agentSays };
}

const listed = (inbox: Inbox) => needsYou(inbox.state(), "all", null).map((e) => e.item.id);
const summary = (inbox: Inbox, itemId: string) => inbox.state().items.find((i) => i.id === itemId)!;

test("a choice with words brings the card back once the agent replies, without reopening it", (t) => {
  const { inbox, submit, answer, agentSays } = office(t);
  const id = submit();
  answer(id, "choose", { choice: "b", text: "Docked, but does it fit a phone?" });
  assert.deepEqual(listed(inbox), [], "answered: nothing to do until the agent replies");
  const [pending] = inbox.pendingReplies(alma, "pull");
  inbox.acknowledge(alma, pending!.deliveryId);
  const before = { item: inbox.item(id), replies: inbox.detail(id).replies, office: inbox.officeInputs().items };
  agentSays(id, "Checking on a phone.", { interim: true });
  assert.deepEqual(listed(inbox), [], "a progress line is not the reply");

  const reply = agentSays(id, "It fits: it folds under the title on a phone.");
  assert.deepEqual(listed(inbox), [id]);
  assert.equal(summary(inbox, id).toRead?.answer.text, "Docked, but does it fit a phone?");
  assert.equal(summary(inbox, id).toRead?.message.id, reply.id);
  assert.equal(inbox.detail(id).toRead?.message.id, reply.id);
  // A view: the item, its revision, its replies and what the office waits on are as they were.
  assert.deepEqual(inbox.item(id), before.item);
  assert.equal(inbox.item(id).state, "delivered");
  assert.deepEqual(inbox.detail(id).replies, before.replies);
  assert.deepEqual(inbox.officeInputs().items, before.office);
  assert.deepEqual(inbox.pendingReplies(alma, "pull"), []);
});

test("reading it is the seen mark: drawing the list or opening the data never sets it", (t) => {
  const { inbox, submit, answer, agentSays } = office(t);
  const id = submit();
  answer(id, "choose", { choice: "a", text: "Why not both?" });
  agentSays(id, "Both would not fit.");
  for (let i = 0; i < 3; i++) { inbox.state(); inbox.detail(id); inbox.officeInputs(); }
  assert.deepEqual(listed(inbox), [id]);
  assert.equal(inbox.detail(id).messages[0]!.seenAt, null);

  inbox.markSeen(id);
  assert.deepEqual(listed(inbox), []);
  assert.equal(summary(inbox, id).toRead, undefined);
  assert.equal(inbox.detail(id).toRead, undefined);

  agentSays(id, "One more thing: the shortcut stays.");
  assert.deepEqual(listed(inbox), [id], "a later reply is read on its own");
});

test("only words written with a choice ask for a reply", (t) => {
  const { inbox, submit, answer, agentSays } = office(t);
  const bare = submit();
  answer(bare, "choose", { choice: "a" });
  agentSays(bare, "Starting now.");

  // A message after a bare choice is not words with the choice.
  const messaged = submit();
  answer(messaged, "choose", { choice: "a" });
  answer(messaged, "discuss", { text: "And on a phone?" });
  agentSays(messaged, "Same there.");

  const accepted = submit({ type: "try", options: [], preview: "http://127.0.0.1:1/" });
  answer(accepted, "accept");
  agentSays(accepted, "Thanks, landing it.");

  // An open question's words are the answer itself, with no choice beside them.
  const open = submit({ options: [] });
  answer(open, "answer", { text: "Call it Lantern." });
  agentSays(open, "Lantern it is.");

  const unanswered = submit();
  answer(unanswered, "discuss", { text: "What would it cost?" });
  agentSays(unanswered, "Two days.");
  assert.deepEqual(listed(inbox), [unanswered], "a card you never answered is listed as itself");
  for (const id of [bare, messaged, accepted, open, unanswered]) assert.equal(summary(inbox, id).toRead, undefined);
});

test("a verdict with a note comes back like a choice", (t) => {
  const { inbox, submit, answer, agentSays } = office(t);
  const accepted = submit({ type: "milestone", options: [], fixed: "Search opens." });
  answer(accepted, "accept", { text: "Good. Is it on dev?" });
  agentSays(accepted, "Yes, since this morning.");
  const changes = submit({ type: "try", options: [], preview: "http://127.0.0.1:1/" });
  answer(changes, "request_changes", { text: "The close button is hidden." });
  agentSays(changes, "Which screen size?");
  assert.deepEqual(new Set(listed(inbox)), new Set([accepted, changes]));
  assert.deepEqual(filterCounts(inbox.state(), null), { all: 2, decide: 0, try: 1, milestone: 1 });
});

test("only the agent's replies after that answer count, at the revision answered", (t) => {
  const { inbox, submit, answer, agentSays } = office(t);
  const id = submit();
  answer(id, "discuss", { text: "What would it cost?" });
  agentSays(id, "Two days.");
  answer(id, "choose", { choice: "b", text: "Fine, take the two days." });
  assert.deepEqual(listed(inbox), [], "the unread answer to your question came before your choice");
  const reply = agentSays(id, "Started.");
  assert.equal(summary(inbox, id).toRead?.message.id, reply.id);

  // A new revision is a new question, listed as itself; answering it without words asks for nothing.
  submit({ key: "card-1", title: "Where should search sit now?" });
  assert.deepEqual(listed(inbox), [id]);
  assert.equal(summary(inbox, id).toRead, undefined);
  answer(id, "choose", { choice: "a" });
  assert.deepEqual(listed(inbox), []);
});

test("Approve all's answer is not yours", (t) => {
  const { inbox, submit, agentSays, later } = office(t);
  const id = submit({ type: "milestone", options: [], fixed: "Search opens." });
  later();
  inbox.answer(id, { id: `approve-all:${id}:1`, revision: 1, action: "accept", text: "Auto-approved (approve all)." }, "approve_all");
  agentSays(id, "Landing it.");
  assert.deepEqual(listed(inbox), []);
});

test("a reply from before this went live never comes back, and a restart does not move that line", (t) => {
  const { inbox, db, dir, now, later, submit, answer, agentSays } = office(t);
  const id = submit();
  answer(id, "choose", { choice: "b", text: "Docked, please." });
  agentSays(id, "Done.");
  // As an office that had never run with this finds it.
  db.prepare("DELETE FROM office_settings WHERE key = 'item-replies.since'").run();
  later();
  const restart = () => new Inbox(db, `${dir}/files`, noPresence, now);
  const live = restart();
  assert.deepEqual(listed(live), []);
  assert.equal(summary(live, id).thread.unread, 1, "its unread marker stays as it was");
  const reply = agentSays(id, "Also: it is on dev.");
  later(60_000);
  assert.equal(summary(restart(), id).toRead?.message.id, reply.id);
});

test("a closed item with an unread reply stays listed until it is read, however old", (t) => {
  const { inbox, submit, answer, agentSays, later } = office(t);
  const id = submit();
  answer(id, "choose", { choice: "b", text: "Docked. Tell me when it is in." });
  agentSays(id, "It is in.");
  inbox.closeItem(alma, id, "resolved");
  later(30 * 86_400_000);
  assert.deepEqual(listed(inbox), [id]);
  inbox.markSeen(id);
  assert.deepEqual(listed(inbox), []);
  assert.equal(inbox.state().items.length, 0);
});

test("every count of Needs you takes it in, after what an agent waits on, and the card says it is a reply", (t) => {
  const { inbox, submit, answer, agentSays, later } = office(t);
  const replied = submit();
  answer(replied, "choose", { choice: "b", text: "Docked. Does it fit a phone?" });
  later();
  const waiting = submit();
  agentSays(replied, "It does.");
  const state = inbox.state();
  assert.deepEqual(needsYou(state, "all", null).map((e) => e.item.id), [waiting, replied], "the agent waits on the new decision, not on your reading");
  assert.equal(filterCounts(state, null).all, 2);
  assert.equal(waitingOnFounder(state, [], [])!.cards, 2);

  const item = summary(inbox, replied);
  assert.deepEqual(replyCard(item), {
    heading: "Reply to read", note: "Nothing new to decide",
    did: "You chose Docked", yours: "Docked. Does it fit a phone?", theirs: "It does.",
  });
  assert.equal(replyCard(summary(inbox, waiting)), null);
});
