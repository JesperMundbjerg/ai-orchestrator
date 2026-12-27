// The project's own hooks in a session the office runs (DESIGN "A session the office runs keeps its project's hooks"). Such
// a session loads no project settings, so the office runs the project's `PreToolUse`, `PostToolUse`, `PostToolUseFailure`,
// `UserPromptSubmit`, `Stop`, `SubagentStop`, `StopFailure` and `SessionEnd` command hooks itself (hook-steps.ts), as Claude
// Code's wire has them, on every harness: Claude through the SDK's own callbacks, Pi through the office's extension
// (pi-project-hooks.ts) where Pi has the event (it has no child agents, so no `SubagentStop`), and a session's end by the
// office once it has ended (`sessionEndHooks`). They are read from the main checkout's committed
// `.claude/settings.json` at its HEAD, which is what a terminal there runs, so no hook waits on anyone's approval; never from
// a working copy. Each file a hook's command names in the project, and each file such a script imports, is kept from that
// commit under the office's data folder by the set's fingerprint: what runs is the committed copy, so a worktree edit cannot
// change a guard, and a reattached session runs the set it started with. A hook that would read the working copy, imports
// what its copy cannot reach, or is of another event or type is not run and is listed with why. The installer's pipeline
// entry is left to the office's own pipeline guard (pipeline-guard.ts). Adapted from infinitary @97945c37
// (src/core/hooks/hookSources.ts and hookCommand.ts; MIT © 2026 Infinitary Labs, Inc., THIRD_PARTY_NOTICES.md).

