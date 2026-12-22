// Cards from a session the office runs itself (office.ts cardSessions, SdkSource.resolvePane): its office tools reach the
// service by its handle alone (`inbox mcp --handle sdk:…`), its own shell by claude's session id, and both are one session
// with one task. The founder's answer is typed back into it, the agent on the floor is the task's, and the raw session id
// is served nowhere. The whole office is built as main.ts builds it (createOffice), on a scripted claude: no model.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createInboxServer } from "../src/server/http.ts";
import { createOffice } from "../src/server/office.ts";
import { INBOX_BIN } from "../src/shared/pipeline-cli.ts";
import type { InboxState, ItemDetail, PendingReply, SubmitInput, Task } from "../src/shared/types.ts";
import { closeServer, listenMade, tempDir } from "./helpers.ts";
import { until } from "./keeper-helpers.ts";
import { init, scriptedClaude, state } from "./scripted-claude.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const OPTIONS = [
  { label: "Kilometres", consequence: "Readers see the height as the textbook writes it; nothing else changes, and it can be undone." },
  { label: "Earth radii", consequence: "Readers can compare it with the Earth at a glance; the textbook's number is gone, and it can be undone." },
];
const card = (key: string, title = "Label the orbit?"): SubmitInput["item"] => ({ type: "decide", key, title, context: "The number means nothing alone.", options: OPTIONS.map((o) => `${o.label}: ${o.consequence}`) });

