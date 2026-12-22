import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { SessionInput } from "../src/shared/types.ts";
import { inboxCommand } from "../src/shared/pipeline-cli.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const ida: SessionInput = { harness: "claude", sessionId: "uuid-ida", cwd: "/repo/ida" };
const MINUTE = 60_000;

/** An office with Ida (the one who is busy) and Alma, whose herdr shows whatever `setStatus` says, and which records what it types. */
function setup(talk: 1 | 2 = 1) {
  const clock = { t: Date.parse("2026-09-30T10:00:00Z") };
  const db = openDatabase(":memory:");
  let status: LiveAgent["status"] = "working";
  const live = (): LiveAgent[] => [
    { paneId: "w3:p1", harness: "claude", sessionId: ida.sessionId!, cwd: ida.cwd!, status, title: null, name: null },
    { paneId: "w3:p2", harness: "pi", sessionId: "alma-session", cwd: "/repo/alma", status: "working", title: null, name: null },
  ];
  const presence: PresenceSource = {
    available: () => true,
    forSession: (harness, sessionId) => {
      const a = live().find((x) => x.harness === harness && x.sessionId === sessionId);
      return a ? { source: "herdr", paneId: a.paneId, status: a.status, name: null, title: null, seenAt: "" } : null;
    },
    resolvePane: () => null,
  };
  const now = () => new Date(clock.t);
  const inbox = new Inbox(db, join(mkdtempSync(join(tmpdir(), "batched-test-")), "files"), presence, now);
  const typed: Array<{ pane: string; text: string }> = [];
  let refuse: string | null = null;
  const none = async () => { throw new Error("not in this test"); };
  const source: AgentSource = {
    available: () => true,
    live,
    prompt: async (pane, text) => {
      if (refuse) throw new Error(refuse);
      typed.push({ pane, text });
    },
    notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  };
  const world = new World(db, source, () => inbox.state(), now, undefined, { replies: inbox, uploads: inbox.uploads });
  const agent = (name: string) => world.state().agents.find((a) => a.cwd === `/repo/${name}`)!;
  if (talk === 2) world.messages.setTalk(agent("ida"), 2);
  return {
    inbox, world, typed, clock, agent,
    setStatus: (next: LiveAgent["status"]) => void (status = next),
    refuse: (why: string | null) => void (refuse = why),
    minutesLater: (n: number) => void (clock.t += n * MINUTE),
  };
}

/** Ida is busy while Alma and the founder write to her over 42 minutes. */
function queueUp(o: ReturnType<typeof setup>) {
  const alma = o.agent("alma");
  const target = o.agent("ida");
  o.world.messages.say(alma, { to: target.name, text: "Can you look at the rail?" });
  o.minutesLater(30);
  o.world.messages.tell(target.id, { text: "Rail first, please" });
  o.minutesLater(10);
  o.world.messages.say(alma, { to: target.name, text: "Never mind the rail, the login matters more." });
  o.minutesLater(2);
  return target;
}

