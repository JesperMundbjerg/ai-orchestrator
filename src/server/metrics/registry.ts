// Named, recomputable metrics over the office's run records, landings and the founder's returns, each id ending in its
// scope: `@all` or `@<project>`. Ported from FysikLab's registry (space-app/lib/dev/metrics/registry.mjs, space-shuttle
// 2026-12-15): an entry is {id, unit, better, describe, compute(input) → {value | null, n}}, matched by family pattern;
// a value nothing measures is null, never 0. FysikLab's own ids (its gate, land and review families) resolve, so
// an old trailer citing one is named, but nothing measures them: FysikLab stopped on 2026-12-26 (space-shuttle 83a6035012).

import { PHASES, type Phase } from "./phases.ts";
import { COMMENT_STAGES, stageSummary, stageTimes, type CommentRound } from "./comments.ts";
import { fixLandingMinutes, type FixLanding } from "./fixlandings.ts";
import type { LeadAnswer } from "./answers.ts";
import { overlapMs, SUITE_PROJECT, type Suite } from "./suites.ts";
import type { CommentStage } from "../../shared/types.ts";

/** One run as a metric reads it: where it is filed, and what it measured. */
export interface MetricRun {
  project: string | null;
  teamId: string | null;
  startedAt: number;
  activeMs: number;
  phases: Record<Phase, number>;
  checks: Record<string, { calls: number; ms: number }>;
  errors: number;
  /** Fresh tokens (input + output + cache writes) and cache reads of the run's own messages (children apart); null when its record does not say. */
  tokens: number | null;
  cacheRead: number | null;
}

export interface MetricInput {
  runs: MetricRun[];
  /** Each landing on a project's landing branch; null for a project whose repository could not be read. */
  landings: { project: string; at: number; revert: boolean }[] | null;
  /** Each page comment the founder wrote to a project's team, with how many times a fix of it was sent back as still wrong. */
  comments: { project: string; at: number; returns: number }[] | null;
  /** Each round of a page comment started in [from, to), for comment timing (comments.ts); null when not read. */
  commentRounds?: CommentRound[] | null;
  /** The fix of each of those rounds, from its commit to dev (fixlandings.ts); null when not read. */
  fixLandings?: FixLanding[] | null;
  /** Each answer of a lead to its own member's last word, sent while that member was in a turn (answers.ts); null when not read. */
  leadAnswers?: LeadAnswer[] | null;
  /** The instant open rounds are measured to: the window's end, or now when that is earlier. */
  asOf?: number;
  /** Each item an agent of a project put to the founder, with how many times the founder asked for changes. */
  items: { project: string; at: number; changes: number }[] | null;
  /** Each rebase by hand a pipeline run waited on (metrics/rebases.ts), by the project of the run's team; unread when absent. */
  rebaseWaits?: { project: string; at: number; ms: number }[] | null;
  /** The office repository's full test suites and when counting them began (suites.ts); null before the first. */
  suites?: { since: number; suites: Suite[] } | null;
  /** The projects whose landings were read; a land metric over any other is unmeasured. */
  landed: ReadonlySet<string>;
  from: number;
  to: number;
}

export interface MeasuredValue {
  value: number | null;
  n: number;
  /** Runs in scope whose tokens are unknown: left out of a token sum, and counted so the sum is never taken for the whole. */
  unknown?: number;
}

export interface Metric {
  id: string;
  unit: string;
  better: "lower" | "higher";
  describe: string;
  /** Set for another tool's metric that the office names and nothing measures any more. */
  foreign?: "fysiklab";
  compute(input: MetricInput): MeasuredValue;
}

