// `inbox metrics`: the office's run metrics report (GET /api/metrics), readable or as JSON. It needs no session: anyone on
// the machine may read it, and it holds no session id, path or text.

import { parseArgs } from "node:util";
import { get } from "../shared/agent-client.ts";
import type { CommentStage, MetricsCaptures, MetricsCommentTiming, MetricsReport, MetricsScope, MetricsTalk, MetricsTrailers, MetricValue, TrailerMeasure } from "../shared/types.ts";

/** Longer than the office gives one report (metrics/process.ts LIMIT_MS) and one before it in line: a call that gives up asks again. */
const WAIT_MS = 130_000;

export async function metricsCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { project: { type: "string" }, from: { type: "string" }, to: { type: "string" }, json: { type: "boolean" },
    "measure-trailers": { type: "boolean" } }, strict: true });
  if (values["measure-trailers"]) {
    if (values.from || values.to) throw new Error("--measure-trailers measures each trailer over its own window: --from and --to do not apply");
    const trailers = await get<MetricsTrailers>(`/api/metrics/trailers${values.project ? `?${new URLSearchParams({ project: values.project })}` : ""}`, WAIT_MS);
    console.log(values.json ? JSON.stringify(trailers, null, 2) : trailersText(trailers));
    return;
  }
  const query = new URLSearchParams();
  for (const key of ["project", "from", "to"] as const) if (values[key]) query.set(key, values[key]!);
  const report = await get<MetricsReport>(`/api/metrics${query.size ? `?${query}` : ""}`, WAIT_MS);
  console.log(values.json ? JSON.stringify(report, null, 2) : metricsText(report));
}

const hours = (ms: number) => `${(ms / 3_600_000).toFixed(1)} h`;
const share = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : "–");
const count = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}G` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));

/** One metric: its value in its unit and what it is over, or why there is none. */
export function metricLine(m: MetricValue): string {
  // Two significant digits below 1 (one revert in 205 landings is 0.0049, not 0.00).
  const shown = (v: number) => (m.unit === "%" ? v.toFixed(1) : v >= 100 ? count(v) : v >= 1 || v === 0 ? v.toFixed(2) : v.toPrecision(2));
  const value = m.value === null ? "unmeasured" : `${shown(m.value)} ${m.unit}`;
  const left = m.unknown ? (/^(comment|fix-landing)-/.test(m.id) ? `, ${m.unknown} rounds the records cannot time` : `, ${m.unknown} runs without tokens left out`) : "";
  return `${m.id.padEnd(40)} ${value} (n ${m.n}${left})`;
}

/** One talk version's runs and what they did with the office's tools, per counted run. */
export function talkLine(t: MetricsTalk): string {
  const per = (n: number) => (t.counted ? (n / t.counted).toFixed(2) : "–");
  const head = `talk ${t.talk ?? "unknown"}: ${t.runs} runs`;
  if (!t.counted) return `${head}, office tools not counted (measured before the office counted them)`;
  return `${head}, ${t.counted} counted: ToolSearch ${t.toolSearch} (${per(t.toolSearch)}/run), office calls ${t.officeCalls} (${per(t.officeCalls)}/run), failed or refused ${t.officeFailed}${t.officeCalls ? ` (${share(t.officeFailed, t.officeCalls)})` : ""}`;
}

/** A span the way a person reads it: minutes, then hours, then days. */
export function span(ms: number | null): string {
  if (ms === null) return "?";
  const min = ms / 60_000;
  return min < 60 ? `${Math.round(min)} min` : min < 48 * 60 ? `${(min / 60).toFixed(1)} h` : `${(min / 1440).toFixed(1)} d`;
}

/** Comment timing: from a comment to the founder seeing its fix, then each stage's median (? where none is timed). */
export function commentLine(t: MetricsCommentTiming): string {
  const w = t.stages.whole;
  const counts = [`n ${w.n}`, ...(w.open ? [`${w.open} open`] : []), ...(w.unknown ? [`${w.unknown} unknown`] : [])].join(", ");
  const seen = `seen by marker ${t.seenBy.marker}, page ${t.seenBy.page}, verdict only ${t.seenBy.verdict}`;
  const stage = (k: CommentStage) => `${k.replace("-", " ")} ${span(t.stages[k].medianMs)}${t.stages[k].unknown ? ` (${t.stages[k].unknown} unknown)` : ""}`;
  const stages = [`${stage("fixed")} [${stage("waiting")} · ${stage("working")}]`, stage("on-dev"), stage("seen"), stage("verdict")].join(" · ");
  return `comment → visible: median ${span(w.medianMs)}, p90 ${span(w.p90Ms)}, slowest ${span(w.maxMs)} (${counts}; ${seen}); ${stages}`;
}

/** Captures in one line, each hold once, and who made the ones that fit no page comment. */
export function captureLine(c: MetricsCaptures): string {
  const made = [...(c.pictures === null ? [] : [`${c.pictures} pictures`]), ...(c.frames === null ? [] : [`${c.frames} film frames`])].join(", ") || "pictures not known";
  const unsaid = c.unsaid && c.unsaid < c.holds ? ` (${c.unsaid} did not say)` : "";
  const loose = c.loose.slice(0, 5).map((l) => `${l.agent} (${l.team ?? "no team"}) ${l.holds}, ${span(l.usedMs)}`).join("; ");
  const more = c.loose.length > 5 ? `; ${c.loose.length - 5} more agents` : "";
  return `captures: ${c.holds}, waited ${span(c.waitMs)}, used ${span(c.usedMs)}, ${made}${unsaid}${loose ? `; for no page comment: ${loose}${more}` : ""}`;
}

function scopeLines(s: MetricsScope, title: string): string[] {
  const landings = s.landings === null ? "landings unread" : `${s.landings} landing${s.landings === 1 ? "" : "s"}${s.reverts ? ` (${s.reverts} revert${s.reverts === 1 ? "" : "s"})` : ""}${s.landingBranch ? ` on ${s.landingBranch}` : ""}`;
  const lines = [`${title}: ${s.runs} runs, ${hours(s.activeMs)} active, ${landings}`];
  if (s.runs) {
    lines.push(`  time: checks ${share(s.phases.gatesMs, s.activeMs)} · apply ${share(s.phases.applyMs, s.activeMs)} · review ${share(s.phases.reviewMs, s.activeMs)} · commit ${share(s.phases.commitMs, s.activeMs)} · model ${share(s.phases.otherMs, s.activeMs)}`);
    lines.push(`  tokens: ${count(s.tokens.fresh)} fresh (input ${count(s.tokens.input)}, output ${count(s.tokens.output)}, cache writes ${count(s.tokens.cacheWrite)}), cache reads ${count(s.tokens.cacheRead)}${s.tokens.runsWithoutTokens ? `; ${s.tokens.runsWithoutTokens} runs say none` : ""}`);
    lines.push(`  by team: ${s.byTeam.map((t) => `${t.team ?? "no team"} ${t.runs} runs ${hours(t.activeMs)}`).join(", ")}`);
    lines.push(`  by harness: ${Object.entries(s.byHarness).map(([h, v]) => `${h} ${v.runs} runs ${hours(v.activeMs)}`).join(", ")}`);
    lines.push(...s.byTalk.map((t) => `  ${talkLine(t)}`));
    const checks = Object.entries(s.checks).sort((a, b) => b[1].ms - a[1].ms).slice(0, 5);
    if (checks.length) lines.push(`  checks: ${checks.map(([k, g]) => `${k} ${g.calls} calls ${(g.ms / 60_000 / g.calls).toFixed(1)} min/call`).join(", ")}`);
  }
  if (s.comments || s.items) lines.push(`  founder: ${s.comments} page comments, ${s.stillWrongReturns} sent back still wrong; ${s.items} items, ${s.changesRequested} changes asked`);
  if (s.commentTiming.rounds) {
    lines.push(`  ${commentLine(s.commentTiming)}`);
    if (s.commentTimingByTeam.length > 1) lines.push(...s.commentTimingByTeam.map((t) => `    ${t.team}: ${commentLine(t.timing)}`));
  }
  if (s.captures.holds) lines.push(`  ${captureLine(s.captures)}`);
  lines.push(...s.metrics.map((m) => `  ${metricLine(m)}`));
  return lines;
}

/** The report as text: every project together, each project, then the runs filed under no team. */
export function metricsText(r: MetricsReport): string {
  const lines = [`Run metrics ${r.from}..${r.to} (local days, from the office's own records)`, "", ...scopeLines(r.all, "all projects")];
  for (const p of r.projects) lines.push("", ...scopeLines(p, `${p.project}${p.repo && p.repo !== p.project ? ` (${p.repo})` : ""}`));
  const u = r.unattributed;
  lines.push("", u.runs ? `unattributed: ${u.runs} office runs in ${u.sessions} sessions filed under no team${u.withoutProject ? ` (${u.withoutProject} under no project either, so in no total above)` : ""}` : "unattributed: none: every office run in the window is filed under a team");
  if (u.comments) lines.push(`left out: ${u.comments} page comment${u.comments === 1 ? "" : "s"} of a team no record names a project for, in no total above`);
  return lines.join("\n");
}

