// Parity between FysikLab's own run records and the office's measurement of the same runs from the session's transcript
// (src/server/metrics): which fields agree, and for each that does not, the cause, named. Pure: the reading is the
// script's (scripts/metrics-parity.ts) and a test's (test/metrics-parity.test.ts).

import { createHash } from "node:crypto";
import { claudeChild, claudeLine, type ReaderState } from "../../src/server/metrics/readers.ts";
import { runSummary, sessionEvents, type ChildRun, type RunState, type RunSummary, type Rules, type SessionRuns } from "../../src/server/metrics/measure.ts";
import { PHASES } from "../../src/server/metrics/phases.ts";

/** A time agrees within 5% of FysikLab's value, or within this floor: a hook runs a moment before its row is written. */
export const FLOOR_MS = 2000;
export const SHARE = 0.05;
/** How far a hook may run from its row and still be hook timing (99% of calls are within 0.4 s; FysikLab's own hook reads
 *  the whole transcript, seconds on a long one). */
export const HOOK_MS = 5000;
/** FysikLab began keying a chain of npm scripts as one (core.mjs gateKind, space-shuttle 2026-12-07 17:24 +01:00). */
export const CHAIN_RULE_AT = Date.parse("2026-12-07T16:24:07Z");

/** The fields compared, as FysikLab's summary names them. */
export const TIME_FIELDS = ["elapsedMs", "activeMs", "idleMs", ...PHASES.map((p) => `phases.${p}`)] as const;
export const TOKEN_FIELDS = ["worker.input", "worker.output", "worker.cacheWrite", "worker.cacheRead", "worker.tokens"] as const;
export const COUNT_FIELDS = ["turns", "toolUses", "gateInvocations", "children.total", "children.known"] as const;

type Json = Record<string, unknown>;
const at = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Json)[k] : undefined), o);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Every run in a Claude transcript, in order: the runs a later prompt closed and the last one. */
export function transcriptRuns(lines: Iterable<string>, rules: Rules = { checks: [], scripts: [] }): RunState[] {
  const runs: RunState[] = [];
  const session: SessionRuns = { current: null };
  const state: ReaderState = { cwd: null };
  for (const line of lines) sessionEvents(session, claudeLine(line, state), rules, (run) => runs.push(run));
  if (session.current) runs.push(session.current);
  return runs;
}

/** When each message was written, by FysikLab's key for it (usage.mjs usageEntry: sha256 of provider/model/id). */
export function messageTimes(lines: Iterable<string>): Map<string, number> {
  const times = new Map<string, number>();
  const state: ReaderState = { cwd: null };
  for (const line of lines) for (const e of claudeLine(line, state)) {
    if (e.type === "message" && !times.has(fysikKey(e.usage.model, e.usage.id))) times.set(fysikKey(e.usage.model, e.usage.id), e.at);
  }
  return times;
}
export const fysikKey = (model: string | null, id: string): string => createHash("sha256").update(`claude-code/${model}/${id}`).digest("hex");

/** Messages one side counts and the other does not, by where they fall in time. */
export function messageCauses(fysikMessages: Record<string, unknown>, office: RunState, times: Map<string, number>, fysikStart: number, fysikEnd: number): string[] {
  const found = new Set<string>();
  const mine = new Set(Object.values(office.messages).map((m) => fysikKey(m.model, m.id)));
  for (const key of mine) {
    const at = times.get(key);
    if (!(key in fysikMessages) && at !== undefined && at >= fysikEnd - FLOOR_MS) found.add("FysikLab read the transcript before the run's last message was written");
  }
  for (const key of Object.keys(fysikMessages)) {
    const at = times.get(key);
    if (!mine.has(key) && at !== undefined && at >= fysikStart && at < office.startedAt) found.add("a message stamped between the prompt's hook and its line: FysikLab counts it in this run, the office in the one before");
  }
  return [...found];
}

/** Calls FysikLab's hooks saw that the transcript never wrote (the desktop's session tools). */
export function unwrittenCalls(fysikTools: Record<string, unknown>, written: ReadonlySet<string>): number {
  return Object.keys(fysikTools).filter((id) => !written.has(id)).length;
}

/** Every call id the transcript wrote. */
export function writtenCalls(lines: Iterable<string>): Set<string> {
  const ids = new Set<string>();
  const state: ReaderState = { cwd: null };
  for (const line of lines) for (const e of claudeLine(line, state)) if (e.type === "tool_start") ids.add(e.id);
  return ids;
}

