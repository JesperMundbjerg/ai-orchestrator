// What `npm run land` remembers, in the repository's shared git folder (`.git/land/`), so every worktree sees it and none
// commits it. `land.sqlite` has the records. `lock.sqlite` and `checkout.sqlite` are locks: the write lock on each IS the
// lock (the system frees it when its process dies, however it dies). Records only add what git and the running office cannot tell.

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GATE, inspect } from "../test-slot.ts";

export interface Request {
  mode: "land" | "restart" | "push";
  shas: string[];
  writes: string[];
  flaky: string | null;
  alone: boolean;
}

export interface Run {
  id: string; key: string; request: string; folder: string; log: string;
  pid: number | null; pid_start: number | null;
  step: string; step_at: number;
  /** The locks it holds, as the sum of their `LOCKS` bits. */
  holds_lock: number;
  /** 1 once it may no longer be stopped; `stopping` is 1 once it was asked to stop. Neither is set after the other. */
  past: number; stopping: number;
  /** A child in a process group of its own, which goes on when the worker is killed. */
  child_pid: number | null; child_start: number | null; child_what: string | null;
  /** The clean copy it checks in. */
  copy: string | null;
  started_at: number; ended_at: number | null; code: number | null; result: string | null;
}

export interface Failure { tests: string[]; files: string[]; exact: boolean; alone: "failed" | null }
export interface FlakyPass { file: string; tests: string[] }

export const requestKey = (r: Request): string => JSON.stringify([r.mode, r.shas, r.writes, r.flaky, r.alone]);

/** How long ps is believed about a process that still takes a signal. */
const BELIEVED_MS = 5000;
const believed = new Map<string, number>();

/**
 * Alive as recorded: this pid with this start time, not another process that got the pid since. A landing asks this several
 * times a second for as long as it runs, so ps, a process each time, is asked only every BELIEVED_MS. Between, a signal
 * says at once that it is gone, and a pid is not given out again between two looks. Only a dead process nobody has
 * collected yet can pass for alive, for that long at most.
 */
export function alive(pid: number | null, start: number | null): boolean {
  if (pid === null) return false;
  const key = `${pid} ${start}`;
  if (!takesSignal(pid)) { believed.delete(key); return false; }
  if (Date.now() - (believed.get(key) ?? -Infinity) < BELIEVED_MS) return true;
  const seen = inspect([pid]).get(pid);
  const same = seen?.alive === true && (seen.start === null || start === null || Math.abs(seen.start - start) <= 2000);
  if (same) believed.set(key, Date.now()); else believed.delete(key);
  return same;
}

/** `pid`, or a group as a negative one. */
function takesSignal(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; }
}

export const startOf = (pid: number): number | null => { const seen = inspect([pid]).get(pid); return seen?.alive ? seen.start : null; };

/** Anything left in the process group. A group's id is not given out again while a member lives. */
export const groupAlive = (pgid: number): boolean => takesSignal(-pgid);

/** How long a run may stand without a process: between its record and its worker's start. */
const STARTING_MS = 15_000;

