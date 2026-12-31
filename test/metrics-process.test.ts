import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInboxServer } from "../src/server/http.ts";
import { MetricsProcess } from "../src/server/metrics/process.ts";
import { MetricsReports } from "../src/server/metrics/report.ts";
import { closeServer, listenMade, tempOffice, waitFor } from "./helpers.ts";

// The metrics report runs in a process of its own (metrics/process.ts): the office answers everything else meanwhile. A
// stand-in script plays a slow report; the figures are compared with the real one.

const MIN = 60_000;
const T0 = new Date(2026, 11, 16, 12).getTime();
const DAY = { from: "2026-12-16", to: "2026-12-16" };

/** A report that says it began, then holds its thread until `go` exists, as a heavy one does. */
function slow(dir: string) {
  const began = join(dir, "began"), go = join(dir, "go"), script = join(dir, "slow.mjs");
  writeFileSync(began, "");
  writeFileSync(script, `import { appendFileSync, existsSync } from "node:fs";
const ask = JSON.parse(process.argv[2]);
appendFileSync(${JSON.stringify(began)}, ask.kind + " " + (ask.query.project ?? "all") + " " + process.pid + "\\n");
while (!existsSync(${JSON.stringify(go)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
process.stdout.write(JSON.stringify({ project: ask.query.project ?? "all" }));`);
  return { script, go: () => writeFileSync(go, ""), began: () => readFileSync(began, "utf8").split("\n").filter(Boolean) };
}

async function serve(t: TestContext, make: (db: ReturnType<typeof tempOffice>["db"], dir: string) => MetricsProcess) {
  const { dir, db, inbox } = tempOffice(t, { file: true });
  const metrics = make(db, dir);
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, metrics }));
  t.after(async () => { metrics.stop(); await closeServer(server); });
  const get = async (path: string) => { const res = await fetch(`http://127.0.0.1:${port}${path}`); return { status: res.status, body: await res.json() as Record<string, unknown> }; };
  return { metrics, get };
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("the office answers other requests while a slow report runs, one report runs at a time, and the same question shares its answer", async (t) => {
  let report!: ReturnType<typeof slow>;
  const { get } = await serve(t, (db, dir) => { report = slow(dir); return new MetricsProcess(db, { script: report.script }); });
  let answered = 0;
  const count = <T>(p: Promise<T>) => p.then((v) => { answered++; return v; });
  const first = count(get("/api/metrics?project=lab"));
  await waitFor(() => report.began().length === 1);
  const again = count(get("/api/metrics?project=lab")), other = count(get("/api/metrics/trailers?project=lab"));
  for (let i = 0; i < 5; i++) assert.equal((await get("/api/state")).status, 200);
  assert.equal(answered, 0, "the report still runs");
  assert.equal(report.began().length, 1, "the second question waits for the first to end");
  report.go();
  assert.deepEqual([await first, await again, await other], Array(3).fill({ status: 200, body: { project: "lab" } }));
  assert.deepEqual(report.began().map((l) => l.split(" ").slice(0, 2).join(" ")), ["report lab", "trailers lab"], "asked three times, computed twice");
  await get("/api/metrics?project=lab");
  assert.equal(report.began().length, 3, "an answer already given is not kept");
});

test("a report past its limit is ended and said so; one that fails is told plainly, with nothing computed in the office; a wrong window starts nothing", async (t) => {
  let report!: ReturnType<typeof slow>;
  const late = await serve(t, (db, dir) => { report = slow(dir); return new MetricsProcess(db, { script: report.script, limitMs: 1500 }); });
  assert.equal((await late.get("/api/metrics?from=2026-12-17&to=2026-12-16")).status, 400);
  assert.equal(report.began().length, 0);
  const cut = await late.get("/api/metrics");
  assert.equal(cut.status, 504);
  assert.match(String(cut.body.error), /took longer than 2 s and was ended/);
  for (const line of report.began()) await waitFor(() => !alive(Number(line.split(" ")[2])));

  const said = t.mock.method(console, "error", () => {});
  const broken = await serve(t, (db, dir) => { writeFileSync(join(dir, "broken.mjs"), "throw new Error('no such table')"); return new MetricsProcess(db, { script: join(dir, "broken.mjs") }); });
  const failed = await broken.get("/api/metrics");
  assert.equal(failed.status, 503);
  assert.match(String(failed.body.error), /could not be made; the office's log says why/);
  assert.match(String(said.mock.calls[0]?.arguments[0]), /no such table/);
});

test("a stopping office ends the report that runs and starts none that waits", async (t) => {
  let report!: ReturnType<typeof slow>;
  const { metrics } = await serve(t, (db, dir) => { report = slow(dir); return new MetricsProcess(db, { script: report.script }); });
  const running = assert.rejects(metrics.report(), /the office is stopping/), waiting = assert.rejects(metrics.trailers(), /the office is stopping/);
  await waitFor(() => report.began().length === 1);
  metrics.stop();
  await Promise.all([running, waiting]);
  await waitFor(() => !alive(Number(report.began()[0]!.split(" ")[2])));
  assert.equal(report.began().length, 1);
});

test("the figures are the ones the report gives when it is computed in place, and the database is only read", async (t) => {
  const { db } = tempOffice(t, { file: true });
  const phases = JSON.stringify({ applyMs: 0, gatesMs: 4 * MIN, reviewMs: 0, commitMs: 0, waitMs: 0, setupMs: 0, otherMs: 6 * MIN });
  db.prepare("INSERT INTO run_sessions (session_key, harness, source, agent_name, team_id, team_name, project, attributed_by, updated_at) VALUES ('claude:a', 'claude', 'claude-copy', 'Ada', 't1', 'Atoms', 'lab', 'seen', '2026-12-16')").run();
  const cols = db.prepare("PRAGMA table_info(runs)").all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
  const row: Record<string, string | number> = { session_key: "claude:a", started_at: T0, day: DAY.from, harness: "claude", status: "done", active_ms: 10 * MIN, phases, checks: "{}", tokens: 1110 };
  for (const c of cols) if (!(c.name in row) && c.notnull && c.dflt_value == null) row[c.name] = /INT/.test(c.type) ? 0 : "";
  db.prepare(`INSERT INTO runs (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
  const changes = () => db.prepare("PRAGMA data_version").get();
  const before = changes();
  const apart = new MetricsProcess(db);
  t.after(() => apart.stop());
  const plain = <T extends { generatedAt: string }>(r: T) => ({ ...r, generatedAt: "" });
  const [report, trailers] = await Promise.all([apart.report(DAY), apart.trailers({})]);
  assert.equal(report.projects.find((p) => p.project === "lab")?.runs, 1);
  assert.deepEqual(plain(report), plain(JSON.parse(JSON.stringify(await new MetricsReports(db).report(DAY)))));
  assert.deepEqual(plain(trailers), plain(JSON.parse(JSON.stringify(await new MetricsReports(db).trailers({})))));
  assert.deepEqual(changes(), before, "no other connection wrote");
});