/** Calls the office's run holds that started before FysikLab's run did. */
export function earlyCalls(fysikTools: Record<string, unknown>, office: RunState, fysikStart: number): number {
  return Object.entries(office.tools).filter(([id, t]) => !(id in fysikTools) && t.startedAt < fysikStart).length;
}

/** Calls the office counts that FysikLab never saw: refused before they ran, their result in the same moment. */
export function refusedCalls(fysikTools: Record<string, unknown>, office: RunState): number {
  return Object.entries(office.tools).filter(([id, t]) => !(id in fysikTools) && t.endedAt != null && t.endedAt - t.startedAt <= 50).length;
}

/** FysikLab's summary with the office's field names where they differ (its `children` is a list, `childUsage` the counts). */
function fysikValue(summary: Json, field: string): number | null {
  if (field === "children.total") return num(at(summary, "childUsage.total"));
  if (field === "children.known") return num(at(summary, "childUsage.known"));
  if (field === "phases.otherMs") {
    const phases = at(summary, "phases");
    if (phases && typeof phases === "object" && "otherMs" in phases) return num((phases as Json).otherMs);
    // A record without otherMs (written before it) kept model time only inside activeMs.
    const active = num(summary.activeMs);
    return active === null ? null : active - PHASES.filter((p) => p !== "otherMs").reduce((n, p) => n + (num(at(summary, `phases.${p}`)) ?? 0), 0);
  }
  return num(at(summary, field));
}

export interface FieldResult {
  field: string;
  fysik: number | null;
  office: number | null;
  agrees: boolean;
}

/** One run compared field by field. Times within 5% or the floor; tokens and counts exactly where both are known. */
export function compareRun(fysik: Json, office: RunSummary): FieldResult[] {
  const results: FieldResult[] = [];
  for (const field of TIME_FIELDS) {
    const f = fysikValue(fysik, field), o = num(at(office, field));
    results.push({ field, fysik: f, office: o, agrees: f !== null && o !== null && Math.abs(f - o) <= Math.max(FLOOR_MS, SHARE * Math.abs(f)) });
  }
  for (const field of [...TOKEN_FIELDS, ...COUNT_FIELDS]) {
    const f = fysikValue(fysik, field), o = num(at(office, field));
    results.push({ field, fysik: f, office: o, agrees: f === o });
  }
  const scripts = new Set([...Object.keys((fysik.gateScripts as Json | undefined) ?? {}), ...Object.keys(office.gateScripts)]);
  for (const script of scripts) {
    const f = num(((fysik.gateScripts as Json | undefined)?.[script] as Json | undefined)?.calls) ?? 0;
    const o = office.gateScripts[script]?.calls ?? 0;
    results.push({ field: `gateScripts[${script}].calls`, fysik: f, office: o, agrees: f === o });
  }
  return results;
}

/**
 * Why a run's fields differ, from what the two records say about it. Each cause is one FysikLab saw and a transcript
 * cannot (or the reverse); a difference with none of them is `unexplained`.
 */
export function causes(fysik: Json, office: RunSummary | null, transcriptEnd: number | null, context: CauseContext = {}): string[] {
  const found: string[] = [];
  const state = (fysik.__state ?? {}) as Json;
  if (!office) return ["no matching prompt in the transcript"];
  if (context.officeInside) found.push("the office opened a run inside this one (a prompt FysikLab's hook did not see, mostly a notification absorbed mid-turn)");
  if (context.fysikInside) found.push("FysikLab opened a run inside the office's (a prompt with no transcript line the office reads)");
  if (at(fysik, "worker.tokens") == null && office.worker.tokens != null) found.push("FysikLab read the transcript before the run's last message was written");
  const missed = context.missedMs ?? 0;
  for (const cause of context.messageCauses ?? []) found.push(cause);
  if (context.unwritten) found.push("a call FysikLab's hooks saw that the transcript never wrote (the desktop's session tools)");
  const started = num(fysik.startedAt) ?? 0;
  if (started < CHAIN_RULE_AT && Object.keys(office.gateScripts).some((k) => k.includes(" && npm run "))) found.push("record written before FysikLab keyed a chain of scripts as one");
  if (context.refused) found.push("a call refused before it ran (no PreToolUse; its result in the same moment)");
  if (context.missedEnds) found.push("FysikLab never got a call's PostToolUse and closed it at Stop; the transcript has its end");
  if (context.hookSlackMs !== undefined && context.timeDiffMs !== undefined && context.timeDiffMs <= context.hookSlackMs + missed + FLOOR_MS && context.timeDiffMs > missed + FLOOR_MS) found.push("tool rows written after their hooks ran (measured on this run's calls)");
  const fTurns = num(fysik.turns) ?? 0;
  if (fTurns > office.turns) found.push("prompts merged into one run (a prompt while a fix run was open)");
  if (fysik.status === "interrupted" || state.status === "interrupted") found.push("session ended mid-turn (SessionEnd hook, no transcript row)");
  const fEnd = num(fysik.updatedAt);
  if (fEnd !== null && transcriptEnd !== null && fEnd > transcriptEnd + FLOOR_MS) found.push("run still open in FysikLab after the transcript's last row");
  const kids = Array.isArray(fysik.children) ? (fysik.children as Json[]) : [];
  if (kids.some((c) => c.name === "unnamed-agent" && at(c, "usage.tokens") == null)) found.push("FysikLab counts a child that left no record (a SubagentStop, unnamed, usage unknown)");
  if (office.children.total > kids.length) found.push("a child agent with no SubagentStop in FysikLab's record");
  if (kids.some((c) => c.name !== "unnamed-agent" && c.ok == null) && office.children.known > (num(at(fysik, "childUsage.known")) ?? 0)) found.push("FysikLab found no record of a child when it stopped; the office reads its transcript later");
  if (context.earlyCalls) found.push("a call before FysikLab's prompt hook, which the office's run (opened at an earlier line) holds");
  if ((num(at(fysik, "childUsage.known")) ?? 0) > office.children.known) found.push("a child's own transcript is gone (Claude prunes subagent files)");
  if (state.running === true) found.push("a run FysikLab replaced mid-turn (closed by the next prompt, never stopped)");
  return [...new Set(found)];
}

