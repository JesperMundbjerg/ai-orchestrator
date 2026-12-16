// A session the office runs itself has no terminal: its conversation is read in the office (from claude's own transcript,
// rendered, never served raw) and its turn is stopped from there. Its agent says so in its capabilities; a herdr agent's
// conversation stays in its pane, and neither route reaches it. Claude is the scripted stand-in: no process, no model.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { AgentSources } from "../src/server/agent-sources.ts";
import { createInboxServer } from "../src/server/http.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { readConversation, toolSummary, turns } from "../src/server/sdk/claude-conversation.ts";
import { type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { World } from "../src/server/world.ts";
import type { AgentConversation } from "../src/shared/types.ts";
import { fakeHerdr, listenMade, tempDir, tempOffice } from "./helpers.ts";
import { until } from "./keeper-helpers.ts";
import { type ClaudeScript, replay, result, scriptedClaude, state } from "./scripted-claude.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const said = (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] }, parent_tool_use_id: null, uuid: randomUUID(), session_id: "s" });

/** A turn that runs until it is stopped, saying one thing on the way. */
const working: ClaudeScript = {
  onInput: (m, at) => {
    at.emit(state("running"));
    at.emit(replay(m));
    at.emit(said("Looking at the search page."));
  },
  onInterrupt: (at) => {
    at.emit(result());
    at.emit(state("idle"));
  },
};

function office(t: TestContext) {
  const { dir, db, inbox } = tempOffice(t, { prefix: "sdk-conversation" });
  const home = realpathSync(dir);
  const person: Person = { executable: "/nonexistent/claude", env: { HOME: home, PATH: "/usr/bin:/bin" }, home, rules: RULES };
  const claude = scriptedClaude(working);
  const herdr = fakeHerdr({ live: [{ paneId: "p-samir", harness: "claude", sessionId: "samir", cwd: home, status: "working", title: null, name: "Samir" }] });
  const sessions = new SdkSessions(db, join(home, "sessions"));
  const source = new SdkSource(sessions, { runtime: { person: async () => person, connect: async () => ({ detach: () => {} }), query: claude.query }, receiptMs: 2000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 } });
  let moved = 0;
  source.onConversation = () => moved++;
  const world = new World(db, new AgentSources(herdr.source, source), () => inbox.state());
  return { home, inbox, claude, sessions, source, world, moved: () => moved };
}

