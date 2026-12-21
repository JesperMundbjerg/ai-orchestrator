// A harness session's own record read back as run events (measure.ts): Claude Code's transcript, Pi's session file
// and Codex's rollout, one line at a time, so a long file is read in passes from a byte offset. Nothing here keeps text:
// a tool call's command is handed to the phase rules and dropped, a tool's output is scanned for a queue wait and dropped.
//
// Claude: the line shapes follow infinitary's reader (src/core/observe/claudeTranscript.ts: one line per content block,
// usage once per message id, `isApiErrorMessage` as the error channel, `isMeta` and sidechain lines skipped; and its
// `usageOf` field names), commit 97945c37, MIT © 2026 Infinitary Labs, Inc. (THIRD_PARTY_NOTICES.md). A run's edges are
// FysikLab's hooks as the transcript records them: a typed prompt opens one (UserPromptSubmit), the Stop hook's
// `stop_hook_summary` line, or else `turn_duration`, closes it (Stop), a background command ends at the task
// notification queued for it (FysikLab lifecycle.mjs noteBackgroundEnds), and a child agent is its own
// `subagents/agent-<id>.jsonl`, named by the `.meta.json` beside it (FysikLab transcript.mjs).
// Pi: infinitary's session reader (src/core/observe/transcript.ts `sessionJsonl`, src/core/pi/piEvents.ts
// `usageFromMessage`), same commit and notice: `message` lines by role, usage {input, output, cacheRead, cacheWrite}.
// Codex: the rollout lines the office's usage.ts already reads (session_meta, token_count), plus task and tool events.

import { OFFICE_TOOLS } from "../../shared/office-tools.ts";
import { count, usageTotals as totals, type ChildRun, type RunEvent, type UsageEntry } from "./measure.ts";

/** What a reader carries between passes, as JSON. */
export interface ReaderState {
  /** The working folder the session's record names, once seen. */
  cwd: string | null;
  /** Claude: the transcript says where each prompt came from (`promptSource`), as Claude Code has since 2026. */
  sources?: boolean;
  /** Codex: the last cumulative total, so a repeated token_count is counted once. */
  lastTotal?: number | null;
  /** Codex: a turn is open. */
  open?: boolean;
}

export type Harness = "claude" | "pi" | "codex";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const time = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const at = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(at) ? at : null;
};
const parse = (line: string): Json | null => {
  try {
    return obj(JSON.parse(line));
  } catch {
    return null;
  }
};
/** A content block list's text, for scanning only. */
const textOf = (content: unknown): string =>
  typeof content === "string" ? content
  : Array.isArray(content) ? content.map((b) => (typeof b === "string" ? b : str(obj(b)?.text) ?? "")).join("\n") : "";
/** A command as one string: Codex gives an argv list. */
const commandOf = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? v.filter((w) => typeof w === "string").join(" ") : "");

// ---- Claude Code -------------------------------------------------------------------------------------------------

/**
 * A prompt, where Claude Code runs UserPromptSubmit: a user line that is not a tool's result and says where it came from
 * (typed, sdk, or the client's own: a peer's message, a task notification, an auto-continuation), except a prompt that
 * was queued while the agent worked, which opened its run when it was submitted (see the queue below). A transcript
 * from before `promptSource` counts every user line the client did not inject.
 */
function claudePrompt(entry: Json, state: ReaderState): boolean {
  const content = obj(entry.message)?.content;
  if (Array.isArray(content) && content.some((b) => obj(b)?.type === "tool_result")) return false;
  if (typeof content !== "string" && !Array.isArray(content)) return false;
  if (typeof entry.promptSource === "string") {
    state.sources = true;
    return entry.promptSource !== "queued";
  }
  return !state.sources && entry.isMeta !== true;
}

