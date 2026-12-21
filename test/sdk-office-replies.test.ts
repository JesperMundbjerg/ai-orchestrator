// The founder's replies to a session the office runs itself (inbox.ts `officeSession`, office.ts): no hook hands them over
// at a turn boundary (a project's committed `inbox hook claude`, which the office now runs in its sessions), and the office
// types them in once the session is free, from the founder, as it types a herdr pane's; a session the office does not run
// is handed them at its boundaries as before.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Said } from "../src/shared/envelope.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { SessionInput } from "../src/shared/types.ts";

const ada: SessionInput = { harness: "claude", sessionId: "uuid-ada", cwd: "/repo/fysik" };
const bo: SessionInput = { harness: "claude", sessionId: "uuid-bo", cwd: "/repo/fysik" };
const ADA = "sdk:rec-ada";

/** An office running Ada as its own session (herdr sees nothing of her) and Bo outside it; it records what it types. */
function setup(t: { after: (fn: () => void) => void }) {
  const db = openDatabase(":memory:");
  const dir = mkdtempSync(join(tmpdir(), "office-replies-"));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let live: LiveAgent[] = [];
  const herdr: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const now = () => new Date(Date.parse("2026-12-21T10:00:00Z"));
  const inbox = new Inbox(db, join(dir, "files"), herdr, now, {
    officeSession: (session) => (session.harness === "claude" && session.sessionId === ada.sessionId ? ADA : null),
  });
  const typed: Array<{ pane: string; text: string; said?: Said }> = [];
  const none = async () => { throw new Error("not in this test"); };
  const source: AgentSource = {
    available: () => true,
    live: () => live,
    prompt: async (pane, text, said) => void typed.push({ pane, text, said }),
    notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  };
  const world = new World(db, source, () => inbox.state(), now, undefined, { replies: inbox });
  const ask = (session: SessionInput, title: string) => {
    const { itemId } = inbox.submit({ session, item: { type: "decide", title, options: ["One: first (this explanation is long enough for the founder to choose from the card alone)", "Two: second (this explanation is long enough for the founder to choose from the card alone)"] } });
    return { itemId, reply: inbox.answer(itemId, { revision: 1, action: "choose", choice: "a", text: "The first, please." }) };
  };
  const at = (status: LiveAgent["status"]) => void (live = [{ paneId: ADA, harness: "claude", sessionId: ada.sessionId!, cwd: ada.cwd!, status, title: null, name: "Ada" }]);
  return { inbox, world, typed, ask, at };
}

test("a founder reply to a session the office runs is handed to no hook at its turn boundary, and the office types it in from the founder once it is free", async (t) => {
  const { inbox, world, typed, ask, at } = setup(t);
  const { itemId, reply } = ask(ada, "Which units for the orbit?");

  assert.deepEqual(inbox.pendingReplies(ada, "boundary"), [], "a project's hook at a prompt or a stop gets nothing");
  assert.equal(inbox.reply(reply.id).state, "queued", "the reply waits for the office");
  assert.equal(inbox.task(inbox.item(itemId).taskId).capabilities.reply, "pull", "and the session's reply route is not said to be its boundaries");
  assert.deepEqual(inbox.typeable().map((r) => [r.paneId, r.reply.deliveryId]), [[ADA, reply.id]], "the office types it into its own session");

  at("working");
  await world.react();
  assert.equal(typed.length, 0, "a working session is not interrupted");
  at("idle");
  await world.react();
  assert.equal(typed.length, 1);
  assert.equal(typed[0]!.pane, ADA);
  assert.deepEqual(typed[0]!.said, { by: "founder" }, "from the founder, so the session marks it with the founder's origin");
  assert.match(typed[0]!.text, /Reply to your decide request "Which units for the orbit\?"[\s\S]*The first, please\./);
  assert.equal(inbox.reply(reply.id).state, "delivered");
  assert.deepEqual(inbox.pendingReplies(ada, "boundary"), [], "and no hook hands it over afterwards");
});

test("a session the office does not run is handed its replies at its turn boundary as before, and an office session's own pull still gets them", (t) => {
  const { inbox, ask } = setup(t);
  const outside = ask(bo, "Which colour for the axis?");
  const handed = inbox.pendingReplies(bo, "boundary");
  assert.deepEqual(handed.map((r) => r.deliveryId), [outside.reply.id], "a hook outside the office hands it over");
  assert.equal(inbox.task(inbox.item(outside.itemId).taskId).capabilities.reply, "boundary");

  const own = ask(ada, "Which font for the labels?");
  assert.deepEqual(inbox.pendingReplies(ada, "pull").map((r) => r.deliveryId), [own.reply.id], "`inbox replies`, asked by the session itself, still hands it over");
  assert.deepEqual(inbox.typeable(), [], "and the office does not type what the session already has");
});
