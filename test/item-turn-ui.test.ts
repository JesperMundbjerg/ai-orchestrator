import assert from "node:assert/strict";
import { test } from "node:test";
import { threadOf } from "../src/shared/thread.ts";
import type { HistoryEvent, ItemDetail, ItemMessage, Reply, Task } from "../src/shared/types.ts";
import { decisionAnswer } from "../src/ui/components/decision.ts";
import { replyDid, threadEntries } from "../src/ui/itemThread.ts";
import { agentTurn, itemTurn } from "../src/ui/turn.ts";

// The whose-turn line and the card's thread are worded only from stored facts; these pin the words a founder reads.

const now = Date.parse("2026-12-13T12:00:00.000Z");
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const reply = (over: Partial<Reply>): Reply => ({ id: "r1", itemId: "i1", revision: 1, action: "discuss", choice: null, text: "Slide in from the left?", images: [], state: "delivered", error: null, createdAt: at(10), deliveredAt: at(9), ...over }) as Reply;
const message = (over: Partial<ItemMessage>): ItemMessage => ({ id: "m1", itemId: "i1", revision: 1, kind: "answer", settles: false, text: "Yes, from the left.", createdAt: at(2), seenAt: null, ...over });
const alma = (status: "working" | "idle", doing: string | null = null): Pick<Task, "agent" | "presence"> => ({ agent: { name: "Alma", status, doing }, presence: null });
const turn = (state: string, replies: Reply[], messages: ItemMessage[], task = alma("idle"), revision = 1) => {
  const item = { state, revision, updatedAt: at(1) };
  return itemTurn({ item, task, replies, messages, thread: threadOf(item as never, replies, messages) }, now).text;
};

test("the turn line says whose move it is, from delivery, activity and time", () => {
  assert.equal(turn("needs_attention", [], []), "Your turn");
  assert.equal(turn("needs_attention", [reply({ state: "queued", deliveredAt: null })], []), "Sent · not with Alma yet · idle");
  assert.equal(turn("needs_attention", [reply({})], [], alma("working", "Bash: npm test")), "Sent · Alma took it up · working: Bash: npm test");
  assert.equal(turn("needs_attention", [reply({})], []), "Waiting for Alma's answer · idle · 9 min");
  assert.equal(turn("needs_attention", [reply({})], [message({ kind: "interim", text: "Checking the slider first" })]), "Alma: “Checking the slider first” · 2 min ago · idle · answer still to come");
  assert.equal(turn("needs_attention", [reply({})], [message({})]), "Alma answered 2 min ago · Your turn");
  assert.equal(turn("needs_attention", [reply({ state: "failed", error: "pane closed" })], []), "Not delivered to Alma: pane closed · Your move: retry or write again");
  assert.equal(turn("needs_attention", [reply({ revision: 1 })], [], alma("idle"), 2), "Alma revised it 1 min ago · Your turn");
  assert.equal(turn("delivered", [reply({ action: "choose", choice: "a" })], []), "Answered · Alma took it up · idle");
  assert.equal(turn("delivered", [reply({})], [message({ settles: true })]), "Settled in conversation · Alma has it · idle");
  assert.equal(turn("withdrawn", [reply({})], []), "Alma withdrew this");
  const failed = itemTurn({ item: { state: "needs_attention", revision: 1, updatedAt: at(1) }, task: alma("idle"), replies: [reply({ state: "failed" })], thread: threadOf({ state: "needs_attention", revision: 1 }, [reply({ state: "failed" })], []) }, now);
  assert.deepEqual([failed.tone, failed.retry], ["warn", "r1"]);
});

test("the agent panel's turn line follows the newest line in its timeline", () => {
  const glance = { name: "Alma", status: "idle" as const, doing: null };
  assert.equal(agentTurn("Alma", glance, null, now), null);
  assert.equal(agentTurn("Alma", glance, { mine: false, delivery: null, at: at(4) }, now)?.text, "Alma answered 4 min ago · Your turn");
  assert.equal(agentTurn("Alma", glance, { mine: true, delivery: "item-queued", at: at(1) }, now)?.text, "Sent · not with Alma yet · idle");
  assert.equal(agentTurn("Alma", glance, { mine: true, delivery: "delivered", at: at(4) }, now)?.text, "Waiting for Alma's answer · idle · 4 min");
  assert.equal(agentTurn("Alma", glance, { mine: true, delivery: "item-failed", at: at(4) }, now)?.tone, "warn");
});

test("a card's thread interleaves both sides and revisions by time, and what is being sent shows until it lands", () => {
  const history = [
    { id: 1, kind: "item.revised", at: at(30), actor: "agent", detail: { revision: 1 } },
    { id: 2, kind: "item.revised", at: at(5), actor: "agent", detail: { revision: 2 } },
    { id: 3, kind: "reply.queued", at: at(40), actor: "system", detail: { deliveryId: "auto", autoApproved: true } },
  ] as unknown as HistoryEvent[];
  const replies = [reply({ id: "r1", createdAt: at(10) }), reply({ id: "auto", action: "accept", createdAt: at(40), revision: 0 })];
  const detail = { replies, messages: [message({ id: "m1", createdAt: at(8) })], history } as Pick<ItemDetail, "replies" | "messages" | "history">;
  const pending = [{ id: "r1", action: "discuss" as const, text: "x", choiceLabel: null, images: 0, at: at(0) }, { id: "p2", action: "choose" as const, text: "", choiceLabel: "Docked", images: 0, at: at(0) }];
  const entries = threadEntries(detail, pending);
  assert.deepEqual(entries.map((e) => e.id), ["auto", "rev-1", "r1", "m1", "rev-2", "p2"], "a revision before anything said is dropped; a pending id that landed is not doubled");
  assert.equal(entries[0]?.kind === "reply" && entries[0].auto, true, "Approve all's answer is never shown as yours");
  assert.deepEqual(threadEntries({ replies: [], messages: [], history: history.slice(0, 2) }).length, 0);
  assert.equal(replyDid({ action: "choose", choice: "b" }, "decide", "Docked"), "Chose Docked");
  assert.equal(replyDid({ action: "accept", choice: null }, "try", null), "Approved");
  assert.equal(replyDid({ action: "request_changes", choice: null }, "milestone", null), "Requested changes");
  assert.equal(replyDid({ action: "discuss", choice: null }, "decide", null), null);
});

test("a decision's receipt shows the words that settled it, and a message alone never collapses it", () => {
  const item = { state: "delivered", revision: 1, options: [{ id: "a", label: "Overlay", consequence: "" }] } as unknown as ItemDetail["item"];
  const said = reply({ text: "Neither: a separate page." });
  assert.equal(decisionAnswer({ item, replies: [said], messages: [message({ settles: true })] }), "Neither: a separate page.");
  assert.equal(decisionAnswer({ item: { ...item, state: "needs_attention" }, replies: [said], messages: [] }), null);
  assert.equal(decisionAnswer({ item, replies: [reply({ action: "choose", choice: "a", createdAt: at(20) }), said], messages: [] }), "Overlay");
});
