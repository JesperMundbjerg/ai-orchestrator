// Comment timing (founder decision on card 1452e7ce, "Measure it"): how long a founder's page comment takes to become a
// fix he has seen, per comment and round, from records the office keeps. A round is the comment (round 1) or a still-wrong
// verdict that sent it back (each later round); its stages:
//   fixed    the round's start → the lead's last `inbox comment fixed` in it (the thread's fix entry);
//   waiting  the round's start → the team's first working mark in it (work_at); working: that mark → the same fix. Fixed,
//            split in two;
//   on-dev   → the fix first found on the team's integration branch (page_comment_timing.on_dev_at, pagecomments.ts);
//   seen     → the founder first opening its marker or its page once on dev (seen_at), or his verdict when that came first;
//   verdict  → his verdict (verified, or still wrong, which starts the next round);
//   whole    the round's start → seen: comment to visible.
// A round closed without a fix (declined, answered, withdrawn, or sent back before any fix) is not a fix and is left out.
// A round still open at `asOf` counts at its age in the stage it reached; the stages after it do not count it. A stage
// the records cannot time (on dev for a team with no integration branch, or a round fixed before the office kept it) is
// unknown, never 0; so are waiting and working for a round fixed with no mark kept, or begun before the office kept marks.
// Every comment counts, agents' included: the office cannot tell which ones the founder wrote.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import type { CommentTry, FixPace } from "../../shared/pagecomments.ts";
import { commentCaptures } from "./captures.ts";
import type { CommentStage, MetricsCommentTiming, MetricsStageTime } from "../../shared/types.ts";

export const COMMENT_STAGES: readonly CommentStage[] = ["fixed", "waiting", "working", "on-dev", "seen", "verdict", "whole"];

/** One round of one comment, as the records hold it (ms since the epoch; null: not happened, or not recorded). */
export interface CommentRound {
  commentId: string;
  round: number;
  teamId: string;
  project: string | null;
  startedAt: number;
  /** The team's first working mark in the round. */
  workAt: number | null;
  /** When work began cannot be told: fixed with no mark kept, or begun before the office kept marks. */
  workUnknown: boolean;
  fixedAt: number | null;
  /** The commit that fix names, as it was given (fixlandings.ts). */
  fixCommit: string | null;
  onDevAt: number | null;
  seenAt: number | null;
  seenHow: "marker" | "page" | null;
  verdictAt: number | null;
  /** The fix was called and waits for its commit to reach the integration branch (only the current round). */
  landing: boolean;
  /** The round's fix was in place at its end, or is now: not one its lead took back, nor one still waiting to land. */
  stands: boolean;
}

/** A stage of one round: its length, open at its age, unknown, or not reached. */
export type StageTime = { ms: number; open: boolean } | "unknown" | null;

type Row = Record<string, unknown>;
const run = promisify(execFile);
const at = (v: unknown): number | null => (v == null ? null : Date.parse(String(v)));

/**
 * The project each team's page comments are filed under: the team's own (teamProject), and for a team no record names one
 * for (forgotten before the office kept finished projects), the one whose repository holds its comments' fix commits. All
 * that are found must be in one project's; a commit found nowhere says nothing. Not by the pages' origin: projects share
 * one. Any other team stays filed nowhere, and the report counts its comments as left out. One git call per repository,
 * read only, and none when every team is named.
 */
export async function commentProjects(db: DatabaseSync, teamProject: ReadonlyMap<string, string>, repos: readonly { project: string; root: string }[]): Promise<Map<string, string>> {
  const fixes = (db.prepare(`SELECT DISTINCT c.team_id, e.commit_sha FROM page_comment_entries e JOIN page_comments c ON c.id = e.comment_id
    WHERE e.kind = 'fix' AND e.commit_sha IS NOT NULL`).all() as Row[])
    .map((r) => ({ team: String(r.team_id), sha: String(r.commit_sha) }))
    .filter((f) => !teamProject.has(f.team) && /^[0-9a-f]{7,64}$/.test(f.sha));
  const out = new Map(teamProject);
  if (!fixes.length) return out;
  const shas = [...new Set(fixes.map((f) => f.sha))];
  const held = new Map<string, Set<string>>();
  await Promise.all(repos.map(async ({ project, root }) => {
    for (const sha of await commitsIn(root, shas)) held.set(sha, (held.get(sha) ?? new Set()).add(project));
  }));
  const named = new Map<string, Set<string>>();
  for (const f of fixes) for (const project of held.get(f.sha) ?? []) named.set(f.team, (named.get(f.team) ?? new Set()).add(project));
  for (const [team, projects] of named) if (projects.size === 1) out.set(team, [...projects][0]!);
  return out;
}

