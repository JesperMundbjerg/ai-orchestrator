import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox, InboxError } from "../src/server/inbox.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import { createAgentClient, createAgentRequest } from "../src/shared/agent-client.ts";
import { OFFICE_TOOLS, TEAM_FEATURES, runTool, servedTool, toolsFor, type ToolContext } from "../src/shared/office-tools.ts";
import type { SessionInput, SubmitInput } from "../src/shared/types.ts";
import { listenMade, noPresence } from "./helpers.ts";

// The office's tools (agent-talk DESIGN §3.2): who gets which, what is refused as a result, and that each handler reaches
// the endpoint the CLI calls today.

const names = (role: "lead" | "crew", features: readonly (typeof TEAM_FEATURES)[number][] = []) => toolsFor(role, features).map((t) => t.name);
const tool = (name: string) => OFFICE_TOOLS.find((t) => t.name === name)!;
const parsed = (out: { text: string }) => JSON.parse(out.text) as Record<string, unknown>;

test("crew get say, team and report; leads add founder items and crew tools; the rest only on a team that has the feature", () => {
  assert.deepEqual(names("crew"), ["say", "team", "report"]);
  assert.deepEqual(names("lead"), ["say", "team", "decide", "milestone", "withdraw", "crew_guide", "crew_start", "crew_finish", "crew_revive", "unlanded"]);
  assert.ok(!names("crew", TEAM_FEATURES).includes("milestone"));
  assert.ok(!names("crew", TEAM_FEATURES).includes("decide"));
  assert.ok(!names("crew", TEAM_FEATURES).includes("try"), "only a lead asks the founder to try a page");
  assert.ok(!names("lead", ["pages", "reviews", "pipeline"]).includes("comment"), "no comment tool without page comments");
  assert.ok(names("crew", ["comments"]).includes("comment"));
  assert.deepEqual(names("lead", ["pages"]).filter((n) => n === "try"), ["try"]);
  assert.deepEqual(names("crew", ["reviews"]).slice(3), ["handoff", "review"]);
  assert.deepEqual(names("crew", ["pipeline"]).slice(3), ["pipeline_status", "pipeline_step"]);
  assert.deepEqual(names("lead", ["pipeline"]).filter((n) => n.startsWith("pipeline_")), ["pipeline_status", "pipeline_step", "pipeline_run"], "a lead leads the run; crew do their steps");
  assert.ok(!names("lead", TEAM_FEATURES).includes("report"), "a lead reports to the founder, not by report");
  for (const t of OFFICE_TOOLS) assert.ok(t.core.every((r) => t.roles.includes(r)), `${t.name} is core only for a role that has it`);
  assert.deepEqual(OFFICE_TOOLS.filter((t) => t.core.includes("crew")).map((t) => t.name), [], "a member loads none up front: each waits behind tool search");
  assert.deepEqual(OFFICE_TOOLS.filter((t) => t.core.includes("lead")).map((t) => t.name), ["say", "decide", "milestone"]);
});

/** Records each request and answers from `answers` by path; the office is never reached. */
function recorded(answers: Record<string, unknown> = {}) {
  const calls: Array<{ method: string; path: string; body: Record<string, unknown> | undefined }> = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    calls.push({ method: init?.method ?? "GET", path, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined });
    const answer = Object.entries(answers).find(([p]) => path === p)?.[1];
    if (answer instanceof Error) return new Response(JSON.stringify({ error: answer.message }), { status: 400 });
    return new Response(JSON.stringify(answer ?? {}), { status: 200 });
  }) as typeof globalThis.fetch;
  const session: SessionInput = { harness: "pi", sessionId: "ida", cwd: "/repo/ida" };
  const options = { baseUrl: "http://office.test", fetch, session, gitPendingBudgetMs: 0 };
  const context: ToolContext = { client: createAgentClient(options), request: createAgentRequest(options), session, callId: "toolu_01" };
  return { calls, context, session };
}

