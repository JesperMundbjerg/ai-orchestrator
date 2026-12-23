// One full test suite at a time on this machine, whichever checkout, worktree or archive copy starts it (the founder's
// "Tests only" decision of 2026-12-21). The queue is a small SQLite file of its own: it needs no office service, and a
// ticket's number is its place, so the first to come is the first to run. No lock is held between looks: a ticket counts
// while a process it names is alive, known by its pid and its start time, so a crashed holder frees the slot by itself and
// a reused pid never keeps it. The suite waits at a gate until its own process is on the ticket: killing the wrapper at
// any moment leaves either no suite, or a suite the queue still sees.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sayWaiting, WAITS_FILE } from "../../src/shared/run-waits.ts";

/** The holder's token, given to its suite: a full suite started inside one runs in its slot instead of waiting for it. */
export const SLOT_TOKEN = "REVIEW_INBOX_TEST_SLOT_TOKEN";

export interface SuiteOptions {
  /** The folder of the queue file (`queue.sqlite`) and the log (`runs.jsonl`). */
  queue: string;
  command: readonly string[];
  /** The checkout, as waiters and the log name it. */
  folder: string;
  say?: (line: string) => void;
  pollMs?: number;
  remindMs?: number;
}

/** A process as `ps` saw it: gone, or alive with its start (ms; null when ps could not tell) and whether it is suspended. */
type Seen = { alive: false } | { alive: true; start: number | null; stopped: boolean };

interface Ticket {
  n: number; token: string; folder: string; queued_at: number; started_at: number | null;
  pid: number; pid_start: number | null; suite_pid: number | null; suite_start: number | null;
}

/** Every process at once. Where ps cannot run (a sandbox), a pid that takes a signal counts as alive. */
export function inspect(pids: readonly number[]): Map<number, Seen> {
  const seen = new Map<number, Seen>();
  if (!pids.length) return seen;
  const ps = spawnSync("ps", ["-o", "pid=,stat=,lstart=", "-p", pids.join(",")], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  const answered = !ps.error && ps.signal === null && (ps.status === 0 || (!ps.stdout.trim() && !ps.stderr.trim()));
  for (const line of answered ? ps.stdout.split("\n") : []) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const start = Date.parse(`${m[3]} UTC`);
    seen.set(Number(m[1]), m[2]!.startsWith("Z") ? { alive: false } : { alive: true, start: Number.isNaN(start) ? null : start, stopped: m[2]!.startsWith("T") });
  }
  for (const pid of pids) if (!seen.has(pid)) {
    let alive = false;
    if (!answered) try { process.kill(pid, 0); alive = true; } catch (err) { alive = (err as NodeJS.ErrnoException).code === "EPERM"; }
    seen.set(pid, alive ? { alive, start: null, stopped: false } : { alive: false });
  }
  return seen;
}

/** The process a ticket names, and not another that got its pid since. Linux's ps may round a start by a second. */
function same(seen: Seen | undefined, start: number | null): boolean {
  return seen?.alive === true && (seen.start === null || start === null || Math.abs(seen.start - start) <= 2000);
}

export class TestQueue {
  private readonly db: DatabaseSync;
  private readonly log: string;