import { execFileSync } from "node:child_process";
import { builtinModules } from "node:module";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import type { HookCallback, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { HookNotRunWhy, SessionHookSet } from "../../shared/types.ts";
import { checkoutOf } from "../worktrees.ts";
import type { HookSetRef } from "./sessions.ts";
import {
  afterCall, afterFailure, afterWords, atEnd, atPrompt, atStop, beforeCall, beforeWords, fingerprintOf, HOOK_EVENTS, type HookEvent, type HookPart, type HookRuns, type KeptFile,
  type KeptHook, type KeptSet, loadRuns, longest, type NotRunHook, OFFICE_AWAY_SECONDS, promptBlockedWords, runsAt, SESSION_END_REASON, SET_FILE, sha256, TREE, turnInput,
} from "./hook-steps.ts";
import { limit } from "../../shared/patience.ts";

export const HOOK_TIMEOUT_DEFAULT_SECONDS = 60;
export const HOOK_TIMEOUT_MAX_SECONDS = 600;
export const HOOKS_MAX = 64;
export const HOOK_FILE_MAX_BYTES = 1024 * 1024;
export const HOOK_COMMAND_MAX = 8192;
const SETTINGS = ".claude/settings.json";
/** The installer's pipeline entry names its launcher (src/cli/pipeline-hooks.ts); the office runs that guard itself. */
const PIPELINE_LAUNCHER = ".claude/hooks/review-inbox-pipeline.sh";
/** Scripts whose imports are followed and kept. */
const SCRIPT = /\.(?:mjs|cjs|js|mts|cts|ts)$/;

/** A set read from a commit, before it is kept. */
export interface ReadSet {
  /** The main checkout, and the commit its HEAD named. */
  project: string;
  commit: string;
  set: Omit<KeptSet, "fingerprint">;
  data: Map<string, Buffer>;
}


type Blob = { sha: string; exec: boolean; size: number };

/** The main checkout's committed files at one commit, read only through git. */
class Committed {
  private blobs = new Map<string, Blob | null>();
  readonly root: string;
  readonly commit: string;

  constructor(root: string, commit: string) {
    this.root = root;
    this.commit = commit;
  }

  static at(root: string): Committed {
    return new Committed(root, git(root, ["rev-parse", "--verify", "HEAD^{commit}"]).toString("utf8").trim());
  }

  /** A regular file the commit holds at `path` (in the repository), or null. */
  blob(path: string): Blob | null {
    if (this.blobs.has(path)) return this.blobs.get(path)!;
    const line = git(this.root, ["ls-tree", "-l", "-z", this.commit, "--", path]).toString("utf8").split("\0")[0] ?? "";
    const m = /^(100644|100755) blob ([0-9a-f]+)\s+(\d+)\t(.*)$/.exec(line);
    const found = m && m[4] === path ? { sha: m[2]!, exec: m[1] === "100755", size: Number(m[3]) } : null;
    this.blobs.set(path, found);
    return found;
  }

  read(blob: Blob): Buffer {
    return git(this.root, ["cat-file", "blob", blob.sha]);
  }
}

function git(root: string, args: string[]): Buffer {
  return execFileSync("git", ["-C", root, ...args], { maxBuffer: 4 * HOOK_FILE_MAX_BYTES, timeout: limit(10_000), stdio: ["ignore", "pipe", "pipe"] });
}

/** A run of characters a shell reads as one word's text, quotes and expansions included. */
const WORD = /(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|<>()`'"])+/g;

function unquoted(word: string): string {
  let text = "";
  for (const piece of word.match(/"[^"]*"|'[^']*'|[^'"]+/g) ?? []) text += piece.startsWith("'") || piece.startsWith('"') ? piece.slice(1, -1) : piece;
  return text;
}

/** A word that names a file from the project's folder, which would be read from the session's working copy. */
function fromProject(word: string, runs: boolean): boolean {
  const text = unquoted(word);
  if (/^(?:\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b|\.\.?\/)/.test(text)) return true;
  return runs && text.includes("/") && !isAbsolute(text) && !/^(?:~|\$)/.test(text);
}

/** Programs whose first argument that is not an option is the script they run, each with its options for inline code. */
const RUNS_SCRIPT = new Map<string, readonly string[]>([
  ...["sh", "bash", "zsh", "dash"].map((shell): [string, string[]] => [shell, ["-c"]]),
  ["node", ["-e", "-p", "--eval", "--print"]],
  ["bun", ["-e", "-p", "--eval", "--print"]],
  ["python", ["-c", "-m"]],
  ["python3", ["-c", "-m"]],
  ["ruby", ["-e"]],
  ["perl", ["-e", "-E"]],
]);

function inlineCode(option: string, options: readonly string[]): boolean {
  if (options.includes(option)) return true;
  if (!/^-[A-Za-z]{2,}$/.test(option)) return false;
  return options.some((one) => /^-[A-Za-z]$/.test(one) && option.includes(one[1] ?? ""));
}

/** Each word of a command line with whether the line runs it: a program, or the script a shell or interpreter it names runs. */
function* lineWords(command: string): Generator<{ word: string; index: number; runs: boolean }> {
  let end = 0;
  let script: readonly string[] | undefined;
  for (const match of command.matchAll(WORD)) {
    const word = match[0];
    const index = match.index ?? 0;
    const gap = command.slice(end, index).replace(/&>>?|>>?&|<&/g, "");
    const program = end === 0 ? /^\s*$/.test(gap) : /[;&|(\n]/.test(gap);
    const runs = program || (script !== undefined && !word.startsWith("-"));
    if (program) script = RUNS_SCRIPT.get(posix.basename(unquoted(word)));
    else if (runs || (script && inlineCode(unquoted(word), script))) script = undefined;
    end = index + word.length;
    yield { word, index, runs };
  }
}

/** A word's path in the repository, when it names one through `$CLAUDE_PROJECT_DIR`, the main checkout or a relative path. */
function repoPath(word: string, root: string): string | undefined {
  const expanded = unquoted(word)
    .replace(/^~(?=\/|$)/, homedir())
    .replace(/\$\{HOME\}|\$HOME\b/g, homedir())
    .replace(/\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b/g, root);
  if (expanded.includes("$") || !expanded.includes("/") || expanded.startsWith("-")) return undefined;
  const path = isAbsolute(expanded) ? resolve(expanded) : resolve(root, expanded);
  const rel = relative(root, path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel.split(sep).join("/") : undefined;
}

/** The modules a script names: static and dynamic imports, re-exports and requires with a literal specifier. */
function specifiers(source: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /(?:^|[^\w$.])(?:import|export)\s*(?:type\s+)?(?:[\w*${}\s,]+?\s*from\s*)?["']([^"'\n]+)["']/g,
    /(?:^|[^\w$.])import\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
    /(?:^|[^\w$.])require\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  ];
  for (const pattern of patterns) for (const m of source.matchAll(pattern)) found.add(m[1]!);
  return [...found];
}

const BUILTINS = new Set(builtinModules);

type Kept = { files: Map<string, KeptFile>; data: Map<string, Buffer> };
type Problem = { why: HookNotRunWhy; detail?: string };

/** Keeps a committed file and, for a script, every file it imports in turn; or why its copy could not run. */
function keep(committed: Committed, path: string, kept: Kept, seen = new Set<string>()): Problem | null {
  if (seen.has(path)) return null;
  seen.add(path);
  const blob = committed.blob(path);
  if (!blob) return { why: "import", detail: path };
  if (blob.size > HOOK_FILE_MAX_BYTES) return { why: "large-file", detail: path };
  const data = kept.data.get(path) ?? committed.read(blob);
  if (!kept.files.has(path)) {
    kept.files.set(path, { path, sha256: sha256(data), exec: blob.exec });
    kept.data.set(path, data);
  }
  if (!SCRIPT.test(path)) return null;
  for (const spec of specifiers(data.toString("utf8"))) {
    if (spec.startsWith("node:") || BUILTINS.has(spec) || BUILTINS.has(spec.split("/")[0]!)) continue;
    if (!spec.startsWith("./") && !spec.startsWith("../")) return { why: "package", detail: `${spec} (from ${path})` };
    const target = posix.normalize(posix.join(posix.dirname(path), spec));
    if (target.startsWith("../")) return { why: "import", detail: `${spec} (from ${path})` };
    const file = [target, `${target}.js`, `${target}.mjs`, `${target}.cjs`, `${target}/index.js`].find((each) => committed.blob(each));
    if (!file) return { why: "import", detail: `${spec} (from ${path})` };
    const problem = keep(committed, file, kept, seen);
    if (problem) return problem;
  }
  return null;
}

/** A hook's command split into its parts, each project file it names kept; or why it cannot run from a kept copy. */
function commandParts(command: string, committed: Committed, kept: Kept): { parts: HookPart[] } | Problem {
  const parts: HookPart[] = [];
  const trial: Kept = { files: new Map(kept.files), data: new Map(kept.data) };
  let at = 0;
  for (const { word, index, runs } of lineWords(command)) {
    const path = repoPath(word, committed.root);
    const blob = path ? committed.blob(path) : null;
    if (!path || !blob) {
      if (fromProject(word, runs)) return { why: "working-copy", detail: unquoted(word) };
      continue;
    }
    const problem = keep(committed, path, trial);
    if (problem) return problem;
    if (index > at) parts.push(command.slice(at, index));
    parts.push({ file: path });
    at = index + word.length;
  }
  if (at < command.length) parts.push(command.slice(at));
  for (const [path, file] of trial.files) kept.files.set(path, file);
  for (const [path, data] of trial.data) kept.data.set(path, data);
  return { parts };
}

function matcherReads(matcher: string): boolean {
  try { new RegExp(matcher); return true; } catch { return false; }
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * The hooks of the main checkout's committed `.claude/settings.json` at its HEAD, for a session in `cwd` (its own working
 * copy or the main checkout): null when `cwd` is in no repository or that commit has no settings file. Throws when git
 * cannot read what the commit holds, or the file is not JSON: a session whose project hooks cannot be read is not started.
 */
export function readHookSet(cwd: string): ReadSet | null {
  const root = checkoutOf(cwd)?.repoRoot;
  if (!root) return null;
  const committed = Committed.at(root);
  const settings = committed.blob(SETTINGS);
  if (!settings) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(committed.read(settings).toString("utf8")); } catch { throw new Error(`the project's committed ${SETTINGS} is not JSON`); }
  const kept: Kept = { files: new Map(), data: new Map() };
  const hooks: KeptHook[] = [];
  const notRun: NotRunHook[] = [];
  for (const [event, groups] of Object.entries(record(record(parsed).hooks))) {
    for (const group of Array.isArray(groups) ? groups : []) {
      const matcher = typeof record(group).matcher === "string" ? (record(group).matcher as string) : "";
      for (const entry of Array.isArray(record(group).hooks) ? (record(group).hooks as unknown[]) : []) {
        const hook = record(entry);
        const command = typeof hook.command === "string" ? hook.command : "";
        const out = (why: HookNotRunWhy, detail?: string) => notRun.push({ event, matcher, command, why, ...(detail ? { detail } : {}) });
        if (!(HOOK_EVENTS as readonly string[]).includes(event)) { out("event"); continue; }
        if (hook.type !== "command") { out("type"); continue; }
        if (!command.trim()) { out("no-command"); continue; }
        if (command.includes(PIPELINE_LAUNCHER)) { out("office-guard"); continue; }
        if (command.length > HOOK_COMMAND_MAX) { out("long-command"); continue; }
        if (!matcherReads(matcher)) { out("matcher"); continue; }
        const timeout = hook.timeout === undefined ? HOOK_TIMEOUT_DEFAULT_SECONDS : hook.timeout;
        if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > HOOK_TIMEOUT_MAX_SECONDS) { out("timeout"); continue; }
        if (hooks.length >= HOOKS_MAX) { out("too-many"); continue; }
        const made = commandParts(command, committed, kept);
        if ("why" in made) { out(made.why, made.detail); continue; }
        hooks.push({ event: event as HookEvent, matcher, command, timeout, parts: made.parts });
      }
    }
  }
  const files = [...kept.files.values()].sort((a, b) => a.path.localeCompare(b.path));
  return { project: root, commit: committed.commit, set: { hooks, files, notRun }, data: kept.data };
}

