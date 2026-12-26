import { PATIENT_MS, WAIT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import { Deliveries } from "../integrations/pi/delivery.ts";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import type { DriverEvent } from "../src/server/sdk/driver.ts";
import { accountError, PI_SETTLED, PiDriver, type PiDriverOptions, piDeliveryText, type PiSessionSpec } from "../src/server/sdk/pi-driver.ts";
import { PiPeer } from "../src/server/sdk/pi-rpc.ts";
import { type PiScript, ScriptedPi } from "./scripted-pi.ts";

/** A regression here must fail, not leave the scripted Pi waiting on an answer for ever. */
const bounded = { timeout: PATIENT_MS };
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function until(check: () => boolean, what: string, ms = WAIT_MS): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function driver(script: PiScript = {}, spec: Partial<PiSessionSpec> = {}, options: PiDriverOptions = {}, pi = new ScriptedPi(script)) {
  const events: DriverEvent[] = [];
  const handled: string[] = [];
  const d = new PiDriver(
    { cwd: "/w", executable: "/person/bin/pi", env: { HOME: "/person", PATH: "/usr/bin" }, spawn: pi.spawn, ...spec },
    (event) => events.push(event),
    { wedgeMs: 200, settleMs: 50, graceMs: 200, openMs: 300, handled: (key) => handled.push(key), ...options },
  );
  const of = <T extends DriverEvent["type"]>(type: T) => events.filter((e): e is Extract<DriverEvent, { type: T }> => e.type === type);
  const receipts = () => of("receipt").map((e) => e.uuid);
  const say = (text: string, by: "founder" | "agent" | "office" = "agent", extra: { shouldQuery?: boolean } = {}) => {
    const uuid = randomUUID();
    const said = by === "founder" ? { by: "founder" as const } : by === "agent" ? { by: "agent" as const, agentId: "a1" } : { by: "office" as const, about: "delivery" as const };
    return { uuid, written: d.deliver({ uuid, text, said, ...extra }) };
  };
  return { d, pi, events, of, receipts, handled, say };
}

test("a session starts the person's own pi in RPC mode in its folder with the start's flags, and learns Pi's session and model from Pi", bounded, async () => {
  const o = driver({}, { args: ["--model", "openai-codex/gpt-6-luna:high", "--inbox-talk", "2"] });
  await o.d.open();
  assert.deepEqual(o.pi.spawns, [{ command: "/person/bin/pi", args: ["--mode", "rpc", "--model", "openai-codex/gpt-6-luna:high", "--inbox-talk", "2"], cwd: "/w", env: { HOME: "/person", PATH: "/usr/bin" } }]);
  assert.equal(o.pi.commands("get_state").length, 1);
  assert.deepEqual(o.of("thread"), [{ type: "thread", id: o.pi.sessionId, path: o.pi.sessionFile }]);
  assert.equal(o.d.session, o.pi.sessionId);
  assert.deepEqual(o.of("init"), [{ type: "init", model: "openai-codex/gpt-6-luna", permissionMode: "none" }]);
  assert.equal(o.d.state, "idle");
});

test("a session on Pi's own session file goes on with it; a file Pi does not have is refused before anything runs on", bounded, async () => {
  const file = "/person/.pi/agent/sessions/--w--/kept.jsonl";
  const o = driver({ sessions: [file] }, { session: file });
  await o.d.open();
  assert.deepEqual(o.pi.spawns[0]!.args, ["--mode", "rpc", "--session", file]);
  assert.deepEqual(o.of("thread"), [{ type: "thread", id: o.pi.sessionId, path: file }]);

  const gone = driver({ sessions: [] }, { session: "/person/.pi/agent/sessions/--w--/gone.jsonl" });
  await assert.rejects(gone.d.open(), (err: unknown) => err instanceof AgentStartingError && /pi exited with code 1/.test(err.message));
  assert.equal(gone.d.state, "ended");
});

test("a Pi that refuses get_state or never answers it does not start, and nothing is left running", bounded, async () => {
  for (const script of [{ state: "fail" }, { state: "hang" }] as PiScript[]) {
    const o = driver(script);
    await assert.rejects(o.d.open(), (err: unknown) => err instanceof AgentStartingError && /^Pi did not start: /.test(err.message));
    assert.equal(o.d.state, "ended");
    assert.equal(o.pi.process.killed, "SIGKILL", `${script.state}: nothing is left running`);
  }
});

test("a delivery is a prompt marked with its uuid, as the office's Pi extension marks one, and its receipt is Pi's user message carrying it, not Pi taking the command", bounded, async () => {
  const o = driver({ run: "held" });
  await o.d.open();
  const first = o.say("Look at the failing test.");
  assert.equal(first.written, true);
  assert.equal(o.d.state, "working");
  await until(() => o.receipts().length === 1, "the receipt");
  assert.deepEqual(o.receipts(), [first.uuid]);
  assert.deepEqual(o.pi.commands("prompt").map((m) => [m.message, m.streamingBehavior]), [[piDeliveryText(first.uuid, "Look at the failing test."), undefined]]);
  // The same words, the same mark: a session moved between a terminal and the office reads one convention.
  const terminal = new Deliveries("s", [], () => {}).attempt(first.uuid, "Look at the failing test.");
  assert.equal(o.pi.commands("prompt")[0]!.message, terminal);

  // A run goes on: an agent's message waits for the office's queue, and a notice that must not start a run stays with it.
  assert.equal(o.say("Also this.").written, false);
  assert.equal(o.say("FYI", "office", { shouldQuery: false }).written, false);
  assert.equal(o.d.free, false);

  o.pi.finish();
  await until(() => o.d.state === "idle", "idle");
  assert.deepEqual(o.handled, [PI_SETTLED]);
  assert.ok(o.of("conversation").length > 0, "an open conversation view reads again");
  assert.equal(o.d.free, true);
  // Free, still: a notice that must not start a run is never written, since Pi records nothing without running.
  assert.equal(o.say("FYI", "office", { shouldQuery: false }).written, false);
  assert.equal(o.pi.commands("prompt").length, 1);
  assert.equal(o.d.state, "idle");
});

test("the founder's words steer a running prompt, and their receipt comes when Pi takes them in at its next turn boundary", bounded, async () => {
  const o = driver({ run: "held" });
  await o.d.open();
  const first = o.say("Start.");
  await until(() => o.receipts().length === 1, "the first receipt");
  const steer = o.say("Stop that, do this instead.", "founder");
  assert.equal(steer.written, true);
  await until(() => o.pi.commands("prompt").length === 2, "the steer");
  assert.deepEqual(o.pi.commands("prompt")[1]!.streamingBehavior, "steer");
  await until(() => o.pi.steers.length === 1, "Pi holds the steer");
  await tick();
  assert.deepEqual(o.receipts(), [first.uuid], "Pi taking the command is not the receipt");
  o.pi.boundary();
  await until(() => o.receipts().length === 2, "the steer's receipt");
  assert.deepEqual(o.receipts(), [first.uuid, steer.uuid]);
});

test("a prompt that meets a run Pi began first waits in Pi's queue instead: the founder's as a steer, another's as a follow-up", bounded, async () => {
  for (const [by, behavior] of [["founder", "steer"], ["agent", "followUp"]] as const) {
    const o = driver({ run: "held" });
    await o.d.open();
    // Pi begins a run the office did not ask for (an extension's own message) before the prompt reaches it.
    o.pi.streaming = true;
    const sent = o.say("Now.", by);
    assert.equal(sent.written, true);
    await until(() => o.pi.commands("prompt").length === 2, `${by}: sent again`);
    assert.equal(o.d.state, "working", `${by}: Pi said a run goes on`);
    assert.deepEqual(o.pi.commands("prompt").map((m) => m.streamingBehavior), [undefined, behavior]);
    o.pi.emit({ type: "agent_start" });
    o.pi.finish();
    await until(() => o.receipts().includes(sent.uuid), `${by}: its receipt`);
  }
});

test("an extension's yes-or-no question waits on the founder with its own words; the answer reaches Pi, is kept, and a no's note steers the run", bounded, async () => {
  const o = driver({ run: "held" });
  await o.d.open();
  o.say("Clean up.");
  await until(() => o.d.state === "working", "working");
  const asked = o.pi.dialog("confirm", { title: "Allow dangerous command?", message: "rm -rf build" }, "dlg-1");
  await until(() => o.of("permission").length === 1, "the question");
  const request = o.of("permission")[0]!.request;
  assert.equal(request.requestId, "dialog/dlg-1");
  assert.deepEqual(request.action, { kind: "input", input: "Allow dangerous command?\n\nrm -rf build" });
  assert.equal(request.title, "Allow dangerous command?");
  assert.equal(request.forSession, false, "Pi has no 'for this session'");
  assert.equal(o.d.state, "needs-you");
  assert.equal(o.d.answer("dialog/dlg-1", { allow: false, note: "Not the build folder." }), "answered");
  const answer = await asked;
  assert.deepEqual({ id: answer.id, confirmed: answer.confirmed }, { id: "dlg-1", confirmed: false });
  await until(() => o.pi.commands("prompt").length === 2, "the note");
  assert.deepEqual([o.pi.commands("prompt")[1]!.message, o.pi.commands("prompt")[1]!.streamingBehavior], ["The person denied this: Not the build folder.", "steer"]);
  assert.equal(o.d.state, "working");
  assert.equal(o.d.answer("dialog/dlg-1", { allow: true }), "unknown", "a second answer changes nothing");

  const yes = o.pi.dialog("confirm", { title: "Push?", message: "" }, "dlg-2");
  await until(() => o.of("permission").length === 2, "the second question");
  assert.deepEqual(o.of("permission")[1]!.request.action, { kind: "input", input: "Push?" });
  o.d.answer("dialog/dlg-2", { allow: true });
  assert.equal((await yes).confirmed, true);
});

test("an extension's other questions are cancelled at once and its notices answered by nothing, so no run waits on them", bounded, async () => {
  const o = driver({ run: "held" });
  await o.d.open();
  for (const [method, fields] of [["select", { title: "Pick", options: ["a", "b"] }], ["input", { title: "Name?" }], ["editor", { title: "Edit", prefill: "x" }]] as const) {
    const answer = await o.pi.dialog(method, fields);
    assert.equal(answer.cancelled, true, method);
  }
  o.pi.emit({ type: "extension_ui_request", id: "n1", method: "notify", message: "careful", notifyType: "warning" });
  o.pi.emit({ type: "extension_ui_request", id: "n2", method: "setStatus", statusKey: "k", statusText: "busy" });
  await tick();
  await tick();
  assert.equal(o.of("permission").length, 0);
  assert.equal(o.pi.sent.filter((m) => m.type === "extension_ui_response").length, 3, "only the three questions were answered");
  assert.ok(o.of("note").some((n) => n.text === "pi: careful"));
});

test("a question with a time limit Pi answers itself when it runs out: the founder's item resolves itself", bounded, async () => {
  const o = driver({ run: "held" });
  await o.d.open();
  void o.pi.dialog("confirm", { title: "Quick?", message: "", timeout: 30 }, "dlg-t");
  await until(() => o.of("permission").length === 1, "the question");
  await until(() => o.of("withdrawn").length === 1, "withdrawn when its time runs out");
  assert.equal(o.of("withdrawn")[0]!.requestId, "dialog/dlg-t");
  assert.equal(o.d.answer("dialog/dlg-t", { allow: true }), "unknown");
  assert.equal(o.pi.sent.filter((m) => m.type === "extension_ui_response").length, 0, "Pi answered it, not the office");
});

test("interrupt aborts the run, cancels what waits on the founder, and resolves once Pi is idle; with nothing running it sends nothing", bounded, async () => {
  const o = driver({ run: "held" });
  await o.d.open();
  await o.d.interrupt();
  assert.equal(o.pi.commands("abort").length, 0, "nothing runs: nothing to abort");
  o.say("Go.");
  await until(() => o.d.state === "working", "working");
  const asked = o.pi.dialog("confirm", { title: "Sure?", message: "" }, "dlg-i");
  await until(() => o.d.state === "needs-you", "needs-you");
  await o.d.interrupt();
  assert.equal((await asked).cancelled, true);
  assert.deepEqual(o.of("withdrawn").map((e) => e.requestId), ["dialog/dlg-i"]);
  assert.equal(o.pi.commands("abort").length, 1);
  assert.equal(o.d.state, "idle");
});

test("an interrupt takes Pi's queue before it aborts and hands back the deliveries Pi had not taken in, so the office gives them again rather than Pi serving them late", bounded, async () => {
  const o = driver({ run: "held" });
  await o.d.open();
  const first = o.say("Go.");
  await until(() => o.receipts().length === 1, "the first receipt");
  const steer = o.say("And also the docs.", "founder");
  assert.equal(steer.written, true);
  await until(() => o.pi.steers.length === 1, "Pi holds the steer");
  await o.d.interrupt();
  await until(() => o.of("refused").length === 1, "the steer handed back");
  const types = o.pi.sent.map((m) => m.type);
  assert.ok(types.indexOf("clear_queue") < types.indexOf("abort"), "the queue is taken before the abort");
  assert.deepEqual(o.of("refused"), [{ type: "refused", uuid: steer.uuid, why: "the run was stopped before it took this in", later: true }]);
  assert.deepEqual(o.receipts(), [first.uuid], "no receipt for it");
  assert.deepEqual(o.pi.steers, [], "and Pi holds nothing to serve behind the next prompt");
  assert.equal(o.d.state, "idle");

  // A steer Pi took in is no longer its queue's: an interrupt then aborts and takes nothing.
  o.say("Again.");
  await until(() => o.d.state === "working", "working");
  const taken = o.say("Mind the tests.", "founder");
  await until(() => o.pi.steers.length === 1, "Pi holds the steer");
  o.pi.boundary();
  await until(() => o.receipts().includes(taken.uuid), "its receipt");
  await o.d.interrupt();
  assert.equal(o.pi.commands("clear_queue").length, 1);
  assert.equal(o.of("refused").length, 1);
});

test("a prompt Pi refuses before taking it in is handed back at once: its own sign-in check leaves the session blocked, a compaction under way leaves it for later", bounded, async () => {
  const signedOut = driver({ refusePrompt: 'Authentication failed for "openai-codex". Credentials may have expired or network is unavailable. Run \'/login openai-codex\' to re-authenticate.' });
  await signedOut.d.open();
  const sent = signedOut.say("Go.");
  await until(() => signedOut.of("refused").length === 1, "the refusal");
  assert.deepEqual(signedOut.of("refused").map((e) => [e.uuid, e.later]), [[sent.uuid, false]]);
  assert.match(signedOut.of("refused")[0]!.why, /^Authentication failed for "openai-codex"/, "Pi's own words, not the command's");
  assert.equal(signedOut.d.state, "error");
  assert.match(signedOut.d.why!, /Authentication failed/);

  const compacting = driver({ refusePrompt: "Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry." });
  await compacting.d.open();
  compacting.say("Go.");
  await until(() => compacting.of("refused").length === 1, "the refusal");
  assert.equal(compacting.of("refused")[0]!.later, true);
  assert.equal(compacting.d.state, "idle", "not the account's: only said");
});

test("the person's account is a sign-in or a spent allowance as Pi words them; a rate limit Pi retries, or a word that only contains one, is not", () => {
  for (const error of [
    "No API key found for openai-codex.",
    'Authentication failed for "anthropic". Credentials may have expired.',
    "401 Unauthorized: invalid token",
    "Codex API error (403): forbidden",
    '{"error":{"code":"invalid_api_key"}}',
    "429 You have hit your ChatGPT usage limit. Try again in 3 hours.",
    "You exceeded your current quota, please check your plan and billing details.",
  ]) assert.equal(accountError(error), true, error);
  for (const error of [
    "429 Too Many Requests: rate limit reached, retry after 2s",
    "The model returned an authoritative answer with malformed tool arguments",
    "Internal error during token generation",
    "529 Overloaded",
    "context_length_exceeded",
  ]) assert.equal(accountError(error), false, error);
});

test("a compaction that fails (Pi gives it no result, which its JSON line leaves out) on the person's account blocks the session; one that was aborted does not", bounded, async () => {
  const o = driver({ run: "held" });
  await o.d.open();
  o.say("Go.");
  await until(() => o.d.state === "working", "working");
  o.pi.emit({ type: "compaction_end", reason: "threshold", aborted: true, willRetry: false });
  o.pi.emit({ type: "compaction_end", reason: "overflow", aborted: false, willRetry: false, errorMessage: "Context overflow recovery failed: insufficient_quota" });
  o.pi.finish();
  await until(() => o.d.state === "error", "blocked");
  assert.match(o.d.why!, /insufficient_quota/);
});

test("a Pi whose abort never lands within the bound is closed hard and the session cut", bounded, async () => {
  const o = driver({ run: "held", abortHangs: true });
  await o.d.open();
  o.say("Go.");
  await until(() => o.d.state === "working", "working");
  await o.d.interrupt();
  assert.equal(o.d.state, "cut");
  assert.match(o.d.why!, /did not stop within 200 ms of an interrupt/);
  assert.equal(o.pi.process.killed, "SIGKILL");
});

test("end answers no to what waits, lets running tool calls finish, aborts, closes Pi's input and ends; a Pi that will not exit is closed hard", bounded, async () => {
  const o = driver({ run: "held" }, {}, { settleMs: 2000 });
  await o.d.open();
  o.say("Go.");
  await until(() => o.d.state === "working", "working");
  o.pi.toolStart("call-1");
  const asked = o.pi.dialog("confirm", { title: "Sure?", message: "" }, "dlg-e");
  await until(() => o.d.state === "needs-you", "needs-you");
  const ended = o.d.end();
  assert.equal((await asked).confirmed, false);
  await tick();
  assert.equal(o.pi.commands("abort").length, 0, "the running tool call is let finish first");
  o.pi.toolEnd("call-1");
  await ended;
  assert.equal(o.pi.commands("abort").length, 1);
  assert.equal(o.d.state, "ended");
  assert.equal(o.d.why, null);
  assert.equal(o.pi.process.killed, null, "it exited on its own");

  const stubborn = driver({ ignoresEndOfInput: true });
  await stubborn.d.open();
  await stubborn.d.end();
  assert.equal(stubborn.d.state, "ended");
  assert.equal(stubborn.pi.process.killed, "SIGKILL");
  assert.match(stubborn.d.why!, /did not exit within 200 ms/);
});

test("a run that ends on the person's account (a usage limit) leaves the session blocked until the next delivery; another error is only said; a Pi that exits cuts it", bounded, async () => {
  const o = driver({ run: "held" });
  await o.d.open();
  o.say("Go.");
  await until(() => o.d.state === "working", "working");
  o.pi.finish("429 You have hit your ChatGPT usage limit. Try again later.");
  await until(() => o.d.state === "error", "blocked");
  assert.match(o.d.why!, /usage limit/);
  assert.equal(o.d.free, true, "the next delivery may still go");
  o.say("Try again.");
  assert.equal(o.d.state, "working");
  o.pi.finish("The model returned malformed tool arguments");
  await until(() => o.d.state === "idle", "idle after a plain failure");
  assert.ok(o.of("note").some((n) => /a run failed: The model returned malformed tool arguments/.test(n.text)));

  o.pi.crash(1);
  await until(() => o.d.state === "cut", "cut");
  assert.equal(o.d.why, "pi exited with code 1");
});

test("a reattach joins the Pi that runs: it asks where it is, takes the replayed lines (a receipt, an open question), and an interrupt aborts the run", bounded, async () => {
  const pi = new ScriptedPi({ run: "held" });
  const first = driver({}, {}, {}, pi);
  await first.d.open();
  const sent = first.say("Go.");
  await until(() => first.receipts().length === 1, "the first office's receipt");
  void pi.dialog("confirm", { title: "Sure?", message: "" }, "dlg-r");
  await until(() => first.of("permission").length === 1, "asked of the first office");

  // The office restarts: nothing it read was acknowledged, so the keeper replays it all.
  const second = driver({}, { spawn: pi.reattach("unhandled") }, { reattach: true }, pi);
  const later = second.d;
  await later.open();
  assert.equal(pi.commands("get_state").length, 2, "asked where it is");
  assert.equal(pi.commands("prompt").length, 1, "nothing was started again");
  assert.ok(second.receipts().includes(sent.uuid), "the receipt read from the replay");
  assert.deepEqual(second.of("permission").map((e) => e.request.requestId), ["dialog/dlg-r"], "the open question asked again");
  assert.equal(later.state, "needs-you");
  await later.interrupt();
  assert.equal(pi.commands("abort").length, 1);
  assert.equal(later.state, "idle");
  assert.deepEqual(second.handled, [PI_SETTLED], "the settled run's line acknowledged");
});

test("a reattach with nothing replayed (every line was acknowledged) learns from Pi that its run goes on, so the session is working and an interrupt aborts it", bounded, async () => {
  const pi = new ScriptedPi({ run: "held" });
  const first = driver({}, {}, {}, pi);
  await first.d.open();
  first.say("Go.");
  await until(() => first.receipts().length === 1, "the receipt");
  const second = driver({}, { spawn: pi.reattach([]) }, { reattach: true }, pi);
  await second.d.open();
  assert.equal(second.d.state, "working");
  assert.equal(second.d.free, false);
  await second.d.interrupt();
  assert.equal(pi.commands("abort").length, 1);
  assert.equal(second.d.state, "idle");
});

test("a question answered before the office restarted is answered again from what was kept, never asked of the founder twice", bounded, async () => {
  const pi = new ScriptedPi({ run: "held" });
  const kept = new Map<string, boolean>();
  const first = driver({}, {}, { answers: kept }, pi);
  await first.d.open();
  first.say("Go.");
  const asked = pi.dialog("confirm", { title: "Sure?", message: "" }, "dlg-k");
  await until(() => first.of("permission").length === 1, "asked");
  first.d.answer("dialog/dlg-k", { allow: true });
  await asked;
  // The answer's line was never acknowledged: the keeper replays the question to a later office.
  const events: DriverEvent[] = [];
  const later = new PiDriver({ cwd: "/w", executable: "/person/bin/pi", env: {}, spawn: pi.reattach("unhandled") }, (e) => events.push(e), { openMs: 300, reattach: true, answers: kept });
  await later.open();
  await until(() => pi.sent.filter((m) => m.type === "extension_ui_response").length === 2, "answered again");
  assert.deepEqual(pi.sent.filter((m) => m.type === "extension_ui_response").map((m) => m.confirmed), [true, true]);
  assert.equal(events.filter((e) => e.type === "permission").length, 0, "not asked again");
});

test("lines the keeper dropped leave the session working until a run settles", bounded, async () => {
  const o = driver({ run: "held" });
  await o.d.open();
  o.d.gap(41);
  assert.equal(o.d.state, "working");
  assert.deepEqual(o.of("gap"), [{ type: "gap", through: 41 }]);
  o.pi.emit({ type: "agent_settled" });
  await until(() => o.d.state === "idle", "idle");
});

test("Pi's lines are split on LF only (a U+2028 inside a string is text), a response to no command of ours is nobody's, and a refusal fails the command", bounded, async () => {
  const out = new PassThrough();
  const written: string[] = [];
  const stdin = new Writable({ write(chunk, _e, done) { written.push(String(chunk)); done(); } });
  const events: { type: string }[] = [];
  const junk: string[] = [];
  const peer = new PiPeer(stdin, out, { event: (e) => events.push(e), dialog: () => {}, junk: (l) => junk.push(l) });
  out.write(`${JSON.stringify({ type: "message_update", text: "a b" })}\n`);
  out.write(`${JSON.stringify({ id: "someone-else-1", type: "response", command: "prompt", success: true })}\n`);
  out.write(`${JSON.stringify({ type: "response", command: "parse", success: false, error: "Failed to parse command" })}\n`);
  const refused = peer.send("set_model", { provider: "x", modelId: "y" });
  const id = JSON.parse(written[0]!).id as string;
  out.write(`${JSON.stringify({ id, type: "response", command: "set_model", success: false, error: "Model not found: x/y" })}\n`);
  await assert.rejects(refused, /set_model: Model not found: x\/y/);
  await tick();
  assert.deepEqual(events, [{ type: "message_update", text: "a b" }]);
  assert.equal(junk.length, 1, "Pi's parse error, which names no command, is said");
  peer.close("gone");
  await assert.rejects(peer.send("get_state"), /get_state: gone/);
});