/** An office with one session of its own (Ada, leading Build), idle, and the service in front of it. */
async function office(t: TestContext) {
  const dir = tempDir(t, "sdk-cards");
  const home = join(dir, "home");
  for (const d of [".claude/projects", ".codex/sessions", ".pi/agent/sessions"]) mkdirSync(join(home, d), { recursive: true });
  const cwd = join(dir, "repo");
  mkdirSync(cwd);
  // Claude takes each message in as it is written: its replay of the uuid is the office's receipt.
  const claude = scriptedClaude({ onInput: (message, at) => at.emit({ ...message, isReplay: true }) });
  const o = createOffice({
    dir: join(dir, "data"),
    startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
    herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" },
    piStore: join(dir, "no-pi.json"),
    claudeProjects: join(home, ".claude/projects"),
    usageRoots: { claude: join(home, ".claude/projects"), codex: join(home, ".codex/sessions"), pi: join(home, ".pi/agent/sessions"), claudeJson: join(home, ".claude.json") },
    stallWatch: false,
    sdkRuntime: {
      person: async () => ({ executable: "/nonexistent/claude", env: { HOME: home, PATH: "/usr/bin:/bin" }, home, rules: RULES }),
      connect: async () => ({ detach: () => {} }),
      query: claude.query,
    },
    log: () => {},
  });
  t.after(() => o.stop());
  const handle = o.sdk.open(cwd);
  await o.sdk.startAgent(handle, "ada", "claude", ["--model", "opus"]);
  claude.latest().emit(state("idle"));
  await until(() => o.sdk.live()[0]?.status === "idle", "Ada to be idle");
  const ada = () => o.world.state().agents.find((a) => a.paneId === handle)!;
  const team = await o.world.createTeam({ name: "Build", standing: true });
  o.world.updateAgent(ada().id, { teamId: team.id, role: "lead" });
  const raw = o.sdk.session(handle)!.sessionId!;
  assert.match(raw, /^[0-9a-f-]{36}$/);

  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, o.herdr, { ...o, port, staticDir: null }));
  t.after(() => closeServer(server));
  const url = `http://127.0.0.1:${port}`;
  /** What the service answers, as text, so a test can look for the raw id in all of it. */
  const send = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(url + path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    const text = await r.text();
    assert.ok(!text.includes(raw), `${method} ${path} served the raw session id`);
    return { status: r.status, body: JSON.parse(text) };
  };
  const get = async <T>(path: string) => (await send("GET", path)).body as T;
  const env = { PATH: process.env.PATH ?? "", HOME: home, INBOX_URL: url, HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false" };
  /** `inbox …` from the session's own shell, as claude's Bash tool runs it: known by claude's session id. */
  const shell = (...args: string[]) => new Promise<string>((done, fail) => {
    execFile(process.execPath, [INBOX_BIN, ...args], { cwd, env: { ...env, CLAUDE_CODE_SESSION_ID: raw } }, (err, stdout, stderr) => (err ? fail(new Error(`${err.message}\n${stderr}`)) : done(stdout)));
  });
  /** The session's office tools, as claude starts them: the handle, and nothing else that says who calls. */
  const tools = async () => {
    const client = new Client({ name: "test-harness", version: "1.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [INBOX_BIN, "mcp", "--handle", handle], env, cwd, stderr: "pipe" }));
    t.after(() => client.close());
    return async (name: string, args: Record<string, unknown>) => {
      const out = await client.callTool({ name, arguments: args });
      const text = (out.content as Array<{ text: string }>)[0]!.text;
      assert.ok(!out.isError, `${name}: ${text}`);
      return JSON.parse(text) as { item: string; revision: number; state: string };
    };
  };
  const inputs = () => claude.latest().inputs.map((m) => (typeof m.message.content === "string" ? m.message.content : JSON.stringify(m.message.content)));
  return { ...o, office: o, claude, cwd, handle, raw, ada, send, get, shell, tools, inputs };
}

test("a card sent with the office's tools is bound to the session behind the handle, and one from its own shell lands on the same task", async (t) => {
  const o = await office(t);
  const call = await o.tools();
  const milestone = await call("milestone", { title: "Orbit drawn", context: "Asked for on the page.", fixed: "The orbit is on the page.", key: "orbit" });
  const decision = await call("decide", { key: "units", question: "Which units?", what: "The height's label.", why: "Asked for.", gain: "Readers can compare.", architecture: "No change.", options: OPTIONS });
  await o.shell("milestone", "Axis drawn", "--context", "Asked for on the page.", "--fixed", "The axis is on the page.", "--key", "axis");

  const { tasks, items } = await o.get<InboxState>("/api/state");
  assert.equal(tasks.length, 1, "one session, one task");
  const task = tasks[0]!;
  assert.deepEqual(items.map((i) => [i.key, i.taskId === task.id]).sort(), [["axis", true], ["orbit", true], ["units", true]]);
  assert.deepEqual([milestone.state, decision.state], ["open", "open"]);
  assert.deepEqual(o.db.prepare("SELECT harness, session_id, cwd FROM tasks").all().map((r) => ({ ...r })), [{ harness: "claude", session_id: o.raw, cwd: o.cwd }], "bound to the conversation itself, so it is found again wherever that runs next");

  assert.deepEqual([task.presence?.source, task.presence?.paneId, task.presence?.status], ["sdk", o.handle, "idle"]);
  assert.equal(task.agent?.name, o.ada().name, "the card says who asks");
  assert.deepEqual([task.capabilities.interrupt, task.capabilities.permissions, task.capabilities.openConversation], [true, "inbox", false], "it has no terminal to bring to the front");
  const agents = o.world.state().agents;
  assert.deepEqual(agents.map((a) => [a.paneId, a.taskIds]), [[o.handle, [task.id]]], "the running agent has the task: nobody offline is drawn for it");
});

test("opening the conversation of a session the office runs is refused in plain words, and herdr is never asked for a pane it does not have", async (t) => {
  const o = await office(t);
  await (await o.tools())("milestone", { title: "Orbit drawn", context: "Asked for on the page.", fixed: "The orbit is on the page.", key: "orbit" });
  const asked: string[] = [];
  o.herdr.openConversation = async (paneId) => { asked.push(paneId); };
  const open = async () => o.send("POST", `/api/tasks/${(await o.get<InboxState>("/api/state")).tasks[0]!.id}/open`, {});

  const running = await open();
  assert.equal(running.status, 409);
  assert.match(running.body.error, /the office runs this session itself, so it has no terminal/);

  await o.sdk.closePane(o.handle);
  await until(() => o.sdk.live().length === 0, "the session to have ended");
  const ended = await open();
  assert.equal(ended.status, 409);
  assert.match(ended.body.error, /not open in herdr/);
  assert.deepEqual(asked, []);
});

test("the founder's answer to a card sent by handle is typed into that session, once, from the founder", async (t) => {
  const o = await office(t);
  const { item } = await (await o.tools())("decide", { key: "units", question: "Which units?", what: "The height's label.", why: "Asked for.", gain: "Readers can compare.", architecture: "No change.", options: OPTIONS });
  const answered = await o.send("POST", `/api/items/${item}/replies`, { revision: 1, action: "choose", choice: "b", text: "The second, please." });
  assert.equal(answered.status, 200);

  await o.world.react();
  await until(() => o.inbox.reply(answered.body.id).state === "delivered", "the answer to be taken in");
  const typed = o.inputs().filter((text) => text.includes("The second, please."));
  assert.equal(typed.length, 1, "typed once");
  assert.match(typed[0]!, /Earth radii/);
  assert.equal(o.claude.latest().inputs.find((m) => JSON.stringify(m).includes("The second, please."))?.origin?.kind, "human", "with the founder's origin");
  await o.world.react();
  assert.equal(o.inputs().filter((text) => text.includes("The second, please.")).length, 1);
  assert.equal((await o.get<ItemDetail>(`/api/items/${item}`)).item.state, "delivered");
});

test("everything else a session does with its cards works by its handle as by its session id, on the same task", async (t) => {
  const o = await office(t);
  const byHandle = { paneId: o.handle, cwd: o.cwd };
  const byId = { harness: "claude", sessionId: o.raw, cwd: o.cwd };
  const post = async (path: string, body: unknown) => {
    const r = await o.send("POST", path, body);
    assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const first = await post("/api/agent/items", { session: byId, item: card("units") });
  // Resubmitted: the same words are no change, others are its next revision, whichever way it is sent.
  assert.deepEqual(await post("/api/agent/items", { session: byHandle, item: card("units") }), { ...first, changed: false });
  assert.deepEqual(await post("/api/agent/items", { session: byHandle, item: card("units", "Which units?") }), { ...first, revision: 2, changed: true });
  // Status.
  const task: Task = await post("/api/agent/activity", { session: byHandle, activity: "Drawing the axis", nextMilestone: "The axis" });
  assert.deepEqual([task.id, task.activity, task.binding.sessionId], [first.taskId, "Drawing the axis", o.handle]);
  // Reply pick-up: the session's own pull in the middle of a turn, when the office types nothing, and its receipt.
  o.claude.latest().emit(state("running"));
  await until(() => o.sdk.live()[0]?.status === "working", "Ada's turn to run");
  const reply = await post(`/api/items/${first.itemId}/replies`, { revision: 2, action: "discuss", text: "Why radii?" });
  assert.deepEqual((await post("/api/agent/replies", { session: byHandle, mode: "boundary" })), [], "at a turn boundary the office types it in itself");
  const picked = await post("/api/agent/replies", { session: byHandle, mode: "pull" });
  assert.deepEqual(picked.map((r: PendingReply) => r.deliveryId), [reply.id]);
  assert.equal((await post("/api/agent/ack", { session: byHandle, deliveryId: reply.id })).state, "delivered");
  // Its answer on the card, directly and as `say` on the card's thread.
  await post("/api/agent/item-reply", { session: byHandle, item: "units", text: "They compare with the Earth." });
  await post("/api/agent/say", { session: byHandle, thread: picked[0].thread, text: "And the textbook uses both." });
  assert.deepEqual((await o.get<ItemDetail>(`/api/items/${first.itemId}`)).messages.map((m) => m.text), ["They compare with the Earth.", "And the textbook uses both."]);
  // Taken back, or done with.
  assert.equal((await post("/api/agent/withdraw", { session: byHandle, item: "units" })).state, "withdrawn");
  await post("/api/agent/items", { session: byHandle, item: card("colour", "Which colour?") });
  assert.equal((await post("/api/agent/resolve", { session: byHandle, item: "colour" })).state, "resolved");
  assert.equal((await o.get<InboxState>("/api/state")).tasks.length, 1);
});

test("a session with no conversation to bind to is told why in plain words, and nothing of its card is kept", async (t) => {
  const o = await office(t);
  const submit = (paneId: string) => o.send("POST", "/api/agent/items", { session: { paneId }, item: card("units") });
  // Pi names its conversation (its session file) only once it runs; claude's is known before it starts.
  const pi = o.sdk.open(o.cwd, { harness: "pi" });
  const early = await submit(pi);
  assert.deepEqual([early.status, early.body.code], [409, "session_unnamed"]);
  assert.match(early.body.error, /is still starting: Pi has not named its conversation yet.*Nothing was sent; send it again in a moment/);
  const unknown = await submit("sdk:00000000000000ff");
  assert.equal(unknown.status, 409);
  assert.match(unknown.body.error, /the office runs no session sdk:00000000000000ff/);
  assert.equal((await o.get<InboxState>("/api/state")).tasks.length, 0);
  for (const said of [early, unknown]) assert.doesNotMatch(said.body.error, /herdr|pane/, "it has no pane to look for");
  // A pane is still herdr's to know.
  assert.match((await submit("w1:p1")).body.error, /^herdr pane w1:p1 has no agent session to bind to$/);

  // Named, it is bound to the id its own shell and extension report.
  const file = join(o.cwd, "pi.jsonl");
  o.db.prepare("UPDATE sdk_sessions SET session_id = ? WHERE id = ?").run(file, pi.slice(4));
  assert.equal((await submit(pi)).status, 200);
  assert.deepEqual(o.db.prepare("SELECT harness, session_id FROM tasks").all().map((r) => ({ ...r })), [{ harness: "pi", session_id: file }]);
});

test("a session that ended sends no more cards by its handle, and its task still never serves its raw id", async (t) => {
  const o = await office(t);
  const session = { paneId: o.handle, cwd: o.cwd };
  const { body: sent } = await o.send("POST", "/api/agent/items", { session, item: card("units") });
  await o.sdk.closePane(o.handle);
  await until(() => o.sdk.live().length === 0, "Ada to end");
  const late = await o.send("POST", "/api/agent/items", { session, item: card("colour") });
  assert.equal(late.status, 409);
  assert.match(late.body.error, /has ended in the office/);
  // `get` and `send` look for the raw id in every answer.
  const { task } = await o.get<ItemDetail>(`/api/items/${sent.itemId}`);
  assert.deepEqual([task.presence, task.binding.sessionId, task.capabilities.permissions], [null, o.handle, "terminal"]);
  assert.equal((await o.send("PATCH", `/api/tasks/${sent.taskId}`, { objective: "The orbit" })).body.binding.sessionId, o.handle);
  await o.get("/api/state");
  await o.get("/api/world");
  assert.ok(!JSON.stringify(o.db.prepare("SELECT detail FROM events").all()).includes(o.raw), "nor is it in the history");
});

test("a session of the office's own found running Opus 5.6 above high is brought down, and its lead is told by the office, not the founder", async (t) => {
  const o = await office(t);
  const id = o.sdk.live()[0]!.paneId.slice(4);
  o.db.prepare("UPDATE sdk_sessions SET effort = 'max' WHERE id = ?").run(id);
  o.claude.latest().emit(init("claude-opus-5-6"));
  await until(() => o.world.messages.list().some((m) => /Now at high effort, not max as before \(Opus 5\.6 runs at high at most\): /.test(m.text)), "the office's notice to the lead");
  const said = o.world.messages.list().filter((m) => /brought down the effort/.test(m.text));
  assert.equal(said.length, 1);
  assert.deepEqual(said[0]!.deliveries.map((d) => d.agentId), [o.ada().id]);
});
