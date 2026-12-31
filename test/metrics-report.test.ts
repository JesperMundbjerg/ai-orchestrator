import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase, sessionKey } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { createOffice } from "../src/server/office.ts";
import { metric, type MetricInput, type MetricRun } from "../src/server/metrics/registry.ts";
import { MetricsReports, metricsQuery } from "../src/server/metrics/report.ts";
import { localDay, type Filing } from "../src/server/metrics/runs.ts";
import { metricsText } from "../src/cli/metrics.ts";
import { ValidationError } from "../src/shared/agent-protocol.ts";
import type { MetricsReport } from "../src/shared/types.ts";
import { closeServer, listenMade, tempDir } from "./helpers.ts";

// The run metrics report (metrics/registry.ts, landings.ts, report.ts; `inbox metrics`, GET /api/metrics). Runs are seeded
// rows; landings come from a scratch git repository in a temporary folder. No real record is read.

const run = promisify(execFile);
const DAY = "2026-12-16";
const T0 = new Date(2026, 11, 16, 12).getTime();
const NOW = () => new Date(2026, 11, 18, 9);
const RAW = "9f8e7d6c-5b4a-4392-8a1b-0c9d8e7f6a5b";
const MIN = 60_000;
const ZERO = { applyMs: 0, gatesMs: 0, reviewMs: 0, commitMs: 0, waitMs: 0, setupMs: 0, otherMs: 0 };

/** A row with the table's required columns filled: text '', numbers 0, unless given. */
function insert(db: DatabaseSync, table: string, values: Record<string, unknown>) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[];
  const row = { ...values };
  for (const c of cols) if (!(c.name in row) && c.notnull && c.dflt_value == null) row[c.name] = /INT/.test(c.type) ? 0 : c.name.endsWith("_at") ? new Date(T0).toISOString() : "";
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k] as string | number | null));
}

function seedRun(db: DatabaseSync, key: string, startedAt: number, over: Record<string, unknown> = {}) {
  insert(db, "runs", { session_key: key, started_at: startedAt, day: localDay(startedAt), harness: "claude", status: "done", open: 0, ended_at: startedAt + 20 * MIN,
    elapsed_ms: 20 * MIN, active_ms: 10 * MIN, phases: JSON.stringify({ ...ZERO, gatesMs: 4 * MIN, otherMs: 6 * MIN }), checks: JSON.stringify({ "npm test": { calls: 2, ms: 4 * MIN } }),
    input: 10, output: 100, cache_write: 1000, cache_read: 50_000, tokens: 1110, ...over });
}

function session(db: DatabaseSync, key: string, over: Record<string, unknown> = {}) {
  insert(db, "run_sessions", { session_key: key, harness: "claude", source: "claude-copy", agent_name: "Ada", team_id: "t1", team_name: "Atoms", project: "lab", attributed_by: "seen", ...over });
}

/** A comment's conversation as its entry kinds, in order; "still-wrong" is the founder's verdict. */
function thread(db: DatabaseSync, comment: string, ...kinds: string[]) {
  kinds.forEach((kind, i) => insert(db, "page_comment_entries", { n: i + 1, comment_id: comment, at: new Date(T0).toISOString(),
    ...(kind === "still-wrong" ? { kind: "verdict", from_side: "founder", verdict: kind } : { kind, from_side: kind === "comment" ? "founder" : "team" }) }));
}

async function git(cwd: string, args: string[], when?: number) {
  const date = when ? new Date(when).toISOString() : undefined;
  return (await run("git", args, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
    ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}), HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" } })).stdout.trim();
}

/** A repository whose main has, in the window: two commits, a merged branch (one first-parent landing) and a revert. */
async function repository(t: TestContext) {
  const root = join(tempDir(t, "metrics-repo"), "lab");
  mkdirSync(root, { recursive: true });
  await git(root, ["init", "-q", "-b", "main"]);
  const commit = async (file: string, when: number) => { writeFileSync(join(root, file), file); await git(root, ["add", file]); await git(root, ["commit", "-q", "-m", `add ${file}`], when); return git(root, ["rev-parse", "HEAD"]); };
  await commit("old", T0 - 10 * 86_400_000);
  const first = await commit("a", T0);
  await git(root, ["checkout", "-q", "-b", "side"]);
  await commit("b", T0 + MIN);
  await commit("c", T0 + 2 * MIN);
  await git(root, ["checkout", "-q", "main"]);
  await git(root, ["merge", "-q", "--no-ff", "-m", "merge side", "side"], T0 + 3 * MIN);
  await git(root, ["revert", "--no-edit", first], T0 + 4 * MIN);
  return { root, first };
}