const inScope = (scope: string) => (project: string | null) => project !== null && (scope === "all" || project === scope);
const inWindow = <T extends { at: number }>(rows: readonly T[], from: number, to: number) => rows.filter((r) => r.at >= from && r.at < to);
const runsIn = ({ runs, from, to }: MetricInput, scope: string) => runs.filter((r) => inScope(scope)(r.project) && r.startedAt >= from && r.startedAt < to);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
/** The landings in scope, or null when one of its projects' repositories was not read. */
function landingsIn(input: MetricInput, scope: string): { project: string; at: number; revert: boolean }[] | null {
  if (!input.landings || (scope !== "all" && !input.landed.has(scope))) return null;
  return inWindow(input.landings.filter((l) => inScope(scope)(l.project)), input.from, input.to);
}
/** The rebase waits in scope, asked for in the window, in minutes, sorted; null when none were read. */
function rebaseMinutes(input: MetricInput, scope: string): number[] | null {
  if (!input.rebaseWaits) return null;
  return inWindow(input.rebaseWaits.filter((w) => inScope(scope)(w.project)), input.from, input.to).map((w) => w.ms / 60_000).sort((a, b) => a - b);
}
/** The median of sorted values (the mean of the middle two when even), and the nearest-rank 90th percentile. */
const median = (v: number[]) => (v.length ? (v.length % 2 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2) : null);
const p90 = (v: number[]) => (v.length ? v[Math.ceil(0.9 * v.length) - 1]! : null);
/** A stored check key for a script name: `npm run x`, the `npm x` shorthand, or the key itself (pytest, a project's own command). */
const checkKeys = (script: string) => [`npm run ${script}`, `npm ${script}`, script];

/** Per landing, a sum over the scope's runs; the runs it cannot sum are counted. */
function perLanding(input: MetricInput, scope: string, of: (run: MetricRun) => number | null): MeasuredValue {
  const lands = landingsIn(input, scope);
  if (!lands) return { value: null, n: 0 };
  // Over every project, only the runs of projects whose landings were read: another's runs have nothing to divide by.
  const runs = runsIn(input, scope).filter((r) => r.project !== null && input.landed.has(r.project));
  const known = runs.map(of).filter((v): v is number => v !== null);
  return { value: lands.length ? sum(known) / lands.length : null, n: lands.length, unknown: runs.length - known.length };
}

interface Family {
  pattern: RegExp;
  make(match: RegExpExecArray): Omit<Metric, "id">;
}

