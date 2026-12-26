// A project's own claims about its metrics, re-measured: a commit on its landing branch may carry `Measure: <id>, baseline
// <number> (<window>, <source>)`, with `Expect: <id> <op> <number>` and `Revert-if: <id> <op> <number>`. Each is measured
// by the registry over its baseline window (does it agree with the trailer?) and over as long again after the commit,
// capped at now; then one word. Ported by copying from FysikLab (space-app/lib/dev/metrics/registry.mjs parseWindow,
// parseMeasureTrailers, measureTrailer and verdictOf; space-shuttle 2026-12-15): a change within 5% of the before value is
// no change, fewer than 5 samples on either side too few, an after window not yet elapsed not due (a sum over part of it
// reads lower by construction), a trailer without a window compared with its own baseline from the commit to now.
//
// Scope is the office's: `@all` in a project's trailer is that project (FysikLab's `@all` is all of FysikLab's lanes), a
// named project is measured as named, and a scope that is no office project, or one of FysikLab's own ids, is unmeasured.
// Two commits of a project measuring one metric over after windows that overlap name each other: neither effect is its own.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { TrailerCondition, TrailerMeasure } from "../../shared/types.ts";
import { metric, type MeasuredValue, type Metric, type MetricInput } from "./registry.ts";

const run = promisify(execFile);
const DAY = 86_400_000;

export interface Trailer {
  name: string;
  baseline: number | null;
  baselineText: string;
  window: { from: number; to: number } | null;
  unparsed?: boolean;
  expect: { id: string; op: string; number: number }[];
  revertIf: { id: string; op: string; number: number }[];
}

/** A trailer's window, `2026-11-28..12-02` or one day `2026-12-02`, in local days; the end day is included. */
export function parseWindow(text: string): { from: number; to: number } | null {
  const m = /(\d{4})-(\d{2})-(\d{2})(?:\.\.(?:(\d{4})-)?(?:(\d{2})-)?(\d{2}))?/.exec(text);
  if (!m) return null;
  const [, y, mo, d, y2, mo2, d2] = m;
  const from = new Date(+y!, +mo! - 1, +d!).getTime();
  const end = new Date(+(y2 ?? y!), +(mo2 ?? mo!) - 1, +(d2 ?? d!));
  return { from, to: end.setDate(end.getDate() + 1) };
}

