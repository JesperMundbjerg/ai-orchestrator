#!/usr/bin/env node
// A stand-in for the `claude` CLI that the Agent SDK drives over stream-json, for tests: no model, no network. It speaks
// the control protocol the SDK uses (initialize, interrupt, can_use_tool and their responses), replays each user message
// with its uuid, emits session state events, and writes a transcript where claude does
// (<HOME>/.claude/projects/<encoded cwd>/<session id>.jsonl). A user message's text says what the turn does:
//   ask <tool>        ask the host's canUseTool, then end the turn with what it answered
//   slow <ms>         a turn that runs this long (an interrupt ends it early)
//   burst <n> <bytes> n assistant lines of about that size
//   askburst <n> <bytes>  after 300 ms ask for Bash, then n such lines while the ask waits (a subagent's output would)
//   crash <code>      exit at once with that code
//   run <command>     ask for Bash with that command; allowed, record the call and its result, as claude does
//   shell <command>   run it for real in a shell of its own process group, as claude's Bash does, and end the turn with it
//   edit              ask for an Edit of notes.md in its folder; allowed, make it and record the call
//   background <ms> [ask]  end the turn, and that much later, idle, begin one nobody sent, as claude does when a command it
//                     left in the background ends; with ask, that turn asks for Bash first
//   calls <n> <ms>    n calls, that long apart, each only once the host's PreToolUse hooks have answered; says what became of each
//   limit <seconds>   refused mid-turn on the usage limit, which resets then
//   anything else     echoed back
// A message the office delivered starts with its header (`[office · …]` or `<office …>`): the verb is the first word after it.
// With $FAKE_CLAUDE_READS_AT_END a message written into a running turn is read when the turn's work ends, as claude reads one
// when its tool calls have ended: recorded as an attachment that names it, and not replayed (whether claude does is not known).
// It logs what it reads and writes to $FAKE_CLAUDE_LOG (JSON lines), when set.

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const args = process.argv.slice(2);
// The SDK passes `--name=value`; a person types `--name value`.
const flag = (name) => {
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : null;
};
const sessionId = flag("session-id") ?? flag("resume") ?? randomUUID();
const replays = args.includes("--replay-user-messages");
const log = process.env.FAKE_CLAUDE_LOG;
const note = (entry) => log && appendFileSync(log, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
note({ started: true, sessionId, args: args.filter((a) => a.startsWith("--")).map((a) => a.split("=")[0]), resumed: flag("resume") !== null });

const transcriptDir = join(process.env.HOME ?? "/nonexistent", ".claude", "projects", process.cwd().replace(/[^A-Za-z0-9-]/g, "-"));
const transcript = join(transcriptDir, `${sessionId}.jsonl`);
function record(entry) {
  mkdirSync(transcriptDir, { recursive: true });
  appendFileSync(transcript, `${JSON.stringify({ sessionId, ...entry })}\n`);
}

const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const state = (s) => out({ type: "system", subtype: "session_state_changed", state: s, uuid: randomUUID(), session_id: sessionId });
const respond = (request_id, response) => out({ type: "control_response", response: { subtype: "success", request_id, response } });

let turn = null; // { end(reason) }
const pendingAsks = new Map(); // request_id -> { request, resolve }
let hookIds = []; // the host's PreToolUse callbacks, as the last initialize registered them
const openHooks = new Map(); // request_id -> resolve
const queue = [];
const unread = []; // written into the running turn, not read yet
let inited = false;

function assistant(text) {
  const uuid = randomUUID();
  record({ type: "assistant", uuid, message: { role: "assistant", content: [{ type: "text", text }] } });
  out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] }, parent_tool_use_id: null, uuid, session_id: sessionId });
}

function finish(subtype = "success") {
  for (const m of unread.splice(0)) record({ type: "attachment", uuid: randomUUID(), attachment: { type: "queued_command", commandMode: "prompt", source_uuid: m.uuid, prompt: m.message.content } });
  out({ type: "result", subtype, is_error: subtype !== "success", result: "", num_turns: 1, session_id: sessionId, uuid: randomUUID() });
  state("idle");
  turn = null;
  const next = queue.shift();
  if (next) begin(next);
}

function ask(toolName, input = { command: "make" }) {
  const request_id = randomUUID();
  const tool_use_id = `toolu_${request_id.slice(0, 8)}`;
  const request = { subtype: "can_use_tool", tool_name: toolName, input, tool_use_id, title: `Claude wants to use ${toolName}` };
  return new Promise((resolve) => {
    pendingAsks.set(request_id, { request, resolve });
    out({ type: "control_request", request_id, request });
  });
}

