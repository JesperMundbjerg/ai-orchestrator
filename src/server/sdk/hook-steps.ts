// The project's own hooks at each call and turn of a session the office runs (DESIGN "A session the office runs keeps its
// project's hooks"): Claude Code's hook wire on every harness, each hook run from the kept copy of the main checkout's
// committed set (project-hooks.ts), never from a working copy. Before a call any stop wins over an ask, `allow` skips nothing
// later, and a hook that cannot start, whose copy is gone or that runs past its limit stops the call; after a call a block or
// an unfinished hook fails its result, and after a call that failed a hook may only add words. At a prompt a hook may add
// context or block it, at a stop (the session's or a child agent's) ask the turn to go on, and at a turn that failed or the
// session's end it only runs: there a hook that does not finish, or exits otherwise, is reported and the turn goes on, as in
// Claude Code. Adapted from infinitary @97945c37 (src/core/hooks/hookWire.ts, hookRunner.ts and hookStep.ts; MIT ©
// 2026 Infinitary Labs, Inc., THIRD_PARTY_NOTICES.md): no organization hooks, no Windows shell, no ACP; infinitary runs no
// turn events. Only node's own modules: the Pi extension (pi-project-hooks.ts) loads this inside pi.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export const HOOK_EVENTS = ["PreToolUse", "PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "Stop", "SubagentStop", "StopFailure", "SessionEnd"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];
/** The events at a session's calls, each matched against the call's tool. */
export type CallEvent = "PreToolUse" | "PostToolUse" | "PostToolUseFailure";
/** The events at a session's turns rather than its calls. */
export type TurnEvent = Exclude<HookEvent, CallEvent>;

/** The reason a session the office runs ends with, as Claude Code names a session's end it has no other word for. */
export const SESSION_END_REASON = "other";

/** A run of a hook's command line as committed, or a file it names, by its path in the repository (kept in the set's tree). */
export type HookPart = string | { file: string };

/** One hook a set runs: as committed in the project's `.claude/settings.json`, its named files replaced by their kept copies. */
export interface KeptHook {
  event: HookEvent;
  matcher: string;
  command: string;
  /** Seconds: its own, or 60. */
  timeout: number;
  parts: HookPart[];
}

/** The hooks a session runs and where their kept copies are: each file at its path in the repository, under `tree`. */
export interface HookRuns {
  hooks: readonly KeptHook[];
  tree: string;
}

/** A kept file: its path in the repository and the SHA-256 of its bytes as committed. */
export interface KeptFile { path: string; sha256: string; exec: boolean }

/** A committed hook the office does not run, and why (`HookNotRunWhy` in shared/types.ts). */
export interface NotRunHook { event: string; matcher: string; command: string; why: string; detail?: string }

/** What a kept set's folder holds in `set.json`, beside its `tree` of kept files. */
export interface KeptSet {
  fingerprint: string;
  hooks: KeptHook[];
  files: KeptFile[];
  notRun: NotRunHook[];
}

/** The kept set's folder, set in a Pi session's environment by the office (pi-project-hooks.ts reads it). */
export const PI_HOOK_SET_ENV = "REVIEW_INBOX_HOOK_SET";

export const SET_FILE = "set.json";
export const TREE = "tree";

export const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** A set's fingerprint: of its hooks, its files' bytes and what it leaves out, so the same set is kept once. */
export function fingerprintOf(set: Omit<KeptSet, "fingerprint">): string {
  return sha256(JSON.stringify({ hooks: set.hooks, files: set.files, notRun: set.notRun }));
}

/**
 * A kept set read back from its folder, each file checked against the SHA-256 it was kept with, or why it cannot run: a
 * session whose set is gone or changed has every call refused, never run unchecked.
 */