const SCOPE = "@([a-z][a-z0-9-]*|all)$";
const OFFICE: Family[] = [
  { pattern: new RegExp(`^land-min${SCOPE}`),
    make: ([, scope]) => ({ unit: "min/landing", better: "lower", describe: `active minutes of ${scope} runs per landing`,
      compute: (input) => perLanding(input, scope!, (run) => run.activeMs / 60_000) }) },
  { pattern: new RegExp(`^land-tokens${SCOPE}`),
    make: ([, scope]) => ({ unit: "tokens/landing", better: "lower", describe: `fresh tokens (input, output, cache writes) of ${scope} runs' own messages per landing`,
      compute: (input) => perLanding(input, scope!, (run) => run.tokens) }) },
  { pattern: new RegExp(`^land-cache-read${SCOPE}`),
    make: ([, scope]) => ({ unit: "tokens/landing", better: "lower", describe: `cache-read tokens of ${scope} runs' own messages per landing, apart from fresh tokens`,
      compute: (input) => perLanding(input, scope!, (run) => run.cacheRead) }) },
  { pattern: new RegExp(`^check-share${SCOPE}`),
    make: ([, scope]) => ({ unit: "%", better: "lower", describe: `share of ${scope} runs' active time spent in checks`,
      compute(input) {
        // FysikLab's gate-share: check time against the active time of the same runs, so a heavier mix of work cancels out.
        const runs = runsIn(input, scope!).filter((r) => r.activeMs > 0);
        const active = sum(runs.map((r) => r.activeMs));
        return { value: active ? (100 * sum(runs.map((r) => r.phases.gatesMs))) / active : null, n: runs.length };
      } }) },
  { pattern: new RegExp(`^check-min-per-call:([\\w:.-]+)${SCOPE}`),
    make: ([, script, scope]) => ({ unit: "min/call", better: "lower", describe: `minutes per call of the ${script} check in ${scope} runs`,
      compute(input) {
        // FysikLab's gate-min-per-call: a call's length does not move with how much work came in; a sum over runs does.
        const rows = runsIn(input, scope!).flatMap((r) => checkKeys(script!).map((k) => r.checks[k]).filter((g): g is { calls: number; ms: number } => !!g));
        const calls = sum(rows.map((g) => g.calls));
        return { value: calls ? sum(rows.map((g) => g.ms)) / 60_000 / calls : null, n: calls };
      } }) },
  { pattern: new RegExp(`^model-share${SCOPE}`),
    make: ([, scope]) => ({ unit: "%", better: "higher", describe: `share of ${scope} runs' active time with no tool call open (the model working)`,
      compute(input) {
        const runs = runsIn(input, scope!).filter((r) => r.activeMs > 0);
        const active = sum(runs.map((r) => r.activeMs));
        return { value: active ? (100 * sum(runs.map((r) => r.phases.otherMs))) / active : null, n: runs.length };
      } }) },
  { pattern: new RegExp(`^errors-per-run${SCOPE}`),
    make: ([, scope]) => ({ unit: "errors/run", better: "lower", describe: `failed tool calls and API errors per ${scope} run`,
      compute(input) {
        const runs = runsIn(input, scope!);
        return { value: runs.length ? sum(runs.map((r) => r.errors)) / runs.length : null, n: runs.length };
      } }) },
  { pattern: new RegExp(`^reverts${SCOPE}`),
    make: ([, scope]) => ({ unit: "reverts/landing", better: "lower", describe: `reverts per landing on ${scope === "all" ? "each project's" : `${scope}'s`} landing branch`,
      compute(input) {
        const lands = landingsIn(input, scope!);
        if (!lands) return { value: null, n: 0 };
        return { value: lands.length ? lands.filter((l) => l.revert).length / lands.length : null, n: lands.length };
      } }) },
  { pattern: new RegExp(`^still-wrong-per-comment${SCOPE}`),
    make: ([, scope]) => ({ unit: "returns/comment", better: "lower", describe: `times the founder sent a fix on a page comment to ${scope} back as still wrong, per comment`,
      compute(input) {
        // FysikLab's rule: per comment, counting every return of a fix, not per run that touched it.
        if (!input.comments) return { value: null, n: 0 };
        const mine = inWindow(input.comments.filter((c) => inScope(scope!)(c.project)), input.from, input.to);
        return { value: mine.length ? sum(mine.map((c) => c.returns)) / mine.length : null, n: mine.length };
      } }) },
  // Comment timing: one stage's median, 90th percentile or slowest, in minutes, over the rounds started in the window.
  { pattern: new RegExp(`^comment-(p90-|max-)?min:(${COMMENT_STAGES.join("|")})${SCOPE}`),
    make: ([, stat, stage, scope]) => ({ unit: "min", better: "lower",
      describe: `${stat === "p90-" ? "90th percentile" : stat === "max-" ? "slowest" : "median"} minutes ${STAGE_TEXT[stage as CommentStage]} on a page comment to ${scope === "all" ? "any project" : scope}, per round (open ones at their age)`,
      compute(input) {
        if (!input.commentRounds) return { value: null, n: 0 };
        const mine = input.commentRounds.filter((r) => inScope(scope!)(r.project) && r.startedAt >= input.from && r.startedAt < input.to);
        const s = stageSummary(mine.map((r) => stageTimes(r, input.asOf ?? input.to)[stage as CommentStage]));
        const ms = stat === "p90-" ? s.p90Ms : stat === "max-" ? s.maxMs : s.medianMs;
        return { value: ms === null ? null : ms / 60_000, n: s.n, ...(s.unknown ? { unknown: s.unknown } : {}) };
      } }) },
  { pattern: new RegExp(`^fix-landing-min(-p90)?${SCOPE}`),
    make: ([, tail, scope]) => ({ unit: "min", better: "lower",
      describe: `${tail ? "90th percentile" : "median"} minutes from a fix's commit being written (git's author date) to it on the integration branch, for page comments to ${scope === "all" ? "any project" : scope}: rounds started in the window, each commit once (one waiting to land at its age)`,
      compute(input) {
        if (!input.fixLandings) return { value: null, n: 0 };
        const { minutes, unknown } = fixLandingMinutes(input.fixLandings.filter((f) => inScope(scope!)(f.project) && f.startedAt >= input.from && f.startedAt < input.to), input.asOf ?? input.to);
        return { value: tail ? p90(minutes) : median(minutes), n: minutes.length, ...(unknown ? { unknown } : {}) };
      } }) },
  { pattern: new RegExp(`^lead-answer-late-share${SCOPE}`),
    make: ([, scope]) => ({ unit: "%", better: "lower", describe: `share of leads' answers to their own member's last message in ${scope} runs, sent while that member was in a turn, that it read over 5 minutes later (fyi, urgent and usage-limit holds left out)`,
      compute(input) {
        if (!input.leadAnswers) return { value: null, n: 0 };
        const mine = inWindow(input.leadAnswers.filter((a) => inScope(scope!)(a.project)), input.from, input.to);
        return { value: mine.length ? (100 * mine.filter((a) => a.late).length) / mine.length : null, n: mine.length };
      } }) },
  { pattern: new RegExp(`^changes-requested-per-item${SCOPE}`),
    make: ([, scope]) => ({ unit: "requests/item", better: "lower", describe: `times the founder asked for changes on an item from ${scope}, per item`,
      compute(input) {
        if (!input.items) return { value: null, n: 0 };
        const mine = inWindow(input.items.filter((i) => inScope(scope!)(i.project)), input.from, input.to);
        return { value: mine.length ? sum(mine.map((i) => i.changes)) / mine.length : null, n: mine.length };
      } }) },
  { pattern: new RegExp(`^rebase-wait-min${SCOPE}`),
    make: ([, scope]) => ({ unit: "min", better: "lower", describe: `median minutes a ${scope} pipeline run waited for a rebase by hand: from a deferred landing or the gate's "Rebase first" to its rebased round`,
      compute(input) {
        const minutes = rebaseMinutes(input, scope!);
        return minutes ? { value: median(minutes), n: minutes.length } : { value: null, n: 0 };
      } }) },
  { pattern: new RegExp(`^rebase-wait-min-p90${SCOPE}`),
    make: ([, scope]) => ({ unit: "min", better: "lower", describe: `the tail (90th percentile) of minutes a ${scope} pipeline run waited for a rebase by hand`,
      compute(input) {
        const minutes = rebaseMinutes(input, scope!);
        return minutes ? { value: p90(minutes), n: minutes.length } : { value: null, n: 0 };
      } }) },
  { pattern: new RegExp(`^suites-per-landing@(${SUITE_PROJECT})$`),
    make: ([, scope]) => ({ unit: "suites/landing", better: "lower", describe: `full test suites run in ${scope}'s checkouts, by agents and by the landing command, per landing`,
      compute(input) {
        const span = suiteSpan(input);
        const lands = landingsIn(input, scope!)?.filter((l) => span && l.at >= span.from && l.at < span.to);
        if (!span || !lands) return { value: null, n: 0 };
        return { value: lands.length ? input.suites!.suites.filter((s) => s.startedAt >= span.from && s.startedAt < span.to).length / lands.length : null, n: lands.length };
      } }) },
  { pattern: new RegExp(`^suite-overlap-h-per-day@(${SUITE_PROJECT})$`),
    make: ([, scope]) => ({ unit: "h/day", better: "lower", describe: `hours a day with two or more of ${scope}'s full test suites running at once, waiting left out`,
      compute(input) {
        const span = suiteSpan(input);
        if (!span) return { value: null, n: 0 };
        return { value: overlapMs(input.suites!.suites, span.from, span.to) / 3_600_000 / ((span.to - span.from) / 86_400_000), n: input.suites!.suites.length };
      } }) },
];