  constructor(folder: string) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.log = join(folder, "runs.jsonl");
    this.db = new DatabaseSync(join(folder, "queue.sqlite"));
    this.db.exec("PRAGMA busy_timeout = 30000");
    this.db.exec(`CREATE TABLE IF NOT EXISTS tickets (n INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL, folder TEXT NOT NULL,
      queued_at INTEGER NOT NULL, started_at INTEGER, pid INTEGER NOT NULL, pid_start INTEGER, suite_pid INTEGER, suite_start INTEGER)`);
  }

  private start(pid: number): number | null { const seen = inspect([pid]).get(pid); return seen?.alive ? seen.start : null; }

  join(folder: string): Ticket {
    const token = randomUUID();
    this.db.prepare("INSERT INTO tickets (token, folder, queued_at, pid, pid_start) VALUES (?, ?, ?, ?, ?)").run(token, folder, Date.now(), process.pid, this.start(process.pid));
    return this.db.prepare("SELECT * FROM tickets WHERE token = ?").get(token) as unknown as Ticket;
  }

  /** The live tickets, first come first, and whether each is a suspended waiter. Dead ones are removed. */
  live(): (Ticket & { stopped: boolean })[] {
    const tickets = this.db.prepare("SELECT * FROM tickets ORDER BY n").all() as unknown as Ticket[];
    const seen = inspect([...new Set(tickets.flatMap((t) => [t.pid, ...(t.suite_pid === null ? [] : [t.suite_pid])]))]);
    return tickets.flatMap((t) => {
      const wrapper = seen.get(t.pid);
      const waiting = same(wrapper, t.pid_start);
      // A wrapper killed alone leaves its suite running: the slot is taken until that ends too.
      if (waiting || (t.suite_pid !== null && same(seen.get(t.suite_pid), t.suite_start))) return [{ ...t, stopped: waiting && wrapper?.alive === true && wrapper.stopped }];
      // Only as it was looked at: its suite may have been written on it meanwhile.
      this.db.prepare("DELETE FROM tickets WHERE n = ? AND suite_pid IS ?").run(t.n, t.suite_pid);
      return [];
    });
  }

  /** Takes the slot when it is this ticket's turn; else what is in the way. A suspended waiter does not hold up the rest. */
  claim(mine: Ticket): { started: true } | { started: false; holder: Ticket | null; ahead: number } {
    const before = this.live().filter((t) => t.n !== mine.n && (t.started_at !== null || (t.n < mine.n && !t.stopped)));
    const holder = before.find((t) => t.started_at !== null) ?? null;
    if (before.length) return { started: false, holder, ahead: before.length };
    // Looked at outside the write, so one that started in between is found here, dead or not, and looked at next time.
    const took = this.db.prepare("UPDATE tickets SET started_at = ? WHERE n = ? AND NOT EXISTS (SELECT 1 FROM tickets WHERE started_at IS NOT NULL)").run(Date.now(), mine.n);
    return Number(took.changes) ? { started: true } : { started: false, holder: null, ahead: 1 };
  }

  /** Writes the suite's process on its ticket. */
  running(mine: Ticket, pid: number): void {
    this.db.prepare("UPDATE tickets SET suite_pid = ?, suite_start = ? WHERE n = ?").run(pid, this.start(pid), mine.n);
  }

  /**
   * Whether this process is part of the live holder's suite, so waiting for the slot would wait for itself: by the token
   * it inherited, which counts only while it is the live holder's (one left over from an ended suite is worth nothing), or,
   * where a test cleaned the environment, by the holder being one of its parents.
   */
  inside(token: string | undefined): boolean {
    const holder = this.live().find((t) => t.started_at !== null);
    if (!holder) return false;
    if (token === holder.token) return true;
    const ps = spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8", maxBuffer: 16 << 20 });
    const parent = new Map((ps.stdout ?? "").split("\n").map((line) => line.trim().split(/\s+/).map(Number) as [number, number]));
    for (let pid = process.ppid, hops = 0; pid > 1 && hops < 100; pid = parent.get(pid) ?? 0, hops++) if (pid === holder.pid || pid === holder.suite_pid) return true;
    return false;
  }

  leave(mine: Ticket): void { this.db.prepare("DELETE FROM tickets WHERE n = ?").run(mine.n); }

  /** One finished suite: its checkout and its times, nothing else. Waited = startedAt - queuedAt, ran = endedAt - startedAt. */
  record(mine: Ticket): void {
    const started = (this.db.prepare("SELECT started_at FROM tickets WHERE n = ?").get(mine.n) as { started_at: number } | undefined)?.started_at;
    if (!started) return;
    const at = (ms: number) => new Date(ms).toISOString();
    appendFileSync(this.log, `${JSON.stringify({ folder: mine.folder, queuedAt: at(mine.queued_at), startedAt: at(started), endedAt: at(Date.now()) })}\n`);
  }

  close(): void { this.db.close(); }
}

/**
 * What the suite starts behind: sh waits for a line on fd 3, then becomes the suite, keeping its pid and start time. If
 * the wrapper dies before it has written that pid on the ticket, the pipe ends and sh leaves without starting anything.
 */
export const GATE = 'read -r go <&3 || exit 1; exec 3<&-; exec "$@"';

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type Stop = (typeof SIGNALS)[number];
const codeOf = (signal: NodeJS.Signals) => 128 + constants.signals[signal];

