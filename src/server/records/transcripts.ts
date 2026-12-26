// The office's own byte copy of every Claude session transcript it knows about (founder decision 8, 2026-12-16: "the
// office keeps its own byte copy of every session's transcript, until you purge it").
//
// Claude Code deletes its transcripts after `cleanupPeriodDays` (30 by default), so a finished project could never be
// resumed once that passed. This store copies the client's file into the data directory at every boundary the office
// sees: a turn's end and a session's end (Claude's hooks), a running session (herdr's or the office's own) leaving presence, and a 10-minute tick.
// The copy is the client's file, byte for byte: each pass appends only what the client added since, after checking the
// copy is still a prefix of the client's file. A file that no longer extends the copy (rewritten, or another session
// under the same id) is never spliced in and never truncates it: the pass says so in the sidecar, leaves that copy as it
// was and starts the next generation, `<id>.<n>.jsonl`, from the file as it is now.
//
// The subagent files Claude writes beside a session (`<id>/subagents/agent-<agent>.jsonl` and its `.meta.json`) are copied
// in the same pass into `<id>/subagents/` beside the copy, the same way (founder decision subagent-copies, 2026-12-20:
// "Copy them too"), so the run records keep a helper's tokens and time once Claude has swept its file.
//
// Beside each copy sits `<id>.served.jsonl`, the sidecar for what the transcript cannot carry: where the copy came
// from and when it stopped following its source. An SDK session adds what it was served (prompt, instructions, tools).
//
// Nothing here deletes a copy but `purge`, which only an explicit request reaches (`POST /api/transcripts/purge`, the
// founder's Purge in Settings). The raw session id and both paths are the office's own: they live in `transcript_copies`
// (which names no agent) and on disk, and no route serves them. What the office shows of its copies (`holdings`) names
// each session by its `sessionKey` hash, with its agent's name, its folder's last part and its size on disk.
//
// Adapted from infinitary's SessionRecordStore (src/core/storage/sessionRecordStore.ts, `mirror`, `stamp`, sidecar)
// and its transcript lookup (src/core/claude/claudeTranscript.ts, `encodeClaudeProjectDir`, `locateClaudeTranscript`),
// commit 97945c37, MIT © 2026 Infinitary Labs, Inc. (THIRD_PARTY_NOTICES.md). The copy is asynchronous here: a first
// copy of a long session is tens of megabytes, and no office timer or request waits on a disk read that size.

import type { DatabaseSync } from "node:sqlite";
import { chmod, copyFile, mkdir, open, readdir, readFile, rename, rm, stat, appendFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Harness, TranscriptHolding, TranscriptHoldings, TranscriptPurgeResult } from "../../shared/types.ts";
import { sessionKey } from "../db.ts";
import { InboxError } from "../errors.ts";
import { boolean, list, nonempty, object, optional } from "../../shared/agent-protocol.ts";

/**
 * `POST /api/transcripts/purge`: the sessions to purge by `TranscriptHolding.key`, or `all`; and `forgo`, the finished
 * projects (by team id) the founder was told can then no longer resume their conversation.
 */
export const purgeSchema = object({ keys: optional(list(nonempty)), all: optional(boolean), forgo: optional(list(nonempty)) });

/** Where Claude Code keeps its sessions: `<config>/projects/<encoded cwd>/<id>.jsonl`. */
export function claudeProjectsDir(): string {
  return join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
}

/** Claude Code's folder name for a working folder: every character but letters, digits and `-` becomes `-`. */
export function encodeClaudeProjectDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9-]/g, "-");
}

/** A session id is a file name here, so only the client's own id shape is accepted. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
export const isSessionId = (id: string): boolean => SESSION_ID.test(id) && id.length <= 128;

/** The harnesses whose transcripts are copied. Codex rollouts and Pi session files follow with their drivers. */
export type CopiedHarness = Extract<Harness, "claude">;
const COPIED: ReadonlySet<string> = new Set<CopiedHarness>(["claude"]);

/** How much of the copy's tail a pass compares before it extends it. */
const PREFIX_CHECK_BYTES = 4096;
/** A pass appends at most this much at a time, so a first copy never holds a whole transcript in memory. */
const CHUNK_BYTES = 4 * 1024 * 1024;
/** How often every known session is copied again, whatever the hooks said. */
export const TICK_MS = 10 * 60 * 1000;

