import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import reviewInbox, { RULES_SECTION, TALK_FLAG } from "../integrations/pi/review-inbox.ts";
import { validateCrewTree, type CrewChoice } from "../src/shared/crewtree.ts";
import { OFFICE_RULES } from "../src/shared/office-tools.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { OFFICE_TAG_RULES } from "../src/server/leadrole.ts";
import { briefArgument, briefFlags } from "../src/server/briefs.ts";
import { codexOfficeServer, talkFlags, tomlString } from "../src/server/talkflags.ts";
import { serviceUrl } from "../src/shared/agent-client.ts";
import { INBOX_BIN } from "../src/shared/pipeline-cli.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { git, listenMade, noPresence } from "./helpers.ts";

// Starting on talk v2 (agent-talk DESIGN §4, §7 step 6): a crew-tree choice says `talk: 2`, off by default; its start
// gives the session the office's tools (Claude: inbox mcp; Pi: --inbox-talk 2, read by the office's Pi extension).

const CLAUDE: CrewChoice = { harness: "claude", model: "opus", effort: "high" };
const PI: CrewChoice = { harness: "pi", model: "openai-codex/gpt-6-astra", effort: "high" };

function crewStore(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "talk-start-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new CrewTreeStore(dir, { piStore: join(dir, "none.json") });
}

/** The words a shell makes of a printed start command's arguments, one per line (printf only, nothing started). */
const shellWords = (args: string) => execFileSync("sh", ["-c", `printf '%s\\n' ${args}`], { encoding: "utf8" }).trimEnd().split("\n");