export function loadRuns(dir: string): { set: KeptSet; runs: HookRuns } | { error: string } {
  let set: KeptSet;
  try { set = JSON.parse(readFileSync(join(dir, SET_FILE), "utf8")) as KeptSet; } catch { return { error: `its kept hooks are gone (${dir})` }; }
  if (!Array.isArray(set.hooks) || !Array.isArray(set.files) || !Array.isArray(set.notRun) || fingerprintOf(set) !== set.fingerprint) return { error: "its kept hooks were changed" };
  const tree = join(dir, TREE);
  for (const file of set.files) {
    let bytes: Buffer;
    try { bytes = readFileSync(join(tree, file.path)); } catch { return { error: `its kept copy of ${file.path} is gone` }; }
    if (sha256(bytes) !== file.sha256) return { error: `its kept copy of ${file.path} was changed` };
  }
  return { set, runs: { hooks: set.hooks, tree } };
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});
const str = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const defined = (fields: Json): Json => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
const absolute = (cwd: string, path: string | undefined) => (path === undefined ? undefined : isAbsolute(path) ? path : resolve(cwd, path));

/** The most a hook may print that is read, per stream. */
const OUTPUT_MAX = 64 * 1024;
const NO_REASON = "no reason given";

export interface WireCall { tool: string; input: Json }

/**
 * A call as Claude Code names it, so a hook written for Claude Code reads a Pi call the same way: Pi's coding tools become
 * Claude Code's with its field names (a path made absolute from the working copy), and the office's own tools are named as
 * Claude's client names them (`mcp__office__<name>`). A tool with no Claude Code equivalent keeps its name and fields.
 */
export function wireCall(harness: "claude" | "pi", cwd: string, tool: string, input: unknown, officeTools: ReadonlySet<string> = new Set()): WireCall {
  const fields = record(input);
  if (harness === "claude") return { tool, input: fields };
  if (officeTools.has(tool)) return { tool: `mcp__office__${tool}`, input: fields };
  const path = absolute(cwd, str(fields.path) ?? str(fields.file_path));
  switch (tool) {
    case "bash": return { tool: "Bash", input: defined({ command: fields.command, timeout: fields.timeout }) };
    case "read": return { tool: "Read", input: defined({ file_path: path, offset: fields.offset, limit: fields.limit }) };
    case "write": return { tool: "Write", input: defined({ file_path: path, content: fields.content }) };
    case "edit": {
      const edits = (Array.isArray(fields.edits) ? fields.edits : [fields]).map((each) => {
        const edit = record(each);
        return { old_string: edit.oldText, new_string: edit.newText };
      });
      return edits.length === 1
        ? { tool: "Edit", input: defined({ file_path: path, ...edits[0] }) }
        : { tool: "MultiEdit", input: defined({ file_path: path, edits }) };
    }
    case "grep": return { tool: "Grep", input: defined({ pattern: fields.pattern, path, glob: fields.glob }) };
    case "find": return { tool: "Glob", input: defined({ pattern: fields.pattern, path }) };
    case "ls": return { tool: "LS", input: defined({ path: path ?? cwd }) };
    default: return { tool, input: fields };
  }
}

/**
 * Whether a matcher covers a tool, as Claude Code reads one: empty or `*` covers every call, plain names joined by `|` cover
 * those names exactly, anything else is a regular expression; one that does not compile covers nothing (and is never kept).
 */
export function matches(matcher: string, tool: string): boolean {
  if (matcher === "" || matcher === "*") return true;
  if (/^[A-Za-z0-9_|]+$/.test(matcher)) return matcher.split("|").includes(tool);
  try { return new RegExp(matcher).test(tool); } catch { return false; }
}

/**
 * What a hook reads on its standard input at a call: the call's id (`tool_use_id`, which pairs a call's start with its end),
 * and after it what it answered, or the error it failed with. `own` is the harness's own input for the event when it speaks
 * Claude Code's wire (claude's, with a child agent's `agent_id`), kept whole beneath these fields.
 */
