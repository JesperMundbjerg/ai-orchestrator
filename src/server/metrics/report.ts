// The run metrics report (`inbox metrics`, `GET /api/metrics`): for a window of local days, each office project's runs (from
// the run records, filed under the team and project of the agent that ran them), its landings and reverts (landings.ts),
// the founder's still-wrong returns of fixes on its page comments and change requests on its items, and the registry's metrics
// over them (registry.ts), then every project together. Office runs filed under no team are a count of their own.
//
// FysikLab's report (space-app/lib/dev/metrics/report.mjs aggregateRuns, space-shuttle 2026-12-15) sums tokens only over
// runs that have them and counts the rest, so a sum is never mistaken for the whole; so does this one. Nothing here holds a
// session id, a path or any text: a project is its slug, a repository its folder name, a team and an agent their names.

import type { DatabaseSync } from "node:sqlite";
import { sessionKey } from "../db.ts";
import { Adapters } from "../adapter.ts";
import { landingRef } from "../worktrees.ts";
import { fail } from "../../shared/agent-protocol.ts";
import type { MetricsReport, MetricsScope, MetricsTalk, MetricsTrailers, MetricValue } from "../../shared/types.ts";
import { gitFiling, type Filing } from "./runs.ts";
import { branchLandings, pipelineLandings, type Landing } from "./landings.ts";
import { readSuites } from "./suites.ts";
import { manualRebases } from "./rebases.ts";
import { metric, reportIds, scriptOf, type MetricInput, type MetricRun } from "./registry.ts";
import { PHASES, type Phase } from "./phases.ts";
import { captureTotals, readCaptures } from "./captures.ts";
import { commentProjects, commentTiming, readCommentRounds } from "./comments.ts";
import { readFixLandings } from "./fixlandings.ts";
import { readLeadAnswers } from "./answers.ts";
import { measureTrailers, parseMeasureTrailers, trailerCommits } from "./trailers.ts";

const DAY = 86_400_000;
type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (v == null ? null : String(v));
const num = (v: unknown): number | null => (v == null ? null : Number(v));

export interface MetricsQuery {
  /** One project's slug, or every project when left out. */
  project?: string;
  /** Local days `YYYY-MM-DD`, both included; the default is the last seven days through today. */
  from?: string;
  to?: string;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PROJECT = /^[a-z][a-z0-9-]{0,63}$/;

/** A query from a URL's parameters or the CLI's flags, refused with the field it is about. */
export function metricsQuery(params: URLSearchParams): MetricsQuery {
  const query: MetricsQuery = {};
  const project = params.get("project"), from = params.get("from"), to = params.get("to");
  if (project && project !== "all") { if (!PROJECT.test(project)) fail("project", "must be a project's slug (lowercase letters, digits and -) or all"); query.project = project; }
  for (const [key, value] of [["from", from], ["to", to]] as const) {
    if (!value) continue;
    if (!DATE.test(value) || Number.isNaN(localMidnight(value))) fail(key, "must be a local day such as 2026-12-19");
    query[key] = value;
  }
  return query;
}

function localMidnight(day: string): number {
  const [, y, m, d] = DATE.exec(day) ?? [];
  if (!y) return NaN;
  const at = new Date(Number(y), Number(m) - 1, Number(d));
  return at.getFullYear() === Number(y) && at.getMonth() === Number(m) - 1 && at.getDate() === Number(d) ? at.getTime() : NaN;
}

const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** A query's window in epoch ms, [from, to): the end day is included, as FysikLab's trailer windows include theirs. */
export function metricsWindow(query: MetricsQuery, now: Date): { from: number; to: number; fromDay: string; toDay: string } {
  const toDay = query.to ?? dayOf(now.getTime());
  const toStart = localMidnight(toDay);
  const fromDay = query.from ?? dayOf(new Date(toStart).setDate(new Date(toStart).getDate() - 6));
  const from = localMidnight(fromDay);
  const to = new Date(toStart).setDate(new Date(toStart).getDate() + 1);
  if (from > toStart) fail("from", "must be on or before to");
  if (to - from > 366 * DAY + DAY) fail("from", "the window is at most a year");
  return { from, to, fromDay, toDay };
}

export interface MetricsReportsDeps {
  /** A folder's repository and project (default: git and its orchestrator.json, as the run records file them). */
  filing?: (folder: string) => Filing | null;
  adapters?: Adapters;
  /** The branch a repository's landings are read on (default worktrees.ts landingRef). */
  landingRef?: (root: string, integrationBranch: string | null) => { ref: string; name: string };
  landings?: typeof branchLandings;
  trailerCommits?: typeof trailerCommits;
  now?: () => Date;
}

interface Project {
  project: string;
  root: string | null;
  repo: string | null;
}

export class MetricsReports {
  private db: DatabaseSync;
  private deps: MetricsReportsDeps;
  private adapters: Adapters;
  private filing: (folder: string) => Filing | null;

