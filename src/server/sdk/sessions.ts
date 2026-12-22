// The SDK backend's session records (sdk_sessions, migration 45) and clean-up by record. A record is written before anything
// is spawned, so a crash at any point leaves something to clean up by. On start the office reads every live record and every
// keeper folder: a keeper still running is reattached (step 5); a harness that lost its keeper is ended and its record `cut`
// (resumable); a folder with no record is an orphan and ended by its own keeper.json. Nothing is ever signalled unless it is
// verifiably the process recorded: its pid with the OS start time it had when recorded, and the keeper's folder in its command
// line or the harness's process group. Never by name.
//
// The raw harness session id (`session_id`) is kept here only, never served: the office's own `id` is the handle (`sdk:<id>`).

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { KEEPER_FILES, type KeeperRecord } from "../../keeper/protocol.ts";

export const SDK_HARNESSES = ["claude", "codex", "pi"] as const;
export type SdkHarness = (typeof SDK_HARNESSES)[number];

/** DESIGN of the SDK host §3.4. `cut`: its keeper or harness went while it was not ended; it resumes by id. */
export const SDK_STATES = ["starting", "idle", "working", "needs-you", "stopping", "cut", "error", "ended"] as const;
export type SdkState = (typeof SDK_STATES)[number];

export const SDK_SEATS = ["crew", "lead"] as const;
export type SdkSeat = (typeof SDK_SEATS)[number];

export interface SdkSessionRecord {
  id: string;
  harness: SdkHarness;
  /** The name it was started with (migration 46): part of its identity in the office, so it outlives a restart. */
  name: string | null;
  seat: SdkSeat;
  /** The harness's own session id, for resume. Never put in a response, a run, the world or a log line. */
  sessionId: string | null;
  agentId: string | null;
  teamId: string | null;
  cwd: string;
  worktree: string | null;
  model: string | null;
  effort: string | null;
  keeperPid: number | null;
  keeperStart: string | null;
  harnessPid: number | null;
  harnessPgid: number | null;
  harnessStart: string | null;
  state: SdkState;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  /** The project hooks it runs (migration 56, sdk/project-hooks.ts), or null when its project commits none. */
  hooks: HookSetRef | null;
  /** Times in a row the office told it to carry on a turn a restart cut, no turn of its ending since (migration 57). */
  carryOns: number;
}

/** A live record recovery found cut: what it was doing, and whether its harness ended on its own rather than by a signal. */
export interface CutAway {
  record: SdkSessionRecord;
  was: SdkState;
  /** Its harness exited by itself (a code, no signal): not what a reboot or a logout leaves. */
  ownEnd: boolean;
}

/** The set of project hooks a session runs: its fingerprint, kept from `commit` of the main checkout `project`. */
export interface HookSetRef {
  fingerprint: string;
  project: string;
  commit: string;
}

export interface OpenInput {
  harness: SdkHarness;
  name?: string | null;
  seat?: SdkSeat;
  sessionId: string | null;
  agentId?: string | null;
  teamId?: string | null;
  cwd: string;
  worktree?: string | null;
  model?: string | null;
  effort?: string | null;
}

/** What the office asks of the OS about a process. Injected, so tests never signal a process they did not start. */
export interface Processes {
  /** The OS start time (`ps -o lstart`), or null when the process is gone or cannot be read. */
  start(pid: number): string | null;
  pgid(pid: number): number | null;
  command(pid: number): string | null;
  /** `target` is a pid, or minus a process group id. */
  signal(target: number, sig: NodeJS.Signals): void;
}

function ps(pid: number, field: string): string | null {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  try {
    const out = execFileSync("ps", ["-ww", "-p", String(pid), "-o", `${field}=`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { LC_ALL: "C", PATH: "/bin:/usr/bin" }, timeout: 2000 }).trim();
    return out || null;
  } catch { return null; }
}

export const osProcesses: Processes = {
  start: (pid) => (ps(pid, "stat")?.startsWith("Z") ? null : ps(pid, "lstart")),
  pgid: (pid) => { const v = Number(ps(pid, "pgid")); return Number.isSafeInteger(v) && v > 1 ? v : null; },
  command: (pid) => ps(pid, "command"),
  signal: (target, sig) => { try { process.kill(target, sig); } catch { /* already gone */ } },
};