/** Those of `shas` that are commits of the repository at `root`; none when it cannot be read. */
async function commitsIn(root: string, shas: readonly string[]): Promise<string[]> {
  try {
    const asked = run("git", ["cat-file", "--batch-check=%(objecttype)"], { cwd: root, encoding: "utf8", timeout: 30_000 });
    // A git that ends before reading is told by its exit, not here.
    asked.child.stdin?.on("error", () => {});
    asked.child.stdin?.end(shas.map((s) => `${s}^{commit}\n`).join(""));
    // One line per name asked, in order: its type, or the name and "missing" or "ambiguous".
    const answers = (await asked).stdout.split("\n");
    return shas.filter((_, i) => answers[i] === "commit");
  } catch {
    return [];
  }
}

/** Every round that started in [from, to) (of one comment, with `only`), with the team's project (null when the office files the team under none). */
export function readCommentRounds(db: DatabaseSync, from: number, to: number, teamProject: ReadonlyMap<string, string>, only: string | null = null): CommentRound[] {
  // A held comment (a group not sent yet) has not reached anyone: its clock has not started.
  const comments = db.prepare("SELECT id, team_id, status, created_at, landing_commit FROM page_comments WHERE status != 'held' AND (? IS NULL OR id = ?)").all(only, only) as Row[];
  const entries = db.prepare("SELECT kind, verdict, at, commit_sha FROM page_comment_entries WHERE comment_id = ? ORDER BY n");
  const timing = db.prepare("SELECT round, work_at, on_dev_at, seen_at, seen_how FROM page_comment_timing WHERE comment_id = ?");
  // Set when marks began to be kept in an office that had comments already (migration 70).
  const since = db.prepare("SELECT value FROM office_settings WHERE key = 'comments.work-since'").get() as Row | undefined;
  const marksSince = since ? Date.parse(JSON.parse(String(since.value)) as string) : -Infinity;
  const out: CommentRound[] = [];
  for (const c of comments) {
    const id = String(c.id); const status = String(c.status);
    const kept = new Map((timing.all(id) as Row[]).map((t) => [Number(t.round), t]));
    const rounds: Array<{ start: number; fix: number | null; commit: string | null; verdict: number | null; sentBack: boolean }> = [{ start: at(c.created_at)!, fix: null, commit: null, verdict: null, sentBack: false }];
    for (const e of entries.all(id) as Row[]) {
      const r = rounds.at(-1)!;
      if (e.kind === "fix") { r.fix = at(e.at); r.commit = e.commit_sha == null ? null : String(e.commit_sha); }
      else if (e.kind === "verdict" && r.fix !== null && r.verdict === null) r.verdict = at(e.at);
      if (e.kind === "verdict" && e.verdict === "still-wrong") { r.sentBack = true; rounds.push({ start: at(e.at)!, fix: null, commit: null, verdict: null, sentBack: false }); }
    }
    rounds.forEach((r, i) => {
      const current = i === rounds.length - 1;
      // Not a fix: a round sent back before any fix (a decline or an answer not accepted), or one closed that way now.
      if (r.fix === null && (!current || ["declined", "answered", "withdrawn"].includes(status))) return;
      if (current && status === "withdrawn") return;
      if (r.start < from || r.start >= to) return;
      const t = kept.get(i + 1);
      const seenAt = at(t?.seen_at);
      const workAt = at(t?.work_at);
      out.push({
        commentId: id, round: i + 1, teamId: String(c.team_id), project: teamProject.get(String(c.team_id)) ?? null,
        startedAt: r.start, workAt, workUnknown: r.start < marksSince || (workAt === null && r.fix !== null), fixedAt: r.fix, fixCommit: r.commit, onDevAt: at(t?.on_dev_at), seenAt, seenHow: seenAt === null ? null : (t?.seen_how as "marker" | "page" | null) ?? null,
        verdictAt: r.verdict, landing: current && status === "working" && c.landing_commit != null,
        stands: r.fix !== null && (!current || status === "fixed"),
      });
    });
  }
  return out;
}