/** The subagent files copied beside a session: Claude's `agent-<agent id>.jsonl` and its `.meta.json`, nothing else. */
const SUBAGENT_FILE = /^agent-[A-Za-z0-9_-]{1,128}\.(?:jsonl|meta\.json)$/;
/** A subagent's meta is a line of JSON; anything bigger is not one. */
const META_MAX_BYTES = 64 * 1024;

export type CopyOutcome =
  /** The copy now holds the client's file up to this many bytes. */
  | { kind: "copied"; bytes: number }
  /** The client has no file for the session (yet, or any more); the copy is untouched. */
  | { kind: "no-source" }
  /** The client's file no longer extends the copy; the copy is left as it was. */
  | { kind: "diverged"; bytes: number }
  /**
   * The client's file no longer extended the copy (rewritten, or shorter): that copy is kept as it was, and a new one,
   * `generation`, was started from the file as it is now and holds `bytes` of it.
   */
  | { kind: "rewritten"; bytes: number; generation: number; previous: number };

/** One line of a copy's `<id>.served.jsonl`. */
export type SidecarRecord =
  /** Where the copy is taken from: written when the office first finds the client's file, and when it moves. */
  | { kind: "source"; at: string; harness: CopiedHarness; cwd: string | null; source: string }
  /**
   * The client's file stopped extending the copy at `bytes` (it had `available`); nothing after that was copied into it.
   * `generation` is the new copy started from the file as it is now, when one was (`TranscriptCopy.generation`).
   */
  | { kind: "diverged"; at: string; bytes: number; available: number; generation?: number }
  /** What an office-driven session was served, by digest (SDK sessions). */
  | { kind: "served"; at: string; prompt_sha?: string; instructions_sha?: string; tools_sha?: string; brief_sha?: string };

/** A session the office knows, as a caller names it. */
export interface KnownSession {
  harness: Harness;
  sessionId: string;
  cwd?: string | null;
  /** The client's file, when the caller was told it (Claude's hook input `transcript_path`). */
  source?: string | null;
}

/** Whom a sweep copies (`Transcripts.sweep`). */
export interface KnownSessions {
  /** Running now, in herdr or the office: one that leaves this list is copied at once. */
  live: KnownSession[];
  others: KnownSession[];
  /** Over, and maybe never copied: taken in only while Claude still has the file, so one that never wrote any gets no empty copy. */
  ended?: KnownSession[];
}

/** One copy as the office keeps it: never served (the raw id and paths stay in the office). */
export interface TranscriptCopy {
  harness: CopiedHarness;
  sessionId: string;
  cwd: string | null;
  source: string | null;
  /** Where the copy is, whether or not anything has been copied yet. */
  path: string;
  bytes: number;
  state: "pending" | "copied" | "no-source" | "diverged" | "purged";
  /** Which copy is current: 1 at first, one more each time the client's file was rewritten. Earlier ones are kept. */
  generation: number;
  firstSeenAt: string;
  copiedAt: string | null;
}

export interface TranscriptsDeps {
  db: DatabaseSync;
  /** `<data>/transcripts`; each harness has its folder in it. */
  dir: string;
  /** Claude Code's projects folder (claudeProjectsDir); tests give a fake one in a temp HOME. */
  claudeProjects?: string;
  now?: () => Date;
  log?: (line: string) => void;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (v == null ? null : String(v));

export class Transcripts {
  readonly dir: string;
  readonly claudeProjects: string;
  private db: DatabaseSync;
  private now: () => Date;
  private log: (line: string) => void;
  /** Each session's pass or purge in progress, one at a time: two passes never append the same bytes, and none writes during a purge. */
  private passes = new Map<string, Promise<unknown>>();
  /** Each sidecar's pending append (or its purge), in call order. */
  private tails = new Map<string, Promise<void>>();
  /** What `seen` last wrote per session, so a hook that says nothing new writes nothing. */
  private known = new Map<string, string>();
  /** Claude sessions live in herdr or the office at the last sweep: one that leaves is copied (its exit). */
  private live = new Set<string>();
  private lastTick = -Infinity;
  private sweeping: Promise<void> | null = null;

  constructor(deps: TranscriptsDeps) {
    this.db = deps.db;
    this.dir = deps.dir;
    this.claudeProjects = deps.claudeProjects ?? claudeProjectsDir();
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? ((line) => console.error(line));
  }

