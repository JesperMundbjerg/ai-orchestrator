// A lead's answer to its own member's last word goes into the member's running turn, unmarked, with what that lead said
// before it; everything else ordinary waits. An urgent stop and the founder's words never wait behind such an answer.

import { PATIENT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { AgentSources } from "../src/server/agent-sources.ts";
import { type Person, SdkSource, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { World } from "../src/server/world.ts";
import type { Message, WorldAgent } from "../src/shared/types.ts";
import { fakeHerdr, tempOffice } from "./helpers.ts";
import { until } from "./keeper-helpers.ts";
import { replay, result, scriptedClaude, state } from "./scripted-claude.ts";

const bounded = { timeout: PATIENT_MS };
const said = (m: SDKUserMessage) => String(m.message.content);

/** Clara leads Ada, who the office runs and who is in a turn that goes on until the test ends it; Tom is her crewmate, in a terminal. */
async function office(t: TestContext, options: { queues?: boolean; receiptMs?: number } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "la-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { dir, db, inbox } = tempOffice(t, { prefix: "lead-answer" });
  const claude = scriptedClaude({ onInput: (m, at) => {
    if (m.priority === "next") return;
    at.emit(state("running"));
    // `queues`: claude began a run of its own as the second prompt came, which then waits in claude's queue, unconfirmed.
    if (!options.queues || at.inputs.length === 1) at.emit(replay(m));
  } });
  const herdr = fakeHerdr();
  for (const id of ["clara", "tom"]) herdr.live.push({ paneId: `p-${id}`, harness: "claude", sessionId: id, cwd: dir, status: "working", title: null, name: null });
  const runtime: SdkRuntime = { person: async (): Promise<Person> => ({ executable: "/nonexistent/claude", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules: { defaultMode: null, allow: [], ask: [], deny: [], notes: [] } }), connect: async () => ({ detach: () => {} }), query: claude.query };
  const source = new SdkSource(new SdkSessions(db, join(root, "s")), { runtime, receiptMs: options.receiptMs ?? 300, taken: { everyMs: 20, goneMs: 60 }, driver: { wedgeMs: 500, settleMs: 20, graceMs: 200 } });
  t.after(() => source.stop());
  const sources = new AgentSources(herdr.source, source);
  const open = () => new World(db, sources, () => inbox.state());
  const world = open();
  const handle = source.open(dir);
  await source.startAgent(handle, "Ada", "claude", []);
  const team = await world.createTeam({ name: "Lantern", standing: true });
  const agent = (name: string): WorldAgent => world.state().agents.find((a) => a.name === name)!;
  for (const a of world.state().agents) world.updateAgent(a.id, { name: a.paneId! });
  for (const [pane, name, role] of [["p-clara", "Clara", "lead"], ["p-tom", "Tom", "member"], [handle, "Ada", "member"]] as const) world.updateAgent(agent(pane).id, { teamId: team.id, role, name });
  const look = () => world.messages.deliver(world.state());
  const say = (from: string, to: { to: string } | { thread: string }, text: string, mark: { fyi?: boolean; urgent?: boolean } = {}) => world.messages.say(agent(from), { ...to, text, ...mark });
  const task = say("Clara", { to: "Ada" }, "Start the long one.");
  await look();
  await until(() => agent("Ada").status === "working", "the turn to run");
  const started = claude.latest().inputs.length;
  return {
    world, source, claude, look, say, agent, task,
    of: (m: Message, name = "Ada") => world.messages.message(m.id).deliveries.find((d) => d.agentId === agent(name).id)!,
    /** Another office on the same records, as after a restart, looking once. */
    nextOffice: async () => { const next = open(); await next.messages.deliver(next.state()); },
    /** The running turn ends, and the next prompt the office types is the one claude queues behind a run of its own. */
    over: async () => { claude.latest().emit(result()); claude.latest().emit(state("idle")); await until(() => agent("Ada").status !== "working", "the turn to end"); },
    /** The office holds the founder's answer on a card for Ada. */
    card: () => { (world.messages as unknown as { replies: unknown }).replies = { typeable: () => [{ paneId: handle, reply: { action: "approve", deliveryId: "d" } }], claimTyping: () => false, typed: () => {} }; },
    /** What was written into the running turn. */
    written: () => claude.latest().inputs.slice(started).map(said),
    confirm: () => { for (const m of claude.latest().inputs.slice(started)) claude.latest().emit(replay(m)); },
  };
}

test("the lead's answer to what its member last said goes into the running turn, on the member's thread or the lead's own", bounded, async (t) => {
  const o = await office(t);
  const question = o.say("Ada", { to: "Clara" }, "May I land it?");
  const yes = o.say("Clara", { thread: question.thread! }, "Yes, land it.");
  await o.look();
  assert.equal(o.written().length, 1);
  assert.match(o.written()[0]!, /Yes, land it\./);
  assert.doesNotMatch(o.written()[0]!, /urgent/, "it is not marked as what it is not");
  assert.equal(o.claude.latest().inputs.at(-1)!.priority, "next", "nothing is interrupted");
  assert.deepEqual([o.of(yes).state, o.of(yes).onItsWay], ["sending", true]);
  o.confirm();
  await until(() => o.of(yes).state === "delivered", "the answer to arrive");

  o.say("Ada", { thread: o.task.thread! }, "Done with the first half.");
  const next = o.say("Clara", { thread: o.task.thread! }, "Good, go on with the second.");
  await o.look();
  assert.equal(o.of(next).state, "sending");
  assert.equal(o.written().length, 2);
});

test("other ordinary messages wait for the turn's end: a new task, a second word, an fyi, a crewmate's, and another lead's answer", bounded, async (t) => {
  const o = await office(t);
  const other = await o.world.createTeam({ name: "Borealis", standing: true });
  const aside = o.say("Ada", { to: "Tom" }, "Which port?");
  const mate = o.say("Tom", { thread: aside.thread! }, "4100.");
  const question = o.say("Ada", { to: "Clara" }, "May I land it?");
  const fyi = o.say("Clara", { thread: question.thread! }, "Seen.", { fyi: true });
  const second = o.say("Clara", { thread: question.thread! }, "I look at it later.");
  const task = o.say("Clara", { to: "Ada" }, "Then take the next one.");
  await o.look();
  for (const m of [mate, fyi, second, task]) assert.equal(o.of(m).state, "queued", m.text);
  assert.deepEqual(o.written(), []);

  // Tom leads another team now: his answer to Ada is no answer of her lead's.
  o.world.updateAgent(o.agent("Tom").id, { teamId: other.id, role: "lead" });
  const ask = o.say("Ada", { to: "Tom" }, "And the host?");
  const foreign = o.say("Tom", { thread: ask.thread! }, "localhost.");
  await o.look();
  assert.equal(o.of(foreign).state, "queued");
  assert.deepEqual(o.written(), []);
});

test("what the lead said before its answer goes with it, oldest first; its fyi, what it said after and others' messages wait", bounded, async (t) => {
  const o = await office(t);
  const older = o.say("Clara", { to: "Ada" }, "FIRST: use the blue one.");
  const fyi = o.say("Clara", { to: "Ada" }, "Tom is back.", { fyi: true });
  const mate = o.say("Tom", { to: "Ada" }, "Lunch?");
  const question = o.say("Ada", { to: "Clara" }, "May I land it?");
  const yes = o.say("Clara", { thread: question.thread! }, "SECOND: yes, land it.");
  const later = o.say("Clara", { to: "Ada" }, "Then take the next one.");
  await o.look();
  assert.equal(o.written().length, 1);
  assert.match(o.written()[0]!, /FIRST[\s\S]*SECOND/);
  assert.match(o.written()[0]!, /3 more wait for your next turn/);
  for (const m of [older, yes]) assert.equal(o.of(m).state, "sending", m.text);
  for (const m of [fyi, mate, later]) assert.equal(o.of(m).state, "queued", m.text);
});

test("an urgent stop and the founder's words go in at once behind an answer not read yet, and nothing ordinary does", bounded, async (t) => {
  const o = await office(t);
  const question = o.say("Ada", { to: "Clara" }, "May I land it?");
  const yes = o.say("Clara", { thread: question.thread! }, "Yes, land it.");
  await o.look();
  assert.equal(o.of(yes).state, "sending");
  const plain = o.say("Clara", { to: "Ada" }, "Then take the next one.");
  await o.look();
  assert.equal(o.written().length, 1);
  const stop = o.say("Clara", { to: "Ada" }, "Stop: it breaks dev.", { urgent: true });
  await o.look();
  const founder = o.world.messages.tell(o.agent("Ada").id, { text: "Use the blue one." });
  await o.look();
  assert.deepEqual(o.written().map((w) => /Yes, land it|Then take|Stop: it breaks|Use the blue/.exec(w)?.[0]), ["Yes, land it", "Stop: it breaks", "Use the blue"]);
  assert.equal(o.of(yes).state, "sending", "still not read");
  assert.equal(o.of(plain).state, "queued");
  o.confirm();
  for (const m of [yes, stop, founder]) await until(() => o.of(m).state === "delivered", "each to arrive");
  await o.look();
  assert.equal(o.written().length, 3, "each once");
});

test("an urgent stop is not held back by the length of what goes in before it", bounded, async (t) => {
  const o = await office(t);
  const long = o.say("Clara", { to: "Ada" }, `LONG ${"x".repeat(7000)}`);
  const question = o.say("Ada", { to: "Clara" }, "May I land it?");
  const yes = o.say("Clara", { thread: question.thread! }, `YES ${"y".repeat(3000)}`);
  const stop = o.say("Clara", { to: "Ada" }, "STOP: it breaks dev.", { urgent: true });
  const fyi = o.say("Clara", { to: "Ada" }, "Tom is back.", { fyi: true });
  await o.look();
  assert.equal(o.written().length, 2);
  assert.match(o.written()[0]!, /LONG/);
  assert.match(o.written()[0]!, /2 more follow this · 1 more waits for your next turn/);
  assert.match(o.written()[1]!, /YES[\s\S]*STOP/);
  assert.match(o.written()[1]!, /1 more waits for your next turn/);
  for (const m of [long, yes, stop]) assert.equal(o.of(m).state, "sending");
  assert.equal(o.of(fyi).state, "queued");
});

test("parts are cut in age order, so the founder's word is never read before an older one of the lead's, and each says what follows", bounded, async (t) => {
  const o = await office(t);
  o.say("Clara", { to: "Ada" }, `FIRST ${"x".repeat(5000)}`);
  const question = o.say("Ada", { to: "Clara" }, "May I land it?");
  o.say("Clara", { thread: question.thread! }, `SECOND land it ${"y".repeat(4000)}`);
  o.world.messages.tell(o.agent("Ada").id, { text: "THIRD do not land it" });
  o.say("Clara", { to: "Ada" }, "Tom is back.", { fyi: true });
  await o.look();
  assert.deepEqual(o.written().map((w) => w.match(/FIRST|SECOND|THIRD/g)), [["FIRST"], ["SECOND", "THIRD"]]);
  assert.match(o.written()[0]!, /2 more follow this · 1 more waits for your next turn/);
  assert.doesNotMatch(o.written()[1]!, /follows? this/);
});

test("a later part the session refuses was announced by the one before it, and goes with the next look", bounded, async (t) => {
  const o = await office(t);
  const steer = o.source.steer.bind(o.source);
  let n = 0;
  o.source.steer = (...args) => (++n === 2 ? false : steer(...args));
  o.say("Clara", { to: "Ada" }, `FIRST ${"x".repeat(7000)}`);
  const question = o.say("Ada", { to: "Clara" }, "May I land it?");
  const yes = o.say("Clara", { thread: question.thread! }, `SECOND ${"y".repeat(3000)}`);
  await o.look();
  assert.equal(o.written().length, 1);
  assert.match(o.written()[0]!, /1 more follows this/);
  assert.equal(o.of(yes).state, "queued");
  await o.look();
  assert.deepEqual(o.written().map((w) => w.match(/FIRST|SECOND/g)), [["FIRST"], ["SECOND"]]);
});

test("nothing overtakes a prompt the session has not taken up, also once it was not confirmed in time", bounded, async (t) => {
  const o = await office(t, { queues: true });
  await o.over();
  const first = o.say("Clara", { to: "Ada" }, "FIRST: use the blue one.");
  await o.look(); // past the wait for its receipt
  assert.deepEqual([o.of(first).state, o.source.canSteer(o.agent("Ada").paneId!)], ["sending", true], "unconfirmed, while a run of claude's own goes on");
  const question = o.say("Ada", { to: "Clara" }, "May I land it?");
  const second = o.say("Clara", { thread: question.thread! }, "SECOND: no, the red one.");
  await o.look();
  assert.equal(o.of(second).state, "queued");
  assert.equal(o.written().length, 1);
  o.confirm();
  await until(() => o.of(first).state === "delivered", "the prompt to be read");
  await o.look();
  assert.match(o.written()[1]!, /SECOND/, "then the answer goes in");
});

test("after an office restart nothing overtakes what the office before it left on its way", bounded, async (t) => {
  const o = await office(t, { queues: true, receiptMs: 4000 });
  await o.over();
  const first = o.say("Clara", { to: "Ada" }, "FIRST: use the blue one.");
  const typing = o.look();
  await until(() => o.written().length === 1 && o.source.canSteer(o.agent("Ada").paneId!), "the prompt to be written");
  const question = o.say("Ada", { to: "Clara" }, "May I land it?");
  const second = o.say("Clara", { thread: question.thread! }, "SECOND: no, the red one.");
  await o.nextOffice();
  assert.deepEqual([o.of(first).state, o.of(second).state, o.written().length], ["sending", "queued", 1]);
  o.confirm();
  await typing;
});

test("the founder's answer on a card that waits for the turn's end keeps nothing out of the turn", bounded, async (t) => {
  const o = await office(t);
  o.card();
  const stop = o.say("Clara", { to: "Ada" }, "Stop: it breaks dev.", { urgent: true });
  await o.look();
  assert.equal(o.of(stop).state, "sending");
});

test("a turn that ends before the answers were read gives them again with the next one, once and in order", bounded, async (t) => {
  const o = await office(t);
  const question = o.say("Ada", { to: "Clara" }, "May I land it?");
  const yes = o.say("Clara", { thread: question.thread! }, "Yes, land it.");
  await o.look();
  const stop = o.say("Clara", { to: "Ada" }, "Stop: it breaks dev.", { urgent: true });
  await o.look();
  o.claude.latest().emit(result());
  o.claude.latest().emit(state("idle"));
  await until(() => o.agent("Ada").status !== "working", "the turn to end");
  await o.look();
  assert.equal(o.written().length, 2, "no prompt while either may still be read");
  await until(() => o.of(yes).state === "queued" && o.of(stop).state === "queued", "both to come back", 5_000);
  await o.look();
  assert.deepEqual([o.of(yes).state, o.of(stop).state], ["delivered", "delivered"]);
  assert.equal(o.written().length, 3);
  assert.match(o.written()[2]!, /Yes, land it[\s\S]*Stop: it breaks/);
});
