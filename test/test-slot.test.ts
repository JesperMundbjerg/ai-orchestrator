// `npm test` runs one full suite at a time on this machine (the founder's decision of 2026-12-21, "Tests
// only"). Here with tiny fake suites and a queue in a temporary folder, never the machine's own.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { GATE, SLOT_TOKEN, TestQueue } from "../scripts/lib/test-slot.ts";
import { checkEvidence, runCommand } from "../src/cli/pipeline-check.ts";
import { sayWaiting, WAITS_FILE, waitedMs } from "../src/shared/run-waits.ts";

const RUNNER = join(import.meta.dirname, "slot-suite.ts");
const { [SLOT_TOKEN]: _, [WAITS_FILE]: ___, NODE_TEST_CONTEXT: __, ...OWN_ENV } = process.env;
/** Older Node 24 (CI's 24.14.0) says by itself that node:sqlite is experimental: Node's words, not the queue's. */
const ENV = { ...OWN_ENV, NODE_OPTIONS: `${OWN_ENV.NODE_OPTIONS ?? ""} --disable-warning=ExperimentalWarning`.trim() };

function office(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "test-slot-")));
  const queue = join(dir, "queue"); const started = join(dir, "started"); const children: ChildProcess[] = [];
  writeFileSync(started, "");
  // A fake suite: says it started, waits for its release file (or a minute), says it ended, and exits with its code.
  const suite = join(dir, "suite.mjs");
  writeFileSync(suite, `import { appendFileSync, existsSync } from "node:fs"; const [name, code] = process.argv.slice(2);
    appendFileSync(${JSON.stringify(started)}, "+" + name + ":" + process.pid + "\\n");
    for (let i = 0; i < 1200 && !existsSync(${JSON.stringify(dir)} + "/go-" + name); i++) await new Promise((r) => setTimeout(r, 50));
    appendFileSync(${JSON.stringify(started)}, "-" + name + "\\n"); console.log("output of " + name); process.exitCode = Number(code ?? 0);`);
  const run = (name: string, code = 0, over: { env?: NodeJS.ProcessEnv; command?: string[] } = {}) => {
    const child = spawn(process.execPath, [RUNNER, queue, `/checkouts/${name}`, ...(over.command ?? [process.execPath, suite, name, String(code)])], { env: { ...ENV, ...over.env }, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    const out = { stdout: "", stderr: "" };
    child.stdout.on("data", (d) => { out.stdout += d; }); child.stderr.on("data", (d) => { out.stderr += d; });
    const exit = new Promise<number | string>((done) => child.on("close", (c, s) => done(c ?? s!)));
    return { child, out, exit };
  };
  const release = (...names: string[]) => { for (const n of names) writeFileSync(join(dir, `go-${n}`), ""); };
  const events = () => readFileSync(started, "utf8").split("\n").filter(Boolean).map((l) => l.replace(/:\d+$/, ""));
  const pidOf = (name: string) => Number(new RegExp(`^\\+${name}:(\\d+)$`, "m").exec(readFileSync(started, "utf8"))?.[1]);
  const until = async (what: string, ok: () => boolean) => { for (let i = 0; i < 600; i++) { if (ok()) return; await delay(50); } assert.fail(`never: ${what}; ${events().join(" ")}`); };
  const rows = () => {
    const db = new DatabaseSync(join(queue, "queue.sqlite"));
    try { return db.prepare("SELECT folder, started_at, suite_pid FROM tickets ORDER BY n").all() as { folder: string; started_at: number | null; suite_pid: number | null }[]; } finally { db.close(); }
  };
  const log = () => (existsSync(join(queue, "runs.jsonl")) ? readFileSync(join(queue, "runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, string>) : []);
  t.after(async () => {
    release("a", "b", "c", "d", "inner", "orphan");
    await Promise.all(children.map((c) => (c.exitCode !== null || c.signalCode !== null ? null : new Promise((done) => { c.on("close", done); setTimeout(() => c.kill("SIGKILL"), 5000).unref(); }))));
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, queue, suite, run, release, events, pidOf, until, rows, log };
}

test("suites run one at a time in the order they came; a waiter says who runs, and each keeps its output and exit code", async (t) => {
  const o = office(t);
  const a = o.run("a", 0);
  await o.until("a runs", () => o.events().includes("+a"));
  const b = o.run("b", 3);
  await o.until("b waits", () => /waiting in line/.test(b.out.stderr));
  const c = o.run("c", 0);
  await o.until("c waits", () => /still waiting/.test(c.out.stderr));
  assert.match(b.out.stderr, /\/checkouts\/a runs its suite since \d\d:\d\d:\d\d \(0 min\); 1 ahead/);
  assert.match(c.out.stderr, /2 ahead/);
  assert.deepEqual(o.events(), ["+a"]);
  o.release("a", "b", "c");
  assert.deepEqual(await Promise.all([a.exit, b.exit, c.exit]), [0, 3, 0]);
  assert.deepEqual(o.events(), ["+a", "-a", "+b", "-b", "+c", "-c"]);
  assert.equal(b.out.stdout, "output of b\n", "only the suite's own output on stdout");
  assert.equal(a.out.stderr, "", "a suite that did not wait says nothing");
  const log = o.log();
  assert.deepEqual(log.map((l) => l.folder), ["/checkouts/a", "/checkouts/b", "/checkouts/c"]);
  assert.deepEqual(Object.keys(log[1]!), ["folder", "queuedAt", "startedAt", "endedAt"], "times and the checkout, nothing else");
  assert.ok(log[1]!.queuedAt! < log[1]!.startedAt! && log[1]!.startedAt! >= log[0]!.endedAt!.slice(0, 19), "b's wait and run are told apart");
  assert.deepEqual(o.rows(), []);
});

test("Ctrl-C or a stop while waiting leaves the line, and the next one is not held up", async (t) => {
  const o = office(t);
  const a = o.run("a");
  await o.until("a runs", () => o.events().includes("+a"));
  const b = o.run("b"); await o.until("b waits", () => /waiting/.test(b.out.stderr));
  const c = o.run("c"); await o.until("c waits", () => /waiting/.test(c.out.stderr));
  b.child.kill("SIGINT");
  assert.equal(await b.exit, 130);
  assert.deepEqual(o.rows().map((r) => r.folder), ["/checkouts/a", "/checkouts/c"]);
  o.release("a", "c");
  await Promise.all([a.exit, c.exit]);
  assert.deepEqual(o.events(), ["+a", "-a", "+c", "-c"]);
});

test("a killed waiter or holder frees its place; a holder killed alone keeps the slot until its suite ends", async (t) => {
  const o = office(t);
  const a = o.run("a");
  await o.until("a runs", () => o.events().includes("+a"));
  const b = o.run("b"); await o.until("b waits", () => /waiting/.test(b.out.stderr));
  const c = o.run("c"); await o.until("c waits", () => /waiting/.test(c.out.stderr));
  b.child.kill("SIGKILL");
  a.child.kill("SIGKILL");
  await delay(500);
  assert.deepEqual(o.events(), ["+a"], "a's suite still runs, so c does not start beside it");
  process.kill(o.pidOf("a"), "SIGKILL");
  await o.until("c runs", () => o.events().includes("+c"));
  o.release("c");
  assert.equal(await c.exit, 0);
  assert.deepEqual(o.events(), ["+a", "+c", "-c"]);
  assert.deepEqual(o.log().map((l) => l.folder), ["/checkouts/c"], "a suite that never finished is not logged");
});

test("the suite starts only once it is on the ticket: a holder killed at the gate leaves no suite", async (t) => {
  const o = office(t);
  // The gate runInSlot starts every suite behind, held by a stand-in that is killed before it says go.
  const holder = spawn(process.execPath, ["-e", `const { spawn } = require("node:child_process");
    const c = spawn("/bin/sh", ["-c", ${JSON.stringify(GATE)}, "sh", process.execPath, ${JSON.stringify(o.suite)}, "a"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
    console.log(c.pid); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "ignore"] });
  const gate = Number(await new Promise((done) => holder.stdout.once("data", (d) => done(String(d)))));
  holder.kill("SIGKILL");
  await o.until("the gate is gone", () => { try { process.kill(gate, 0); return false; } catch { return true; } });
  assert.deepEqual(o.events(), []);
  // And by the time a suite says it started, its own process is on the ticket.
  const b = o.run("b");
  await o.until("b runs", () => o.events().includes("+b"));
  assert.equal(o.rows()[0]!.suite_pid, o.pidOf("b"));
  o.release("b"); await b.exit;
});

test("a pid that now belongs to another process does not keep the slot", async (t) => {
  const o = office(t);
  new TestQueue(o.queue).close();
  const db = new DatabaseSync(join(o.queue, "queue.sqlite"));
  // This test's own process is alive, but did not start in 2001.
  db.prepare("INSERT INTO tickets (token, folder, queued_at, started_at, pid, pid_start, suite_pid, suite_start) VALUES ('t', '/checkouts/old', 1, 1, ?, ?, ?, ?)").run(process.pid, 1e12, process.pid, 1e12);
  db.close();
  o.release("a");
  const a = o.run("a", 0, { env: { [SLOT_TOKEN]: "t" } });
  assert.equal(await a.exit, 0);
  assert.equal(o.log().length, 1, "it took the slot itself: the dead holder's token opened nothing");
});

test("a suite inside a suite runs at once, also with a cleaned environment; a leftover token waits like anyone", async (t) => {
  const o = office(t);
  o.release("inner");
  for (const clean of [false, true]) {
    const outer = o.run("outer", 0, { command: ["/bin/sh", "-c", `${clean ? `unset ${SLOT_TOKEN}; ` : ""}"$0" "$@"; exit $?`, process.execPath, RUNNER, o.queue, "/checkouts/inner", process.execPath, o.suite, "inner", "4"] });
    assert.equal(await outer.exit, 4, outer.out.stderr);
    assert.doesNotMatch(outer.out.stderr, /waiting/);
  }
  assert.deepEqual(o.log().map((l) => l.folder), ["/checkouts/outer", "/checkouts/outer"], "the inner one is no suite of its own");
  const a = o.run("a"); await o.until("a runs", () => o.events().includes("+a"));
  const b = o.run("b", 0, { env: { [SLOT_TOKEN]: "left-over" } });
  await o.until("b waits", () => /waiting/.test(b.out.stderr));
  o.release("a", "b"); await Promise.all([a.exit, b.exit]);
});

test("a suspended waiter is passed by, and a queue that cannot be used never stops the tests", async (t) => {
  const o = office(t);
  const a = o.run("a"); await o.until("a runs", () => o.events().includes("+a"));
  const b = o.run("b"); await o.until("b waits", () => /waiting/.test(b.out.stderr));
  const c = o.run("c"); await o.until("c waits", () => /waiting/.test(c.out.stderr));
  b.child.kill("SIGSTOP");
  o.release("a", "b", "c");
  assert.equal(await c.exit, 0);
  assert.ok(!o.events().includes("+b"));
  b.child.kill("SIGCONT");
  assert.equal(await b.exit, 0);
  assert.deepEqual(o.events(), ["+a", "-a", "+c", "-c", "+b", "-b"]);
  writeFileSync(join(o.dir, "file"), "");
  const r = spawn(process.execPath, [RUNNER, join(o.dir, "file"), "/x", process.execPath, "-e", "process.exitCode = 7"], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
  let said = ""; r.stderr.on("data", (d) => { said += d; });
  assert.equal(await new Promise((done) => r.on("close", done)), 7);
  assert.match(said, /running without the machine's one-suite queue, which cannot be used/);
});

test("a check's time limit and duration leave out its wait in the queue, and nothing else", async (t) => {
  const o = office(t);
  const a = o.run("a"); await o.until("a runs", () => o.events().includes("+a"));
  // The suite is not told where waits are written: one its own tests put in line is time the suite ran.
  const suite = `if (process.env[${JSON.stringify(WAITS_FILE)}]) console.log("told"); setTimeout(() => {}, 400);`;
  const check = runCommand([process.execPath, RUNNER, o.queue, "/checkouts/b", process.execPath, "-e", suite].map((w) => `'${w}'`).join(" "), o.dir, { timeoutMs: 2500 });
  await delay(4000);
  assert.equal(o.rows().length, 2, "it still waits, past its limit");
  o.release("a");
  const result = await check;
  assert.equal(result.exitCode, 0, result.outputTail);
  assert.ok(result.waitedMs! > 2500 && result.durationMs >= 400 && result.durationMs < 2500, `${result.waitedMs} waited, ${result.durationMs} ran`);
  assert.doesNotMatch(result.outputTail, /told/);
  assert.match(checkEvidence(result, "0123456789abcdef").summary, /exit 0 in [\d.]+s, after \d+s in line for the test queue at 0123456789/);
  await a.exit;
  const hung = await runCommand("sleep 30", o.dir, { timeoutMs: 300 });
  assert.deepEqual([hung.exitCode, hung.waitedMs], [124, undefined]);
  assert.match(checkEvidence(hung, "0123456789abcdef").summary, /exit 124 in [\d.]+s at 0123456789/);
});

test("waits told at once count once, and a waiter that died without a word counts for nothing", (t) => {
  const file = join(office(t).dir, "waits");
  assert.equal(waitedMs(file), 0);
  writeFileSync(file, ["from x 1 1000", "from y 1 2000", "to x 1 3000", "to y 1 5000", "from z 1 9000", "to z 1 9500", "from dead 99999999 20000", ""].join("\n"));
  assert.equal(waitedMs(file, 60_000), 4500);
  const over = sayWaiting(file); over(); over();
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 9);
});