export function hookInput(input: { event: CallEvent; call: WireCall; cwd: string; sessionId: string; transcriptPath?: string; toolUseId?: string; response?: unknown; error?: string; own?: Json }): Json {
  return {
    ...(input.own ?? {}),
    session_id: input.sessionId,
    ...(input.transcriptPath ? { transcript_path: input.transcriptPath } : {}),
    cwd: input.cwd,
    hook_event_name: input.event,
    tool_name: input.call.tool,
    tool_input: input.call.input,
    ...(input.toolUseId ? { tool_use_id: input.toolUseId } : {}),
    ...(input.event === "PostToolUse" ? { tool_response: input.response ?? {} } : {}),
    ...(input.event === "PostToolUseFailure" ? { error: input.error ?? "" } : {}),
  };
}

/** How one hook ended: its exit code and what it printed, or why it did not finish. */
export type HookEnd =
  | { ran: true; code: number; stdout: string; stderr: string }
  | { ran: false; why: "start" | "copy" | "timeout"; detail: string };

export type PreAnswer =
  | { kind: "none" }
  | { kind: "allow" }
  | { kind: "deny" | "ask"; words: string }
  /** It did not finish or could not start: the call does not run. */
  | { kind: "failed"; words: string }
  /** A non-zero exit other than 2: the call runs, and the session reads its words. */
  | { kind: "note"; words: string };

export type PostAnswer =
  | { kind: "none" }
  | { kind: "context"; words: string }
  | { kind: "block" | "failed"; words: string; context?: string }
  | { kind: "note"; words: string };

function parsed(stdout: string): Json | undefined {
  const text = stdout.trim();
  if (!text.startsWith("{")) return undefined;
  try { return record(JSON.parse(text)); } catch { return undefined; }
}

const said = (end: { stdout: string; stderr: string }) => end.stderr.trim() || end.stdout.trim() || NO_REASON;

function unfinished(end: Extract<HookEnd, { ran: false }>): string {
  if (end.why === "timeout") return `it ran past its time limit (${end.detail})`;
  if (end.why === "copy") return `its kept copy is gone (${end.detail})`;
  return `it could not start (${end.detail})`;
}

/** A hook's answer before a call, as Claude Code reads its exit code and output. */
export function preAnswer(end: HookEnd): PreAnswer {
  if (!end.ran) return { kind: "failed", words: unfinished(end) };
  if (end.code === 2) return { kind: "deny", words: said({ stdout: "", stderr: end.stderr }) };
  if (end.code !== 0) return { kind: "note", words: said(end) };
  const out = parsed(end.stdout);
  if (!out) return { kind: "none" };
  const specific = record(out.hookSpecificOutput);
  const decision = str(specific.permissionDecision) ?? str(out.decision);
  const reason = str(specific.permissionDecisionReason) ?? str(out.reason) ?? str(out.stopReason) ?? "";
  if (out.continue === false) return { kind: "deny", words: str(out.stopReason) ?? (reason || NO_REASON) };
  if (decision === "deny" || decision === "block") return { kind: "deny", words: reason || NO_REASON };
  if (decision === "ask") return { kind: "ask", words: reason || NO_REASON };
  if (decision === "allow" || decision === "approve") return { kind: "allow" };
  return { kind: "none" };
}

/** A hook's answer after a call. */
export function postAnswer(end: HookEnd): PostAnswer {
  if (!end.ran) return { kind: "failed", words: unfinished(end) };
  if (end.code === 2) return { kind: "block", words: said({ stdout: "", stderr: end.stderr }) };
  if (end.code !== 0) return { kind: "note", words: said(end) };
  const out = parsed(end.stdout);
  if (!out) return { kind: "none" };
  const context = str(record(out.hookSpecificOutput).additionalContext);
  if (out.continue === false || out.decision === "block") return { kind: "block", words: str(out.reason) ?? str(out.stopReason) ?? NO_REASON, ...(context ? { context } : {}) };
  return context ? { kind: "context", words: context } : { kind: "none" };
}

/**
 * A hook's answer after a call that failed: the call has failed already, so nothing blocks; exit 2's error output, or
 * `additionalContext`, reaches the model with the error, and another exit, or a hook that did not finish, is said.
 */
