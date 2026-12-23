// What a release holds: the commits on dev since the one main was released from. A release is one commit with dev's exact
// tree on main, so that commit is found again by its tree, however the PR was merged (squash, merge or rebase).

import { contains, short, Stop, type Git } from "../land/git.ts";

export const DEV = "dev";
export const MAIN = "main";
/** The PR's branch: made anew by each release, and the only one that may be forced. */
export const PR_BRANCH = "main-pr";

export interface Range {
  /** origin's main. */
  main: string;
  /** The newest dev commit with the tree main was last released with: what is new starts after it. */
  base: string;
  /** The dev commit that is released. */
  ship: string;
  /** Where origin's dev is; past `ship` when an earlier commit was named. */
  dev: string;
}

interface Named { sha: string; tree: string; subject: string }
const history = (git: Git, args: string[]): Named[] => git(["log", "--topo-order", "--format=%H%x00%T%x00%s", ...args]).out.split("\n").filter(Boolean)
  .map((line) => { const [sha, tree, subject] = line.split("\0") as [string, string, string]; return { sha, tree, subject }; });

/** Reads origin's branches as they are now. Only this clone's origin/* move; no branch or checkout does. */
export function fetchBranches(git: Git): { main: string; dev: string; pr: string | null } {
  const heads = new Map(git(["ls-remote", "--heads", "origin", ...[MAIN, DEV, PR_BRANCH].map((b) => `refs/heads/${b}`)], { timeout: 60_000 }).out
    .split("\n").filter(Boolean).map((line) => { const [sha, ref] = line.split("\t") as [string, string]; return [ref.slice("refs/heads/".length), sha]; }));
  const main = heads.get(MAIN); const dev = heads.get(DEV);
  if (!main || !dev) throw new Stop(`origin has no ${main ? DEV : MAIN}${main ? ": the first landing makes it (npm run land)" : ""}`);
  git(["fetch", "-q", "--no-tags", "--no-write-fetch-head", "origin", ...[...heads.keys()].map((b) => `+refs/heads/${b}:refs/remotes/origin/${b}`)], { timeout: 180_000 });
  for (const sha of heads.values()) if (git(["cat-file", "-e", `${sha}^{commit}`], { ok: [0, 1, 128] }).code !== 0) throw new Stop(`${short(sha)} could not be fetched: a branch moved meanwhile. Run it again.`);
  return { main, dev, pr: heads.get(PR_BRANCH) ?? null };
}

/** The range, or a Stop when main has something dev lacks. `named` releases an earlier commit of dev. Base and ship are of one tree when nothing is new. */
export function rangeOf(git: Git, at: { main: string; dev: string }, named?: string): Range {
  let ship = at.dev;
  if (named !== undefined) {
    const found = /^[0-9a-f]{7,64}$/.test(named) ? git(["rev-parse", "--verify", "--quiet", `${named}^{commit}`], { ok: [0, 1, 128] }).out : "";
    if (!found || !contains(git, at.dev, found)) throw new Stop(`${named} is no commit on origin's ${DEV}`);
    ship = found;
  }
  const released = new Map<string, string>();
  for (const c of history(git, [ship])) if (!released.has(c.tree)) released.set(c.tree, c.sha);
  const strays: Named[] = [];
  let last: { sha: string; base: string } | null = null;
  for (const c of history(git, ["--first-parent", at.main])) {
    const base = released.get(c.tree);
    if (base) { last = { sha: c.sha, base }; break; }
    strays.push(c);
  }
  if (!last) throw new Stop(`no commit on main has the tree of one on ${DEV}${named === undefined ? "" : ` up to ${short(ship)}`}, so what a release would hold cannot be told`);
  if (strays.length) {
    // Something was put on main by itself. It is on dev too when each of those patches is.
    const missing = git(["cherry", ship, at.main, last.sha]).out.split("\n").filter((l) => l.startsWith("+ ")).map((l) => l.slice(2));
    const merges = git(["rev-list", "--merges", `${last.sha}..${at.main}`, `^${ship}`]).out.split("\n").filter(Boolean)
      // A merge that is no more than its parents put together brings nothing of its own.
      .filter((sha) => {
        const [a, b, more] = git(["log", "-1", "--format=%P", sha]).out.split(" ") as [string, string, string?];
        if (more) return true;
        const clean = git(["merge-tree", "--write-tree", "--no-messages", a, b], { ok: [0, 1] });
        return clean.code !== 0 || clean.out !== treeOf(git, sha);
      });
    const lacking = [...missing, ...merges];
    if (lacking.length) {
      const said = lacking.slice(0, 5).map((sha) => `${short(sha)} (${git(["log", "-1", "--format=%s", sha]).out.slice(0, 80)})`).join(", ");
      throw new Stop(`main has something ${DEV} lacks, and a release would take it away: ${said}${lacking.length > 5 ? `, and ${lacking.length - 5} more` : ""}. Land the same change on ${DEV} first.`);
    }
  }
  return { main: at.main, base: last.base, ship, dev: at.dev };
}

export const treeOf = (git: Git, sha: string): string => git(["rev-parse", `${sha}^{tree}`]).out;
/** Whether the release would change nothing on main. */
export const nothingNew = (git: Git, r: Range): boolean => treeOf(git, r.main) === treeOf(git, r.ship);
export const commitsIn = (git: Git, r: Range): Named[] => history(git, ["--reverse", `${r.base}..${r.ship}`]);

export interface Changed { path: string; status: string; added: number; removed: number }

/** Every file the release changes on main. */
export function filesIn(git: Git, r: Range): Changed[] {
  const args = ["--no-renames", "-z", r.main, r.ship, "--"];
  const status = git(["diff", "--name-status", ...args]).out.split("\0");
  const kinds = new Map<string, string>();
  for (let i = 0; i + 1 < status.length; i += 2) kinds.set(status[i + 1]!, status[i]!);
  return git(["diff", "--numstat", ...args]).out.split("\0").filter(Boolean).map((line) => {
    const [added, removed, path] = line.split("\t") as [string, string, string];
    // A binary file has no line counts.
    return { path, status: kinds.get(path) ?? "M", added: Number(added) || 0, removed: Number(removed) || 0 };
  });
}
