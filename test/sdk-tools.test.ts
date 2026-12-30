// The office's tools in a session the office runs (agent-talk §7 step 13, with sdk-host step 10). A start on talk v2 gives an
// SDK session the same `inbox mcp` server a terminal's start gives, bound to the session by its handle, and no other server
// or tool. crew_start runs a v2 rule's member in the office with them and types its task in v2 from the start; a move keeps
// them both ways; what is said to the session is stamped with who said it, and claude's replay of one uuid is the receipt
// of every delivery that rode it. Claude is the scripted stand-in and herdr a fake: no process, no model.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentSource, LiveAgent } from "../src/server/agent-source.ts";
import { AgentSources } from "../src/server/agent-sources.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { OFFICE_TAG_RULES } from "../src/server/leadrole.ts";
import { SessionFiles } from "../src/server/models.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { Moves } from "../src/server/sdk/move.ts";
import { type Person, SdkSource, sdkStart } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { officeToolsFlags } from "../src/server/talkflags.ts";
import { World } from "../src/server/world.ts";
import { serviceUrl } from "../src/shared/agent-client.ts";
import type { CrewTree } from "../src/shared/crewtree.ts";
import { OFFICE_TOOLS } from "../src/shared/office-tools.ts";
import { INBOX_BIN } from "../src/shared/pipeline-cli.ts";
import { git, noPresence } from "./helpers.ts";
import { type ClaudeScript, answering, scriptedClaude } from "./scripted-claude.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const nobody = (home: string): Person => ({ executable: "/nonexistent/claude", env: { HOME: home, PATH: "/usr/bin:/bin" }, home, rules: RULES });
const TAG_RULE = OFFICE_TAG_RULES.split(";")[0]!;
const OFFICE_SERVER = { command: INBOX_BIN, args: ["mcp"], env: { INBOX_URL: serviceUrl() } };
const input = (m: SDKUserMessage) => (typeof m.message.content === "string" ? m.message.content : JSON.stringify(m.message.content));

/** An office with SDK sessions over the scripted claude, herdr a fake with the agents in `live`. */
function office(t: TestContext, opts: { script?: ClaudeScript; live?: LiveAgent[]; receiptMs?: number; officeOn?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sdk-tools-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const live = opts.live ?? [];
  const started: Array<{ paneId: string; name: string; args: string[] }> = [];
  let panes = 0;
  const herdr: AgentSource & { openPane(cwd: string, beside: string | null, label: string): Promise<string> } = {
    available: () => true,
    live: () => live,
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: `w9:p${++panes}` };
    },
    removeWorktree: async () => {},
    openPane: async () => `p-new-${++panes}`,
    startAgent: async (paneId, name, harness, args) => {
      started.push({ paneId, name, args });
      const resume = args.indexOf("--resume");
      live.push({ paneId, harness, sessionId: resume >= 0 ? args[resume + 1]! : null, cwd: root, status: "idle", title: null, name });
    },
    closePane: async (paneId) => {
      const at = live.findIndex((l) => l.paneId === paneId);
      if (at >= 0) live.splice(at, 1);
    },
  };
  const claude = scriptedClaude(opts.script ?? answering());
  const sessions = new SdkSessions(db, join(root, "sessions"));
  const sdk = new SdkSource(sessions, {
    runtime: { person: async () => nobody(root), connect: async () => ({ detach: () => {} }), query: claude.query },
    receiptMs: opts.receiptMs ?? 2000,
    driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 },
    release: { releaseMs: 50, pollMs: 5 },
  });
  t.after(() => sdk.stop());
  const crew = new CrewTreeStore(root, { piStore: join(root, "none.json"), office: () => opts.officeOn ?? false });
  const inbox = new Inbox(db, join(root, "files"), noPresence);
  let moves!: Moves;
  const world = new World(db, new AgentSources(herdr, sdk), () => inbox.state(), undefined, new SessionFiles({ claude: join(root, ".claude", "projects"), codex: join(root, "none") }), { decisions: inbox, crew, moves: () => moves });
  moves = new Moves({ terminal: herdr, office: sdk, agents: () => world.state().agents, preview: () => true, talk: (id) => world.messages.talkOf(id), goneMs: 200, pollMs: 5 });
  return { root, db, sessions, claude, sdk, crew, world, moves, started };
}

