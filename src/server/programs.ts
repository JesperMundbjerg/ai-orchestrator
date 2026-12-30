// What the office's own sessions started, recorded while it can still be seen. A program an agent leaves running (a dev
// server put in the background) loses its parent the moment its shell ends, so who started it cannot be asked later. While a
// session runs a command the office lists the Mac's processes and records each one that descends from the session's verified
// harness: its pid with its OS start time, which together name one process for good. A child of a recorded program is the
// session's too, and so is a member of a process group whose leader was seen alive as the session's, for as long as the group
// is seen without a gap (a group's number is not given again while anyone is in it).
//
// A shell that comes and goes between two looks leaves only the mark: a variable in the environment the session gives its
// programs, read at a finish, never shown or logged. A program with neither is a stranger's, and so is one with a terminal
// of its own (the founder's shell in an editor an agent opened): the office stops neither by itself. Never by name or folder.

import { execFile } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { limit } from "../shared/patience.ts";
import { InboxError } from "./errors.ts";
import { atomic } from "./store/atomic.ts";

/** The variable that marks what a session starts, set to its record's id. */
export const SESSION_MARK = "INBOX_SESSION_MARK";

export interface Program {
  pid: number;
  command: string;
}

/** One process as `ps` lists it. */
export interface Listed {
  pid: number;
  ppid: number;
  pgid: number;
  /** Its OS start time (`ps -o lstart`, C locale), as keeper.json and `processStart` have it. */
  start: string;
  /** It has a terminal. */
  tty: boolean;
}

/** A program found running, with its start time and the session that provably started it. */
export interface Traced extends Program {
  start: string;
  session: string | null;
  /** The process it only waits for (`caffeinate -w PID`), which ends it by ending. */
  waitsFor: number | null;
  /** The office, a keeper or a harness on record: no finish ever signals it as a program. */
  spared: boolean;
}

/** A session whose harness may run: what `ps` must show for its record to hold. */
export interface Root {
  session: string;
  harness: { pid: number; pgid: number; start: string } | null;
  keeper: number | null;
}

const PS_ENV = { LC_ALL: "C", PATH: "/bin:/usr/bin" };

function ps(args: string[], what: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("ps", args, { encoding: "utf8", timeout: limit(10_000), maxBuffer: 20_000_000, env: { ...process.env, ...PS_ENV } }, (err, stdout) => {
      // It exits 1 when a pid asked for is gone, and still prints the rest.
      if (err && (err.killed || err.signal || (err.code as unknown) !== 1)) reject(unknown(what, err.killed ? "it did not finish in time" : err.message.split("\n")[0]!));
      else resolve(stdout);
    });
  });
}

const unknown = (what: string, why: string) => new InboxError(503, `the office could not see ${what} (ps: ${why}): try again in a moment`, "processes_unknown");

/** Every process of the Mac but those that are over. Throws `processes_unknown` when `ps` did not say. */
export async function listProcesses(): Promise<Listed[]> {
  const out = await ps(["-axo", "pid=,ppid=,pgid=,stat=,tty=,lstart="], "who started what still runs");
  const found: Listed[] = [];
  for (const line of out.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S.*?)\s*$/);
    if (m && !m[4]!.startsWith("Z")) found.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), tty: !/^[?-]+$/.test(m[5]!), start: m[6]! });
  }
  if (!found.length) throw unknown("who started what still runs", "it said nothing");
  return found;
}

