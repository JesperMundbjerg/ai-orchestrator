// The git half of `npm run land`: which commits are already on the branch, and replaying the rest onto it. Nothing here
// touches a branch or a working tree: commits are made with merge-tree and commit-tree, so a replay cut off anywhere
// leaves only loose objects. A replayed commit keeps its author, message and commit time, so the same commits on the same
// tip always give the same SHA, and a check that passed for it is recognised on the next run.

import { spawnSync } from "node:child_process";

/** Why a landing stopped: said as it is, without a stack. */
export class Stop extends Error {}

export type Git = (args: readonly string[], o?: { input?: string; env?: Record<string, string>; ok?: readonly number[]; timeout?: number }) => { out: string; code: number };

export function gitIn(cwd: string): Git {
  return (args, o = {}) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", input: o.input, maxBuffer: 256 << 20, timeout: o.timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...o.env } });
    if (r.error || r.status === null || !(o.ok ?? [0]).includes(r.status)) {
      throw new Stop(`git ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.error?.message || `ended by ${r.signal}`).trim().slice(0, 600)}`);
    }
    return { out: r.stdout.replace(/\n$/, ""), code: r.status };
  };
}

export const short = (sha: string): string => sha.slice(0, 7);
export const tipOf = (git: Git, branch: string): string => git(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]).out;
export const contains = (git: Git, tip: string, sha: string): boolean => git(["merge-base", "--is-ancestor", sha, tip], { ok: [0, 1] }).code === 0;
export const subject = (git: Git, sha: string): string => git(["log", "-1", "--format=%s", sha]).out;
const named = (git: Git, sha: string): string => `${short(sha)} (${subject(git, sha).slice(0, 70)})`;

export interface Replay {
  /** The branch's new tip: `onto` itself when nothing is left to land. */
  tip: string;
  /** Each commit made or kept as it was, in order. */
  added: { original: string; commit: string }[];
  /** Already on the branch: as which commit, or null when only an equal patch is. */
  already: { original: string; commit: string | null }[];
  /** git range-diff's line for each replayed commit, with the whole difference where the patch did not stay the same. */
  rangeDiff: string[];
}

/** Which commit on `tip` this one is, `patch` when only an equal patch is there, or null when it is not there. */
function onBranch(git: Git, tip: string, sha: string, landedAs: (original: string) => string[]): string | "patch" | null {
  if (contains(git, tip, sha)) return sha;
  const recorded = landedAs(sha).find((c) => git(["cat-file", "-e", `${c}^{commit}`], { ok: [0, 1, 128] }).code === 0 && contains(git, tip, c));
  if (recorded) return recorded;
  return git(["cherry", tip, sha, `${sha}^`]).out.startsWith("- ") ? "patch" : null;
}

function commitAgain(git: Git, sha: string, tree: string, parent: string): string {
  const raw = git(["cat-file", "commit", sha]).out;
  const message = raw.slice(raw.indexOf("\n\n") + 2);
  const [an, ae, at, cn, ce, ct] = git(["log", "-1", "--format=%an%x00%ae%x00%ad%x00%cn%x00%ce%x00%ct", "--date=raw", sha]).out.split("\0") as [string, string, string, string, string, string];
  // Its own commit time, or the parent's where that is later: never older than what it stands on.
  const when = Math.max(Number(ct), Number(git(["log", "-1", "--format=%ct", parent]).out));
  return git(["commit-tree", tree, "-p", parent, "-F", "-"], {
    input: `${message}\n`,
    env: { GIT_AUTHOR_NAME: an, GIT_AUTHOR_EMAIL: ae, GIT_AUTHOR_DATE: at, GIT_COMMITTER_NAME: cn, GIT_COMMITTER_EMAIL: ce, GIT_COMMITTER_DATE: `${when} +0000` },
  }).out;
}

