import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { createOffice } from "../src/server/office.ts";
import { MetricsReports } from "../src/server/metrics/report.ts";
import { localDay, type Filing } from "../src/server/metrics/runs.ts";
import { measureTrailers, parseMeasureTrailers, parseWindow, scopedMetric, verdictOf } from "../src/server/metrics/trailers.ts";
import { trailerLine, trailersText } from "../src/cli/metrics.ts";
import type { MetricsTrailers } from "../src/shared/types.ts";
import { closeServer, listenMade, tempDir } from "./helpers.ts";

// Measure: trailers re-measured (metrics/trailers.ts; `inbox metrics --measure-trailers`, GET /api/metrics/trailers). The
// trailers sit in a scratch git repository in a temporary folder; runs are seeded rows.

const run = promisify(execFile);
const T0 = new Date(2026, 11, 16, 12).getTime();
const NOW = () => new Date(2026, 11, 18, 9);
const MIN = 60_000;

function insert(db: DatabaseSync, table: string, values: Record<string, unknown>) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
  const row = { ...values };
  for (const c of cols) if (!(c.name in row) && c.notnull && c.dflt_value == null) row[c.name] = /INT/.test(c.type) ? 0 : c.name.endsWith("_at") ? new Date(T0).toISOString() : "";
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k] as string | number | null));
}

