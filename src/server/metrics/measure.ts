// One run measured from its events: wall-clock time while the agent works, split into phases by the tool calls open at
// each moment, and provider-reported tokens. Ported from FysikLab's space-app/lib/dev/metrics/core.mjs (newMetrics,
// advance, the event handlers, toolMs, gateBreakdown, metricsSummary) and usage.mjs (usageEntry, usageTotals),
// space-shuttle 2026-12-15, copied in, never imported. FysikLab feeds them hook events as they happen; the office feeds
// the same events read back from a session's own records (readers.ts), each at the time its record carries.
//
// Kept as FysikLab has them: parallel tools counted once by priority (commit > checks > review > apply > setup > wait),
// time with no tool open is model time (`otherMs`), idle time is excluded; unknown counts are null, never 0, and a
// child without measured usage makes the run's total null; cache reads are kept apart and out of the total. Never kept:
// model text, tool arguments or the command (a check keeps only its kind and npm script name).

import { PHASES, PRIORITY, toolPhase, gateKind, type Phase } from "./phases.ts";

/** One provider-reported message's usage. `id` deduplicates: a streamed message is written several times. */
export interface UsageEntry {
  id: string;
  model: string | null;
  input: number | null;
  output: number | null;
  cacheWrite: number | null;
  cacheRead: number | null;
}

export interface UsageTotals {
  messages: number;
  input: number | null;
  output: number | null;
  cacheWrite: number | null;
  cacheRead: number | null;
  /** input + output + cache writes; null when any of those is unknown for any message. Cache reads are not in it. */
  tokens: number | null;
}

/** A count as reported, or null when it is missing or not a count. */
export const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);

/** Messages deduplicated by id (keeping each count's largest), then summed; a sum with any unknown is unknown. */
export function usageTotals(entries: readonly UsageEntry[]): UsageTotals {
  const unique = new Map<string, UsageEntry>();
  const keys = ["input", "output", "cacheWrite", "cacheRead"] as const;
  for (const entry of entries) {
    const old = unique.get(entry.id);
    if (!old) { unique.set(entry.id, entry); continue; }
    const merged: UsageEntry = { ...entry };
    for (const key of keys) merged[key] = old[key] == null ? entry[key] : entry[key] == null ? old[key] : Math.max(old[key]!, entry[key]!);
    unique.set(entry.id, merged);
  }
  const rows = [...unique.values()];
  const sum = (key: (typeof keys)[number]) => (rows.length && rows.every((r) => r[key] != null) ? rows.reduce((n, r) => n + r[key]!, 0) : null);
  const input = sum("input"), output = sum("output"), cacheWrite = sum("cacheWrite"), cacheRead = sum("cacheRead");
  return { messages: rows.length, input, output, cacheWrite, cacheRead, tokens: input == null || output == null || cacheWrite == null ? null : input + output + cacheWrite };
}

/** A child agent a run started, as its own record measured it; `usage` null when nothing of it could be read. */
export interface ChildRun {
  name: string;
  model: string | null;
  durationMs: number | null;
  usage: UsageTotals | null;
  toolUses: number;
}

interface ToolRow {
  phase: Phase;
  startedAt: number;
  endedAt: number | null;
  /** Written but not yet running: it waits for an earlier call of its message (see `tool_start`). */
  queued?: boolean;
  /** The message that asked for it, and whether it may run beside others, while it is queued. */
  message?: string;
  safe?: boolean;
  doneAt?: number;
  background?: boolean;
  kind?: string;
  script?: string;
  error?: boolean;
  queueMs?: number;
  /** One of the office's own tools (talk v2), or Claude Code's ToolSearch. */
  office?: boolean;
  search?: boolean;
}

/** A run's measurement state, serializable (a session read in passes keeps its open run between them). */
export interface RunState {
  startedAt: number;
  updatedAt: number;
  running: boolean;
  status: string;
  phases: Record<Phase, number>;
  tools: Record<string, ToolRow>;
  messages: Record<string, UsageEntry>;
  /** Child agents by agent id, measured when the run is summarized (a child still working has nothing final yet). */
  children: Record<string, ChildRun | null>;
  turns: number;
  gateInvocations: number;
  errors: number;
  model: string | null;
}