export function failureAnswer(end: HookEnd): PostAnswer {
  if (!end.ran) return { kind: "note", words: unfinished(end) };
  if (end.code === 2) return { kind: "context", words: said({ stdout: "", stderr: end.stderr }) };
  if (end.code !== 0) return { kind: "note", words: said(end) };
  const context = str(record(parsed(end.stdout)?.hookSpecificOutput).additionalContext);
  return context ? { kind: "context", words: context } : { kind: "none" };
}

/** A path as one shell word, in single quotes. */
export function shellWord(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/** The command line that runs, each file naming its kept copy, or the files whose copy is gone. */
export function runLine(parts: readonly HookPart[], tree: string): { line: string } | { missing: string[] } {
  let line = "";
  const missing: string[] = [];
  for (const part of parts) {
    if (typeof part === "string") { line += part; continue; }
    const path = join(tree, part.file);
    if (!existsSync(path)) missing.push(part.file);
    line += shellWord(path);
  }
  return missing.length ? { missing } : { line };
}

export interface HookContext {
  tree: string;
  /** Where the call runs: the hook's cwd. */
  cwd: string;
  /** The session's working copy, the hook's `CLAUDE_PROJECT_DIR` as Claude Code gives it there; `cwd` when not given. */
  projectDir?: string;
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
}

/**
 * Runs one hook: its kept copies' command line through sh, in the session's working copy, with Claude Code's input on stdin.
 * In its own process group, so a hook ended early ends with every program it started; past its limit it counts as unfinished.
 */
export function runHook(hook: KeptHook, input: Json, context: HookContext): Promise<HookEnd> {
  const made = runLine(hook.parts, context.tree);
  if ("missing" in made) return Promise.resolve({ ran: false, why: "copy", detail: made.missing.join(", ") });
  if (context.signal?.aborted) return Promise.resolve({ ran: false, why: "start", detail: "the call was cancelled" });
  return new Promise<HookEnd>((done) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (end: HookEnd) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      context.signal?.removeEventListener("abort", onAbort);
      done(end);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("/bin/sh", ["-c", made.line], {
        cwd: context.cwd,
        env: { ...context.env, CLAUDE_PROJECT_DIR: context.projectDir ?? context.cwd },
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
    } catch (err) {
      finish({ ran: false, why: "start", detail: err instanceof Error ? err.message : String(err) });
      return;
    }
    const end = () => {
      try { if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { /* already gone */ }
    };
    const onAbort = () => { end(); finish({ ran: false, why: "start", detail: "the call was cancelled" }); };
    timer = setTimeout(() => { end(); finish({ ran: false, why: "timeout", detail: `${hook.timeout} seconds` }); }, hook.timeout * 1000);
    context.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => { if (stdout.length < OUTPUT_MAX) stdout += chunk.toString("utf8").slice(0, OUTPUT_MAX - stdout.length); });
    child.stderr?.on("data", (chunk: Buffer) => { if (stderr.length < OUTPUT_MAX) stderr += chunk.toString("utf8").slice(0, OUTPUT_MAX - stderr.length); });
    child.on("error", (err) => finish({ ran: false, why: "start", detail: err.message }));
    child.on("close", (code, signal) => {
      if (code === null) finish({ ran: false, why: "start", detail: `it ended on ${signal ?? "a signal"}` });
      // sh answers 126 or 127 when the program cannot start or is not found.
      else if (code === 126 || code === 127) finish({ ran: false, why: "start", detail: stderr.trim() || `exit ${code}` });
      else finish({ ran: true, code, stdout, stderr });
    });
    // A hook that never reads its input closes the pipe early; that is no failure of the hook.
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(input));
  });
}

