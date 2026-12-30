// The Claude driver's contract, against a scripted SDK (no process, no model): open, deliveries and their receipts, the
// state model, steering, interrupt with its bound, permissions and their answers, live effort and model, a safe end, and
// how failures read.

import { WAIT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Said } from "../src/shared/envelope.ts";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import { ClaudeDriver, DENIED_TEXT, QUESTION_TEXT, QUESTION_WITHDRAWN, type DriverEvent, type DriverOptions, ENDING_TEXT } from "../src/server/sdk/claude-driver.ts";
import type { ClaudeSessionSpec } from "../src/server/sdk/claude-options.ts";
import { compactSettings } from "../src/server/sdk/claude-options.ts";
import { answering, assistantError, type ClaudeScript, init, replay, result, scriptedClaude, state, toolResult, toolUse } from "./scripted-claude.ts";

const FOUNDER: Said = { by: "founder" };
const AGENT: Said = { by: "agent", agentId: "a-17" };
const OFFICE: Said = { by: "office", about: "team-idle" };

function crew(over: Partial<ClaudeSessionSpec> = {}): ClaudeSessionSpec {
  return {
    shape: { seat: "crew", systemPrompt: { preset: "claude_code", append: "You are crew." } },
    cwd: "/w",
    executable: "/usr/local/bin/claude",
    env: { HOME: "/h", PATH: "/usr/bin", CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" },
    rules: { defaultMode: "auto", allow: ["Bash(npm test)"], ask: [], deny: ["Bash(rm -rf *)"], notes: [] },
    instructions: null,
    session: { id: "11111111-2222-3333-4444-555555555555" },
    ...over,
  };
}

function session(script: ClaudeScript = {}, options: DriverOptions = {}, spec: ClaudeSessionSpec = crew()) {
  const fake = scriptedClaude(script);
  const events: DriverEvent[] = [];
  const driver = new ClaudeDriver(spec, (e) => events.push(e), { query: fake.query, wedgeMs: 60, settleMs: 200, graceMs: 60, ...options });
  const states = () => events.flatMap((e) => (e.type === "state" ? [e.state] : []));
  const of = <T extends DriverEvent["type"]>(type: T) => events.filter((e): e is Extract<DriverEvent, { type: T }> => e.type === type);
  return { fake, driver, events, states, of };
}

const say = (said: Said, text = "hello", more: { name?: string; shouldQuery?: boolean } = {}) => ({ uuid: randomUUID(), text, said, ...more });
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function until(check: () => boolean, ms = WAIT_MS): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("open resolves once claude has initialized: the session is idle and runs as its spec says", async () => {
  const { fake, driver, states } = session(answering());
  await driver.open();
  assert.equal(driver.state, "idle");
  assert.deepEqual(states(), ["idle"]);
  assert.equal(driver.free, true);
  const o = fake.latest().options;
  assert.deepEqual(o.settingSources, []);
  assert.equal(o.strictMcpConfig, true);
  assert.equal(o.pathToClaudeCodeExecutable, "/usr/local/bin/claude");
  assert.equal(o.sessionId, "11111111-2222-3333-4444-555555555555");
  assert.equal(o.resume, undefined);
  assert.deepEqual(o.extraArgs, { "replay-user-messages": null });
  assert.equal(o.permissionMode, "auto");
  assert.deepEqual(o.settings, { ...compactSettings(), permissions: { allow: ["Bash(npm test)"], ask: [], deny: ["Bash(rm -rf *)"] } });
  assert.deepEqual(o.systemPrompt, { type: "preset", preset: "claude_code", append: "You are crew." });
  assert.equal(typeof o.canUseTool, "function");
  assert.equal(o.allowDangerouslySkipPermissions, undefined);
  assert.deepEqual(o.env, { HOME: "/h", PATH: "/usr/bin", CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" });
  await driver.end();
});

test("a delivery gets its receipt from claude's replay; working while the turn runs, idle after; origin and priority from who said it", async () => {
  const { fake, driver, states, of } = session(answering());
  await driver.open();
  const founder = say(FOUNDER, "ship it");
  assert.equal(driver.deliver(founder), true);
  await until(() => driver.state === "idle" && of("receipt").length === 1);
  assert.deepEqual(of("receipt").map((e) => e.uuid), [founder.uuid]);
  assert.deepEqual(states(), ["idle", "working", "idle"]);
  const agent = say(AGENT, "review this", { name: "Jane" });
  assert.equal(driver.deliver(agent), true);
  await until(() => of("receipt").length === 2);
  await until(() => driver.free);
  assert.equal(driver.deliver(say(OFFICE, "the team is idle")), true);
  await until(() => of("receipt").length === 3);
  const [f, a, o] = fake.latest().inputs as SDKUserMessage[];
  assert.deepEqual([f?.origin, f?.priority, f?.uuid, f?.message.content], [{ kind: "human" }, "next", founder.uuid, "ship it"]);
  assert.deepEqual([a?.origin, a?.priority], [{ kind: "peer", from: "office:a-17", name: "Jane", fromMode: "prompting" }, "later"]);
  assert.deepEqual([o?.origin, o?.priority], [{ kind: "channel", server: "office" }, "later"]);
  await driver.end();
});

test("two deliveries keep the office's order: the second is not written until the first turn is over", async () => {
  const { fake, driver } = session({ onInput: (m, at) => (at.emit(state("running")), at.emit(replay(m))) });
  await driver.open();
  const first = say(AGENT, "first");
  const second = say(AGENT, "second");
  assert.equal(driver.deliver(first), true);
  assert.equal(driver.free, false);
  assert.equal(driver.deliver(second), false, "still the office's to deliver");
  await until(() => driver.state === "working");
  assert.equal(driver.deliver(second), false);
  fake.latest().emit(state("idle"));
  await until(() => driver.free);
  assert.equal(driver.deliver(second), true);
  await tick();
  assert.deepEqual(fake.latest().inputs.map((m) => m.message.content), ["first", "second"]);
  fake.latest().emit(state("idle"));
  await driver.end();
});

test("the founder's words steer into the running turn; an agent's wait for it to end", async () => {
  const { fake, driver } = session({ onInput: (m, at) => (m.priority === "later" ? (at.emit(state("running")), at.emit(replay(m))) : at.emit(replay(m))) });
  await driver.open();
  assert.equal(driver.deliver(say(AGENT, "do the thing")), true);
  await until(() => driver.state === "working");
  assert.equal(driver.deliver(say(AGENT, "and another")), false);
  const steer = say(FOUNDER, "use the other file");
  assert.equal(driver.deliver(steer), true);
  await tick();
  const written = fake.latest().inputs;
  assert.deepEqual(written.map((m) => [m.message.content, m.priority]), [["do the thing", "later"], ["use the other file", "next"]]);
  fake.latest().emit(state("idle"));
  await until(() => driver.free);
  await driver.end();
});

test("interrupt ends the turn: stopping, then idle; a permission it was waiting on is withdrawn and a late answer dropped", async () => {
  const { fake, driver, states, of } = session({
    onInput: (m, at) => (at.emit(state("running")), at.emit(replay(m))),
    onInterrupt: (at) => at.emit(state("idle")),
  });
  await driver.open();
  driver.deliver(say(FOUNDER, "run the tests"));
  await until(() => driver.state === "working");
  const asked = fake.latest().ask("Bash", { command: "npm test" });
  await until(() => driver.state === "needs-you");
  await driver.interrupt();
  assert.equal(driver.state, "idle");
  assert.equal(fake.latest().interrupts(), 1);
  assert.deepEqual(of("withdrawn").map((e) => e.requestId), [asked.requestId]);
  assert.equal((await asked.result).behavior, "deny");
  assert.equal(driver.answer(asked.requestId, { allow: true }), "unknown");
  assert.deepEqual(states(), ["idle", "working", "needs-you", "stopping", "idle"]);
  await driver.end();
});

test("an interrupt that does not land within its bound closes claude hard: the turn is cut, not waited on", async () => {
  const { fake, driver } = session({ onInput: (m, at) => (at.emit(state("running")), at.emit(replay(m))), interruptHangs: true }, { wedgeMs: 40 });
  await driver.open();
  driver.deliver(say(FOUNDER, "loop forever"));
  await until(() => driver.state === "working");
  const started = Date.now();
  await driver.interrupt();
  assert.ok(Date.now() - started < 1000);
  assert.equal(driver.state, "cut");
  assert.match(driver.why ?? "", /did not stop within 40 ms/);
  assert.equal(fake.latest().closes(), 1);
  assert.equal(driver.deliver(say(FOUNDER, "hello?")), false);
});

test("permissions: allow, deny with the person's note, allow for this session only with claude's suggested rules; one item per request", async () => {
  const { fake, driver, states, of } = session();
  await driver.open();
  const at = fake.latest();
  const a = at.ask("Bash", { command: "git push" }, { title: "Claude wants to run git push" });
  await until(() => of("permission").length === 1);
  const shown = of("permission")[0]?.request;
  assert.equal(shown?.toolName, "Bash");
  assert.equal(shown?.title, "Claude wants to run git push");
  assert.deepEqual(shown?.input, { command: "git push" });
  assert.equal(shown?.forSession, false);
  assert.equal(driver.state, "needs-you");
  assert.equal(driver.answer(a.requestId, { allow: true }), "answered");
  assert.deepEqual(await a.result, { behavior: "allow" });
  assert.equal(driver.answer(a.requestId, { allow: false }), "unknown", "a second answer is dropped");
  assert.equal(driver.state, "idle");

  const b = at.ask("Write", { file_path: "/w/x" });
  assert.equal(driver.answer(b.requestId, { allow: true, forSession: true }), "refused", "claude suggested no rules");
  assert.equal(driver.answer(b.requestId, { allow: false, note: "not that file" }), "answered");
  assert.deepEqual(await b.result, { behavior: "deny", message: "not that file" });
  const c = at.ask("Write", { file_path: "/w/y" });
  driver.answer(c.requestId, { allow: false });
  assert.deepEqual(await c.result, { behavior: "deny", message: DENIED_TEXT });

  const rules = [{ type: "addRules" as const, rules: [{ toolName: "Bash", ruleContent: "npm run build" }], behavior: "allow" as const, destination: "session" as const }];
  const d = at.ask("Bash", { command: "npm run build" }, { suggestions: rules });
  await until(() => of("permission").length === 4);
  assert.equal(of("permission")[3]?.request.forSession, true);
  driver.answer(d.requestId, { allow: true, forSession: true });
  assert.deepEqual(await d.result, { behavior: "allow", updatedPermissions: rules });

  // The same request asked again (a reattach redelivers it): still one item, one answer for both.
  const e1 = at.ask("Bash", { command: "make" }, { requestId: "req-e" });
  const e2 = at.ask("Bash", { command: "make" }, { requestId: "req-e" });
  await tick();
  assert.equal(of("permission").length, 5);
  driver.answer("req-e", { allow: true });
  assert.deepEqual([await e1.result, await e2.result], [{ behavior: "allow" }, { behavior: "allow" }]);
  const again = at.ask("Bash", { command: "make" }, { requestId: "req-e" });
  assert.deepEqual(await again.result, { behavior: "allow" });
  assert.equal(of("permission").length, 5, "an answered request asked again is answered the same, with no new item");
  assert.ok(states().includes("needs-you"));
  await driver.end();
});

test("a questionnaire is refused at once: nobody is asked, the turn goes on, and claude is told where to ask instead", async () => {
  const { fake, driver, states, of } = session();
  await driver.open();
  const questions = [{ question: "Which one?", header: "Which", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }], multiSelect: false }];
  const asked = fake.latest().ask("AskUserQuestion", { questions }, { requestId: "req-q" });
  const answer = await Promise.race([asked.result, tick().then(() => tick()).then(() => "still waiting")]);
  assert.deepEqual(answer, { behavior: "deny", message: QUESTION_TEXT });
  assert.equal(of("permission").length, 0, "no item for the founder");
  assert.ok(!states().includes("needs-you"), "the session never waits on it");
  assert.match(QUESTION_TEXT, /crew write to their lead/);
  // One that a claude started before this rule had already put to the founder leaves Needs you when it is asked again.
  assert.deepEqual(of("withdrawn").map((e) => [e.requestId, e.why]), [["req-q", QUESTION_WITHDRAWN]]);
  await driver.end();
});

test("a request claude cancels is withdrawn: the item goes and the session is back to what it was doing", async () => {
  const { fake, driver, of } = session({ onInput: (m, at) => (at.emit(state("running")), at.emit(replay(m))) });
  await driver.open();
  driver.deliver(say(AGENT, "work"));
  await until(() => driver.state === "working");
  const asked = fake.latest().ask("Bash", { command: "rm build" });
  await until(() => driver.state === "needs-you");
  asked.abort();
  await until(() => of("withdrawn").length === 1);
  assert.equal(driver.state, "working");
  assert.equal(driver.answer(asked.requestId, { allow: true }), "unknown");
  fake.latest().emit(state("idle"));
  await driver.end();
});

test("effort and model change live; an effort claude refuses keeps the one it had and says so", async () => {
  const { fake, driver } = session();
  await driver.open();
  assert.equal(await driver.setEffort("high"), true);
  assert.equal(await driver.setModel("claude-sonnet-5-5"), true);
  assert.deepEqual(fake.latest().flagSettings, [{ effortLevel: "high" }]);
  assert.deepEqual(fake.latest().models, ["claude-sonnet-5-5"]);
  await driver.end();

  const refusing = session({ refusesFlags: true });
  await refusing.driver.open();
  assert.equal(await refusing.driver.setEffort("max"), false);
  assert.match(refusing.of("note")[0]?.text ?? "", /effort max was not applied/);
  await refusing.driver.end();
  assert.equal(await refusing.driver.setEffort("low"), false, "an ended session changes nothing");
});

test("end is safe: no new tool call starts, a running call finishes, then the turn stops and claude exits on its own", async () => {
  const { fake, driver, states } = session({
    onInput: (m, at) => (at.emit(state("running")), at.emit(replay(m)), at.emit(toolUse("t1"))),
    onInterrupt: (at) => at.emit(state("idle")),
  });
  await driver.open();
  driver.deliver(say(AGENT, "build"));
  await until(() => driver.state === "working");
  const at = fake.latest();
  assert.deepEqual(await at.preToolUse("Bash"), [{}], "the gate lets calls through while the session runs");
  const asked = at.ask("Bash", { command: "npm publish" });
  await until(() => driver.state === "needs-you");
  const ending = driver.end();
  await until(() => driver.state === "stopping");
  assert.deepEqual(await asked.result, { behavior: "deny", message: ENDING_TEXT });
  const [decision] = (await at.preToolUse("Bash")) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }[];
  assert.equal(decision?.hookSpecificOutput?.permissionDecision, "deny");
  assert.equal(decision?.hookSpecificOutput?.permissionDecisionReason, ENDING_TEXT);
  await tick();
  assert.equal(at.interrupts(), 0, "the running call is waited for");
  assert.equal(at.inputEnded(), false);
  at.emit(toolResult("t1"));
  await ending;
  assert.equal(at.interrupts(), 1);
  assert.equal(at.inputEnded(), true);
  assert.equal(at.closes(), 0, "claude exited on its own");
  assert.equal(driver.state, "ended");
  assert.equal(driver.why, null);
  assert.deepEqual(states().slice(-2), ["stopping", "ended"]);
});