  /**
   * Where a session's copy is (or will be): `<id>.jsonl`, or `<id>.<generation>.jsonl` for a copy started after the
   * client's file was rewritten. Without `generation`, the current one.
   */
  copyPath(harness: CopiedHarness, sessionId: string, generation?: number): string {
    if (!isSessionId(sessionId)) throw new Error("not a session id");
    const n = generation ?? Number(this.row(harness, sessionId)?.generation ?? 1);
    return join(this.dir, harness, n > 1 ? `${sessionId}.${n}.jsonl` : `${sessionId}.jsonl`);
  }

  /** One per session, whatever the generation. */
  sidecarPath(harness: CopiedHarness, sessionId: string): string {
    return this.copyPath(harness, sessionId, 1).replace(/\.jsonl$/, ".served.jsonl");
  }

  /**
   * The office learned of a session: a hook, a herdr pane, a desktop hello, a task. Records it once (and its client file
   * when told one), so the tick copies it from now on. Cheap, and a no-op when nothing new is said.
   */
  seen(session: KnownSession): void {
    if (!COPIED.has(session.harness) || !isSessionId(session.sessionId)) return;
    const harness = session.harness as CopiedHarness;
    const source = session.source && this.acceptsSource(session.sessionId, session.source) ? session.source : null;
    const cwd = session.cwd ?? null;
    const key = `${harness}\0${session.sessionId}`;
    const said = `${cwd}\0${source}`;
    if (this.known.get(key) === said) return;
    this.known.set(key, said);
    const row = this.row(harness, session.sessionId);
    if (!row) {
      this.db.prepare(`INSERT INTO transcript_copies (harness, session_id, cwd, source, bytes, state, first_seen_at)
        VALUES (?, ?, ?, ?, 0, 'pending', ?)`).run(harness, session.sessionId, cwd, source, this.now().toISOString());
      return;
    }
    if (row.state === "purged") return;
    if ((cwd && cwd !== row.cwd) || (source && source !== row.source)) {
      this.db.prepare("UPDATE transcript_copies SET cwd = COALESCE(?, cwd), source = COALESCE(?, source) WHERE harness = ? AND session_id = ?")
        .run(cwd, source, harness, session.sessionId);
    }
  }

  /**
   * Brings a session's copy up to the client's file. One pass per session at a time; a call while one runs waits for it
   * and then runs its own, so what the client wrote meanwhile is copied too.
   */
  copy(harness: Harness, sessionId: string): Promise<CopyOutcome> {
    if (!COPIED.has(harness) || !isSessionId(sessionId)) return Promise.resolve({ kind: "no-source" });
    return this.inTurn(harness, sessionId, () => this.pass(harness as CopiedHarness, sessionId));
  }

  /** Runs `work` once the session's passes and purges asked for before it are done. */
  private inTurn<T>(harness: Harness, sessionId: string, work: () => Promise<T>): Promise<T> {
    const key = `${harness}\0${sessionId}`;
    const turn = (this.passes.get(key) ?? Promise.resolve()).catch(() => null).then(work);
    this.passes.set(key, turn);
    void turn.finally(() => { if (this.passes.get(key) === turn) this.passes.delete(key); }).catch(() => {});
    return turn;
  }

  /**
   * The sweep's part (every 30 s, not awaited by the sweep): running sessions are recorded, one that left since the
   * last sweep is copied (its exit), one that is over is taken in if Claude still has its file, and every TICK_MS every known session is copied. One sweep runs at a time.
   */
  sweep(known: () => KnownSessions): Promise<void> {
    if (this.sweeping) return this.sweeping;
    this.sweeping = this.runSweep(known).finally(() => { this.sweeping = null; });
    return this.sweeping;
  }

  private async runSweep(known: () => KnownSessions): Promise<void> {
    const { live, others, ended = [] } = known();
    for (const s of [...live, ...others]) this.seen(s);
    for (const s of ended) {
      if (!COPIED.has(s.harness) || !isSessionId(s.sessionId) || this.row(s.harness as CopiedHarness, s.sessionId)) continue;
      const source = await this.locate(s.sessionId, s.cwd ?? null);
      if (source) this.seen({ ...s, source });
    }
    const now = new Set(live.filter((s) => COPIED.has(s.harness) && isSessionId(s.sessionId)).map((s) => `${s.harness}\0${s.sessionId}`));
    const left = [...this.live].filter((k) => !now.has(k));
    this.live = now;
    for (const key of left) {
      const [harness, id] = key.split("\0") as [CopiedHarness, string];
      await this.copy(harness, id);
    }
    if (this.now().getTime() - this.lastTick < TICK_MS) return;
    this.lastTick = this.now().getTime();
    await this.copyAll();
  }

