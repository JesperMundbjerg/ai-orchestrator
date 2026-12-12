// "Next" never goes back to an item the founder just snoozed, sent back or answered, even while the page's queue has
// not caught up with it yet (change events reach the page in short windows).
import assert from "node:assert/strict";
import { test } from "node:test";
import { forgetCaughtUp, nextAfterResponse, nextNeeding, notePutAway, type Entry, type PutAway } from "../src/ui/queue.ts";
import type { InboxState, ItemSummary } from "../src/shared/types.ts";

const item = (id: string, over: Partial<ItemSummary> = {}) => ({ id, state: "needs_attention", updatedAt: "2026-12-12T10:00:00.000Z", backedAt: null, ...over }) as ItemSummary;
const entries = (...items: ItemSummary[]) => items.map((i) => ({ item: i }) as Entry);
const stateOf = (...items: ItemSummary[]) => ({ items }) as InboxState;

test("snooze, then answer the last item before the queue catches up: the empty state, not the snoozed item", () => {
  const shown = entries(item("m3"), item("t3"));
  const putAway: PutAway = new Map();
  // Snoozing m3 moves on to t3 as before.
  notePutAway(putAway, shown, "m3");
  assert.equal(nextAfterResponse(shown, "m3", putAway), "t3");
  // Approving t3 with the queue the page still shows: without the note it would reopen m3.
  assert.equal(nextAfterResponse(shown, "t3"), "m3");
  notePutAway(putAway, shown, "t3");
  assert.equal(nextAfterResponse(shown, "t3", putAway), null);
  // Next passes it by too: from t3 there is nowhere else to go.
  assert.equal(nextNeeding(shown, "t3", putAway), "t3");
});

test("back of queue, then answer before the queue catches up: the item sent back waits until the others are done", () => {
  const a = item("a"), b = item("b"), c = item("c");
  const putAway: PutAway = new Map();
  notePutAway(putAway, entries(a, b, c), "a");
  assert.equal(nextAfterResponse(entries(a, b, c), "a", putAway), "b");
  // Answering b while the page still shows a first: on to c, not back to a.
  assert.equal(nextAfterResponse(entries(a, b, c), "b", putAway), "c");
  // The state catches up: a is at the back, still needing the founder, and counts again.
  const backed = item("a", { backedAt: "2026-12-12T10:00:01.000Z" });
  forgetCaughtUp(putAway, stateOf(backed, b, c));
  assert.equal(putAway.size, 0);
  assert.equal(nextAfterResponse(entries(c, backed), "c", putAway), "a");
});

test("passing by what was put away keeps the queue's order", () => {
  const shown = entries(item("a"), item("b"), item("c"), item("d"));
  const putAway: PutAway = new Map();
  notePutAway(putAway, shown, "c");
  assert.equal(nextAfterResponse(shown, "b", putAway), "d");
  assert.equal(nextAfterResponse(shown, "d", putAway), "a");
  assert.equal(nextAfterResponse(shown, "z", putAway), "a");
  assert.equal(nextAfterResponse(shown, "c", putAway), "d", "from the item put away itself, on as before");
});

test("an item is passed by only while it looks as it did when put away", () => {
  const putAway: PutAway = new Map();
  notePutAway(putAway, entries(item("a"), item("b")), "a");
  notePutAway(putAway, entries(item("a"), item("b")), "missing");
  assert.deepEqual([...putAway.keys()], ["a"], "only an item the founder saw in the queue is noted");
  forgetCaughtUp(putAway, stateOf(item("a"), item("b")));
  assert.deepEqual([...putAway.keys()], ["a"], "unchanged: still passed by");
  // Snoozed and then back: the agent revised it, so it needs the founder again and counts.
  const revised = item("a", { updatedAt: "2026-12-12T10:05:00.000Z" });
  assert.equal(nextAfterResponse(entries(revised, item("b")), "b", putAway), "a");
  forgetCaughtUp(putAway, stateOf(revised, item("b")));
  assert.equal(putAway.size, 0);
  notePutAway(putAway, entries(item("b")), "b");
  forgetCaughtUp(putAway, stateOf());
  assert.equal(putAway.size, 0, "an item no longer there is forgotten");
});
