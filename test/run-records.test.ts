import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase, sessionKey } from "../src/server/db.ts";
import { encodeClaudeProjectDir, Transcripts } from "../src/server/records/transcripts.ts";
import { localDay, RunRecords, TICK_MS, type Filing } from "../src/server/metrics/runs.ts";
import { tempDir } from "./helpers.ts";

// Office-wide run records (metrics/runs.ts). Every session here is a fake file in a temporary folder; no test reads a
// real transcript, Pi session or Codex rollout.

const ID = "0b9c2f4e-6d1a-4c3b-9e8f-7a6b5c4d3e2f";
const THREAD = "019a0000-1111-7222-8333-444455556666";
const T0 = Date.parse("2026-12-16T12:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const jl = (...rows: object[]) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");

/** Folders by name: …shuttle is FysikLab's repository, …lab the office's, anything else the person's own. */
const byName = (folder: string): Filing => folder.endsWith("lab") ? { root: "/repos/lab", repo: "lab", project: "lab", rules: { checks: [], scripts: [] } }
  : folder.endsWith("shuttle") ? { root: "/repos/shuttle", repo: "shuttle", project: "fysiklab", rules: { checks: [], scripts: ["test", "check"] } }
  : { root: "/repos/mine", repo: "mine", project: "mine", rules: { checks: [], scripts: [] } };

function setup(t: TestContext, filing: (folder: string) => Filing | null = byName) {
  const dir = tempDir(t, "runs");
  const projects = join(dir, "home/.claude/projects");
  const cwd = join(dir, "work/shuttle");
  const pi = join(dir, "home/.pi/agent/sessions");
  const codex = join(dir, "home/.codex/sessions");
  mkdirSync(join(projects, encodeClaudeProjectDir(cwd)), { recursive: true });
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const clock = { ms: T0 + 86400_000 };
  const transcripts = new Transcripts({ db, dir: join(dir, "data/transcripts"), claudeProjects: projects, now: () => new Date(clock.ms), log: () => {} });
  const officePi = join(dir, "data/sessions/pi");
  const runs = new RunRecords({ db, copyPath: (id, g) => transcripts.copyPath("claude", id, g), keptSubagents: (id) => transcripts.subagentsPath("claude", id), claudeProjects: projects, piRoots: [pi], officePi, codexRoot: codex, filing,
    now: () => new Date(clock.ms), log: () => {} });
  const source = join(projects, encodeClaudeProjectDir(cwd), `${ID}.jsonl`);
  const copy = async () => {
    transcripts.seen({ harness: "claude", sessionId: ID, cwd, source });
    await transcripts.copy("claude", ID);
  };
  const rows = () => db.prepare("SELECT * FROM runs ORDER BY started_at").all() as Record<string, unknown>[];
  const register = (id: string, name: string, path: string) => db.prepare("INSERT INTO teams (id, name, path, created_at) VALUES (?, ?, ?, ?)").run(id, name, path, new Date(T0).toISOString());
  return { dir, db, cwd, projects, pi, officePi, codex, source, copy, runs, rows, clock, transcripts, register };
}

