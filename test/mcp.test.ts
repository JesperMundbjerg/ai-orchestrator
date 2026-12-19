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
import { OFFICE_RULES } from "../src/shared/office-tools.ts";
import { listenMade, noPresence } from "./helpers.ts";

// `inbox mcp` (agent-talk DESIGN §7 step 4): a real MCP client starts `bin/inbox mcp` over stdio, as a harness would,
// against an office in this process; the tools it lists are the session's seat's, and a call reaches the office.

async function office(t: { after: (fn: () => void | Promise<void>) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "inbox-mcp-"));
  const db = openDatabase(":memory:");
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const pane = (name: string): LiveAgent => ({ paneId: name, cwd: join(dir, name), harness: "pi", sessionId: name, status: "working", title: null, name });
  // A session the office runs is live under its handle, with no session id (sdk-source.ts).
  const live = [...["lead", "crew"].map(pane), { paneId: "sdk:00000000000000aa", cwd: join(dir, "ada"), harness: "claude" as const, sessionId: null, status: "idle" as const, title: null, name: "ada" }];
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
  return { world, agent, connect };
}

test("inbox mcp lists the session's tools by seat, serves the rules once, says the session reads v2, and its calls reach the office", async (t) => {
  const { world, agent, connect } = await office(t);
  const crew = await connect("crew");
  assert.equal(crew.getInstructions(), OFFICE_RULES);
  const listed = (await crew.listTools()).tools;
  assert.deepEqual(listed.map((x) => x.name), ["say", "team", "report"]);
  assert.deepEqual(listed.find((x) => x.name === "say")!._meta, { "anthropic/alwaysLoad": true });
  assert.equal(listed.find((x) => x.name === "team")!._meta, undefined, "team waits behind tool search");
  assert.equal(listed.find((x) => x.name === "team")!.annotations?.readOnlyHint, true);
  assert.equal(world.messages.talkOf(agent("crew").id), 2, "a session served the office's tools reads talk v2");
  assert.equal(world.messages.talkOf(agent("lead").id), 1, "and no other");

  const lead = await connect("lead");
  assert.deepEqual((await lead.listTools()).tools.map((x) => x.name), ["say", "team", "decide", "milestone", "crew_guide", "crew_start", "crew_finish", "crew_revive", "lane_status", "lane_recover"], "a standing team's lead");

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