  /** Copies every known session that is not purged. Sessions whose client file is unknown are looked for once per call. */
  async copyAll(): Promise<void> {
    const rows = this.db.prepare("SELECT harness, session_id FROM transcript_copies WHERE state != 'purged' ORDER BY first_seen_at").all() as Row[];
    for (const r of rows) await this.copy(String(r.harness) as CopiedHarness, String(r.session_id));
  }

  /** Every copy the office keeps (for finish records and revive; never served). */
  list(): TranscriptCopy[] {
    return (this.db.prepare("SELECT * FROM transcript_copies ORDER BY first_seen_at").all() as Row[]).map((r) => this.toCopy(r));
  }

  get(harness: Harness, sessionId: string): TranscriptCopy | null {
    if (!COPIED.has(harness) || !isSessionId(sessionId)) return null;
    const row = this.row(harness as CopiedHarness, sessionId);
    return row ? this.toCopy(row) : null;
  }

  /**
   * `GET /api/transcripts`: every copy the office holds (not purged), biggest first, as anyone may see it: the session by
   * its `sessionKey` hash, the agent it was (by the office's session record, else a finished project's, else the session the office ran), the last part
   * of its folder, the finished projects that would resume from it, and its size on disk with every generation and its
   * sidecar. Only stat calls; never a raw id or a path.
   */
  async holdings(): Promise<TranscriptHoldings> {
    const rows = this.db.prepare("SELECT * FROM transcript_copies WHERE state != 'purged'").all() as Row[];
    const agents = new Map((this.db.prepare("SELECT s.session_key AS k, a.name AS name FROM world_agent_sessions s JOIN world_agents a ON a.id = s.agent_id").all() as Row[]).map((r) => [String(r.k), String(r.name)]));
    const finished = this.db.prepare("SELECT f.name AS name, p.name AS project, p.team_id AS team_id FROM finished_sessions f JOIN finished_projects p ON p.team_id = f.team_id WHERE f.harness = ? AND f.resume_token = ? ORDER BY p.finished_at DESC");
    // An agent's earlier session is known only by the office's own record of running it.
    const ran = this.db.prepare("SELECT name FROM sdk_sessions WHERE harness = ? AND session_id = ? AND name IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1");
    const sessions: TranscriptHolding[] = [];
    for (const r of rows) {
      const copy = this.toCopy(r);
      const key = sessionKey(copy.harness, copy.sessionId);
      const kept = finished.all(copy.harness, copy.sessionId) as Row[];
      sessions.push({
        key, harness: copy.harness,
        agent: agents.get(key) ?? (kept[0] ? String(kept[0].name) : null) ?? str((ran.get(copy.harness, copy.sessionId) as Row | undefined)?.name),
        folder: copy.cwd ? basename(copy.cwd) : null,
        projects: [...new Map(kept.map((k) => [String(k.team_id), { teamId: String(k.team_id), name: String(k.project) }])).values()],
        bytes: await this.onDisk(copy), generations: copy.generation,
        firstSeenAt: copy.firstSeenAt, copiedAt: copy.copiedAt,
      });
    }
    sessions.sort((a, b) => b.bytes - a.bytes || a.firstSeenAt.localeCompare(b.firstSeenAt));
    return { count: sessions.length, bytes: sessions.reduce((n, h) => n + h.bytes, 0), sessions };
  }