/** One call: every PreToolUse hook asked, and "ran" unless one refused it. */
async function call(id) {
  const answers = await Promise.all(hookIds.map((callback_id) => new Promise((resolve) => {
    const request_id = randomUUID();
    openHooks.set(request_id, resolve);
    out({ type: "control_request", request_id, request: { subtype: "hook_callback", callback_id, tool_use_id: id, input: { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "make" }, tool_use_id: id, session_id: sessionId, transcript_path: transcript, cwd: process.cwd() } } });
  })));
  const refused = answers.map((a) => a.hookSpecificOutput).find((o) => o?.permissionDecision === "deny");
  assistant(`${id}: ${refused ? refused.permissionDecisionReason : "ran"}`);
}

async function begin(message) {
  if (replays) out({ ...message, isReplay: true, session_id: sessionId });
  record({ type: "user", uuid: message.uuid, message: message.message });
  state("running");
  const content = typeof message.message.content === "string" ? message.message.content : (message.message.content.find((b) => b.type === "text")?.text ?? "");
  const text = content.replace(/^(?:<office [^\n]*>|\[office[^\n]*\])\n/, "").trim();
  const [verb, a, b] = text.split(" ");
  let cut = false;
  turn = { end: () => (cut = true) };
  if (verb === "crash") process.exit(Number(a) || 1);
  if (verb === "ask") {
    const answer = await ask(a ?? "Bash");
    if (cut) return;
    assistant(`answer: ${answer.behavior}${answer.message ? ` (${answer.message})` : ""}`);
    return finish();
  }
  if (verb === "run" || verb === "edit") {
    const tool = verb === "run" ? "Bash" : "Edit";
    const notes = join(process.cwd(), "notes.md");
    const input = verb === "run"
      ? { command: text.slice(4), description: "Run the project's tests" }
      : { file_path: notes, old_string: "Search is slow.", new_string: "Search is fast: results are cached for a minute." };
    const answer = await ask(tool, input);
    if (cut) return;
    if (answer.behavior !== "allow") {
      assistant(`I will not ${verb === "run" ? "run it" : "change the file"}${answer.message ? `: ${answer.message}` : "."}`);
      return finish();
    }
    const id = `toolu_${randomUUID().slice(0, 8)}`;
    record({ type: "assistant", uuid: randomUUID(), message: { role: "assistant", content: [{ type: "tool_use", id, name: tool, input }] } });
    if (verb === "edit") writeFileSync(notes, readFileSync(notes, "utf8").replace(input.old_string, input.new_string));
    const output = verb === "run" ? "2 tests passing" : "The file has been updated.";
    record({ type: "user", uuid: randomUUID(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: output, is_error: false }] } });
    assistant(verb === "run" ? "The tests pass." : "Search is fast now: notes.md says so.");
    return finish();
  }
  if (verb === "shell") {
    const id = `toolu_${randomUUID().slice(0, 8)}`;
    const says = (type, content) => out({ type, message: { role: type, content: [content] }, parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId });
    says("assistant", { type: "tool_use", id, name: "Bash", input: { command: text.slice(6) } });
    const shell = spawn("/bin/sh", ["-c", text.slice(6)], { detached: true, stdio: "ignore" });
    await new Promise((done) => shell.once("exit", done));
    says("user", { type: "tool_result", tool_use_id: id, content: "done", is_error: false });
    return finish();
  }
  if (verb === "slow") {
    const until = Date.now() + Number(a);
    while (Date.now() < until && !cut) await new Promise((r) => setTimeout(r, 10));
    if (cut) return;
    assistant("slow done");
    return finish();
  }
  if (verb === "askburst") {
    await new Promise((r) => setTimeout(r, 300));
    const answer = ask("Bash");
    for (let i = 0; i < Number(a); i++) assistant(`${i} ${"x".repeat(Number(b))}`);
    note({ burst: Number(a) });
    const given = await answer;
    if (cut) return;
    assistant(`answer: ${given.behavior}`);
    return finish();
  }
  if (verb === "burst") {
    for (let i = 0; i < Number(a); i++) assistant(`${i} ${"x".repeat(Number(b))}`);
    return finish();
  }
  if (verb === "calls") {
    for (let i = 1; i <= Number(a); i++) {
      if (i > 1) await new Promise((r) => setTimeout(r, Number(b)));
      await call(`call_${i}`);
    }
    return finish();
  }
  if (verb === "limit") {
    // Refused mid-turn on the account's usage limit, which resets at <unix seconds>, as claude 2.1.353 says it.
    assistant("so far");
    out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "You've hit your limit" }] }, parent_tool_use_id: null, error: "rate_limit", api_error: "usage_limit_reached", api_error_status: 429,
      api_error_params: { rate_limit_info: { status: "rejected", resetsAt: Number(a), rateLimitType: "five_hour" } }, uuid: randomUUID(), session_id: sessionId });
    return finish("error_during_execution");
  }
  if (verb === "background") setTimeout(() => void wake(b === "ask"), Number(a));
  assistant(`echo: ${text}`);
  finish();
}