/** A Claude turn: a typed prompt, a message that runs `command`, its result, the closing message and the Stop hook. */
function claudeTurn(start: number, cwd: string, n: number, command = "npm test", usage = { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 1000 }) {
  return jl(
    { type: "user", promptSource: "typed", timestamp: at(start), cwd, message: { role: "user", content: "go" } },
    { type: "assistant", timestamp: at(start + 1), message: { id: `m${n}a`, model: "claude-opus-5-5", usage, content: [{ type: "tool_use", id: `t${n}`, name: "Bash", input: { command } }] } },
    { type: "user", timestamp: at(start + 31), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${n}`, content: "ok" }] } },
    { type: "assistant", timestamp: at(start + 40), message: { id: `m${n}b`, model: "claude-opus-5-5", usage, content: [{ type: "text", text: "done" }] } },
    { type: "system", subtype: "stop_hook_summary", timestamp: at(start + 41) },
  );
}

test("a Claude copy's runs: time by phase, checks by script, tokens without cache reads, a session key and no raw id", async (t) => {
  const { db, cwd, source, copy, runs, rows } = setup(t);
  writeFileSync(source, claudeTurn(0, cwd, 1) + claudeTurn(100, cwd, 2, "git commit -m 'private words'"));
  await copy();
  await runs.sweep();
  const [first, second] = rows();
  assert.equal(rows().length, 2);
  assert.equal(first!.session_key, sessionKey("claude", ID));
  assert.equal(first!.active_ms, 41_000);
  assert.deepEqual(JSON.parse(String(first!.phases)), { applyMs: 0, gatesMs: 30_000, reviewMs: 0, commitMs: 0, waitMs: 0, setupMs: 0, otherMs: 11_000 });
  assert.equal(first!.check_calls, 1);
  assert.deepEqual(JSON.parse(String(first!.checks)), { "npm test": { calls: 1, ms: 30_000 } });
  assert.equal(JSON.parse(String(second!.phases)).commitMs, 30_000);
  // Two messages: input, output and cache writes are tokens; cache reads are kept apart.
  assert.deepEqual([first!.input, first!.output, first!.cache_write, first!.cache_read, first!.tokens], [20, 40, 60, 2000, 120]);
  assert.equal(first!.day, localDay(T0));
  const session = db.prepare("SELECT * FROM run_sessions").get() as Record<string, unknown>;
  assert.equal(session.repo, "shuttle");
  assert.equal(session.project, "fysiklab");
  assert.equal(session.attributed_by, "cwd");
  assert.equal(session.team_id, null);
  const stored = JSON.stringify([db.prepare("SELECT * FROM run_sessions").all(), rows()]);
  assert.ok(!stored.includes(ID) && !stored.includes(cwd) && !stored.includes("private words"), "no raw id, path or command in the run tables");
});

test("a line still being written waits for the next pass, and a second pass adds only what is new", async (t) => {
  const { cwd, source, copy, runs, rows, clock } = setup(t);
  const turn = claudeTurn(0, cwd, 1);
  const cut = turn.indexOf("stop_hook_summary");
  writeFileSync(source, turn.slice(0, cut));
  await copy();
  await runs.sweep();
  assert.equal(rows().length, 1);
  assert.equal(rows()[0]!.open, 1);
  // A message moves no clock (FysikLab's noteUsage): the run has worked to its last call's end, and the Stop is unread.
  assert.equal(rows()[0]!.active_ms, 31_000, "the Stop line half written is not read");
  assert.equal(rows()[0]!.tokens, 120);

  appendFileSync(source, turn.slice(cut) + claudeTurn(100, cwd, 2));
  await copy();
  await runs.sweep();
  assert.equal(rows().length, 1, "within the tick nothing is read");
  clock.ms += TICK_MS;
  await runs.sweep();
  const [first, second] = rows();
  assert.equal(rows().length, 2);
  assert.equal(first!.open, 0);
  assert.equal(first!.active_ms, 41_000);
  assert.equal(first!.tokens, 120, "the first run's messages are counted once over two passes");
  assert.equal(second!.tokens, 120);
});

test("a copy's new generation is read again from its start without counting a run twice", async (t) => {
  const { db, cwd, source, copy, runs, rows, clock, transcripts } = setup(t);
  writeFileSync(source, claudeTurn(0, cwd, 1));
  await copy();
  await runs.sweep();
  // The client rewrote its file: the office keeps the old copy and starts a second generation holding the whole of it.
  db.prepare("UPDATE transcript_copies SET generation = 2").run();
  writeFileSync(transcripts.copyPath("claude", ID, 2), claudeTurn(0, cwd, 1) + claudeTurn(100, cwd, 2));
  clock.ms += TICK_MS;
  await runs.sweep();
  assert.equal(rows().length, 2);
  assert.deepEqual(rows().map((r) => r.tokens), [120, 120]);
});

test("an unread usage stays unknown, a child Claude has swept is counted with unknown tokens, and a background command ends at its notification", async (t) => {
  const { cwd, source, copy, runs, rows, projects } = setup(t);
  writeFileSync(source, jl(
    { type: "user", promptSource: "typed", timestamp: at(0), cwd, message: { role: "user", content: "go" } },
    { type: "assistant", timestamp: at(1), message: { id: "m1", content: [
      { type: "tool_use", id: "bg", name: "Bash", input: { command: "npm run check", run_in_background: true } },
    ] } },
    { type: "user", timestamp: at(2), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "bg", content: "started" }] } },
    { type: "assistant", timestamp: at(3), message: { id: "m2", content: [{ type: "tool_use", id: "ag", name: "Agent", input: {} }, { type: "tool_use", id: "ag2", name: "Agent", input: {} }] } },
    { type: "user", timestamp: at(20), toolUseResult: { agentId: "aaa" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "ag", content: "x" }] } },
    { type: "user", timestamp: at(21), toolUseResult: { agentId: "bbb" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "ag2", content: "x" }] } },
    { type: "queue-operation", operation: "enqueue", timestamp: at(50), content: "<task-notification><tool-use-id>bg</tool-use-id></task-notification>" },
    { type: "system", subtype: "stop_hook_summary", timestamp: at(60) },
  ));
  const children = join(projects, encodeClaudeProjectDir(cwd), ID, "subagents");
  mkdirSync(children, { recursive: true });
  writeFileSync(join(children, "agent-aaa.jsonl"), jl({ type: "assistant", timestamp: at(5), message: { id: "c1", model: "claude-haiku-5-5", usage: { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 }, content: [] } }));
  writeFileSync(join(children, "agent-aaa.meta.json"), JSON.stringify({ agentType: "reviewer" }));
  await copy();
  await runs.sweep();
  const [run] = rows();
  assert.deepEqual([run!.input, run!.output, run!.cache_write, run!.cache_read, run!.tokens], [null, null, null, null, null], "no usage written is unknown, not zero");
  assert.deepEqual([run!.children_total, run!.children_known, run!.children_tokens], [2, 1, null]);
  assert.deepEqual(JSON.parse(String(run!.checks)), { "npm run check": { calls: 1, ms: 49_000 } });
});

test("Pi's session file and Codex's rollout: tool calls, usage once per response, a repeated token count once", async (t) => {
  const { pi, codex, runs, rows, db, register } = setup(t);
  register("t3", "FysikLab", "/work/shuttle");
  mkdirSync(join(pi, "--work--"), { recursive: true });
  const piFile = join(pi, "--work--", "2026-12-16T12-00-00-000Z_019b.jsonl");
  writeFileSync(piFile, jl(
    { type: "session", id: "019b", cwd: "/work/shuttle", timestamp: at(0) },
    { type: "message", timestamp: at(0), message: { role: "user", content: "go" } },
    { type: "message", timestamp: at(2), message: { role: "assistant", provider: "anthropic", model: "claude-opus-5-5", responseId: "r1", usage: { input: 5, output: 6, cacheWrite: 7, cacheRead: 8 }, stopReason: "toolUse",
      content: [{ type: "toolCall", id: "p1", name: "bash", arguments: { command: "npm test" } }] } },
    { type: "message", timestamp: at(12), message: { role: "toolResult", toolCallId: "p1", content: [{ type: "text", text: "ok" }] } },
    { type: "message", timestamp: at(15), message: { role: "assistant", provider: "anthropic", model: "claude-opus-5-5", responseId: "r2", usage: { input: 1, output: 1, cacheWrite: 0, cacheRead: 0 }, stopReason: "stop", content: [] } },
  ));
  mkdirSync(join(codex, "2026/12/16"), { recursive: true });
  writeFileSync(join(codex, "2026/12/16", `rollout-2026-12-16T12-00-00-${THREAD}.jsonl`), jl(
    { type: "session_meta", timestamp: at(0), payload: { id: THREAD, cwd: "/work/shuttle" } },
    { type: "event_msg", timestamp: at(1), payload: { type: "task_started" } },
    { type: "response_item", timestamp: at(2), payload: { type: "function_call", call_id: "c1", name: "shell", arguments: JSON.stringify({ command: ["npm", "test"] }) } },
    { type: "event_msg", timestamp: at(3), payload: { type: "token_count", info: { total_token_usage: { total_tokens: 150 }, last_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 50 } } } },
    { type: "event_msg", timestamp: at(4), payload: { type: "token_count", info: { total_token_usage: { total_tokens: 150 }, last_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 50 } } } },
    { type: "response_item", timestamp: at(9), payload: { type: "function_call_output", call_id: "c1", output: "ok" } },
    { type: "event_msg", timestamp: at(11), payload: { type: "task_complete" } },
  ));
  await runs.sweep();
  const byHarness = Object.fromEntries(rows().map((r) => [r.harness, r]));
  assert.equal(byHarness.pi!.session_key, sessionKey("pi", piFile), "Pi's session is its file, as the office knows it");
  assert.deepEqual([byHarness.pi!.tokens, byHarness.pi!.cache_read, byHarness.pi!.check_calls, byHarness.pi!.active_ms], [20, 8, 1, 15_000]);
  assert.equal(JSON.parse(String(byHarness.pi!.phases)).gatesMs, 10_000);
  assert.equal(byHarness.codex!.session_key, sessionKey("codex", THREAD));
  assert.deepEqual([byHarness.codex!.input, byHarness.codex!.cache_read, byHarness.codex!.output, byHarness.codex!.tokens], [60, 40, 50, 110]);
  assert.equal(JSON.parse(String(byHarness.codex!.phases)).gatesMs, 7_000);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM run_sessions WHERE project = 'fysiklab'").get() as { n: number }).n, 2);
});

test("a session is filed under the agent first seen running it, before the SDK's, a finished project's or the folder's", async (t) => {
  const { db, cwd, source, copy, runs, clock } = setup(t);
  const now = new Date(T0).toISOString();
  db.prepare("INSERT INTO teams (id, name, path, created_at) VALUES ('t1', 'Agent office', '/work/lab', ?), ('t2', 'Physics', '/work/physics/shuttle', ?)").run(now, now);
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('a1', 'i1', 'Samba', 't1', 'member', ?), ('a2', 'i2', 'Tess', 't2', 'lead', ?)").run(now, now);
  writeFileSync(source, claudeTurn(0, cwd, 1));
  await copy();
  await runs.sweep();
  assert.deepEqual(runs.unattributed(), { sessions: 1, runs: 1 }, "a session filed by its folder alone has no team");

  // The office's session record names Tess (her latest session); first sight names Samba, which wins and stays.
  db.prepare("INSERT INTO world_agent_sessions (agent_id, session_key, seen_at) VALUES ('a2', ?, ?)").run(sessionKey("claude", ID), now);
  clock.ms += TICK_MS;
  await runs.sweep();
  let session = db.prepare("SELECT agent_name, team_name, project, repo, attributed_by FROM run_sessions").get() as Record<string, unknown>;
  assert.deepEqual({ ...session }, { agent_name: "Tess", team_name: "Physics", project: "fysiklab", repo: "shuttle", attributed_by: "session" });
  runs.seen("claude", ID, { agentId: "a1", agentName: "Samba", teamId: "t1", role: "member", backend: "herdr" });
  clock.ms += TICK_MS;
  await runs.sweep();
  session = db.prepare("SELECT agent_name, team_name, project, repo, attributed_by, backend FROM run_sessions").get() as Record<string, unknown>;
  assert.deepEqual({ ...session }, { agent_name: "Samba", team_name: "Agent office", project: "lab", repo: "shuttle", attributed_by: "seen", backend: "herdr" },
    "filed under the team's project though it worked in another repository, which is kept as its own field");
  assert.deepEqual(runs.unattributed(), { sessions: 0, runs: 0 });
});

test("a run is filed under the local day it started", () => {
  const late = new Date(2026, 11, 16, 23, 59, 30).getTime();
  assert.equal(localDay(late), "2026-12-16");
  assert.equal(localDay(late + 60_000), "2026-12-17");
});

test("an office-run Claude session is filed by its SDK record, and a finished project's session by that project's record", async (t) => {
  const { db, cwd, projects, runs, transcripts } = setup(t);
  const now = new Date(T0).toISOString();
  const OWN = "2d7e4f6a-8b3c-4e5d-9f0a-1b2c3d4e5f6a";
  const GONE = "3e8f5a7b-9c4d-4f6e-8a1b-2c3d4e5f6a7b";
  db.prepare("INSERT INTO teams (id, name, path, created_at) VALUES ('t1', 'Agent office', '/work/lab', ?)").run(now);
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('a1', 'i1', 'Samba', 't1', 'member', ?)").run(now);
  db.prepare("INSERT INTO sdk_sessions (id, harness, session_id, agent_id, team_id, cwd, state, created_at, updated_at) VALUES ('s1', 'claude', ?, 'a1', 't1', ?, 'idle', ?, ?)").run(OWN, cwd, now, now);
  // A project finished since: its team is gone from `teams`, and its record still names it.
  db.prepare("INSERT INTO finished_projects (team_id, name, repo_root, finished_at) VALUES ('t9', 'Old physics', '/work/lab', ?)").run(now);
  db.prepare("INSERT INTO finished_sessions (team_id, agent_id, name, role, harness, backend, resume_token) VALUES ('t9', 'a9', 'Tess', 'lead', 'claude', 'herdr', ?)").run(GONE);
  const folder = join(projects, encodeClaudeProjectDir(cwd));
  writeFileSync(join(folder, `${OWN}.jsonl`), claudeTurn(0, cwd, 1));
  writeFileSync(join(folder, `${GONE}.jsonl`), claudeTurn(0, cwd, 2));
  // The finished session is read through the office's copy; the office ran OWN itself, so it is read where claude wrote it.
  transcripts.seen({ harness: "claude", sessionId: GONE, cwd, source: join(folder, `${GONE}.jsonl`) });
  await transcripts.copy("claude", GONE);
  await runs.sweep();
  const filed = Object.fromEntries((db.prepare("SELECT session_key, source, agent_name, team_name, project, repo, backend, attributed_by FROM run_sessions").all() as Record<string, unknown>[])
    .map(({ session_key, ...rest }) => [session_key, { ...rest }]));
  assert.deepEqual(filed[sessionKey("claude", OWN)], { source: "claude", agent_name: "Samba", team_name: "Agent office", project: "lab", repo: "shuttle", backend: "sdk", attributed_by: "sdk" });
  assert.deepEqual(filed[sessionKey("claude", GONE)], { source: "claude-copy", agent_name: "Tess", team_name: "Old physics", project: "lab", repo: "shuttle", backend: "herdr", attributed_by: "finished" });
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number }).n, 2);
});

test("only runs through the office are kept: the person's own Pi and Codex use elsewhere is never stored", async (t) => {
  const { db, pi, officePi, codex, runs, rows, clock, register } = setup(t);
  register("t1", "Agent office", "/work/lab");
  const piSession = (folder: string) => jl(
    { type: "session", id: "x", cwd: folder, timestamp: at(0) },
    { type: "message", timestamp: at(0), message: { role: "user", content: "go" } },
    { type: "message", timestamp: at(5), message: { role: "assistant", provider: "anthropic", model: "m", responseId: `r-${folder}`, usage: { input: 1, output: 1, cacheWrite: 0, cacheRead: 0 }, stopReason: "stop", content: [] } },
  );
  mkdirSync(join(pi, "--mine--"), { recursive: true });
  mkdirSync(join(pi, "--lab--"), { recursive: true });
  mkdirSync(join(officePi, "--x--"), { recursive: true });
  const mine = join(pi, "--mine--", "a.jsonl"), later = join(pi, "--mine--", "b.jsonl"), inProject = join(pi, "--lab--", "c.jsonl"), office = join(officePi, "--x--", "d.jsonl");
  writeFileSync(mine, piSession("/home/me/notes"));
  writeFileSync(later, piSession("/home/me/other"));
  writeFileSync(inProject, piSession("/work/lab-worktree/lab"));
  writeFileSync(office, piSession("/home/me/scratch"));
  mkdirSync(join(codex, "2026/12/16"), { recursive: true });
  writeFileSync(join(codex, "2026/12/16", `rollout-2026-12-16T12-00-00-${THREAD}.jsonl`), jl(
    { type: "session_meta", timestamp: at(0), payload: { id: THREAD, cwd: "/home/me/notes" } },
    { type: "event_msg", timestamp: at(1), payload: { type: "task_started" } },
    { type: "event_msg", timestamp: at(11), payload: { type: "task_complete" } },
  ));
  await runs.sweep();
  const kept = () => new Set((db.prepare("SELECT session_key FROM run_sessions").all() as { session_key: string }[]).map((r) => r.session_key));
  assert.deepEqual(kept(), new Set([sessionKey("pi", inProject), sessionKey("pi", office)]),
    "a file in an office project's repository and one the office ran are kept; the person's own use elsewhere is not, even as unattributed");
  assert.equal(rows().length, 2);
  assert.deepEqual(runs.unattributed(), { sessions: 2, runs: 2 }, "unattributed means office sessions with no team, not the person's own use");

  // The office comes to know one of them (its agent seen running it): from then it is the office's, from its start.
  runs.seen("pi", later, { agentId: null, agentName: null, teamId: null, role: null, backend: null });
  db.prepare("INSERT INTO world_agent_sessions (agent_id, session_key, seen_at) VALUES ('a5', ?, ?)").run(sessionKey("pi", later), new Date(T0).toISOString());
  clock.ms += TICK_MS;
  await runs.sweep();
  assert.ok(kept().has(sessionKey("pi", later)));
  assert.ok(!kept().has(sessionKey("pi", mine)) && !kept().has(sessionKey("codex", THREAD)));
  assert.equal(rows().length, 3);
});

test("a standing team's sessions are filed under the project of their own checkout, also when already measured without one", async (t) => {
  const { db, pi, cwd, copy, source, runs, clock } = setup(t);
  const now = new Date(T0).toISOString();
  // A standing team's record names no checkout: its project can only come from where its sessions run.
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('mc', 'Mission Control', 1, ?)").run(now);
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('a1', 'i1', 'Ada', 'mc', 'lead', ?), ('a2', 'i2', 'Bo', 'mc', 'member', ?)").run(now, now);
  writeFileSync(source, claudeTurn(0, cwd, 1));
  await copy();
  mkdirSync(join(pi, "--shuttle--"), { recursive: true });
  const piFile = join(pi, "--shuttle--", "s.jsonl");
  writeFileSync(piFile, jl(
    { type: "session", id: "x", cwd: join(cwd, "..", "space-shuttle"), timestamp: at(0) },
    { type: "message", timestamp: at(0), message: { role: "user", content: "go" } },
    { type: "message", timestamp: at(5), message: { role: "assistant", provider: "anthropic", model: "m", responseId: "r1", usage: { input: 1, output: 1, cacheWrite: 0, cacheRead: 0 }, stopReason: "stop", content: [] } },
  ));
  runs.seen("claude", ID, { agentId: "a1", agentName: "Ada", teamId: "mc", role: "lead", backend: "herdr" });
  runs.seen("pi", piFile, { agentId: "a2", agentName: "Bo", teamId: "mc", role: "member", backend: "herdr" });
  await runs.sweep();
  const filed = () => db.prepare("SELECT team_name, project FROM run_sessions ORDER BY harness").all().map((r) => ({ ...r }));
  assert.deepEqual(filed(), [{ team_name: "Mission Control", project: "fysiklab" }, { team_name: "Mission Control", project: "fysiklab" }]);

  // As step 1 left them (team, no project) and nothing new written: the next pass files them all the same.
  db.exec("UPDATE run_sessions SET project = NULL");
  clock.ms += TICK_MS;
  await runs.sweep();
  assert.deepEqual(filed(), [{ team_name: "Mission Control", project: "fysiklab" }, { team_name: "Mission Control", project: "fysiklab" }]);
});

test("an agent whose team has ended is filed under its last team, a known team is never lost, and a teamless session keeps its checkout's project", async (t) => {
  const { db, pi, runs, clock, register } = setup(t);
  const now = new Date(T0).toISOString();
  const piSession = (folder: string, response: string) => jl(
    { type: "session", id: "x", cwd: folder, timestamp: at(0) },
    { type: "message", timestamp: at(0), message: { role: "user", content: "go" } },
    { type: "message", timestamp: at(5), message: { role: "assistant", provider: "anthropic", model: "m", responseId: response, usage: { input: 1, output: 1, cacheWrite: 0, cacheRead: 0 }, stopReason: "stop", content: [] } },
  );
  mkdirSync(join(pi, "--x--"), { recursive: true });
  const crew = join(pi, "--x--", "crew.jsonl"), member = join(pi, "--x--", "member.jsonl"), standing = join(pi, "--x--", "standing.jsonl");
  writeFileSync(crew, piSession("/work/lab-worktree/lab", "r1"));
  writeFileSync(member, piSession("/work/lab", "r2"));
  writeFileSync(standing, piSession("/work/space-shuttle", "r3"));
  // Crew on Atoms, finished before this session was read: the office let it go with no team; Atoms' record keeps it.
  db.prepare("INSERT INTO finished_projects (team_id, name, repo_root, finished_at) VALUES ('t-atoms', 'Atoms', '/work/lab', ?)").run(now);
  db.prepare("INSERT INTO finished_sessions (team_id, agent_id, name, role, harness, backend, resume_token) VALUES ('t-atoms', 'a1', 'Ada', 'member', 'pi', 'herdr', 'another-session')").run();
  register("t1", "Optics", "/work/lab");
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('a1', 'i1', 'Ada', NULL, 'member', ?), ('a2', 'i2', 'Bo', 't1', 'member', ?), ('a3', 'i3', 'Cy', NULL, 'member', ?)").run(now, now, now);
  db.prepare("INSERT INTO world_agent_sessions (agent_id, session_key, seen_at) VALUES ('a2', ?, ?)").run(sessionKey("pi", member), now);
  runs.seen("pi", crew, { agentId: "a1", agentName: "Ada", teamId: null, role: "member", backend: "herdr" });
  runs.seen("pi", standing, { agentId: "a3", agentName: "Cy", teamId: null, role: "member", backend: "herdr" });
  await runs.sweep();
  const filed = (file: string) => ({ ...(db.prepare("SELECT team_id, team_name, project FROM run_sessions WHERE session_key = ?").get(sessionKey("pi", file)) as object) });
  assert.deepEqual(filed(crew), { team_id: "t-atoms", team_name: "Atoms", project: "lab" }, "filed under the finished team its agent was last on");
  assert.deepEqual(filed(member), { team_id: "t1", team_name: "Optics", project: "lab" });
  assert.deepEqual(filed(standing), { team_id: null, team_name: null, project: "fysiklab" }, "no team anywhere: unattributed, with its checkout's project");
  assert.deepEqual(runs.unattributed(), { sessions: 1, runs: 1 });

  // Optics ends: the office lets Bo go with no team. Bo's session, read on, keeps the team it ran under.
  db.exec("UPDATE world_agents SET team_id = NULL WHERE id = 'a2'; DELETE FROM teams WHERE id = 't1'");
  appendFileSync(member, jl({ type: "message", timestamp: at(60), message: { role: "user", content: "more" } }));
  clock.ms += TICK_MS;
  await runs.sweep();
  assert.deepEqual(filed(member), { team_id: "t1", team_name: "Optics", project: "lab" });
});

test("a run counts its ToolSearch calls, the office's tool calls and the failed ones, under the talk version its agent read", async (t) => {
  const { db, cwd, source, copy, runs, rows, clock, pi, register } = setup(t);
  const now = new Date(T0).toISOString();
  register("t1", "Agent office", "/work/lab");
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at, talk) VALUES ('a1', 'i1', 'Samba', 't1', 'member', ?, 2)").run(now);
  const call = (id: string, name: string) => ({ type: "tool_use", id, name, input: {} });
  const result = (id: string, error = false) => ({ type: "tool_result", tool_use_id: id, content: error ? "refused" : "ok", ...(error ? { is_error: true } : {}) });
  writeFileSync(source, jl(
    { type: "user", promptSource: "typed", timestamp: at(0), cwd, message: { role: "user", content: "go" } },
    { type: "assistant", timestamp: at(1), message: { id: "m1", content: [call("s1", "ToolSearch")] } },
    { type: "user", timestamp: at(2), message: { role: "user", content: [result("s1")] } },
    { type: "assistant", timestamp: at(3), message: { id: "m2", content: [call("o1", "mcp__office__report"), call("o2", "mcp__office__say"), call("b1", "Bash")] } },
    { type: "user", timestamp: at(4), message: { role: "user", content: [result("o1"), result("o2", true), result("b1", true)] } },
  ));
  await copy();
  runs.seen("claude", ID, { agentId: "a1", agentName: "Samba", teamId: "t1", role: "member", backend: "herdr" });
  await runs.sweep();
  assert.deepEqual([rows()[0]!.tool_search, rows()[0]!.office_calls, rows()[0]!.office_failed, rows()[0]!.talk], [1, 2, 1, 2],
    "a failed shell call is no office call; the refused say is");

  // The agent is switched back to v1: its next run is on 1, the run measured on 2 stays there.
  db.prepare("UPDATE world_agents SET talk = NULL WHERE id = 'a1'").run();
  appendFileSync(source, claudeTurn(100, cwd, 9));
  await copy();
  clock.ms += TICK_MS;
  await runs.sweep();
  assert.deepEqual(rows().map((r) => [r.talk, r.office_calls, r.tool_search]), [[2, 2, 1], [1, 0, 0]]);

  // Pi names the office's tools as the catalogue does; a session with no agent has no talk version.
  mkdirSync(join(pi, "--lab--"), { recursive: true });
  writeFileSync(join(pi, "--lab--", "2026-12-16T12-00-00-000Z_019c.jsonl"), jl(
    { type: "session", id: "019c", cwd: "/work/lab", timestamp: at(0) },
    { type: "message", timestamp: at(0), message: { role: "user", content: "go" } },
    { type: "message", timestamp: at(2), message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "p1", name: "report", arguments: {} }, { type: "toolCall", id: "p2", name: "bash", arguments: { command: "ls" } }] } },
    { type: "message", timestamp: at(3), message: { role: "toolResult", toolCallId: "p1", isError: true, content: [] } },
    { type: "message", timestamp: at(4), message: { role: "toolResult", toolCallId: "p2", content: [] } },
  ));
  clock.ms += TICK_MS;
  await runs.sweep();
  const piRun = rows().find((r) => r.harness === "pi")!;
  assert.deepEqual([piRun.tool_search, piRun.office_calls, piRun.office_failed, piRun.talk], [0, 1, 1, null]);
});

test("a stored run without a talk version gets its agent's once its session is given one, with nothing new to read; what is not known stays unknown", async (t) => {
  const { db, cwd, projects, runs, rows, clock, register } = setup(t);
  register("t1", "Agent office", "/work/lab");
  const session = (n: number, start: number) => {
    const id = `${ID.slice(0, -1)}${n}`;
    db.prepare("INSERT INTO sdk_sessions (id, harness, seat, session_id, team_id, cwd, state, created_at, updated_at) VALUES (?, 'claude', 'crew', ?, 't1', ?, 'ended', ?, ?)").run(`s${n}`, id, cwd, at(start), at(start));
    writeFileSync(join(projects, encodeClaudeProjectDir(cwd), `${id}.jsonl`), claudeTurn(start, cwd, n));
  };
  const [older, latest, nobody] = [1, 2, 3];
  session(older, 0); session(latest, 1000); session(nobody, 2000);
  const talks = () => rows().map((r) => r.talk);
  await runs.sweep();
  assert.deepEqual(talks(), [null, null, null], "no session names an agent yet");

  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at, talk) VALUES ('a1', 'i1', 'Samba', 't1', 'member', ?, 2)").run(at(0));
  db.prepare("UPDATE sdk_sessions SET agent_id = 'a1' WHERE id IN ('s1', 's2')").run();
  clock.ms += TICK_MS;
  await runs.sweep();
  assert.deepEqual(talks(), [null, 2, null], "the agent's talk is its latest session's; its earlier session's is not known, nor is a session with no agent");

  // A session filed at first sight is not filed again, and still gets it; a run from before the counts does not.
  runs.seen("claude", `${ID.slice(0, -1)}${nobody}`, { agentId: "a2", agentName: "Vera", teamId: "t1", role: "member", backend: "herdr" });
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('a2', 'i2', 'Vera', 't1', 'member', ?)").run(at(0));
  db.prepare("UPDATE runs SET office_calls = NULL WHERE talk IS NULL AND started_at > ?").run(T0 + 1500_000);
  clock.ms += TICK_MS;
  await runs.sweep();
  assert.deepEqual(talks(), [null, 2, null]);
  db.prepare("UPDATE runs SET office_calls = 0 WHERE office_calls IS NULL").run();
  db.prepare("UPDATE world_agents SET talk = NULL WHERE id = 'a1'").run();
  clock.ms += TICK_MS;
  await runs.sweep();
  assert.deepEqual(talks(), [null, 2, 1], "a run that has its talk version keeps it");
});

test("a session's subagent files are copied beside its copy, kept up, measured from the copy once Claude sweeps them, and purged with it", async (t) => {
  const { cwd, source, copy, runs, rows, projects, transcripts } = setup(t);
  writeFileSync(source, jl(
    { type: "user", promptSource: "typed", timestamp: at(0), cwd, message: { role: "user", content: "go" } },
    { type: "assistant", timestamp: at(1), message: { id: "m1", content: [{ type: "tool_use", id: "ag", name: "Agent", input: {} }] } },
    { type: "user", timestamp: at(30), toolUseResult: { agentId: "aaa" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "ag", content: "x" }] } },
    { type: "system", subtype: "stop_hook_summary", timestamp: at(31) },
  ));
  const theirs = join(projects, encodeClaudeProjectDir(cwd), ID, "subagents");
  mkdirSync(join(theirs, "model-calls"), { recursive: true });
  const usage = (n: number) => ({ input_tokens: n, output_tokens: n, cache_creation_input_tokens: n, cache_read_input_tokens: 100 });
  writeFileSync(join(theirs, "agent-aaa.jsonl"), jl({ type: "assistant", timestamp: at(5), message: { id: "c1", model: "claude-haiku-5-5", usage: usage(1), content: [] } }));
  writeFileSync(join(theirs, "agent-aaa.meta.json"), JSON.stringify({ agentType: "reviewer" }));
  writeFileSync(join(theirs, "agent-aaa.prefix.json"), "{}");
  writeFileSync(join(theirs, "model-calls", "call.json"), "{}");
  await copy();
  const ours = transcripts.subagentsPath("claude", ID);
  assert.deepEqual(readdirSync(ours).sort(), ["agent-aaa.jsonl", "agent-aaa.meta.json"], "the helper's transcript and meta, nothing else of the folder");
  assert.equal(statSync(join(ours, "agent-aaa.jsonl")).mode & 0o777, 0o600);

  // The helper goes on writing, and its meta changes: the next pass brings both up.
  appendFileSync(join(theirs, "agent-aaa.jsonl"), jl({ type: "assistant", timestamp: at(9), message: { id: "c2", model: "claude-haiku-5-5", usage: usage(2), content: [] } }));
  writeFileSync(join(theirs, "agent-aaa.meta.json"), JSON.stringify({ agentType: "explorer" }));
  await copy();
  assert.deepEqual(readFileSync(join(ours, "agent-aaa.jsonl")), readFileSync(join(theirs, "agent-aaa.jsonl")));
  assert.equal(JSON.parse(readFileSync(join(ours, "agent-aaa.meta.json"), "utf8")).agentType, "explorer");

  // Claude sweeps the helper before the run is measured: it is measured from the copy.
  rmSync(join(projects, encodeClaudeProjectDir(cwd), ID), { recursive: true });
  await copy();
  assert.ok(existsSync(join(ours, "agent-aaa.jsonl")), "a swept original leaves the copy as it is");
  await runs.sweep();
  const [run] = rows();
  assert.deepEqual([run!.children_total, run!.children_known, run!.children_tokens], [1, 1, 9], "the helper's two messages, from the office's copy");

  // Settings' size counts the helpers, and a purge removes them with the session's copy.
  const holding = (await transcripts.holdings()).sessions[0]!;
  assert.ok(holding.bytes > statSync(source).size, "the session's copy and its helpers");
  await transcripts.purgeHoldings({ all: true });
  assert.ok(!existsSync(join(ours, "..")), "the session's subagent folder is gone");
});