/** The part of the window suites were counted in: from the first one counted, to now; null when there is none. */
function suiteSpan(input: MetricInput): { from: number; to: number } | null {
  if (!input.suites) return null;
  const from = Math.max(input.from, input.suites.since), to = Math.min(input.to, input.asOf ?? input.to);
  return to > from ? { from, to } : null;
}

/** What each comment-timing stage spans, as a metric describes it. */
const STAGE_TEXT: Record<CommentStage, string> = {
  fixed: "from the comment (or its still-wrong return) to the lead's fixed",
  waiting: "from the comment (or its still-wrong return) to the team's first working mark", working: "from the first working mark to the lead's fixed", "on-dev": "from fixed to the fix on the integration branch",
  seen: "from the fix on dev to the founder seeing it", verdict: "from the founder seeing a fix to his verdict", whole: "from the comment (or its still-wrong return) to the founder seeing its fix",
};

/** FysikLab's families and the prose names its older trailers used (its registry's FAMILIES): in old commits only, measured by nothing now. */
const FYSIKLAB = [/^gate-min:/, /^gate-min-per-call:/, /^gate-wait-s-per-call:/, /^gate-share@/, /^gate-min-per-comment@/, /^named-gate-share@/,
  /^land-typecheck-s$/, /^land-deferrals:/, /^commit-to-dev-min@/, /^unreviewed-product-lands$/, /^review-verdict-share:/, /^(steps-reset|round-bumps)-per-run$/];