/** A turn of claude's own: its message has a uuid the office never sent. */
async function wake(asks) {
  const message = { type: "user", message: { role: "user", content: "<task-notification>the command ended</task-notification>" }, parent_tool_use_id: null, uuid: randomUUID() };
  if (replays) out({ ...message, isReplay: true, session_id: sessionId });
  record({ type: "user", uuid: message.uuid, message: message.message });
  state("running");
  turn = { end: () => {} };
  const answer = asks ? await ask("Bash") : null;
  assistant(`woken${answer ? `: ${answer.behavior}` : ""}`);
  finish();
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => {
  note({ eof: true });
  process.exit(0);
});

function handle(message) {
  if (message.type === "control_request") {
    const { subtype } = message.request;
    // An initialize also logs how many hooks of each event it registers (a reattach registers them again) and the system
    // prompt it carries: a custom prompt, a preset's append, and whether claude may record it for the conversation.
    const r = message.request;
    note({ request: subtype, ...(subtype === "initialize" ? { hooks: Object.fromEntries(Object.entries(r.hooks ?? {}).map(([event, matchers]) => [event, matchers.length])), prompt: { system: r.systemPrompt, append: r.appendSystemPrompt, snapshot: r.systemPromptSnapshot } } : {}), ...(subtype === "apply_flag_settings" ? { settings: r.settings } : {}) });
    if (subtype === "initialize") {
      hookIds = (r.hooks?.PreToolUse ?? []).flatMap((m) => m.hookCallbackIds);
      // Hooks still open are settled here, as claude does: it cannot tell whether their ids name the same hooks now.
      for (const [request_id, resolve] of [...openHooks]) {
        openHooks.delete(request_id);
        out({ type: "control_cancel_request", request_id });
        resolve({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "the host reconnected; retry" } });
      }
      const pending = [...pendingAsks].map(([request_id, { request }]) => ({ type: "control_request", request_id, request }));
      // What the loop still waits on rides beside the response (the SDK reads it there), on every initialize after the first.
      out({
        type: "control_response",
        response: { subtype: "success", request_id: message.request_id, response: { commands: [], agents: [], models: [], account: {}, hook_on_failure_supported: true, mcp_servers_applied: true }, ...(inited && pending.length > 0 ? { pending_permission_requests: pending } : {}) },
      });
      inited = true;
      return;
    }
    if (subtype === "interrupt") {
      respond(message.request_id, {});
      if (turn) {
        turn.end();
        for (const [request_id] of pendingAsks) out({ type: "control_cancel_request", request_id });
        pendingAsks.clear();
        finish("error_during_execution");
      }
      return;
    }
    // A settings change is refused while the file $FAKE_CLAUDE_REFUSE names is there, as a claude that will not take it.
    if (subtype === "apply_flag_settings" && process.env.FAKE_CLAUDE_REFUSE && existsSync(process.env.FAKE_CLAUDE_REFUSE)) {
      return out({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: "fake: settings refused" } });
    }
    if (subtype === "apply_flag_settings" || subtype === "set_model") return respond(message.request_id, {});
    return out({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: `fake: ${subtype}` } });
  }
  if (message.type === "control_response") {
    const { request_id } = message.response;
    const ask = pendingAsks.get(request_id);
    const hook = openHooks.get(request_id);
    note({ answered: request_id, behavior: message.response.response?.behavior ?? null, matched: !!ask || !!hook });
    if (hook) {
      openHooks.delete(request_id);
      return hook(message.response.response ?? {});
    }
    if (!ask) return;
    pendingAsks.delete(request_id);
    ask.resolve(message.response.response ?? {});
    return;
  }
  if (message.type === "user") {
    note({ user: message.uuid });
    if (turn && message.priority === "later") queue.push(message);
    else if (turn && process.env.FAKE_CLAUDE_READS_AT_END) unread.push(message);
    else if (turn) {
      if (replays) out({ ...message, isReplay: true, session_id: sessionId });
      record({ type: "user", uuid: message.uuid, message: message.message });
    } else begin(message);
  }
}