  constructor(db: DatabaseSync, deps: MetricsReportsDeps = {}) {
    this.db = db;
    this.deps = deps;
    this.adapters = deps.adapters ?? new Adapters();
    this.filing = deps.filing ?? gitFiling(this.adapters);
  }

  /**
   * Everything a metric reads over [from, to): the office's projects and their landing branches, runs filed under them,
   * landings, the founder's returns on comments and items. Both the report and the trailers' re-measurement read it.
   */
  private async gather(from: number, to: number) {
    const filings = new Map<string, Filing | null>();
    const fileOf = (folder: string | null) => {
      if (!folder) return null;
      if (!filings.has(folder)) filings.set(folder, this.filing(folder));
      return filings.get(folder) ?? null;
    };

    // The office's projects: every team's and finished project's repository, by the project its orchestrator.json names.
    const teamProject = new Map<string, string>();
    const projects = new Map<string, Project>();
    const teams = [...this.db.prepare("SELECT id, path FROM teams WHERE path IS NOT NULL").all(),
      ...this.db.prepare("SELECT team_id AS id, repo_root AS path FROM finished_projects WHERE repo_root IS NOT NULL").all()] as Row[];
    for (const t of teams) {
      const f = fileOf(str(t.path));
      if (!f?.project) continue;
      teamProject.set(String(t.id), f.project);
      if (!projects.has(f.project)) projects.set(f.project, { project: f.project, root: f.root, repo: f.repo });
    }
    // A team whose record names no checkout (a standing team): the project its sessions are filed under, from their own
    // checkouts (runs.ts), so its page comments and items count where its runs do.
    for (const r of this.db.prepare(`SELECT team_id, project, COUNT(*) AS n FROM run_sessions WHERE team_id IS NOT NULL AND project IS NOT NULL
      GROUP BY team_id, project ORDER BY n DESC`).all() as Row[]) if (!teamProject.has(String(r.team_id))) teamProject.set(String(r.team_id), String(r.project));

    const runs = (this.db.prepare(`SELECT r.*, s.project, s.team_id, s.team_name FROM runs r JOIN run_sessions s ON s.session_key = r.session_key
      WHERE r.started_at >= ? AND r.started_at < ?`).all(from, to) as Row[]);
    const metricRuns: (MetricRun & { team: string | null; harness: string; sessionKey: string; row: Row })[] = runs.map((r) => {
      return {
        project: str(r.project), teamId: str(r.team_id), team: str(r.team_name), harness: String(r.harness), sessionKey: String(r.session_key), row: r,
        startedAt: Number(r.started_at), activeMs: Number(r.active_ms), phases: JSON.parse(String(r.phases)) as Record<Phase, number>,
        checks: JSON.parse(String(r.checks)) as Record<string, { calls: number; ms: number }>, errors: Number(r.errors),
        // The run's own messages: a child's tokens are unknown once Claude prunes its file, which would leave most runs unsummed.
        tokens: num(r.tokens),
        cacheRead: num(r.cache_read),
      };
    });
    for (const r of metricRuns) if (r.project && !projects.has(r.project)) projects.set(r.project, { project: r.project, root: null, repo: null });

    // Landings: what reached each project's landing branch (all of them, for the total), and pipeline landings published elsewhere.
    const landed = new Set<string>();
    const landings: Landing[] = [];
    const branches = new Map<string, string>();
    const refs = new Map<string, { root: string; ref: string }>();
    for (const p of projects.values()) {
      if (!p.root || !p.repo) continue;
      const adapter = this.adapters.read(p.root, p.repo).adapter;
      let ref: { ref: string; name: string };
      try {
        ref = (this.deps.landingRef ?? landingRef)(p.root, adapter?.integrationBranch ?? null);
      } catch {
        continue;
      }
      const found = await (this.deps.landings ?? branchLandings)(p.root, ref.ref, p.project, from, to);
      if (!found) continue;
      landed.add(p.project);
      branches.set(p.project, ref.name);
      refs.set(p.project, { root: p.root, ref: ref.ref });
      landings.push(...found);
    }
    const shas = new Set(landings.map((l) => l.sha));
    for (const l of pipelineLandings(this.db, from, to)) {
      const project = teamProject.get(l.teamId);
      if (project && landed.has(project) && !shas.has(l.tip)) { landings.push({ project, sha: l.tip, at: l.at, revert: false, pipeline: true }); shas.add(l.tip); }
    }

    // Page comments, and their timing, also file a team nothing above names, by its fix commits (comments.ts).
    const repos = [...projects.values()].flatMap((p) => (p.root ? [{ project: p.project, root: p.root }] : []));
    const commentProject = await commentProjects(this.db, teamProject, repos);
    const leftOut = new Set<string>();

    // The founder's returns: still-wrong verdicts on a fix of each page comment to a project's team, change requests on each
    // item. A verdict on a round with no fix entry (a decline or an answer sent back) is no failed fix (comments.ts).
    const comments = (this.db.prepare(`SELECT c.id, c.team_id, c.created_at, (SELECT COUNT(*) FROM page_comment_entries e WHERE e.comment_id = c.id AND e.kind = 'verdict' AND e.verdict = 'still-wrong'
        AND EXISTS (SELECT 1 FROM page_comment_entries f WHERE f.comment_id = c.id AND f.kind = 'fix' AND f.n < e.n AND f.n > COALESCE((SELECT MAX(p.n) FROM page_comment_entries p
          WHERE p.comment_id = c.id AND p.kind = 'verdict' AND p.verdict = 'still-wrong' AND p.n < e.n), 0))) AS returns
      FROM page_comments c WHERE c.created_at >= ? AND c.created_at < ?`).all(new Date(from).toISOString(), new Date(to).toISOString()) as Row[])
      .flatMap((c) => {
        const project = commentProject.get(String(c.team_id));
        if (!project) leftOut.add(String(c.id));
        return project ? [{ project, at: Date.parse(String(c.created_at)), returns: Number(c.returns) }] : [];
      });
    const filed = this.db.prepare("SELECT project FROM run_sessions WHERE session_key = ?");
    const items = (this.db.prepare(`SELECT i.created_at, t.harness, t.session_id, t.cwd, p.root, (SELECT COUNT(*) FROM replies r WHERE r.item_id = i.id AND r.action = 'request_changes') AS changes
      FROM items i JOIN tasks t ON t.id = i.task_id JOIN projects p ON p.id = t.project_id WHERE i.created_at >= ? AND i.created_at < ?`).all(new Date(from).toISOString(), new Date(to).toISOString()) as Row[])
      .flatMap((i) => {
        // Filed as the session that asked is filed; else by the session's folder, then the inbox project's.
        const project = str((filed.get(sessionKey(String(i.harness), String(i.session_id))) as Row | undefined)?.project) ?? fileOf(str(i.cwd))?.project ?? fileOf(str(i.root))?.project ?? null;
        return project ? [{ project, at: Date.parse(String(i.created_at)), changes: Number(i.changes) }] : [];
      });

    // Comment timing: every round started in the window, open ones measured to now when the window reaches past it.
    const commentRounds = readCommentRounds(this.db, from, to, commentProject);
    for (const r of commentRounds) if (r.project === null) leftOut.add(r.commentId);
    const asOf = Math.min(to, (this.deps.now ?? (() => new Date()))().getTime());
    const fixLandings = await readFixLandings(commentRounds, repos);
    const leadAnswers = readLeadAnswers(this.db, from, to, asOf);
    // Each rebase by hand a pipeline run waited on, by the project of its team.
    const rebaseWaits = manualRebases(this.db, { from, to }).flatMap((w) => {
      const project = teamProject.get(w.teamId);
      return project ? [{ project, at: w.at, ms: w.ms }] : [];
    });
    const input: MetricInput = { runs: metricRuns, landings, comments, commentRounds, fixLandings, leadAnswers, asOf, items, rebaseWaits, suites: readSuites(this.db, from, to), landed, from, to };
    // By the project of the holder's team; one of no team, or of a team filed nowhere, counts only in the whole.
    const captures = readCaptures(this.db, from, to).map((h) => ({ ...h, project: (h.teamId && teamProject.get(h.teamId)) || null }));
    return { captures, input, projects, branches, refs, metricRuns, landings, landed, comments, commentRounds, items, leftOut };
  }