test("arguments the model can fix are refused as results, before anything reaches the office", async () => {
  const { calls, context } = recorded();
  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ["milestone", { title: "x".repeat(101), context: "why", fixed: "what" }, /title is 101 characters/],
    ["milestone", { title: "Map", context: "why", fixed: "what", pages: ["Map=javascript:alert(1)"] }, /pages: must be http\(s\)/],
    ["milestone", { title: "Map", context: "why", fixed: "what", screenshots: ["shot.png"] }, /screenshots: "shot.png" is not an absolute path/],
    ["try", { title: "Map", preview: "not a url" }, /preview: not a URL/],
    ["decide", { key: "Map Choice!", question: "Which map?", what: "a", why: "b", gain: "c", architecture: "d" }, /key "Map Choice!"/],
    ["decide", { key: "map", question: "Which map?", what: "a", why: "b", gain: "c", architecture: "d", options: [{ label: "A", consequence: "a (this explanation is long enough for the founder to choose from the card alone)" }] }, /two or three/],
    ["say", { to: "Alma", thread: "t12345678", text: "hi" }, /not both/],
    ["say", { text: "hi" }, /needs to .* or thread/],
    ["say", { to: "Alma" }, /^text: is required$/],
    ["decide", { key: "map", question: "Which?", what: "a", why: "b", gain: "c", architecture: "d", options: [{ label: "A" }, { label: "B" }] }, /^options\.0\.consequence: is required/],
    ["review", { work: "w1", verdict: "maybe", notes: "n" }, /^verdict: /],
    ["comment", { id: "c1", action: "fixed", note: "done", commit: "not-a-sha" }, /commit "not-a-sha" is not a commit hash/],
    ["comment", { id: "c1", action: "declined" }, /note: declined needs one/],
  ];
  for (const [name, args, why] of cases) {
    const out = await runTool(tool(name), args, context);
    assert.equal(out.isError, true, name);
    assert.match(String(parsed(out).refused), why, `${name} ${JSON.stringify(args)}`);
  }
  assert.deepEqual(calls, []);
});

/** The number a tool's served words state (`says` captures it), read as the model reads it. */
function stated(name: string, where: "description" | string, says: RegExp): number {
  const served = servedTool(tool(name), "lead");
  const words = where === "description" ? served.description
    : where.split(".").reduce<Record<string, unknown>>((at, step) => at[step] as Record<string, unknown>, served.inputSchema as unknown as Record<string, unknown>).description;
  const found = says.exec(String(words));
  assert.ok(found, `${name} ${where} states its limit: "${String(words)}"`);
  return Number(found[1]);
}

test("the limits a tool states are the ones the office enforces: the stated number goes in, one past it is refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tool-limits-"));
  const db = openDatabase(":memory:");
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  // The office's own inbox answers the submissions, so its rule is what refuses, not a stand-in for it.
  const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    try {
      return new Response(JSON.stringify(inbox.submit(JSON.parse(String(init?.body)) as SubmitInput)), { status: 200 });
    } catch (err) {
      if (!(err instanceof InboxError)) throw err;
      return new Response(JSON.stringify({ error: err.message }), { status: err.status });
    }
  }) as typeof globalThis.fetch;
  const session: SessionInput = { harness: "pi", sessionId: "ida", cwd: "/repo/ida" };
  const options = { baseUrl: "http://office.test", fetch, session, gitPendingBudgetMs: 0 };
  const context: ToolContext = { client: createAgentClient(options), request: createAgentRequest(options), session, callId: "toolu_01" };

  const x = (n: number) => "x".repeat(n);
  const most = /at most (\d+) characters/;
  const milestone = { title: "Map", context: "why", fixed: "what" };
  const decide = { key: "map", question: "Which map?", what: "a", why: "b", gain: "c", architecture: "d" };
  const option = (n: number) => ({ label: "A", consequence: x(n) });
  const cases: Array<[string, string, RegExp, (n: number) => Record<string, unknown>, past: 1 | -1]> = [
    ["milestone", "description", most, (n) => ({ ...milestone, context: x(n) }), 1],
    ["milestone", "description", most, (n) => ({ ...milestone, fixed: x(n) }), 1],
    ["milestone", "properties.title", most, (n) => ({ ...milestone, title: x(n) }), 1],
    ["decide", "properties.question", most, (n) => ({ ...decide, question: x(n) }), 1],
    ["decide", "properties.options.items.properties.consequence", /(\d+)\+ characters/, (n) => ({ ...decide, options: [option(n), { ...option(n), label: "B" }] }), -1],
  ];
  try {
    for (const [name, where, says, args, past] of cases) {
      const limit = stated(name, where, says);
      const fits = await runTool(tool(name), args(limit), context);
      assert.equal(fits.isError, undefined, `${name} takes the ${limit} its ${where} states: ${fits.text}`);
      const over = await runTool(tool(name), args(limit + past), context);
      assert.equal(over.isError, true, `${name} refuses ${limit + past} (${where})`);
      assert.match(String(parsed(over).refused), new RegExp(`${limit + past} characters.*\\b${limit}\\b`), `${name}'s refusal names the same limit`);
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the office's own refusal is a refused result, and an office out of reach an error, never a throw", async () => {
  const { context } = recorded({ "/api/agent/pipeline/status": new Error("no pipeline for this team") });
  const out = await runTool(tool("pipeline_status"), {}, context);
  assert.deepEqual([out.isError, parsed(out).refused], [true, "no pipeline for this team"]);
  const gone = { ...context, client: createAgentClient({ baseUrl: "http://127.0.0.1:9", session: context.session, timeoutMs: 2000, gitPendingBudgetMs: 0 }) };
  const lost = await runTool(tool("say"), { to: "Alma", text: "hi" }, gone);
  assert.equal(lost.isError, true);
  assert.equal(parsed(lost).error, "could not reach inbox");
});