function office(t: TestContext, root: string | null) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const filing = (folder: string): Filing | null => (root && folder.startsWith(root)) || folder.startsWith("/work/lab") ? { root: root ?? "/work/lab", repo: "lab", project: "lab", rules: { checks: [], scripts: [] } } : null;
  insert(db, "teams", { id: "t1", name: "Atoms", path: root ?? "/work/lab" });
  const reports = new MetricsReports(db, { filing, now: NOW });
  return { db, reports };
}

test("registry: office families measure from records, a missing count is null and never 0, FysikLab's old ids are named and no longer measured, and anything else is unknown", () => {
  const r = (over: Partial<MetricRun>): MetricRun => ({ project: "lab", teamId: "t1", startedAt: T0, activeMs: 10 * MIN, phases: { ...ZERO, gatesMs: 4 * MIN, otherMs: 6 * MIN },
    checks: { "npm test": { calls: 2, ms: 4 * MIN } }, errors: 1, tokens: 1000, cacheRead: 5000, ...over });
  const input: MetricInput = { runs: [r({}), r({ tokens: null, checks: { "npm run test": { calls: 1, ms: 2 * MIN } } }), r({ project: "other" })],
    landings: [{ project: "lab", at: T0, revert: false }, { project: "lab", at: T0 + 1, revert: true }], comments: [], items: null, landed: new Set(["lab"]), from: T0 - 1, to: T0 + 86_400_000 };
  const value = (id: string) => metric(id)!.compute(input);

  assert.deepEqual(value("land-min@lab"), { value: 10, n: 2, unknown: 0 }, "20 active minutes over two landings");
  assert.deepEqual(value("land-tokens@lab"), { value: 500, n: 2, unknown: 1 }, "the run without tokens is left out and counted");
  assert.deepEqual(value("check-min-per-call:test@lab"), { value: 2, n: 3 }, "npm test and npm run test are one script");
  assert.equal(value("check-share@lab").value, 40);
  assert.equal(value("model-share@lab").value, 60);
  assert.deepEqual(value("reverts@lab"), { value: 0.5, n: 2 });
  assert.deepEqual(value("errors-per-run@all"), { value: 1, n: 3 });
  assert.deepEqual(value("land-min@other"), { value: null, n: 0 }, "a project whose repository was not read has no landings, not zero");
  assert.deepEqual(value("land-min@all"), { value: 10, n: 2, unknown: 0 }, "over all projects, the runs of a project whose landings were not read are left out");
  assert.deepEqual(value("still-wrong-per-comment@lab"), { value: null, n: 0 }, "no comments: nothing to divide");
  assert.deepEqual(value("changes-requested-per-item@lab"), { value: null, n: 0 }, "items not read: unmeasured");

  const fysiklab = metric("gate-min:typecheck@cosmology");
  assert.equal(fysiklab?.foreign, "fysiklab");
  assert.deepEqual(fysiklab?.compute(input), { value: null, n: 0 });
  assert.equal(metric("share of gate minutes attributable to a named npm script")?.foreign, "fysiklab");
  assert.equal(metric("land-min@Not A Slug"), null);
  assert.equal(metric("vibes@all"), null);
});

