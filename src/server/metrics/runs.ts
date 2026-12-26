// Office-wide run records: every harness session's runs measured from its own record, filed under the team and project of
// the agent that ran it (founder decision on run metrics, 2026-12-18). Read only: the office's own transcript copies
// (records/transcripts.ts), the person's Claude projects folder for a session the office runs itself, Pi's session files
// and Codex's rollouts. Plain computation over what the office already keeps: no hook, no model call.
//
// A session is read incrementally from where the last pass stopped (bytes into its source, and the reader's open run as
// JSON), a line still being written left for the next pass. A copy's new generation (the client rewrote its file) is
// read from its start again, counting only what comes after the last moment already measured. Each run is one row of
// `runs`, written again while it is open, so what a run measured is exact however the passes fall.
//
// Filing, strongest first: the identity the office saw the session run under (`seen`, at first sight: world_agent_sessions
// keeps only an agent's latest session), the SDK's own record, a finished project's record (its resume token hashed here,
// never stored), the office's session record, and last the folder's repository, which names a project but no agent or
// team. The folder's repository is kept apart in any case (`repo`). A session filed under no team is counted as such.
//
// The tables hold no raw session id, no path and no text (DESIGN "Run records"): a session is its sessionKey hash, a
// repository its name, a check its npm script name or the project's check command as orchestrator.json names it.

import type { DatabaseSync } from "node:sqlite";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { sessionKey } from "../db.ts";
import { Adapters } from "../adapter.ts";
import { checkoutOf } from "../worktrees.ts";
import { projectSlug } from "../../shared/slug.ts";
import { claudeChild, lineReader, type Harness, type ReaderState } from "./readers.ts";
import { runSummary, sessionEvents, type ChildRun, type RunState, type RunSummary, type Rules, type SessionRuns } from "./measure.ts";
import { PHASES } from "./phases.ts";
import { SUITE_PROJECT, Suites, suiteSteps, type SuiteCall, type SuiteStep } from "./suites.ts";

/** How often every session is read again (after the transcript copies' own tick). */
export const TICK_MS = 10 * 60 * 1000;
/** A pass reads at most this much of a file at a time, and yields between reads. */
const CHUNK_BYTES = 1024 * 1024;

type Source = "claude-copy" | "claude" | "pi" | "codex";
type FiledBy = "seen" | "sdk" | "finished" | "session" | "cwd";
const STRENGTH: Record<FiledBy, number> = { seen: 5, sdk: 4, finished: 3, session: 2, cwd: 1 };

/** Where a working folder belongs: its repository's name and project, and how its tool calls are read. */
export interface Filing {
  /** The repository's main checkout, so its worktrees are the same repository. */
  root: string | null;
  repo: string | null;
  project: string | null;
  rules: Rules;
}

/** Whom a session is filed under, as the office knew it. */
export interface Who {
  agentId: string | null;
  agentName: string | null;
  teamId: string | null;
  role: string | null;
  backend: string | null;
}