test("comments and pipeline steps go to the endpoints the CLI uses, keyed on the call id", async () => {
  const { calls, context, session } = recorded({
    "/api/page-comments/c%201": { id: "c 1", status: "working", page: { url: "http://localhost:3000/map", title: null }, note: null, question: null, answer: null,
      openUrl: null, commit: null, entries: [{ n: 1, at: "2026-12-16T10:00:00Z", from: "founder", by: null, kind: "comment", text: "The pin is off.", images: [], card: null }] },
    "/api/page-comments/c%201/status": { id: "c 1", status: "working", landing: { branch: "dev", commit: "abc1234" } },
    "/api/page-comments/c%201/ask": { id: "c 1", status: "working" },
    "/api/agent/pipeline/status": { text: "Run r1: build ready", run: { id: "r1", revision: 7, steps: [] } },
    "/api/agent/pipeline/done": { id: "r1", revision: 8, steps: [{ nodeId: "build", state: "done" }] },
  });
  const shown = parsed(await runTool(tool("comment"), { id: "c 1", action: "show" }, context));
  assert.deepEqual(shown.entries, [{ n: 1, at: "2026-12-16T10:00:00Z", by: "founder", kind: "comment", text: "The pin is off." }]);
  const fixed = parsed(await runTool(tool("comment"), { id: "c 1", action: "fixed", note: "Pin moved.", commit: "abc1234", url: "http://localhost:3001/map" }, context));
  assert.deepEqual(fixed, { comment: "c 1", status: "working", waiting_for: "dev" });
  await runTool(tool("comment"), { id: "c 1", action: "ask", note: "Keep the old pin too?" }, context);
  assert.equal((await runTool(tool("pipeline_status"), { run: "r1" }, context)).text, "Run r1: build ready");
  const step = parsed(await runTool(tool("pipeline_step"), { run: "r1", node: "build", action: "done", notes: "All green.", report_file: "/tmp/r.md" }, context));
  assert.deepEqual(step, { run: "r1", revision: 8, step: "done" });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [
    "GET /api/page-comments/c%201", "POST /api/page-comments/c%201/status", "POST /api/page-comments/c%201/ask",
    "POST /api/agent/pipeline/status", "POST /api/agent/pipeline/status", "POST /api/agent/pipeline/done",
  ]);
  assert.deepEqual(calls[1]!.body, { status: "fixed", note: "Pin moved.", url: "http://localhost:3001/map", commit: "abc1234", session });
  assert.deepEqual(calls[2]!.body, { question: "Keep the old pin too?", session });
  assert.deepEqual(calls[5]!.body, {
    session, runId: "r1", clientId: "toolu_01", expectedRevision: 7, nodeId: "build", notes: "All green.",
    evidence: [{ kind: "report", summary: "All green.", path: "/tmp/r.md" }],
  });
});