/** The marks and what each waits for, by pid, of programs whose start time is still the one given. */
async function readMarks(programs: Array<{ pid: number; start: string }>): Promise<Map<number, { mark: string | null; waitsFor: number | null }>> {
  const found = new Map<number, { mark: string | null; waitsFor: number | null }>();
  if (!programs.length) return found;
  const pids = programs.map((p) => p.pid).join(",");
  const read = async (args: string[]) => new Map((await ps([...args, "-p", pids, "-o", "pid=,lstart=,command="], "what still runs")).split("\n").flatMap((line) => {
    const m = line.match(/^\s*(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/);
    return m ? [[Number(m[1]), { start: m[2]!, text: m[3]! }] as const] : [];
  }));
  // The same line without and with the environment: only what `e` adds is the environment, never an argument that looks like it.
  const plain = await read(["-ww"]);
  const full = await read(["eww"]);
  for (const p of programs) {
    const said = plain.get(p.pid);
    const all = full.get(p.pid);
    if (said?.start !== p.start || all?.start !== p.start) continue;
    const env = all.text.startsWith(said.text) ? all.text.slice(said.text.length) : "";
    found.set(p.pid, {
      mark: env.match(new RegExp(`\\s${SESSION_MARK}=([0-9a-f]{16})(?=\\s|$)`))?.[1] ?? null,
      waitsFor: Number(said.text.match(/^(?:\S*\/)?caffeinate\s(?:.*\s)?-[a-z]*w\s*(\d+)(?=\s|$)/)?.[1]) || null,
    });
  }
  return found;
}

/** Programs nobody can speak for, with their start times; one that is over is left out. */
export async function traceNone(programs: Program[]): Promise<Traced[]> {
  if (!programs.length) return [];
  const listed = new Map((await listProcesses()).map((p) => [p.pid, p]));
  return programs.flatMap((p) => (listed.has(p.pid) ? [{ ...p, start: listed.get(p.pid)!.start, session: null, waitsFor: null, spared: p.pid === process.pid }] : []));
}

interface Recorded {
  session: string;
  pid: number;
  pgid: number;
  start: string;
  /** Its group's leader was seen alive as the session's: whoever is in that group after it is the session's too. */
  led: boolean;
}

export interface ProgramsOptions {
  list?: () => Promise<Listed[]>;
  /** The first look after a command began, between two while one runs, and between two while only what was left runs. */
  firstMs?: number;
  everyMs?: number;
  idleMs?: number;
  log?: (line: string) => void;
}

/** What the table holds of a program, as one value: another one, and its row is written again. */
const rowOf = (r: Recorded) => `${r.session} ${r.pgid} ${r.led}`;
const keyOf = (p: { pid: number; start: string }) => `${p.pid} ${p.start}`;

export class SessionPrograms {
  private readonly db: DatabaseSync;
  private readonly roots: () => Root[];
  private readonly options: ProgramsOptions;
  private readonly recorded = new Map<string, Recorded>();
  /** What the table holds, by the same key: a look writes only where the records differ from it, also after a write that failed. */
  private readonly written = new Map<string, { pid: number; start: string; row: string }>();
  private readonly commands = new Set<string>();
  private looking: Promise<Listed[]> | null = null;
  private lookedAt = 0;
  private tookMs = 0;
  private timer: { at: number; handle: ReturnType<typeof setTimeout> } | null = null;
  private failing = false;
  private unwritten = false;
  private stopped = false;

  constructor(db: DatabaseSync, roots: () => Root[], options: ProgramsOptions = {}) {
    this.db = db;
    this.roots = roots;
    this.options = options;
    for (const r of db.prepare("SELECT session, pid, start, pgid, led FROM session_programs").all()) {
      const one = { session: String(r.session), pid: Number(r.pid), pgid: Number(r.pgid), start: String(r.start), led: r.led === 1 };
      this.recorded.set(keyOf(one), one);
      this.written.set(keyOf(one), { pid: one.pid, start: one.start, row: rowOf(one) });
    }
  }

  /** The office started: what is on record is looked at once, and watched while any of it runs. */
  start(): void {
    if (this.recorded.size) this.want(0);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer.handle);
    this.timer = null;
  }

  /** A session's command began, or none of its runs any more. One look follows a beginning, however short the command. */
  running(session: string, on: boolean): void {
    if (!on) return void this.commands.delete(session);
    if (this.commands.has(session)) return;
    this.commands.add(session);
    this.want(this.options.firstMs ?? 300);
  }

  /** A turn that ran commands ended: what it left running is looked at now. */
  turnEnded(): void {
    this.want(0);
  }

  /** What `programs` are, by a look taken now. One that is over is left out. Throws `processes_unknown` when `ps` did not say. */
  async trace(programs: Program[]): Promise<Traced[]> {
    if (!programs.length) return [];
    const listed = new Map((await this.look()).map((p) => [p.pid, p]));
    const sessions = new Set(this.roots().map((r) => r.session));
    const known = (id: string) => sessions.has(id) || !!this.db.prepare("SELECT 1 FROM sdk_sessions WHERE id = ?").get(id);
    const spared = this.spared();
    const here = programs.flatMap((p) => {
      const now = listed.get(p.pid);
      return now ? [{ program: p, now, session: this.recorded.get(keyOf(now))?.session ?? null }] : [];
    });
    const marks = await readMarks(here.filter((h) => !h.session).map((h) => h.now));
    return here.map(({ program, now, session }) => {
      const read = marks.get(now.pid);
      const mark = read?.mark && known(read.mark) ? read.mark : null;
      return { ...program, start: now.start, session: now.tty || spared.has(now.pid) ? null : session ?? mark, waitsFor: read?.waitsFor ?? null, spared: spared.has(now.pid) };
    });
  }

  /** The office itself, and every keeper and harness on record: never a session's program, whoever started them. */
  private spared(): Set<number> {
    return new Set([process.pid, ...this.roots().flatMap((r) => [r.keeper, r.harness?.pid]).filter((pid): pid is number => !!pid)]);
  }

  private want(ms: number): void {
    if (this.stopped) return;
    // A list that is slow to come (the Mac is overloaded) is asked for a tenth of the time at most.
    const at = Math.max(Date.now() + ms, this.lookedAt + Math.max(this.options.everyMs ?? 1000, this.tookMs * 10));
    if (this.timer && this.timer.at <= at) return;
    if (this.timer) clearTimeout(this.timer.handle);
    const handle = setTimeout(() => {
      this.timer = null;
      this.look().then(() => (this.failing = false), (err: Error) => {
        if (!this.failing && !this.stopped) this.options.log?.(`programs: ${err.message}`);
        this.failing = true;
      }).finally(() => this.commands.size ? this.want(this.options.everyMs ?? 1000) : this.recorded.size || this.written.size ? this.want(this.options.idleMs ?? 10_000) : undefined);
    }, Math.max(0, at - Date.now()));
    handle.unref();
    this.timer = { at, handle };
  }

  /** One look, begun after this call and never beside another. */
  private async look(): Promise<Listed[]> {
    while (this.looking) await this.looking.catch(() => {});
    this.looking = this.take();
    try { return await this.looking; } finally { this.looking = null; }
  }

  private async take(): Promise<Listed[]> {
    const began = Date.now();
    let listed: Listed[];
    try { listed = await (this.options.list ?? listProcesses)(); } finally { this.tookMs = Date.now() - began; }
    if (!this.stopped) {
      this.keep(listed, began);
      this.write();
    }
    this.lookedAt = Date.now();
    return listed;
  }

  /**
   * Brings the table to what the last look found, in one transaction, and touches nothing when they agree. A write that fails
   * (a busy database) costs nobody the look: what it left out still differs from `written`, so the next look writes it.
   */
  private write(): void {
    const over = [...this.written].filter(([key]) => !this.recorded.has(key));
    const found = [...this.recorded].filter(([key, r]) => this.written.get(key)?.row !== rowOf(r));
    if (!over.length && !found.length) return;
    try {
      atomic(this.db, () => {
        const drop = this.db.prepare("DELETE FROM session_programs WHERE pid = ? AND start = ?");
        for (const [, w] of over) drop.run(w.pid, w.start);
        const add = this.db.prepare("INSERT OR REPLACE INTO session_programs (session, pid, start, pgid, led) VALUES (?, ?, ?, ?, ?)");
        for (const [, r] of found) add.run(r.session, r.pid, r.start, r.pgid, r.led ? 1 : 0);
      });
    } catch (err) {
      if (!this.unwritten) this.options.log?.(`programs: what the sessions started could not be written, and is with the next look: ${(err as Error).message}`);
      this.unwritten = true;
      return;
    }
    this.unwritten = false;
    for (const [key] of over) this.written.delete(key);
    for (const [key, r] of found) this.written.set(key, { pid: r.pid, start: r.start, row: rowOf(r) });
  }

  /** Records what the sessions started since the look before, and lets go of what is over. In memory only: `write` keeps it. */
  private keep(listed: Listed[], began: number): void {
    const by = new Map(listed.map((p) => [p.pid, p]));
    const roots = new Map(this.roots().flatMap((r) => (r.harness && by.get(r.harness.pid)?.start === r.harness.start ? [[r.harness.pid, r] as const] : [])));
    const spared = this.spared();
    const before = [...this.recorded.values()];
    const alive = (r: Recorded) => by.get(r.pid)?.start === r.start;
    // A group goes on while someone recorded in it still runs, or was seen moments ago; a new process with its number ends it.
    const unbroken = began - this.lookedAt <= 1.5 * Math.max(this.options.idleMs ?? 10_000, this.tookMs * 10);
    const groups = new Map<number, string>();
    for (const r of before) {
      const leader = by.get(r.pgid);
      if (r.led && (alive(r) || unbroken) && (!leader || this.recorded.has(keyOf(leader)))) groups.set(r.pgid, r.session);
    }
    for (const r of before) if (!alive(r)) this.recorded.delete(keyOf(r));
    /** The session a process descends from, by its harness or a program on record. */
    const descends = (p: Listed): string | null => {
      for (let q: Listed | undefined = p, n = 0; q && q.pid > 1 && n < 100; q = by.get(q.ppid), n++) {
        const root = roots.get(q.pid);
        // What stays in the harness's own group (its tool server) goes with it.
        if (root) return p.pgid === root.harness!.pgid ? null : root.session;
        if (spared.has(q.pid)) return null;
        const r = this.recorded.get(keyOf(q));
        if (r) return r.session;
      }
      return null;
    };
    // One that made a group of its own since it was seen (setsid) leads that one now.
    for (const r of this.recorded.values()) {
      const now = by.get(r.pid)!;
      if (now.pgid === r.pgid) continue;
      Object.assign(r, { pgid: now.pgid, led: now.pgid === r.pid || groups.get(now.pgid) === r.session });
      if (r.led) groups.set(r.pgid, r.session);
    }
    // Again while it finds more: a child of one found by its group is found next.
    for (let more = true; more;) {
      more = false;
      for (const p of listed) {
        if (this.recorded.has(keyOf(p)) || spared.has(p.pid) || p.pid <= 1) continue;
        const session = descends(p) ?? groups.get(p.pgid) ?? null;
        if (!session) continue;
        const leader = by.get(p.pgid);
        const led = groups.get(p.pgid) === session || (!!leader && !spared.has(leader.pid) && (leader === p || descends(leader) === session));
        this.recorded.set(keyOf(p), { session, pid: p.pid, pgid: p.pgid, start: p.start, led });
        if (led) groups.set(p.pgid, session);
        more = true;
      }
    }
  }
}