test("a project's report: first-parent landings and a revert from its branch, a pipeline landing published elsewhere, returns, runs by team, nothing private", async (t) => {
  const { root, first } = await repository(t);
  const { db, reports } = office(t, root);
  const lead = sessionKey("claude", RAW);
  session(db, lead);
  seedRun(db, lead, T0);
  seedRun(db, lead, T0 + 30 * MIN, { tokens: null, input: null, output: null, cache_write: null, cache_read: null, errors: 2 });
  seedRun(db, lead, T0 - 5 * 86_400_000, { active_ms: 99 * MIN });
  session(db, "claude:loose", { team_id: null, team_name: null, attributed_by: "cwd" });
  seedRun(db, "claude:loose", T0 + MIN);
  session(db, "codex:nowhere", { harness: "codex", source: "codex", team_id: null, team_name: null, project: null, attributed_by: null });
  seedRun(db, "codex:nowhere", T0 + MIN, { harness: "codex" });

  // Pipelines: one landed a tip the branch has (counted once), one published a tip the branch does not have.
  insert(db, "pipeline_runs", { id: "r1", team_id: "t1", ledger_team_id: "t1", snapshot: "{}" });
  insert(db, "events", { at: new Date(T0 + 5 * MIN).toISOString(), actor: "x", kind: "pipeline.landed", detail: JSON.stringify({ runId: "r1", tip: first }) });
  insert(db, "events", { at: new Date(T0 + 6 * MIN).toISOString(), actor: "x", kind: "pipeline.landed", detail: JSON.stringify({ runId: "r1", tip: "f".repeat(40) }) });

  // The founder sent one page comment back twice, and asked once for changes on one of the lead's two items.
  for (const id of ["c1", "c2"]) insert(db, "page_comments", { id, team_id: "t1", status: "open", created_at: new Date(T0).toISOString() });
  thread(db, "c1", "fix", "still-wrong", "fix", "still-wrong");
  insert(db, "projects", { id: "p1", name: "lab", root });
  insert(db, "tasks", { id: "k1", project_id: "p1", harness: "claude", session_id: RAW, cwd: "/somewhere/else" });
  insert(db, "items", { id: "i1", key: "i1", task_id: "k1", type: "decide", revision: 1, state: "needs_attention", blocking: 0 });
  // A milestone its page comments show has no card, and is still work that was shown.
  insert(db, "items", { id: "i2", key: "i2", task_id: "k1", type: "milestone", revision: 1, state: "resolved", blocking: 0 });
  insert(db, "replies", { id: "r-1", item_id: "i1", revision: 1, action: "request_changes", state: "queued" });

  const report = await reports.report(metricsQuery(new URLSearchParams({ from: DAY, to: DAY })));
  assert.equal(report.from, DAY);
  assert.equal(report.to, DAY);
  const lab = report.projects.find((p) => p.project === "lab")!;
  assert.equal(lab.repo, "lab");
  assert.equal(lab.landingBranch, "main");
  assert.equal(lab.landings, 4, "a, the merge (its side commits are not first-parent), the revert and one published pipeline landing; the old commit is outside");
  assert.equal(lab.reverts, 1);
  assert.equal(lab.runs, 3, "the lead's two runs in the window, and the loose session filed to lab by its folder");
  assert.equal(lab.activeMs, 30 * MIN);
  assert.equal(lab.tokens.fresh, 2220);
  assert.equal(lab.tokens.runsWithoutTokens, 1);
  assert.deepEqual(lab.checks["npm test"], { calls: 6, ms: 12 * MIN });
  assert.deepEqual(lab.byTeam, [{ team: "Atoms", runs: 2, activeMs: 20 * MIN }, { team: null, runs: 1, activeMs: 10 * MIN }]);
  assert.equal(lab.comments, 2);
  assert.equal(lab.stillWrongReturns, 2);
  assert.equal(lab.items, 2, "items filed as the lead's session is filed, not by the task's folder");
  assert.equal(lab.changesRequested, 1);
  const m = (id: string) => lab.metrics.find((x) => x.id === id);
  assert.equal(m("land-min@lab")?.value, 7.5, "30 active minutes over four landings");
  assert.equal(m("land-tokens@lab")?.unknown, 1);
  assert.equal(m("still-wrong-per-comment@lab")?.value, 1);
  assert.equal(m("changes-requested-per-item@lab")?.value, 0.5);
  assert.ok(m("check-min-per-call:test@lab"), "the window's checks get their own per-call metric");
  assert.equal(report.all.runs, 3, "runs under no project are in no total");
  assert.deepEqual(report.unattributed, { sessions: 2, runs: 2, withoutProject: 1, comments: 0 });

  const text = JSON.stringify(report) + metricsText(report);
  for (const secret of [RAW, root, "/somewhere", "codex:nowhere", "claude:loose"]) assert.ok(!text.includes(secret), `the report shows no ${secret}`);
  assert.match(metricsText(report), /lab: 3 runs, 0\.5 h active, 4 landings \(1 revert\) on main/);
  assert.match(metricsText(report), /unattributed: 2 office runs in 2 sessions filed under no team \(1 under no project either/);
});

test("a project whose repository cannot be read has landings null, not zero, and its land metrics unmeasured", async (t) => {
  const { db, reports } = office(t, null);
  session(db, "claude:a");
  seedRun(db, "claude:a", T0);
  const report = await reports.report({ project: "lab", from: DAY, to: DAY });
  assert.equal(report.projects.length, 1);
  const lab = report.projects[0]!;
  assert.equal(lab.landings, null);
  assert.equal(lab.reverts, null);
  assert.equal(lab.runs, 1);
  assert.equal(lab.metrics.find((x) => x.id === "land-min@lab")?.value, null);
  assert.match(metricsText(report), /landings unread/);
});

test("a query is refused with the field it is about: a bad day, a bad project, an inverted or overlong window", async (t) => {
  const refused = (params: Record<string, string>, field: string) =>
    assert.throws(() => metricsQuery(new URLSearchParams(params)), (e: unknown) => e instanceof ValidationError && e.details[0]?.path === field);
  refused({ from: "2026-13-01" }, "from");
  refused({ to: "yesterday" }, "to");
  refused({ project: "../etc" }, "project");
  assert.deepEqual(metricsQuery(new URLSearchParams({ project: "all" })), {});
  const { reports } = office(t, null);
  await assert.rejects(reports.report({ from: "2026-12-18", to: "2026-12-16" }), (e: unknown) => e instanceof ValidationError && e.details[0]?.path === "from");
  await assert.rejects(reports.report({ from: "2024-01-01", to: "2026-12-16" }), (e: unknown) => e instanceof ValidationError && e.details[0]?.path === "from");
  const week = await reports.report({});
  assert.equal(week.to, "2026-12-18");
  assert.equal(week.from, "2026-12-12", "the default is seven local days through today");
});

test("inbox metrics --json --project prints the service's report; GET /api/metrics refuses a bad day with 400", async (t) => {
  const dir = tempDir(t, "metrics-cli");
  const o = createOffice({ dir: join(dir, "data"), startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
    herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" }, piStore: join(dir, "no-pi.json"), claudeProjects: join(dir, "none"), stallWatch: false, log: () => {} });
  t.after(() => o.stop());
  insert(o.db, "teams", { id: "t1", name: "Atoms", path: "/work/lab" });
  session(o.db, "claude:a");
  seedRun(o.db, "claude:a", T0);
  const metrics = new MetricsReports(o.db, { filing: (f) => (f.startsWith("/work/lab") ? { root: "/work/lab", repo: "lab", project: "lab", rules: { checks: [], scripts: [] } } : null), now: NOW });
  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, o.herdr, { ...o, metrics, port, staticDir: null }));
  t.after(() => closeServer(server));

  // Asynchronously: the server answering it runs in this process.
  const { stdout: out } = await run(process.execPath, ["bin/inbox", "metrics", "--json", "--project", "lab", "--from", DAY, "--to", DAY],
    { encoding: "utf8", env: { PATH: process.env.PATH, INBOX_URL: `http://127.0.0.1:${port}` } });
  const report = JSON.parse(out) as MetricsReport;
  assert.deepEqual(report.projects.map((p) => [p.project, p.runs]), [["lab", 1]]);
  assert.equal(report.from, DAY);
  const bad = await fetch(`http://127.0.0.1:${port}/api/metrics?from=2026-02-30`);
  assert.equal(bad.status, 400);
});

test("only a fix sent back is a return: the founder sending back an answer or a decline is not a failed fix", async (t) => {
  const { db, reports } = office(t, null);
  session(db, "claude:a");
  seedRun(db, "claude:a", T0);
  const threads = {
    answered: ["comment", "answer", "still-wrong"],
    declined: ["comment", "decline", "still-wrong"],
    fixed: ["comment", "fix", "still-wrong"],
    // The question's answer is the founder's own; the round it is in still ends with no fix.
    asked: ["comment", "question", "answer", "answer", "still-wrong"],
    // Answered and sent back, then fixed and sent back: one return. Fixed, then sent back twice with only an answer between: one.
    "answer then fix": ["comment", "answer", "still-wrong", "fix", "still-wrong"],
    "fix then answer": ["comment", "fix", "still-wrong", "answer", "still-wrong"],
  };
  for (const [id, kinds] of Object.entries(threads)) {
    insert(db, "page_comments", { id, team_id: "t1", status: "open", created_at: new Date(T0).toISOString() });
    thread(db, id, ...kinds);
  }
  const lab = (await reports.report({ from: DAY, to: DAY })).projects.find((p) => p.project === "lab")!;
  assert.equal(lab.comments, 6);
  assert.equal(lab.stillWrongReturns, 3);
  assert.equal(lab.metrics.find((m) => m.id === "still-wrong-per-comment@lab")!.value, 0.5);
});

test("a standing team's page comments count under the project its sessions are filed in, as its runs do", async (t) => {
  const { db, reports } = office(t, null);
  insert(db, "teams", { id: "mc", name: "Mission Control", standing: 1 });
  session(db, "claude:mc", { team_id: "mc", team_name: "Mission Control" });
  seedRun(db, "claude:mc", T0);
  insert(db, "page_comments", { id: "c1", team_id: "mc", status: "open", created_at: new Date(T0).toISOString() });
  thread(db, "c1", "fix", "still-wrong");
  const lab = (await reports.report({ from: DAY, to: DAY })).projects.find((p) => p.project === "lab")!;
  assert.deepEqual(lab.byTeam, [{ team: "Mission Control", runs: 1, activeMs: 10 * MIN }]);
  assert.equal(lab.comments, 1);
  assert.equal(lab.stillWrongReturns, 1);
});

test("a forgotten team's page comments are filed by the repository that holds their fix commits; the rest are counted, not dropped", async (t) => {
  const { root, first } = await repository(t);
  const other = join(tempDir(t, "metrics-other"), "other");
  mkdirSync(other);
  await git(other, ["init", "-q", "-b", "main"]);
  await git(other, ["commit", "-q", "--allow-empty", "-m", "elsewhere"], T0);
  const elsewhere = await git(other, ["rev-parse", "HEAD"]);

  const db = openDatabase(":memory:");
  t.after(() => db.close());
  insert(db, "teams", { id: "t1", name: "Atoms", path: root });
  insert(db, "teams", { id: "t2", name: "Other", path: other });
  const filing = (folder: string): Filing => ({ root: folder, repo: folder === root ? "lab" : "other", project: folder === root ? "lab" : "other", rules: { checks: [], scripts: [] } });
  const reports = new MetricsReports(db, { filing, now: NOW });
  // Both projects' pages are on one origin, as two dev servers on the same port are.
  const comment = (id: string, team: string, ...fixes: (string | null)[]) => {
    insert(db, "page_comments", { id, team_id: team, status: "open", origin: "http://localhost:3000", created_at: new Date(T0).toISOString() });
    fixes.forEach((sha, i) => insert(db, "page_comment_entries", { n: i + 1, comment_id: id, kind: "fix", from_side: "team", commit_sha: sha, at: new Date(T0).toISOString() }));
  };
  comment("lab", "t1");
  comment("other", "t2");
  // "gone": one commit the repository holds is enough, short or whole; one that no repository holds says nothing.
  comment("g1", "gone", first.slice(0, 12), "0".repeat(40));
  insert(db, "page_comment_entries", { n: 3, comment_id: "g1", kind: "verdict", from_side: "founder", verdict: "still-wrong", at: new Date(T0).toISOString() });
  comment("g2", "gone");
  // Commits of two projects, commits nowhere, and no commit at all settle nothing.
  comment("m1", "mixed", first);
  comment("m2", "mixed", elsewhere);
  comment("d1", "dropped", "0".repeat(40), "not a commit");
  comment("n1", "none", null);

  const report = await reports.report({ from: DAY, to: DAY });
  const lab = report.projects.find((p) => p.project === "lab")!;
  assert.equal(lab.comments, 3);
  assert.equal(lab.stillWrongReturns, 1);
  assert.equal(lab.commentTiming.rounds, 4, "g1's two rounds, g2 and lab's own");
  assert.equal(report.projects.find((p) => p.project === "other")!.comments, 1);
  assert.equal(report.all.comments, 4);
  assert.equal(report.unattributed.comments, 4);
  assert.match(metricsText(report), /^left out: 4 page comments of a team no record names a project for/m);
});

test("runs by talk version: the office's tool calls summed over the runs that counted them, the rest shown as not counted", async (t) => {
  const { db, reports } = office(t, null);
  session(db, "claude:v2");
  session(db, "claude:v1");
  seedRun(db, "claude:v2", T0, { talk: 2, tool_search: 3, office_calls: 4, office_failed: 1 });
  seedRun(db, "claude:v2", T0 + MIN, { talk: 2, tool_search: 1, office_calls: 2, office_failed: 0 });
  seedRun(db, "claude:v1", T0 + 2 * MIN, { talk: 1, tool_search: 0, office_calls: 0, office_failed: 0 });
  seedRun(db, "claude:v1", T0 + 3 * MIN, { talk: 1 });
  seedRun(db, "claude:v1", T0 + 4 * MIN);
  const report = await reports.report({ project: "lab", from: DAY, to: DAY });
  assert.deepEqual(report.projects[0]!.byTalk, [
    { talk: 2, runs: 2, counted: 2, toolSearch: 4, officeCalls: 6, officeFailed: 1 },
    { talk: 1, runs: 2, counted: 1, toolSearch: 0, officeCalls: 0, officeFailed: 0 },
    { talk: null, runs: 1, counted: 0, toolSearch: 0, officeCalls: 0, officeFailed: 0 },
  ], "a run measured before the counts is never a 0");
  assert.deepEqual(report.all.byTalk, report.projects[0]!.byTalk);
  const text = metricsText(report);
  assert.match(text, /talk 2: 2 runs, 2 counted: ToolSearch 4 \(2\.00\/run\), office calls 6 \(3\.00\/run\), failed or refused 1 \(17%\)/);
  assert.match(text, /talk unknown: 1 runs, office tools not counted/);
});

test("captures count each hold once, one for several page comments too; those for none are named by agent and team, and what nobody said is unknown", async (t) => {
  const { db, reports } = office(t, null);
  session(db, "lab-key");
  seedRun(db, "lab-key", T0);
  const hold = (id: number, over: Record<string, unknown>) => insert(db, "capture_holds", { id, lease_id: `cl_${id}`, agent_id: "a", agent_name: "Ada", team_id: "t1", granted_at: new Date(T0 + id * MIN).toISOString(), wait_ms: MIN, ended_at: new Date(T0 + 30 * MIN).toISOString(), held_ms: 5 * MIN, ...over });
  hold(1, { pictures: 4 });
  for (const comment_id of ["pc-a", "pc-b"]) insert(db, "capture_hold_comments", { comment_id, hold_id: 1, round: 1 });
  hold(2, { frames: 300 });
  hold(3, {});
  hold(4, { ended_at: null, held_ms: null });
  hold(5, { agent_name: "Cy", team_id: null, pictures: 9 });
  hold(6, { granted_at: new Date(T0 - 5 * 86_400_000).toISOString(), pictures: 100 });
  const report = await reports.report({ from: DAY, to: DAY });
  const lab = report.projects.find((p) => p.project === "lab")!.captures;
  assert.deepEqual(lab, { holds: 4, waitMs: 4 * MIN, usedMs: 15 * MIN, pictures: 4, frames: 300, unsaid: 1, loose: [{ team: "Atoms", agent: "Ada", holds: 3, usedMs: 10 * MIN }] });
  assert.equal(report.all.captures.holds, 5, "one of no team counts in the whole only");
  assert.match(metricsText(report), /captures: 4, waited 4 min, used 15 min, 4 pictures, 300 film frames \(1 did not say\); for no page comment: Ada \(Atoms\) 3, 10 min/);
  db.exec("DELETE FROM capture_hold_comments; DELETE FROM capture_holds WHERE id != 4");
  assert.match(metricsText(await reports.report({ from: DAY, to: DAY })), /captures: 1, waited 1 min, used \?, pictures not known/);
});