/** What a session's records say happened, in order. */
export type RunEvent =
  | { type: "agent_start"; at: number }
  | { type: "agent_end"; at: number; error?: boolean }
  | { type: "shutdown"; at: number }
  | { type: "message"; at: number; usage: UsageEntry; error?: boolean }
  | { type: "tool_start"; at: number; id: string; name: string; command: string; background: boolean; message?: string; safe?: boolean; office?: boolean; cwd?: string }
  | { type: "tool_end"; at: number; id: string; error: boolean; output: string }
  | { type: "background_done"; at: number; id: string }
  | { type: "child"; at: number; id: string };

export function newRun(at: number): RunState {
  return { startedAt: at, updatedAt: at, running: false, status: "idle", phases: Object.fromEntries(PHASES.map((p) => [p, 0])) as Record<Phase, number>,
    tools: {}, messages: {}, children: {}, turns: 0, gateInvocations: 0, errors: 0, model: null };
}

/** Charges the time since the last event to the highest-priority phase open, while the agent works. */
function advance(state: RunState, now: number): void {
  if (state.running) {
    const open = Object.values(state.tools).filter((t) => t.endedAt == null && !t.queued).map((t) => t.phase);
    const phase = PRIORITY.find((p) => open.includes(p)) ?? "otherMs";
    state.phases[phase] += Math.max(0, now - state.updatedAt);
  }
  state.updatedAt = Math.max(state.updatedAt, now);
}

function stop(state: RunState, now: number, interrupted: boolean, error: boolean): void {
  state.running = false;
  state.status = interrupted ? "interrupted" : error ? "error" : "idle";
  for (const tool of Object.values(state.tools)) {
    if (tool.endedAt == null) tool.endedAt = now;
    if (tool.queued) { tool.startedAt = now; delete tool.queued; }
  }
}

/**
 * Milliseconds a call waited for check slots: the sum of FysikLab's check queue's "acquired slot after Nms" lines in its
 * output, null when it printed none. Only the number is kept, never the output.
 */
function queueWaitMs(output: string): number | null {
  const waits = [...output.matchAll(/\[checks\] \S+ acquired slot after (\d+)ms/g)].map((m) => Number(m[1]));
  return waits.length ? waits.reduce((a, b) => a + b, 0) : null;
}