/** What else is known about a run when naming its causes. */
export interface CauseContext {
  /** An office run starts inside this FysikLab run, after its first 10 seconds. */
  officeInside?: boolean;
  /** Another FysikLab run starts inside the office's matched run. */
  fysikInside?: boolean;
  /** Over the calls both measured (same tool_use id): the sum of how far the office's starts and ends are from FysikLab's. */
  hookSlackMs?: number;
  messageCauses?: string[];
  earlyCalls?: number;
  unwritten?: number;
  refused?: number;
  /** Calls FysikLab closed at Stop with no PostToolUse, and how far their ends are from the transcript's. */
  missedEnds?: number;
  missedMs?: number;
  /** The largest time difference among the run's fields that disagree. */
  timeDiffMs?: number;
}

/** Hook timing measured on one run: the office's tool rows against FysikLab's hook-timed rows of the same calls. */
export function hookSlack(fysikTools: Record<string, { startedAt?: number; endedAt?: number | null; interrupted?: boolean }>, office: RunState): { slackMs: number; startOffsets: number[]; endOffsets: number[]; far: number; missedEnds: number; missedMs: number } {
  let slackMs = 0, far = 0, missedEnds = 0, missedMs = 0;
  // A hook runs within a second of its row; a call further off than that is not hook timing and is counted apart.
  const add = (d: number) => { if (Math.abs(d) <= HOOK_MS) slackMs += Math.abs(d); else far++; };
  const startOffsets: number[] = [], endOffsets: number[] = [];
  for (const [id, f] of Object.entries(fysikTools)) {
    const o = office.tools[id];
    if (!o || typeof f.startedAt !== "number") continue;
    startOffsets.push(o.startedAt - f.startedAt);
    add(o.startedAt - f.startedAt);
    if (typeof f.endedAt === "number" && o.endedAt != null) {
      const d = o.endedAt - f.endedAt;
      endOffsets.push(d);
      // A call FysikLab closed at Stop (`interrupted`) never had its PostToolUse: the transcript has its real end.
      if (f.interrupted && Math.abs(d) > HOOK_MS) { missedEnds++; missedMs += Math.abs(d); } else add(d);
    }
  }
  return { slackMs, startOffsets, endOffsets, far, missedEnds, missedMs };
}

/** Measures a child from its own transcript lines; for a parity run, `read` gives those lines or null. */
export function childLookup(read: (agentId: string) => { lines: string[]; name: string } | null): (agentId: string) => ChildRun | null {
  return (agentId) => {
    const found = read(agentId);
    return found && found.lines.length ? claudeChild(found.lines, found.name) : null;
  };
}

/** The office run whose prompt is nearest a FysikLab run's start, within 10 seconds. */
export function matchRun(runs: readonly RunState[], startedAt: number): RunState | null {
  let best: RunState | null = null;
  for (const run of runs) if (Math.abs(run.startedAt - startedAt) <= 10_000 && (!best || Math.abs(run.startedAt - startedAt) < Math.abs(best.startedAt - startedAt))) best = run;
  return best;
}

export { runSummary };