/** What recovery found for one record or folder. */
export interface Recovered {
  /** Live records whose keeper still runs: reattach to these. */
  running: SdkSessionRecord[];
  /** Live records whose keeper is gone: now `cut` (resumable), or `ended` when nothing ever ran. */
  cut: SdkSessionRecord[];
  /** The cut ones again, with what each was doing and how its harness ended. */
  away: CutAway[];
  ended: SdkSessionRecord[];
  /** Folders with a keeper.json and no live record, by folder id. */
  orphans: string[];
  /** What was signalled and what was refused (not verifiably the recorded process), as lines for the log. */
  signalled: string[];
  refused: string[];
}

/** 16 hex characters: short, so `<data>/sessions/<id>/keeper.sock` stays inside macOS's 104-byte socket path limit. */
const SAFE_ID = /^[0-9a-f]{16}$/;

export class SdkSessions {
  private db: DatabaseSync;
  private dir: string;
  private now: () => Date;
  private processes: Processes;

  /** `dir` is `<data>/sessions`. */
  constructor(db: DatabaseSync, dir: string, opts: { now?: () => Date; processes?: Processes } = {}) {
    this.db = db;
    this.dir = resolve(dir);
    this.now = opts.now ?? (() => new Date());
    this.processes = opts.processes ?? osProcesses;
  }

  folder(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error(`not a session id: ${id}`);
    return join(this.dir, id);
  }

  /** Where Pi keeps the session files of the sessions the office runs (`<data>/sessions/pi`, 0700): each is its resume token. */
  piFolder(): string {
    const folder = join(this.dir, "pi");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    return folder;
  }

  /** Where the project hooks the sessions run are kept (`<data>/sessions/hooks`, 0700), one folder per set's fingerprint. */
  hooksFolder(): string {
    const folder = join(this.dir, "hooks");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    return folder;
  }

