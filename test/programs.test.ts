// What the office's sessions started (src/server/programs.ts): a made-up process list for what depends on who is whose child
// and in which group, real programs (each started and stopped here, by pid) for the mark and for the signals.

import { type TestContext, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { listProcesses, SessionPrograms, SESSION_MARK, type Listed, type Root } from "../src/server/programs.ts";
import { programLabel } from "../src/server/held-programs.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { processStart, stopProcesses } from "../src/server/worktrees.ts";
import { until } from "./keeper-helpers.ts";

/** An office's records on a list of processes a test writes: `[pid, ppid, pgid, start?, tty?]`. */
function office(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "programs-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDatabase(join(dir, "inbox.sqlite"));
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(dir, "sessions"));
  const vera = sessions.open({ harness: "claude", name: "Vera", sessionId: "s-vera", cwd: "/w" }).id;
  let list: Listed[] = [];
  let roots: Root[] = [{ session: vera, keeper: 1_000_100, harness: { pid: 1_000_101, pgid: 1_000_101, start: "h" } }];
  const now = (...rows: Array<[number, number, number, string?, boolean?]>) => {
    list = rows.map(([pid, ppid, pgid, start = `s${pid}`, tty = false]) => ({ pid, ppid, pgid, start, tty }));
  };
  const make = () => {
    const programs = new SessionPrograms(db, () => roots, { list: async () => list });
    t.after(() => programs.stop());
    /** Which of `pids` are Vera's now. */
    const hers = async (...pids: number[]) => (await programs.trace(pids.map((pid) => ({ pid, command: "node" })))).filter((p) => p.session === vera).map((p) => p.pid);
    return { programs, hers };
  };
  return { db, sessions, vera, now, make, roots: (next: Root[]) => (roots = next) };
}
const KEEPER: [number, number, number, string] = [1_000_100, 1, 1_000_100, "k"];
const HARNESS: [number, number, number, string] = [1_000_101, 1_000_100, 1_000_101, "h"];

test("a program seen while its shell lived stays its session's once the shell and the session are gone, and after a restart of the office", async (t) => {
  const o = office(t);
  const first = o.make();
  // 28 December: a server in a group of its own, started by a command's shell.
  o.now(KEEPER, HARNESS, [1_000_200, 1_000_101, 1_000_200], [1_000_201, 1_000_200, 1_000_201]);
  assert.deepEqual(await first.hers(1_000_201), [1_000_201]);
  o.now([1_000_201, 1, 1_000_201], [1_000_300, 1_000_201, 1_000_201], [1_000_400, 1, 1_000_400]);
  o.roots([]);
  const { hers } = o.make();
  assert.deepEqual(await hers(1_000_201, 1_000_300, 1_000_400), [1_000_201, 1_000_300], "its own child too, and never a stranger");
});

test("a pid given to another process, a program with a terminal and the harness itself are not its session's", async (t) => {
  const o = office(t);
  const { hers } = o.make();
  o.now(KEEPER, HARNESS, [1_000_102, 1_000_101, 1_000_101], [1_000_200, 1_000_101, 1_000_200], [1_000_201, 1_000_200, 1_000_201], [1_000_202, 1_000_200, 1_000_202, "s", true]);
  assert.deepEqual(await hers(1_000_100, 1_000_101, 1_000_102, 1_000_201, 1_000_202), [1_000_201]);
  o.now([1_000_201, 1, 1_000_201, "later"], [1_000_203, 1_000_201, 1_000_201]);
  assert.deepEqual(await hers(1_000_201, 1_000_203), []);
  assert.deepEqual(o.db.prepare("SELECT pid FROM session_programs").all(), [], "what is over is let go");
});

test("a harness on record whose pid is another process now makes nobody its session's", async (t) => {
  const o = office(t);
  const { hers } = o.make();
  o.now([1_000_101, 1, 1_000_101, "later"], [1_000_200, 1_000_101, 1_000_200]);
  assert.deepEqual(await hers(1_000_200), []);
});

test("a member of a shell's group is the session's once the shell was seen leading it, and not when the number is another's", async (t) => {
  const o = office(t);
  const { hers } = o.make();
  o.now(KEEPER, HARNESS, [1_000_200, 1_000_101, 1_000_200]);
  await hers(1_000_200);
  // Started after that look by the shell, which has ended: only the group says whose it is.
  o.now(KEEPER, HARNESS, [1_000_201, 1, 1_000_200]);
  assert.deepEqual(await hers(1_000_201), [1_000_201]);
  o.now(KEEPER, HARNESS);
  await hers(1_000_201);
  o.now(KEEPER, HARNESS, [1_000_202, 1, 1_000_200]);
  assert.deepEqual(await hers(1_000_202), [], "the group was seen empty in between");

  o.now(KEEPER, HARNESS, [1_000_300, 1_000_101, 1_000_300]);
  await hers(1_000_300);
  o.now(KEEPER, HARNESS, [1_000_300, 1, 1_000_300, "later"], [1_000_301, 1, 1_000_300]);
  assert.deepEqual(await hers(1_000_300, 1_000_301), [], "another process leads a group of that number");

  // A leader never seen: its group proves nothing.
  o.now(KEEPER, HARNESS, [1_000_401, 1_000_101, 1_000_400]);
  assert.deepEqual(await hers(1_000_401), [1_000_401]);
  o.now(KEEPER, HARNESS, [1_000_401, 1, 1_000_400], [1_000_402, 1, 1_000_400]);
  assert.deepEqual(await hers(1_000_401, 1_000_402), [1_000_401]);
});