  /**
   * Every Measure: trailer on each office project's landing branch (or one project's), re-measured over the office's
   * records from the earliest baseline window to now. A repository that cannot be read is listed in `unread`.
   */
  async trailers(query: Pick<MetricsQuery, "project"> = {}): Promise<MetricsTrailers> {
    const now = (this.deps.now ?? (() => new Date()))();
    const end = now.getTime() + 1;
    const first = await this.gather(end - DAY, end);
    const wanted = query.project ? [query.project] : [...first.projects.keys()];
    const commits = new Map<string, NonNullable<Awaited<ReturnType<typeof trailerCommits>>>>();
    const unread: string[] = [];
    for (const project of wanted) {
      const at = first.refs.get(project);
      const found = at ? await (this.deps.trailerCommits ?? trailerCommits)(at.root, at.ref) : null;
      if (found) commits.set(project, found); else unread.push(project);
    }
    const parsed = [...commits].flatMap(([project, list]) => list.flatMap((c) => parseMeasureTrailers(c.body).map((trailer) => ({ project, c, trailer }))));
    // One read of the records over everything the trailers look at: their windows, and from each commit to now.
    const from = Math.min(end - DAY, ...parsed.map(({ c, trailer }) => Math.min(c.at, trailer.window?.from ?? c.at)));
    const data = from < end - DAY ? await this.gather(from, end) : first;
    const known = new Set(data.projects.keys());
    return {
      generatedAt: now.toISOString(),
      projects: [...commits].map(([project, list]) => ({ project, landingBranch: data.branches.get(project) ?? first.branches.get(project) ?? "", commits: list.length })),
      unread,
      trailers: measureTrailers(parsed.map(({ project, c, trailer }) => ({ trailer, commit: { project, sha: c.sha, subject: c.subject, at: c.at } })), now.getTime(), data.input, known),
    };
  }