/** What claude ends a commit message and a pull request's description with; an empty text means nothing. */
export interface Attribution { commit?: string; pr?: string }
/** Longer than any trailer: it goes on claude's command line. */
export const ATTRIBUTION_MAX = 1000;

/**
 * The `attribution` texts of the same committed settings the hooks are read from, and nothing else of them: null when the
 * project sets none. A text that is no string, or too long, is left out, and so is what cannot be read: no session waits on it.
 */
export function committedAttribution(cwd: string): Attribution | null {
  try {
    const root = checkoutOf(cwd)?.repoRoot;
    if (!root) return null;
    const committed = Committed.at(root);
    const settings = committed.blob(SETTINGS);
    if (!settings) return null;
    const given = record(record(JSON.parse(committed.read(settings).toString("utf8"))).attribution);
    const text = (key: "commit" | "pr") => typeof given[key] === "string" && given[key].length <= ATTRIBUTION_MAX ? { [key]: given[key] } : {};
    const found: Attribution = { ...text("commit"), ...text("pr") };
    return Object.keys(found).length ? found : null;
  } catch { return null; }
}

/**
 * Keeps a read set under `root` by its fingerprint, once (written aside, then moved into place), its files read-only:
 * `<root>/<fingerprint>/set.json` and each file at its path in the repository under `tree/`.
 */