  /**
   * `POST /api/transcripts/purge`: purges the copies named by `TranscriptHolding.key`, or every one. Each is deleted with
   * its earlier generations, sidecar and subagent copies and never copied again. A copy a finished project's record
   * points at is purged only when the request names that project in `forgo`, which the founder's confirm said can then
   * no longer resume its conversation; otherwise nothing is purged (409 `purge_strands_finished`, naming them). 404 when no key names a
   * copy the office holds.
   */
  async purgeHoldings(request: { keys?: string[]; all?: boolean; forgo?: string[] }): Promise<TranscriptPurgeResult> {
    if (!request.all && !request.keys?.length) throw new InboxError(400, "name the copies to purge, or all", "purge_nothing_named");
    const wanted = new Set(request.keys ?? []);
    const rows = (this.db.prepare("SELECT * FROM transcript_copies WHERE state != 'purged'").all() as Row[]).map((r) => this.toCopy(r))
      .filter((c) => request.all || wanted.has(sessionKey(c.harness, c.sessionId)));
    if (!rows.length && !request.all) throw new InboxError(404, "the office holds no copy by that name (purged already?)", "purge_not_found");
    const forgo = new Set(request.forgo ?? []);
    const pointing = this.db.prepare("SELECT DISTINCT p.team_id AS team_id, p.name AS name FROM finished_sessions f JOIN finished_projects p ON p.team_id = f.team_id WHERE f.harness = ? AND f.resume_token = ?");
    const stranded = new Map<string, string>();
    for (const c of rows) for (const r of pointing.all(c.harness, c.sessionId) as Row[]) if (!forgo.has(String(r.team_id))) stranded.set(String(r.team_id), String(r.name));
    if (stranded.size) {
      throw new InboxError(409, `nothing purged: ${[...stranded.values()].join(", ")} would no longer be able to resume ${stranded.size === 1 ? "its" : "their"} conversation; purge again saying so`, "purge_strands_finished");
    }
    let bytes = 0;
    for (const c of rows) bytes += await this.remove(c.harness, c.sessionId);
    if (rows.length) this.log(`transcripts: purged ${rows.length} ${rows.length === 1 ? "copy" : "copies"} (${bytes} bytes) on request`);
    return { purged: rows.length, bytes };
  }

  /** A copy's size on disk: every generation and the sidecar. */
  private async onDisk(copy: TranscriptCopy): Promise<number> {
    let n = await sizeOf(this.sidecarPath(copy.harness, copy.sessionId));
    for (let g = 1; g <= copy.generation; g++) n += await sizeOf(this.copyPath(copy.harness, copy.sessionId, g));
    const helpers = this.subagentsPath(copy.harness, copy.sessionId);
    for (const name of await readdir(helpers).catch(() => [] as string[])) n += await sizeOf(join(helpers, name));
    return n;
  }

  /** The sidecar's records, oldest first; a torn line (a crash mid-append) is skipped. */
  async sidecar(harness: CopiedHarness, sessionId: string): Promise<SidecarRecord[]> {
    await this.flushed();
    let text = "";
    try {
      const file = await open(this.sidecarPath(harness, sessionId), "r");
      try { text = await file.readFile("utf8"); } finally { await file.close(); }
    } catch { return []; }
    return text.split("\n").flatMap((line) => {
      if (!line.trim()) return [];
      try { return [JSON.parse(line) as SidecarRecord]; } catch { return []; }
    });
  }

  /** Appends one record to a session's sidecar; nothing once the session is purged. */
  stamp(harness: CopiedHarness, sessionId: string, record: SidecarRecord): Promise<void> {
    const path = this.sidecarPath(harness, sessionId);
    return this.behind(path, async () => {
      if (this.row(harness, sessionId)?.state === "purged") return;
      await this.folder(harness);
      await appendFile(path, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    });
  }

  /** Runs `work` once everything asked of that sidecar before it is done. */
  private behind<T>(path: string, work: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(path) ?? Promise.resolve()).then(work);
    // A failed write fails its own caller; the next one still runs.
    this.tails.set(path, next.then(() => {}, () => {}));
    return next;
  }

  async flushed(): Promise<void> {
    await Promise.all([...this.passes.values()].map((p) => p.catch(() => null)));
    await Promise.all([...this.tails.values()]);
  }

  /**
   * Deletes a session's copy and sidecar, and keeps it from being copied again. The only code that deletes a copy: it is
   * reached by an explicit request, never by a sweep, a finish or a revive.
   */
  async purge(harness: CopiedHarness, sessionId: string): Promise<boolean> {
    if (!this.row(harness, sessionId)) return false;
    await this.remove(harness, sessionId);
    return true;
  }

