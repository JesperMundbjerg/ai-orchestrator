// The office's own full test suites as metrics (metrics/suites.ts, migration 62): suites per landed commit, and hours a day
// with two or more at once. Every session, queue log and folder here is fake and temporary.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openDatabase } from "../src/server/db.ts";
import { createOffice } from "../src/server/office.ts";
import { metric, reportIds, type MetricInput } from "../src/server/metrics/registry.ts";
import { RunRecords, TICK_MS } from "../src/server/metrics/runs.ts";
import { overlapMs, readSuites, suiteCall, type Suite } from "../src/server/metrics/suites.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { tempDir } from "./helpers.ts";

const T0 = Date.parse("2026-12-22T09:00:00Z");
const MIN = 60_000;
const iso = (min: number) => new Date(T0 + min * MIN).toISOString();

function office(t: TestContext, project = "ai-orchestrator") {
  const dir = tempDir(t, "suites"); const cwd = join(dir, "crew-a"); const projects = join(dir, "projects"); const log = join(dir, "runs.jsonl");
  mkdirSync(join(cwd, ".git"), { recursive: true }); mkdirSync(join(projects, encodeClaudeProjectDir(cwd)), { recursive: true });
  const db = openDatabase(":memory:"); t.after(() => db.close());
  const clock = { ms: T0 }; const id = "0b9c2f4e-6d1a-4c3b-9e8f-7a6b5c4d3e2f"; const file = join(projects, encodeClaudeProjectDir(cwd), `${id}.jsonl`);
  db.prepare("INSERT INTO transcript_copies (harness, session_id, cwd, source, state, bytes, generation, first_seen_at) VALUES ('claude', ?, ?, ?, 'copied', 1, 1, ?)").run(id, cwd, file, iso(0));
  const runs = new RunRecords({ db, copyPath: () => file, claudeProjects: projects, piRoots: [], codexRoot: join(dir, "none"), suiteLog: log, now: () => new Date(clock.ms), log: () => {},
    filing: () => ({ root: "/r", repo: "r", project, rules: { checks: [], scripts: [] } }) });
  writeFileSync(file, `${JSON.stringify({ type: "user", promptSource: "typed", timestamp: iso(0), cwd, message: { role: "user", content: "go" } })}\n`);
  const add = (row: object) => appendFileSync(file, `${JSON.stringify(row)}\n`);
  return {
    db, dir,
    start: (tool: string, min: number, command: string, background = false) => add({ type: "assistant", timestamp: iso(min), cwd, message: { id: `m-${tool}`, content: [{ type: "tool_use", id: tool, name: "Bash", input: { command, run_in_background: background } }] } }),
    end: (tool: string, min: number, content = "ok") => add({ type: "user", timestamp: iso(min), cwd, message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content }] } }),
    notice: (tool: string, min: number) => add({ type: "queue-operation", operation: "enqueue", timestamp: iso(min), content: `<task-notification><tool-use-id>${tool}</tool-use-id></task-notification>` }),
    queue: (folder: string, queued: number, started: number, ended: number) => appendFileSync(log, `${JSON.stringify({ folder, queuedAt: iso(queued), startedAt: iso(started), endedAt: iso(ended) })}\n`),
    read: async () => { clock.ms += TICK_MS; await runs.sweep(); return db.prepare("SELECT * FROM test_suites ORDER BY started_at").all().map((r) => ({ from: (Number(r.started_at) - T0) / MIN, to: (Number(r.ended_at) - T0) / MIN, checkout: r.checkout, known: r.known })); },
    cwd,
  };
}

test("a full suite is npm test with no file named, outside quotes and heredocs; test:changed only may be one", () => {
  const call = (command: string) => suiteCall(command, 0, "/w/crew-a", false);
  for (const command of ["npm test", "npm run test 2>&1 | tail -5", "npm run typecheck && npm test && npm run build"]) assert.ok(call(command) && !call(command)!.maybe, command);
  for (const command of ["npm test -- test/a.test.ts", "npm test test/a.test.ts", "git commit -m 'npm test waits'", "cat <<'EOF'\nnpm test\nEOF", "npm run typecheck", "node --test test/a.test.ts"]) assert.equal(call(command), null, command);
  assert.equal(call("npm run test:changed")!.maybe, true);
  assert.equal(call("cd /tmp/copy-1 && npm test")!.checkout, "copy-1");
});