export function keepHookSet(root: string, read: ReadSet): HookSetRef {
  const fingerprint = fingerprintOf(read.set);
  const folder = join(root, fingerprint);
  const ref = { fingerprint, project: read.project, commit: read.commit };
  if (!("error" in loadRuns(folder))) return ref;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const aside = join(root, `.${fingerprint}.${randomBytes(4).toString("hex")}`);
  try {
    for (const file of read.set.files) {
      const path = join(aside, TREE, file.path);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, read.data.get(file.path)!, { mode: file.exec ? 0o500 : 0o400 });
    }
    mkdirSync(aside, { recursive: true, mode: 0o700 });
    const set: KeptSet = { fingerprint, ...read.set };
    writeFileSync(join(aside, SET_FILE), `${JSON.stringify(set, null, 2)}\n`, { mode: 0o400 });
    // A copy there from before that did not load (cut short or changed) is replaced.
    if (existsSync(folder)) removeKept(folder);
    renameSync(aside, folder);
  } finally {
    if (existsSync(aside)) removeKept(aside);
  }
  return ref;
}

/** Removes a kept folder: its files are read-only, its folders the office's own (0700), so they can be removed. */
function removeKept(folder: string): void {
  rmSync(folder, { recursive: true, force: true, maxRetries: 2 });
}

/** A session's kept set, or why it cannot run. */
export function keptHookSet(root: string, ref: HookSetRef): ReturnType<typeof loadRuns> {
  return loadRuns(join(root, ref.fingerprint));
}

const REFUSED = "Refused: the project's hooks for this session cannot run";

/** Claude's callbacks for the project's hooks; each but `pre` and `post` only when the set runs hooks at its event. */
export interface ClaudeProjectHooks {
  pre: HookCallback;
  post: HookCallback;
  /** How long claude waits for `pre`: longer than any hook may run, and long enough for an office that is away. */
  preTimeout: number;
  postTimeout: number;
  /** After a call that failed (`PostToolUseFailure`). */
  failure?: HookCallback;
  failureTimeout?: number;
  prompt?: HookCallback;
  promptTimeout?: number;
  stop?: HookCallback;
  stopTimeout?: number;
  /** At a child agent's stop (`SubagentStop`). */
  childStop?: HookCallback;
  childStopTimeout?: number;
  /** At a turn that failed on an API error (`StopFailure`). */
  turnFailed?: HookCallback;
  turnFailedTimeout?: number;
}