  /**
   * The purge itself, and the bytes it freed. It takes its turn behind every pass and sidecar record already started, and
   * marks the session purged before the next of either runs: what was under way is deleted too, and nothing is written after.
   */
  private remove(harness: CopiedHarness, sessionId: string): Promise<number> {
    return this.inTurn(harness, sessionId, () => this.behind(this.sidecarPath(harness, sessionId), async () => {
      const copy = this.toCopy(this.row(harness, sessionId)!);
      const bytes = await this.onDisk(copy);
      for (let n = copy.generation; n >= 1; n--) await rm(this.copyPath(harness, sessionId, n), { force: true });
      await rm(this.sidecarPath(harness, sessionId), { force: true });
      await rm(dirname(this.subagentsPath(harness, sessionId)), { recursive: true, force: true });
      this.db.prepare("UPDATE transcript_copies SET state = 'purged', bytes = 0 WHERE harness = ? AND session_id = ?").run(harness, sessionId);
      return bytes;
    }));
  }

  /**
   * Puts a session's transcript where Claude looks for it from `cwd` (`<projects>/<encoded cwd>/<id>.jsonl`), so `claude
   * --resume <id>` there brings the exact conversation back (sdk-host DESIGN §12.4, route B, proven live). Claude's own
   * file, wherever it is, is used first, else the office's copy, which is only ever read: Claude appends to the file it
   * resumes, so the copy itself is never handed to it. Written whole under a temporary name and renamed, mode 0600.
   * `projects` is the folder the resuming claude reads: an SDK session's (its own HOME) may not be the office's.
   */
  async restore(sessionId: string, cwd: string, projects: string = this.claudeProjects): Promise<"present" | "restored" | "missing"> {
    if (!isSessionId(sessionId)) return "missing";
    const folder = join(projects, encodeClaudeProjectDir(cwd));
    const target = join(folder, `${sessionId}.jsonl`);
    if (await exists(target)) return "present";
    const theirs = await this.locate(sessionId, null);
    const ours = this.get("claude", sessionId);
    const from = theirs ?? (ours && ours.bytes > 0 && ours.state !== "purged" && (await exists(ours.path)) ? ours.path : null);
    if (!from) return "missing";
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const temporary = `${target}.restoring-${process.pid}`;
    await copyFile(from, temporary);
    await chmod(temporary, 0o600);
    await rename(temporary, target);
    this.seen({ harness: "claude", sessionId, cwd, source: target });
    return "restored";
  }

  /** Whether `restore` could bring the session back now: Claude still has it, or the office has a copy. */
  async restorable(sessionId: string): Promise<boolean> {
    if (!isSessionId(sessionId)) return false;
    // The cheap answers first: the office's copy, then where Claude's file was last seen; walking every project folder last.
    const ours = this.get("claude", sessionId);
    if (ours && ours.bytes > 0 && ours.state !== "purged" && (await exists(ours.path))) return true;
    if (ours?.source && (await exists(ours.source))) return true;
    return (await this.locate(sessionId, ours?.cwd ?? null)) !== null;
  }

  // ── one pass ────────────────────────────────────────────────────────────────────────────────────────────────────

  private async pass(harness: CopiedHarness, sessionId: string): Promise<CopyOutcome> {
    if (!this.row(harness, sessionId)) this.seen({ harness, sessionId });
    const row = this.row(harness, sessionId);
    if (!row || row.state === "purged") return { kind: "no-source" };
    let source = str(row?.source);
    if (!source || !(await exists(source))) {
      const found = await this.locate(sessionId, str(row?.cwd));
      if (found && found !== source) {
        source = found;
        this.db.prepare("UPDATE transcript_copies SET source = ? WHERE harness = ? AND session_id = ?").run(found, harness, sessionId);
      }
    }
    let outcome: CopyOutcome = source ? await this.mirror(harness, sessionId, source) : { kind: "no-source" };
    if (outcome.kind === "diverged" && source) {
      // Never spliced and never truncated: the copy stays as it was, and the file as it is now starts the next one.
      const generation = Number(row.generation ?? 1) + 1;
      await rm(this.copyPath(harness, sessionId, generation), { force: true }); // a part left by a pass that stopped
      this.db.prepare("UPDATE transcript_copies SET generation = ?, bytes = 0 WHERE harness = ? AND session_id = ?").run(generation, harness, sessionId);
      const next = await this.mirror(harness, sessionId, source);
      outcome = next.kind === "copied" ? { kind: "rewritten", bytes: next.bytes, generation, previous: outcome.bytes } : next;
    }
    await this.record(harness, sessionId, outcome, source, str(row?.cwd), row);
    if (source) await this.helpers(harness, sessionId, source).catch((err: Error) => this.log(`transcripts: a session's subagent files could not be copied: ${err.message}`));
    return outcome;
  }