/** One call, as the session's harness names it. */
export interface HookCall {
  harness: "claude" | "pi";
  cwd: string;
  projectDir?: string;
  tool: string;
  input: unknown;
  sessionId: string;
  transcriptPath?: string;
  /** The call's own id: claude's `tool_use_id`, Pi's `toolCallId`. */
  toolUseId?: string;
  /** claude's own input for the event, which already is Claude Code's wire. */
  own?: Json;
  officeTools?: ReadonlySet<string>;
  signal?: AbortSignal;
}

export interface PreHooks {
  stop?: { answer: "deny" | "ask"; words: string };
  /** Words of hooks that let the call go on with another non-zero exit: the session reads them with the call. */
  notes: string[];
}

export interface PostHooks {
  fail?: string;
  context: string[];
  notes: string[];
}

/** A hook's name in what the session reads: its command, cut. */
const named = (hook: KeptHook) => (hook.command.length > 80 ? `${hook.command.slice(0, 77)}...` : hook.command);

function covering(runs: HookRuns, event: CallEvent, tool: string): KeptHook[] {
  return runs.hooks.filter((hook) => hook.event === event && matches(hook.matcher, tool));
}

/** What a hook reads at one call, and where it runs. */
function atCall(call: HookCall, wire: WireCall, event: CallEvent, env: HookContext["env"], after: { response?: unknown; error?: string } = {}) {
  const input = hookInput({
    event, call: wire, cwd: call.cwd, sessionId: call.sessionId, ...after,
    ...(call.transcriptPath ? { transcriptPath: call.transcriptPath } : {}), ...(call.toolUseId ? { toolUseId: call.toolUseId } : {}), ...(call.own ? { own: call.own } : {}),
  });
  return { input, context: { cwd: call.cwd, env, ...(call.projectDir ? { projectDir: call.projectDir } : {}), ...(call.signal ? { signal: call.signal } : {}) } };
}

/** Runs every hook before a call that covers it, at once, as Claude Code runs a set. */
export async function beforeCall(runs: HookRuns, call: HookCall, env: HookContext["env"]): Promise<PreHooks> {
  const wire = wireCall(call.harness, call.cwd, call.tool, call.input, call.officeTools);
  const set = covering(runs, "PreToolUse", wire.tool);
  if (set.length === 0) return { notes: [] };
  const { input, context } = atCall(call, wire, "PreToolUse", env);
  const answers = await Promise.all(set.map(async (hook) => ({ hook, answer: preAnswer(await runHook(hook, input, { ...context, tree: runs.tree })) })));
  const notes = answers.flatMap(({ hook, answer }) => (answer.kind === "note" ? [`${named(hook)}: ${answer.words}`] : []));
  const stops = answers.filter(({ answer }) => answer.kind === "deny" || answer.kind === "failed");
  const asks = answers.filter(({ answer }) => answer.kind === "ask");
  const chosen = stops.length > 0 ? stops : asks;
  if (chosen.length === 0) return { notes };
  const words = chosen.map(({ hook, answer }) => `${named(hook)}: ${"words" in answer ? answer.words : ""}`).join("\n");
  return { stop: { answer: stops.length > 0 ? "deny" : "ask", words }, notes };
}

/** Runs every hook after a call that covers it, with what the call answered. */
export async function afterCall(runs: HookRuns, call: HookCall, response: unknown, env: HookContext["env"]): Promise<PostHooks> {
  const wire = wireCall(call.harness, call.cwd, call.tool, call.input, call.officeTools);
  const set = covering(runs, "PostToolUse", wire.tool);
  if (set.length === 0) return { context: [], notes: [] };
  const { input, context } = atCall(call, wire, "PostToolUse", env, { response });
  const answers = await Promise.all(set.map(async (hook) => ({ hook, answer: postAnswer(await runHook(hook, input, { ...context, tree: runs.tree })) })));
  const failed = answers.filter(({ answer }) => answer.kind === "block" || answer.kind === "failed");
  return {
    ...(failed.length ? { fail: failed.map(({ hook, answer }) => `${named(hook)}: ${"words" in answer ? answer.words : ""}`).join("\n") } : {}),
    context: answers.flatMap(({ answer }) => (answer.kind === "context" ? [answer.words] : "context" in answer && answer.context ? [answer.context] : [])),
    notes: answers.flatMap(({ hook, answer }) => (answer.kind === "note" ? [`${named(hook)}: ${answer.words}`] : [])),
  };
}

