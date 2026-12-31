// What each session the office runs was given at its start, and whether the project's rules it got (AGENTS.md, else
// CLAUDE.md) are still the current ones.
//
// From what was recorded, never worked out afresh. The office writes down what it hands a session as it starts
// (`keepGiven`, in the session's own folder, 0600). Claude's transcript has the rest: the whole start text, the tools, and
// the names of skills and helpers. A session from before the office kept this is read from that transcript alone, and
// only from what claude wrote after that session started: a conversation resumed there has older starts in it too.
// What neither says is unknown, and is said to be.
//
// The current rules are those on the branch the project's work lands on, as this clone last fetched it (worktrees.ts
// `landingRef`'s order). Compared by content (git's blob hash). Git is asked again only when that branch's own files in the
// git directory changed, and a folder's rules are read again only when their size or time did, so a look costs some stats.

import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { createReadStream, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { WorldAgent } from "../shared/types.ts";
import type { AgentGiven, GivenNames, GivenRules, RestartReads, RulesMark } from "../shared/agentgiven.ts";
import { Adapters } from "./adapter.ts";
import { locateTranscript } from "./sdk/claude-transcript.ts";
import { PROJECT_INSTRUCTION_FILES, type ProjectInstructions, projectInstructions } from "./sdk/project-instructions.ts";
import type { SdkSessionRecord } from "./sdk/sessions.ts";
import { checkoutOf, currentBranch, gitAsync } from "./worktrees.ts";

const KEPT = "given.json";
const FOUND = "given-found.json";
/** How long a look at the marks waits for what has to be read first; the office redraws once it is there. */
const WAIT_MS = 150;
/** A git that failed is asked again after this long, though nothing changed. */
const RETRY_MS = 60_000;
/** How far past a session's first line its start is looked for: it is written before its first replies. */
const START_BYTES = 16 * 1024 * 1024;

/** What the office handed a session, as it was at the start. */
export interface Kept {
  branch: string | null;
  rules: { file: string; text: string } | null;
  /** The office's own part of the start text: the seat, the team, how to report. */
  brief: string;
  skills: string[];
  helpers: string[];
}

/** Writes down what a session is given, before its harness starts. */
export function keepGiven(folder: string, given: { cwd: string; instructions: ProjectInstructions | null; brief: string; skills: readonly string[]; helpers: readonly string[] }): void {
  const checkout = checkoutOf(given.cwd);
  const kept: Kept = {
    branch: checkout && currentBranch(checkout),
    rules: given.instructions && { file: posix.basename(given.instructions.path), text: given.instructions.content },
    brief: given.brief,
    skills: [...given.skills],
    helpers: [...given.helpers],
  };
  writeFileSync(join(folder, KEPT), JSON.stringify(kept), { mode: 0o600 });
}

/** The project's skills and helpers in the plugin staged for a session (project-skills.ts), by name. */
export function stagedNames(plugin: string | null): { skills: string[]; helpers: string[] } {
  const list = (dir: string) => { try { return plugin ? readdirSync(join(plugin, dir)).sort() : []; } catch { return []; } };
  return { skills: list("skills"), helpers: list("agents").map((f) => f.replace(/\.md$/, "")) };
}

function readJson<T>(path: string): T | null {
  try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch { return null; }
}

/** Git's blob hash of the text, as a file with plain line ends and no byte order mark. */
export function rulesHash(text: string): string {
  const bytes = Buffer.from(text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** Values that look like a key or a sign-in, in a text a person or an agent wrote: never shown. */
export function withoutSecrets(text: string): string {
  return text
    .replace(/\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[a-z]-[\w-]{10,}|AKIA[0-9A-Z]{16}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+)/g, "[hidden]")
    .replace(/\b(Bearer\s+)[\w.~+/-]{16,}=*/gi, "$1[hidden]")
    .replace(/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Z0-9_]*\s*[=:]\s*)(["']?)[^\s"'`<>]{6,}\2/g, "$1[hidden]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[hidden]");
}

const RULES_OPEN = /Project-specific instructions and guidelines:\n\n<project_instructions path="([^"\n]*)">\n/;
const RULES_CLOSE = "\n</project_instructions>";

/** The rules in a start text, as `projectInstructionsText` put them there; null when it holds none. */
export function rulesIn(text: string): { file: string; text: string } | null {
  const open = RULES_OPEN.exec(text);
  const end = text.lastIndexOf(RULES_CLOSE);
  if (!open || end < open.index + open[0].length - 1) return null;
  return { file: posix.basename(open[1]!), text: text.slice(open.index + open[0].length, end) };
}

/** What claude recorded of one start. */
export interface Recorded {
  /** Where in the transcript the session's own lines begin. */
  from: number;
  /** The conversation began before this start, so its first message is not this start's. */
  resumed: boolean;
  start: string | null;
  branch: string | null;
  tools: GivenNames | null;
  toolsLater: string[];
  skills: GivenNames | null;
  helpers: GivenNames | null;
  first: string | null;
}

interface Line {
  type?: string;
  timestamp?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  gitBranch?: string;
  message?: { content?: unknown };
  attachment?: { type?: string; systemPrompt?: unknown; tools?: unknown; names?: unknown; content?: unknown; addedTypes?: unknown; addedLines?: unknown; addedNames?: unknown };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
const BOUNDARY = "__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__";
const STAMP = Buffer.from('"timestamp":"');

function messageText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts = content as Array<{ type?: string; text?: unknown }>;
  if (parts.some((p) => p?.type === "tool_result")) return null;
  const text = parts.flatMap((p) => (p?.type === "text" && typeof p.text === "string" ? [p.text] : [])).join("\n");
  return text || null;
}

/**
 * Reads what claude recorded at the start of the session that began at `since`, from byte `from` on. Lines from before it
 * are passed over unparsed; the reading stops once everything is found, or well past the start. Account, email and
 * environment records are never taken.
 */
export async function recordedStart(path: string, since: string, from = 0, resumed = false): Promise<Recorded> {
  const out: Recorded = { from: -1, resumed, start: null, branch: null, tools: null, toolsLater: [], skills: null, helpers: null, first: null };
  const begun = Date.parse(since);
  let at = from;
  const take = (line: Buffer, start: number): boolean => {
    if (out.from < 0) {
      const stamp = line.indexOf(STAMP);
      const time = stamp < 0 ? NaN : Date.parse(line.toString("latin1", stamp + STAMP.length, stamp + STAMP.length + 24));
      if (Number.isNaN(time)) return false;
      if (time < begun) { out.resumed = true; return false; }
    }
    let entry: Line;
    try { entry = JSON.parse(line.toString("utf8")) as Line; } catch { return false; }
    if (!entry.timestamp || !(Date.parse(entry.timestamp) >= begun) || entry.isSidechain) return false;
    if (out.from < 0) out.from = start;
    out.branch ??= entry.gitBranch || null;
    if (entry.type === "user" && !out.resumed && out.first === null && !entry.isMeta) out.first = messageText(entry.message?.content);
    const a = entry.attachment;
    if (a?.type === "prompt_snapshot") {
      out.start ??= strings(a.systemPrompt).filter((part) => part !== BOUNDARY).map((part) => part.trim()).join("\n\n") || null;
      const tools = Array.isArray(a.tools) ? (a.tools as Array<{ name?: unknown }>).flatMap((t) => (typeof t?.name === "string" ? [{ name: t.name, chars: JSON.stringify(t).length }] : [])) : [];
      if (tools.length) out.tools ??= { names: tools, chars: tools.reduce((n, t) => n + t.chars, 0) };
    } else if (a?.type === "skill_listing") {
      out.skills ??= { names: strings(a.names).map((name) => ({ name, chars: null })), chars: typeof a.content === "string" ? a.content.length : null };
    } else if (a?.type === "agent_listing_delta") {
      const lines = strings(a.addedLines);
      out.helpers ??= { names: strings(a.addedTypes).map((name, i) => ({ name, chars: lines[i]?.length ?? null })), chars: lines.reduce((n, l) => n + l.length, 0) };
    } else if (a?.type === "deferred_tools_delta" && !out.toolsLater.length) out.toolsLater = strings(a.addedNames);
    return !!(out.start && out.tools && out.skills && out.helpers && (out.resumed || out.first));
  };
  let held: Buffer[] = [];
  const stream = createReadStream(path, { start: from, highWaterMark: 1 << 20 });
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      let begin = 0;
      for (let nl = chunk.indexOf(10); nl >= 0; nl = chunk.indexOf(10, begin)) {
        const line = held.length ? Buffer.concat([...held, chunk.subarray(begin, nl)]) : chunk.subarray(begin, nl);
        held = [];
        if (take(line, at)) return out;
        at += line.length + 1;
        begin = nl + 1;
      }
      if (begin < chunk.length) held.push(chunk.subarray(begin));
      if (out.from >= 0 && at - out.from > START_BYTES) break;
    }
  } finally {
    stream.destroy();
  }
  return out;
}