  /** Writes the record (`starting`) and makes its folder (0700), before anything is spawned. */
  open(input: OpenInput): SdkSessionRecord {
    const id = randomBytes(8).toString("hex");
    const at = this.now().toISOString();
    this.db.prepare(`INSERT INTO sdk_sessions (id, harness, name, seat, session_id, agent_id, team_id, cwd, worktree, model, effort, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'starting', ?, ?)`).run(id, input.harness, input.name ?? null, input.seat ?? "crew", input.sessionId, input.agentId ?? null,
      input.teamId ?? null, input.cwd, input.worktree ?? null, input.model ?? null, input.effort ?? null, at, at);
    const folder = this.folder(id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    return this.get(id)!;
  }

  /** What the keeper wrote about itself and its harness (keeper.json), once it runs. */
  keeperStarted(id: string, k: Pick<KeeperRecord, "pid" | "start" | "harness">): void {
    this.db.prepare(`UPDATE sdk_sessions SET keeper_pid = ?, keeper_start = ?, harness_pid = ?, harness_pgid = ?, harness_start = ?, updated_at = ?
      WHERE id = ? AND state <> 'ended'`).run(k.pid, k.start, k.harness?.pid ?? null, k.harness?.pgid ?? null, k.harness?.start ?? null, this.now().toISOString(), id);
  }

  /** What a session was started as: its name, model and effort. */
  started(id: string, start: { name: string | null; model: string | null; effort: string | null }): void {
    this.db.prepare("UPDATE sdk_sessions SET name = ?, model = ?, effort = ?, updated_at = ? WHERE id = ? AND state <> 'ended'")
      .run(start.name, start.model, start.effort, this.now().toISOString(), id);
  }

  /** The effort a running session was changed to: its resume, a move and a restart at login start it at this one. */
  setEffort(id: string, effort: string): void {
    this.db.prepare("UPDATE sdk_sessions SET effort = ?, updated_at = ? WHERE id = ? AND state <> 'ended'").run(effort, this.now().toISOString(), id);
  }

  /** The model a running session was changed to: its resume, a move and a restart at login start it on this one. */
  setModel(id: string, model: string): void {
    this.db.prepare("UPDATE sdk_sessions SET model = ?, updated_at = ? WHERE id = ? AND state <> 'ended'").run(model, this.now().toISOString(), id);
  }

  /** The project hooks a session runs from now on: a start reads them again, a reattach keeps them. */
  hooksRun(id: string, hooks: HookSetRef | null): void {
    this.db.prepare("UPDATE sdk_sessions SET hooks = ?, updated_at = ? WHERE id = ? AND state <> 'ended'").run(hooks ? JSON.stringify(hooks) : null, this.now().toISOString(), id);
  }

  rename(id: string, name: string): void {
    this.db.prepare("UPDATE sdk_sessions SET name = ?, updated_at = ? WHERE id = ? AND state <> 'ended'").run(name, this.now().toISOString(), id);
  }

  /** The conversation the session holds, once its harness names it (Pi's session file): kept, so a restart resumes it. */
  named(id: string, sessionId: string): void {
    this.db.prepare("UPDATE sdk_sessions SET session_id = ?, updated_at = ? WHERE id = ? AND state <> 'ended'").run(sessionId, this.now().toISOString(), id);
  }

  setState(id: string, state: Exclude<SdkState, "ended">, error: string | null = null): void {
    // A turn that ends (busy to idle) clears the carry-on count; a start's first idle does not.
    this.db.prepare(`UPDATE sdk_sessions SET carry_ons = CASE WHEN ? = 'idle' AND state IN ('working', 'needs-you') THEN 0 ELSE carry_ons END,
      state = ?, error = ?, updated_at = ? WHERE id = ? AND state <> 'ended'`).run(state, state, error, this.now().toISOString(), id);
  }

  /** The office told it to carry on a turn a restart cut, `count` times in a row. */
  carriedOn(id: string, count: number): void {
    this.db.prepare("UPDATE sdk_sessions SET carry_ons = ?, updated_at = ? WHERE id = ?").run(count, this.now().toISOString(), id);
  }

  /** Final: the record stays (for resume and revive), as ended. */
  ended(id: string, error: string | null = null): void {
    const at = this.now().toISOString();
    this.db.prepare("UPDATE sdk_sessions SET state = 'ended', error = COALESCE(?, error), updated_at = ?, ended_at = ? WHERE id = ? AND state <> 'ended'").run(error, at, at, id);
  }

  get(id: string): SdkSessionRecord | null {
    const row = this.db.prepare("SELECT * FROM sdk_sessions WHERE id = ?").get(id);
    return row ? toRecord(row) : null;
  }

  /** Which session holds or last held each conversation, ended or not: `<harness>\0<session id>` to the newest record's id. */
  holders(): Map<string, string> {
    const rows = this.db.prepare("SELECT id, harness, session_id FROM sdk_sessions WHERE session_id IS NOT NULL ORDER BY created_at, rowid").all();
    return new Map(rows.map((r) => [`${r.harness}\0${r.session_id}`, String(r.id)]));
  }

  /** The latest session the office ran for `agentId`, ended or not. */
  lastFor(agentId: string): SdkSessionRecord | null {
    const row = this.db.prepare("SELECT * FROM sdk_sessions WHERE agent_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(agentId);
    return row ? toRecord(row) : null;
  }

  live(): SdkSessionRecord[] {
    return this.db.prepare("SELECT * FROM sdk_sessions WHERE state <> 'ended' ORDER BY created_at, id").all().map(toRecord);
  }

  /** The keeper.json in a session folder, or null when there is none or it cannot be read. */
  keeperRecord(id: string): KeeperRecord | null {
    try { return JSON.parse(readFileSync(join(this.folder(id), KEEPER_FILES.record), "utf8")) as KeeperRecord; } catch { return null; }
  }

  /** Whether the keeper keeper.json names still runs: the same pid, OS start time and folder. */
  keeperRunning(id: string, k: KeeperRecord | null = this.keeperRecord(id)): boolean {
    if (!k || k.exit || !k.start) return false;
    if (this.processes.start(k.pid) !== k.start) return false;
    // The folder as a whole argument: `--dir <folder>` and nothing longer (another folder sharing the prefix is not this one).
    return !!` ${this.processes.command(k.pid) ?? ""} `.includes(` --dir ${this.folder(id)} `);
  }

  /** Whether nothing of the session runs, by its keeper.json: neither its keeper nor its harness. */
  quiet(id: string, k: KeeperRecord | null = this.keeperRecord(id)): boolean {
    return !this.keeperRunning(id, k) && !this.harnessRunning(k);
  }

  private harnessRunning(k: KeeperRecord | null): boolean {
    const h = k?.harness;
    if (!h?.start) return false;
    return this.processes.start(h.pid) === h.start && this.processes.pgid(h.pid) === h.pgid;
  }

  /**
   * Ends what of a session still runs, by its keeper.json: the keeper (which ends its harness with a grace) when it is verifiably
   * that keeper, else the harness's process group when its leader is verifiably that harness. A pid that cannot be verified is
   * never signalled; it is said so instead.
   */
  endByRecord(id: string, k: KeeperRecord | null = this.keeperRecord(id), out: Pick<Recovered, "signalled" | "refused"> = { signalled: [], refused: [] }): Pick<Recovered, "signalled" | "refused"> {
    if (!k) return out;
    if (this.keeperRunning(id, k)) {
      this.processes.signal(k.pid, "SIGTERM");
      out.signalled.push(`session ${id}: keeper ${k.pid}`);
      return out;
    }
    if (!k.exit && this.processes.start(k.pid)) out.refused.push(`session ${id}: pid ${k.pid} is not the keeper it recorded`);
    const h = k.harness;
    if (!h) return out;
    if (this.harnessRunning(k)) {
      this.processes.signal(-h.pgid, "SIGTERM");
      out.signalled.push(`session ${id}: harness group ${h.pgid}`);
    } else if (this.processes.start(h.pid) && !k.exit) out.refused.push(`session ${id}: pid ${h.pid} is not the harness it recorded`);
    return out;
  }

  /** On office start: what each live record's keeper is doing, and every keeper folder no live record owns. */
  recover(): Recovered {
    const found: Recovered = { running: [], cut: [], away: [], ended: [], orphans: [], signalled: [], refused: [] };
    const live = new Set<string>();
    for (const r of this.live()) {
      live.add(r.id);
      const k = this.keeperRecord(r.id) ?? fromRow(r);
      if (this.keeperRunning(r.id, k)) {
        if (k && r.keeperPid !== k.pid) this.keeperStarted(r.id, k);
        found.running.push(this.get(r.id)!);
        continue;
      }
      this.endByRecord(r.id, k, found);
      if (k?.harness || r.harnessPid) {
        this.setState(r.id, "cut", k?.exit ? `ended while the office was away (${describeExit(k.exit)})` : "its keeper went while the office was away");
        const record = this.get(r.id)!;
        found.cut.push(record);
        found.away.push({ record, was: r.state, ownEnd: !!k?.exit && k.exit.signal === null && k.exit.reason !== "signal" });
      } else {
        this.ended(r.id, "never started");
        found.ended.push(this.get(r.id)!);
      }
    }
    for (const id of this.folders()) {
      if (live.has(id)) continue;
      const k = this.keeperRecord(id);
      if (!k || k.exit) continue;
      found.orphans.push(id);
      this.endByRecord(id, k, found);
    }
    return found;
  }

  private folders(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true }).filter((e) => e.isDirectory() && SAFE_ID.test(e.name)).map((e) => e.name);
  }
}