/** A queued line the client wrote itself, never typed: a task notification, a peer's or another session's message. */
const CLIENT_QUEUED = /^\s*(?:<task-notification|<agent-message|<cross-session-message|<system-reminder|\[Cross-session)/;

function claudeUsage(message: Json, fallback: string): UsageEntry | null {
  const u = obj(message.usage);
  if (!u) return null;
  return { id: str(message.id) ?? fallback, model: str(message.model),
    input: count(u.input_tokens), output: count(u.output_tokens), cacheWrite: count(u.cache_creation_input_tokens), cacheRead: count(u.cache_read_input_tokens) };
}

export function claudeLine(line: string, state: ReaderState): RunEvent[] {
  if (!line.includes('"type"')) return [];
  const entry = parse(line);
  if (!entry || entry.isSidechain === true) return [];
  const at = time(entry.timestamp);
  if (at === null) return [];
  if (!state.cwd && typeof entry.cwd === "string") state.cwd = entry.cwd;
  const type = entry.type;
  if (type === "system") {
    const subtype = entry.subtype;
    if (subtype === "stop_hook_summary" || subtype === "turn_duration") return [{ type: "agent_end", at }];
    return [];
  }
  if (type === "queue-operation") {
    // While the agent works, what arrives is queued. A typed prompt runs UserPromptSubmit when it is submitted, so its
    // run opens at the enqueue; one the client wrote opens a run when it is absorbed mid-turn, or as the user line it
    // becomes after the turn. A task notification's enqueue is also when its background command ended.
    const text = textOf(entry.content);
    if (entry.operation === "enqueue") {
      const call = /<task-notification>[\s\S]*?<tool-use-id>([^<]+)<\/tool-use-id>/.exec(text)?.[1];
      if (call) return [{ type: "background_done", at, id: call }];
      return text.trim() && !CLIENT_QUEUED.test(text) ? [{ type: "agent_start", at }] : [];
    }
    if (entry.operation === "remove" && entry.reason === "absorbed_mid_turn" && CLIENT_QUEUED.test(text)) return [{ type: "agent_start", at }];
    return [];
  }
  const message = obj(entry.message);
  if (!message) return [];
  if (type === "user") {
    if (claudePrompt(entry, state)) return [{ type: "agent_start", at }];
    const events: RunEvent[] = [];
    const agentId = str(obj(entry.toolUseResult)?.agentId);
    for (const block of Array.isArray(message.content) ? message.content : []) {
      const b = obj(block);
      if (b?.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
      events.push({ type: "tool_end", at, id: b.tool_use_id, error: b.is_error === true, output: textOf(b.content) });
      if (agentId) events.push({ type: "child", at, id: agentId });
    }
    return events;
  }
  if (type === "assistant") {
    const events: RunEvent[] = [];
    const usage = claudeUsage(message, str(entry.uuid) ?? String(at));
    if (usage) events.push({ type: "message", at, usage });
    // A turn the API failed ends there with an error (FysikLab's StopFailure); no Stop hook runs after it.
    if (entry.isApiErrorMessage === true) events.push({ type: "agent_end", at, error: true });
    for (const block of Array.isArray(message.content) ? message.content : []) {
      const b = obj(block);
      if (b?.type !== "tool_use" || typeof b.id !== "string") continue;
      const input = obj(b.input) ?? {};
      const name = (str(b.name) ?? "").toLowerCase();
      events.push({ type: "tool_start", at, id: b.id, name, command: commandOf(input.command), background: input.run_in_background === true,
        message: str(message.id) ?? str(entry.requestId) ?? undefined, safe: CLAUDE_SAFE.has(name), ...(name.startsWith("mcp__office__") ? { office: true } : {}),
        ...(typeof entry.cwd === "string" && entry.cwd !== state.cwd ? { cwd: entry.cwd } : {}) });
    }
    return events;
  }
  return [];
}

/** Claude Code's tools that run beside each other (concurrency-safe): reads, searches and child agents. */
const CLAUDE_SAFE = new Set(["read", "glob", "grep", "ls", "webfetch", "websearch", "toolsearch", "agent", "task", "notebookread"]);

/** A child agent measured from its own transcript's lines: model, duration, usage and tool uses. */
export function claudeChild(lines: Iterable<string>, name: string): ChildRun {
  const entries: UsageEntry[] = [];
  const times: number[] = [];
  let toolUses = 0;
  let model: string | null = null;
  for (const line of lines) {
    const entry = parse(line);
    if (!entry) continue;
    const at = time(entry.timestamp);
    if (at !== null) times.push(at);
    const message = obj(entry.message);
    if (entry.type !== "assistant" || !message) continue;
    const usage = claudeUsage(message, str(entry.uuid) ?? String(at));
    if (usage) { entries.push(usage); model = usage.model ?? model; }
    for (const b of Array.isArray(message.content) ? message.content : []) if (obj(b)?.type === "tool_use") toolUses++;
  }
  return { name, model, durationMs: times.length ? Math.max(...times) - Math.min(...times) : null, usage: entries.length ? totals(entries) : null, toolUses };
}


// ---- Pi ----------------------------------------------------------------------------------------------------------

const PI_ENDS = new Set(["stop", "error", "aborted", "length"]);
/** The office's tools as the office's Pi extension registers them (talk v2): the catalogue's own names, no prefix. */
const PI_OFFICE = new Set(OFFICE_TOOLS.map((t) => t.name.toLowerCase()));

export function piLine(line: string, state: ReaderState): RunEvent[] {
  const entry = parse(line);
  if (!entry) return [];
  if (entry.type === "session") {
    if (typeof entry.cwd === "string") state.cwd = entry.cwd;
    return [];
  }
  if (entry.type !== "message") return [];
  const message = obj(entry.message);
  if (!message) return [];
  const at = time(entry.timestamp) ?? time(message.timestamp);
  if (at === null) return [];
  const role = message.role;
  if (role === "user") return [{ type: "agent_start", at }];
  if (role === "toolResult") {
    const id = str(message.toolCallId);
    return id ? [{ type: "tool_end", at, id, error: message.isError === true, output: textOf(message.content) }] : [];
  }
  if (role !== "assistant") return [];
  const events: RunEvent[] = [];
  const u = obj(message.usage);
  const stopReason = str(message.stopReason) ?? "";
  if (u) {
    const id = `${str(message.provider) ?? ""}/${str(message.model) ?? ""}/${str(message.responseId) ?? str(entry.id) ?? String(at)}`;
    events.push({ type: "message", at, usage: { id, model: str(message.model), input: count(u.input), output: count(u.output), cacheWrite: count(u.cacheWrite), cacheRead: count(u.cacheRead) },
      ...(stopReason === "error" || stopReason === "aborted" ? { error: true } : {}) });
  }
  for (const block of Array.isArray(message.content) ? message.content : []) {
    const b = obj(block);
    if (b?.type !== "toolCall" || typeof b.id !== "string") continue;
    const args = obj(b.arguments) ?? {};
    const name = (str(b.name) ?? "").toLowerCase();
    events.push({ type: "tool_start", at, id: b.id, name, command: commandOf(args.command), background: args.run_in_background === true, ...(PI_OFFICE.has(name) ? { office: true } : {}) });
  }
  if (PI_ENDS.has(stopReason)) events.push({ type: "agent_end", at, ...(stopReason === "error" || stopReason === "aborted" ? { error: true } : {}) });
  return events;
}

// ---- Codex -------------------------------------------------------------------------------------------------------

export function codexLine(line: string, state: ReaderState): RunEvent[] {
  const entry = parse(line);
  if (!entry) return [];
  const payload = obj(entry.payload);
  const at = time(entry.timestamp);
  if (!payload || at === null) return [];
  const kind = payload.type;
  if (entry.type === "session_meta") {
    if (typeof payload.cwd === "string") state.cwd = payload.cwd;
    return [];
  }
  if (entry.type === "event_msg") {
    if (kind === "task_started" || (kind === "user_message" && !state.open)) { state.open = true; return [{ type: "agent_start", at }]; }
    if (kind === "task_complete" || kind === "turn_aborted") { state.open = false; return [{ type: "agent_end", at }]; }
    if (kind !== "token_count") return [];
    const info = obj(payload.info);
    const last = obj(info?.last_token_usage);
    if (!last) return [];
    const total = count(obj(info?.total_token_usage)?.total_tokens);
    if (total !== null) {
      if (total === state.lastTotal) return [];
      state.lastTotal = total;
    }
    const input = count(last.input_tokens), cached = count(last.cached_input_tokens) ?? 0;
    // OpenAI reports no cache writes: zero is what was written, not a stand-in for an unknown.
    return [{ type: "message", at, usage: { id: `codex/${at}/${total ?? ""}`, model: null, input: input === null ? null : Math.max(0, input - cached),
      output: count(last.output_tokens), cacheWrite: count(last.cache_write_input_tokens) ?? 0, cacheRead: cached } }];
  }
  if (entry.type !== "response_item") return [];
  const id = str(payload.call_id);
  if (!id) return [];
  if (kind === "function_call" || kind === "custom_tool_call" || kind === "local_shell_call") {
    let args: Json = {};
    if (typeof payload.arguments === "string") args = parse(payload.arguments) ?? {};
    const command = commandOf(args.command ?? args.cmd ?? obj(payload.action)?.command ?? payload.input);
    return [{ type: "tool_start", at, id, name: (str(payload.name) ?? "shell").toLowerCase(), command, background: false }];
  }
  if (kind === "function_call_output" || kind === "custom_tool_call_output") {
    const output = obj(payload.output);
    return [{ type: "tool_end", at, id, error: false, output: typeof payload.output === "string" ? payload.output : str(output?.content) ?? "" }];
  }
  return [];
}

/** The line reader for a harness. */
export function lineReader(harness: Harness): (line: string, state: ReaderState) => RunEvent[] {
  return harness === "claude" ? claudeLine : harness === "pi" ? piLine : codexLine;
}