const TAIL_BYTES = 2 * 1024 * 1024;

/**
 * What a restart costs, from the conversation's last lines. `tokens`: its size at its last reply, as claude counted it; null
 * when they do not say, or it was shortened since. `wakesAt`: when it planned to wake itself (ScheduleWakeup), set since
 * `since` and still ahead; null when they show none. A resumed claude does not take such a wake-up up again.
 */
export async function restartCosts(path: string, since: string, now = Date.now()): Promise<{ tokens: number | null; wakesAt: string | null }> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const tail = Buffer.alloc(Math.min(size, TAIL_BYTES));
    await file.read(tail, 0, tail.length, size - tail.length);
    let tokens: number | null | undefined;
    let wakes: number | undefined;
    for (const line of tail.toString("utf8").split("\n").reverse()) {
      if (tokens !== undefined && wakes !== undefined) break;
      if (!line.includes('"usage"') && !line.includes("compact_boundary") && !line.includes('"scheduledFor"')) continue;
      let entry: { type?: string; subtype?: string; timestamp?: string; isSidechain?: boolean; message?: { model?: string; usage?: Record<string, unknown> }; toolUseResult?: { scheduledFor?: unknown; clampedDelaySeconds?: unknown }; attachment?: { type?: string; wakeup?: { scheduledFor?: unknown } } };
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry.isSidechain) continue;
      // The call's own answer (0 once it stopped them), or the one claude writes down again as it shortens the conversation.
      const set = entry.toolUseResult?.clampedDelaySeconds !== undefined ? entry.toolUseResult.scheduledFor : entry.attachment?.type === "session_cron_carry" ? entry.attachment.wakeup?.scheduledFor : undefined;
      if (typeof set === "number" && (entry.timestamp ?? "") >= since) wakes ??= set;
      if (entry.subtype === "compact_boundary" && tokens === undefined) tokens = null;
      const usage = entry.type === "assistant" && entry.message?.model !== "<synthetic>" ? entry.message?.usage : null;
      if (!usage || tokens !== undefined) continue;
      const sum = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"].reduce((n, k) => n + (typeof usage[k] === "number" ? usage[k] : 0), 0);
      tokens = sum || null;
    }
    return { tokens: tokens ?? null, wakesAt: wakes && wakes > now ? new Date(wakes).toISOString() : null };
  } finally {
    await file.close();
  }
}