/** The pids a record holds, when its folder's keeper.json is gone. */
function fromRow(r: SdkSessionRecord): KeeperRecord | null {
  if (r.keeperPid === null) return null;
  return {
    v: 1, keeper: "", token: "", pid: r.keeperPid, pgid: r.keeperPid, start: r.keeperStart, socket: "",
    harness: r.harnessPid !== null && r.harnessPgid !== null ? { pid: r.harnessPid, pgid: r.harnessPgid, start: r.harnessStart, command: "" } : null, exit: null,
  };
}

function describeExit(e: NonNullable<KeeperRecord["exit"]>): string {
  return e.signal ? `signal ${e.signal}` : e.code !== null ? `exit ${e.code}` : e.reason ?? "unknown";
}

function toRecord(row: Record<string, unknown>): SdkSessionRecord {
  const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    id: String(row.id), harness: String(row.harness) as SdkHarness, name: str(row.name), seat: row.seat === "lead" ? "lead" : "crew", sessionId: str(row.session_id), agentId: str(row.agent_id), teamId: str(row.team_id),
    cwd: String(row.cwd), worktree: str(row.worktree), model: str(row.model), effort: str(row.effort),
    keeperPid: num(row.keeper_pid), keeperStart: str(row.keeper_start), harnessPid: num(row.harness_pid), harnessPgid: num(row.harness_pgid), harnessStart: str(row.harness_start),
    state: String(row.state) as SdkState, error: str(row.error), createdAt: String(row.created_at), updatedAt: String(row.updated_at), endedAt: str(row.ended_at),
    hooks: hookRef(row.hooks), carryOns: Number(row.carry_ons ?? 0),
  };
}

function hookRef(value: unknown): HookSetRef | null {
  if (typeof value !== "string") return null;
  try {
    const ref = JSON.parse(value) as Partial<HookSetRef>;
    return typeof ref.fingerprint === "string" && /^[0-9a-f]{64}$/.test(ref.fingerprint) && typeof ref.project === "string" && typeof ref.commit === "string"
      ? { fingerprint: ref.fingerprint, project: ref.project, commit: ref.commit } : null;
  } catch { return null; }
}
