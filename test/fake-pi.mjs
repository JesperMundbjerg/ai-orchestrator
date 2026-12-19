#!/usr/bin/env node
// A stand-in for `pi --mode rpc`, for tests: no model, no network, no extension loaded. It speaks Pi 0.86.0's RPC JSON lines
// (docs/rpc.md): get_state, prompt, abort; each prompt is one run (agent_start, the user message, an answer, agent_end,
// agent_settled), and it writes the session file where Pi does under `--session-dir` (docs/session-format.md), so the
// office can read the conversation and find a delivery in it. `--session <file>` goes on with that file, or exits 1 when
// there is none, as Pi does. It logs its arguments and the names in its environment to FAKE_PI_LOG.

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
if (process.env.FAKE_PI_LOG) appendFileSync(process.env.FAKE_PI_LOG, `${JSON.stringify({ args, env: Object.keys(process.env).sort(), inboxUrl: process.env.INBOX_URL ?? null })}\n`);

const resumed = flag("--session");
if (resumed && !existsSync(resumed)) {
  process.stderr.write(`No session found: ${resumed}\n`);
  process.exit(1);
}
const sessionId = randomUUID();
const sessionFile = resumed ?? join(flag("--session-dir") ?? process.cwd(), `2026-12-19T00-00-00-000Z_${sessionId}.jsonl`);
const model = (flag("--model") ?? "fake/fake-1").split(":")[0];
let parent = null;

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const record = (message) => {
  if (!existsSync(sessionFile)) appendFileSync(sessionFile, `${JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: new Date().toISOString(), cwd: process.cwd() })}\n`);
  const id = randomUUID().slice(0, 8);
  appendFileSync(sessionFile, `${JSON.stringify({ type: "message", id, parentId: parent, timestamp: new Date().toISOString(), message })}\n`);
  parent = id;
};

function run(text) {
  write({ type: "agent_start" });
  const user = { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
  write({ type: "message_start", message: user });
  record(user);
  write({ type: "message_end", message: user });
  const answer = { role: "assistant", content: [{ type: "text", text: `ok: ${text.split("\n").pop()}` }], provider: "fake", model, stopReason: "stop", timestamp: Date.now() };
  record(answer);
  write({ type: "message_end", message: answer });
  write({ type: "turn_end", message: answer, toolResults: [] });
  write({ type: "agent_end", messages: [user, answer], willRetry: false });
  write({ type: "agent_settled" });
}

let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (!line.trim()) continue;
    const command = JSON.parse(line);
    const respond = (data) => write({ id: command.id, type: "response", command: command.type, success: true, ...(data ? { data } : {}) });
    if (command.type === "get_state") {
      respond({ sessionId, sessionFile, isStreaming: false, model: { id: model.split("/")[1], provider: model.split("/")[0] }, thinkingLevel: "off" });
    } else if (command.type === "prompt") {
      respond();
      run(command.message);
    } else if (command.type === "abort") respond();
    else if (command.type !== "extension_ui_response") write({ id: command.id, type: "response", command: command.type, success: false, error: `unknown command ${command.type}` });
  }
});
process.stdin.on("end", () => process.exit(0));
