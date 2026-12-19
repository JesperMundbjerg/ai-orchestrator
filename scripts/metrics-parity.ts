// Parity proof for office run metrics (src/server/metrics): FysikLab's own records of its Claude runs, recomputed from
// the same sessions' transcripts, field by field. Read only: FysikLab's pi-metrics records and package.json, and Claude's
// transcripts. Prints counts and numbers, never a session id, path or text.
//
//   node scripts/metrics-parity.ts [--queue DIR] [--projects DIR] [--app DIR] [--limit N]

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { causes, childLookup, compareRun, earlyCalls, hookSlack, matchRun, messageCauses, messageTimes, refusedCalls, unwrittenCalls, writtenCalls, runSummary, transcriptRuns, TIME_FIELDS, type FieldResult } from "./lib/metrics-parity.ts";
import type { RunSummary } from "../src/server/metrics/measure.ts";

const { values } = parseArgs({ options: {
  queue: { type: "string", default: resolve(import.meta.dirname, "../../.fysiklab-queue/space-shuttle/pi-metrics") },
  projects: { type: "string", default: join(homedir(), ".claude", "projects") },
  app: { type: "string", default: resolve(import.meta.dirname, "../../space-shuttle/space-app") },
  limit: { type: "string", default: "300" },
} });
const limit = Number(values.limit);

type Json = Record<string, unknown>;
const readJson = (file: string): Json | null => {
  try { return JSON.parse(readFileSync(file, "utf8")) as Json; } catch { return null; }
};

// FysikLab's package.json script names: how its `npm run job -- <script>` names the script it runs.
const pkg = readJson(join(values.app!, "package.json"));
const rules = { checks: [], scripts: Object.keys((pkg?.scripts as Json | undefined) ?? {}) };

// Transcripts by session id, from file names only.
const transcripts = new Map<string, string>();
for (const dir of readdirSync(values.projects!)) {
  const full = join(values.projects!, dir);
  let names: string[] = [];
  try { names = readdirSync(full); } catch { continue; }
  // A session moved between checkouts can leave a file in each folder: the longer one holds the rest.
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const id = name.slice(0, -6), path = join(full, name), had = transcripts.get(id);
    if (!had || statSync(path).size > statSync(had).size) transcripts.set(id, path);
  }
}

// FysikLab's closed Claude runs, newest first.
const files = readdirSync(values.queue!).filter((f) => f.endsWith(".json") && !f.startsWith("session-"))
  .map((f) => ({ f, m: statSync(join(values.queue!, f)).mtimeMs })).sort((a, b) => b.m - a.m);
const bySession = new Map<string, Json[]>();
let considered = 0, open = 0, noTranscript = 0, empty = 0;
for (const { f } of files) {
  if (considered >= limit) break;
  const record = readJson(join(values.queue!, f));
  const state = record?.state as Json | undefined, summary = record?.summary as Json | undefined;
  if (!state || !summary || state.provider !== "claude-code" || typeof state.sessionId !== "string") continue;
  // A run a later prompt replaced mid-turn is closed but was never stopped: FysikLab reports it as it was left.
  if (state.running === true && state.closed !== true) { open++; continue; }
  if (!num(summary.turns)) { empty++; continue; }
  if (!transcripts.has(state.sessionId)) { noTranscript++; continue; }
  considered++;
  const list = bySession.get(state.sessionId) ?? [];
  list.push({ ...summary, __state: { status: state.status, running: state.running, tools: state.tools, messages: state.messages } });
  bySession.set(state.sessionId, list);
}
function at2(o: Json, path: string): unknown { return path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Json)[k] : undefined), o); }
function num(v: unknown): number | null { return typeof v === "number" && Number.isFinite(v) ? v : null; }