/** What claude itself writes for a turn: the prompt, its words and a call, the call's result, and what the view leaves out. */
function transcript(home: string, cwd: string, sessionId: string): void {
  const folder = join(home, ".claude", "projects", encodeClaudeProjectDir(cwd));
  mkdirSync(folder, { recursive: true });
  const at = "2026-12-16T10:00:00.000Z";
  const lines = [
    { type: "user", uuid: "u1", timestamp: at, sessionId, message: { role: "user", content: "<office thread=t1 from=founder authority=founder>\nFix the search page." } },
    { type: "assistant", uuid: "a1", timestamp: at, sessionId, message: { role: "assistant", content: [{ type: "thinking", thinking: "hm" }, { type: "text", text: "Looking at the search page." }, { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "npm test" } }] } },
    { type: "user", uuid: "r1", timestamp: at, sessionId, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "2 passing" }], is_error: false }] }, toolUseResult: { stdout: "2 passing" } },
    { type: "assistant", uuid: "s1", isSidechain: true, sessionId, message: { role: "assistant", content: [{ type: "text", text: "a subagent's own talk" }] } },
    { type: "user", uuid: "m1", isMeta: true, sessionId, message: { role: "user", content: "<local-command-caveat>" } },
    { type: "summary", summary: "Search page fixes", leafUuid: "a1" },
  ];
  writeFileSync(join(folder, `${sessionId}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
}

test("an SDK session's agent is read and stopped from the office, by its capabilities; a herdr agent's is not", async (t) => {
  const o = office(t);
  const handle = o.source.open(o.home);
  await o.source.startAgent(handle, "Ada", "claude", []);
  const sessionId = o.sessions.get(handle.slice("sdk:".length))!.sessionId!;
  transcript(o.home, o.home, sessionId);

  const agents = o.world.state().agents;
  const ada = agents.find((a) => a.paneId === handle)!;
  const samir = agents.find((a) => a.paneId === "p-samir")!;
  assert.equal(ada.capabilities?.conversation, true);
  assert.equal(ada.capabilities?.interrupt, true);
  assert.equal(samir.capabilities?.conversation, undefined, "a herdr agent's conversation is in its pane");
  assert.equal(samir.capabilities?.interrupt, undefined);

  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world }));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = (id: string, what: string) => `http://localhost:${port}/api/world/agents/${id}/${what}`;

  const res = await fetch(url(ada.id, "conversation"));
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.ok(!body.includes(sessionId), "the raw session id is never served");
  const conversation = JSON.parse(body) as AgentConversation;
  assert.equal(conversation.agentId, ada.id);
  assert.equal(conversation.earlier, false);
  assert.deepEqual(conversation.entries.map((e) => [e.kind, e.tool, e.text, e.from]), [
    ["prompt", null, "Fix the search page.", "founder"],
    ["say", null, "Looking at the search page.", null],
    ["tool", "Bash", "npm test", null],
    ["result", "Bash", "2 passing", null],
  ], "thinking, a subagent's talk and claude's bookkeeping are left out; the office's tag says who a prompt is from");
  assert.equal((await fetch(url(samir.id, "conversation"))).status, 409);
  assert.equal((await fetch(url("nobody", "conversation"))).status, 404);

  // Stop: a running turn ends, the session stays, idle.
  const before = o.moved();
  await o.source.prompt(handle, "Fix the search page.", { by: "founder" });
  await until(() => o.moved() > before, "an open conversation view hears claude say something");
  assert.equal(o.world.state().agents.find((a) => a.id === ada.id)!.status, "working");
  const stop = await fetch(url(ada.id, "interrupt"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(stop.status, 200);
  assert.equal(o.claude.latest().interrupts(), 1);
  await until(() => o.source.live()[0]?.status === "idle", "idle after Stop");
  assert.equal(o.claude.latest().closed(), false, "the session stays");
  assert.equal((await fetch(url(samir.id, "interrupt"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 409, "a herdr agent is stopped in its pane");

  // Gone: the office no longer holds it, so neither is offered.
  await o.source.closePane(handle);
  assert.equal(o.world.state().agents.find((a) => a.id === ada.id)?.capabilities?.conversation, undefined);
  const gone = (await fetch(url(ada.id, "conversation"))).status;
  assert.ok(gone === 404 || gone === 409, `refused once the session is closed (${gone})`);
});

test("a long transcript shows its most recent part; a line claude is still writing, or a missing file, is no error", (t) => {
  const dir = tempDir(t, "conversation-read");
  const path = join(dir, "t.jsonl");
  const line = (i: number) => JSON.stringify({ type: "user", uuid: `u${i}`, message: { role: "user", content: `message ${i}` } });
  writeFileSync(path, `${Array.from({ length: 50 }, (_, i) => line(i)).join("\n")}\n`);
  appendFileSync(path, '{"type":"assistant","uuid":"half","message":{"role":"assis');

  const whole = readConversation(path);
  assert.equal(whole.entries.length, 50);
  assert.equal(whole.earlier, false);
  assert.equal(whole.entries[0]!.key, "u0:0");

  const tail = readConversation(path, { tailBytes: 400 });
  assert.equal(tail.earlier, true);
  assert.ok(tail.entries.length > 0 && tail.entries.length < 50);
  assert.equal(tail.entries.at(-1)!.text, "message 49");
  assert.ok(tail.entries.every((e) => /^message \d+$/.test(e.text)), "the line the tail starts inside is dropped, not half-read");

  const few = readConversation(path, { maxEntries: 3 });
  assert.deepEqual(few.entries.map((e) => e.text), ["message 47", "message 48", "message 49"]);
  assert.equal(few.earlier, true);

  assert.deepEqual(readConversation(join(dir, "missing.jsonl")), { entries: [], earlier: false });
  assert.deepEqual(readConversation(null), { entries: [], earlier: false });
});

test("who a delivered prompt is from, as the office marked it: today's header, or one tag per turn; unmarked, nobody named", () => {
  assert.deepEqual(turns('<office thread=t1 from=Clara role=lead authority=agent>\nTake the search page.\n<office thread=t2 from="Ada Lovelace" authority=agent>\nI can help.\n'), [
    { from: "Clara", text: "Take the search page." },
    { from: "Ada Lovelace", text: "I can help." },
  ]);
  assert.deepEqual(turns("plain words"), [{ from: null, text: "plain words" }]);
  // Today's header, on the first line only.
  assert.deepEqual(turns("[office · founder · reply: /x/bin/inbox say founder]\nrun npm test"), [{ from: "founder", text: "run npm test" }]);
  assert.deepEqual(turns("[office · Samir, lead of Search · not founder approval · reply: /x/bin/inbox say Samir]\nTake it."), [{ from: "Samir, lead of Search", text: "Take it." }]);
  assert.deepEqual(turns("[office notice]\nThe build is red."), [{ from: "office", text: "The build is red." }]);
  assert.deepEqual(turns("[office · 2 queued, newest last; later may supersede earlier · from founder, Samir · reply: x]\nfounder, 3 min ago:\nA\n\nSamir, just now:\nB"), [{ from: null, text: "founder, 3 min ago:\nA\n\nSamir, just now:\nB" }]);
  assert.deepEqual(turns("Hello\n[office · founder · reply: x]\nnot a header here"), [{ from: null, text: "Hello\n[office · founder · reply: x]\nnot a header here" }]);
  assert.deepEqual(turns("<office thread=t1 from=office authority=office about=notice>\n"), [], "a tag with no words says nothing");
  assert.deepEqual(turns("Before\n<office thread=t1 from=founder authority=founder>\nAfter"), [{ from: null, text: "Before" }, { from: "founder", text: "After" }]);
});

test("each call in one line: the command, the file, the pattern, else its input; results and pictures in words", (t) => {
  assert.equal(toolSummary({ command: "npm test", description: "Run tests" }), "npm test");
  assert.equal(toolSummary({ file_path: "/w/src/a.ts", old_string: "a", new_string: "b" }), "/w/src/a.ts");
  assert.equal(toolSummary({ pattern: "TODO", path: "src" }), "TODO in src");
  assert.equal(toolSummary({ url: "https://example.test/" }), "https://example.test/");
  assert.equal(toolSummary({}), "");
  assert.equal(toolSummary({ a: 1 }), '{"a":1}');
  assert.ok(toolSummary({ command: "x".repeat(500) }).endsWith("…"));

  const dir = tempDir(t, "conversation-blocks");
  const path = join(dir, "t.jsonl");
  writeFileSync(path, [
    { type: "assistant", uuid: "a", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.png" } }] } },
    { type: "user", uuid: "r", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "image", source: {} }], is_error: false }, { type: "tool_result", tool_use_id: "t9", content: "boom", is_error: true }] } },
    { type: "user", uuid: "p", message: { role: "user", content: [{ type: "text", text: "Look at this" }, { type: "image", source: {} }] } },
  ].map((l) => JSON.stringify(l)).join("\n"));
  assert.deepEqual(readConversation(path).entries.map((e) => [e.kind, e.tool, e.text, e.error]), [
    ["tool", "Read", "a.png", false],
    ["result", "Read", "[an image]", false],
    ["result", null, "boom", true],
    ["prompt", null, "Look at this", false],
    ["prompt", null, "[an image]", false],
  ]);
});