test("end closes a claude that does not exit once its input ends, after the grace", async () => {
  const { fake, driver } = session({ ignoresEndOfInput: true }, { graceMs: 40 });
  await driver.open();
  await driver.end();
  assert.equal(fake.latest().inputEnded(), true);
  assert.equal(fake.latest().closes(), 1);
  assert.equal(driver.state, "ended");
  assert.match(driver.why ?? "", /did not exit within 40 ms/);
});

test("a failure before claude initializes is an AgentStartingError and the session never started", async () => {
  const refused = session({ init: "fail" });
  await assert.rejects(refused.driver.open(), AgentStartingError);
  assert.equal(refused.driver.state, "ended");
  assert.equal(refused.driver.deliver(say(FOUNDER)), false);

  const exits = session({ init: "hang" });
  const opening = exits.driver.open();
  await tick();
  exits.fake.latest().fail(new Error("claude: command not found"));
  await assert.rejects(opening, (err: Error) => err instanceof AgentStartingError && /command not found/.test(err.message));
  assert.equal(exits.driver.state, "ended");

  const throws = new ClaudeDriver(crew(), () => {}, {
    query: () => {
      throw new Error("spawn EACCES");
    },
  });
  await assert.rejects(throws.open(), (err: Error) => err instanceof AgentStartingError && /EACCES/.test(err.message));
});