test("a look writes all it found in one commit and nothing when nothing changed; one the database refused is written by the next look", async (t) => {
  const o = office(t);
  const { hers } = o.make();
  const table = () => o.db.prepare("SELECT pid FROM session_programs ORDER BY pid").all().map((r) => r.pid);
  const other = new DatabaseSync(o.db.location()!);
  t.after(() => other.close());
  /** Counts another connection's view of commits: it changes with each one. */
  const commits = () => Number(other.prepare("PRAGMA data_version").get()!.data_version);
  const many = Array.from({ length: 50 }, (_, i) => [1_000_300 + i, 1_000_200, 1_000_200] as [number, number, number]);
  const shell: [number, number, number] = [1_000_200, 1_000_101, 1_000_200];
  const real = o.db.exec.bind(o.db);
  let began = 0;
  o.db.exec = (sql) => { if (sql.startsWith("BEGIN")) began++; return real(sql); };

  o.now(KEEPER, HARNESS, shell, ...many);
  const before = commits();
  await hers(1_000_200);
  assert.deepEqual([table().length, began], [51, 1]);
  assert.notEqual(commits(), before);
  const after = commits();
  await hers(1_000_200);
  assert.deepEqual([commits(), began], [after, 1], "the same programs again: nothing is written");

  // Refused while some ended and one began: the answer is right all the same, and the table follows at the next look.
  real("PRAGMA busy_timeout = 0");
  other.exec("BEGIN IMMEDIATE");
  o.now(KEEPER, HARNESS, shell, many[0]!, [1_000_400, 1_000_200, 1_000_400]);
  assert.deepEqual(await hers(1_000_301, 1_000_400), [1_000_400]);
  assert.equal(table().length, 51, "nothing of it was written");
  other.exec("ROLLBACK");
  assert.deepEqual(await hers(1_000_400), [1_000_400]);
  assert.deepEqual(table(), [1_000_200, 1_000_300, 1_000_400]);
  const restarted = o.make();
  o.now([1_000_400, 1, 1_000_400]);
  assert.deepEqual(await restarted.hers(1_000_400), [1_000_400], "and an office started after it knows them");
});

test("the office looks while a command runs, never twice at once, and stops looking when nothing is left", async (t) => {
  const o = office(t);
  let looks = 0, at = 0, most = 0;
  let left: Listed[] = [];
  const programs = new SessionPrograms(o.db, () => [], { firstMs: 1, everyMs: 5, idleMs: 5, list: async () => {
    looks++;
    most = Math.max(most, ++at);
    await new Promise((r) => setTimeout(r, 2));
    at--;
    return left;
  } });
  t.after(() => programs.stop());
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(looks, 0, "no command, no look");
  left = [{ pid: process.pid, ppid: 1, pgid: 1, start: "s", tty: false }];
  programs.running(o.vera, true);
  await Promise.all([until(() => looks >= 3, "it to look again"), programs.trace([{ pid: 1, command: "x" }]), programs.trace([{ pid: 1, command: "x" }])]);
  assert.equal(most, 1);
  programs.running(o.vera, false);
  await new Promise((r) => setTimeout(r, 60));
  const then = looks;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(looks, then);
});

/** A program of this test's own, stopped at its end. */
async function program(t: TestContext, env: Record<string, string>, args: string[] = []) {
  const child = spawn(process.execPath, ["-e", "console.log(1); setInterval(() => {}, 1000)", ...args], { env: { PATH: process.env.PATH ?? "", ...env }, stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  t.after(async () => { child.kill("SIGKILL"); await exited; });
  await new Promise((up) => child.stdout!.once("data", up));
  return { pid: child.pid!, start: (await processStart(child.pid!))!, exited, runs: () => child.exitCode === null && child.signalCode === null };
}

test("a program whose shell nobody saw is its session's by the mark in its environment, not by a word in its arguments or a mark of no session", async (t) => {
  const o = office(t);
  o.roots([]);
  const [marked, said, other] = await Promise.all([program(t, { [SESSION_MARK]: o.vera }), program(t, {}, [`${SESSION_MARK}=${o.vera}`]), program(t, { [SESSION_MARK]: "0123456789abcdef" })]);
  // The real list, without this test's own family above them: the office is never a parent here.
  const programs = new SessionPrograms(o.db, () => [], { list: async () => (await listProcesses()).map((p) => ({ ...p, tty: false })) });
  const found = await programs.trace([marked, said, other].map((p) => ({ pid: p.pid, command: "node" })));
  assert.deepEqual(found.map((p) => [p.pid, p.session]), [[marked.pid, o.vera], [said.pid, null], [other.pid, null]]);
});

test("a program is signalled only while its pid has the start time given", async (t) => {
  const [mine, reused] = await Promise.all([program(t, {}), program(t, {})]);
  await stopProcesses([{ pid: reused.pid, start: "Mon Jan  1 00:00:00 2001" }, { pid: mine.pid, start: mine.start }]);
  await mine.exited;
  assert.ok(reused.runs());
});

test("a program is named by what runs, never by its other arguments", () => {
  const name = (command: string) => programLabel(command, "x");
  assert.equal(name("/usr/local/bin/node /w/node_modules/.bin/next start --token abc"), "next");
  assert.equal(name("node -e secret()"), "node");
  assert.equal(name("next-server (v15.1.0)"), "next-server");
  assert.equal(name("-zsh"), "zsh");
  assert.equal(name("/Applications/Visual Studio Code.app/Contents/MacOS/Electron ."), "Visual Studio Code");
});