/** The rules on a project's shared branch now, and the versions it had, the newest first. */
interface Shared {
  branch: string;
  hash: string | null;
  versions: Array<{ hash: string; commit: string; at: string }>;
}

const stamp = (path: string): string => {
  const s = statSync(path, { throwIfNoEntry: false });
  return s ? `${s.mtimeMs}:${s.size}:${s.ino}` : "-";
};

/** The rules of each project's shared branch. */
export class SharedRules {
  private adapters = new Adapters();
  private known = new Map<string, { key: string; at: number; read: Promise<Shared | null> }>();
  private git: typeof gitAsync;

  constructor(git: typeof gitAsync = gitAsync) {
    this.git = git;
  }

  /** Null when git cannot say. */
  of(cwd: string): Promise<Shared | null> {
    const checkout = checkoutOf(cwd);
    if (!checkout) return Promise.resolve(null);
    const { repoRoot, repoName } = checkout;
    const integration = this.adapters.read(repoRoot, repoName).adapter?.integrationBranch ?? null;
    const own = join(repoRoot, ".git");
    const common = statSync(own, { throwIfNoEntry: false })?.isDirectory() ? own : repoRoot;
    let head = "";
    try { head = readFileSync(join(common, "HEAD"), "utf8").trim(); } catch { /* git says what is wrong */ }
    const refs = [...(integration ? [`refs/remotes/origin/${integration}`, `refs/heads/${integration}`] : []), ...(head.startsWith("ref: ") ? [head.slice(5)] : [])];
    const key = [integration, head, ...["packed-refs", join("reftable", "tables.list"), ...refs].map((f) => stamp(join(common, f)))].join("|");
    const known = this.known.get(repoRoot);
    if (known?.key === key) return known.read;
    const entry = { key, at: Date.now(), read: this.read(repoRoot, integration, head).catch(() => null) };
    this.known.set(repoRoot, entry);
    void entry.read.then((shared) => {
      // A git that failed (a busy machine) is not the last word on this state of the branch.
      if (!shared) setTimeout(() => this.known.get(repoRoot) === entry && this.known.delete(repoRoot), RETRY_MS).unref();
    });
    return entry.read;
  }