/** Applies one event to a run. `checks` are the project's own check commands, `scripts` its package.json script names. */
export function runEvent(state: RunState, event: RunEvent, checks: readonly string[] = [], scripts: readonly string[] = []): void {
  // FysikLab notes usage, a background command's end and a child without moving the run's clock: none opens or closes
  // a phase, and after the turn's end one would otherwise stretch the run to the note's time.
  if (event.type !== "message" && event.type !== "background_done" && event.type !== "child") advance(state, event.at);
  switch (event.type) {
    case "agent_start":
      state.running = true;
      state.status = "working";
      state.turns++;
      return;
    case "agent_end":
      if (event.error) state.errors++;
      stop(state, event.at, false, event.error === true);
      return;
    case "shutdown":
      if (state.running) stop(state, event.at, true, false);
      return;
    case "message":
      // FysikLab counts a message written since the run started (nativeUsageMessages' `since`).
      if (event.at < state.startedAt) return;
      state.messages[event.usage.id] = mergeEntry(state.messages[event.usage.id], event.usage);
      if (event.usage.model) state.model = event.usage.model;
      if (event.error) { state.errors++; state.status = "error"; }
      return;
    case "tool_start": {
      if (state.tools[event.id]) return;
      const phase = toolPhase(event.name, event.command, checks);
      const gate = phase === "gatesMs" ? gateKind(event.command, checks, scripts) : null;
      const tool: ToolRow = { phase, startedAt: event.at, endedAt: null, ...(event.background ? { background: true } : {}),
        ...(event.office ? { office: true } : {}), ...(event.name === "toolsearch" ? { search: true } : {}),
        ...(gate ? { kind: gate.kind, ...(gate.script ? { script: gate.script } : {}) } : {}) };
      // Claude Code runs a message's calls in order, side by side only while every running one may (a read, a search,
      // a child agent): a later call is written at once but starts, and runs PreToolUse, when the ones before it end.
      if (event.message) {
        const before = Object.values(state.tools).filter((t) => t.message === event.message && t.endedAt == null);
        if (before.some((t) => t.queued) || before.some((t) => !(t.safe && event.safe))) tool.queued = true;
        tool.message = event.message;
        tool.safe = event.safe === true;
      }
      state.tools[event.id] = tool;
      if (phase === "gatesMs") state.gateInvocations++;
      return;
    }
    case "tool_end": {
      const tool = state.tools[event.id];
      if (!tool) return;
      tool.endedAt = event.at;
      if (tool.queued) tool.startedAt = event.at;
      delete tool.queued;
      if (tool.message) startQueued(state, tool.message, event.at);
      tool.error = event.error;
      const waited = queueWaitMs(event.output);
      if (waited != null) tool.queueMs = waited;
      return;
    }
    case "background_done": {
      const tool = state.tools[event.id];
      if (tool?.background && tool.doneAt == null) tool.doneAt = Math.max(event.at, tool.startedAt);
      return;
    }
    case "child":
      if (!(event.id in state.children)) state.children[event.id] = null;
      return;
  }
}

/** The queued calls of a message that may start now, in order: the first that must wait holds the rest. */
function startQueued(state: RunState, message: string, at: number): void {
  const mine = Object.values(state.tools).filter((t) => t.message === message && t.endedAt == null);
  for (const tool of mine) {
    if (!tool.queued) continue;
    const running = mine.filter((t) => !t.queued);
    if (running.length && !(tool.safe && running.every((t) => t.safe))) break;
    tool.queued = false;
    tool.startedAt = Math.max(tool.startedAt, at);
  }
}

/** A streamed message's rows can straddle reads: keep each count's largest. */
function mergeEntry(old: UsageEntry | undefined, entry: UsageEntry): UsageEntry {
  if (!old) return entry;
  const merged: UsageEntry = { ...entry, model: entry.model ?? old.model };
  for (const key of ["input", "output", "cacheWrite", "cacheRead"] as const) merged[key] = old[key] == null ? entry[key] : entry[key] == null ? old[key] : Math.max(old[key]!, entry[key]!);
  return merged;
}

/** How long a tool's command ran: to `doneAt` for a background call, else to its return. */
const toolMs = (tool: ToolRow): number => Math.max(0, (tool.doneAt ?? tool.endedAt ?? tool.startedAt) - tool.startedAt);

export interface GateGroup {
  calls: number;
  ms: number;
  queuedCalls?: number;
  queueMs?: number;
}

/** Check calls and minutes grouped by kind or script; a call without one is grouped under `missing`. */
function gateBreakdown(tools: Record<string, ToolRow>, key: "kind" | "script", missing: string): Record<string, GateGroup> {
  const groups: Record<string, GateGroup> = {};
  for (const tool of Object.values(tools)) {
    if (tool.phase !== "gatesMs") continue;
    const row = groups[tool[key] ?? missing] ??= { calls: 0, ms: 0 };
    row.calls++;
    row.ms += toolMs(tool);
    if (tool.queueMs != null) { row.queuedCalls = (row.queuedCalls ?? 0) + 1; row.queueMs = (row.queueMs ?? 0) + tool.queueMs; }
  }
  return groups;
}

/** What a run did with the office's tools: ToolSearch calls (how a deferred tool is found), office calls, and failed ones. */
function officeCounts(tools: Record<string, ToolRow>): RunSummary["office"] {
  const rows = Object.values(tools);
  return { toolSearch: rows.filter((t) => t.search).length, calls: rows.filter((t) => t.office).length, failed: rows.filter((t) => t.office && t.error).length };
}