test("claude ending on its own cuts the session, with why", async () => {
  const crashed = session();
  await crashed.driver.open();
  crashed.fake.latest().fail(new Error("Claude Code process exited with code 1"));
  await until(() => crashed.driver.state === "cut");
  assert.match(crashed.driver.why ?? "", /exited with code 1/);
  assert.equal(crashed.driver.deliver(say(FOUNDER)), false);
  await crashed.driver.end();
  assert.equal(crashed.driver.state, "cut", "ending a cut session changes nothing");

  const gone = session();
  await gone.driver.open();
  gone.fake.latest().end();
  await until(() => gone.driver.state === "cut");
  assert.equal(gone.driver.why, "claude exited");
});

test("an account error blocks the session with its reason until the next delivery", async () => {
  const { fake, driver } = session({ onInput: (m, at) => (at.emit(state("running")), at.emit(replay(m)), at.emit(assistantError("authentication_failed")), at.emit(state("idle"))) });
  await driver.open();
  driver.deliver(say(FOUNDER, "hi"));
  await until(() => driver.state === "error");
  assert.equal(driver.why, "authentication_failed");
  assert.equal(driver.free, true, "the founder can try again once signed in");
  fake.latest().emit(state("running"));
  await until(() => driver.state === "working");
  fake.latest().emit(state("idle"));
  await until(() => driver.state === "error");
  driver.deliver(say(FOUNDER, "again"));
  assert.notEqual(driver.state, "error");
  await until(() => driver.state === "error");
  await driver.end();
});