test("comment show since n returns only the later entries, and reply posts the note on the comment as the team's, keyed on the call id", async () => {
  const entries = [1, 2, 3].map((n) => ({ n, at: `2026-12-19T10:0${n}:00Z`, from: n === 2 ? "team" : "founder", by: n === 2 ? "Ada" : null, kind: n === 1 ? "comment" : "reply", text: `entry ${n}`, images: [], card: null }));
  const { calls, context, session } = recorded({
    "/api/page-comments/pc-1": { id: "pc-1", status: "working", page: { url: "http://localhost:3000/map", title: null }, note: null, question: null, answer: null, openUrl: null, commit: null, entries },
    "/api/page-comments/pc-1/reply": { id: "pc-1", status: "working" },
  });
  const later = parsed(await runTool(tool("comment"), { id: "pc-1", action: "show", since: 1 }, context));
  assert.deepEqual((later.entries as Array<{ n: number; by: string }>).map((e) => [e.n, e.by]), [[2, "Ada"], [3, "founder"]]);
  assert.equal((parsed(await runTool(tool("comment"), { id: "pc-1", action: "show" }, context)).entries as unknown[]).length, 3);
  const replied = parsed(await runTool(tool("comment"), { id: "pc-1", action: "reply", note: "Moved it; check on a phone." }, context));
  assert.deepEqual(replied, { comment: "pc-1", status: "working", replied: true });
  assert.deepEqual(calls.at(-1), { method: "POST", path: "/api/page-comments/pc-1/reply", body: { text: "Moved it; check on a phone.", session, clientId: "toolu_01" } });
  const sent = calls.length;
  for (const [args, why] of [
    [{ id: "pc-1", action: "reply" }, /note: reply needs one \(the reply\)/],
    [{ id: "pc-1", action: "reply", note: "Done.", commit: "abc1234" }, /a reply has no commit or url/],
    [{ id: "pc-1", action: "fixed", note: "Done.", since: 2 }, /since: only show takes it/],
  ] as const) assert.match(String(parsed(await runTool(tool("comment"), args, context)).refused), why);
  assert.equal(calls.length, sent, "a refused call reaches nothing");
});

/** A real office over HTTP: a QA team, and a Build team (lead and crew) that hands its work to QA. */
async function office(t: { after: (fn: () => void | Promise<void>) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "office-tools-"));
  const db = openDatabase(":memory:");
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const pane = (name: string): LiveAgent => ({ paneId: name, cwd: join(dir, name), harness: "pi", sessionId: name, status: "working", title: null, name });
  const live = ["build-lead", "build-crew", "qa-lead", "solo"].map(pane);
  const none = async () => { throw new Error("unused"); };
  const world = new World(db, {
    available: () => true, live: () => live, prompt: async () => {}, notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  }, () => inbox.state(), undefined, undefined, { uploads: inbox.uploads });
  const agent = (name: string) => world.state().agents.find((a) => a.paneId === name)!;
  const qa = await world.createTeam({ name: "QA", standing: true });
  const build = await world.createTeam({ name: "Build", standing: true, handsTo: qa.id });
  world.updateAgent(agent("build-lead").id, { teamId: build.id, role: "lead" });
  world.updateAgent(agent("build-crew").id, { teamId: build.id, role: "member" });
  world.updateAgent(agent("qa-lead").id, { teamId: qa.id, role: "lead" });
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world }));
  t.after(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let calls = 0;
  const as = (name: string): ToolContext => {
    const session: SessionInput = { harness: "pi", sessionId: name, cwd: join(dir, name) };
    const options = { baseUrl: `http://127.0.0.1:${port}`, session };
    return { client: createAgentClient(options), request: createAgentRequest(options), session, callId: `toolu_${++calls}` };
  };
  return { inbox, world, agent, as };
}