export interface RunRecordsDeps {
  db: DatabaseSync;
  /** Where a Claude session's copy is, by generation (Transcripts.copyPath). */
  copyPath: (sessionId: string, generation: number) => string;
  /** Where the office keeps a Claude session's subagent copies (Transcripts.subagentsPath); none when it keeps none. */
  keptSubagents?: (sessionId: string) => string;
  /** The person's Claude projects folder (Transcripts.claudeProjects): an office-run session's file, and children. */
  claudeProjects: string;
  /** The person's Pi session folders (default ~/.pi/agent/sessions): a file there is kept only as an office session. */
  piRoots?: string[];
  /** The office's own Pi folder (`<data>/sessions/pi`): every session there is the office's. */
  officePi?: string;
  /** Codex's rollouts: `<root>/YYYY/MM/DD/rollout-…-<thread>.jsonl`. */
  codexRoot?: string;
  /** The one-suite queue's log (scripts/lib/test-slot.ts `runs.jsonl`): the exact times of the suites it ran. */
  suiteLog?: string;
  /** A folder's repository and rules (default: git and the repository's orchestrator.json and package.json). */
  filing?: (folder: string) => Filing | null;
  now?: () => Date;
  log?: (line: string) => void;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (v == null ? null : String(v));
const NO_RULES: Rules = { checks: [], scripts: [] };

/** What a session's reading carries between passes, as stored (`run_sessions.state`): never a path or text. */
interface Carried {
  reader: Omit<ReaderState, "cwd">;
  current: RunState | null;
  /** Full test suites whose end is still to come (suites.ts), by tool call. */
  suites?: Record<string, SuiteCall>;
}

interface Found {
  key: string;
  harness: Harness;
  source: Source;
  /** The raw id, kept in memory only: to find children and the session's own records. */
  sessionId: string;
  path: string;
  generation: number;
  /** Claude: where its children's own transcripts are (`<client folder>/<id>/subagents`). */
  children: string | null;
  /** Claude: the office's copies of those children (`<copies>/claude/<id>/subagents`), read when Claude's are gone. */
  kept?: string | null;
  /** The person's own Pi or Codex file: kept only when it is an office session or in an office project's repository. */
  gated?: boolean;
}

/** The local day a moment falls on, `YYYY-MM-DD`: a project's measurement windows are local days. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A folder's repository by git, its project by orchestrator.json (else the repository's name), its checks and scripts. */
export function gitFiling(adapters = new Adapters()): (folder: string) => Filing | null {
  return (folder) => {
    const checkout = checkoutOf(folder);
    if (!checkout) return null;
    const adapter = adapters.read(checkout.repoRoot, checkout.repoName).adapter;
    let scripts: string[] = [];
    try {
      scripts = Object.keys((JSON.parse(readFileSync(join(checkout.repoRoot, "package.json"), "utf8")) as { scripts?: object }).scripts ?? {});
    } catch {
      // no package.json, or not one npm reads
    }
    return { root: checkout.repoRoot, repo: checkout.repoName, project: adapter?.project ?? (projectSlug(checkout.repoName) || checkout.repoName), rules: { checks: Object.values(adapter?.checks ?? {}), scripts } };
  };
}

export class RunRecords {
  private db: DatabaseSync;
  private deps: RunRecordsDeps;
  private now: () => Date;
  private log: (line: string) => void;
  private filing: (folder: string) => Filing | null;
  private filings = new Map<string, Filing | null>();
  private sweeping: Promise<void> | null = null;
  private lastTick = -Infinity;
  /** Sessions `seen` has filed this process, so a snapshot that says nothing new writes nothing. */
  private seenKeys = new Set<string>();
  /** The repositories of the office's projects, as of this pass: a person's own file elsewhere is not the office's. */
  private officeRoots = new Set<string>();
  /** A person's own file's working folder, read once: it never changes. */
  private folders = new Map<string, string | null>();

  constructor(deps: RunRecordsDeps) {
    this.db = deps.db;
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? ((line) => console.error(line));
    this.filing = deps.filing ?? gitFiling();
  }

  /**
   * First sight of a session under an identity (a herdr pane's or a desktop's agent): it is filed under that agent and its
   * team now, before the agent's next session replaces it in world_agent_sessions. A session already filed so is kept.
   */
  seen(harness: Harness, sessionId: string, who: Who): void {
    const key = sessionKey(harness, sessionId);
    if (this.seenKeys.has(key) || !who.agentId) return;
    const row = this.db.prepare("SELECT attributed_by FROM run_sessions WHERE session_key = ?").get(key) as Row | undefined;
    if (row?.attributed_by !== "seen") this.file(key, harness, harness === "claude" ? "claude-copy" : harness, who, "seen");
    this.seenKeys.add(key);
  }

  /** Every TICK_MS (the first call at once: the backfill), every session is read on; one pass at a time. */
  sweep(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    if (this.now().getTime() - this.lastTick < TICK_MS) return Promise.resolve();
    this.lastTick = this.now().getTime();
    this.sweeping = this.measureAll().finally(() => { this.sweeping = null; });
    return this.sweeping;
  }