  private async read(repoRoot: string, integration: string | null, head: string): Promise<Shared> {
    const commitOf = (ref: string) => this.git(repoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).then((out) => out.trim(), () => null);
    let commit: string | null = null;
    let branch = integration ?? "";
    if (integration) commit = await commitOf(`refs/remotes/origin/${integration}`) ?? await commitOf(`refs/heads/${integration}`);
    if (!commit) {
      commit = await commitOf("HEAD");
      branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1] ?? "the main checkout";
    }
    if (!commit) throw new Error("no shared branch");
    const files = new Map((await this.git(repoRoot, ["ls-tree", commit, "--", ...PROJECT_INSTRUCTION_FILES])).split("\n").flatMap((line) => {
      const [, mode, hash, name] = /^(\d+) blob ([0-9a-f]+)\t(.+)$/.exec(line) ?? [];
      return name ? [[name, { mode, hash: hash! }] as const] : [];
    }));
    const file = PROJECT_INSTRUCTION_FILES.find((name) => files.has(name));
    let hash: string | null = null;
    if (file) {
      const { mode, hash: blob } = files.get(file)!;
      let text = await this.git(repoRoot, ["cat-file", "blob", blob]);
      // A link (AGENTS.md to CLAUDE.md, say): what it points to is what a session reads.
      if (mode === "120000") text = await this.git(repoRoot, ["cat-file", "blob", `${commit}:${posix.normalize(text.trim())}`]);
      hash = rulesHash(text);
    }
    const log = await this.git(repoRoot, ["log", "-m", "-n", "500", "--format=%x00%H %cI", "--raw", "--no-abbrev", "--no-renames", commit, "--", ...PROJECT_INSTRUCTION_FILES]);
    const versions: Shared["versions"] = [];
    for (const part of log.split("\0").slice(1)) {
      const [, short, at] = /^(\S+) (\S+)/.exec(part) ?? [];
      for (const m of part.matchAll(/^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) /gm)) {
        if (!/^0+$/.test(m[1]!) && !versions.some((v) => v.hash === m[1])) versions.push({ hash: m[1]!, commit: short!.slice(0, 8), at: at! });
      }
    }
    return { branch, hash, versions };
  }
}

/** A session the office runs, as this file needs it. */
export interface GivenSession {
  record: Pick<SdkSessionRecord, "id" | "harness" | "cwd" | "sessionId" | "createdAt">;
  /** The HOME its harness runs with, where claude keeps its transcript. */
  home: string;
  /** Its own folder in the office's data. */
  folder: string;
}

export interface GivenOptions {
  /** A running session by its handle, or null when the office does not run it. */
  session: (handle: string) => GivenSession | null;
  /** Something a look had to wait for is there now. */
  changed?: () => void;
  shared?: SharedRules;
  waitMs?: number;
}

/** The hash of the rules a session has: null for none, undefined for not known. `from`: where its lines begin in the transcript, once read. */
interface Had { hash: string | null | undefined; from: number | null; resumed: boolean }

type Agent = Pick<WorldAgent, "id" | "paneId" | "cwd">;

