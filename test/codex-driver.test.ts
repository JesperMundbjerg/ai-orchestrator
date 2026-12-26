import { PATIENT_MS, WAIT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import { changeDiff, CodexDriver, type CodexDriverOptions, type CodexSessionSpec, codexTurnKey } from "../src/server/sdk/codex-driver.ts";
import type { CodexDecision } from "../src/server/sdk/codex-protocol.ts";
import { NOT_TAKEN, RpcPeer } from "../src/server/sdk/codex-rpc.ts";
import type { DriverEvent } from "../src/server/sdk/driver.ts";
import { commandAsk, type CodexScript, ScriptedAppServer } from "./scripted-codex.ts";

/** A regression here must fail, not leave the scripted server waiting on an answer for ever. */
const bounded = { timeout: PATIENT_MS };
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function until(check: () => boolean, what: string, ms = WAIT_MS): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function driver(script: CodexScript = {}, spec: Partial<CodexSessionSpec> = {}, options: CodexDriverOptions = {}, server = new ScriptedAppServer(script)) {
  const events: DriverEvent[] = [];
  const handled: string[] = [];
  const d = new CodexDriver(
    { cwd: "/w", executable: "/person/bin/codex", env: { HOME: "/person", PATH: "/usr/bin" }, spawn: server.spawn, ...spec },
    (event) => events.push(event),
    { wedgeMs: 200, settleMs: 50, graceMs: 200, openMs: 300, handled: (key) => handled.push(key), ...options },
  );
  const of = <T extends DriverEvent["type"]>(type: T) => events.filter((e): e is Extract<DriverEvent, { type: T }> => e.type === type);
  const states = () => of("state").map((e) => e.state);
  const say = (text: string, by: "founder" | "agent" | "office" = "agent") => {
    const uuid = randomUUID();
    const said = by === "founder" ? { by: "founder" as const } : by === "agent" ? { by: "agent" as const, agentId: "a1" } : { by: "office" as const, about: "delivery" as const };
    return { uuid, written: d.deliver({ uuid, text, said }) };
  };
  return { d, server, events, of, states, handled, say };
}

test("a session opens the person's own codex app-server in its folder, as a client without experimental API, on a new thread with the start's model, effort, instructions and config", bounded, async () => {
  const o = driver({}, { model: "gpt-5.5-codex", effort: "high", developerInstructions: "You are crew.", config: { "mcp_servers.office.command": "inbox" } });
  await o.d.open();
  assert.deepEqual(o.server.spawns, [{ command: "/person/bin/codex", args: ["app-server"], cwd: "/w", env: { HOME: "/person", PATH: "/usr/bin" } }]);
  const [init] = o.server.requests("initialize");
  assert.deepEqual(init!.params, { clientInfo: { name: "review_inbox", title: "Review Inbox", version: "0" }, capabilities: { experimentalApi: false, requestAttestation: false } });
  assert.ok(o.server.sent.some((m) => m.method === "initialized" && m.id === undefined), "initialized is a notification");
  const [start] = o.server.requests("thread/start");
  assert.deepEqual(start!.params, { cwd: "/w", model: "gpt-5.5-codex", developerInstructions: "You are crew.", config: { "mcp_servers.office.command": "inbox", model_reasoning_effort: "high" } });
  assert.deepEqual(o.of("thread"), [{ type: "thread", id: o.server.threadId, path: `/codex-home/sessions/rollout-${o.server.threadId}.jsonl` }]);
  assert.equal(o.d.thread, o.server.threadId);
  assert.deepEqual(o.of("init"), [{ type: "init", model: "gpt-5.5-codex", permissionMode: "on-request" }]);
  assert.equal(o.d.state, "idle");
  // Never the person's approval policy or sandbox: their own config.toml decides, as in a terminal.
  assert.ok(!("approvalPolicy" in start!.params!) && !("sandbox" in start!.params!));
});

test("a session on Codex's own thread resumes it; a thread Codex has no rollout of is refused before anything runs on", bounded, async () => {
  const known = randomUUID();
  const o = driver({ threads: [known] }, { threadId: known });
  await o.d.open();
  assert.deepEqual(o.server.requests("thread/resume").map((m) => m.params), [{ threadId: known, excludeTurns: true, cwd: "/w" }]);
  assert.equal(o.server.requests("thread/start").length, 0);
  assert.equal(o.d.thread, known);

  const gone = driver({ threads: [] }, { threadId: randomUUID() });
  await assert.rejects(gone.d.open(), (err: unknown) => err instanceof AgentStartingError && /no rollout found/.test(err.message));
  assert.equal(gone.d.state, "ended");
  assert.equal(gone.server.process.killed, "SIGKILL", "nothing is left running");
});

test("an app-server that refuses initialize, never answers it, or exits first does not start, and nothing is left running", bounded, async () => {
  for (const script of [{ init: "fail" }, { init: "hang" }] as CodexScript[]) {
    const o = driver(script);
    await assert.rejects(o.d.open(), AgentStartingError);
    assert.equal(o.d.state, "ended");
    assert.equal(o.server.process.killed, "SIGKILL");
  }
  const server = new ScriptedAppServer({ init: "hang" });
  const o = driver({}, {}, {}, server);
  const opening = o.d.open();
  await tick();
  server.crash(127);
  await assert.rejects(opening, /Codex did not start: codex app-server exited with code 127/);
  assert.equal(o.d.state, "ended");
});

test("a delivery is one turn with the delivery's uuid as Codex's client id; its receipt comes once; the session works until the turn ends, which the keeper may then drop", bounded, async () => {
  const o = driver({ turn: "held" });
  await o.d.open();
  const first = o.say("Grind the lens.");
  assert.equal(first.written, true);
  assert.equal(o.d.state, "working");
  await until(() => o.of("receipt").length > 0, "the receipt");
  const [turn] = o.server.requests("turn/start");
  assert.deepEqual(turn!.params, { threadId: o.server.threadId, input: [{ type: "text", text: "Grind the lens.", text_elements: [] }], clientUserMessageId: first.uuid });
  await tick();
  assert.deepEqual(o.of("receipt").map((e) => e.uuid), [first.uuid], "the answer and Codex's echo of the message are one receipt");

  // Busy: the next message waits with the office.
  assert.equal(o.say("And polish it.").written, false);
  assert.equal(o.server.requests("turn/start").length, 1);

  o.server.completeTurn();
  await until(() => o.d.state === "idle", "idle");
  assert.deepEqual(o.handled, [codexTurnKey("turn-1")]);
  assert.ok(o.of("conversation").length > 0, "the conversation view hears of it");
  assert.equal(o.say("And polish it.").written, true);
});

test("the founder's words steer a running turn on its own id; a steer that finds the turn over starts the next turn with them", bounded, async () => {
  const o = driver({ turn: "held" });
  await o.d.open();
  o.say("Grind the lens.");
  await until(() => o.server.turnId === "turn-1" && o.of("receipt").length === 1, "the turn");
  const steer = o.say("Use the finer grit.", "founder");
  assert.equal(steer.written, true);
  await until(() => o.of("receipt").length === 2, "the steer's receipt");
  assert.deepEqual(o.server.requests("turn/steer")[0]!.params, { threadId: o.server.threadId, input: [{ type: "text", text: "Use the finer grit.", text_elements: [] }], expectedTurnId: "turn-1", clientUserMessageId: steer.uuid });
  assert.equal(o.of("receipt")[1]!.uuid, steer.uuid);

  const late = driver({ turn: "held", refusesSteer: true });
  await late.d.open();
  late.say("Grind the lens.");
  await until(() => late.server.turnId === "turn-1", "the turn");
  const words = late.say("Stop and report.", "founder");
  late.server.completeTurn();
  await until(() => late.server.requests("turn/start").length === 2, "the next turn");
  assert.equal(late.server.requests("turn/start")[1]!.params!.clientUserMessageId, words.uuid);
});

test("Codex's approval asks become permission requests with the command or the change; the founder's answer is Codex's decision; a deny's note reaches the turn", bounded, async () => {
  const o = driver({ turn: "held" });
  await o.d.open();
  o.say("Fetch the deps.");
  await until(() => o.server.turnId !== null, "the turn");
  o.server.notify("item/started", { threadId: o.server.threadId, turnId: o.server.turnId, item: { type: "commandExecution", id: "call-1", command: "npm ci", cwd: "/w", status: "inProgress" } });
  const decided = o.server.ask("item/commandExecution/requestApproval", commandAsk(o.server, "call-1", "npm ci"));
  await until(() => o.of("permission").length === 1, "the ask");
  const request = o.of("permission")[0]!.request;
  assert.deepEqual([request.requestId, request.toolName, request.forSession, request.action], [`${o.server.turnId}/call-1`, "command", true, { kind: "command", command: "npm ci", description: "needs the network", cwd: "/w" }]);
  assert.equal(o.d.state, "needs-you");
  assert.equal(o.d.answer(request.requestId, { allow: true }), "answered");
  assert.deepEqual((await decided).result, { decision: "accept" });
  assert.equal(o.d.answer(request.requestId, { allow: true }), "unknown", "a second answer changes nothing");
  assert.equal(o.d.state, "working");

  // A file change shows Codex's own diff, by its path in the session's folder.
  o.server.notify("item/started", { threadId: o.server.threadId, turnId: o.server.turnId, item: { type: "fileChange", id: "patch-1", status: "inProgress", changes: [{ path: "/w/src/lens.ts", kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-a\n+b\n" }] } });
  const patched = o.server.ask("item/fileChange/requestApproval", { threadId: o.server.threadId, turnId: o.server.turnId, itemId: "patch-1", startedAtMs: 0, reason: null, grantRoot: null });
  await until(() => o.of("permission").length === 2, "the change");
  const change = o.of("permission")[1]!.request;
  assert.deepEqual(change.action, { kind: "edit", path: "src/lens.ts", diff: "src/lens.ts\n@@ -1 +1 @@\n-a\n+b\n", truncated: false, note: null });
  o.d.answer(change.requestId, { allow: true, forSession: true });
  assert.deepEqual((await patched).result, { decision: "acceptForSession" });

  const denied = o.server.ask("item/commandExecution/requestApproval", commandAsk(o.server, "call-2", "rm -rf build"));
  await until(() => o.of("permission").length === 3, "the third ask");
  o.d.answer(o.of("permission")[2]!.request.requestId, { allow: false, note: "Keep the build folder." });
  assert.deepEqual((await denied).result, { decision: "decline" });
  await until(() => o.server.requests("turn/steer").length === 1, "the note");
  assert.deepEqual(o.server.requests("turn/steer")[0]!.params!.input, [{ type: "text", text: "The person denied this: Keep the build folder.", text_elements: [] }]);
});

test("an ask Codex resolves itself, or one its turn ends on, is withdrawn; anything else Codex asks (its tokens, a question, a form) is refused at once", bounded, async () => {
  const o = driver({ turn: "held" });
  await o.d.open();
  o.say("Go.");
  await until(() => o.server.turnId !== null, "the turn");
  void o.server.ask("item/commandExecution/requestApproval", commandAsk(o.server, "call-1", "ls"), 41);
  await until(() => o.of("permission").length === 1, "the ask");
  o.server.notify("serverRequest/resolved", { threadId: o.server.threadId, requestId: 41 });
  await until(() => o.of("withdrawn").length === 1, "withdrawn");
  assert.equal(o.d.state, "working");

  void o.server.ask("item/commandExecution/requestApproval", commandAsk(o.server, "call-2", "ls"));
  await until(() => o.of("permission").length === 2, "the second ask");
  o.server.completeTurn("interrupted");
  await until(() => o.of("withdrawn").length === 2, "withdrawn with its turn");
  assert.equal(o.d.state, "idle");

  for (const method of ["account/chatgptAuthTokens/refresh", "item/tool/requestUserInput", "mcpServer/elicitation/request", "item/permissions/requestApproval"]) {
    const answer = await o.server.ask(method, { threadId: o.server.threadId });
    assert.equal(answer.error?.code, NOT_TAKEN, method);
  }
  assert.equal(o.of("permission").length, 2, "none of them is a permission request");
});

test("an ask Codex makes again (a reattach replays it) gets the answer the founder gave, never a second request; a new app-server's request ids never match an old answer", bounded, async () => {
  const answers = new Map<string, CodexDecision>();
  const o = driver({ turn: "held" }, {}, { answers });
  await o.d.open();
  o.say("Go.");
  await until(() => o.server.turnId !== null, "the turn");
  const params = commandAsk(o.server, "call-1", "npm test");
  void o.server.ask("item/commandExecution/requestApproval", params, 0);
  await until(() => o.of("permission").length === 1, "the ask");
  o.d.answer(o.of("permission")[0]!.request.requestId, { allow: true });
  const again = await o.server.ask("item/commandExecution/requestApproval", params, 7);
  assert.deepEqual(again.result, { decision: "accept" });
  assert.equal(o.of("permission").length, 1);

  // The same JSON-RPC id 0 from another turn's item is a new ask.
  void o.server.ask("item/commandExecution/requestApproval", { ...params, itemId: "call-9" }, 0);
  await until(() => o.of("permission").length === 2, "a new ask");
});

test("an interrupt names the running turn, cancels and withdraws what waits on the founder, and resolves when the turn ends; one asked before the turn had an id is sent when it begins", bounded, async () => {
  const o = driver({ turn: "held" });
  await o.d.open();
  o.say("Go.");
  await until(() => o.server.turnId !== null, "the turn");
  const asked = o.server.ask("item/commandExecution/requestApproval", commandAsk(o.server, "call-1", "ls"));
  await until(() => o.of("permission").length === 1, "the ask");
  await o.d.interrupt();
  assert.deepEqual(o.server.requests("turn/interrupt").map((m) => m.params), [{ threadId: o.server.threadId, turnId: "turn-1" }]);
  assert.deepEqual((await asked).result, { decision: "cancel" });
  assert.equal(o.of("withdrawn").length, 1);
  assert.equal(o.d.state, "idle");
  assert.ok(o.states().includes("stopping"));

  // Asked between the turn request and its start.
  const early = driver({ turn: "held" });
  await early.d.open();
  early.say("Go.");
  const stopping = early.d.interrupt();
  await stopping;
  assert.deepEqual(early.server.requests("turn/interrupt").map((m) => m.params!.turnId), ["turn-1"]);
  assert.equal(early.d.state, "idle");
});

test("a turn that does not stop within its bound cuts the session: the app-server is closed hard", bounded, async () => {
  const o = driver({ turn: "held", interruptHangs: true });
  await o.d.open();
  o.say("Go.");
  await until(() => o.server.turnId !== null, "the turn");
  await o.d.interrupt();
  assert.equal(o.d.state, "cut");
  assert.match(o.d.why ?? "", /did not stop within 200 ms/);
  assert.equal(o.server.process.killed, "SIGKILL");
});

test("ending declines what waits, lets running calls settle, interrupts the turn, closes the app-server's input and it exits: ended with no reason; one that keeps running is closed hard", bounded, async () => {
  const o = driver({ turn: "held" });
  await o.d.open();
  o.say("Go.");
  await until(() => o.server.turnId !== null, "the turn");
  o.server.notify("item/started", { threadId: o.server.threadId, turnId: o.server.turnId, item: { type: "commandExecution", id: "call-1", command: "make", cwd: "/w", status: "inProgress" } });
  const asked = o.server.ask("item/commandExecution/requestApproval", commandAsk(o.server, "call-2", "rm x"));
  await until(() => o.of("permission").length === 1, "the ask");
  await o.d.end();
  assert.deepEqual((await asked).result, { decision: "decline" });
  assert.equal(o.server.requests("turn/interrupt").length, 1, "the call did not settle within settleMs, so the turn was interrupted");
  assert.equal(o.d.state, "ended");
  assert.equal(o.d.why, null);
  assert.equal(o.server.process.killed, null, "it exited on its own");

  const stubborn = driver({ ignoresEndOfInput: true });
  await stubborn.d.open();
  await stubborn.d.end();
  assert.equal(stubborn.d.state, "ended");
  assert.match(stubborn.d.why ?? "", /did not exit within 200 ms/);
  assert.equal(stubborn.server.process.killed, "SIGKILL");
});

test("a turn Codex fails on the person's account blocks the session with Codex's words until the next delivery; an app-server that exits while open cuts it", bounded, async () => {
  const o = driver({ turn: "held" });
  await o.d.open();
  o.say("Go.");
  await until(() => o.server.turnId !== null, "the turn");
  o.server.completeTurn("failed", { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded", additionalDetails: null });
  await until(() => o.d.state === "error", "blocked");
  assert.equal(o.d.why, "You've hit your usage limit.");
  assert.equal(o.d.free, true, "the next delivery may try again");
  o.say("Try again.");
  assert.equal(o.d.state, "working");

  o.server.crash(9);
  await until(() => o.d.state === "cut", "cut");
  assert.equal(o.d.why, "codex app-server exited with code 9");
});

test("a later office reattaches to the app-server that runs: no second initialize, the thread rejoined by its id, a running turn shown working, and what no office handled taken as it is replayed", bounded, async () => {
  const server = new ScriptedAppServer({ turn: "held" });
  const first = driver({}, {}, {}, server);
  await first.d.open();
  const delivery = first.say("Go.");
  await until(() => server.turnId !== null, "the turn");
  const threadId = server.threadId!;
  void server.ask("item/commandExecution/requestApproval", commandAsk(server, "call-1", "npm test"), 3);
  await until(() => first.of("permission").length === 1, "the ask");
  // The office goes; its answer to the ask never came. A later office attaches through the keeper.
  const second = driver({}, { threadId, spawn: server.reattach("unhandled") }, { reattach: true }, server);
  const before = server.sent.length;
  await second.d.open();
  const sent = server.sent.slice(before);
  assert.deepEqual(sent.map((m) => m.method), ["thread/resume"]);
  assert.deepEqual(sent[0]!.params, { threadId });
  assert.equal(second.d.state, "needs-you", "the ask still waits, re-asked from the replay");
  assert.equal(second.of("permission")[0]!.request.requestId, first.of("permission")[0]!.request.requestId, "the same item");
  assert.deepEqual(second.of("receipt").map((e) => e.uuid), [delivery.uuid], "the replayed echo is the delivery's receipt");

  second.d.answer(second.of("permission")[0]!.request.requestId, { allow: true });
  assert.equal(second.d.state, "working");
  await second.d.interrupt();
  assert.deepEqual(server.requests("turn/interrupt").map((m) => m.params!.turnId), ["turn-1"], "the running turn is known by its id");
  assert.equal(second.d.state, "idle");

  const lost = driver({}, { threadId: null, spawn: server.reattach([]) }, { reattach: true }, server);
  await assert.rejects(lost.d.open(), /no thread to rejoin/);
});

test("a reattach with nothing replayed (every line was acknowledged) learns the running turn from Codex's answer, so an interrupt still names it", bounded, async () => {
  const server = new ScriptedAppServer({ turn: "held" });
  const first = driver({}, {}, {}, server);
  await first.d.open();
  first.say("Go.");
  await until(() => server.turnId !== null, "the turn");
  const second = driver({}, { threadId: server.threadId, spawn: server.reattach([]) }, { reattach: true }, server);
  await second.d.open();
  assert.equal(second.d.state, "working");
  await second.d.interrupt();
  assert.deepEqual(server.requests("turn/interrupt").map((m) => m.params!.turnId), ["turn-1"]);
  assert.equal(second.d.state, "idle");
});

test("lines the keeper dropped leave the session working until a turn ends", bounded, async () => {
  const o = driver({ turn: "held" });
  await o.d.open();
  o.d.gap(12);
  assert.equal(o.d.state, "working");
  assert.deepEqual(o.of("gap"), [{ type: "gap", through: 12 }]);
  o.server.turnId = "turn-0";
  o.server.completeTurn();
  await until(() => o.d.state === "idle", "idle");
});

test("the line peer takes messages split across chunks, ignores answers to ids it never sent, reports lines that are not messages, and fails what waits when closed", bounded, async () => {
  const stdout = new PassThrough();
  const written: string[] = [];
  const stdin = new Writable({ write(chunk, _e, done) { written.push(String(chunk)); done(); } });
  const notes: string[] = [];
  const junk: string[] = [];
  const peer = new RpcPeer(stdin, stdout, { notification: (m) => notes.push(m), request: () => {}, junk: (l) => junk.push(l) });
  const answered = peer.request<{ ok: boolean }>("thread/read", { threadId: "t" });
  const id = (JSON.parse(written[0]!) as { id: string }).id;
  assert.match(id, /^[0-9a-f]{8}-1$/);
  assert.ok(!("jsonrpc" in JSON.parse(written[0]!)));
  stdout.write('{"id":"00000000-1","result":{"ok":false}}\n{"method":"turn/sta');
  stdout.write(`rted","params":{}}\nnot json\n{"id":"${id}","result":{"ok":true}}\n`);
  assert.deepEqual(await answered, { ok: true });
  assert.deepEqual(notes, ["turn/started"]);
  assert.deepEqual(junk, ["not json"]);
  const waiting = peer.request("turn/start", {});
  peer.close("codex exited");
  await assert.rejects(waiting, /turn\/start: codex exited/);
});

test("a change across files shows them all, each by its kind, and a diff past the limit is cut", bounded, () => {
  const changes = [
    { path: "/w/a.ts", kind: { type: "add" as const }, diff: "+x\n" },
    { path: "/elsewhere/b.ts", kind: { type: "delete" as const }, diff: "-y\n" },
    { path: "/w/c.ts", kind: { type: "update" as const, move_path: "/w/d.ts" }, diff: "z".repeat(250_000) },
  ];
  const shown = changeDiff(changes, "/w");
  assert.equal(shown.path, "3 files");
  assert.ok(shown.diff.startsWith("new file a.ts\n+x\n\ndeleted /elsewhere/b.ts\n-y\n\nc.ts → d.ts\n"));
  assert.equal(shown.truncated, true);
  assert.equal(shown.diff.length, 200_000);
});