export class LandStore {
  readonly dir: string;
  private readonly db: DatabaseSync;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(join(dir, "logs"), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dir, "land.sqlite"));
    this.db.exec("PRAGMA busy_timeout = 30000");
    this.db.exec(`CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, key TEXT NOT NULL, request TEXT NOT NULL, folder TEXT NOT NULL, log TEXT NOT NULL,
        pid INTEGER, pid_start INTEGER, step TEXT NOT NULL, step_at INTEGER NOT NULL, holds_lock INTEGER NOT NULL DEFAULT 0,
        past INTEGER NOT NULL DEFAULT 0, stopping INTEGER NOT NULL DEFAULT 0, child_pid INTEGER, child_start INTEGER, child_what TEXT,
        copy TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, code INTEGER, result TEXT);
      CREATE TABLE IF NOT EXISTS passed (sha TEXT NOT NULL, name TEXT NOT NULL, detail TEXT NOT NULL, flaky TEXT, at INTEGER NOT NULL, PRIMARY KEY (sha, name));
      CREATE TABLE IF NOT EXISTS failures (n INTEGER PRIMARY KEY AUTOINCREMENT, sha TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS landed (original TEXT NOT NULL, commit_sha TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (original, commit_sha));
      CREATE TABLE IF NOT EXISTS landings (n INTEGER PRIMARY KEY AUTOINCREMENT, tip TEXT NOT NULL UNIQUE, flaky TEXT, at INTEGER NOT NULL);`);
  }

  close(): void { this.db.close(); }

  run(id: string): Run | null { return (this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as Run | undefined) ?? null; }
  isLive(run: Run): boolean {
    if (run.ended_at !== null) return false;
    return run.pid === null ? Date.now() - run.started_at < STARTING_MS : alive(run.pid, run.pid_start);
  }
  live(): Run[] { return (this.db.prepare("SELECT * FROM runs WHERE ended_at IS NULL ORDER BY started_at").all() as unknown as Run[]).filter((r) => this.isLive(r)); }
  /** The last run started from `folder` (or anywhere). */
  last(folder?: string): Run | null {
    const sql = `SELECT * FROM runs ${folder === undefined ? "" : "WHERE folder = ?"} ORDER BY started_at DESC, rowid DESC LIMIT 1`;
    return (this.db.prepare(sql).get(...(folder === undefined ? [] : [folder])) as unknown as Run | undefined) ?? null;
  }

  /** A new run, or the live one that was asked the same. */
  open(request: Request, folder: string): { run: Run; joined: boolean } {
    const key = requestKey(request);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const same = this.live().find((r) => r.key === key && !r.stopping);
      let id = same?.id;
      if (!id) {
        id = `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}-${randomBytes(2).toString("hex")}`;
        const now = Date.now();
        this.db.prepare("INSERT INTO runs (id, key, request, folder, log, step, step_at, started_at) VALUES (?, ?, ?, ?, ?, 'starting', ?, ?)")
          .run(id, key, JSON.stringify(request), folder, join(this.dir, "logs", `${id}.log`), now, now);
      }
      this.db.exec("COMMIT");
      return { run: this.run(id)!, joined: !!same };
    } catch (err) { this.db.exec("ROLLBACK"); throw err; }
  }

  worker(id: string, pid: number): void { this.db.prepare("UPDATE runs SET pid = ?, pid_start = ? WHERE id = ?").run(pid, startOf(pid), id); }
  step(id: string, step: string): void { this.db.prepare("UPDATE runs SET step = ?, step_at = ? WHERE id = ?").run(step, Date.now(), id); }
  holdsLock(id: string, lock: LockName, holds: boolean): void {
    const { bit } = LOCKS[lock];
    this.db.prepare(`UPDATE runs SET holds_lock = ${holds ? "holds_lock | ?" : "holds_lock & ~?"} WHERE id = ?`).run(bit, id);
  }
  copy(id: string, copy: string | null): void { this.db.prepare("UPDATE runs SET copy = ? WHERE id = ?").run(copy, id); }
  end(id: string, code: number, result: string): void {
    this.db.prepare("UPDATE runs SET ended_at = ?, code = ?, result = ?, holds_lock = 0 WHERE id = ? AND ended_at IS NULL").run(Date.now(), code, result, id);
  }

  /** From here on it is not stopped any more; false when it was asked to stop first. */
  goPast(id: string): boolean { return Number(this.db.prepare("UPDATE runs SET past = 1 WHERE id = ? AND stopping = 0").run(id).changes) === 1; }
  backBefore(id: string): void { this.db.prepare("UPDATE runs SET past = 0 WHERE id = ?").run(id); }
  /** Asks it to stop; false when it is past the point where it can. */
  askStop(id: string): boolean { return Number(this.db.prepare("UPDATE runs SET stopping = 1 WHERE id = ? AND past = 0").run(id).changes) === 1; }

  child(id: string, pid: number | null, what: string | null): void {
    this.db.prepare("UPDATE runs SET child_pid = ?, child_start = ?, child_what = ? WHERE id = ?").run(pid, pid === null ? null : startOf(pid), what, id);
  }
  /** Children in groups of their own that outlived their killed worker. */
  leftovers(): Run[] {
    return (this.db.prepare("SELECT * FROM runs WHERE child_pid IS NOT NULL").all() as unknown as Run[]).filter((r) => !this.isLive(r) && alive(r.child_pid, r.child_start));
  }
  /** Runs that ended without removing their copy. */
  leftCopies(): Run[] { return (this.db.prepare("SELECT * FROM runs WHERE copy IS NOT NULL").all() as unknown as Run[]).filter((r) => !this.isLive(r)); }

  passed(sha: string, name: string): { detail: string; flaky: FlakyPass | null } | null {
    const row = this.db.prepare("SELECT detail, flaky FROM passed WHERE sha = ? AND name = ?").get(sha, name) as { detail: string; flaky: string | null } | undefined;
    return row ? { detail: row.detail, flaky: row.flaky ? JSON.parse(row.flaky) as FlakyPass : null } : null;
  }
  pass(sha: string, name: string, detail: string, flaky: FlakyPass | null = null): void {
    this.db.prepare("INSERT OR REPLACE INTO passed (sha, name, detail, flaky, at) VALUES (?, ?, ?, ?, ?)").run(sha, name, detail, flaky ? JSON.stringify(flaky) : null, Date.now());
  }
  /** Every failed run of the tests on this commit, oldest first. */
  failures(sha: string): Failure[] { return (this.db.prepare("SELECT detail FROM failures WHERE sha = ? ORDER BY n").all(sha) as { detail: string }[]).map((r) => JSON.parse(r.detail) as Failure); }
  fail(sha: string, failure: Failure): void { this.db.prepare("INSERT INTO failures (sha, detail, at) VALUES (?, ?, ?)").run(sha, JSON.stringify(failure), Date.now()); }
  failedAlone(sha: string): void {
    this.db.prepare("UPDATE failures SET detail = json_set(detail, '$.alone', 'failed') WHERE n = (SELECT MAX(n) FROM failures WHERE sha = ?)").run(sha);
  }

  /** Written just before the fast-forward, so each row counts only once git says its commit is on the branch. */
  landing(tip: string, pairs: readonly { original: string; commit: string }[], flaky: string | null): void {
    for (const p of pairs) this.db.prepare("INSERT OR REPLACE INTO landed (original, commit_sha, at) VALUES (?, ?, ?)").run(p.original, p.commit, Date.now());
    this.db.prepare("INSERT OR IGNORE INTO landings (tip, flaky, at) VALUES (?, ?, ?)").run(tip, flaky, Date.now());
  }
  landedAs(original: string): string[] { return (this.db.prepare("SELECT commit_sha AS c FROM landed WHERE original = ? ORDER BY at DESC").all(original) as { c: string }[]).map((r) => r.c); }
  /** The landings recorded before `tip`'s, newest first. */
  landingsBefore(tip: string): { tip: string; flaky: string | null }[] {
    return this.db.prepare("SELECT tip, flaky FROM landings WHERE tip <> ? AND n < COALESCE((SELECT n FROM landings WHERE tip = ?), 1e15) ORDER BY n DESC LIMIT 20").all(tip, tip) as { tip: string; flaky: string | null }[];
  }
}

