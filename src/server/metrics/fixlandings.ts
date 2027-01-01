// How long a page comment's finished fix takes to reach dev: from when its commit was written (git's author date) to the
// first sighting of the fix on the team's integration branch (page_comment_timing.on_dev_at). The `on-dev` stage
// (comments.ts) starts at the lead's `fixed`, which a project whose landing tool calls it after its push makes 0 always.
// Git is asked for every window anew, so past fixes count, and at the project's main checkout, so a finished team's do too.
//
// A rebase keeps the author date, so the commit that landed reads as the one first written. One made again while landing
// reads short, and one amended long after it was begun reads long. No sha leaves this folder: the report has only figures.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { CommentRound } from "./comments.ts";

const run = promisify(execFile);

/** One round's fix on its way to dev; `authoredAt` null when its commit is not named or not in the repository. */
export interface FixLanding {
  project: string;
  /** When the round started: a metric's window is over rounds, as comment timing's is. */
  startedAt: number;
  /** The whole commit id, so a commit that fixed several comments counts once. */
  commit: string | null;
  authoredAt: number | null;
  onDevAt: number | null;
  /** Called fixed and waiting for its commit to reach the branch. */
  landing: boolean;
}

/** The fix of each round that has one and is filed under a project. */
export async function readFixLandings(rounds: readonly CommentRound[], repos: readonly { project: string; root: string }[]): Promise<FixLanding[]> {
  const fixed = rounds.filter((r): r is CommentRound & { project: string } => r.project !== null && r.fixedAt !== null);
  const written = new Map<string, Map<string, { commit: string; authoredAt: number }>>();
  await Promise.all(repos.map(async ({ project, root }) => {
    const shas = new Set(fixed.filter((r) => r.project === project).flatMap((r) => (r.fixCommit && /^[0-9a-f]{7,64}$/.test(r.fixCommit) ? [r.fixCommit] : [])));
    if (shas.size) written.set(project, await authorDates(root, [...shas]));
  }));
  return fixed.map((r) => {
    const c = r.fixCommit === null ? undefined : written.get(r.project)?.get(r.fixCommit);
    return { project: r.project, startedAt: r.startedAt, commit: c?.commit ?? null, authoredAt: c?.authoredAt ?? null, onDevAt: r.onDevAt, landing: r.landing };
  });
}

/** Each of `shas` that is a commit of the repository at `root`, with its whole id and author date; none when it cannot be read. */
async function authorDates(root: string, shas: readonly string[]): Promise<Map<string, { commit: string; authoredAt: number }>> {
  const out = new Map<string, { commit: string; authoredAt: number }>();
  try {
    // One line per name asked, in order: the whole id and its type, or the name and "missing" or "ambiguous".
    const names = (await git(root, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], shas.map((s) => `${s}^{commit}`))).split("\n");
    const whole = new Map(shas.flatMap((s, i) => { const [id, type] = names[i]?.split(" ") ?? []; return id && type === "commit" ? [[s, id] as const] : []; }));
    if (!whole.size) return out;
    const dates = new Map((await git(root, ["log", "--no-walk=unsorted", "--stdin", "--format=%H %at"], [...new Set(whole.values())])).split("\n")
      .filter(Boolean).map((line) => { const [id, seconds] = line.split(" "); return [id!, Number(seconds) * 1000] as const; }));
    for (const [sha, commit] of whole) { const authoredAt = dates.get(commit); if (authoredAt !== undefined && Number.isFinite(authoredAt)) out.set(sha, { commit, authoredAt }); }
  } catch { /* unread: its fixes are counted as unknown */ }
  return out;
}

async function git(root: string, args: string[], lines: readonly string[]): Promise<string> {
  const asked = run("git", args, { cwd: root, encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  // A git that ends before reading is told by its exit, not here.
  asked.child.stdin?.on("error", () => {});
  asked.child.stdin?.end(lines.map((l) => `${l}\n`).join(""));
  return (await asked).stdout;
}

/**
 * Each fix commit's minutes from written to on dev sorted, once per commit however many rounds it fixed (the first
 * sighting counts). One that landed counts in full, also when that was after the window, so a past window's figure stays
 * put; one still waiting to land counts at its age at `asOf`. `unknown` counts the rounds that cannot be timed: no commit
 * named or found, no sighting kept, or one kept from before the commit was written (an earlier fix of that round, set back).
 */
export function fixLandingMinutes(fixes: readonly FixLanding[], asOf: number): { minutes: number[]; unknown: number } {
  const commits = new Map<string, { from: number; to: number }>();
  let unknown = 0;
  for (const f of fixes) {
    if (f.onDevAt === null && f.landing && f.authoredAt !== null && f.authoredAt > asOf) continue;
    const to = f.onDevAt ?? (f.landing ? asOf : null);
    if (f.commit === null || f.authoredAt === null || to === null || to < f.authoredAt) { unknown++; continue; }
    const key = `${f.project} ${f.commit}`;
    commits.set(key, { from: f.authoredAt, to: Math.min(to, commits.get(key)?.to ?? Infinity) });
  }
  return { minutes: [...commits.values()].map((c) => (c.to - c.from) / 60_000).sort((a, b) => a - b), unknown };
}