export class Given {
  private o: Required<GivenOptions>;
  private had = new Map<string, Promise<Had>>();
  private folders = new Map<string, { key: string; hash: string | null }>();
  /** Transcripts are read one at a time: at an office's start every session may need one. */
  private line: Promise<unknown> = Promise.resolve();
  private shown = "[]";

  constructor(options: GivenOptions) {
    const { session, changed = () => {}, shared = new SharedRules(), waitMs = WAIT_MS } = options;
    this.o = { session, changed, shared, waitMs };
  }

  /** The running sessions whose rules are not the current ones. Answers within a moment, with what is known by then. */
  async marks(agents: readonly Agent[]): Promise<RulesMark[]> {
    const work = Promise.all(agents.map((a) => this.mark(a).catch(() => null))).then((all) => all.filter((m) => m !== null));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = await Promise.race([work, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), this.o.waitMs); })]);
    clearTimeout(timer);
    if (soon) {
      this.shown = JSON.stringify(soon);
      return soon;
    }
    const before = this.shown;
    void work.then((late) => {
      if (JSON.stringify(late) === before) return;
      this.shown = JSON.stringify(late);
      this.o.changed();
    });
    return JSON.parse(before) as RulesMark[];
  }

  private async mark(agent: Agent): Promise<RulesMark | null> {
    const session = agent.paneId ? this.o.session(agent.paneId) : null;
    if (!session) return null;
    const { hash } = await this.hadBy(session);
    const rules = await this.compare(session.record.cwd, hash);
    if (rules.state !== "older" && rules.state !== "other") return null;
    return { agentId: agent.id, state: rules.state, behind: rules.behind, writtenAt: rules.writtenAt, branch: rules.branch!, restart: rules.restart!, canRestart: session.record.harness === "claude" };
  }

  /** The rules a running session was given, as recorded; undefined when that is not known. */
  async rulesOf(handle: string): Promise<ProjectInstructions | null | undefined> {
    const session = this.o.session(handle);
    if (!session) return undefined;
    const had = await this.hadBy(session);
    if (had.hash === undefined) return undefined;
    const kept = readJson<Kept>(join(session.folder, KEPT));
    const start = kept ? null : (await this.recorded(session, had))?.start;
    if (!kept && !start) return undefined;
    const rules = kept ? kept.rules : rulesIn(start!);
    return rules && { path: join(session.record.cwd, rules.file), content: rules.text };
  }

  private hadBy(session: GivenSession): Promise<Had> {
    const { id } = session.record;
    let had = this.had.get(id);
    if (!had) {
      had = this.readHad(session);
      this.had.set(id, had);
      // Not found yet, or not readable: looked for again at the next look, once claude has written more.
      void had.then((h) => h.hash === undefined && h.from === null && this.had.delete(id), () => this.had.delete(id));
    }
    return had;
  }

  private async readHad(session: GivenSession): Promise<Had> {
    const kept = readJson<Kept>(join(session.folder, KEPT));
    if (kept) return { hash: kept.rules ? rulesHash(kept.rules.text) : null, from: null, resumed: false };
    if (session.record.harness !== "claude") return { hash: undefined, from: 0, resumed: false };
    const found = readJson<Had>(join(session.folder, FOUND));
    if (found) return found;
    const recorded = await this.recorded(session, null);
    if (!recorded || recorded.from < 0) return { hash: undefined, from: null, resumed: false };
    const { from, resumed } = recorded;
    // Its lines are there and no start text among them: it stays unknown.
    if (recorded.start === null) return { hash: undefined, from, resumed };
    const rules = rulesIn(recorded.start);
    const had: Had = { hash: rules ? rulesHash(rules.text) : null, from, resumed };
    try { writeFileSync(join(session.folder, FOUND), JSON.stringify(had), { mode: 0o600 }); } catch { /* read again by the next office */ }
    return had;
  }

  private transcript({ home, record: { harness, sessionId, cwd } }: GivenSession): string | null {
    return harness === "claude" && sessionId ? locateTranscript(home, cwd, sessionId) : null;
  }

  private recorded(session: GivenSession, had: Had | null): Promise<Recorded | null> {
    const { createdAt } = session.record;
    const path = this.transcript(session);
    if (!path) return Promise.resolve(null);
    const read = this.line.then(() => recordedStart(path, createdAt, had?.from ?? 0, had?.resumed)).catch(() => null);
    this.line = read;
    return read;
  }

  /** The rules in the session's folder now: what a restart would read. */
  private inFolder(cwd: string): string | null {
    const key = PROJECT_INSTRUCTION_FILES.map((name) => stamp(join(cwd, name))).join("|");
    const known = this.folders.get(cwd);
    if (known?.key === key) return known.hash;
    const now = projectInstructions(cwd);
    const hash = now ? rulesHash(now.content) : null;
    this.folders.set(cwd, { key, hash });
    return hash;
  }

  private async compare(cwd: string, had: string | null | undefined): Promise<Omit<GivenRules, "file" | "text">> {
    const shared = await this.o.shared.of(cwd);
    const at = (hash: string | null | undefined) => shared?.versions.find((v) => v.hash === hash) ?? null;
    const version = at(had);
    const said = { version: version?.commit ?? null, writtenAt: version?.at ?? null, branch: shared?.branch ?? null, currentAt: at(shared?.hash)?.at ?? null };
    if (had === undefined) return { ...said, state: "unknown", behind: null, restart: null, why: "Nothing recorded at its start says which rules it got." };
    if (!shared) return { ...said, state: "unknown", behind: null, restart: null, why: "Git could not say what the project's shared branch has." };
    if (had === shared.hash) return { ...said, state: "current", behind: 0, restart: null, why: null };
    const folder = this.inFolder(cwd);
    const restart: RestartReads = folder === shared.hash ? "current" : folder === had ? "same" : "other";
    if (!version) return { ...said, state: "other", behind: null, restart, why: null };
    const now = shared.versions.findIndex((v) => v.hash === shared.hash);
    return { ...said, state: "older", behind: Math.max(1, shared.versions.indexOf(version) - Math.max(0, now)), restart, why: null };
  }

  /** Everything recorded of what the agent's session was given. */
  async detail(agent: Agent): Promise<AgentGiven> {
    const session = agent.paneId ? this.o.session(agent.paneId) : null;
    const checkout = agent.cwd ? checkoutOf(agent.cwd) : null;
    const out: AgentGiven = {
      agentId: agent.id, inOffice: !!session, startedAt: null, folder: agent.cwd, branchThen: null, branchNow: checkout && currentBranch(checkout),
      rules: { state: "unknown", file: null, version: null, writtenAt: null, behind: null, branch: null, currentAt: null, restart: null, why: "The office does not run its session, so it kept nothing of its start.", text: null },
      skills: null, helpers: null, tools: null, toolsLater: [], start: null, first: null, conversationTokens: null, wakesAt: null,
    };
    if (!session) return out;
    const { record, folder } = session;
    const had = await this.hadBy(session);
    const kept = readJson<Kept>(join(folder, KEPT));
    const recorded = await this.recorded(session, had);
    const path = this.transcript(session);
    const costs = path ? await restartCosts(path, record.createdAt).catch(() => null) : null;
    const rules = kept ? kept.rules : recorded?.start ? rulesIn(recorded.start) : null;
    const names = (list: string[] | undefined): GivenNames | null => (list ? { names: list.map((name) => ({ name, chars: null })), chars: null } : null);
    const start = recorded?.start ? { text: recorded.start, from: "claude" as const } : kept ? { text: kept.brief, from: "office" as const } : null;
    return {
      ...out,
      startedAt: record.createdAt,
      folder: record.cwd,
      branchThen: kept?.branch ?? recorded?.branch ?? null,
      rules: { ...(await this.compare(record.cwd, had.hash)), file: rules?.file ?? null, text: rules && withoutSecrets(rules.text) },
      // The office knows only the project's own: a claude session's list holds claude's too, so without its record it is not known.
      skills: recorded?.skills ?? (record.harness === "claude" ? null : names(kept?.skills)),
      helpers: recorded?.helpers ?? null,
      tools: recorded?.tools ?? null,
      toolsLater: recorded?.toolsLater ?? [],
      start: start && { ...start, text: withoutSecrets(start.text) },
      first: recorded?.first ? withoutSecrets(recorded.first) : null,
      conversationTokens: costs?.tokens ?? null,
      wakesAt: costs?.wakesAt ?? null,
    };
  }
}