test("a suite is kept across passes by its times, checkout and how its end is known, and nothing of the command", async (t) => {
  const o = office(t);
  o.start("a", 1, "npm test # secret words", true);
  o.end("a", 1.01, "Command running in background with ID: x");
  const [first] = await o.read();
  assert.equal(first!.known, "assumed", "still running: its end is a guess until the notice");
  o.notice("a", 7);
  o.start("b", 10, "npm run typecheck && npm test && npm run build"); o.end("b", 16);
  o.start("c", 20, "npm test"); o.end("c", 20.2);
  o.start("d", 21, "npm run test:changed"); o.end("d", 23);
  const kept = await o.read();
  assert.deepEqual(kept.map((s) => [s.checkout, s.known]), [["crew-a", "notice"], ["crew-a", "result"]], "a call of 12 seconds and a test:changed that ran no full suite are none");
  assert.deepEqual([kept[0]!.from, kept[0]!.to], [1, 7]);
  assert.ok(kept[1]!.from > 10 && kept[1]!.to < 16, "the typecheck and the build beside a suite are not the suite");
  assert.deepEqual(Object.keys(o.db.prepare("SELECT * FROM test_suites").get()!), ["started_at", "ended_at", "checkout", "known"]);
  assert.doesNotMatch(JSON.stringify([o.db.prepare("SELECT * FROM test_suites").all(), o.db.prepare("SELECT state FROM run_sessions").all()]), /secret/);
});

test("a suite that waited in the queue counts from when it ran, by the queue's log; one that never got its turn does not count", async (t) => {
  const o = office(t);
  o.queue("/elsewhere/crew-b", 0, 0, 9);
  o.queue(o.cwd, 1, 9, 14);
  o.start("a", 1, "npm test"); o.end("a", 14.01);
  o.start("cut", 20, "npm test"); o.end("cut", 30, "npm test: waiting in line, not hanging: one full suite runs at a time");
  o.queue(o.cwd, 40.5, 41, 45);
  o.start("changed", 40, "npm run test:changed"); o.end("changed", 46);
  o.queue(join(o.dir, "copy"), 51, 52, 57);
  o.start("landing", 50, "cd \"$S/copy\" && npm test"); o.end("landing", 58);
  assert.deepEqual(await o.read(), [{ from: 9, to: 14, checkout: "crew-a", known: "queue" }, { from: 41, to: 45, checkout: "crew-a", known: "queue" }, { from: 52, to: 57, checkout: "copy", known: "queue" }]);
});

test("the landing command's own suite counts once, from the queue's log, since counting began; no session's call claims it", async (t) => {
  const o = office(t);
  const copy = (name: string) => join(o.dir, `review-inbox-land-${name}`);
  o.queue(copy("early"), -20, -20, -15);
  o.queue(copy("one"), 10, 11, 16);
  assert.deepEqual(await o.read(), [], "nothing counted yet, so no time the landing's suites could count from");
  o.start("a", 1, "npm test"); o.end("a", 6);
  // A test:changed that ran no full suite, and an npm test whose own line the log lacks, while a landing tested.
  o.queue(copy("two"), 21, 21, 26);
  o.start("changed", 20, "npm run test:changed"); o.end("changed", 27);
  o.queue(copy("three"), 31, 31, 36);
  o.start("own", 30, "npm test"); o.end("own", 38);
  const expected = [
    { from: 1, to: 6, checkout: "crew-a", known: "result" },
    { from: 11, to: 16, checkout: "review-inbox-land-one", known: "queue" },
    { from: 21, to: 26, checkout: "review-inbox-land-two", known: "queue" },
    { from: 30, to: 38, checkout: "crew-a", known: "result" },
    { from: 31, to: 36, checkout: "review-inbox-land-three", known: "queue" },
  ];
  assert.deepEqual(await o.read(), expected);
  o.queue(copy("four"), 40, 40, 45);
  assert.deepEqual(await o.read(), [...expected, { from: 40, to: 45, checkout: "review-inbox-land-four", known: "queue" }], "no session wrote anything since");
});

test("a queue log that is missing, unreadable or half written is normal: the suite keeps its call's own times", async (t) => {
  for (const make of [() => {}, (log: string) => mkdirSync(log), (log: string) => writeFileSync(log, 'not json\n{"folder":"/x"}\n{"folder":')]) {
    const o = office(t);
    make(join(o.dir, "runs.jsonl"));
    o.start("a", 1, "npm test"); o.end("a", 6);
    assert.deepEqual(await o.read(), [{ from: 1, to: 6, checkout: "crew-a", known: "result" }]);
  }
});