test("talk: 2 on a crew-tree choice is kept, checked, and its start command gives the office's tools; without it the command is today's", (t) => {
  const crew = crewStore(t);
  const tree = structuredClone(crew.state().tree);
  assert.ok(JSON.stringify(tree).indexOf('"talk"') < 0, "off by default");
  tree.rules = [
    { id: "ui", when: "UI work", use: { ...CLAUDE, talk: 2 }, backup: PI },
    { id: "second", when: "A second view", use: { ...PI, talk: 2 }, backup: CLAUDE },
    { id: "plain", when: "Anything else", use: CLAUDE, backup: PI },
  ];
  assert.deepEqual(validateCrewTree({ ...tree, rules: [{ ...tree.rules[0]!, use: { ...CLAUDE, talk: 3 } }] }, crew.catalog()).map((p) => p.path), ["rules.0.use.talk"]);
  const saved = crew.save(tree).tree;
  assert.deepEqual(saved.rules.map((r) => r.use?.talk), [2, 2, undefined]);
  const text = crew.text();
  const starts = text.split("\n").filter((l) => l.includes("Start: ")).map((l) => l.trim().slice("Start: ".length));
  const prefix = (harness: string) => `herdr agent start <name> --kind ${harness} --pane "$P" -- `;
  assert.match(text, /Use: Opus 5\.6, high effort, in Claude Code, with the office's tools/);
  assert.equal(starts[2], `${prefix("claude")}--model opus --effort high`, "a choice without talk starts as today");
  assert.equal(starts[1], `${prefix("pi")}--model openai-codex/gpt-6-astra:high --inbox-talk 2`);
  const claude = shellWords(starts[0]!.slice(prefix("claude").length));
  assert.deepEqual(claude.slice(0, 4), ["--model", "opus", "--effort", "high"]);
  const config = JSON.parse(claude[claude.indexOf("--mcp-config") + 1]!) as { mcpServers: { office: { command: string; args: string[] } } };
  assert.match(config.mcpServers.office.command, /bin\/inbox$/);
  assert.deepEqual(config.mcpServers.office.args, ["mcp"]);
  assert.ok(claude[claude.indexOf("--allowedTools") + 1]!.split(",").includes("mcp__office__say"));
});

/** A standing team's lead started through a fake herdr in a real repository, on the crew tree's lead choice. */
async function leadStart(t: TestContext, use: CrewChoice, backup: CrewChoice): Promise<string[]> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "talk-lead-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "shuttle");
  execFileSync("git", ["init", "-q", "-b", "dev", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const crew = new CrewTreeStore(dir, { piStore: join(dir, "none.json") });
  const tree = structuredClone(crew.state().tree);
  crew.save({ ...tree, lead: { use, backup } });
  const started: string[][] = [];
  const none = async () => { throw new Error("unused"); };
  const source: AgentSource = {
    available: () => true, live: () => [], prompt: async () => {}, notify: async () => {},
    createWorktree: none, closePane: async () => {}, removeWorktree: async () => {},
    openPane: async () => "w1:p9",
    startAgent: async (_pane, _name, _harness, args) => void started.push(args),
  };
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(dir, "files"), presence);
  const world = new World(db, source, () => inbox.state(), undefined, undefined, { crew });
  await world.createTeam({ name: "Cosmology", standing: true, repository: root });
  assert.equal(started.length, 1);
  return started[0]!;
}

const prompt = (args: string[]) => args[args.indexOf("--append-system-prompt") + 1] ?? "";
const TAG_RULE = OFFICE_TAG_RULES.split(";")[0]!;

test("a lead whose crew-tree choice is on talk v2 starts with the office's tools and without the v1 tag rules", async (t) => {
  const v1 = await leadStart(t, CLAUDE, PI);
  assert.ok(!v1.includes("--mcp-config") && !v1.includes(`--${TALK_FLAG}`));
  assert.ok(prompt(v1).includes(TAG_RULE), "today's lead keeps the tag rules");
  const claude = await leadStart(t, { ...CLAUDE, talk: 2 }, PI);
  assert.ok(claude.includes("--mcp-config") && claude.includes("--allowedTools"));
  assert.ok(!prompt(claude).includes(TAG_RULE));
  assert.match(prompt(claude), /You lead the standing team "Cosmology"/, "the rest of its brief is there");
  const pi = await leadStart(t, { ...PI, talk: 2 }, CLAUDE);
  assert.deepEqual(pi.slice(pi.indexOf(`--${TALK_FLAG}`), pi.indexOf(`--${TALK_FLAG}`) + 2), [`--${TALK_FLAG}`, "2"]);
  assert.ok(!pi.includes("--mcp-config"));
  assert.ok(!prompt(pi).includes(TAG_RULE));
});

/** A real office over HTTP with a team Build (lead and crew) as Pi sessions, and Pi's extension API faked around the extension. */
async function piOffice(t: TestContext, flag: string | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "talk-pi-"));
  const db = openDatabase(":memory:");
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const pane = (name: string): LiveAgent => ({ paneId: name, cwd: join(dir, name), harness: "pi", sessionId: name, status: "idle", title: null, name });
  const none = async () => { throw new Error("unused"); };
  const world = new World(db, {
    available: () => true, live: () => [pane("build-lead"), pane("build-crew")], prompt: async () => {}, notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  }, () => inbox.state(), undefined, undefined, { uploads: inbox.uploads });
  const agent = (name: string) => world.state().agents.find((a) => a.paneId === name)!;
  const build = await world.createTeam({ name: "Build", standing: true });
  world.updateAgent(agent("build-lead").id, { teamId: build.id, role: "lead" });
  world.updateAgent(agent("build-crew").id, { teamId: build.id, role: "member" });
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world })) as { server: Server; port: number };
  // This office, and no herdr pane of whoever runs the tests: the extension names its pane when herdr runs it.
  const before = { url: process.env.INBOX_URL, pane: process.env.HERDR_PANE_ID };
  process.env.INBOX_URL = `http://127.0.0.1:${port}`;
  delete process.env.HERDR_PANE_ID;

  const handlers = new Map<string, (...args: any[]) => any>();
  const tools = new Map<string, { execute: (...args: any[]) => Promise<{ content: Array<{ text: string }> }> }>();
  let active = ["read", "bash", "review_submit", "review_activity"];
  let loadouts = 0; // setActiveTools calls
  const ctx = { cwd: join(dir, "build-crew"), sessionManager: { getSessionFile: () => "build-crew", getEntries: () => [] }, isIdle: () => true };
  const api = {
    on: (name: string, handler: (...args: any[]) => any) => void handlers.set(name, handler),
    registerTool: (tool: { name: string; execute: (...args: any[]) => Promise<any> }) => void tools.set(tool.name, tool),
    registerFlag: () => {}, getFlag: (name: string) => (name === TALK_FLAG ? flag : undefined),
    getActiveTools: () => active, setActiveTools: (names: string[]) => { loadouts++; active = names; },
    getThinkingLevel: () => "high", setThinkingLevel: () => {}, getSessionName: () => "build-crew",
    appendEntry: () => {}, sendUserMessage: () => {},
  };
  reviewInbox(api as unknown as Parameters<typeof reviewInbox>[0]);
  handlers.get("session_start")!({}, ctx);
  t.after(async () => {
    handlers.get("session_shutdown")!({}, ctx);
    if (before.url === undefined) delete process.env.INBOX_URL; else process.env.INBOX_URL = before.url;
    if (before.pane !== undefined) process.env.HERDR_PANE_ID = before.pane;
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const settled = async () => { for (let i = 0; i < 100 && (flag === "2" ? !tools.has("say") : i < 5); i++) await new Promise((r) => setTimeout(r, 20)); };
  const run = async (name: string, id: string, args: Record<string, unknown>) => (await tools.get(name)!.execute(id, args, undefined, undefined, ctx)).content[0]!.text;
  const sections = () => { const options = { sections: {} as Record<string, string> }; handlers.get("before_agent_start")!({ systemPromptOptions: options }, ctx); return options.sections; };
  /** A run starting, as Pi starts one: it waits for the handler. */
  const start = async () => { const options = { sections: {} as Record<string, string> }; await handlers.get("before_agent_start")!({ systemPromptOptions: options }, ctx); return options.sections; };
  return { world, agent, tools, active: () => active, loadouts: () => loadouts, settled, run, sections, start };
}

test("a Codex start carries its brief as developer instructions; on talk v2 it also gets inbox mcp through Codex's own config overrides, its tools pre-approved, its pane passed through, and the rules in its brief", () => {
  const brief = `You are a member of Atlas's crew. ${OFFICE_TAG_RULES}`;
  const instructions = (flags: string[]) => {
    assert.equal(flags[0], "-c", "Codex has no appended prompt: its brief is a config override");
    assert.ok(flags[1]!.startsWith("developer_instructions="));
    return JSON.parse(flags[1]!.slice("developer_instructions=".length)) as string;
  };
  assert.deepEqual(talkFlags("codex", 1), []);
  const v1 = briefFlags("codex", "/w", brief, 1);
  assert.equal(v1.length, 2, "no office tools on v1");
  assert.equal(instructions(v1), briefArgument(brief), "v1 is the brief as every harness gets it");

  const flags = talkFlags("codex", 2);
  assert.ok(flags.every((f, i) => (i % 2 === 0 ? f === "-c" : f.startsWith("mcp_servers.office."))), "only the office server's keys, each a -c override");
  const set = Object.fromEntries(flags.filter((_, i) => i % 2).map((f) => [f.slice("mcp_servers.office.".length, f.indexOf("=")), JSON.parse(f.slice(f.indexOf("=") + 1))]));
  assert.deepEqual(set, {
    command: INBOX_BIN,
    args: ["mcp"],
    "env.INBOX_URL": serviceUrl(), // it reaches this office
    env_vars: ["HERDR_PANE_ID"], // inbox mcp tells its session by the pane, which Codex would not pass
    default_tools_approval_mode: "approve", // never a question for an office tool
  }, "every value reads back as JSON");
  assert.deepEqual(codexOfficeServer(), { command: INBOX_BIN, args: ["mcp"], env: { INBOX_URL: serviceUrl() }, env_vars: ["HERDR_PANE_ID"], default_tools_approval_mode: "approve" }, "the same server in Codex's config shape");

  const started = briefFlags("codex", "/w", brief, 2);
  assert.deepEqual(started.slice(2), flags);
  const v2 = instructions(started);
  assert.ok(!v2.includes(briefArgument(OFFICE_TAG_RULES)), "no v1 tag rules");
  assert.ok(v2.startsWith("You are a member of Atlas's crew.") && v2.endsWith(briefArgument(OFFICE_RULES)), "the rules in its brief: Codex shows no sign of giving a server's instructions to its model");
  assert.ok(!briefFlags("claude", "/w", brief, 2).join(" ").includes(briefArgument(OFFICE_RULES)), "Claude reads them from the server, once");
});

test("a Codex override's string is TOML: JSON's escapes, and a DEL or a lone surrogate as TOML allows", () => {
  for (const text of ['plain', 'quote " and \\ back', "line\nbreak\ttab", "ctl\u0001\u001f", "emoji 🙂 é", "$(y) `z` ${x}"]) {
    assert.equal(JSON.parse(tomlString(text)), text, text);
  }
  assert.equal(tomlString("a\u007Fb"), '"a\\u007Fb"', "TOML refuses a raw DEL in a basic string");
  assert.equal(tomlString("a\uD800b"), '"a\uFFFDb"', "TOML has no escape for a lone surrogate");
  assert.equal(tomlString("🙂"), '"🙂"', "a pair is one character, kept");
});

test("Pi started with --inbox-talk 2 says v2, gets its seat's office tools and the rules once; their calls reach the office", async (t) => {
  const o = await piOffice(t, "2");
  await o.settled();
  assert.equal(o.world.messages.talkOf(o.agent("build-crew").id), 2);
  assert.deepEqual([...o.tools.keys()].filter((n) => !n.startsWith("review_")), ["say", "team", "report"], "a crew member's seat");
  assert.deepEqual(o.active(), ["read", "bash", "review_submit", "review_activity", "say", "team", "report"]);
  assert.deepEqual(o.sections(), { [RULES_SECTION]: OFFICE_RULES });
  const said = JSON.parse(await o.run("say", "pi_call_1", { to: "build-lead", text: "Parser done?" })) as { message: string; thread: string };
  assert.equal(JSON.parse(await o.run("say", "pi_call_1", { to: "build-lead", text: "Parser done?" })).message, said.message, "the call id keys it");
  const message = o.world.state().messages.find((m) => m.id === said.message)!;
  assert.deepEqual([message.fromAgentId, message.deliveries.map((d) => d.agentId)], [o.agent("build-crew").id, [o.agent("build-lead").id]]);
  await assert.rejects(o.run("say", "pi_call_2", { to: "nobody-here", text: "Hello?" }), /refused/, "what the office refuses is thrown, as Pi expects");
  await assert.rejects(o.run("report", "pi_call_3", { status: "done", changed: ["a.ts"], why: "Fixed.", verified: [] }), /verified: a done report says what you ran/);
});

test("Pi on a pipeline team runs a check step's commands itself, with the CLI's runner, and the office records them", async (t) => {
  // The office's seat and run, as a team with a pipeline would give them; everything else is the real office.
  const repo = mkdtempSync(join(tmpdir(), "talk-pi-check-"));
  git(repo, "init", "-q"); writeFileSync(join(repo, "value.txt"), "two"); git(repo, "add", "."); git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c");
  const head = git(repo, "rev-parse", "HEAD").trim();
  const graph = { version: 1, id: "g", label: "G", entry: "check", fields: [], nodes: [{ id: "check", label: "Check", kind: "step", evidence: ["check"], command: "cat value.txt && echo checked" }], edges: [] };
  const run = { id: "r1", revision: 3, state: "open", archived: false, graph, steps: [{ nodeId: "check", state: "ready" }], candidate: { head, checkout: repo } };
  const posted: Array<{ path: string; body: Record<string, any> }> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const answer = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    if (path === "/api/agent/team") return answer({ ...(await (await real(input, init)).json()), talk: { role: "crew", features: ["pipeline"] } });
    if (path === "/api/agent/pipeline/status") return answer({ text: "", run });
    if (path === "/api/agent/pipeline/done") { posted.push({ path, body: JSON.parse(String(init!.body)) }); return answer({ ...run, revision: 4, steps: [{ nodeId: "check", state: "done" }] }); }
    return real(input, init);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; rmSync(repo, { recursive: true, force: true }); });
  const o = await piOffice(t, "2");
  await o.settled();
  assert.ok(o.active().includes("pipeline_step"), "its seat's pipeline tools");
  const out = JSON.parse(await o.run("pipeline_step", "pi_call_9", { run: "r1", node: "check", action: "check", complete: true })) as { step: string; ran: string[] };
  assert.equal(out.step, "done");
  assert.match(out.ran[0]!, /^cat value\.txt && echo checked: exit 0 in /);
  const [e] = posted[0]!.body.evidence as Array<{ command: string; exitCode: number; candidate: string; outputTail: string }>;
  assert.deepEqual([e!.command, e!.exitCode, e!.candidate], ["cat value.txt && echo checked", 0, head]);
  assert.match(e!.outputTail, /twochecked/, "run in the run's checkout, by the extension, never by the office");
});