test("sdkStart takes a v2 start's tool flags, the office's own server and tools, and refuses any other server or tool", () => {
  const flags = officeToolsFlags();
  assert.deepEqual(sdkStart(["--model", "opus", "--append-system-prompt", "Brief.", ...flags]).tools,
    { server: OFFICE_SERVER, allowed: OFFICE_TOOLS.map((tool) => `mcp__office__${tool.name}`) });
  assert.equal(sdkStart(["--model", "opus"]).tools, null, "a start on today's talk has none");

  const office = OFFICE_SERVER;
  const config = (servers: unknown) => ["--mcp-config", JSON.stringify({ mcpServers: servers })];
  const notOurs = /only the office's own tool server \(inbox mcp\)/;
  const refused: Array<[string[], RegExp]> = [
    [config({ office, more: office }), notOurs],
    [config({ tools: office }), notOurs],
    [config({ office: { ...office, command: "/bin/sh" } }), notOurs],
    [config({ office: { ...office, args: ["mcp", "--harness", "claude", "--session", "someone"] } }), notOurs],
    [config({ office: { ...office, env: { ...office.env, NODE_OPTIONS: "--require /tmp/x.js" } } }), notOurs],
    [config({ office: { type: "http", url: "http://127.0.0.1:1/mcp" } }), notOurs],
    [["--mcp-config", "{"], /--mcp-config is not JSON/],
    [[...flags.slice(0, 2), "--allowedTools", "mcp__office__say,Bash"], /pre-allows only the office's own tools, not Bash/],
    [[...flags.slice(0, 2), "--allowedTools", "mcp__other__run"], /not mcp__other__run/],
    [["--allowedTools", "mcp__office__say"], /no --mcp-config gives their server/],
  ];
  for (const [args, why] of refused) assert.throws(() => sdkStart(args), why, args.join(" "));
});

test("a session started on a v2 start runs the office's tools bound to its handle and pre-allowed, never by its raw id; a v1 start has none", async (t) => {
  const o = office(t);
  const v2 = o.sdk.open(o.root);
  await o.sdk.startAgent(v2, "Ada", "claude", ["--model", "opus", "--append-system-prompt", "Brief.", ...officeToolsFlags()]);
  const options = o.claude.latest().options;
  assert.deepEqual(options.mcpServers, { office: { ...OFFICE_SERVER, args: ["mcp", "--handle", v2] } }, "inbox mcp serves this session, whoever calls");
  assert.ok(options.allowedTools?.includes("mcp__office"), "every office tool runs without a prompt");
  for (const tool of OFFICE_TOOLS) assert.ok(options.allowedTools?.includes(`mcp__office__${tool.name}`), tool.name);
  assert.deepEqual([options.strictMcpConfig, options.settingSources], [true, []], "and no server of the person's own");
  assert.ok(!JSON.stringify(options.mcpServers).includes(o.sessions.get(v2.slice(4))!.sessionId!), "the raw session id is not how it is named");

  const v1 = o.sdk.open(o.root);
  await o.sdk.startAgent(v1, "Bea", "claude", ["--model", "opus"]);
  assert.equal(o.claude.latest().options.mcpServers, undefined);
});

test("crew_start runs a v2 rule's member in the office with the office's tools and the v2 brief, and types its task in v2 from the start", async (t) => {
  const o = office(t, { officeOn: true });
  const repo = join(o.root, "repo");
  git(o.root, "init", "-q", "-b", "main", repo);
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  const lead = { harness: "claude" as const, sessionId: "lead", cwd: repo };
  const { team } = await o.world.createDesktopTeam(lead, { name: "Atlas" });
  const leadName = o.world.state().agents.find((a) => a.teamId === team.id && a.role === "lead")!.name;
  o.crew.save(((tree: CrewTree) => ({ ...tree, rules: tree.rules.map((r, i) => (i === 0 ? { ...r, use: { ...r.use!, backend: "sdk" as const, talk: 2 as const } } : r)) }))(structuredClone(o.crew.state().tree)));
  assert.match(o.crew.text({ tools: true }), /1\. When: .*\n.*with the office's tools, as a session in the office \(no terminal\)/, "the guide offers it");

  const s = await o.world.startCrew(lead, { task: "Grind the lens.", rule: "1", writes: ["src/lens*"], shared: true });
  assert.match(s.paneId, /^sdk:[0-9a-f]{16}$/);
  assert.equal(s.talk, 2);
  const options = o.claude.latest().options;
  assert.deepEqual(options.mcpServers?.office, { ...OFFICE_SERVER, args: ["mcp", "--handle", s.paneId] });
  const prompt = JSON.stringify(options.systemPrompt);
  assert.match(prompt, /You are a member of Atlas's crew/);
  assert.ok(!prompt.includes(TAG_RULE), "v2's rules come with its tools");

  await o.world.react();
  const [task] = o.claude.latest().inputs;
  assert.match(input(task!), new RegExp(`^<office thread=${s.thread} from=${leadName} role=lead authority=agent>\nGrind the lens\\.\n\nWrites: src/lens\\*$`),
    "typed in v2 before its tools first say so, a colleague's message");
  assert.deepEqual([task!.origin?.kind, task!.priority], ["peer", "later"]);
  assert.equal(o.world.messages.message(o.world.messages.list().find((m) => m.thread === s.thread)!.id).deliveries[0]!.state, "delivered");
});

test("one uuid carries a batch: claude's replay of it delivers every message in it, said by the founder as the human, steering; with no replay yet they wait to be read together", async (t) => {
  for (const takesIn of [true, false]) {
    const o = office(t, { script: takesIn ? answering() : { onInput: () => {} }, receiptMs: 300 });
    const handle = o.sdk.open(o.root);
    await o.sdk.startAgent(handle, "Ada", "claude", []);
    const ada = o.world.state().agents.find((a) => a.paneId === handle)!;
    const one = o.world.messages.tell(ada.id, { text: "First." });
    const two = o.world.messages.tell(ada.id, { text: "Second." });
    await o.world.messages.deliver(o.world.state());
    const inputs = o.claude.latest().inputs;
    assert.equal(inputs.length, 1, "one prompt for both");
    assert.match(input(inputs[0]!), /First\.[\s\S]*Second\./);
    assert.deepEqual([inputs[0]!.origin, inputs[0]!.priority], [{ kind: "human" }, "next"]);
    const states = [one, two].map((m) => o.world.messages.message(m.id).deliveries[0]!);
    if (takesIn) assert.deepEqual(states.map((d) => d.state), ["delivered", "delivered"]);
    else {
      assert.deepEqual(states.map((d) => [d.state, d.onItsWay, d.error]), [["sending", true, null], ["sending", true, null]]);
    }
  }
});

test("a session on v2 keeps the office's tools when it moves into the office and back, with no v1 tag rules; one on today's talk gets none", async (t) => {
  const SID = "6f1c2b9e-0d3a-4c51-9a7e-2b8f4d0e1a33";
  const live: LiveAgent[] = [];
  const o = office(t, { live });
  live.push({ paneId: "p-ada", harness: "claude", sessionId: SID, cwd: o.root, status: "idle", title: null, name: "Ada" });
  const folder = join(o.root, ".claude", "projects", encodeClaudeProjectDir(o.root));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${SID}.jsonl`), `${JSON.stringify({ type: "user", sessionId: SID, message: { role: "user", content: "hello" } })}\n${JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { model: "claude-opus-5-6", content: [] }, effort: "high" })}\n`);
  o.world.invalidate();
  const ada = () => o.world.state().agents.find((a) => a.name === name)!;
  const name = o.world.state().agents.find((a) => a.paneId === "p-ada")!.name;
  o.world.messages.setTalk(ada(), 2);

  await o.moves.move(ada().id, "office");
  const options = o.claude.latest().options;
  assert.equal(options.resume, SID);
  assert.deepEqual(options.mcpServers?.office, { ...OFFICE_SERVER, args: ["mcp", "--handle", ada().paneId] });
  assert.ok(!JSON.stringify(options.systemPrompt).includes(TAG_RULE));

  await o.moves.move(ada().id, "terminal");
  const args = o.started.at(-1)!.args;
  assert.deepEqual(args.slice(-4), ["--resume", SID, "--system-prompt-snapshot", "off"]);
  const flags = officeToolsFlags();
  assert.deepEqual(args.slice(args.indexOf("--mcp-config"), args.indexOf("--mcp-config") + 4), flags, "its tools in its terminal too");
  assert.equal(args[args.indexOf("--append-system-prompt") + 1], "", "and no v1 tag rules");

  o.world.messages.setTalk(ada(), 1);
  await o.moves.move(ada().id, "office");
  assert.equal(o.claude.latest().options.mcpServers, undefined, "today's talk: no tools");
  assert.ok(JSON.stringify(o.claude.latest().options.systemPrompt).includes(TAG_RULE), "and today's tag rules");
});