// Every FysikLab run start of the sampled sessions, sampled or not: a run it opened inside an office run is a cause.
const fysikStarts = new Map<string, number[]>();
for (const { f } of files) {
  const state = readJson(join(values.queue!, f))?.state as Json | undefined;
  if (typeof state?.sessionId !== "string" || !bySession.has(state.sessionId) || typeof state.startedAt !== "number") continue;
  fysikStarts.set(state.sessionId, [...(fysikStarts.get(state.sessionId) ?? []), state.startedAt]);
}
const startOffsets: number[] = [], endOffsets: number[] = [];
const childPairs: { f: number; o: number | null; fm: number; om: number; fd: number | null; od: number | null }[] = [];

interface Row { results: FieldResult[]; causes: string[]; fysik: Json; office: RunSummary | null }
const rows: Row[] = [];
for (const [sessionId, runsOf] of bySession) {
  const path = transcripts.get(sessionId)!;
  const lines = readFileSync(path, "utf8").split("\n");
  let end: number | null = null;
  for (let i = lines.length - 1; i >= 0 && end === null; i--) {
    const m = /"timestamp":"([^"]+)"/.exec(lines[i]!);
    if (m) end = Date.parse(m[1]!);
  }
  const runs = transcriptRuns(lines, rules);
  const times = messageTimes(lines);
  const written = writtenCalls(lines);
  const dir = path.slice(0, -6);
  const child = childLookup((agentId) => {
    const file = join(dir, "subagents", `agent-${agentId}.jsonl`);
    if (!existsSync(file)) return null;
    const meta = readJson(join(dir, "subagents", `agent-${agentId}.meta.json`));
    return { lines: readFileSync(file, "utf8").split("\n"), name: typeof meta?.agentType === "string" ? meta.agentType : "" };
  });
  if (process.env.PARITY_DEBUG) for (const fysik of runsOf) for (const c of (fysik.children as Json[] | undefined) ?? []) {
    const id = String(c.id ?? "");
    const o = child(id);
    const fu = c.usage as Json | undefined;
    if (o && fu?.tokens != null && c.name !== undefined) childPairs.push({ f: Number(fu.tokens), o: o.usage?.tokens ?? null, fm: Number(fu.messages), om: o.usage?.messages ?? 0, fd: num(c.durationMs), od: o.durationMs });
  }
  for (const fysik of runsOf) {
    const run = matchRun(runs, num(fysik.startedAt) ?? 0);
    const office = run ? runSummary(run, child) : null;
    const results = office ? compareRun(fysik, office) : [];
    const off = results.filter((r) => !r.agrees);
    const fStart = num(fysik.startedAt) ?? 0, fEnd = num(fysik.updatedAt) ?? fStart;
    const tools = ((fysik.__state as Json).tools ?? {}) as Record<string, { startedAt?: number; endedAt?: number | null; interrupted?: boolean }>;
    const slack = run ? hookSlack(tools, run) : null;
    if (slack) { startOffsets.push(...slack.startOffsets); endOffsets.push(...slack.endOffsets); }
    const timeDiffMs = Math.max(0, ...off.filter((r) => (TIME_FIELDS as readonly string[]).includes(r.field)).map((r) => Math.abs((r.fysik ?? 0) - (r.office ?? 0))));
    const context = {
      officeInside: runs.some((r) => r.startedAt > fStart + 10_000 && r.startedAt < fEnd),
      fysikInside: !!run && (fysikStarts.get(sessionId) ?? []).some((s) => s > run.startedAt + 10_000 && s < run.updatedAt),
      ...(run ? { messageCauses: messageCauses(((fysik.__state as Json).messages ?? {}) as Json, run, times, fStart, fEnd), refused: refusedCalls(tools, run), unwritten: unwrittenCalls(tools, written), earlyCalls: earlyCalls(tools, run, fStart) } : {}),
      ...(slack ? { hookSlackMs: slack.slackMs, missedEnds: slack.missedEnds, missedMs: slack.missedMs } : {}), timeDiffMs,
    };
    rows.push({ results, causes: off.length || !office ? causes(fysik, office, end, context) : [], fysik, office });
  }
}

