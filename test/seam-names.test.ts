import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Herdr } from "../src/server/herdr.ts";
import { createInboxServer } from "../src/server/http.ts";
import { capabilities, type PresenceSource } from "../src/server/inbox.ts";
import { taskResponse, ValidationError } from "../src/shared/agent-protocol.ts";
import type { Harness, Presence, SubmitInput } from "../src/shared/types.ts";
import { closeServer, listenMade, tempDir, tempOffice } from "./helpers.ts";

// The seam names one backend or the other (a herdr pane or an SDK session), and the service derives what the UI may do
// from it: Open conversation, Stop and where permission prompts are answered. The UI branches on these, never on the backend.

const now = new Date("2026-12-16T12:00:00Z");
const binding = { harness: "claude" as Harness, sessionId: "s1", cwd: "/repo" };
const seen = (source: Presence["source"], paneId: string): Presence => ({ source, paneId, status: "idle", name: "Ada", title: null, seenAt: now.toISOString() });

test("a session no backend runs can't be opened or stopped from the office, and its prompts stay in its terminal", () => {
  const c = capabilities(binding, null, null, null, now);
  assert.deepEqual([c.openConversation, c.interrupt, c.permissions], [false, false, "terminal"]);
});

test("a session in a herdr pane opens in herdr; a person stops it and answers its prompts in that pane", () => {
  const c = capabilities(binding, null, null, seen("herdr", "w1:p1"), now);
  assert.deepEqual([c.openConversation, c.interrupt, c.permissions], [true, false, "terminal"]);
});

test("an SDK session has no terminal to open, the office can stop it, and its permission prompts come to the inbox", () => {
  const c = capabilities(binding, null, null, seen("sdk", "sdk:6c1f"), now);
  assert.deepEqual([c.openConversation, c.interrupt, c.permissions], [false, true, "inbox"]);
});

test("a task carries the capabilities of the backend that runs its session right now", (t) => {
  const running = new Map<string, Presence>();
  const presence: PresenceSource = { available: () => true, forSession: (_h, id) => running.get(id) ?? null, resolvePane: () => null };
  const { inbox } = tempOffice(t, { presence, now: () => now });
  const submission: SubmitInput = { session: binding, project: { name: "seam", root: "/repo" }, task: { title: "Seam" }, item: { type: "decide", title: "Which?", options: ["A: what changes, what you get, what it costs, and whether it can be undone", "B: what changes, what you get, what it costs, and whether it can be undone"] } };
  const { taskId } = inbox.submit(submission);
  const glance = () => { const { capabilities: c } = inbox.task(taskId); return [c.openConversation, c.interrupt, c.permissions]; };

  assert.deepEqual(glance(), [false, false, "terminal"]);
  running.set("s1", seen("herdr", "w1:p1"));
  assert.deepEqual(glance(), [true, false, "terminal"]);
  running.set("s1", seen("sdk", "sdk:s1"));
  assert.deepEqual(glance(), [false, true, "inbox"]);
  assert.equal(inbox.task(taskId).presence?.source, "sdk");
});

test("a client reads a task from an older service, which only knew herdr, with herdr's meaning", () => {
  const task = taskResponse.parse({
    id: "t", projectId: "p", title: "x", objective: "", activity: "", nextMilestone: "", lastDecision: "", lastAcceptedMilestone: "", parked: false,
    binding: { harness: "claude", sessionId: "s", cwd: null },
    capabilities: { submit: true, reply: "pull", ack: true, openConversation: true, openPreview: true },
    presence: { source: "herdr", paneId: "w1:p1", status: "idle", name: null, title: null, seenAt: now.toISOString() },
    createdAt: now.toISOString(), updatedAt: now.toISOString(),
  });
  assert.equal(task.capabilities.interrupt, false);
  assert.equal(task.capabilities.permissions, "terminal");
});

test("the protocol takes an SDK session's presence and refuses a backend or permission route it does not know", () => {
  const base = {
    id: "t", projectId: "p", title: "x", objective: "", activity: "", nextMilestone: "", lastDecision: "", lastAcceptedMilestone: "", parked: false,
    binding: { harness: "claude", sessionId: "s", cwd: null }, createdAt: now.toISOString(), updatedAt: now.toISOString(),
  };
  const caps = { submit: true, reply: "live", ack: true, openConversation: true, openPreview: true, interrupt: true, permissions: "inbox" };
  const sdk = { source: "sdk", paneId: "sdk:s", status: "working", name: "Ada", title: null, seenAt: now.toISOString() };
  assert.equal(taskResponse.parse({ ...base, capabilities: caps, presence: sdk }).presence?.source, "sdk");
  assert.throws(() => taskResponse.parse({ ...base, capabilities: caps, presence: { ...sdk, source: "tmux" } }), ValidationError);
  assert.throws(() => taskResponse.parse({ ...base, capabilities: { ...caps, permissions: "auto" }, presence: sdk }), ValidationError);
  assert.throws(() => taskResponse.parse({ ...base, capabilities: { ...caps, interrupt: "yes" }, presence: sdk }), ValidationError);
});

test("herdr opens a conversation by focusing its pane, as before", async (t) => {
  // A stand-in herdr binary in a temporary folder that logs its arguments; never the real herdr.
  const dir = tempDir(t, "seam-herdr");
  const log = join(dir, "calls.log");
  const bin = join(dir, "herdr");
  writeFileSync(bin, `#!/usr/bin/env node\nrequire("fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`);
  chmodSync(bin, 0o755);
  await new Herdr(bin, join(dir, "none.sock")).openConversation("w4:p2");
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)), [["agent", "focus", "w4:p2"]]);
});

test("the service brings a session's pane to the front when herdr runs it, and refuses when nothing does", async (t) => {
  let pane: Presence | null = seen("herdr", "w4:p2");
  const presence: PresenceSource = { available: () => true, forSession: () => pane, resolvePane: () => null };
  const { inbox } = tempOffice(t, { presence, now: () => now });
  const { taskId } = inbox.submit({ session: binding, item: { type: "milestone", title: "Seam", fixed: "Drawn." } });
  const herdr = new Herdr("/usr/bin/false", "/nonexistent");
  const focused: string[] = [];
  herdr.openConversation = async (paneId) => { focused.push(paneId); };
  const { server, port } = await listenMade((port) => createInboxServer(inbox, herdr, { port, staticDir: null }));
  t.after(() => closeServer(server));
  const open = () => fetch(`http://127.0.0.1:${port}/api/tasks/${taskId}/open`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });

  assert.equal((await open()).status, 200);
  assert.deepEqual(focused, ["w4:p2"]);
  pane = null;
  assert.equal((await open()).status, 409);
  assert.deepEqual(focused, ["w4:p2"], "herdr is not asked again");
});

test("the UI branches on capabilities, never on the backend that runs a session", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : []);
  const ui = join(import.meta.dirname, "..", "src", "ui");
  const readers = files(ui).filter((f) => /presence\??\.source\b|\.source\s*===\s*["'](herdr|sdk)["']/.test(readFileSync(f, "utf8")));
  assert.deepEqual(readers.map((f) => f.slice(ui.length + 1)), []);
});