/** Each stage of one round as of `asOf` (later events are taken as not yet happened). */
export function stageTimes(r: CommentRound, asOf: number): Record<CommentStage, StageTime> {
  const by = (t: number | null) => (t !== null && t <= asOf ? t : null);
  const fixed = by(r.fixedAt); const onDev = by(r.onDevAt); const verdict = by(r.verdictAt);
  // A verdict means he looked: seen is the first opening, or the verdict when that came first.
  const opened = by(r.seenAt);
  const seen = opened !== null && (verdict === null || opened <= verdict) ? opened : verdict;
  const span = (a: number, b: number | null): StageTime => (b === null ? { ms: Math.max(0, asOf - a), open: true } : { ms: Math.max(0, b - a), open: false });
  const out: Record<CommentStage, StageTime> = { fixed: null, waiting: null, working: null, "on-dev": null, seen: null, verdict: null, whole: null };
  out.fixed = span(r.startedAt, fixed);
  out.whole = span(r.startedAt, seen);
  const work = by(r.workAt);
  if (r.workUnknown) out.waiting = out.working = "unknown";
  else {
    out.waiting = span(r.startedAt, work);
    if (work !== null) out.working = span(work, fixed);
  }
  if (fixed === null) return out;
  // On dev: timed when kept; open while the fix waits to land; otherwise the records cannot say.
  if (onDev !== null) out["on-dev"] = span(fixed, Math.max(fixed, onDev));
  else if (r.landing && seen === null) { out["on-dev"] = span(fixed, null); return out; }
  else out["on-dev"] = "unknown";
  out.seen = onDev === null ? "unknown" : span(Math.max(fixed, onDev), seen === null ? null : Math.max(seen, fixed, onDev));
  if (seen === null) return out;
  // Seen only by the verdict: when he first looked, and so how long he took to judge, the records cannot say.
  out.verdict = seen === opened ? span(seen, verdict === null ? null : Math.max(verdict, seen)) : "unknown";
  return out;
}

/**
 * How long each try of one comment took from being sent, and what its captures cost (captures.ts), oldest first. A try the
 * records say nothing of is left out, and so is each part they do not know.
 */
export function commentTries(db: DatabaseSync, id: string): CommentTry[] {
  const rounds = new Map(readCommentRounds(db, -Infinity, Infinity, new Map(), id).map((r) => [r.round, r]));
  const captures = commentCaptures(db, id);
  const last = 1 + Number((db.prepare("SELECT COUNT(*) AS n FROM page_comment_entries WHERE comment_id = ? AND kind = 'verdict' AND verdict = 'still-wrong'").get(id) as Row).n);
  const waits = answerWaits(db, id);
  const out: CommentTry[] = [];
  for (let round = 1; round <= last; round++) {
    const r = rounds.get(round);
    // The founder's own time is told apart, so it is in neither of the team's.
    const theirs = (until: number) => waits.reduce((n, w) => n + Math.max(0, Math.min(w.to, until) - Math.max(w.from, r!.startedAt)), 0);
    const team = (t: number | null) => (r && t !== null ? Math.max(0, t - r.startedAt - theirs(t)) : null);
    // Up to its fix; only the current round is without one, so all its answers are its own.
    const until = r?.stands ? r.fixedAt! : Infinity;
    const one: CommentTry = {
      round, takenUpMs: r && !r.workUnknown ? team(r.workAt) : null, fixedMs: r?.stands ? team(r.fixedAt) : null, answerMs: r ? theirs(until) || null : null,
      verdict: r?.stands && r.verdictAt !== null ? (round < last ? "still-wrong" : "verified") : null,
      verdictMs: r?.stands && r.verdictAt !== null ? Math.max(0, r.verdictAt - r.fixedAt!) : null, captures: captures.get(round) ?? null,
    };
    if (one.takenUpMs !== null || one.fixedMs !== null || one.answerMs !== null || one.captures) out.push(one);
  }
  return out;
}

/** When the team waited for the founder's answer: from its question to the answer, or to a fix or verdict that came without one. One still open is not counted. */
function answerWaits(db: DatabaseSync, id: string): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let asked: number | null = null;
  for (const e of db.prepare("SELECT kind, from_side, at FROM page_comment_entries WHERE comment_id = ? ORDER BY n").all(id) as Row[]) {
    if (e.kind === "question") asked ??= at(e.at);
    else if (asked !== null && ((e.kind === "answer" && e.from_side === "founder") || e.kind === "fix" || e.kind === "verdict")) { out.push({ from: asked, to: at(e.at)! }); asked = null; }
  }
  return out;
}

