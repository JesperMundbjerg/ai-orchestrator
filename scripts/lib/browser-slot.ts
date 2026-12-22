// A trial: at most 4 scripts with a browser open at once on this machine. A small launcher stands where Playwright looks
// for the browser, in a folder of its own. It waits for a place and then becomes the real browser (`exec`), so pid, pipes,
// signals and exit code are the browser's own. The queue is a SQLite file in that folder, like test-slot.ts's: a ticket
// counts while its process lives, known by pid and start time, so a place is free however the browser ended.
// A queue that cannot be used never stops a browser: it starts, and that is written down, so a broken limit shows.

import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const PLACES = 4;

/** What the launcher does after its step: start the browser, or leave because the script that wanted it is gone. */
export const START = 0;
export const LEAVE = 75;

export interface Process { pid: number; ppid: number; start: number; stopped: boolean; cpu: number; program: string }
/** `at`: when the look began. */
export type Table = Map<number, Process> & { at: number };

/** Every live process at once. Throws where ps cannot say. */
export function processes(): Table {
  const table: Table = Object.assign(new Map<number, Process>(), { at: Date.now() });
  const ps = spawnSync("ps", ["-axo", "pid=,ppid=,stat=,%cpu=,lstart=,comm="], { encoding: "utf8", maxBuffer: 16 << 20, timeout: 10_000, env: { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC" } });
  for (const line of ps.stdout?.split("\n") ?? []) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*?)\s*$/.exec(line);
    if (!m || m[3]!.startsWith("Z")) continue;
    table.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), stopped: m[3]!.startsWith("T"), cpu: Number(m[4]), start: Date.parse(`${m[5]} UTC`), program: m[6]! });
  }
  if (ps.status !== 0 || !table.has(process.pid)) throw new Error(`ps could not list the processes${ps.error ? `: ${ps.error.message}` : ""}`);
  return table;
}

/** The process that had this pid at that start, and not another that got the pid since. */
const lives = (table: Table, pid: number, start: number): boolean => { const p = table.get(pid); return p !== undefined && Math.abs(p.start - start) <= 2000; };

/** The process and its parents, nearest first. */
export function lineage(table: Table, pid: number): Process[] {
  const line: Process[] = [];
  for (let p = table.get(pid); p && p.pid > 1 && line.length < 100; p = table.get(p.ppid)) line.push(p);
  return line;
}

/**
 * One browser, waiting or open. `script` is the process that started it. `owner` is the script whose place it uses: its
 * own, or that of a parent script. `step` is the launcher's waiting step, `run` the `browser-limit run` it belongs to.
 */
export interface Ticket {
  n: number; name: string; queued_at: number; started_at: number | null;
  browser: number; browser_start: number; step: number; step_start: number;
  script: number; script_start: number; owner: number; owner_start: number; run: number | null;
}
export interface Run { pid: number; start: number; name: string; started_at: number }
export type Turn = { started: true } | { started: false; holders: Ticket[]; ahead: number };

const ownerOf = (t: Ticket) => `${t.owner}:${t.owner_start}`;
/** One ticket for each place taken: the first browser of each owner. */
export const holders = (tickets: readonly Ticket[]): Ticket[] => [...new Map(tickets.filter((t) => t.started_at !== null).reverse().map((t) => [ownerOf(t), t])).values()].reverse();

export class BrowserQueue {
  private readonly db: DatabaseSync;

  constructor(folder: string) {
    this.db = new DatabaseSync(join(folder, "queue.sqlite"));
    this.db.exec("PRAGMA busy_timeout = 10000");
    this.db.exec(`CREATE TABLE IF NOT EXISTS tickets (n INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, queued_at INTEGER NOT NULL, started_at INTEGER,
      browser INTEGER NOT NULL, browser_start INTEGER NOT NULL, step INTEGER NOT NULL, step_start INTEGER NOT NULL,
      script INTEGER NOT NULL, script_start INTEGER NOT NULL, owner INTEGER NOT NULL, owner_start INTEGER NOT NULL, run INTEGER);
      CREATE TABLE IF NOT EXISTS runs (pid INTEGER PRIMARY KEY, start INTEGER NOT NULL, name TEXT NOT NULL, started_at INTEGER NOT NULL)`);
  }