/** What the founder sees of hooks that did not finish or exited otherwise at a turn: claude shows it, never the model. */
const shownNotes = (where: string, notes: readonly string[]): { systemMessage?: string } =>
  notes.length ? { systemMessage: notes.map((note) => `A project hook ${where} did not run cleanly: ${note}`).join("\n") } : {};

/**
 * Claude's callbacks for the project's hooks, each handed claude's own input for its event: before each call (a stop or an
 * ask taken), after it (a failed result), after a call that failed (words added to its error), at each prompt (context
 * added, or the prompt blocked), at each stop, the session's or a child agent's (the turn or the child asked to go on), and
 * at a turn that failed (only run). What does not run cleanly at a turn is reported to `report` and shown to the founder,
 * and the turn goes on, as in Claude Code. A set that cannot run refuses every call as before and runs nothing at a turn.
 */
export function claudeProjectHooks(runs: HookRuns | { error: string }, env: Record<string, string | undefined>, projectDir: string, report: (line: string) => void = () => {}): ClaudeProjectHooks {
  const pre: HookCallback = async (input, _id, { signal }): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PreToolUse") return {};
    if ("error" in runs) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `${REFUSED}: ${runs.error}. Ask your lead; the office must start this session again.` } };
    const before = await beforeCall(runs, { harness: "claude", cwd: input.cwd || projectDir, projectDir, tool: input.tool_name, input: input.tool_input, sessionId: input.session_id, transcriptPath: input.transcript_path, own: { ...input }, signal }, env);
    const notes = beforeWords(before.notes);
    if (!before.stop) return notes ? { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: notes } } : {};
    const reason = `${before.stop.answer === "deny" ? "A project hook stopped this call" : "A project hook asks before this call"}:\n${before.stop.words}`;
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: before.stop.answer, permissionDecisionReason: reason, ...(notes ? { additionalContext: notes } : {}) } };
  };
  const post: HookCallback = async (input, _id, { signal }): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PostToolUse" || "error" in runs) return {};
    const after = await afterCall(runs, { harness: "claude", cwd: input.cwd || projectDir, projectDir, tool: input.tool_name, input: input.tool_input, sessionId: input.session_id, transcriptPath: input.transcript_path, own: { ...input }, signal }, input.tool_response, env);
    const words = afterWords(after);
    if (!words) return {};
    return after.fail ? { decision: "block", reason: words } : { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: words } };
  };
  const ok = "error" in runs ? null : runs;
  const hooks: ClaudeProjectHooks = { pre, post, preTimeout: Math.max((ok ? longest(ok, "PreToolUse") : 0) + 5, OFFICE_AWAY_SECONDS), postTimeout: (ok ? longest(ok, "PostToolUse") : 0) + 5 };
  if (ok && runsAt(ok, "PostToolUseFailure")) {
    hooks.failure = async (input, _id, { signal }): Promise<HookJSONOutput> => {
      if (input.hook_event_name !== "PostToolUseFailure") return {};
      const after = await afterFailure(ok, { harness: "claude", cwd: input.cwd || projectDir, projectDir, tool: input.tool_name, input: input.tool_input, sessionId: input.session_id, transcriptPath: input.transcript_path, own: { ...input }, signal }, input.error, env);
      const words = afterWords(after);
      return words ? { hookSpecificOutput: { hookEventName: "PostToolUseFailure", additionalContext: words } } : {};
    };
    hooks.failureTimeout = longest(ok, "PostToolUseFailure") + 5;
  }
  if (ok && runsAt(ok, "UserPromptSubmit")) {
    hooks.prompt = async (input, _id, { signal }): Promise<HookJSONOutput> => {
      if (input.hook_event_name !== "UserPromptSubmit") return {};
      // Claude's own input for the event is the hook's, as a terminal there would hand it.
      const at = await atPrompt(ok, { ...input }, { cwd: input.cwd || projectDir, projectDir, env, signal });
      for (const note of at.notes) report(`a project hook at a prompt did not run cleanly: ${note}`);
      const shown = shownNotes("at this prompt", at.notes);
      if (at.block) return { decision: "block", reason: promptBlockedWords(at.block), ...shown };
      return at.context.length ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: at.context.join("\n\n") }, ...shown } : shown;
    };
    hooks.promptTimeout = longest(ok, "UserPromptSubmit") + 5;
  }
  // The session's stop and a child agent's are read alike: a hook may ask the turn, or the child, to go on.
  const stopping = (event: "Stop" | "SubagentStop", where: string, shownWhere: string): HookCallback => async (input, _id, { signal }): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== event || !ok) return {};
    const at = await atStop(ok, { ...input }, { cwd: input.cwd || projectDir, projectDir, env, signal }, event);
    for (const note of at.notes) report(`a project hook ${where} did not run cleanly: ${note}`);
    const shown = shownNotes(shownWhere, at.notes);
    if (at.halt !== undefined) return { continue: false, ...(at.halt ? { stopReason: at.halt } : {}), ...shown };
    const context = at.context.length ? { hookSpecificOutput: { hookEventName: event, additionalContext: at.context.join("\n\n") } } : {};
    if (at.goOn) return { decision: "block", reason: at.goOn, ...context, ...shown };
    return { ...context, ...shown };
  };
  if (ok && runsAt(ok, "Stop")) {
    hooks.stop = stopping("Stop", "at a stop", "at this stop");
    hooks.stopTimeout = longest(ok, "Stop") + 5;
  }
  if (ok && runsAt(ok, "SubagentStop")) {
    hooks.childStop = stopping("SubagentStop", "at a child agent's stop", "at this child agent's stop");
    hooks.childStopTimeout = longest(ok, "SubagentStop") + 5;
  }
  if (ok && runsAt(ok, "StopFailure")) {
    // Claude Code reads nothing a hook answers here; what does not run cleanly is reported.
    hooks.turnFailed = async (input, _id, { signal }): Promise<HookJSONOutput> => {
      if (input.hook_event_name !== "StopFailure") return {};
      for (const note of await atEnd(ok, { ...input }, { cwd: input.cwd || projectDir, projectDir, env, signal }, "StopFailure")) report(`a project hook at a turn that failed did not run cleanly: ${note}`);
      return {};
    };
    hooks.turnFailedTimeout = longest(ok, "StopFailure") + 5;
  }
  return hooks;
}