  /**
   * Where a session's subagent copies are: `<copies>/claude/<id>/subagents`, Claude's own layout beside its file, so the
   * run records read a kept copy as they read Claude's (founder decision subagent-copies, 2026-12-20: "Copy them too").
   */
  subagentsPath(harness: CopiedHarness, sessionId: string): string {
    if (!isSessionId(sessionId)) throw new Error("not a session id");
    return join(this.dir, harness, sessionId, "subagents");
  }

  /**
   * Copies the subagent files Claude writes beside a session's file (`<id>/subagents/agent-<agent>.jsonl` and its
   * `.meta.json`): a transcript mirrored as the session's is (one that no longer extends its copy is kept as it was, never
   * spliced), a meta written whole when it differs. Nothing else in that folder is copied. Claude's folder gone, or never
   * made, leaves the copies as they are.
   */
  private async helpers(harness: CopiedHarness, sessionId: string, source: string): Promise<void> {
    const from = join(dirname(source), sessionId, "subagents");
    let names: string[];
    try { names = await readdir(from); } catch { return; }
    const to = this.subagentsPath(harness, sessionId);
    const folder = async () => { await this.folder(harness); await mkdir(to, { recursive: true, mode: 0o700 }); };
    for (const name of names.filter((n) => SUBAGENT_FILE.test(n)).sort()) {
      const theirs = join(from, name), ours = join(to, name);
      if (name.endsWith(".jsonl")) {
        const outcome = await this.mirrorFile(theirs, ours, folder);
        if (outcome.kind === "diverged") this.log(`transcripts: a subagent file of a ${harness} session no longer extends the office's copy; the copy is kept as it was`);
        continue;
      }
      let text: Buffer;
      try { text = await readFile(theirs); } catch { continue; }
      if (text.length > META_MAX_BYTES) continue;
      const kept = await readFile(ours).catch(() => null);
      if (kept?.equals(text)) continue;
      await folder();
      const temporary = `${ours}.writing-${process.pid}`;
      await writeFile(temporary, text, { mode: 0o600 });
      await rename(temporary, ours);
    }
  }

  /** infinitary's mirror: append what the client added since the last pass, after checking the copy is its prefix. */
  private mirror(harness: CopiedHarness, sessionId: string, source: string): Promise<CopyOutcome> {
    return this.mirrorFile(source, this.copyPath(harness, sessionId), () => this.folder(harness));
  }

  private async mirrorFile(source: string, target: string, folder: () => Promise<void>): Promise<CopyOutcome> {
    let available: number;
    try { available = (await stat(source)).size; } catch { return { kind: "no-source" }; }
    const copied = await sizeOf(target);
    if (available < copied) return { kind: "diverged", bytes: copied };
    const from = await open(source, "r");
    try {
      if (copied > 0) {
        const span = Math.min(copied, PREFIX_CHECK_BYTES);
        const theirs = await readAt(from, copied - span, span);
        const to = await open(target, "r");
        let ours: Buffer;
        try { ours = await readAt(to, copied - span, span); } finally { await to.close(); }
        if (!theirs.equals(ours)) return { kind: "diverged", bytes: copied };
      }
      if (available === copied) return { kind: "copied", bytes: copied };
      await folder();
      const out = await open(target, "a", 0o600);
      try {
        for (let at = copied; at < available; ) {
          const chunk = await readAt(from, at, Math.min(CHUNK_BYTES, available - at));
          if (!chunk.length) break;
          await out.write(chunk);
          at += chunk.length;
        }
      } finally {
        await out.close();
      }
      return { kind: "copied", bytes: await sizeOf(target) };
    } finally {
      await from.close();
    }
  }

