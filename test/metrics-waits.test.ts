// Two waits the office measures (metrics/fixlandings.ts, metrics/answers.ts): a fix's commit to dev, and a lead's answer to
// its own member's last word, read late. DESIGN "Two waits the stages do not show have a measure of their own".
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { metricLine } from "../src/cli/metrics.ts";
import { openDatabase } from "../src/server/db.ts";
import { MetricsReports } from "../src/server/metrics/report.ts";
import type { Filing } from "../src/server/metrics/runs.ts";
import { git, tempDir } from "./helpers.ts";

const MIN = 60_000;
const DAY = "2026-12-16";
const T0 = new Date(2026, 11, 16, 12).getTime();
const iso = (min: number) => new Date(T0 + min * MIN).toISOString();

/** A row with the table's required columns filled: text '', numbers 0, unless given. */
function insert(db: DatabaseSync, table: string, values: Record<string, unknown>) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
  const row = { ...values };
  for (const c of cols) if (!(c.name in row) && c.notnull && c.dflt_value == null) row[c.name] = /INT/.test(c.type) ? 0 : c.name.endsWith("_at") ? iso(0) : "";
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k] as string | number | null));
}

function office(t: TestContext, root = "/work/lab", now = T0 + 2 * 86_400_000) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const filing = (folder: string): Filing | null => (folder === root ? { root, repo: "lab", project: "lab", rules: { checks: [], scripts: [] } } : null);
  const reports = new MetricsReports(db, { filing, now: () => new Date(now) });
  const measure = async (id: string) => { const m = (await reports.report({ project: "lab", from: DAY, to: DAY })).projects[0]!.metrics.find((x) => x.id === `${id}@lab`)!; return { value: m.value, n: m.n, unknown: m.unknown ?? 0 }; };
  return { db, reports, measure };
}

test("a fix is timed from its commit being written to dev: a rebased one from its first writing, one commit for two comments once, a finished team's too", async (t) => {
  const root = join(tempDir(t, "metrics-waits"), "lab");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  const authored = (min: number, name: string) => {
    git(root, "commit", "-q", "--allow-empty", "-m", name, `--date=${iso(min)}`);
    return git(root, "rev-parse", "HEAD");
  };
  const { db, reports, measure } = office(t, root, T0 + 200 * MIN);
  // The team is finished: only its finished record names the repository.
  insert(db, "finished_projects", { team_id: "t1", name: "Atoms", repo_root: root, finished_at: iso(150) });
  const fixed = (id: string, sha: string | null, onDev: number | null, over: Record<string, unknown> = {}) => {
    insert(db, "page_comments", { id, team_id: "t1", status: "fixed", created_at: iso(0), ...over });
    insert(db, "page_comment_entries", { n: 1, comment_id: id, kind: "fix", from_side: "team", commit_sha: sha, at: iso(onDev ?? 100) });
    if (onDev !== null) insert(db, "page_comment_timing", { comment_id: id, round: 1, on_dev_at: iso(onDev) });
  };
  // Every commit here was committed now, long after its author date, as a rebase leaves it.
  const shared = authored(10, "two in one");
  fixed("a", shared, 30);
  fixed("b", shared.slice(0, 10), 32);
  fixed("c", authored(20, "slow"), 120);
  fixed("d", authored(140, "waits to land"), null, { status: "working", landing_commit: "x" });
  // Not timed: no commit named, one the repository lacks, no sighting kept, a sighting from before the commit.
  fixed("e", null, 30);
  fixed("f", "0".repeat(40), 30);
  fixed("g", authored(40, "never seen"), null);
  fixed("h", authored(50, "set back, fixed again"), 45);
  assert.deepEqual(await measure("fix-landing-min"), { value: 60, n: 3, unknown: 4 }, "20 once, 100, and 60 so far");
  assert.deepEqual(await measure("fix-landing-min-p90"), { value: 100, n: 3, unknown: 4 });
  const report = await reports.report({ project: "lab", from: DAY, to: DAY });
  assert.match(metricLine(report.projects[0]!.metrics.find((m) => m.id === "fix-landing-min@lab")!), /60\.00 min \(n 3, 4 rounds the records cannot time\)/);
  assert.ok(!JSON.stringify(report).includes(shared.slice(0, 10)), "no commit id in the report");
});

test("an answer counts when it is the lead's to its own member's last word, sent in that member's turn; fyi, urgent and what a limit held do not", async (t) => {
  const { db, measure } = office(t);
  insert(db, "teams", { id: "t1", name: "Atoms", path: "/work/lab" });
  for (const [id, role] of [["lead", "lead"], ["crew", "member"], ["mate", "member"]]) insert(db, "world_agents", { id, identity: id, name: id, role, team_id: "t1" });
  insert(db, "world_agents", { id: "other", identity: "other", name: "other", role: "lead" });
  insert(db, "run_sessions", { session_key: "k", harness: "claude", source: "claude", agent_id: "crew", team_id: "t1", project: "lab", role: "member" });
  const turn = (from: number, to: number, status = "idle") => insert(db, "runs", { session_key: "k", started_at: T0 + from * MIN, ended_at: T0 + to * MIN, status, day: DAY, harness: "claude", phases: "{}", checks: "{}" });
  let n = 0;
  const say = (from: string, to: string, thread: string, at: number, read: number | null, over: Record<string, unknown> = {}) => {
    const id = `m${++n}`;
    insert(db, "messages", { id, kind: "message", from_agent_id: from, text: "x", thread_id: thread, created_at: iso(at), ...over });
    insert(db, "message_deliveries", { message_id: id, agent_id: to, state: read === null ? "queued" : "delivered", updated_at: iso(read ?? at) });
  };
  const ask = (thread: string, at: number) => say("crew", "lead", thread, at, at);
  turn(0, 60);
  ask("late", 1); say("lead", "crew", "late", 10, 60);
  ask("soon", 2); say("lead", "crew", "soon", 20, 21);
  assert.deepEqual(await measure("lead-answer-late-share"), { value: 50, n: 2, unknown: 0 });

  // None of these is such an answer.
  say("lead", "crew", "late", 11, 60);
  say("lead", "crew", "task", 12, 60);
  ask("fyi", 3); say("lead", "crew", "fyi", 13, 60, { fyi: 1 });
  ask("urgent", 4); say("lead", "crew", "urgent", 14, 60, { urgent: 1 });
  say("crew", "mate", "peer", 5, 5); say("mate", "crew", "peer", 15, 60);
  say("crew", "other", "abroad", 6, 6); say("other", "crew", "abroad", 16, 60);
  ask("free", 61); say("lead", "crew", "free", 65, 75);
  assert.deepEqual(await measure("lead-answer-late-share"), { value: 50, n: 2, unknown: 0 });

  // A limit ends the turn at 110 and holds what waits until 200: left out. One late before its turn broke is late all the same.
  turn(80, 110, "error");
  ask("held", 81); say("lead", "crew", "held", 100, 200);
  turn(210, 240, "error");
  ask("broke", 211); say("lead", "crew", "broke", 215, 241);
  assert.deepEqual(await measure("lead-answer-late-share"), { value: 200 / 3, n: 3, unknown: 0 });

  // A turn whose end was never written lasts until the next prompt; a turn still running until now, and its unread answer is late.
  turn(300, 310, "working"); turn(340, 345);
  ask("quiet", 301); say("lead", "crew", "quiet", 320, 340);
  turn(400, 401, "working");
  ask("unread", 401); say("lead", "crew", "unread", 410, null);
  assert.deepEqual(await measure("lead-answer-late-share"), { value: 80, n: 5, unknown: 0 });
});