async function git(cwd: string, args: string[], when?: number) {
  const date = when ? { GIT_AUTHOR_DATE: new Date(when).toISOString(), GIT_COMMITTER_DATE: new Date(when).toISOString() } : {};
  return (await run("git", args, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", ...date } })).stdout.trim();
}

/** A repository whose main carries trailers at T0, then five more landings. */
async function repository(t: TestContext) {
  const root = join(tempDir(t, "trailers-repo"), "lab");
  mkdirSync(root, { recursive: true });
  await git(root, ["init", "-q", "-b", "main"]);
  const commit = async (file: string, when: number, message: string) => { writeFileSync(join(root, file), file); await git(root, ["add", file]); await git(root, ["commit", "-q", "-m", message], when); };
  await commit("old", T0 - 20 * 86_400_000, "start");
  await commit("a", T0, [
    "checks: one fewer pass", "", "Body.", "",
    "Measure: land-min@all, baseline 20 (whole history, by hand)",
    "Expect: land-min@all < 15",
    "Revert-if: land-min@all > 30",
    "Measure: errors-per-run@lab, baseline 1 (2026-12-01..12-02, run records)",
    "Measure: gate-share@cosmology, baseline 47",
    "Measure: land-min@ghost, baseline 3",
    "Measure: reverts@all, baseline unrecorded",
  ].join("\n"));
  for (let i = 1; i <= 4; i++) await commit(`f${i}`, T0 + i * MIN, `fix ${i}`);
  await commit("f5", T0 + 5 * MIN, "retry less\n\nMeasure: errors-per-run@all, baseline 1 (2026-12-01..12-02, run records)");
  return root;
}

test("parsing: windows in local days with the end day included, conditions per id, a baseline that is no number kept as unparsed", () => {
  assert.deepEqual(parseWindow("2026-11-28..12-02, office"), { from: new Date(2026, 10, 28).getTime(), to: new Date(2026, 11, 3).getTime() });
  assert.deepEqual(parseWindow("2026-12-30..2027-01-02"), { from: new Date(2026, 11, 30).getTime(), to: new Date(2027, 0, 3).getTime() });
  assert.equal(parseWindow("whole history"), null);
  const [land, loose] = parseMeasureTrailers("x\n\nMeasure: land-min@all, baseline 20 min (2026-12-01..12-07, by hand)\nExpect: land-min@all < 15\nExpect: other@all > 1\nMeasure: reverts@all, baseline unrecorded");
  assert.equal(land?.baseline, 20);
  assert.equal(land?.baselineText, "20 min");
  assert.deepEqual(land?.expect, [{ id: "land-min@all", op: "<", number: 15 }], "a condition goes with its own metric only");
  assert.equal(loose?.unparsed, true);
  assert.equal(loose?.baselineText, "unrecorded");
});

test("verdicts as FysikLab gives them: unmeasured, too few under 5, no change within 5%, helped or worse by which way is better", () => {
  const lower = { better: "lower" as const };
  assert.equal(verdictOf(lower, null, { value: null, n: 0 }, 10), "unmeasured");
  assert.equal(verdictOf(lower, null, { value: 1, n: 4 }, 10), "too few");
  assert.equal(verdictOf(lower, { value: 10, n: 4 }, { value: 1, n: 9 }, 99), "too few", "the before side counts too");
  assert.equal(verdictOf(lower, { value: 10, n: 9 }, { value: 10.4, n: 9 }, 99), "no change", "the before value, not the trailer's, when there is one");
  assert.equal(verdictOf(lower, null, { value: 8, n: 9 }, 10), "helped");
  assert.equal(verdictOf({ better: "higher" }, null, { value: 8, n: 9 }, 10), "worse");
});

test("scope: @all in a project's trailer is that project, another scope must be an office project, FysikLab's own ids are named as no longer measured, not as unknown", () => {
  const known = new Set(["lab"]);
  assert.equal(scopedMetric("land-min@all", "lab", known).metric?.id, "land-min@lab");
  assert.equal(scopedMetric("reverts@lab", "other", known).metric?.id, "reverts@lab");
  assert.deepEqual(scopedMetric("land-min@ghost", "lab", known), { metric: null, note: 'no office project "ghost"' });
  assert.match(scopedMetric("gate-share@cosmology", "lab", known).note ?? "", /FysikLab's own metric, which nothing has measured since 2026-12-26: measure by hand/);
  assert.match(scopedMetric("share of things", "lab", known).note ?? "", /measure by hand/);
});

test("two commits measuring one metric over overlapping after windows name each other; the verdict stands", () => {
  const data = { runs: [], landings: [], comments: [], commentRounds: [], asOf: T0, items: [], rebaseWaits: [], suites: null, landed: new Set<string>() };
  const DAY = 86_400_000;
  const week = "(2026-12-01..12-07, by hand)";
  const entry = (sha: string, at: number, message: string, project = "lab") =>
    parseMeasureTrailers(message).map((trailer) => ({ trailer, commit: { project, sha, subject: sha, at } }));
  const overlaps = (list: ReturnType<typeof entry>, now = T0 + 60 * DAY) =>
    measureTrailers(list, now, data, new Set(["lab", "other"])).map((m) => m.overlaps ?? []);
  const reverts = `Measure: reverts@lab, baseline 1 ${week}`;

  assert.deepEqual(overlaps([...entry("a", T0, reverts), ...entry("b", T0 + DAY, reverts)]), [["b"], ["a"]]);
  assert.deepEqual(overlaps([...entry("a", T0, reverts), ...entry("b", T0 + 7 * DAY, reverts)]), [[], []], "one window ends where the next begins");
  assert.deepEqual(overlaps([...entry("a", T0, reverts), ...entry("b", T0 + DAY, reverts)], T0 + 2 * DAY), [["b"], ["a"]], "not yet due");
  assert.deepEqual(overlaps([...entry("a", T0, `${reverts}\nMeasure: reverts@all, baseline 1 ${week}`)]), [[], []], "one commit");
  assert.deepEqual(overlaps([...entry("a", T0, `Measure: reverts@all, baseline 1 ${week}`), ...entry("b", T0 + DAY, `${reverts}\nMeasure: reverts@all, baseline 1 ${week}`)]),
    [["b"], ["a"], ["a"]], "@all is the project's own name, and a commit is named once");
  assert.deepEqual(overlaps([...entry("a", T0, reverts), ...entry("b", T0, `Measure: land-min@lab, baseline 1 ${week}`)]), [[], []], "different metrics");
  assert.deepEqual(overlaps([...entry("a", T0, reverts), ...entry("b", T0, reverts, "other")]), [[], []], "another project's commits are its own");
  assert.deepEqual(overlaps([...entry("a", T0, "Measure: reverts@lab, baseline 1"), ...entry("b", T0 + 30 * DAY, reverts)]), [["b"], ["a"]], "no window: to now");
  assert.deepEqual(overlaps([...entry("a", T0, "Measure: reverts@lab, baseline unrecorded"), ...entry("b", T0, reverts)]), [[], []], "an unmeasured trailer warns of nothing");

  const [first] = measureTrailers([...entry("a", T0, reverts), ...entry("b0123456789abcdef", T0 + DAY, reverts)], T0 + 60 * DAY, data, new Set(["lab"]));
  assert.equal(first?.verdict, "unmeasured");
  assert.match(trailerLine(first!), /unmeasured\n  overlaps b012345678 on this metric: the effects cannot be told apart$/);
});

test("a project's trailers re-measured over the office's records: verdicts, conditions, not due, and the CLI and route print them", async (t) => {
  const root = await repository(t);
  const dir = tempDir(t, "trailers-office");
  const o = createOffice({ dir: join(dir, "data"), startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
    herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" }, piStore: join(dir, "no-pi.json"), claudeProjects: join(dir, "none"), stallWatch: false, log: () => {} });
  t.after(() => o.stop());
  const db = o.db;
  insert(db, "teams", { id: "t1", name: "Atoms", path: root });
  insert(db, "run_sessions", { session_key: "claude:a", harness: "claude", source: "claude-copy", team_id: "t1", team_name: "Atoms", project: "lab", attributed_by: "seen" });
  // Six runs of ten active minutes from the trailer's commit on: 60 minutes over its six landings, 10 a landing.
  for (let i = 0; i < 6; i++) {
    const at = T0 + i * MIN + 1000;
    insert(db, "runs", { session_key: "claude:a", started_at: at, day: localDay(at), harness: "claude", status: "done", ended_at: at + 20 * MIN, elapsed_ms: 20 * MIN, active_ms: 10 * MIN,
      phases: JSON.stringify({ applyMs: 0, gatesMs: 0, reviewMs: 0, commitMs: 0, waitMs: 0, setupMs: 0, otherMs: 10 * MIN }), checks: "{}", tokens: 10 });
  }
  const filing = (f: string): Filing | null => (f.startsWith(root) ? { root, repo: "lab", project: "lab", rules: { checks: [], scripts: [] } } : null);
  const metrics = new MetricsReports(db, { filing, now: NOW });

  const report = await metrics.trailers();
  assert.deepEqual(report.projects, [{ project: "lab", landingBranch: "main", commits: 2 }]);
  assert.deepEqual(report.unread, []);
  const by = (id: string) => report.trailers.find((x) => x.id === id)!;
  assert.deepEqual(by("errors-per-run@all").overlaps, [by("errors-per-run@lab").sha], "a second commit on the same metric, @all against the named project");
  assert.deepEqual(by("errors-per-run@lab").overlaps, [by("errors-per-run@all").sha]);
  assert.equal(by("land-min@all").overlaps, undefined);
  const land = by("land-min@all");
  assert.equal(land.measuredAs, "land-min@lab");
  assert.equal(land.subject, "checks: one fewer pass");
  assert.equal(land.before, null, "no window: compared with the trailer's own baseline");
  assert.deepEqual(land.after, { value: 10, n: 6 });
  assert.equal(land.verdict, "helped");
  assert.deepEqual(land.expect, [{ op: "<", number: 15, met: true }]);
  assert.deepEqual(land.revertIf, [{ op: ">", number: 30, met: false }]);
  const errors = by("errors-per-run@lab");
  assert.deepEqual(errors.window, { from: "2026-12-01", to: "2026-12-02" });
  assert.deepEqual(errors.before, { value: null, n: 0 });
  assert.equal(errors.due, false);
  assert.equal(errors.verdict, "not due", "two days after the commit have not passed");
  assert.equal(by("gate-share@cosmology").verdict, "unmeasured");
  assert.equal(by("land-min@ghost").note, 'no office project "ghost"');
  assert.equal(by("reverts@all").verdict, "unparsed");
  assert.match(trailersText(report), /land-min@all \(as land-min@lab\) \[min\/landing\] · trailer baseline 20 · registry before no window · after 10 \(n 6\) · Expect < 15: met · Revert-if > 30: no · helped/);

  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, o.herdr, { ...o, metrics, port, staticDir: null }));
  t.after(() => closeServer(server));
  const { stdout } = await run(process.execPath, ["bin/inbox", "metrics", "--measure-trailers", "--project", "lab", "--json"], { encoding: "utf8", env: { PATH: process.env.PATH, INBOX_URL: `http://127.0.0.1:${port}` } });
  const printed = (JSON.parse(stdout) as MetricsTrailers).trailers;
  assert.equal(printed.length, 6);
  assert.equal(printed.filter((x) => x.overlaps?.length === 1).length, 2, "the route carries the overlaps");
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/metrics/trailers?project=..%2Fetc`)).status, 400);
  const unread = (await (await fetch(`http://127.0.0.1:${port}/api/metrics/trailers?project=ghost`)).json()) as MetricsTrailers;
  assert.deepEqual(unread.unread, ["ghost"]);
  const refused = await run(process.execPath, ["bin/inbox", "metrics", "--measure-trailers", "--from", "2026-12-01"], { encoding: "utf8", env: { PATH: process.env.PATH, INBOX_URL: `http://127.0.0.1:${port}` } }).catch((e: { stderr: string }) => e);
  assert.match((refused as { stderr: string }).stderr, /--from and --to do not apply/);
});

test("a project whose repository cannot be read is listed as unread, never as having no trailers", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  insert(db, "teams", { id: "t1", name: "Atoms", path: "/work/lab" });
  const metrics = new MetricsReports(db, { filing: () => ({ root: "/work/lab", repo: "lab", project: "lab", rules: { checks: [], scripts: [] } }), now: NOW,
    landingRef: () => ({ ref: "main", name: "main" }), landings: async () => [], trailerCommits: async () => null });
  const report = await metrics.trailers();
  assert.deepEqual(report.unread, ["lab"]);
  assert.deepEqual(report.projects, []);
  assert.match(trailersText(report), /repository not read: lab/);
});