/** Waits for the child to end and answers its exit code. A signal sent to this process alone is passed on. */
function ended(child: ChildProcess): Promise<{ code: number; signal: NodeJS.Signals | null }> {
  // Ctrl-C reaches the child by itself, so an interrupt is passed on only to a child that did not hear it.
  const pass = (signal: Stop) => { if (signal === "SIGINT") setTimeout(() => child.kill(signal), 3000).unref(); else child.kill(signal); };
  for (const s of SIGNALS) process.on(s, pass);
  return new Promise((done, failed) => {
    child.on("error", failed);
    child.on("exit", (code, signal) => { for (const s of SIGNALS) process.off(s, pass); done({ code: code ?? codeOf(signal!), signal }); });
  });
}

/** Runs the command with this process's input and output, outside any queue. */
export async function runPlain(command: readonly string[]): Promise<number> {
  return (await ended(spawn(command[0]!, command.slice(1), { stdio: "inherit" }))).code;
}

const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 8);
const minutes = (ms: number) => `${Math.max(0, Math.round(ms / 60_000))} min`;

/** Waits for the slot, runs the command in it, and answers the command's exit code. */
export async function runInSlot(o: SuiteOptions): Promise<number> {
  const say = o.say ?? ((line) => console.error(`npm test: ${line}`));
  let queue: TestQueue; let mine: Ticket;
  try {
    queue = new TestQueue(o.queue);
    if (queue.inside(process.env[SLOT_TOKEN])) { queue.close(); return await runPlain(o.command); }
    mine = queue.join(o.folder);
  } catch (err) {
    say(`running without the machine's one-suite queue, which cannot be used: ${(err as Error).message}`);
    return runPlain(o.command);
  }
  // A signal ends the wait and gives up the place. Between looks nothing else runs, so none is missed.
  let stop: Stop | null = null; let wake = () => {};
  const onStop = (signal: Stop) => { stop ??= signal; wake(); };
  for (const s of SIGNALS) process.on(s, onStop);
  let child: ChildProcess;
  let waited: (() => void) | null = null;
  try {
    let said = 0; let turn = queue.claim(mine);
    while (!turn.started && !stop) {
      waited ??= sayWaiting();
      if (Date.now() - said >= (o.remindMs ?? 30_000)) {
        const who = turn.holder ? `${turn.holder.folder} runs its suite since ${clock(turn.holder.started_at!)} (${minutes(Date.now() - turn.holder.started_at!)})` : "the slot is changing hands";
        say(`${said ? "still waiting" : "waiting in line, not hanging: one full suite runs at a time on this machine"}. ${who}; ${turn.ahead} ahead of this one.${said ? "" : " If this command is cut off it loses its place, so run it in the background."}`);
        said = Date.now();
      }
      await new Promise<void>((done) => { const timer = setTimeout(done, o.pollMs ?? 2000); wake = () => { clearTimeout(timer); done(); }; });
      if (!stop) turn = queue.claim(mine);
    }
    waited?.();
    if (stop) { queue.leave(mine); queue.close(); return codeOf(stop); }
    if (said) say(`its turn after ${minutes(Date.now() - mine.queued_at)}.`);
    // What the suite's own tests put in line is no wait of this one.
    const { [WAITS_FILE]: _, ...env } = process.env;
    child = spawn("/bin/sh", ["-c", GATE, "sh", ...o.command], { stdio: ["inherit", "inherit", "inherit", "pipe"], env: { ...env, [SLOT_TOKEN]: mine.token } });
    const end = ended(child);
    const gate = child.stdio[3] as NodeJS.WritableStream;
    gate.on("error", () => { /* the suite was stopped at the gate: its exit says so */ });
    if (child.pid !== undefined && !stop) queue.running(mine, child.pid);
    gate.end(stop ? "" : "go\n");
    const { code, signal } = await end;
    // A suite stopped on the way is no measure of a suite.
    if (!signal && !stop && code < 128) queue.record(mine);
    return stop ? codeOf(stop) : code;
  } finally {
    for (const s of SIGNALS) process.off(s, onStop);
    waited?.();
    try { queue.leave(mine); queue.close(); } catch { /* closed already, or the file went away: a dead ticket frees itself */ }
  }
}