test("a notice that needs no action is kept for the next turn and does not hold the session", async () => {
  const { fake, driver, of } = session(answering());
  await driver.open();
  const notice = say(OFFICE, "FYI: main moved", { shouldQuery: false });
  assert.equal(driver.deliver(notice), true);
  await tick();
  assert.equal(fake.latest().inputs[0]?.shouldQuery, false);
  assert.equal(driver.state, "idle");
  assert.equal(driver.free, true);
  assert.deepEqual(of("receipt").map((e) => e.uuid), [notice.uuid]);
  await driver.end();
});

test("claude's init reports its model and mode; a mode other than the one asked for is noted", async () => {
  const { fake, driver, of } = session();
  await driver.open();
  fake.latest().emit(init("claude-haiku-5-5", "default"));
  await until(() => of("init").length === 1);
  assert.deepEqual(of("init")[0], { type: "init", model: "claude-haiku-5-5", permissionMode: "default" });
  assert.match(of("note")[0]?.text ?? "", /runs in permission mode default; it was asked for auto/);
  await driver.end();
});

test("an office that joins a turn claude never said it runs, since it followed another without a pause, finds the session at work", async () => {
  const { fake, driver } = session(answering(), { reattach: true });
  await driver.open();
  assert.equal(driver.state, "idle");
  fake.latest().emit(init("claude-opus-5-6", "auto"));
  fake.latest().emit(replay({ ...fake.latest().inputs[0]!, type: "user", message: { role: "user", content: "the task" }, parent_tool_use_id: null, uuid: randomUUID() }));
  fake.latest().emit(toolUse("long", "Bash"));
  await until(() => driver.state === "working");
  assert.equal(driver.deliver(say(AGENT, "when you have time")), false, "an agent's message stays the office's until the turn ends");
  assert.equal(driver.steerable, true, "an urgent one can go in");
  fake.latest().emit(toolResult("long"));
  fake.latest().emit(result());
  await until(() => driver.state === "idle");
  assert.equal(driver.deliver(say(AGENT, "when you have time")), true);
  await driver.end();
});

test("a subagent's tool calls are its call's: end waits only for the top-level call", async () => {
  const { fake, driver, of } = session({
    onInput: (m, at) => (at.emit(state("running")), at.emit(replay(m)), at.emit(toolUse("task1", "Task")), at.emit(toolUse("inner", "Bash", "task1"))),
    onInterrupt: (at) => at.emit(state("idle")),
  });
  await driver.open();
  driver.deliver(say(AGENT, "research"));
  await until(() => of("message").length === 4);
  const ending = driver.end();
  await tick();
  assert.equal(fake.latest().interrupts(), 0);
  fake.latest().emit(toolResult("task1"));
  await ending;
  assert.equal(fake.latest().interrupts(), 1);
  assert.equal(driver.state, "ended");
});