/**
 * Two locks. `landing` is one landing at a time, from its replay to its push. `checkout` is the main checkout staying as
 * it is: a landing takes it for its fast-forward alone, a restart for the restart, so a restart waits for no landing's
 * tests and never builds from files that move. A landing takes `landing` first; a restart never takes it.
 */
export const LOCKS = {
  landing: { bit: 1, file: "lock.sqlite", what: "the landing lock" },
  checkout: { bit: 2, file: "checkout.sqlite", what: "the main checkout" },
} as const;
export type LockName = keyof typeof LOCKS;

/** One lock: a write lock held open on a file nothing is written to. */
export class LandLock {
  private db: DatabaseSync | null = null;
  private readonly file: string;
  constructor(dir: string, name: LockName) { this.file = join(dir, LOCKS[name].file); }
  tryTake(): boolean {
    const db = new DatabaseSync(this.file);
    try {
      db.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
      this.db = db;
      return true;
    } catch (err) {
      db.close();
      // 5 is SQLITE_BUSY: another run holds it. Anything else is a fault, never a reason to wait.
      if (((err as { errcode?: number }).errcode ?? 0) % 256 === 5) return false;
      throw err;
    }
  }
  free(): void { this.db?.close(); this.db = null; }
}

/**
 * Starts a command in a process group of its own that begins only once `noted` has its pid: killed at any moment, this
 * process leaves either nothing running, or a child the records name. Its output is appended to `log`.
 */
export function spawnNoted(command: readonly string[], o: { cwd: string; log: string; noted: (pid: number) => void }): ChildProcess {
  const out = openSync(o.log, "a", 0o600);
  try {
    const child = spawn("/bin/sh", ["-c", GATE, "sh", ...command], { cwd: o.cwd, detached: true, stdio: ["ignore", out, out, "pipe"] });
    const gate = child.stdio[3] as NodeJS.WritableStream;
    gate.on("error", () => { /* it ended at the gate: its exit says so */ });
    if (child.pid !== undefined) o.noted(child.pid);
    gate.end("go\n");
    return child;
  } finally { closeSync(out); }
}