test("against a real office: say starts and answers threads, items reach the founder, work is handed over and reviewed", async (t) => {
  const { inbox, world, agent, as } = await office(t);
  const asked = parsed(await runTool(tool("say"), { to: "build-lead", text: "Is the parser done?" }, as("build-crew")));
  assert.match(String(asked.thread), /^t[0-9a-z]{8}$/);
  assert.equal(asked.reached, 1);
  const answered = parsed(await runTool(tool("say"), { thread: asked.thread, text: "Not yet." }, as("build-lead")));
  assert.equal(answered.thread, asked.thread);
  const last = world.state().messages.find((m) => m.id === answered.message)!;
  assert.deepEqual(last.deliveries.map((d) => d.agentId), [agent("build-crew").id]);
  const nobody = await runTool(tool("say"), { to: "nobody-here", text: "Hello?" }, as("build-crew"));
  assert.equal(nobody.isError, true);
  assert.ok(parsed(nobody).refused, "an unknown name is the office's refusal, as a result");

  const decided = parsed(await runTool(tool("decide"), {
    key: "map-source", question: "Which map source?", what: "Swap the tiles", why: "The old ones lag", gain: "2x faster pan", architecture: "Same; one dependency",
    options: [{ label: "OSM", consequence: "free, slower (this explanation is long enough for the founder to choose from the card alone)" }, { label: "Mapbox", consequence: "paid, faster (this explanation is long enough for the founder to choose from the card alone)" }], recommend: "OSM: free is enough",
  }, as("build-lead")));
  assert.equal(decided.state, "open");
  const item = inbox.item(String(decided.item));
  assert.equal(item.type, "decide");
  assert.equal(item.title, "Which map source?");
  assert.match(item.context ?? "", /^What: Swap the tiles\nWhy: The old ones lag\nGain: 2x faster pan\nArchitecture: Same; one dependency$/);
  const again = parsed(await runTool(tool("decide"), {
    key: "map-source", question: "Which map source?", what: "Swap the tiles", why: "The old ones lag", gain: "2x faster pan", architecture: "Same; one dependency",
    options: [{ label: "OSM", consequence: "free, slower (this explanation is long enough for the founder to choose from the card alone)" }, { label: "Mapbox", consequence: "paid, faster (this explanation is long enough for the founder to choose from the card alone)" }], recommend: "OSM: free is enough",
  }, as("build-lead")));
  assert.deepEqual([again.item, again.state], [decided.item, "unchanged"]);
  const shown = parsed(await runTool(tool("milestone"), { title: "Map pans smoothly", context: "It lagged.", fixed: "Tiles are cached.", pages: ["Map=http://localhost:3000/map"] }, as("build-lead")));
  assert.equal(inbox.item(String(shown.item)).type, "milestone");
  assert.equal(inbox.item(String(shown.item)).pages[0]?.url, "http://localhost:3000/map");

  const handed = parsed(await runTool(tool("handoff"), { title: "Parser", summary: "Parses dates; npm test passes." }, as("build-lead")));
  assert.equal(handed.round, 1);
  assert.equal(world.state().work.find((w) => w.id === handed.work)?.toTeamId, world.state().teams.find((x) => x.name === "QA")!.id);
  const reviewed = parsed(await runTool(tool("review"), { work: handed.work, verdict: "accept", notes: "Read it; tests pass." }, as("qa-lead")));
  assert.deepEqual(reviewed, { work: handed.work, state: "accepted" });

  assert.match((await runTool(tool("team"), {}, as("build-crew"))).text, /Build/);
  assert.ok((await runTool(tool("crew_guide"), {}, as("build-lead"))).text.length > 0);
  const finish = await runTool(tool("crew_finish"), { slug: "no-such-worktree" }, as("build-lead"));
  assert.equal(finish.isError, true);
  assert.ok(parsed(finish).refused);
  const revive = await runTool(tool("crew_revive"), { member: "nobody" }, as("build-lead"));
  assert.equal(revive.isError, true);
  assert.match(String(parsed(revive).refused), /not a revived project/, "the office's refusal, as a result the model reads");
});