/**
 * Runs every hook after a call that failed that covers it, with the error it failed with, as Claude Code runs
 * `PostToolUseFailure` in place of `PostToolUse`: what they add reaches the model with the error; none fails it again.
 */
export async function afterFailure(runs: HookRuns, call: HookCall, error: string, env: HookContext["env"]): Promise<PostHooks> {
  const wire = wireCall(call.harness, call.cwd, call.tool, call.input, call.officeTools);
  const set = covering(runs, "PostToolUseFailure", wire.tool);
  if (set.length === 0) return { context: [], notes: [] };
  const { input, context } = atCall(call, wire, "PostToolUseFailure", env, { error });
  const answers = await Promise.all(set.map(async (hook) => ({ hook, answer: failureAnswer(await runHook(hook, input, { ...context, tree: runs.tree })) })));
  return {
    context: answers.flatMap(({ answer }) => (answer.kind === "context" ? [answer.words] : [])),
    notes: answers.flatMap(({ hook, answer }) => (answer.kind === "note" ? [`${named(hook)}: ${answer.words}`] : [])),
  };
}

/** What the session reads before a call from hooks that let it go on with another non-zero exit. */
export function beforeWords(notes: readonly string[]): string | undefined {
  return notes.length ? notes.map((note) => `A project hook said before this call: ${note}`).join("\n") : undefined;
}

/** What the session reads with a call's result after its hooks: a failed result first, then their added words. */
export function afterWords(after: PostHooks): string | undefined {
  const lines: string[] = [];
  if (after.fail) lines.push(`A project hook failed this call's result after it ran, so treat the call as failed: ${after.fail}`);
  for (const words of after.context) lines.push(`A project hook added: ${words}`);
  for (const note of after.notes) lines.push(`A project hook said: ${note}`);
  return lines.length ? lines.join("\n") : undefined;
}

/**
 * How long claude waits, in seconds, for the office to answer a hook that refuses the call when it fails, whatever the hook
 * itself may take: the office ends a hung one at the hook's own limit, so this one only counts while no office is there.
 * Long, because a returning office ends the wait at once (seen live: claude is told to retry the call), and because two
 * refusals can make claude end its turn, with nothing to wake it again: an office slow to restart should not cost a turn.
 */
export const OFFICE_AWAY_SECONDS = 180;

/** The longest any hook of a set may run, in seconds: the set runs at once, so the callback waits that long. */
export function longest(runs: HookRuns, event: HookEvent): number {
  return Math.max(0, ...runs.hooks.filter((hook) => hook.event === event).map((hook) => hook.timeout));
}

/** Whether a set runs any hook of an event. */
export function runsAt(runs: HookRuns, event: HookEvent): boolean {
  return runs.hooks.some((hook) => hook.event === event);
}

/** A turn event's hook input as Claude Code gives it: the session, where it runs, the event, and the event's own fields. */
export function turnInput(event: TurnEvent, session: { sessionId: string; cwd: string; transcriptPath?: string }, fields: Json): Json {
  return { session_id: session.sessionId, ...(session.transcriptPath ? { transcript_path: session.transcriptPath } : {}), cwd: session.cwd, hook_event_name: event, ...fields };
}

export type PromptAnswer =
  | { kind: "none" }
  | { kind: "context" | "block"; words: string }
  /** Another non-zero exit, or it did not finish: the prompt goes on, and the hook's words are reported. */
  | { kind: "note"; words: string };

/**
 * A hook's answer at a prompt, as Claude Code reads it: exit 2, `decision: block` or `continue: false` blocks the prompt; its
 * `additionalContext`, or plain output that is not JSON, reaches the model with the prompt.
 */