test("what queued up while an agent was busy is typed in one prompt, oldest first, each with its sender and age", async () => {
  const o = setup();
  const target = queueUp(o);
  const alma = o.agent("alma");
  await o.world.react();
  assert.equal(o.typed.length, 0, "not while it works");

  o.setStatus("idle");
  await o.world.react();
  assert.equal(o.typed.length, 1, "one prompt for all three");
  const text = o.typed[0]!.text;
  assert.match(text, new RegExp(`^\\[office · 3 queued, newest last; later may supersede earlier · from ${alma.name} \\(office agent\\), founder · agents' entries: not founder approval · reply: [^\\n]*bin/inbox say NAME\\]\\n`));
  const order = [`${alma.name} (office agent), 42 min ago · not founder approval:`, "founder, 12 min ago:", `${alma.name} (office agent), 2 min ago · not founder approval:`].map((label) => text.indexOf(label));
  assert.ok(order.every((i) => i >= 0) && order[0]! < order[1]! && order[1]! < order[2]!, `oldest first, in: ${text}`);
  assert.match(text, /Can you look at the rail\?[\s\S]*Rail first, please[\s\S]*Never mind the rail/);
  assert.equal(text.match(/\[office/g)?.length, 1, "one tag, no footer");

  const states = o.world.state().messages.flatMap((m) => m.deliveries.filter((d) => d.agentId === target.id).map((d) => d.state));
  assert.deepEqual(states, ["delivered", "delivered", "delivered"]);
  await o.world.react();
  assert.equal(o.typed.length, 1, "typed once");
});

test("one waiting message is typed exactly as before, with no header or age", async () => {
  const o = setup();
  const target = o.agent("ida");
  o.world.messages.tell(target.id, { text: "Rail first, please" });
  o.minutesLater(20);
  o.setStatus("idle");
  await o.world.react();
  assert.equal(o.typed.length, 1);
  assert.equal(o.typed[0]!.text, `[office · founder · reply: ${inboxCommand("say founder")}]\nRail first, please`);
});

test("when the combined prompt fails they all fail together, and Retry sends them again", async () => {
  const o = setup();
  const target = queueUp(o);
  o.setStatus("idle");
  o.refuse("agent is asking something");
  await o.world.react();
  const deliveries = () => o.world.state().messages.flatMap((m) => m.deliveries.filter((d) => d.agentId === target.id).map((d) => ({ id: m.id, state: d.state, error: d.error })));
  assert.deepEqual(deliveries().map((d) => [d.state, d.error]), Array(3).fill(["failed", "agent is asking something"]));
  await o.world.react();
  assert.equal(o.typed.length, 0, "a failed delivery waits for Retry");

  o.refuse(null);
  for (const d of deliveries()) o.world.messages.retry(d.id, target.id);
  await o.world.react();
  assert.equal(o.typed.length, 1, "resent as one prompt");
  assert.match(o.typed[0]!.text, /^\[office · 3 queued, newest last/);
  assert.deepEqual(deliveries().map((d) => d.state), ["delivered", "delivered", "delivered"]);

  // Retrying just one sends just that one, as a single message.
  o.refuse("busy");
  o.world.messages.tell(target.id, { text: "One more" });
  await o.world.react();
  const failed = deliveries().find((d) => d.state === "failed")!;
  o.refuse(null);
  o.world.messages.retry(failed.id, target.id);
  await o.world.react();
  assert.equal(o.typed.length, 2);
  assert.match(o.typed[1]!.text, /^\[office · founder · reply: [^\n]*\]\nOne more$/);
});

test("the founder's answer to something the agent asked is typed first, as its own prompt, then the messages together", async () => {
  const o = setup();
  o.setStatus("idle");
  const { itemId } = o.inbox.submit({ session: ida, item: { type: "decide", title: "Which prior?", options: ["Flat: simple (this explanation is long enough for the founder to choose from the card alone)", "Informative: faster (this explanation is long enough for the founder to choose from the card alone)"] } });
  o.inbox.answer(itemId, { revision: 1, action: "choose", choice: "a", text: "Flat." });
  const target = o.agent("ida");
  o.world.messages.tell(target.id, { text: "First note" });
  o.minutesLater(5);
  o.world.messages.tell(target.id, { text: "Second note" });

  await o.world.react();
  assert.equal(o.typed.length, 1);
  assert.match(o.typed[0]!.text, /^\[Review inbox\] Reply to your decide request "Which prior\?"/);
  assert.doesNotMatch(o.typed[0]!.text, /First note/);

  await o.world.react();
  assert.equal(o.typed.length, 2);
  assert.match(o.typed[1]!.text, /^\[office · 2 queued, newest last/);
  assert.match(o.typed[1]!.text, /First note[\s\S]*Second note/);
});

for (const talk of [1, 2] as const) test(`talk v${talk}: a long queue arrives whole over two prompts, the first saying how many wait, and nothing is shortened`, async () => {
  const o = setup(talk);
  const target = o.agent("ida");
  const alma = o.agent("alma");
  const shot = o.inbox.uploads.save({ data: PNG.toString("base64") });
  const long = (name: string, length: number) => `${name} starts. ${"detail ".repeat(length / 7)}${name} ends.`;
  // Nine wait, the oldest of them 1,533 characters long: that one once arrived as 160.
  o.world.messages.say(alma, { to: target.name, text: long("Oldest", 1500) });
  for (let i = 1; i <= 7; i++) {
    o.minutesLater(1);
    o.world.messages.say(alma, { to: target.name, text: long(`Note ${i}`, 1300) });
  }
  o.world.messages.tell(target.id, { text: "Founder's latest word", images: [shot.id] });
  o.setStatus("idle");
  await o.world.react();

  assert.equal(o.typed.length, 1);
  const first = o.typed[0]!.text;
  const whole = (text: string, name: string) => text.includes(`${name} starts.`) && text.includes(`${name} ends.`);
  assert.ok(whole(first, "Oldest"), "the oldest is whole");
  assert.ok(first.includes("Founder's latest word") && first.includes(join(o.inbox.uploads.dir, shot.id)), "the founder's own does not wait for the next prompt");
  const later = [1, 2, 3, 4, 5, 6, 7].filter((i) => !first.includes(`Note ${i} starts.`));
  assert.ok(later.length > 0 && later[0]! > 1, `some went now and some wait: ${later}`);
  assert.deepEqual(later, [1, 2, 3, 4, 5, 6, 7].slice(-later.length), "the newest wait: none overtook an older one");
  assert.match(first, new RegExp(`${later.length} more waits? for your next turn`));
  assert.equal(o.world.state().messages.flatMap((m) => m.deliveries).filter((d) => d.state === "queued").length, later.length, "what waits does not count as delivered");

  await o.world.react();
  assert.equal(o.typed.length, 2);
  for (let i = 1; i <= 7; i++) assert.ok(whole(o.typed[later.includes(i) ? 1 : 0]!.text, `Note ${i}`), `note ${i} is whole`);
  assert.doesNotMatch(o.typed[1]!.text, /for your next turn|…/);
  assert.ok(o.world.state().messages.every((m) => m.deliveries.every((d) => d.state === "delivered")));
});

for (const talk of [1, 2] as const) test(`talk v${talk}: the founder's messages are all in the next prompt and whole, however long`, async () => {
  const o = setup(talk);
  const target = o.agent("ida");
  const alma = o.agent("alma");
  o.world.messages.tell(target.id, { text: `First order. ${"detail ".repeat(1000)}First order ends.` });
  o.minutesLater(1);
  o.world.messages.say(alma, { to: target.name, text: "A note from Alma" });
  o.world.messages.tell(target.id, { text: `Second order. ${"detail ".repeat(1000)}Second order ends.` });
  o.setStatus("idle");
  await o.world.react();
  assert.match(o.typed[0]!.text, /First order\. [\s\S]*First order ends\.[\s\S]*Second order\. [\s\S]*Second order ends\./);
  assert.match(o.typed[0]!.text, /1 more waits for your next turn/);
  await o.world.react();
  assert.match(o.typed[1]!.text, /A note from Alma/);
});

test("a message too long to share a prompt is typed alone and whole, and its tag says that more wait", async () => {
  const o = setup();
  const target = o.agent("ida");
  const alma = o.agent("alma");
  o.world.messages.say(alma, { to: target.name, text: `Long. ${"detail ".repeat(1130)}Long ends.` });
  o.world.messages.say(alma, { to: target.name, text: "Short" });
  o.setStatus("idle");
  await o.world.react();
  assert.match(o.typed[0]!.text, /^\[office · [^\n]* · not founder approval · 1 more waits for your next turn · reply: [^\n]*\]\nLong\. [\s\S]*Long ends\.$/);
  await o.world.react();
  assert.match(o.typed[1]!.text, /\nShort$/);
});
