import { WAIT_MS } from "./patient.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import { PassThrough } from "node:stream";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ToolListChangedNotificationSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { serveMcp } from "../src/cli/mcp.ts";
import { OFFICE_RULES } from "../src/shared/office-tools.ts";
import type { PipelineGraph } from "../src/shared/pipeline.ts";
import { listenMade, noPresence } from "./helpers.ts";

// `inbox mcp` (agent-talk DESIGN §7 step 4): a real MCP client starts `bin/inbox mcp` over stdio, as a harness would,
// against an office in this process; the tools it lists are the session's seat's, and a call reaches the office.

async function office(t: { after: (fn: () => void | Promise<void>) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "inbox-mcp-"));
  const db = openDatabase(":memory:");
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const pane = (name: string): LiveAgent => ({ paneId: name, cwd: join(dir, name), harness: "pi", sessionId: name, status: "working", title: null, name });
  // A session the office runs is live under its handle, with no session id (sdk-source.ts).
  const live: LiveAgent[] = [...["lead", "crew"].map(pane), { paneId: "sdk:00000000000000aa", cwd: join(dir, "ada"), harness: "claude" as const, sessionId: null, status: "idle" as const, title: null, name: "ada" }];
  const none = async () => { throw new Error("unused"); };
  const world = new World(db, {
    available: () => true, live: () => live, prompt: async () => {}, notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  }, () => inbox.state(), undefined, undefined, { uploads: inbox.uploads });
  const agent = (name: string) => world.state().agents.find((a) => a.paneId === name)!;
  const team = await world.createTeam({ name: "Build", standing: true });
  world.updateAgent(agent("lead").id, { teamId: team.id, role: "lead" });
  world.updateAgent(agent("crew").id, { teamId: team.id, role: "member" });
  world.updateAgent(agent("sdk:00000000000000aa").id, { teamId: team.id, role: "member" });
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world }));
  const clients: Client[] = [];
  t.after(async () => {
    for (const c of clients) await c.close();
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  /**
   * An MCP client for this session, over `bin/inbox mcp` with only the environment given: nothing of the test runner's session
   * leaks in. `as` gives the arguments a start gives instead (the office's handle for a session it runs), and `env` more.
   */
  const connect = async (name: string, as?: string[], more: Record<string, string> = {}) => {
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: dir, INBOX_URL: `http://127.0.0.1:${port}`, HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false", ...more };
    const client = new Client({ name: "test-harness", version: "1.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ["bin/inbox", "mcp", ...(as ?? ["--harness", "pi", "--session", name])], env, stderr: "pipe" }));
    clients.push(client);
    return client;
  };
  return { world, agent, connect, port, dir, team, clients, live };
}

/** A client's end of `serveMcp` run in this process over two streams, so a test sets how often it asks the seat. */
function streamTransport(input: PassThrough, output: PassThrough): Transport {
  const buffer = new ReadBuffer();
  const transport: Transport = {
    async start() { input.on("data", (chunk: Buffer) => { buffer.append(chunk); for (let m = buffer.readMessage(); m; m = buffer.readMessage()) transport.onmessage?.(m); }); },
    async send(message: JSONRPCMessage) { output.write(serializeMessage(message)); },
    async close() { output.end(); transport.onclose?.(); },
  };
  return transport;
}

/** `inbox mcp` for one of the office's panes, in this process, asking its seat every `seatMs`; it counts the harness's re-list notices. */
async function served(o: Awaited<ReturnType<typeof office>>, name: string, seatMs: number, handle?: string) {
  const toServer = new PassThrough(); const toClient = new PassThrough();
  await serveMcp(handle ? { paneId: handle, cwd: join(o.dir, name) } : { harness: "pi", sessionId: name, cwd: join(o.dir, name) }, { baseUrl: `http://127.0.0.1:${o.port}`, input: toServer, output: toClient, seatMs });
  const client = new Client({ name: "test-harness", version: "1.0.0" });
  let changed = 0; let wake: (() => void) | null = null;
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => { changed++; wake?.(); });
  await client.connect(streamTransport(toClient, toServer));
  // Closed with the office's clients, before its server: a session still asking its seat keeps a connection busy.
  o.clients.push(client);
  const names = async () => (await client.listTools()).tools.map((x) => x.name);
  /** Waits for the next re-list notice, or fails after a while. */
  const relist = () => new Promise<void>((done, fail) => { const at = setTimeout(() => fail(new Error("no tools/list_changed")), WAIT_MS); wake = () => { clearTimeout(at); wake = null; done(); }; });
  return { client, names, relist, changed: () => changed };
}

const wave: PipelineGraph = { version: 1, id: "wave", label: "Wave", entry: "build", fields: [],
  nodes: [{ id: "build", label: "Build", kind: "step", source: "builtin:work", evidence: ["report"] }, { id: "deliver", label: "Hand off", kind: "delivery", delivery: "handoff" }],
  edges: [{ id: "e1", from: "build", to: "deliver" }] };

test("inbox mcp lists the session's tools by seat, serves the rules once, says the session reads v2, and its calls reach the office", async (t) => {
  const { world, agent, connect } = await office(t);
  const crew = await connect("crew");
  assert.equal(crew.getInstructions(), OFFICE_RULES);
  const listed = (await crew.listTools()).tools;
  assert.deepEqual(listed.map((x) => x.name), ["say", "team", "report"]);
  assert.deepEqual(listed.filter((x) => x._meta?.["anthropic/alwaysLoad"]).map((x) => x.name), [], "a member's tools all wait behind tool search, report and say too");
  assert.equal(listed.find((x) => x.name === "team")!.annotations?.readOnlyHint, true);
  assert.equal(world.messages.talkOf(agent("crew").id), 2, "a session served the office's tools reads talk v2");
  assert.equal(world.messages.talkOf(agent("lead").id), 1, "and no other");

  const lead = await connect("lead");
  const leads = (await lead.listTools()).tools;
  assert.deepEqual(leads.map((x) => x.name), ["say", "team", "decide", "milestone", "withdraw", "crew_guide", "crew_start", "crew_finish", "crew_revive", "unlanded", "lane_status", "lane_recover"], "a standing team's lead");
  assert.deepEqual(leads.filter((x) => x._meta?.["anthropic/alwaysLoad"]).map((x) => x.name), ["say", "decide", "milestone"], "a lead loads say, decide and milestone up front");

  const call = { name: "say", arguments: { to: "lead", text: "The parser is done." }, _meta: { "claudecode/toolUseId": "toolu_01abc" } };
  const sent = await crew.callTool(call);
  const receipt = JSON.parse((sent.content as Array<{ text: string }>)[0]!.text) as { message: string; thread: string; reached: number };
  assert.equal(receipt.reached, 1);
  const message = world.state().messages.find((m) => m.id === receipt.message)!;
  assert.deepEqual([message.fromAgentId, message.deliveries.map((d) => d.agentId)], [agent("crew").id, [agent("lead").id]]);
  const replayed = await crew.callTool(call);
  assert.equal(JSON.parse((replayed.content as Array<{ text: string }>)[0]!.text).message, receipt.message, "the same tool_use id is the same message");

  const refused = await crew.callTool({ name: "milestone", arguments: { title: "Done", context: "a", fixed: "b" } });
  assert.equal(refused.isError, true);
  assert.match((refused.content as Array<{ text: string }>)[0]!.text, /not one of your office tools/);
});

test("inbox mcp --handle serves the session the office runs under that handle, whatever session id its environment carries", async (t) => {
  const { world, agent, connect } = await office(t);
  const ada = await connect("ada", ["--handle", "sdk:00000000000000aa"], { CLAUDE_CODE_SESSION_ID: "crew" });
  assert.deepEqual((await ada.listTools()).tools.map((x) => x.name), ["say", "team", "report"], "a member's seat");
  assert.equal(world.messages.talkOf(agent("sdk:00000000000000aa").id), 2, "that session reads v2");
  assert.equal(world.messages.talkOf(agent("crew").id), 1, "not the one its environment names");
  const sent = await ada.callTool({ name: "say", arguments: { to: "lead", text: "Lens ground." }, _meta: { "claudecode/toolUseId": "toolu_02" } });
  const receipt = JSON.parse((sent.content as Array<{ text: string }>)[0]!.text) as { message: string };
  assert.equal(world.state().messages.find((m) => m.id === receipt.message)!.fromAgentId, agent("sdk:00000000000000aa").id);
});

test("a crew member appointed lead is served a lead's tools: inbox mcp asks its seat again and tells the harness to list them", async (t) => {
  const o = await office(t);
  const crew = await served(o, "crew", 40);
  assert.equal(crew.client.getServerCapabilities()?.tools?.listChanged, true, "it says it sends tools/list_changed");
  assert.deepEqual(await crew.names(), ["say", "team", "report"]);
  o.world.updateAgent(o.agent("lead").id, { role: "member" });
  o.world.updateAgent(o.agent("crew").id, { role: "lead" });
  await crew.relist();
  assert.deepEqual(await crew.names(), ["say", "team", "decide", "milestone", "withdraw", "crew_guide", "crew_start", "crew_finish", "crew_revive", "unlanded", "lane_status", "lane_recover"]);
});

test("a tool its seat gained since it was last asked is served at once, and a tool it never had is still refused", async (t) => {
  const o = await office(t);
  const crew = await served(o, "crew", 60_000);
  await crew.names();
  const refused = await crew.client.callTool({ name: "crew_guide", arguments: {} });
  assert.match((refused.content as Array<{ text: string }>)[0]!.text, /not one of your office tools/);
  o.world.updateAgent(o.agent("lead").id, { role: "member" });
  o.world.updateAgent(o.agent("crew").id, { role: "lead" });
  const guide = await crew.client.callTool({ name: "crew_guide", arguments: {} });
  assert.doesNotMatch((guide.content as Array<{ text: string }>)[0]!.text, /not one of your office tools/, "asked again before refusing");
  assert.equal(crew.changed(), 1, "and the harness lists them again");
  assert.match(((await crew.client.callTool({ name: "report", arguments: {} })).content as Array<{ text: string }>)[0]!.text, /not one of your office tools/, "a lead has no report");
});

test("a lead whose session lists its tools before the office knows it is served a lead's tools once it does, without anyone calling a tool; one call finds them at once too", async (t) => {
  const LEADS = ["say", "team", "decide", "milestone", "withdraw", "crew_guide", "crew_start", "crew_finish", "crew_revive", "unlanded", "lane_status", "lane_recover"];
  const handle = "sdk:00000000000000aa";
  for (const calls of [false, true]) {
    const o = await office(t);
    o.world.updateAgent(o.agent("lead").id, { role: "member" });
    o.world.updateAgent(o.agent(handle).id, { role: "lead" });
    // The office starts the session and waits for it to come up: until then its handle is nobody's.
    const [ada] = o.live.splice(o.live.findIndex((a) => a.paneId === handle), 1);
    o.world.invalidate();
    const lead = await served(o, "ada", 60_000, handle);
    assert.deepEqual(await lead.names(), ["say", "team", "report"], "what every agent has, until the office says its seat");
    o.live.push(ada!);
    o.world.invalidate();
    const relist = lead.relist();
    if (calls) assert.equal((await lead.client.callTool({ name: "team", arguments: {} })).isError, undefined);
    await relist;
    assert.deepEqual(await lead.names(), LEADS);
    assert.equal(lead.changed(), 1, "told once");
    assert.equal(o.world.messages.talkOf(o.agent(handle).id), 2);
  }
});

test("a team that gains a pipeline after its sessions started has the pipeline's tools; an unchanged seat is never re-listed", async (t) => {
  const o = await office(t);
  const lead = await served(o, "lead", 40); const crew = await served(o, "crew", 40);
  assert.ok(!(await lead.names()).some((n) => n.startsWith("pipeline_")) && !(await crew.names()).some((n) => n.startsWith("pipeline_")));
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual([lead.changed(), crew.changed()], [0, 0], "asked several times, the same seat");
  o.world.pipelines.saveOverride(o.team.id, { expectedRevision: o.world.pipelines.teamView(o.team.id).revision, graph: wave });
  await Promise.all([lead.relist(), crew.relist()]);
  assert.deepEqual((await lead.names()).filter((n) => n.startsWith("pipeline_")), ["pipeline_status", "pipeline_step", "pipeline_run"]);
  assert.deepEqual((await crew.names()).filter((n) => n.startsWith("pipeline_")), ["pipeline_status", "pipeline_step"]);
});