test("Pi asks its seat again as each run starts: a crew member appointed lead runs with a lead's tools, Pi's own as they were", async (t) => {
  const o = await piOffice(t, "2");
  assert.deepEqual(await o.start(), { [RULES_SECTION]: OFFICE_RULES }, "a run before its first seat still has the rules");
  await o.settled();
  const seated = o.loadouts();
  await o.start();
  assert.deepEqual([o.active(), o.loadouts()], [["read", "bash", "review_submit", "review_activity", "say", "team", "report"], seated], "the same seat: its loadout is left alone");
  o.world.updateAgent(o.agent("build-lead").id, { role: "member" });
  o.world.updateAgent(o.agent("build-crew").id, { role: "lead" });
  const sections = await o.start();
  assert.deepEqual(o.active(), ["read", "bash", "review_submit", "review_activity", "say", "team", "decide", "milestone", "withdraw", "crew_guide", "crew_start", "crew_finish", "crew_revive", "unlanded", "lane_status", "lane_recover"], "a standing team's lead, before the run's first request");
  assert.deepEqual(sections, { [RULES_SECTION]: OFFICE_RULES });
});

test("Pi never changes its tools mid-run: a seat that answers only after its run started changes nothing until an idle poll asks again", async (t) => {
  const o = await piOffice(t, "2");
  await o.settled();
  const seated = o.loadouts();
  o.world.updateAgent(o.agent("build-lead").id, { role: "member" });
  o.world.updateAgent(o.agent("build-crew").id, { role: "lead" });
  const real = globalThis.fetch;
  let release = () => {};
  const slow = new Promise<void>((done) => { release = done; });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input).includes("/api/agent/team")) await slow;
    return real(input, init);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  await o.start(); // the office is slow: the run starts without its seat
  release();
  globalThis.fetch = real;
  await new Promise((done) => setTimeout(done, 200));
  assert.deepEqual([o.active().includes("crew_guide"), o.loadouts()], [false, seated], "the run keeps the tools it started with");
  await o.start();
  assert.ok(o.active().includes("crew_guide"), "the next run starts with a lead's tools");
});

test("Pi without the flag stays on today's protocol: no office tools, no rules section, no talk version said", async (t) => {
  const o = await piOffice(t, undefined);
  await o.settled();
  assert.deepEqual([...o.tools.keys()], ["review_submit", "review_activity"]);
  assert.deepEqual(o.sections(), {});
  assert.equal(o.world.messages.talkOf(o.agent("build-crew").id), 1);
});