test("an office reads the queue log under its own HOME, so a scratch one never reads the real log", async (t) => {
  const home = tempDir(t, "suites-home"); const cwd = join(home, "ai-orchestrator"); const projects = join(home, ".claude/projects"); const id = "1b9c2f4e-6d1a-4c3b-9e8f-7a6b5c4d3e2f";
  const source = join(projects, encodeClaudeProjectDir(cwd), `${id}.jsonl`); const log = join(home, ".cache/review-inbox/test-slot/runs.jsonl");
  for (const dir of [cwd, dirname(source), dirname(log)]) mkdirSync(dir, { recursive: true });
  for (const args of [["init", "-q"], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "first"]]) execFileSync("git", args, { cwd });
  // Only the scratch HOME's log says when this suite ran inside its call.
  writeFileSync(log, `${JSON.stringify({ folder: cwd, queuedAt: iso(1), startedAt: iso(3), endedAt: iso(5) })}\n`);
  writeFileSync(source, [{ type: "user", promptSource: "typed", timestamp: iso(0), cwd, message: { role: "user", content: "go" } },
    { type: "assistant", timestamp: iso(1), cwd, message: { id: "m", content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "npm test" } }] } },
    { type: "user", timestamp: iso(6), cwd, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "ok" }] } }].map((r) => `${JSON.stringify(r)}\n`).join(""));
  const was = process.env.HOME; process.env.HOME = home; t.after(() => { process.env.HOME = was; });
  assert.equal(homedir(), home);
  const o = createOffice({ dir: join(home, "data"), startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false }, herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" },
    piStore: join(home, "no-pi.json"), claudeProjects: projects, usageRoots: { claude: projects, pi: join(home, "no-pi"), codex: join(home, "no-codex"), claudeJson: join(home, "none.json") }, stallWatch: false, log: () => {} });
  t.after(() => o.stop());
  o.transcripts.seen({ harness: "claude", sessionId: id, cwd, source });
  await o.transcripts.copy("claude", id);
  // The office asks git without waiting, so a session whose folder git has not answered for is read a pass later.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const pass = async () => { await o.sweeps.jobs.find((j) => j.name === "transcripts")!.run(); await delay(300); t.mock.timers.tick(TICK_MS); };
  const kept = () => o.db.prepare("SELECT * FROM test_suites").all().map((r) => [Number(r.started_at), Number(r.ended_at), r.known]);
  for (let i = 0; i < 20 && !kept().length; i++) await pass();
  assert.deepEqual(kept(), [[T0 + 3 * MIN, T0 + 5 * MIN, "queue"]]);
});

test("another project's suites are not kept", async (t) => {
  const o = office(t, "fysiklab");
  o.start("a", 1, "npm test"); o.end("a", 6);
  assert.deepEqual(await o.read(), []);
  assert.equal(readSuites(o.db, 0, Date.now()), null);
});

test("the metrics: suites per landing and overlap a day, over the time counted; nothing counted is unmeasured, not zero", () => {
  const suite = (from: number, to: number): Suite => ({ startedAt: T0 + from * MIN, endedAt: T0 + to * MIN, checkout: "a", known: "result" });
  assert.equal(overlapMs([suite(0, 10), suite(5, 12), suite(6, 8), suite(12, 20)], T0, T0 + 60 * MIN), 5 * MIN, "three at once count once; one starting as another ends does not overlap");
  const day = 1440;
  const input: MetricInput = { runs: [], comments: null, items: null, landed: new Set(["ai-orchestrator"]), from: T0 - 5 * day * MIN, to: T0 + 9 * day * MIN, asOf: T0 + 2 * day * MIN,
    landings: [-day, 60, 90].map((m) => ({ project: "ai-orchestrator", at: T0 + m * MIN, revert: false })), suites: { since: T0, suites: [suite(0, 120), suite(60, 180), suite(300, 310)] } };
  assert.deepEqual(metric("suites-per-landing@ai-orchestrator")!.compute(input), { value: 1.5, n: 2 }, "a landing from before counting began is left out");
  assert.deepEqual(metric("suite-overlap-h-per-day@ai-orchestrator")!.compute(input), { value: 0.5, n: 3 }, "one hour over the two days counted");
  for (const id of ["suites-per-landing@ai-orchestrator", "suite-overlap-h-per-day@ai-orchestrator"]) {
    assert.deepEqual(metric(id)!.compute({ ...input, suites: null }), { value: null, n: 0 });
    assert.deepEqual(metric(id)!.compute({ ...input, to: T0 }), { value: null, n: 0 }, "a window before counting began");
    assert.ok(reportIds("ai-orchestrator", []).includes(id) && !reportIds("fysiklab", []).includes(id));
  }
  assert.equal(metric("suites-per-landing@all"), null);
});