  /** Reads every session on from where it stopped. */
  async measureAll(): Promise<void> {
    this.filings.clear();
    this.officeRoots = this.projectRoots();
    const found = await this.sources();
    let read = 0;
    for (const f of found) {
      try {
        if (await this.measure(f)) read++;
      } catch (err) {
        this.log(`run records: a ${f.harness} session could not be read: ${(err as Error).message}`);
      }
    }
    this.talkFound();
    new Suites(this.db, this.deps.suiteLog ?? null).landings();
    if (read) this.log(`run records: ${read} of ${found.length} sessions read on`);
  }

  /** Sessions filed under no team, and their runs: shown as their own count, never folded into a project. */
  unattributed(): { sessions: number; runs: number } {
    const r = this.db.prepare(`SELECT COUNT(DISTINCT s.session_key) AS sessions, COUNT(r.started_at) AS runs
      FROM run_sessions s LEFT JOIN runs r ON r.session_key = s.session_key WHERE s.team_id IS NULL`).get() as Row;
    return { sessions: Number(r.sessions), runs: Number(r.runs) };
  }

  // ---- sources -----------------------------------------------------------------------------------------------------

  private async sources(): Promise<Found[]> {
    const found: Found[] = [];
    const copied = new Set<string>();
    for (const r of this.db.prepare(`SELECT session_id, cwd, source, generation FROM transcript_copies
      WHERE harness = 'claude' AND state <> 'purged' AND bytes > 0 ORDER BY first_seen_at`).all() as Row[]) {
      const id = String(r.session_id);
      copied.add(id);
      const client = str(r.source) ? dirname(String(r.source)) : str(r.cwd) ? join(this.deps.claudeProjects, encodeFolder(String(r.cwd))) : null;
      found.push({ key: sessionKey("claude", id), harness: "claude", source: "claude-copy", sessionId: id, path: this.deps.copyPath(id, Number(r.generation ?? 1)),
        generation: Number(r.generation ?? 1), children: client ? join(client, id, "subagents") : null, kept: this.deps.keptSubagents?.(id) ?? null });
    }
    // A Claude session the office runs itself writes where the person's claude does, and is not among the copies.
    for (const r of this.db.prepare("SELECT DISTINCT session_id, cwd FROM sdk_sessions WHERE harness = 'claude' AND session_id IS NOT NULL").all() as Row[]) {
      const id = String(r.session_id);
      if (copied.has(id)) continue;
      const folder = join(this.deps.claudeProjects, encodeFolder(String(r.cwd)));
      found.push({ key: sessionKey("claude", id), harness: "claude", source: "claude", sessionId: id, path: join(folder, `${id}.jsonl`), generation: 1, children: join(folder, id, "subagents") });
    }
    // Pi's session is its file, as herdr reports it and the office's own Pi records it (models.ts SessionFiles). The office's
    // own Pi folder holds only sessions the office ran; the person's holds their own use too.
    const piRoots = [...(this.deps.piRoots ?? [join(homedir(), ".pi", "agent", "sessions")]).map((root) => ({ root, gated: true })),
      ...(this.deps.officePi ? [{ root: this.deps.officePi, gated: false }] : [])];
    for (const { root, gated } of piRoots) {
      for (const [dir, name] of await jsonlFiles(root, 1)) {
        const path = join(dir, name);
        found.push({ key: sessionKey("pi", path), harness: "pi", source: "pi", sessionId: path, path, generation: 1, children: null, gated });
      }
    }
    const codex = this.deps.codexRoot ?? join(homedir(), ".codex", "sessions");
    for (const [dir, name] of await jsonlFiles(codex, 3, 3)) {
      const id = /^rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(name)?.[1];
      if (id) found.push({ key: sessionKey("codex", id), harness: "codex", source: "codex", sessionId: id, path: join(dir, name), generation: 1, children: null, gated: true });
    }
    return found;
  }

  // ---- one session -------------------------------------------------------------------------------------------------