export function promptAnswer(end: HookEnd): PromptAnswer {
  if (!end.ran) return { kind: "note", words: unfinished(end) };
  if (end.code === 2) return { kind: "block", words: said({ stdout: "", stderr: end.stderr }) };
  if (end.code !== 0) return { kind: "note", words: said(end) };
  const out = parsed(end.stdout);
  if (!out) return end.stdout.trim() ? { kind: "context", words: end.stdout.trim() } : { kind: "none" };
  if (out.continue === false) return { kind: "block", words: str(out.stopReason) ?? str(out.reason) ?? NO_REASON };
  if (out.decision === "block") return { kind: "block", words: str(out.reason) ?? NO_REASON };
  const context = str(record(out.hookSpecificOutput).additionalContext);
  return context ? { kind: "context", words: context } : { kind: "none" };
}

export type StopAnswer =
  | { kind: "none" }
  /** Exit 2 or `decision: block`: the turn goes on, the model reading these words. */
  | { kind: "go-on"; words: string }
  /** `additionalContext`: feedback the turn goes on with. */
  | { kind: "context"; words: string }
  /** `continue: false`: the session stops, whatever another hook asked. */
  | { kind: "halt"; words: string }
  | { kind: "note"; words: string };

/** A hook's answer at a stop, as Claude Code reads it. */
export function stopAnswer(end: HookEnd): StopAnswer {
  if (!end.ran) return { kind: "note", words: unfinished(end) };
  if (end.code === 2) return { kind: "go-on", words: said({ stdout: "", stderr: end.stderr }) };
  if (end.code !== 0) return { kind: "note", words: said(end) };
  const out = parsed(end.stdout);
  if (!out) return { kind: "none" };
  if (out.continue === false) return { kind: "halt", words: str(out.stopReason) ?? "" };
  if (out.decision === "block") return { kind: "go-on", words: str(out.reason) ?? NO_REASON };
  const context = str(record(out.hookSpecificOutput).additionalContext);
  return context ? { kind: "context", words: context } : { kind: "none" };
}

/**
 * What a turn event's matcher is read against, as Claude Code reads it: a child agent's type at its stop, the error's kind
 * at a turn that failed, the reason at a session's end. Claude Code reads no matcher at a prompt or a stop, so each hook runs
 * at every one.
 */
function matchedBy(event: TurnEvent, input: Json): string | null {
  if (event === "SubagentStop") return str(input.agent_type) ?? "";
  if (event === "StopFailure") return str(input.error) ?? "";
  if (event === "SessionEnd") return str(input.reason) ?? "";
  return null;
}

/** The hooks of a turn event the set runs for this input. */
function hooksAt(runs: HookRuns, event: TurnEvent, input: Json): KeptHook[] {
  const query = matchedBy(event, input);
  return runs.hooks.filter((hook) => hook.event === event && (query === null || matches(hook.matcher, query)));
}

/** Runs every hook of a turn event at once with the same input, each with its answer. */
async function runTurn<A>(runs: HookRuns, event: TurnEvent, input: Json, context: Omit<HookContext, "tree">, answer: (end: HookEnd) => A): Promise<{ hook: KeptHook; answer: A }[]> {
  const set = hooksAt(runs, event, input);
  return Promise.all(set.map(async (hook) => ({ hook, answer: answer(await runHook(hook, input, { ...context, tree: runs.tree })) })));
}

const noted = (answers: { hook: KeptHook; answer: { kind: string; words?: string } }[]) =>
  answers.flatMap(({ hook, answer }) => (answer.kind === "note" ? [`${named(hook)}: ${answer.words}`] : []));

export interface PromptHooks {
  /** Why the prompt is blocked: every blocking hook's words. */
  block?: string;
  /** What reaches the model with the prompt, each hook's own. */
  context: string[];
  /** Hooks that did not finish or exited otherwise: reported, the prompt goes on. */
  notes: string[];
}

