// The founder's words, and a lead's urgent ones to its own crew, go into a turn that runs (sessions the office runs only):
// on their way for as long as the turn needs, confirmed by the harness or the conversation's record and counted once,
// given again only when the session was cut and the record has nothing. Everything else waits for the turn's end, as before.

import { PATIENT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { sayAnswer } from "../src/cli/inbox.ts";
import { AgentSources } from "../src/server/agent-sources.ts";
import { openDatabase } from "../src/server/db.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { type Connection, keeperRuntime, type Person, SdkSource, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { RecordWatch } from "../src/server/sdk/taken.ts";
import { World } from "../src/server/world.ts";
import type { WorldAgent } from "../src/shared/types.ts";
import { agentTurn } from "../src/ui/turn.ts";
import { fakeHerdr, tempOffice } from "./helpers.ts";
import { alive, until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";
import { replay, result, scriptedClaude, state } from "./scripted-claude.ts";
import { ScriptedPi } from "./scripted-pi.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const bounded = { timeout: PATIENT_MS };
const said = (m: SDKUserMessage) => String(m.message.content);

/** Takes back the names the office drew for its agents, which may be the very ones a test gives them. */
const unnamed = (world: World) => { for (const a of world.state().agents) world.updateAgent(a.id, { name: a.paneId! }); };

/** A lead, Clara, and Tom, both in terminals; Ada, crew in the office, whose first message starts a turn that goes on until the test ends it. */
async function office(t: TestContext, options: { moves?: () => ReadonlySet<string>; confirms?: boolean; slow?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ur-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { dir, db, inbox } = tempOffice(t, { prefix: "urgent" });
  const claude = scriptedClaude({
    onInput: (m, at) => {
      if (m.priority === "next") { if (options.confirms) at.emit(replay(m)); return; }
      if (at.inputs.length > 1 && options.slow) return;
      at.emit(state("running"));
      at.emit(replay(m));
    },
  });
  const herdr = fakeHerdr();
  for (const id of ["clara", "tom"]) herdr.live.push({ paneId: `p-${id}`, harness: "claude", sessionId: id, cwd: dir, status: id === "tom" ? "working" : "idle", title: null, name: null });
  const sessions = new SdkSessions(db, join(root, "s"));
  const runtime: SdkRuntime = { person: async (): Promise<Person> => ({ executable: "/nonexistent/claude", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules: RULES }), connect: async () => ({ detach: () => {} }), query: claude.query };
  const source = new SdkSource(sessions, { runtime, receiptMs: 300, taken: { everyMs: 20, goneMs: 60 }, driver: { wedgeMs: 500, settleMs: 20, graceMs: 200 } });
  t.after(() => source.stop());
  const world = new World(db, new AgentSources(herdr.source, source), () => inbox.state(), undefined, undefined, { held: options.moves });
  const handle = source.open(dir);
  await source.startAgent(handle, "Ada", "claude", []);
  const team = await world.createTeam({ name: "Lantern", standing: true });
  const seat = (paneId: string, name: string, role: "lead" | "member", teamId: string | null = team.id): WorldAgent => {
    world.updateAgent(world.state().agents.find((a) => a.paneId === paneId)!.id, { teamId, role, name });
    return world.state().agents.find((a) => a.name === name)!;
  };
  unnamed(world);
  const clara = seat("p-clara", "Clara", "lead"), tom = seat("p-tom", "Tom", "member"), ada = seat(handle, "Ada", "member");
  const look = () => world.messages.deliver(world.state());
  const say = (text: string, urgent = false, from = clara) => world.messages.say(from, { to: "Ada", text, ...(urgent ? { urgent } : {}) });
  const of = (id: string) => world.messages.message(id).deliveries[0]!;
  const record = sessions.get(handle.slice(4))!;
  const folder = join(root, ".claude", "projects", encodeClaudeProjectDir(dir));
  mkdirSync(folder, { recursive: true });
  const transcript = join(folder, `${record.sessionId}.jsonl`);
  writeFileSync(transcript, "");
  say("Start the long one.");
  await look();
  await until(() => world.state().agents.find((a) => a.name === "Ada")!.status === "working", "the turn to run");
  return {
    world, source, db, claude, herdr, clara, tom, ada, handle, look, say, of, seat, dir,
    inputs: () => claude.latest().inputs,
    /** Claude records what it read in the middle of the turn, as it does: an attachment that names the message. */
    records: (m: SDKUserMessage) => appendFileSync(transcript, `${JSON.stringify({ type: "attachment", uuid: "entry", attachment: { type: "queued_command", source_uuid: m.uuid } })}\n`),
    turnOver: async () => {
      claude.latest().emit(result());
      claude.latest().emit(state("idle"));
      await until(() => world.state().agents.find((a) => a.name === "Ada")!.status !== "working", "the turn to end");
    },
    settled: (id: string, want: string) => until(() => of(id).state === want, `the message to be ${want}`),
  };
}

test("a lead's urgent message goes into the running turn and is on its way, not failed, however long the turn needs; an ordinary one waits", bounded, async (t) => {
  const o = await office(t);
  const plain = o.say("When you have time.");
  const urgent = o.say("Stop: the fix was wrong.", true);
  await o.look();
  assert.equal(o.inputs().length, 2, "one message written");
  const written = o.inputs()[1]!;
  assert.match(said(written), /Stop: the fix was wrong\./);
  assert.doesNotMatch(said(written), /When you have time/);
  assert.match(said(written), /urgent/);
  assert.match(said(written), /1 more waits for your next turn/);
  assert.equal(written.priority, "next", "read when the running tool calls end: nothing is interrupted");
  assert.equal(written.origin?.kind, "peer", "a lead's word stays an agent's");
  assert.equal(o.claude.latest().interrupts(), 0);

  await delay(400); // past what an ordinary delivery waits for its receipt
  await o.look();
  assert.deepEqual([o.of(urgent.id).state, o.of(urgent.id).onItsWay], ["sending", true]);
  assert.throws(() => o.world.messages.retry(urgent.id, o.ada.id), /only a failed delivery/, "Retry cannot send it twice");
  assert.equal(o.inputs().length, 2);
  assert.equal(o.of(plain.id).state, "queued");

  o.records(written);
  await o.settled(urgent.id, "delivered");
  assert.equal(o.of(urgent.id).onItsWay, undefined);
});

test("the founder's own words go in without a mark, as the human's", bounded, async (t) => {
  const o = await office(t);
  const m = o.world.messages.tell(o.ada.id, { text: "Use the blue one." });
  await o.look();
  assert.deepEqual(o.inputs()[1]!.origin, { kind: "human" });
  o.records(o.inputs()[1]!);
  await o.settled(m.id, "delivered");
});

test("claude's own confirmation counts as well, and both signs together count once", bounded, async (t) => {
  const o = await office(t, { confirms: true });
  o.world.messages.setTalk(o.ada, 2);
  const m = o.say("Stop.", true);
  await o.look();
  assert.match(said(o.inputs()[1]!), /^<office [^>]*from=Clara role=lead authority=agent urgent=yes>/);
  await o.settled(m.id, "delivered");
  const at = o.of(m.id).updatedAt;
  o.records(o.inputs()[1]!);
  o.claude.latest().emit(replay(o.inputs()[1]!));
  await delay(80);
  await o.look();
  assert.deepEqual([o.of(m.id).state, o.of(m.id).updatedAt, o.inputs().length], ["delivered", at, 2]);
});

test("the session is cut before it read the message: the record decides", bounded, async (t) => {
  await t.test("there: it arrived", async (t) => {
    const o = await office(t);
    const m = o.say("Stop.", true);
    await o.look();
    o.records(o.inputs()[1]!);
    o.claude.latest().fail(new Error("killed"));
    await o.settled(m.id, "delivered");
  });
  await t.test("written a moment after the session went: it arrived all the same", async (t) => {
    const o = await office(t);
    const m = o.say("Stop.", true);
    await o.look();
    o.claude.latest().fail(new Error("killed"));
    await delay(25);
    o.records(o.inputs()[1]!);
    await o.settled(m.id, "delivered");
  });
  await t.test("not there: it waits to be given again, not failed", async (t) => {
    const o = await office(t);
    const m = o.say("Stop.", true);
    await o.look();
    o.claude.latest().fail(new Error("killed"));
    await o.settled(m.id, "queued");
    assert.equal(o.of(m.id).error, null);
  });
});

test("a turn that ended without reading it: it starts the next one, once", bounded, async (t) => {
  const o = await office(t);
  const m = o.say("Stop.", true);
  await o.look();
  o.claude.latest().emit(result());
  o.claude.latest().emit(state("idle"));
  await until(() => o.of(m.id).state === "queued", "the message to come back", 3_000);
  await o.look();
  assert.equal(o.of(m.id).state, "delivered");
  assert.equal(o.inputs().length, 3);
});

test("nothing goes in while a permission question waits, during a compaction, a move or a restart, or a stop", bounded, async (t) => {
  await t.test("a question or a plan waits for an answer", async (t) => {
    const o = await office(t);
    for (const tool of ["Bash", "ExitPlanMode"]) {
      const asked = o.claude.latest().ask(tool, {});
      await until(() => !o.source.canSteer(o.handle), "the question to show");
      const m = o.say(`Stop ${tool}.`, true);
      await o.look();
      assert.equal(o.of(m.id).state, "queued", tool);
      asked.abort();
      await until(() => o.source.canSteer(o.handle), "the question to be over");
      await o.look();
      o.records(o.inputs().at(-1)!);
      await o.settled(m.id, "delivered");
    }
  });
  await t.test("a compaction", async (t) => {
    const o = await office(t);
    o.claude.latest().emit({ type: "system", subtype: "status", status: "compacting" });
    await until(() => !o.source.canSteer(o.handle), "the compaction to show");
    const m = o.say("Stop.", true);
    await o.look();
    assert.equal(o.of(m.id).state, "queued");
    o.claude.latest().emit({ type: "system", subtype: "status", status: null });
    await until(() => o.source.canSteer(o.handle), "the compaction to end");
    await o.look();
    assert.equal(o.of(m.id).state, "sending");
  });
  await t.test("a move or a restart holds its messages", async (t) => {
    const held = new Set<string>();
    const o = await office(t, { moves: () => held });
    held.add(o.ada.id);
    const m = o.say("Stop.", true);
    await o.look();
    assert.equal(o.of(m.id).state, "queued");
    held.clear();
    await o.look();
    assert.equal(o.of(m.id).state, "sending");
  });
  await t.test("a session that is ending", async (t) => {
    const o = await office(t);
    const closed = o.source.closePane(o.handle);
    assert.equal(o.source.canSteer(o.handle), false);
    assert.equal(o.source.steer(o.handle, "x", { by: "founder" }, "u"), false);
    await closed;
  });
});

test("urgent is a lead's word to its own crew: refused from anyone else, to anyone else, to the founder, and beside fyi", bounded, async (t) => {
  const o = await office(t);
  const own = /urgent is a lead's word to its own crew/;
  assert.throws(() => o.say("Quick!", true, o.tom), own);
  assert.throws(() => o.world.messages.say(o.clara, { to: "founder", text: "Quick!", urgent: true }), own);
  assert.throws(() => o.world.messages.say(o.clara, { to: "Ada", text: "Quick!", urgent: true, fyi: true }), /not both/);
  const thread = o.say("On a thread.").thread!;
  assert.equal(o.world.messages.say(o.clara, { thread, text: "Stop.", urgent: true }).urgent, true, "on a thread with them too");
  assert.throws(() => o.world.messages.say(o.ada, { thread, text: "Quick!", urgent: true }), own);
  const other = await o.world.createTeam({ name: "Borealis", standing: true });
  o.seat("p-tom", "Tom", "member", other.id);
  assert.throws(() => o.world.messages.say(o.clara, { to: "Tom", text: "Quick!", urgent: true }), own);
});

test("to someone in a terminal it waits for the end of the turn, and the sender is told so", bounded, async (t) => {
  const o = await office(t);
  const m = o.world.messages.say(o.clara, { to: "Tom", text: "Stop.", urgent: true });
  await o.look();
  assert.equal(o.of(m.id).state, "queued");
  assert.deepEqual(o.herdr.typed, []);
  assert.equal(sayAnswer(m, "Tom", false), "Sent to Tom. Tom works in a terminal: this waits for the end of the turn.");
  assert.match(sayAnswer(o.say("Stop.", true), "Ada", false), /^Sent to Ada, urgent: a running turn reads it/);
});

test("a message claude takes long to confirm waits to be read, not failed and with no Retry, and ends as its session does", bounded, async (t) => {
  const slow = async (t: TestContext) => {
    const o = await office(t, { slow: true });
    await o.turnOver();
    const m = o.say("When you have time.");
    await o.look(); // past the wait for its receipt
    assert.deepEqual([o.of(m.id).state, o.of(m.id).onItsWay, o.of(m.id).error], ["sending", true, null]);
    assert.throws(() => o.world.messages.retry(m.id, o.ada.id), /only a failed delivery/);
    await o.look();
    assert.equal(o.inputs().length, 2, "given once");
    return { ...o, m };
  };
  await t.test("claude confirms it late: it arrived", async (t) => {
    const o = await slow(t);
    o.claude.latest().emit(replay(o.inputs()[1]!));
    await o.settled(o.m.id, "delivered");
  });
  await t.test("the session is cut before it read it: back in line", async (t) => {
    const o = await slow(t);
    o.claude.latest().fail(new Error("killed"));
    await o.settled(o.m.id, "queued");
    assert.equal(o.of(o.m.id).error, null);
  });
  await t.test("the session is ended before it read it: back in line", async (t) => {
    const o = await slow(t);
    await o.source.closePane(o.handle);
    await o.settled(o.m.id, "queued");
  });
  await t.test("the office stops first: it leaves the message as it is, for the next one to follow", async (t) => {
    const o = await office(t, { slow: true });
    await o.turnOver();
    const m = o.say("When you have time.");
    const looked = o.look();
    await until(() => o.inputs().length === 2, "the message to be written");
    o.source.stop();
    await looked;
    assert.deepEqual([o.of(m.id).state, o.of(m.id).onItsWay], ["sending", true]);
  });
});

test("whose message failed for good is told so in one line, once; the office's own notices and the founder's words tell no agent", bounded, async (t) => {
  const o = await office(t);
  const prompt = o.herdr.source.prompt;
  o.herdr.live.find((a) => a.paneId === "p-tom")!.status = "idle";
  o.herdr.source.prompt = async (pane, text) => { if (pane === "p-tom") throw new Error("the terminal did not answer."); return prompt(pane, text); };
  const first = o.world.messages.say(o.clara, { to: "Tom", text: "One." }), second = o.world.messages.say(o.clara, { to: "Tom", text: "Two." });
  o.world.messages.tell(o.tom.id, { text: "The founder's." });
  o.world.messages.notice(o.tom.id, "The office's own.");
  await o.look();
  assert.deepEqual([o.of(first.id).state, o.of(second.id).state], ["failed", "failed"]);
  await o.look();
  await o.look();
  const told = o.herdr.typed.filter((x) => /not delivered/.test(x.text));
  assert.deepEqual(told.map((x) => x.paneId), ["p-clara"]);
  assert.match(told[0]!.text, /2 of your messages to Tom were not delivered: the terminal did not answer\. Send them again if still needed\./);
});

test("the page says it waits to be read", () => {
  const line = agentTurn("Ada", null, { mine: true, delivery: "on-its-way", at: new Date().toISOString() })!;
  assert.match(line.text, /^Waiting to be read · Ada gets to it when the running step ends/);
});

test("the record is read on from where the last look ended, also where a sign was half written", (t) => {
  const root = mkdtempSync(join(tmpdir(), "rw-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "t.jsonl");
  const watch = new RecordWatch("3f0c");
  assert.equal(watch.look(null), false);
  assert.equal(watch.look(path), false);
  writeFileSync(path, `${"x".repeat(3_000_000)}{"commandUuid":"3f0c"}{"source_uu`);
  assert.equal(watch.look(path), false);
  appendFileSync(path, 'id":"3f0c"}\n');
  assert.equal(watch.look(path), true);
  assert.equal(new RecordWatch("77").look(path), false);
});

test("Pi: nothing goes in during a compaction, and a steer is confirmed by Pi's own user message", bounded, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "up-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const pi = new ScriptedPi({ run: "held" });
  const source = new SdkSource(new SdkSessions(db, join(root, "s")), { taken: { everyMs: 20, goneMs: 60 }, receiptMs: 2000, runtime: {
    person: async () => ({ executable: "/person/bin/pi", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules: RULES }),
    connect: async () => ({ spawn: pi.spawn as unknown as Connection["spawn"], detach: () => {} }) } });
  t.after(() => source.stop());
  const handle = source.open(root, { harness: "pi" });
  await source.startAgent(handle, "Bo", "pi", ["--model", "openai-codex/gpt-6-luna:high", "--append-system-prompt", "x", "--inbox-talk", "2"]);
  await source.prompt(handle, "Start the long one.", { by: "founder" });
  await until(() => source.canSteer(handle), "the run to go on");
  pi.emit({ type: "compaction_start", reason: "threshold" });
  await until(() => !source.canSteer(handle), "the compaction to show");
  pi.emit({ type: "compaction_end", result: { summary: "s" }, aborted: false, willRetry: false });
  await until(() => source.canSteer(handle), "the compaction to end");
  const uuid = "0b6f5f0e-6b0a-4a7e-9d5e-2f1f5a1c9a01";
  assert.equal(source.steer(handle, "Stop.", { by: "agent", agentId: "clara" }, uuid), true);
  const taken = source.taken(handle, uuid);
  await until(() => pi.steers.length === 1, "Pi to hold it");
  pi.boundary();
  assert.deepEqual(await taken, { taken: true });
});

test("the office restarts while a message is on its way: the next office follows it, and claude gets it once", bounded, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "uk-")));
  const home = join(root, "h"), cwd = join(root, "w"), log = join(root, "claude.log");
  mkdirSync(home);
  mkdirSync(cwd);
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  let handle = "";
  const started = (pid: number) => { try { return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim(); } catch { return null; } };
  t.after(() => {
    const k = handle ? readKeeperRecord(sessions.folder(handle.slice(4))) : null;
    if (k?.harness && alive(k.harness.pid) && k.harness.start === started(k.harness.pid)) process.kill(-k.harness.pgid, "SIGKILL");
    if (k && alive(k.pid) && k.start === started(k.pid)) process.kill(k.pid, "SIGKILL");
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const person = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_READS_AT_END: "1" }, home, rules: RULES });
  const herdr = fakeHerdr({ live: [{ paneId: "p-clara", harness: "claude", sessionId: "clara", cwd, status: "idle", title: null, name: null }] });
  const open = () => {
    const source = new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, taken: { everyMs: 30 }, driver: { wedgeMs: 3000, graceMs: 3000 } });
    const world = new World(db, new AgentSources(herdr.source, source), () => ({ projects: [], tasks: [], items: [] }) as never);
    return { source, world, look: () => world.messages.deliver(world.state()) };
  };
  const first = open();
  handle = first.source.open(cwd);
  await first.source.startAgent(handle, "Ada", "claude", []);
  const team = await first.world.createTeam({ name: "Lantern", standing: true });
  const seat = (paneId: string, name: string, role: "lead" | "member") => first.world.updateAgent(first.world.state().agents.find((a) => a.paneId === paneId)!.id, { teamId: team.id, role, name });
  unnamed(first.world);
  const clara = seat("p-clara", "Clara", "lead");
  seat(handle, "Ada", "member");
  await first.source.prompt(handle, "slow 1500", { by: "founder" });
  await until(() => first.source.canSteer(handle), "the turn to run");
  const m = first.world.messages.say(clara, { to: "Ada", text: "Stop: the fix was wrong.", urgent: true });
  await first.look();
  const state = (world: World) => world.messages.message(m.id).deliveries[0]!.state;
  assert.equal(state(first.world), "sending");
  const followed = first.source.taken(handle, "another");
  first.source.stop();
  assert.equal(await followed, null, "the office that stops gives no verdict");
  await delay(50);
  assert.equal(state(first.world), "sending", "the office that goes leaves it as it is");

  const second = open();
  assert.equal(state(second.world), "sending", "not failed by the restart");
  await second.look();
  await delay(100);
  assert.equal(state(second.world), "sending", "nor given up before the session is joined again");
  await second.source.start();
  await until(() => state(second.world) === "delivered", "the message to arrive", 6_000);
  await until(() => second.source.live()[0]?.status === "idle", "the session to be free");
  await second.look();
  const transcript = join(home, ".claude", "projects", encodeClaudeProjectDir(cwd), `${sessions.get(handle.slice(4))!.sessionId}.jsonl`);
  const got = readFileSync(transcript, "utf8").split("\n").filter((l) => l.includes("the fix was wrong"));
  assert.equal(got.length, 1, "once");
  await second.source.closePane(handle);
  second.source.stop();
});