const WEEK = 7 * 86_400_000;

/**
 * The typical (median) time from sent to fixed of the fixes made in the last 7 days, and of those in the 7 days before. Each
 * fix counts, so a comment sent back and fixed again counts twice. One query over those two weeks' fixes, since the queue
 * asks each time it opens (as metrics measures `fixed`: the founder's time to answer is in it); it takes a round's fix as readCommentRounds does: the last one in it, and only one that stands.
 */
export function fixPace(db: DatabaseSync, now: number): FixPace {
  const fixes = (db.prepare(`SELECT f.at AS fixed, coalesce((SELECT max(v.at) FROM page_comment_entries v
      WHERE v.comment_id = f.comment_id AND v.n < f.n AND v.kind = 'verdict' AND v.verdict = 'still-wrong'), c.created_at) AS sent,
      (SELECT x.kind FROM page_comment_entries x WHERE x.comment_id = f.comment_id AND x.n > f.n AND (x.kind = 'fix' OR (x.kind = 'verdict' AND x.verdict = 'still-wrong')) ORDER BY x.n LIMIT 1) AS next, c.status
    FROM page_comment_entries f JOIN page_comments c ON c.id = f.comment_id WHERE f.kind = 'fix' AND f.at > ? AND f.at <= ?`)
    .all(new Date(now - 2 * WEEK).toISOString(), new Date(now).toISOString()) as Row[])
    .filter((f) => f.next === "verdict" || (f.next == null && f.status === "fixed"))
    .map((f) => ({ fixedAt: at(f.fixed)!, ms: Math.max(0, at(f.fixed)! - at(f.sent)!) }));
  const typical = (from: number, to: number) => {
    const s = stageSummary(fixes.filter((f) => f.fixedAt > from && f.fixedAt <= to).map((f) => ({ ms: f.ms, open: false })));
    return { medianMs: s.medianMs, fixes: s.n };
  };
  // What has no fix yet is in neither figure: how many that is, and since when the oldest waits in its current round.
  const open = db.prepare(`SELECT COUNT(*) AS n, min(coalesce((SELECT max(v.at) FROM page_comment_entries v WHERE v.comment_id = c.id AND v.kind = 'verdict' AND v.verdict = 'still-wrong'), c.created_at)) AS since
    FROM page_comments c WHERE c.status IN ('queued', 'delivered', 'working', 'asked', 'failed')`).get() as Row;
  return { open: { comments: Number(open.n), oldestMs: open.since == null ? null : Math.max(0, now - at(open.since)!) }, recent: typical(now - WEEK, now), before: typical(now - 2 * WEEK, now - WEEK) };
}

/** The nearest-rank percentile of sorted values. */
const rank = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;

/** Median, 90th percentile and slowest of the rounds' stage times, with counts; null values when nothing was timed. */
export function stageSummary(times: readonly StageTime[]): MetricsStageTime {
  const timed = times.filter((t): t is { ms: number; open: boolean } => t !== null && t !== "unknown");
  const ms = timed.map((t) => t.ms).sort((a, b) => a - b);
  return {
    n: ms.length, open: timed.filter((t) => t.open).length, unknown: times.filter((t) => t === "unknown").length,
    medianMs: ms.length ? (ms.length % 2 ? ms[(ms.length - 1) / 2]! : (ms[ms.length / 2 - 1]! + ms[ms.length / 2]!) / 2) : null,
    p90Ms: ms.length ? rank(ms, 0.9) : null, maxMs: ms.length ? ms.at(-1)! : null,
  };
}

/** The timing of a set of rounds as of `asOf`: each stage summarised, and how the seen ones were seen. */
export function commentTiming(rounds: readonly CommentRound[], asOf: number): MetricsCommentTiming {
  const times = rounds.map((r) => stageTimes(r, asOf));
  const seenBy = { marker: 0, page: 0, verdict: 0 };
  rounds.forEach((r, i) => {
    const whole = times[i]!.whole;
    if (!whole || whole === "unknown" || whole.open) return;
    const opened = r.seenAt !== null && r.seenAt <= asOf && (r.verdictAt === null || r.seenAt <= r.verdictAt);
    seenBy[opened ? (r.seenHow ?? "page") : "verdict"]++;
  });
  return { rounds: rounds.length, seenBy, stages: Object.fromEntries(COMMENT_STAGES.map((s) => [s, stageSummary(times.map((t) => t[s]))])) as Record<CommentStage, MetricsStageTime> };
}