/** Runs the set's hooks at a prompt. `input` is Claude Code's UserPromptSubmit input (`turnInput`). */
export async function atPrompt(runs: HookRuns, input: Json, context: Omit<HookContext, "tree">): Promise<PromptHooks> {
  const answers = await runTurn(runs, "UserPromptSubmit", input, context, promptAnswer);
  const blocks = answers.filter(({ answer }) => answer.kind === "block");
  return {
    ...(blocks.length ? { block: blocks.map(({ hook, answer }) => `${named(hook)}: ${"words" in answer ? answer.words : ""}`).join("\n") } : {}),
    context: answers.flatMap(({ answer }) => (answer.kind === "context" ? [answer.words] : [])),
    notes: noted(answers),
  };
}

export interface StopHooks {
  /** A hook said the session stops (`continue: false`), with its words if any: nothing goes on. */
  halt?: string;
  /** Every hook's words asking the turn to go on. */
  goOn?: string;
  context: string[];
  notes: string[];
}

/**
 * Runs the set's hooks at a stop: the session's (`Stop`) or a child agent's (`SubagentStop`, matched against its type), each
 * as Claude Code reads it, the turn or the child going on when a hook asks. `input` is Claude Code's input for the event.
 */
export async function atStop(runs: HookRuns, input: Json, context: Omit<HookContext, "tree">, event: "Stop" | "SubagentStop" = "Stop"): Promise<StopHooks> {
  const answers = await runTurn(runs, event, input, context, stopAnswer);
  const halts = answers.filter(({ answer }) => answer.kind === "halt");
  const goOn = answers.filter(({ answer }) => answer.kind === "go-on");
  return {
    ...(halts.length ? { halt: halts.map(({ answer }) => ("words" in answer ? answer.words : "")).filter(Boolean).join("\n") } : {}),
    ...(goOn.length ? { goOn: goOn.map(({ answer }) => ("words" in answer ? answer.words : "")).join("\n") } : {}),
    context: answers.flatMap(({ answer }) => (answer.kind === "context" ? [answer.words] : [])),
    notes: noted(answers),
  };
}

/**
 * Runs the set's hooks at a turn that failed (`StopFailure`, matched against the error's kind) or at a session's end
 * (`SessionEnd`, against its reason), whose answers change nothing, as in Claude Code: what is reported of hooks that did not
 * finish or exited otherwise. `input` is Claude Code's input for the event.
 */
export async function atEnd(runs: HookRuns, input: Json, context: Omit<HookContext, "tree">, event: "StopFailure" | "SessionEnd" = "SessionEnd"): Promise<string[]> {
  const answers = await runTurn(runs, event, input, context, (end): { kind: string; words?: string } => {
    if (!end.ran) return { kind: "note", words: unfinished(end) };
    return end.code === 0 ? { kind: "none" } : { kind: "note", words: said(end) };
  });
  return noted(answers);
}

/** How a turn Pi ended on an error is named to a hook: Pi says only its error's words, so its kind is Claude Code's `unknown`. */
export const PI_STOP_FAILURE = "unknown";

/** The words a prompt a project hook blocked is refused with. */
export const promptBlockedWords = (block: string) => `A project hook blocked this prompt:\n${block}`;

/**
 * What the office's Pi extension says when a project hook blocked one of the office's deliveries, so the session's driver
 * refuses that delivery at once with the hook's words rather than waiting for a receipt that cannot come.
 */
export const piPromptBlocked = (uuid: string, block: string) => `A project hook blocked the office's delivery ${uuid}:\n${block}`;
const PI_PROMPT_BLOCKED = /^A project hook blocked the office's delivery ([^\s:]+):\n([\s\S]*)$/;

/** The delivery a project hook blocked, from what the office's Pi extension said, or null. */
export function piPromptBlockedOf(message: string): { uuid: string; block: string } | null {
  const m = PI_PROMPT_BLOCKED.exec(message);
  return m ? { uuid: m[1]!, block: m[2]! } : null;
}