  private all(): Ticket[] { return this.db.prepare("SELECT * FROM tickets ORDER BY n").all() as unknown as Ticket[]; }

  /** A waiter counts while its step lives, a browser while it lives itself. One that came after the look is not judged by it. */
  private alive(table: Table, t: Ticket): boolean { return t.queued_at >= table.at || (t.started_at === null ? lives(table, t.step, t.step_start) : lives(table, t.browser, t.browser_start)); }

  tickets(table: Table): Ticket[] { return this.all().filter((t) => this.alive(table, t)); }

  runs(table: Table): Run[] { return (this.db.prepare("SELECT * FROM runs ORDER BY started_at").all() as unknown as Run[]).filter((r) => lives(table, r.pid, r.start)); }

  addRun(table: Table, name: string): void {
    this.db.prepare("INSERT OR REPLACE INTO runs (pid, start, name, started_at) VALUES (?, ?, ?, ?)").run(process.pid, table.get(process.pid)!.start, name, Date.now());
  }

  endRun(): void { this.db.prepare("DELETE FROM runs WHERE pid = ?").run(process.pid); }

  /** A place in line for the browser that `browser` (the launcher) will become. This process is its waiting step. */
  join(table: Table, browser: number, script: number, name: string): number {
    const [b, s, me] = [table.get(browser)!, table.get(script)!, table.get(process.pid)!];
    const runs = this.runs(table);
    const run = lineage(table, script).find((p) => runs.some((r) => r.pid === p.pid))?.pid ?? null;
    return Number(this.db.prepare(`INSERT INTO tickets (name, queued_at, browser, browser_start, step, step_start, script, script_start, owner, owner_start, run)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(name, Date.now(), b.pid, b.start, me.pid, me.start, s.pid, s.start, s.pid, s.start, run).lastInsertRowid);
  }

  /**
   * Takes a place when it is this ticket's turn, else says what is in the way. A script that has a place, or whose parent
   * has one, never waits: it would wait for itself.
   */
  claim(table: Table, n: number): Turn {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const tickets = this.all().filter((t) => {
        if (t.n === n || this.alive(table, t)) return true;
        this.db.prepare("DELETE FROM tickets WHERE n = ?").run(t.n);
        return false;
      });
      const mine = tickets.find((t) => t.n === n);
      if (!mine) throw new Error("the ticket is gone from the queue");
      const held = holders(tickets);
      const line = lineage(table, mine.script);
      const mate = tickets.find((t) => t.started_at !== null && line.some((p) => p.pid === t.script && Math.abs(p.start - t.script_start) <= 2000));
      const ahead = new Set(tickets.filter((t) => t.started_at === null && t.n < n && ownerOf(t) !== ownerOf(mine) && !table.get(t.step)?.stopped).map(ownerOf)).size;
      const turn: Turn = mate || held.length + ahead < PLACES ? { started: true } : { started: false, holders: held, ahead };
      if (turn.started) this.db.prepare("UPDATE tickets SET started_at = ?, owner = ?, owner_start = ? WHERE n = ?").run(Date.now(), mate?.owner ?? mine.owner, mate?.owner_start ?? mine.owner_start, n);
      this.db.exec("COMMIT");
      return turn;
    } catch (err) { this.db.exec("ROLLBACK"); throw err; }
  }

  leave(n: number): void { this.db.prepare("DELETE FROM tickets WHERE n = ?").run(n); }
  close(): void { this.db.close(); }
}

// ---- The folder ----

/** Where each browser's program stands in its own folder, as Playwright looks for it. */
const PROGRAMS: Record<string, readonly string[]> = {
  "chromium": ["chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing", "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing", "chrome-mac/Chromium.app/Contents/MacOS/Chromium"],
  "chromium_headless_shell": ["chrome-headless-shell-mac-arm64/chrome-headless-shell", "chrome-headless-shell-mac-x64/chrome-headless-shell", "chrome-mac/headless_shell"],
  "ffmpeg": ["ffmpeg-mac"],
};

const MAIN = Object.entries(PROGRAMS).flatMap(([kind, programs]) => (kind === "ffmpeg" ? [] : programs));

export interface Folder { root: string; browsers: string; unlimited: string; waits: string }
export const folder = (root: string): Folder => ({ root, browsers: join(root, "browsers"), unlimited: join(root, "unlimited.log"), waits: join(root, "waits.jsonl") });
const MARK = "browser-limit.json";

const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/** The program that stands in the browser's place. `$$` keeps its pid through `exec`. The step must not touch the browser's pipes (3 and 4). */
const launcher = (real: string, f: Folder, cli: string) => `#!/bin/sh
/usr/bin/env -i PATH=/usr/bin:/bin ${quoted(process.execPath)} ${quoted(cli)} step ${quoted(f.root)} "$$" "$PPID" 3<&- 4>&- </dev/null
code=$?
[ "$code" = ${LEAVE} ] && exit 1
if [ "$code" != ${START} ]; then
  echo "browser limit: the queue could not be used (code $code), so this browser starts WITHOUT the limit" >&2
  echo "$(date +%s) $$ $PPID code $code" >> ${quoted(f.unlimited)}
fi
exec ${quoted(real)} "$@"
`;

/** Written beside and moved into place, so a launcher that is being read is never half another one. */
function put(file: string, text: string, mode = 0o600): void {
  if (existsSync(file) && readFileSync(file, "utf8") === text) return;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.${process.pid}`, text); chmodSync(`${file}.${process.pid}`, mode); renameSync(`${file}.${process.pid}`, file);
}

/** Makes or refreshes the trial's folder. Answers the programs it stands in for and the browser folders it leaves out. */
export function setUp(root: string, source: string, cli: string): { real: string[]; left: string[] } {
  const f = folder(root); const real: string[] = []; const left: string[] = [];
  // Another run may be making it right now: its mark is there under a passing name first.
  if (existsSync(root) && !readdirSync(root).every((n) => n.startsWith(MARK)) && !existsSync(join(root, MARK))) throw new Error(`${root} holds something else`);
  put(join(root, MARK), `${JSON.stringify({ source })}\n`);
  for (const name of readdirSync(source).filter((n) => /-\d+$/.test(n)).sort()) {
    const kind = name.replace(/-\d+$/, "");
    const program = PROGRAMS[kind]?.find((p) => existsSync(join(source, name, p)));
    if (!program) { left.push(name); continue; }
    const path = join(source, name, program);
    if (kind !== "ffmpeg") real.push(path);
    put(join(f.browsers, name, program), kind === "ffmpeg" ? `#!/bin/sh\nexec ${quoted(path)} "$@"\n` : launcher(path, f, cli), 0o700);
    // Playwright's own mark: an install run with this folder finds the browser there and downloads nothing over it.
    put(join(f.browsers, name, "INSTALLATION_COMPLETE"), "");
  }
  if (!real.length) throw new Error(`no browser found in ${source}`);
  return { real, left };
}

/** Deletes the trial's folder. Refused while a script runs in it, whose next browser would not be found. */
export function takeAway(root: string): string {
  if (!existsSync(root)) return "nothing to remove";
  if (!existsSync(join(root, MARK))) throw new Error(`${root} is not a browser limit's folder`);
  let runs: Run[] = [];
  try { const queue = new BrowserQueue(root); try { runs = queue.runs(processes()); } finally { queue.close(); } } catch { /* a queue that cannot be read holds nobody */ }
  if (runs.length) throw new Error(`still running in it: ${runs.map((r) => `${r.name} (pid ${r.pid}, since ${clock(r.started_at)})`).join(", ")}. Remove it when they have ended`);
  rmSync(root, { recursive: true });
  return `removed ${root}`;
}

// ---- Waiting ----

const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 8);
const lasted = (ms: number) => (ms < 90_000 ? `${Math.max(0, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** How others see a script: its file and folder, never its other arguments. */
export function nameOf(command: string, cwd: string): string {
  const file = command.split(/\s+/).slice(1).find((a) => /\.[cm]?[jt]sx?$/.test(a));
  return `${basename(file ?? command.split(/\s+/)[0] ?? "a script")} in ${basename(cwd)}`;
}

/** A full Chrome lives on when its script is killed, and keeps its place. It is not stopped, but whoever waits must see it. */
function who(table: Table, h: Ticket): string { return lives(table, h.script, h.script_start) ? h.name : `${h.name} (its script is gone, browser pid ${h.browser} is left over)`; }

function waiting(table: Table, t: Ticket, all: readonly Ticket[]): string {
  const ahead = all.filter((o) => o.started_at === null && o.n < t.n).length;
  return `waiting for a browser place, not hanging: at most ${PLACES} scripts have one open at once. ${t.name} waits since ${clock(t.queued_at)} (${lasted(Date.now() - t.queued_at)}), ${ahead} ahead of it. Open: ${holders(all).map((h) => `${who(table, h)} since ${clock(h.started_at!)} (${lasted(Date.now() - h.started_at!)})`).join("; ") || "changing hands"}`;
}

/** The launcher's step: waits for a place and answers the launcher's exit code. Every other end of it means "without the limit". */
export async function step(root: string, browser: number, script: number, o: { pollMs?: number; remindMs?: number } = {}): Promise<number> {
  const f = folder(root); let table = processes();
  if (!table.has(script) || !table.has(browser)) return LEAVE;
  const parent = table.get(script)!; const mine = table.get(browser)!;
  const ps = spawnSync("ps", ["-o", "command=", "-p", String(script)], { encoding: "utf8" });
  const queue = new BrowserQueue(root);
  const n = queue.join(table, browser, script, nameOf(ps.stdout.trim(), process.cwd()));
  const queued = Date.now(); let said = 0; let failing = 0;
  try {
    for (;;) {
      try {
        // Playwright starts the launcher in a group of its own, so it outlives a script that was killed. Nobody wants its browser then.
        if (!lives(table, script, parent.start) || !lives(table, browser, mine.start)) { queue.leave(n); return LEAVE; }
        const turn = queue.claim(table, n);
        if (turn.started) {
          try { appendFileSync(f.waits, `${JSON.stringify({ script, browser, queuedAt: queued, startedAt: Date.now() })}\n`); } catch { /* it has its place all the same */ }
          return START;
        }
        // Playwright shows this only when the launch fails (or with DEBUG=pw:browser); `run` prints it for the script.
        if (Date.now() - said >= (o.remindMs ?? 60_000)) { said = Date.now(); const all = queue.tickets(table); console.error(`browser limit: ${waiting(table, all.find((t) => t.n === n)!, all)}`); }
        failing = 0;
      } catch (err) {
        failing ||= Date.now();
        if (Date.now() - failing > 10_000) throw err;
      }
      await pause(o.pollMs ?? 1000);
      try { table = processes(); } catch { /* this look is as old as the last */ }
    }
  } finally { queue.close(); }
}

/** How often a browser started without the limit, by the launchers' own notes. */
export function unlimited(root: string): { at: number; browser: number }[] {
  const { unlimited: file } = folder(root);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => { const [at, browser] = l.split(" ").map(Number); return { at: at! * 1000, browser: browser! }; });
}

/**
 * Speaks for the launchers of one run, whose own words Playwright keeps: each wait at once and every minute, and any
 * browser that started without the limit. Answers how to stop it, which has a last look.
 */
export function speak(root: string, run: number, say: (line: string) => void, o: { pollMs?: number; remindMs?: number } = {}): () => void {
  const said = new Map<number, number>(); let notes = unlimited(root).length; let broken = false;
  const look = () => {
    const all = unlimited(root);
    if (all.length > notes) say(`${all.length - notes} browser(s) on this Mac started WITHOUT the limit just now, because the queue could not be used. The limit did not hold`);
    notes = all.length;
    try {
      const queue = new BrowserQueue(root);
      try {
        const table = processes(); const tickets = queue.tickets(table);
        for (const t of tickets.filter((t) => t.run === run)) {
          const last = said.get(t.n);
          if (t.started_at !== null) { if (last) say(`${t.name} has its place after ${lasted(t.started_at - t.queued_at)}`); said.delete(t.n); }
          else if (!last || Date.now() - last >= (o.remindMs ?? 60_000)) { said.set(t.n, Date.now()); say(waiting(table, t, tickets)); }
        }
      } finally { queue.close(); }
      broken = false;
    } catch (err) { if (!broken) say(`the queue could not be read: ${(err as Error).message}`); broken = true; }
  };
  const timer = setInterval(look, o.pollMs ?? 2000);
  return () => { clearInterval(timer); look(); };
}

export function status(root: string): string {
  const table = processes(); const queue = new BrowserQueue(root);
  try {
    const all = queue.tickets(table); const open = holders(all); const lost = unlimited(root);
    const browsers = (h: Ticket) => all.filter((t) => t.started_at !== null && ownerOf(t) === ownerOf(h)).length;
    return [
      `${open.length} of ${PLACES} places taken, ${all.filter((t) => t.started_at !== null).length} browsers open, ${all.filter((t) => t.started_at === null).length} waiting`,
      ...open.map((h) => `  open     ${who(table, h)} (pid ${h.owner}), ${browsers(h)} browser(s), since ${clock(h.started_at!)} (${lasted(Date.now() - h.started_at!)})`),
      ...all.filter((t) => t.started_at === null).map((t) => `  waiting  ${t.name} (pid ${t.script}), since ${clock(t.queued_at)} (${lasted(Date.now() - t.queued_at)})`),
      ...(lost.length ? [`${lost.length} browser(s) started WITHOUT the limit, the last at ${clock(lost.at(-1)!.at)}`] : []),
    ].join("\n");
  } finally { queue.close(); }
}

// ---- Measuring ----

/** One look: scripts and browsers in the trial, its browsers that have no place, browsers outside it, and the cores all browsers use. */
export interface Sample { scripts: number; browsers: number; loose: number; outside: number; cores: number }

/** Counted from the processes, not from the queue, so a limit that does not hold is seen. `source` is the real browser folder. */
export function sample(table: Table, source: string, tickets: readonly Ticket[], runs: readonly Run[]): Sample {
  const ours = (p: Process | undefined) => p !== undefined && p.program.startsWith(`${source}/`) && !basename(p.program).startsWith("ffmpeg");
  const placed = new Map(tickets.filter((t) => t.started_at !== null).map((t) => [t.browser, t]));
  const out: Sample = { scripts: 0, browsers: 0, loose: 0, outside: 0, cores: 0 }; const scripts = new Set<number>();
  for (const p of table.values()) {
    if (!ours(p)) continue;
    out.cores += p.cpu / 100;
    // A browser's helpers are its children, except its crash handler, which belongs to nobody: only the browsers' own programs count.
    if (ours(table.get(p.ppid)) || !MAIN.some((m) => p.program.endsWith(`/${m}`))) continue;
    const ticket = placed.get(p.pid);
    if (!ticket && !lineage(table, p.pid).some((a) => runs.some((r) => r.pid === a.pid))) { out.outside++; continue; }
    out.browsers++; scripts.add(ticket?.owner ?? p.ppid);
    if (!ticket) out.loose++;
  }
  return { ...out, scripts: scripts.size };
}

export async function measure(root: string, source: string, seconds: number): Promise<string> {
  const from = Date.now(); const looks: Sample[] = []; let missed = 0;
  while (Date.now() - from < seconds * 1000) {
    try {
      const queue = new BrowserQueue(root);
      try { const table = processes(); looks.push(sample(table, source, queue.tickets(table), queue.runs(table))); } finally { queue.close(); }
    } catch { missed++; }
    await pause(1000);
  }
  const line = (what: string, of: (s: Sample) => number) => {
    const all = looks.map(of).sort((a, b) => a - b);
    return `${what}: median ${(all[all.length >> 1] ?? 0).toFixed(1)}, most ${(all.at(-1) ?? 0).toFixed(1)}, over ${PLACES} in ${Math.round((100 * all.filter((v) => v > PLACES).length) / (all.length || 1))}%`;
  };
  const { waits: file } = folder(root);
  const waits = (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []).map((l) => JSON.parse(l) as { queuedAt: number; startedAt: number })
    .filter((w) => w.startedAt >= from).map((w) => w.startedAt - w.queuedAt).sort((a, b) => a - b);
  return [
    `${looks.length} looks in ${lasted(Date.now() - from)}${missed ? `, ${missed} failed` : ""}`,
    line("scripts in the trial", (s) => s.scripts), line("browsers in the trial", (s) => s.browsers),
    line("browsers outside it", (s) => s.outside), line("cores of all browsers", (s) => s.cores),
    `browsers that got a place: ${waits.length}, waited median ${lasted(waits[waits.length >> 1] ?? 0)}, most ${lasted(waits.at(-1) ?? 0)}`,
    `started WITHOUT the limit: ${unlimited(root).filter((u) => u.at >= from - 1000).length} by the launchers' notes, at most ${Math.max(0, ...looks.map((s) => s.loose))} at once by the processes`,
  ].join("\n");
}