// ---- report --------------------------------------------------------------------------------------------------------
const matched = rows.filter((r) => r.office);
console.log(`FysikLab Claude runs read: ${considered} closed with a transcript (${files.length} records scanned; skipped ${open} still running, ${empty} with no turn, ${noTranscript} whose transcript is gone)`);
console.log(`sessions: ${bySession.size}; matched to a transcript prompt: ${matched.length}; unmatched: ${rows.length - matched.length}`);
const exact = matched.filter((r) => r.results.every((x) => x.agrees)).length;
console.log(`runs agreeing on every field: ${exact} of ${matched.length}`);
const fields = [...new Set(matched.flatMap((r) => r.results.map((x) => x.field.startsWith("gateScripts[") ? "gateScripts[*].calls" : x.field)))];
console.log("\nfield                     agree  differ  | differing runs explained / unexplained");
for (const field of fields) {
  const of = (r: Row) => r.results.filter((x) => (field === "gateScripts[*].calls" ? x.field.startsWith("gateScripts[") : x.field === field));
  const differ = matched.filter((r) => of(r).some((x) => !x.agrees));
  const agree = matched.length - differ.length;
  const explained = differ.filter((r) => r.causes.length).length;
  console.log(`${field.padEnd(25)} ${String(agree).padStart(5)}  ${String(differ.length).padStart(6)}  | ${explained} / ${differ.length - explained}`);
}
const tally = new Map<string, number>();
for (const r of rows) for (const c of r.causes) tally.set(c, (tally.get(c) ?? 0) + 1);
console.log("\nnamed causes (runs):");
for (const [c, n] of [...tally].sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${c}`);
const sum = (pick: (s: Json) => unknown) => matched.reduce((n, r) => n + (num(pick(r.fysik)) ?? 0), 0);
const sumO = (pick: (s: RunSummary) => number | null) => matched.reduce((n, r) => n + (pick(r.office!) ?? 0), 0);
const stuck = (r: Row) => r.causes.some((c) => c.startsWith("session ended mid-turn") || c.startsWith("run still open"));
const rest = matched.filter((r) => !stuck(r));
console.log(`\nactive hours without the ${matched.length - rest.length} runs FysikLab kept open past the transcript: ${(rest.reduce((n, r) => n + (num(r.fysik.activeMs) ?? 0), 0) / 3.6e6).toFixed(2)} / ${(rest.reduce((n, r) => n + r.office!.activeMs, 0) / 3.6e6).toFixed(2)}`);
console.log("\ntotals over matched runs (FysikLab / office):");
console.log(`  active hours   ${(sum((s) => s.activeMs) / 3.6e6).toFixed(2)} / ${(sumO((s) => s.activeMs) / 3.6e6).toFixed(2)}`);
console.log(`  elapsed hours  ${(sum((s) => s.elapsedMs) / 3.6e6).toFixed(2)} / ${(sumO((s) => s.elapsedMs) / 3.6e6).toFixed(2)}`);
for (const k of ["input", "output", "cacheWrite", "cacheRead"] as const) console.log(`  ${k.padEnd(13)}  ${sum((s) => (s.worker as Json)?.[k])} / ${sumO((s) => s.worker[k])}`);
const median = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]! : null);
const p90 = (v: number[]) => (v.length ? [...v].map(Math.abs).sort((a, b) => a - b)[Math.floor(v.length * 0.9)]! : null);
const pct = (v: number[], q: number) => (v.length ? [...v].map(Math.abs).sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * q))]! : null);
if (process.env.PARITY_DEBUG) console.log(`end |offset| p99 ${pct(endOffsets, 0.99)} p999 ${pct(endOffsets, 0.999)}; over 3 s: ${endOffsets.filter((d) => Math.abs(d) > 3000).length}; start p99 ${pct(startOffsets, 0.99)}, over 3 s: ${startOffsets.filter((d) => Math.abs(d) > 3000).length}`);
console.log(`\ntool calls paired by id: ${startOffsets.length}; office start minus FysikLab's: median ${median(startOffsets)} ms, |p90| ${p90(startOffsets)} ms; end: median ${median(endOffsets)} ms, |p90| ${p90(endOffsets)} ms`);
const childDiff = matched.map((r) => (num(at2(r.fysik, "childUsage.total")) ?? 0) - r.office!.children.total).filter((d) => d !== 0);
console.log(`child count differs on ${childDiff.length} runs: FysikLab more on ${childDiff.filter((d) => d > 0).length}, office more on ${childDiff.filter((d) => d < 0).length}`);
const leaning = rows.filter((r) => r.causes.length === 1 && r.causes[0]!.startsWith("tool rows written"));
const diffs = leaning.map((r) => Math.max(...r.results.filter((x) => !x.agrees).map((x) => Math.abs((x.office ?? 0) - (x.fysik ?? 0)))));
console.log(`runs explained by hook timing alone: ${leaning.length}; their largest time difference: median ${median(diffs)} ms, max ${Math.max(0, ...diffs)} ms`);
const unexplained = rows.filter((r) => r.office && !r.causes.length && r.results.some((x) => !x.agrees));
console.log(`\nunexplained runs: ${unexplained.length}`);
for (const [i, r] of unexplained.slice(0, 12).entries()) {
  console.log(`  #${i + 1} ` + r.results.filter((x) => !x.agrees).map((x) => `${x.field} ${x.fysik} vs ${x.office}`).join("; "));
}
if (process.env.PARITY_DEBUG) {
  const gap = new Map<string, number>();
  for (const r of matched) {
    const d = (num(r.fysik.activeMs) ?? 0) - r.office!.activeMs;
    const key = r.causes.join(" + ") || "agree";
    gap.set(key, (gap.get(key) ?? 0) + d);
  }
  console.log("\nactive-hour gap by causes:");
  for (const [k, v] of [...gap].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 10)) console.log(`  ${(v / 3.6e6).toFixed(2)}h  ${k}`);
  const names = new Map<string, number>();
  for (const r of matched) for (const c of (r.fysik.children as Json[] | undefined) ?? []) names.set(String(c.name), (names.get(String(c.name)) ?? 0) + 1);
  console.log("FysikLab child names:", [...names].sort((a, b) => b[1] - a[1]).slice(0, 12));
}
if (process.env.PARITY_DEBUG) {
  let extra = 0, unnamedExtra = 0, extraKnown = 0, officeMore = 0;
  const tok = { fysik: 0, office: 0 };
  for (const r of matched) {
    const kids = (r.fysik.children as Json[] | undefined) ?? [];
    const d = kids.length - r.office!.children.total;
    if (d > 0) { extra += d; unnamedExtra += Math.min(d, kids.filter((c) => c.name === "unnamed-agent").length); extraKnown += kids.filter((c) => c.name === "unnamed-agent" && (c.usage as Json | undefined)?.tokens != null).length; }
    if (d < 0) officeMore++;
    if (d === 0) { tok.fysik += kids.reduce((n, c) => n + (num((c.usage as Json | undefined)?.tokens) ?? 0), 0); tok.office += r.office!.children.tokens ?? 0; }
  }
  console.log(`extra FysikLab children: ${extra}, of them unnamed: ${unnamedExtra}; unnamed with known usage: ${extraKnown}; runs where the office has more: ${officeMore}`);
  console.log(`child tokens on runs with equal counts: FysikLab ${tok.fysik}, office ${tok.office}`);
}
if (process.env.PARITY_DEBUG) {
  const same = childPairs.filter((p) => p.f === p.o).length;
  console.log(`children paired by id with FysikLab usage: ${childPairs.length}; tokens equal: ${same}`);
  for (const p of childPairs.filter((p) => p.f !== p.o).slice(0, 8)) console.log(`  fysik ${p.f} tok/${p.fm} msg/${p.fd}ms  office ${p.o} tok/${p.om} msg/${p.od}ms`);
}