/** A run's measurement as stored and reported. */
export interface RunSummary {
  startedAt: number;
  updatedAt: number;
  status: string;
  model: string | null;
  elapsedMs: number;
  activeMs: number;
  idleMs: number;
  phases: Record<Phase, number>;
  worker: UsageTotals;
  children: { total: number; known: number; tokens: number | null };
  turns: number;
  toolUses: number;
  gateInvocations: number;
  gates: Record<string, GateGroup>;
  gateScripts: Record<string, GateGroup>;
  errors: number;
  /** Claude Code's ToolSearch calls, the office's own tool calls, and those of them whose result was an error (failed or refused). */
  office: { toolSearch: number; calls: number; failed: number };
  /** Worker plus children: null when any of them is unknown, so a sum is never mistaken for the whole. */
  totalTokens: number | null;
  totalCacheReadTokens: number | null;
}

/**
 * The run as of `now` (its last event when left out); the state is not changed. `child` measures a child agent from its
 * own record (FysikLab's captureChild): one it cannot read is counted, its usage unknown.
 */
export function runSummary(state: RunState, child: (agentId: string) => ChildRun | null = () => null, now = state.updatedAt): RunSummary {
  const copy: RunState = structuredClone(state);
  advance(copy, now);
  const worker = usageTotals(Object.values(copy.messages));
  const children = Object.keys(copy.children).map((id) => copy.children[id] ?? child(id));
  const childUsage = children.map((c) => c?.usage ?? null);
  const all = [worker, ...childUsage];
  const sum = (key: "tokens" | "cacheRead") => (all.every((u) => u?.[key] != null) ? all.reduce((n, u) => n + u![key]!, 0) : null);
  const activeMs = Object.values(copy.phases).reduce((a, b) => a + b, 0);
  const childTokens = childUsage.every((u) => u?.tokens != null) ? childUsage.reduce((n, u) => n + u!.tokens!, 0) : null;
  return {
    startedAt: copy.startedAt, updatedAt: now, status: copy.status, model: copy.model,
    elapsedMs: Math.max(0, now - copy.startedAt), activeMs, idleMs: Math.max(0, now - copy.startedAt - activeMs),
    phases: copy.phases, worker, children: { total: children.length, known: childUsage.filter((u) => u?.tokens != null).length, tokens: childTokens },
    turns: copy.turns, toolUses: Object.keys(copy.tools).length, gateInvocations: copy.gateInvocations,
    gates: gateBreakdown(copy.tools, "kind", "unclassified"), gateScripts: gateBreakdown(copy.tools, "script", "no script"),
    errors: copy.errors, office: officeCounts(copy.tools), totalTokens: sum("tokens"), totalCacheReadTokens: sum("cacheRead"),
  };
}

/**
 * A session's runs, in order: each typed prompt opens one and closes the one before (FysikLab's UserPromptSubmit), and
 * what comes before the first prompt belongs to no run. `current` is the run still taking events, kept between passes.
 */
export interface SessionRuns {
  current: RunState | null;
}

/** Applies events to a session; `closed` gets each run a new prompt ended, which no later event changes. */
export function sessionEvents(session: SessionRuns, events: readonly RunEvent[], rules: Rules, closed: (run: RunState) => void): void {
  for (const event of events) {
    if (event.type === "agent_start") {
      // Prompts absorbed together (a peer's message and a notification in one moment) are one prompt to the agent.
      const run = session.current;
      if (run && event.at - run.startedAt <= 1000 && !Object.keys(run.tools).length && !Object.keys(run.messages).length) continue;
      if (run) closed(run);
      session.current = newRun(event.at);
    }
    if (session.current) runEvent(session.current, event, rules.checks, rules.scripts);
  }
}

/** A project's rules for reading tool calls: its own check commands and its package.json script names. */
export interface Rules {
  checks: readonly string[];
  scripts: readonly string[];
}