/** The `Measure:`, `Expect:` and `Revert-if:` trailers of one commit message. */
export function parseMeasureTrailers(message: string): Trailer[] {
  const lines = message.split("\n");
  const conditions = (key: string) => lines.flatMap((line) => {
    const m = new RegExp(`^${key}:\\s*(\\S+)\\s*(<=|>=|<|>)\\s*(-?[\\d.]+)`).exec(line);
    return m ? [{ id: m[1]!, op: m[2]!, number: Number(m[3]) }] : [];
  });
  const expect = conditions("Expect"), revertIf = conditions("Revert-if");
  return lines.flatMap((line): Omit<Trailer, "expect" | "revertIf">[] => {
    const m = /^Measure:\s*(.+?),\s*baseline\s+(-?[\d.]+)([^(]*)(?:\((.*)\))?\s*$/.exec(line);
    // A trailer whose baseline is no number is reported, not dropped (FysikLab 01468cbc74, "baseline unrecorded").
    const loose = m ? null : /^Measure:\s*(.+?),\s*baseline\b\s*(.*)$/.exec(line);
    if (loose) return [{ name: loose[1]!, baseline: null, baselineText: loose[2]!.trim(), window: null, unparsed: true }];
    if (!m) return [];
    const [, name, number, rest, paren = ""] = m;
    return [{ name: name!, baseline: Number(number), baselineText: `${number}${rest}`.trim(), window: parseWindow(paren) }];
  }).map((trailer) => {
    const id = metric(trailer.name)?.id ?? trailer.name;
    return { ...trailer, expect: expect.filter((c) => c.id === id), revertIf: revertIf.filter((c) => c.id === id) };
  });
}

const holds = (value: number, op: string, number: number) => op === "<" ? value < number : op === "<=" ? value <= number : op === ">" ? value > number : value >= number;

/** One word for after against before, which is the trailer's own baseline when it gave no window. */
export function verdictOf(m: Pick<Metric, "better">, before: MeasuredValue | null, after: MeasuredValue, baseline: number): TrailerMeasure["verdict"] {
  if (after.value == null) return "unmeasured";
  if (after.n < 5 || (before != null && before.n < 5)) return "too few";
  const from = before?.value ?? baseline;
  if (Math.abs(after.value - from) <= Math.abs(from) * 0.05) return "no change";
  return (after.value < from) === (m.better === "lower") ? "helped" : "worse";
}

/** The office metric a project's trailer id stands for: `@all` is the project; another scope must be an office project. */
export function scopedMetric(name: string, project: string, known: ReadonlySet<string>): { metric: Metric | null; note?: string } {
  const m = metric(name);
  if (!m) return { metric: null, note: "no office metric by this name: measure by hand" };
  if (m.foreign) return { metric: null, note: m.describe };
  const [, base, scope] = /^(.*)@([a-z][a-z0-9-]*|all)$/.exec(m.id) ?? [];
  if (scope === "all") return { metric: metric(`${base}@${project}`) };
  if (scope && !known.has(scope)) return { metric: null, note: `no office project "${scope}"` };
  return { metric: m };
}

const value = (v: MeasuredValue | null) => (v ? { value: v.value, n: v.n } : null);

/** When a trailer's after window ends: as long after its commit as its baseline window, planned in full; now without one. */
const afterEnd = (trailer: Trailer, at: number, now: number) => (trailer.window ? at + trailer.window.to - trailer.window.from : now);

/** One trailer re-measured over the office's records. */
export function measureTrailer(trailer: Trailer, commit: { project: string; sha: string; subject: string; at: number }, now: number, data: Omit<MetricInput, "from" | "to">,
  known: ReadonlySet<string>): TrailerMeasure {
  const base = { project: commit.project, sha: commit.sha, subject: commit.subject.slice(0, 120), committedAt: new Date(commit.at).toISOString(), id: trailer.name, baseline: trailer.baselineText };
  const none = { metric: null, before: null, after: null, due: false, expect: [], revertIf: [] };
  if (trailer.unparsed) return { ...base, ...none, verdict: "unparsed", note: "the baseline is not a number" };
  const { metric: m, note } = scopedMetric(trailer.name, commit.project, known);
  if (!m) return { ...base, ...none, verdict: "unmeasured", note };
  const length = trailer.window ? trailer.window.to - trailer.window.from : null;
  const before = trailer.window ? m.compute({ ...data, ...trailer.window }) : null;
  const end = afterEnd(trailer, commit.at, now);
  const after = m.compute({ ...data, from: commit.at, to: Math.min(now, end) });
  const due = length != null && end <= now;
  const conditions = (list: Trailer["expect"]): TrailerCondition[] => list.map((c) => ({ op: c.op, number: c.number, met: after.value == null ? null : holds(after.value, c.op, c.number) }));
  return {
    ...base, ...(m.id !== trailer.name ? { measuredAs: m.id } : {}), metric: m.describe, unit: m.unit,
    window: trailer.window ? { from: localDay(trailer.window.from), to: localDay(trailer.window.to - DAY) } : null,
    before: value(before), after: value(after), due, expect: conditions(trailer.expect), revertIf: conditions(trailer.revertIf),
    verdict: length != null && !due ? "not due" : verdictOf(m, before, after, trailer.baseline!),
  };
}

/**
 * Every trailer re-measured, in the order given. One whose metric a trailer of another commit in its project also measures,
 * over an after window overlapping its own, names those commits in `overlaps`: their effects cannot be told apart.
 */
export function measureTrailers(list: { trailer: Trailer; commit: Parameters<typeof measureTrailer>[1] }[], now: number,
  data: Omit<MetricInput, "from" | "to">, known: ReadonlySet<string>): TrailerMeasure[] {
  const measured = list.map(({ trailer, commit }) => {
    const out = measureTrailer(trailer, commit, now, data, known);
    // The resolved metric, so `@all` and the project's own name are one; none for a trailer that was not measured.
    const id = out.metric == null ? null : out.measuredAs ?? out.id;
    return { out, key: id && `${commit.project} ${id}`, from: commit.at, to: afterEnd(trailer, commit.at, now) };
  });
  return measured.map((a) => {
    const overlaps = measured.filter((b) => a.key && b.key === a.key && b.out.sha !== a.out.sha && a.from < b.to && b.from < a.to).map((b) => b.out.sha);
    return overlaps.length ? { ...a.out, overlaps: [...new Set(overlaps)] } : a.out;
  });
}

function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const SEP = "\x1e";

/** The commits on `ref` that carry a `Measure:` trailer, newest first, read with `git log` (read only); null when unreadable. */
export async function trailerCommits(root: string, ref: string): Promise<{ sha: string; at: number; subject: string; body: string }[] | null> {
  try {
    const { stdout } = await run("git", ["log", "--grep=^Measure:", "-n", "1000", `--format=%H%x00%ct%x00%s%x00%B${SEP}`, ref, "--"],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30_000 });
    return stdout.split(SEP).map((e) => e.replace(/^\n+/, "")).filter(Boolean).flatMap((entry) => {
      const [sha, seconds, subject = "", body = ""] = entry.split("\0");
      return sha ? [{ sha, at: Number(seconds) * 1000, subject, body }] : [];
    });
  } catch {
    return null;
  }
}