/**
 * Runs the set's hooks at a session's end, on either harness: the office runs them itself once the session has ended, since
 * claude cannot answer a callback after its input closed (seen live: claude 2.1.353 called none), and Pi's own end gives a
 * hook only the moments before it is closed hard. As Claude Code runs them, whatever they answer changes nothing; what does
 * not run cleanly goes to `report`. Never rejects.
 */
export async function sessionEndHooks(runs: HookRuns, session: { sessionId: string; cwd: string; transcriptPath?: string }, env: Record<string, string | undefined>, report: (line: string) => void): Promise<void> {
  if (!runsAt(runs, "SessionEnd")) return;
  try {
    const input = turnInput("SessionEnd", session, { reason: SESSION_END_REASON });
    for (const note of await atEnd(runs, input, { cwd: session.cwd, projectDir: session.cwd, env })) report(`a project hook at the session's end did not run cleanly: ${note}`);
  } catch (err) {
    report(`the project's hooks at the session's end did not run: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Whether a set runs any hook: a session whose set runs none needs no callback and no extension. */
export function runsAny(set: KeptSet | Omit<KeptSet, "fingerprint">): boolean {
  return set.hooks.length > 0;
}

/** What Settings shows of the set a session runs. */
export function shownSet(ref: HookSetRef, loaded: ReturnType<typeof loadRuns>, guard: boolean): Omit<SessionHookSet, "agent" | "harness"> {
  const set = "error" in loaded ? null : loaded.set;
  return {
    project: posix.basename(ref.project),
    commit: ref.commit.slice(0, 12),
    fingerprint: ref.fingerprint.slice(0, 16),
    pipelineGuard: guard,
    error: "error" in loaded ? loaded.error : null,
    runs: (set?.hooks ?? []).map((hook) => ({ event: hook.event, matcher: hook.matcher, command: hook.command, timeout: hook.timeout })),
    files: (set?.files ?? []).map((file) => ({ path: file.path, sha256: file.sha256.slice(0, 16) })),
    notRun: (set?.notRun ?? []).map((hook) => ({ event: hook.event, matcher: hook.matcher, command: hook.command, why: hook.why as HookNotRunWhy, ...(hook.detail ? { detail: hook.detail } : {}) })),
  };
}