/** The exact commits asked for, in the order given, on top of `onto`. */
export function replay(git: Git, onto: string, shas: readonly string[], o: { alone: boolean; landedAs: (original: string) => string[] }): Replay {
  const result: Replay = { tip: onto, added: [], already: [], rangeDiff: [] };
  for (const sha of shas) {
    const parents = git(["log", "-1", "--format=%P", sha]).out.split(" ").filter(Boolean);
    if (contains(git, onto, sha)) { result.already.push({ original: sha, commit: sha }); continue; }
    if (parents.length !== 1) throw new Stop(`${named(git, sha)} is ${parents.length ? "a merge commit" : "a first commit"}: name the commits themselves.`);
    const there = onBranch(git, onto, sha, o.landedAs);
    if (there) { result.already.push({ original: sha, commit: there === "patch" ? null : there }); continue; }
    if (!o.alone) {
      const below = git(["cherry", onto, sha]).out.split("\n").filter((l) => l.startsWith("+ ")).map((l) => l.slice(2))
        .filter((c) => !shas.includes(c) && onBranch(git, onto, c, o.landedAs) === null);
      if (below.length) throw new Stop(`${named(git, sha)} stands on commits that are not landed and not named: ${below.map((c) => named(git, c)).join(", ")}. Name them too, or pass --alone to land without them.`);
    }
    const parent = parents[0]!;
    if (parent === result.tip) { result.added.push({ original: sha, commit: sha }); result.tip = sha; continue; }
    const merged = git(["merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${parent}`, result.tip, sha], { ok: [0, 1] });
    const [tree, ...files] = merged.out.split("\n") as [string, ...string[]];
    if (merged.code === 1) throw new Stop(`${named(git, sha)} conflicts with ${short(result.tip)} in ${files.filter(Boolean).join(", ")}. Rebase it, then land the new commit.`);
    if (tree === git(["rev-parse", `${result.tip}^{tree}`]).out) throw new Stop(`${named(git, sha)} changes nothing on top of ${short(result.tip)}: nothing to land in it.`);
    const commit = commitAgain(git, sha, tree, result.tip);
    // As in git range-diff's own output: "=" is the same patch, "!" one that came out different.
    const range = [`${parent}..${sha}`, `${result.tip}..${commit}`];
    const line = git(["range-diff", "--no-color", "-s", ...range]).out;
    result.rangeDiff.push(/^\S+\s+\S+ = /.test(line) ? line : git(["range-diff", "--no-color", ...range]).out);
    result.added.push({ original: sha, commit });
    result.tip = commit;
  }
  return result;
}

/** Whether any of `paths` differs between two commits. */
export const differs = (git: Git, a: string, b: string, paths: readonly string[]): boolean => a !== b && git(["diff", "--quiet", a, b, "--", ...paths], { ok: [0, 1] }).code === 1;

/** The commit a checkout's branch stood on at a moment (ms), by its reflog; null when that does not reach back. */
export function tipAt(git: Git, branch: string, ms: number): string | null {
  const log = git(["reflog", "show", "--date=unix", "--format=%H %gd", `refs/heads/${branch}`]).out;
  for (const line of log.split("\n")) {
    const m = /^([0-9a-f]{40,64}) .*@\{(\d+)\}$/.exec(line);
    // Within the same second it cannot be told which came first: the older commit is taken, so at worst one restart too many.
    if (m && Number(m[2]) < Math.floor(ms / 1000)) return m[1]!;
  }
  return null;
}

/** Why the main checkout cannot be fast-forwarded or built from now, or null. */
export function checkoutProblem(main: Git, branch: string): string | null {
  const on = main(["symbolic-ref", "--short", "-q", "HEAD"], { ok: [0, 1] }).out;
  if (on !== branch) return `the main checkout is on ${on || "no branch"}, not ${branch}`;
  const dirty = main(["status", "--porcelain"]).out.split("\n").filter(Boolean);
  return dirty.length ? `the main checkout has changes that are not committed: ${dirty.slice(0, 8).map((l) => l.slice(3)).join(", ")}${dirty.length > 8 ? ` and ${dirty.length - 8} more` : ""}` : null;
}