  /** What a pass did, in the database and the sidecar. The pass waits for the sidecar's line, so no line is pending that `flushed` or a purge does not know of. */
  private async record(harness: CopiedHarness, sessionId: string, outcome: CopyOutcome, source: string | null, cwd: string | null, before: Row | undefined): Promise<void> {
    const stamp = (record: SidecarRecord) => this.stamp(harness, sessionId, record).catch((err: Error) => this.log(`transcripts: sidecar: ${err.message}`));
    const at = this.now().toISOString();
    const was = str(before?.state);
    if (outcome.kind === "rewritten") {
      this.db.prepare("UPDATE transcript_copies SET bytes = ?, state = 'copied', copied_at = ? WHERE harness = ? AND session_id = ?").run(outcome.bytes, at, harness, sessionId);
      await stamp({ kind: "diverged", at, bytes: outcome.previous, available: await sizeOf(source ?? ""), generation: outcome.generation });
      this.log(`transcripts: a ${harness} session's file no longer extends the office's copy; that copy is kept, and copy ${outcome.generation} is started from the file as it is now`);
    } else if (outcome.kind === "copied") {
      this.db.prepare("UPDATE transcript_copies SET bytes = ?, state = 'copied', copied_at = ? WHERE harness = ? AND session_id = ?").run(outcome.bytes, at, harness, sessionId);
      if (source && source !== str(before?.stamped_source)) {
        await stamp({ kind: "source", at, harness, cwd, source });
        this.db.prepare("UPDATE transcript_copies SET stamped_source = ? WHERE harness = ? AND session_id = ?").run(source, harness, sessionId);
      }
    } else if (outcome.kind === "diverged") {
      if (was === "diverged") return;
      this.db.prepare("UPDATE transcript_copies SET state = 'diverged' WHERE harness = ? AND session_id = ?").run(harness, sessionId);
      await stamp({ kind: "diverged", at, bytes: outcome.bytes, available: await sizeOf(source ?? "") });
      this.log(`transcripts: a ${harness} session's file no longer extends the office's copy; the copy is kept as it was`);
    } else if (was === "pending") {
      this.db.prepare("UPDATE transcript_copies SET state = 'no-source' WHERE harness = ? AND session_id = ?").run(harness, sessionId);
    }
  }

  // ── where the client's file is ──────────────────────────────────────────────────────────────────────────────────

  /**
   * Claude's own path for a hook's `transcript_path`: `<…>/projects/<folder>/<id>.jsonl`, nothing else. The hook input
   * comes from a local process; this keeps the office from copying any other file it is pointed at.
   */
  private acceptsSource(sessionId: string, source: string): boolean {
    return basename(source) === `${sessionId}.jsonl` && basename(dirname(dirname(source))) === "projects" && !source.includes("\0");
  }

  /** infinitary's locateClaudeTranscript: the cwd's own folder first, then every project folder. */
  private async locate(sessionId: string, cwd: string | null): Promise<string | null> {
    const file = `${sessionId}.jsonl`;
    if (cwd) {
      const direct = join(this.claudeProjects, encodeClaudeProjectDir(cwd), file);
      if (await exists(direct)) return direct;
    }
    let dirs: string[];
    try { dirs = await readdir(this.claudeProjects); } catch { return null; }
    for (const dir of dirs) {
      const candidate = join(this.claudeProjects, dir, file);
      if (await exists(candidate)) return candidate;
    }
    return null;
  }

  private async folder(harness: CopiedHarness): Promise<void> {
    await mkdir(join(this.dir, harness), { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700).catch(() => {});
  }

  private row(harness: CopiedHarness, sessionId: string): Row | undefined {
    return this.db.prepare("SELECT * FROM transcript_copies WHERE harness = ? AND session_id = ?").get(harness, sessionId) as Row | undefined;
  }

  private toCopy(r: Row): TranscriptCopy {
    const harness = String(r.harness) as CopiedHarness;
    const sessionId = String(r.session_id);
    return {
      harness, sessionId, cwd: str(r.cwd), source: str(r.source), path: this.copyPath(harness, sessionId, Number(r.generation ?? 1)), generation: Number(r.generation ?? 1),
      bytes: Number(r.bytes ?? 0), state: String(r.state) as TranscriptCopy["state"],
      firstSeenAt: String(r.first_seen_at), copiedAt: str(r.copied_at),
    };
  }
}

async function exists(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile(); } catch { return false; }
}

async function sizeOf(path: string): Promise<number> {
  try { return (await stat(path)).size; } catch { return 0; }
}

async function readAt(file: import("node:fs/promises").FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}