const FYSIKLAB_ALIASES = ["cosmology lint gate minutes", "cosmology motion-check gate minutes", "share of gate minutes attributable to a named npm script", "seconds added per landing"];

/** The office metric an id stands for, one of FysikLab's own that is only named, or null when none does. */
export function metric(id: string): Metric | null {
  for (const family of OFFICE) {
    const match = family.pattern.exec(id);
    if (match) return { id, ...family.make(match) };
  }
  if (FYSIKLAB.some((p) => p.test(id)) || FYSIKLAB_ALIASES.includes(id)) {
    return { id, unit: "", better: "lower", foreign: "fysiklab", describe: "FysikLab's own metric, which nothing has measured since 2026-12-26: measure by hand", compute: () => ({ value: null, n: 0 }) };
  }
  return null;
}

/** The ids a report shows for a scope, every office family once (each check script its own id). */
export function reportIds(scope: string, scripts: readonly string[]): string[] {
  return [`land-min@${scope}`, `land-tokens@${scope}`, `land-cache-read@${scope}`, `check-share@${scope}`, ...scripts.map((s) => `check-min-per-call:${s}@${scope}`),
    `model-share@${scope}`, `errors-per-run@${scope}`, `reverts@${scope}`, `still-wrong-per-comment@${scope}`, `changes-requested-per-item@${scope}`,
    ...COMMENT_STAGES.map((stage) => `comment-min:${stage}@${scope}`), `comment-p90-min:whole@${scope}`, `comment-max-min:whole@${scope}`,
    `fix-landing-min@${scope}`, `fix-landing-min-p90@${scope}`, `lead-answer-late-share@${scope}`,
    `rebase-wait-min@${scope}`, `rebase-wait-min-p90@${scope}`,
    ...(scope === SUITE_PROJECT ? [`suites-per-landing@${scope}`, `suite-overlap-h-per-day@${scope}`] : [])];
}

/** A check key as an id's script part: `npm run x` and `npm x` are x; another key is kept when an id can carry it. */
export function scriptOf(key: string): string | null {
  const name = /^npm (?:run )?([\w:.-]+)$/.exec(key)?.[1] ?? key;
  return /^[\w:.-]+$/.test(name) ? name : null;
}

export { PHASES };