const measured = (v: TrailerMeasure["before"] | undefined) => (v == null ? "no window" : `${v.value == null ? "none" : +v.value.toFixed(v.value < 1 ? 4 : 2)} (n ${v.n})`);

/** One trailer as FysikLab's --measure-trailers prints it: commit, metric, the trailer's baseline against the registry's, conditions, verdict, then any overlap. */
export function trailerLine(t: TrailerMeasure): string {
  const conditions = [...t.expect.map((c) => `Expect ${c.op} ${c.number}: ${c.met == null ? "?" : c.met ? "met" : "missed"}`),
    ...t.revertIf.map((c) => `Revert-if ${c.op} ${c.number}: ${c.met == null ? "?" : c.met ? "REVERT" : "no"}`)];
  return `${t.sha.slice(0, 10)} ${t.subject.slice(0, 90)}\n  ${t.id}${t.measuredAs ? ` (as ${t.measuredAs})` : ""}${t.unit ? ` [${t.unit}]` : ""} · trailer baseline ${t.baseline}`
    + (t.metric ? ` · registry before ${measured(t.before)} · after ${measured(t.after)}${t.due ? " · due" : ""}` : "")
    + `${conditions.length ? ` · ${conditions.join(" · ")}` : ""} · ${t.verdict}${t.note ? ` (${t.note})` : ""}`
    + (t.overlaps ? `\n  overlaps ${t.overlaps.map((sha) => sha.slice(0, 10)).join(", ")} on this metric: the effects cannot be told apart` : "");
}

export function trailersText(r: MetricsTrailers): string {
  const lines = [`Measure: trailers re-measured from the office's records (${r.trailers.length} in ${r.projects.reduce((n, p) => n + p.commits, 0)} commits)`];
  for (const p of r.projects) {
    const mine = r.trailers.filter((t) => t.project === p.project);
    lines.push("", `${p.project} (${p.landingBranch || "landing branch"}): ${mine.length ? `${mine.length} trailers` : "no Measure: trailers"}`, ...mine.map(trailerLine));
  }
  if (r.unread.length) lines.push("", `repository not read: ${r.unread.join(", ")}`);
  return lines.join("\n");
}