  /** Reads one session on; false when nothing was new. */
  private async measure(f: Found): Promise<boolean> {
    let size: number;
    try {
      size = (await stat(f.path)).size;
    } catch {
      return false;
    }
    const row = this.db.prepare("SELECT * FROM run_sessions WHERE session_key = ?").get(f.key) as Row | undefined;
    if (!row && f.gated && !(await this.inOffice(f))) return false;
    const sameGeneration = Number(row?.generation ?? 1) === f.generation;
    let bytes = row && sameGeneration ? Number(row.bytes) : 0;
    // A file that no longer extends what was read (a new generation, or shorter) is read from its start again; only what
    // comes after the last moment already measured counts.
    let after: number | null = row && !sameGeneration ? Number(row.last_at ?? 0) : null;
    if (size < bytes) { bytes = 0; after = Number(row?.last_at ?? 0); }
    if (size === bytes && row?.state) {
      // Nothing new to read; a record the office wrote since (a finished project's, an SDK session's) may still file it.
      const had = str(row.attributed_by) as FiledBy | null;
      if (!had || STRENGTH[had] < STRENGTH.sdk || row.agent_id == null || row.project == null || row.team_id == null) this.attribute(f, await this.folderFiling(f));
      return false;
    }

    const carried: Carried = row?.state ? JSON.parse(String(row.state)) as Carried : { reader: {}, current: null };
    const reader: ReaderState = { ...carried.reader, cwd: null };
    const session: SessionRuns = { current: carried.current };
    const suites = carried.suites ?? {};
    const steps: SuiteStep[] = [];
    const read = lineReader(f.harness);
    let filing: Filing | null | undefined;
    let rules = NO_RULES;
    const closed: RunState[] = [];
    let lastAt = Number(row?.last_at ?? 0) || null;

    const handle = await open(f.path, "r");
    try {
      let carry = Buffer.alloc(0);
      let position = bytes;
      while (position < size) {
        const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, size - position));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
        if (!bytesRead) break;
        position += bytesRead;
        const data = carry.length ? Buffer.concat([carry, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
        const end = data.lastIndexOf(0x0a);
        if (end < 0) { carry = data; continue; }
        carry = Buffer.from(data.subarray(end + 1));
        for (const line of data.subarray(0, end).toString("utf8").split("\n")) {
          if (!line) continue;
          let events = read(line, reader);
          if (filing === undefined && reader.cwd) { filing = this.filingOf(reader.cwd); rules = filing?.rules ?? NO_RULES; }
          if (after !== null) events = events.filter((e) => e.at > after!);
          for (const e of events) lastAt = Math.max(lastAt ?? 0, e.at);
          for (const e of events) steps.push(...suiteSteps(suites, e, reader.cwd));
          sessionEvents(session, events, rules, (run) => closed.push(run));
        }
        bytes = position - carry.length;
        await new Promise((resolve) => setImmediate(resolve));
      }
    } finally {
      await handle.close();
    }

    const children = await this.children(f, [...closed, ...(session.current ? [session.current] : [])]);
    const summaries = [...closed.map((run) => ({ run, open: false })), ...(session.current ? [{ run: session.current, open: true }] : [])]
      .map(({ run, open }) => ({ summary: runSummary(run, (id) => children.get(id) ?? null), open }));
    const write = this.db.prepare(`INSERT INTO runs (session_key, started_at, day, harness, open, status, model, ended_at, elapsed_ms, active_ms,
      phases, turns, tool_calls, check_calls, errors, messages, input, output, cache_write, cache_read, tokens, children_total, children_known, children_tokens, checks,
      tool_search, office_calls, office_failed)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (session_key, started_at) DO UPDATE SET open = excluded.open, status = excluded.status, model = excluded.model,
        ended_at = excluded.ended_at, elapsed_ms = excluded.elapsed_ms, active_ms = excluded.active_ms, phases = excluded.phases, turns = excluded.turns,
        tool_calls = excluded.tool_calls, check_calls = excluded.check_calls, errors = excluded.errors, messages = excluded.messages, input = excluded.input,
        output = excluded.output, cache_write = excluded.cache_write, cache_read = excluded.cache_read, tokens = excluded.tokens,
        children_total = excluded.children_total, children_known = excluded.children_known, children_tokens = excluded.children_tokens, checks = excluded.checks,
        tool_search = excluded.tool_search, office_calls = excluded.office_calls, office_failed = excluded.office_failed`);
    const firstAt = summaries.length ? Math.min(...summaries.map((s) => s.summary.startedAt)) : null;
    const model = summaries.map((s) => s.summary.model).filter(Boolean).at(-1) ?? null;
    const state: Carried = { reader: withoutFolder(reader), current: session.current, ...(Object.keys(suites).length ? { suites } : {}) };

    this.db.exec("BEGIN");
    try {
      for (const { summary, open } of summaries) write.run(...runRow(f, summary, open));
      this.db.prepare(`INSERT INTO run_sessions (session_key, harness, source, repo, model, first_at, last_at, generation, bytes, state, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (session_key) DO UPDATE SET source = excluded.source, repo = COALESCE(run_sessions.repo, excluded.repo),
          model = COALESCE(excluded.model, run_sessions.model), first_at = COALESCE(MIN(run_sessions.first_at, excluded.first_at), run_sessions.first_at, excluded.first_at),
          last_at = COALESCE(excluded.last_at, run_sessions.last_at), generation = excluded.generation, bytes = excluded.bytes, state = excluded.state, updated_at = excluded.updated_at`)
        .run(f.key, f.harness, f.source, filing?.repo ?? null, model, firstAt, lastAt, f.generation, bytes, JSON.stringify(state), this.now().toISOString());
      this.attribute(f, filing ?? await this.folderFiling(f));
      if ((this.db.prepare("SELECT project FROM run_sessions WHERE session_key = ?").get(f.key) as Row).project === SUITE_PROJECT) new Suites(this.db, this.deps.suiteLog ?? null).write(steps);
      this.talkOf(f.key, summaries.map((s) => s.summary.startedAt));
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return true;
  }

  /**
   * The talk version the session's agent reads now (world_agents.talk: 2, else 1), written on the runs just measured; a run
   * of a session with no agent keeps none. Kept on the run, not joined when reported: a switch sets an agent back to 1 and a
   * finished team's agents go, which would move a trial's runs after the fact. A run once on 2 stays on 2.
   */
  private talkOf(key: string, startedAt: readonly number[]): void {
    if (!startedAt.length) return;
    const row = this.db.prepare(`SELECT w.talk FROM run_sessions s JOIN world_agents w ON w.id = s.agent_id WHERE s.session_key = ?`).get(key) as Row | undefined;
    if (!row) return;
    const talk = Number(row.talk) === 2 ? 2 : 1;
    const write = this.db.prepare("UPDATE runs SET talk = MAX(COALESCE(talk, 0), ?) WHERE session_key = ? AND started_at = ?");
    for (const at of startedAt) write.run(talk, key, at);
  }

  /**
   * Runs measured before their session was filed under an agent get the talk version once it is, stored ones included. Only
   * what is known: an agent's talk is that of its latest session, so an earlier session's runs keep none, as do a session
   * with no agent and runs measured before the talk trial's counts (migration 58). A run that has one is never changed.
   */
  private talkFound(): void {
    this.db.exec(`UPDATE runs SET talk = (SELECT CASE WHEN w.talk = 2 THEN 2 ELSE 1 END FROM run_sessions s JOIN world_agents w ON w.id = s.agent_id WHERE s.session_key = runs.session_key)
      WHERE talk IS NULL AND office_calls IS NOT NULL AND session_key IN (SELECT s.session_key FROM run_sessions s JOIN world_agents w ON w.id = s.agent_id
        WHERE NOT EXISTS (SELECT 1 FROM run_sessions later WHERE later.agent_id = s.agent_id AND later.session_key <> s.session_key AND (later.first_at IS NULL OR later.first_at > s.first_at)))`);
  }

  /**
   * Each child agent a run started, measured from its own transcript: Claude's while Claude keeps it, else the office's
   * copy of it (founder decision subagent-copies); one neither has stays counted, its usage unknown.
   */
  private async children(f: Found, runs: RunState[]): Promise<Map<string, ChildRun>> {
    const measured = new Map<string, ChildRun>();
    const folders = [f.children, f.kept].filter((d): d is string => !!d);
    for (const id of new Set(runs.flatMap((r) => Object.keys(r.children)))) {
      if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
      for (const folder of folders) {
        let lines: string[];
        try {
          lines = (await readFile(join(folder, `agent-${id}.jsonl`), "utf8")).split("\n");
        } catch {
          continue; // swept, or never copied: the next folder, if any
        }
        let name = "";
        try {
          name = String((JSON.parse(await readFile(join(folder, `agent-${id}.meta.json`), "utf8")) as { agentType?: unknown }).agentType ?? "");
        } catch {
          // no meta beside it
        }
        measured.set(id, claudeChild(lines, name));
        break;
      }
    }
    return measured;
  }

  // ---- scope -------------------------------------------------------------------------------------------------------

  /**
   * Whether a person's own Pi or Codex file is a run through the office (founder: runs "through the agent office"): a
   * session the office knows (seen running, its SDK record, a finished project's, its session record), or one whose folder
   * is in a registered office project's repository. Anything else is the person's own use and is never stored.
   */
  private async inOffice(f: Found): Promise<boolean> {
    if (this.db.prepare("SELECT 1 FROM sdk_sessions WHERE harness = ? AND session_id = ?").get(f.harness, f.sessionId)) return true;
    if (this.db.prepare("SELECT 1 FROM finished_sessions WHERE harness = ? AND resume_token = ?").get(f.harness, f.sessionId)) return true;
    if (this.db.prepare("SELECT 1 FROM world_agent_sessions WHERE session_key = ?").get(f.key)) return true;
    if (!this.folders.has(f.path)) this.folders.set(f.path, await headFolder(f));
    const folder = this.folders.get(f.path);
    const root = folder ? this.filingOf(folder)?.root : null;
    return !!root && this.officeRoots.has(root);
  }

  /** Every registered project's repository: the office's teams, and the projects it finished. */
  private projectRoots(): Set<string> {
    const roots = new Set<string>();
    const paths = [...this.db.prepare("SELECT path FROM teams WHERE path IS NOT NULL").all(), ...this.db.prepare("SELECT repo_root AS path FROM finished_projects WHERE repo_root IS NOT NULL").all()] as Row[];
    for (const r of paths) {
      const root = this.filingOf(String(r.path))?.root;
      if (root) roots.add(root);
    }
    return roots;
  }

  // ---- filing ------------------------------------------------------------------------------------------------------

  private filingOf(folder: string): Filing | null {
    if (!this.filings.has(folder)) this.filings.set(folder, this.filing(folder));
    return this.filings.get(folder) ?? null;
  }

  /** The session's own checkout as its file's first lines name it (Pi names its folder only there), read once a process. */
  private async folderFiling(f: Found): Promise<Filing | null> {
    if (!this.folders.has(f.path)) this.folders.set(f.path, await headFolder(f));
    const folder = this.folders.get(f.path);
    return folder ? this.filingOf(folder) : null;
  }

  /**
   * Files a session under the strongest record the office holds of it; a weaker one never replaces a stronger one. Then
   * what is still missing: an agent whose team has ended since (the office lets its agents go with no team) is filed under
   * the team its finished record names, the agent's last; and a session with no project takes its own checkout's, from
   * orchestrator.json (a standing team's record names no checkout; a project team's path gives the same repository).
   */
  private attribute(f: Found, filing: Filing | null): void {
    this.attributeTo(f, filing);
    const row = this.db.prepare("SELECT agent_id, team_id FROM run_sessions WHERE session_key = ?").get(f.key) as Row | undefined;
    if (row && row.team_id == null && row.agent_id != null) {
      const last = this.lastTeam(String(row.agent_id));
      if (last) this.db.prepare("UPDATE run_sessions SET team_id = ?, team_name = ?, project = COALESCE(project, ?) WHERE session_key = ? AND team_id IS NULL")
        .run(last.teamId, last.name, last.project, f.key);
    }
    if (filing?.project) this.db.prepare("UPDATE run_sessions SET project = ? WHERE session_key = ? AND project IS NULL").run(filing.project, f.key);
  }

  /** The team an agent was last on that has finished, from the finished records (finished.ts keeps everyone on it). */
  private lastTeam(agentId: string): { teamId: string; name: string | null; project: string | null } | null {
    const r = this.db.prepare(`SELECT s.team_id, p.name, p.repo_root FROM finished_sessions s JOIN finished_projects p ON p.team_id = s.team_id
      WHERE s.agent_id = ? ORDER BY p.finished_at DESC LIMIT 1`).get(agentId) as Row | undefined;
    if (!r) return null;
    const root = str(r.repo_root);
    return { teamId: String(r.team_id), name: str(r.name), project: root ? this.filingOf(root)?.project ?? null : null };
  }

  private attributeTo(f: Found, filing: Filing | null): void {
    const row = this.db.prepare("SELECT attributed_by FROM run_sessions WHERE session_key = ?").get(f.key) as Row | undefined;
    const had = str(row?.attributed_by) as FiledBy | null;
    if (had === "seen") return;
    const sdk = this.db.prepare("SELECT agent_id, team_id FROM sdk_sessions WHERE harness = ? AND session_id = ? ORDER BY created_at DESC LIMIT 1").get(f.harness, f.sessionId) as Row | undefined;
    if (sdk?.agent_id || sdk?.team_id) return this.file(f.key, f.harness, f.source, { ...this.agent(str(sdk.agent_id)), teamId: str(sdk.team_id) ?? this.agent(str(sdk.agent_id)).teamId, backend: "sdk" }, "sdk", had);
    const finished = this.finished(f.harness, f.sessionId);
    if (finished) return this.file(f.key, f.harness, f.source, finished.who, "finished", had, finished.team);
    const known = this.db.prepare("SELECT agent_id FROM world_agent_sessions WHERE session_key = ?").get(f.key) as Row | undefined;
    if (known?.agent_id) return this.file(f.key, f.harness, f.source, { ...this.agent(str(known.agent_id)), backend: "herdr" }, "session", had);
    if (filing?.project) {
      if (had && STRENGTH[had] >= STRENGTH.cwd) return;
      this.db.prepare("UPDATE run_sessions SET project = ?, attributed_by = 'cwd' WHERE session_key = ?").run(filing.project, f.key);
    }
  }

  /** An agent as the office knows it now: its name, team and role. */
  private agent(agentId: string | null): Who {
    const a = agentId ? this.db.prepare("SELECT name, team_id, role FROM world_agents WHERE id = ?").get(agentId) as Row | undefined : undefined;
    return { agentId, agentName: str(a?.name), teamId: str(a?.team_id), role: str(a?.role), backend: null };
  }

  /** The finished project a session was part of, matched by its resume token's sessionKey (the token is never stored here). */
  private finished(harness: Harness, sessionId: string): { who: Who; team: { name: string | null; project: string | null } } | null {
    const r = this.db.prepare(`SELECT s.agent_id, s.name, s.role, s.backend, s.team_id, p.name AS team_name, p.repo_root
      FROM finished_sessions s JOIN finished_projects p ON p.team_id = s.team_id WHERE s.harness = ? AND s.resume_token = ?
      ORDER BY p.finished_at DESC LIMIT 1`).get(harness, sessionId) as Row | undefined;
    if (!r) return null;
    const root = str(r.repo_root);
    return { who: { agentId: str(r.agent_id), agentName: str(r.name), teamId: str(r.team_id), role: str(r.role), backend: str(r.backend) },
      team: { name: str(r.team_name), project: root ? this.filingOf(root)?.project ?? null : null } };
  }

  /** Writes whom a session is filed under, unless it already is under a stronger record. */
  private file(key: string, harness: Harness, source: Source, who: Who, by: FiledBy, had: FiledBy | null = null, gone?: { name: string | null; project: string | null }): void {
    if (had && STRENGTH[had] > STRENGTH[by]) return;
    const team = who.teamId ? this.db.prepare("SELECT name, path FROM teams WHERE id = ?").get(who.teamId) as Row | undefined : undefined;
    const teamName = str(team?.name) ?? gone?.name ?? null;
    const project = (str(team?.path) ? this.filingOf(String(team!.path))?.project ?? null : null) ?? gone?.project ?? null;
    this.db.prepare(`INSERT INTO run_sessions (session_key, harness, source, agent_id, agent_name, team_id, team_name, project, role, backend, attributed_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (session_key) DO UPDATE SET agent_id = excluded.agent_id, agent_name = excluded.agent_name,
        team_id = COALESCE(excluded.team_id, run_sessions.team_id), team_name = CASE WHEN excluded.team_id IS NULL THEN run_sessions.team_name ELSE excluded.team_name END,
        project = COALESCE(excluded.project, run_sessions.project), role = excluded.role,
        backend = COALESCE(excluded.backend, run_sessions.backend), attributed_by = excluded.attributed_by, updated_at = excluded.updated_at`)
      .run(key, harness, source, who.agentId, who.agentName, who.teamId, teamName, project, who.role, who.backend, by, this.now().toISOString());
  }
}

/** The working folder a Pi or Codex file names in its first lines (Pi's `session` line, Codex's `session_meta`). */
async function headFolder(f: Found): Promise<string | null> {
  const handle = await open(f.path, "r").catch(() => null);
  if (!handle) return null;
  try {
    const chunk = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, 0);
    const state: ReaderState = { cwd: null };
    const read = lineReader(f.harness);
    for (const line of chunk.subarray(0, bytesRead).toString("utf8").split("\n").slice(0, 20)) {
      read(line, state);
      if (state.cwd) return state.cwd;
    }
    return null;
  } finally {
    await handle.close();
  }
}

/** Claude Code's folder name for a working folder (records/transcripts.ts encodeClaudeProjectDir). */
const encodeFolder = (cwd: string): string => cwd.replace(/[^A-Za-z0-9-]/g, "-");

/** The reader's state as stored: the working folder is a path and stays in memory. */
function withoutFolder(reader: ReaderState): Omit<ReaderState, "cwd"> {
  const { cwd: _cwd, ...rest } = reader;
  return rest;
}

/** `runs` row values for a run's summary. */
function runRow(f: Found, s: RunSummary, open: boolean): (string | number | null)[] {
  const checks = Object.fromEntries(Object.entries(s.gateScripts).map(([script, g]) => [script, { calls: g.calls, ms: g.ms }]));
  return [f.key, s.startedAt, localDay(s.startedAt), f.harness, open ? 1 : 0, s.status, s.model, s.updatedAt, s.elapsedMs, s.activeMs,
    JSON.stringify(Object.fromEntries(PHASES.map((p) => [p, s.phases[p]]))), s.turns, s.toolUses, s.gateInvocations, s.errors, s.worker.messages,
    s.worker.input, s.worker.output, s.worker.cacheWrite, s.worker.cacheRead, s.worker.tokens, s.children.total, s.children.known, s.children.tokens, JSON.stringify(checks),
    s.office.toolSearch, s.office.calls, s.office.failed];
}

/** `[folder, file]` for each `.jsonl` file `depth` folders below `root` (and in it when `minDepth` is 0), sorted. */
async function jsonlFiles(root: string, depth: number, minDepth = 0): Promise<[string, string][]> {
  const found: [string, string][] = [];
  const walk = async (dir: string, level: number): Promise<void> => {
    let names: string[];
    try {
      names = (await readdir(dir)).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (name.endsWith(".jsonl")) { if (level >= minDepth) found.push([dir, name]); continue; }
      if (level < depth && !name.startsWith(".")) await walk(join(dir, name), level + 1);
    }
  };
  await walk(root, 0);
  return found;
}