test("a lead takes its own card back by key or id, or marks it dealt with; another session's is refused and stays", async (t) => {
  const { inbox, as } = await office(t);
  const card = async (key: string, who = "build-lead") => String(parsed(await runTool(tool("milestone"), { key, title: key, context: "It lagged.", fixed: "Tiles are cached." }, as(who))).item);
  const [first, second, theirs] = [await card("map"), await card("tiles"), await card("other", "qa-lead")];
  assert.deepEqual(parsed(await runTool(tool("withdraw"), { item: "map" }, as("build-lead"))), { item: first, state: "withdrawn" });
  assert.deepEqual(parsed(await runTool(tool("withdraw"), { item: second, handled: true }, as("build-lead"))), { item: second, state: "resolved" });
  for (const item of ["other", theirs]) {
    const out = await runTool(tool("withdraw"), { item }, as("build-lead"));
    assert.equal(out.isError, true);
    assert.match(String(parsed(out).refused), /no item ".*" for this session/);
  }
  assert.equal(inbox.item(theirs).state, "needs_attention");
});

test("a report's six parts are fields: what is missing or loose is refused as a result the model can fix", async (t) => {
  const { world, as } = await office(t);
  const done = { status: "done", changed: ["src/parser.ts"], why: "Dates were parsed as local time.", verified: ["npm test: 212/212 pass"] };
  assert.equal(parsed(await runTool(tool("report"), { status: "done", changed: [], why: "x" }, as("build-crew"))).refused, "verified: is required");
  assert.match(String(parsed(await runTool(tool("report"), { ...done, status: "finished" }, as("build-crew"))).refused), /^status: /);
  assert.match(String(parsed(await runTool(tool("report"), { ...done, verified: [] }, as("build-crew"))).refused), /^verified: a done report says what you ran/);
  assert.equal(parsed(await runTool(tool("report"), { ...done, verified: ["ran the tests"] }, as("build-crew"))).refused, 'verified.0: write it as "command: result"');
  assert.match(String(parsed(await runTool(tool("report"), { ...done, commit: "HEAD" }, as("build-crew"))).refused), /not a commit hash/);
  assert.match(String(parsed(await runTool(tool("report"), done, as("build-lead"))).refused), /goes to your team's lead, and you have none/);
  assert.equal(world.state().messages.length, 0, "nothing refused reached anyone");
  const blocked = parsed(await runTool(tool("report"), { status: "blocked", changed: [], why: "The schema is QA's.", verified: [], needs_outside: "a column in QA's schema" }, as("build-crew")));
  assert.equal(blocked.reached, 1, "blocked needs no verification");
});

test("a report reaches the lead only, on the latest thread the two share, as the six parts, with its fields kept", async (t) => {
  const { world, agent, as } = await office(t);
  const lead = agent("build-lead");
  const done = { status: "done", changed: ["src/parser.ts", "test/parser.test.ts"], why: "Dates were parsed as local time.", verified: ["npm test: 212/212 pass", "npm run build: exit 0"], questions: "Keep the old parser for a release?", commit: "5a0e1ba" };
  const first = parsed(await runTool(tool("report"), { ...done, status: "progress", verified: [] }, as("build-crew")));
  assert.match(String(first.thread), /^t[0-9a-z]{8}$/, "the first report starts the task's thread");
  const task = parsed(await runTool(tool("say"), { to: "build-crew", text: "Also handle time zones." }, as("build-lead")));
  const reported = parsed(await runTool(tool("report"), done, as("build-crew")));
  assert.equal(reported.thread, task.thread, "on the lead's latest message to it");
  const message = world.state().messages.find((m) => m.id === reported.message)!;
  assert.deepEqual(message.deliveries.map((d) => d.agentId), [lead.id]);
  assert.equal(message.text, [
    "Report: done · commit 5a0e1ba",
    "Changed: src/parser.ts, test/parser.test.ts",
    "Why: Dates were parsed as local time.",
    "Verified: npm test: 212/212 pass; npm run build: exit 0",
    "Questions: Keep the old parser for a release?",
  ].join("\n"));
  assert.deepEqual(message.report, { status: "done", changed: done.changed, why: done.why, verified: done.verified, questions: done.questions, commit: "5a0e1ba" });
  const context = as("build-crew");
  const once = parsed(await runTool(tool("report"), done, { ...context, callId: "toolu_same" }));
  const twice = parsed(await runTool(tool("report"), done, { ...context, callId: "toolu_same" }));
  assert.equal(twice.message, once.message, "the same call is one report");
});

test("the office gives each session its seat: role, and the features its team has", async (t) => {
  const { as } = await office(t);
  const seat = async (name: string) => (await as(name).client.team()).talk;
  assert.deepEqual(await seat("build-lead"), { role: "lead", features: ["reviews", "lanes"] }, "a standing team has lanes");
  assert.deepEqual(await seat("build-crew"), { role: "crew", features: ["reviews", "lanes"] });
  assert.deepEqual(await seat("qa-lead"), { role: "lead", features: ["reviews", "lanes"] }, "a team that reviews another's work has reviews");
  assert.deepEqual(await seat("solo"), { role: "lead", features: [] }, "a session on no team answers to the founder");
  assert.deepEqual(toolsFor("lead", ["reviews"]).map((x) => x.name), ["say", "team", "decide", "milestone", "withdraw", "handoff", "review", "crew_guide", "crew_start", "crew_finish", "crew_revive", "unlanded"]);
  assert.deepEqual(toolsFor("lead", ["lanes"]).slice(-2).map((x) => x.name), ["lane_status", "lane_recover"], "a standing team's lead recovers its lanes");
  assert.deepEqual(toolsFor("crew", ["lanes"]).map((x) => x.name), ["say", "team", "report"], "lanes are its lead's to recover");
});

test("pipeline_step check runs the step's named commands where the session's commands run and records them: a full pass with complete completes it, a failure is reported and says so", async () => {
  const run = { id: "r1", revision: 7, steps: [], candidate: { head: "0123456789abcdef", checkout: "/repo/ida" } };
  const ran = (exitCode: number) => ({ command: "npm test", exitCode, durationMs: 4_200, outputTail: exitCode ? "1 failing" : "ok" });
  const evidence = (exitCode: number) => [{ kind: "check" as const, summary: `npm test exit ${exitCode}`, command: "npm test", exitCode, candidate: run.candidate.head }];
  const { calls, context, session } = recorded({
    "/api/agent/pipeline/status": { text: "", run, team: { teamId: "t1" } },
    "/api/agent/pipeline/done": { id: "r1", revision: 8, steps: [{ nodeId: "test", state: "done" }] },
    "/api/agent/pipeline/report": { id: "r1", revision: 8, steps: [{ nodeId: "test", state: "reported" }] },
  });
  const asked: Array<{ node: string; how: string; refresh: string }> = [];
  context.check = async (r, node, hints) => {
    asked.push({ node, ...hints });
    assert.equal(r.id, "r1", "it is given the run the office showed");
    return node === "test" ? { commands: ["npm test"], evidence: evidence(0), ran: [ran(0)], failed: null } : { commands: ["npm test"], evidence: evidence(1), ran: [ran(1)], failed: "`npm test` exited 1" };
  };
  const passed = parsed(await runTool(tool("pipeline_step"), { run: "r1", node: "test", action: "check", complete: true }, context));
  assert.deepEqual(passed, { run: "r1", revision: 8, step: "done", ran: ["npm test: exit 0 in 4.2s"] });
  assert.deepEqual(calls.at(-1)!.body, { session, runId: "r1", clientId: "toolu_01", expectedRevision: 7, nodeId: "test", notes: "Ran npm test at 0123456789", evidence: evidence(0) });
  assert.equal(calls.at(-1)!.path, "/api/agent/pipeline/done");
  assert.ok(!asked[0]!.how.includes("inbox ") && !asked[0]!.refresh.includes("inbox "), "its hints name tools, never a command");

  const failed = parsed(await runTool(tool("pipeline_step"), { run: "r1", node: "lint", action: "check", complete: true, notes: "Lint." }, context));
  assert.equal(calls.at(-1)!.path, "/api/agent/pipeline/report", "a failure never completes the step");
  assert.deepEqual(calls.at(-1)!.body!.evidence, evidence(1), "it is still recorded, as evidence that does not count");
  assert.match(String(failed.failed), /npm test` exited 1: recorded, but it does not count/);
  assert.equal(failed.output, "1 failing");

  const unchecked = parsed(await runTool(tool("pipeline_step"), { run: "r1", node: "test", action: "check" }, { ...context, check: async () => { throw new Error("checkout /repo/ida is at 89abcdef01, not the run's candidate"); } }));
  assert.match(String(unchecked.refused), /not the run's candidate/);
  const { check: _none, ...shell } = context;
  assert.match(String(parsed(await runTool(tool("pipeline_step"), { run: "r1", node: "test", action: "check" }, shell)).refused), /cannot run a command here/);
  assert.match(String(parsed(await runTool(tool("pipeline_step"), { run: "r1", node: "test", action: "report" }, context)).refused), /notes are empty: report needs notes/, "report and done still need notes");
});

test("pipeline_run carries a lead's run actions to the endpoints the CLI uses: start, branch with typed choices, a re-base without a revision, assign by name on the lead's team, reopen and abandon with why", async () => {
  const { calls, context, session } = recorded({
    "/api/agent/pipeline/status": { text: "", run: { id: "r1", revision: 7, steps: [] }, team: { teamId: "t1" } },
    "/api/agent/pipeline/start": { id: "r2", revision: 1, state: "open", steps: [], note: "already started" },
    "/api/agent/pipeline/branch": { id: "r1", revision: 8, state: "open", steps: [] },
    "/api/agent/pipeline/assign": { id: "r1", revision: 8, state: "open", steps: [{ nodeId: "build", state: "pending" }] },
    "/api/agent/pipeline/reopen": { id: "r1", revision: 8, state: "open", steps: [{ nodeId: "build", state: "pending" }] },
    "/api/agent/pipeline/abandon": { id: "r1", revision: 8, state: "abandoned", steps: [] },
    "/api/world": { agents: [{ id: "a-bo", name: "Bo", teamId: "t1" }, { id: "a-cy", name: "Cy", teamId: "t2" }] },
  });
  const body = () => calls.at(-1)!.body;
  const ids = { session, clientId: "toolu_01" };
  assert.deepEqual(parsed(await runTool(tool("pipeline_run"), { action: "start", base: "dev", candidate: "HEAD" }, context)), { run: "r2", revision: 1, state: "open", note: "already started" });
  assert.deepEqual(body(), { ...ids, base: "dev", candidate: "HEAD" });
  await runTool(tool("pipeline_run"), { action: "branch", run: "r1", select: ["ui=true", "docs=false", "area=map"], notes: "Map only." }, context);
  assert.deepEqual(body(), { ...ids, runId: "r1", expectedRevision: 7, selections: { ui: true, docs: false, area: "map" }, rationale: "Map only.", notes: "Map only." });
  await runTool(tool("pipeline_run"), { action: "branch", run: "r1", base: "origin/dev", candidate: "HEAD", notes: "Rebased." }, context);
  assert.ok(!("expectedRevision" in body()!), "a re-base names no revision, so a retry never takes a newer one");
  assert.deepEqual(parsed(await runTool(tool("pipeline_run"), { action: "assign", run: "r1", node: "build", agent: "bo" }, context)).step, "pending");
  assert.deepEqual(body(), { ...ids, runId: "r1", expectedRevision: 7, nodeId: "build", agentId: "a-bo" });
  const before = calls.length;
  assert.match(String(parsed(await runTool(tool("pipeline_run"), { action: "assign", run: "r1", node: "build", agent: "Cy" }, context)).refused), /Cy is not on your team/);
  assert.ok(!calls.slice(before).some((c) => c.path.endsWith("/assign")), "nothing assigned to another team's member");
  await runTool(tool("pipeline_run"), { action: "reopen", run: "r1", node: "build", notes: "Flaky." }, context);
  assert.deepEqual(body(), { ...ids, runId: "r1", expectedRevision: 7, nodeId: "build", notes: "Flaky." });
  await runTool(tool("pipeline_run"), { action: "abandon", run: "r1", notes: "Superseded." }, context);
  assert.deepEqual(body(), { ...ids, runId: "r1", notes: "Superseded." });
  for (const [args, why] of [[{ action: "branch" }, /needs the run/], [{ action: "reopen", run: "r1", node: "build" }, /needs notes/], [{ action: "assign", run: "r1" }, /needs the step/], [{ action: "branch", run: "r1", select: ["ui"], notes: "x" }, /not field=value/], [{ action: "start", checkout: "repo" }, /not an absolute path/]] as const) {
    assert.match(String(parsed(await runTool(tool("pipeline_run"), args, context)).refused), why);
  }
});