  async report(query: MetricsQuery = {}): Promise<MetricsReport> {
    const now = (this.deps.now ?? (() => new Date()))();
    const { from, to, fromDay, toDay } = metricsWindow(query, now);
    const { input, projects, branches, metricRuns, landings, landed, comments, commentRounds, items, leftOut, captures } = await this.gather(from, to);
    const teamNames = new Map((this.db.prepare("SELECT id, name FROM teams").all() as Row[]).map((t) => [String(t.id), String(t.name)]));
    const wanted = query.project ? [projects.get(query.project) ?? { project: query.project, root: null, repo: null }] : [...projects.values()];
    const scope = (project: string, p: Project | null): MetricsScope => {
      const mine = metricRuns.filter((r) => r.project !== null && (project === "all" || r.project === project));
      const lands = landings.filter((l) => project === "all" || l.project === project);
      const readable = project === "all" ? landed.size > 0 : landed.has(project);
      const checks: Record<string, { calls: number; ms: number }> = {};
      for (const r of mine) for (const [k, g] of Object.entries(r.checks)) { const c = (checks[k] ??= { calls: 0, ms: 0 }); c.calls += g.calls; c.ms += g.ms; }
      const phases = Object.fromEntries(PHASES.map((ph) => [ph, mine.reduce((n, r) => n + (r.phases[ph] ?? 0), 0)])) as MetricsScope["phases"];
      const known = mine.filter((r) => r.row.tokens != null);
      const teamsOf = new Map<string, { team: string | null; runs: number; activeMs: number }>();
      for (const r of mine) { const t = teamsOf.get(r.team ?? "") ?? { team: r.team, runs: 0, activeMs: 0 }; t.runs++; t.activeMs += r.activeMs; teamsOf.set(r.team ?? "", t); }
      const byHarness: MetricsScope["byHarness"] = {};
      for (const r of mine) { const h = (byHarness[r.harness] ??= { runs: 0, activeMs: 0 }); h.runs++; h.activeMs += r.activeMs; }
      const talks = new Map<string, MetricsTalk>();
      for (const r of mine) {
        const version = r.row.talk == null ? null : Number(r.row.talk) === 2 ? 2 : 1;
        const t = talks.get(String(version)) ?? { talk: version, runs: 0, counted: 0, toolSearch: 0, officeCalls: 0, officeFailed: 0 };
        t.runs++;
        if (r.row.office_calls != null) {
          t.counted++;
          t.toolSearch += Number(r.row.tool_search ?? 0); t.officeCalls += Number(r.row.office_calls); t.officeFailed += Number(r.row.office_failed ?? 0);
        }
        talks.set(String(version), t);
      }
      const byTalk = [...talks.values()].sort((a, b) => (b.talk ?? 0) - (a.talk ?? 0));
      const myComments = comments.filter((c) => project === "all" || c.project === project);
      const myItems = items.filter((i) => project === "all" || i.project === project);
      const myRounds = commentRounds.filter((r) => r.project !== null && (project === "all" || r.project === project));
      const roundsByTeam = new Map<string, typeof myRounds>();
      for (const r of myRounds) roundsByTeam.set(r.teamId, [...(roundsByTeam.get(r.teamId) ?? []), r]);
      const scripts = Object.entries(checks).sort((a, b) => b[1].ms - a[1].ms).map(([k]) => scriptOf(k)).filter((s): s is string => s !== null);
      const metrics: MetricValue[] = reportIds(project, [...new Set(scripts)].slice(0, 5)).map((id) => {
        const m = metric(id)!;
        const measured = m.compute(input);
        return { id, unit: m.unit, better: m.better, describe: m.describe, value: measured.value, n: measured.n, ...(measured.unknown ? { unknown: measured.unknown } : {}) };
      });
      return {
        project, repo: p?.repo ?? null, landingBranch: branches.get(project) ?? null,
        landings: readable ? lands.length : null, reverts: readable ? lands.filter((l) => l.revert).length : null,
        runs: mine.length, activeMs: mine.reduce((n, r) => n + r.activeMs, 0), phases,
        tokens: {
          input: known.reduce((n, r) => n + Number(r.row.input ?? 0), 0), output: known.reduce((n, r) => n + Number(r.row.output ?? 0), 0),
          cacheWrite: known.reduce((n, r) => n + Number(r.row.cache_write ?? 0), 0), cacheRead: known.reduce((n, r) => n + Number(r.row.cache_read ?? 0), 0),
          fresh: known.reduce((n, r) => n + Number(r.row.tokens), 0), runsWithoutTokens: mine.length - known.length,
        },
        checks, errors: mine.reduce((n, r) => n + r.errors, 0),
        byTeam: [...teamsOf.values()].sort((a, b) => b.activeMs - a.activeMs), byHarness, byTalk,
        comments: myComments.length, stillWrongReturns: myComments.reduce((n, c) => n + c.returns, 0),
        commentTiming: commentTiming(myRounds, input.asOf!),
        commentTimingByTeam: [...roundsByTeam].map(([id, rounds]) => ({ team: teamNames.get(id) ?? id, timing: commentTiming(rounds, input.asOf!) }))
          .sort((a, b) => b.timing.rounds - a.timing.rounds || a.team.localeCompare(b.team)),
        captures: captureTotals(captures.filter((c) => project === "all" || c.project === project), (id) => teamNames.get(id) ?? id),
        items: myItems.length, changesRequested: myItems.reduce((n, i) => n + i.changes, 0),
        metrics,
      };
    };

    const loose = metricRuns.filter((r) => r.teamId === null);
    return {
      from: fromDay, to: toDay, generatedAt: now.toISOString(),
      projects: wanted.map((p) => scope(p.project, p)).sort((a, b) => b.activeMs - a.activeMs || a.project.localeCompare(b.project)),
      all: scope("all", null),
      unattributed: { sessions: new Set(loose.map((r) => r.sessionKey)).size, runs: loose.length, withoutProject: loose.filter((r) => r.project === null).length, comments: leftOut.size },
    };
  }
}
