// What git says about a checkout: the worktree it is, the repository it belongs to and the
// branch it is on, and whether finishing a project there would lose anything.

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { projectSlug } from "../shared/slug.ts";
import { gitOutput, rethrowPending } from "./gitcache.ts";

export interface Checkout {
  /** The top of the worktree. */
  top: string;
  repoName: string;
  /** The main checkout, whose folder the repository's worktrees sit beside. */
  repoRoot: string;
  branch: string | null;
  /** This worktree's own git directory, whose HEAD says the branch without asking git again. */
  gitDir: string;
  /** A worktree made beside the main checkout, which is what a project works in. */
  linked: boolean;
}

/** Inside a pass (the unlanded watch's samples) git is read from gitcache.ts, never a process on the event loop; outside one, synchronously. */
export function git(cwd: string, args: string[]): string {
  return gitOutput({ cwd, args, timeout: 5000 }, () => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 })).trim();
}

export function checkoutOf(cwd: string): Checkout | null {
  try {
    const [top, common, gitDir, branch] = git(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir", "--abbrev-ref", "HEAD"]).split("\n");
    if (!top || !common || !gitDir) return null;
    const repoRoot = basename(common) === ".git" ? dirname(common) : common;
    return { top, repoName: basename(repoRoot), repoRoot, branch: branch && branch !== "HEAD" ? branch : null, gitDir, linked: top !== repoRoot };
  } catch (err) {
    rethrowPending(err);
    return null;
  }
}

/** The branch a checkout is on now, read from its HEAD: a checkout seen earlier may have switched since. */
export function currentBranch(checkout: Checkout): string | null {
  try {
    return readFileSync(join(checkout.gitDir, "HEAD"), "utf8").match(/^ref: refs\/heads\/(.+)$/m)?.[1] ?? null;
  } catch {
    return checkout.branch;
  }
}

/** A repository's linked worktrees (not its main checkout), as git lists them. */
export function linkedWorktrees(repoRoot: string): string[] {
  try {
    const tops = git(repoRoot, ["worktree", "list", "--porcelain"]).split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));
    return tops.filter((top) => top !== repoRoot);
  } catch (err) {
    rethrowPending(err);
    return [];
  }
}

/** Changed and untracked files, which removing the worktree would throw away. */
export function uncommitted(path: string, opts: { dependencyLinks?: boolean } = {}): number {
  return dirtyState(path, opts).count;
}

/**
 * An untracked symlink named `node_modules`: how a repository's own worktree setup shares the main checkout's dependencies
 * (a `node_modules/` ignore rule matches only a folder, so git lists the link). It is never work: removing it removes the
 * link, and git never follows it to the dependencies it points at.
 */
function dependencyLink(top: string, token: string): boolean {
  if (!token.startsWith("?? ")) return false;
  const path = token.slice(3);
  if (basename(path) !== "node_modules") return false;
  try {
    return lstatSync(join(top, path)).isSymbolicLink();
  } catch {
    return false;
  }
}

/** An untracked `.DS_Store`, or an untracked folder whose only files are `.DS_Store`s (git lists such a folder as one entry). */
function finderMetadataOnly(top: string, token: string): boolean {
  if (!token.startsWith("?? ")) return false;
  const path = token.slice(3);
  if (basename(path) === ".DS_Store") return true;
  if (!path.endsWith("/")) return false;
  const args = ["ls-files", "--others", "--exclude-standard", "-z", "--", path];
  const files = gitOutput({ cwd: top, args, timeout: 5000, maxBuffer: 20_000_000 }, () => execFileSync("git", args, { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000, maxBuffer: 20_000_000 })).split("\0").filter(Boolean);
  return files.length > 0 && files.every((file) => basename(file) === ".DS_Store");
}

/**
 * What is uncommitted in a worktree, and a fingerprint that changes when any of it does: the changed
 * paths with their sizes and times, so editing a file that was already dirty is a change too. The
 * count is that of `uncommitted`.
 */
export function dirtyState(top: string, opts: { dependencyLinks?: boolean } = {}): { count: number; fingerprint: string } {
  const args = ["status", "--porcelain=v1", "-z"];
  const out = gitOutput({ cwd: top, args, timeout: 5000, maxBuffer: 20_000_000 }, () => execFileSync("git", args, { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000, maxBuffer: 20_000_000 }));
  const tokens = out.split("\0").filter(Boolean);
  const paths: string[] = [];
  const entries: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    // Finder writes a .DS_Store into any folder it shows: untracked, never work to land, and rewritten on every view.
    if (finderMetadataOnly(top, token)) continue;
    // Finishing a crew worktree also passes over a linked node_modules (`dependencyLink`).
    if (opts.dependencyLinks && dependencyLink(top, token)) continue;
    entries.push(token);
    paths.push(token.slice(3));
    // A rename or copy is followed by the path it came from.
    if (token[0] === "R" || token[0] === "C" || token[1] === "R" || token[1] === "C") entries.push(tokens[++i] ?? "");
  }
  const hash = createHash("sha1");
  hash.update(entries.join("\0"));
  for (const path of paths.slice(0, 300)) {
    try {
      const st = statSync(join(top, path));
      hash.update(`\0${st.size}:${Math.round(st.mtimeMs)}`);
    } catch { hash.update("\0-"); }
  }
  return { count: paths.length, fingerprint: hash.digest("hex").slice(0, 16) };
}

/**
 * Processes running inside a worktree (their working directory is in it), such as a dev server
 * an agent left behind: closing its panes does not stop them, and they keep writing into it.
 * lsof reads every process on the machine, so it runs asynchronously, off the event loop.
 */
export async function processesIn(path: string): Promise<Array<{ pid: number; command: string }>> {
  // lsof exits 1 when some processes could not be read, but still prints the rest.
  const out = await new Promise<string>((resolve) => {
    execFile("lsof", ["-a", "-d", "cwd", "-F", "pcn"], { encoding: "utf8", timeout: 10_000, maxBuffer: 20_000_000 }, (_err, stdout) => resolve(String(stdout ?? "")));
  });
  const found: Array<{ pid: number; command: string }> = [];
  let pid = 0;
  let command = "";
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) (pid = Number(line.slice(1))), (command = "");
    else if (line.startsWith("c")) command = line.slice(1);
    else if (line.startsWith("n") && pid !== process.pid && (line.slice(1) === path || line.slice(1).startsWith(`${path}/`))) found.push({ pid, command });
  }
  return found;
}

/** Asks the processes to stop, and ends those still running after a few seconds. */
export async function stopProcesses(processes: Array<{ pid: number }>): Promise<void> {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (const p of processes) if (alive(p.pid)) process.kill(p.pid, "SIGTERM");
  for (let i = 0; i < 30 && processes.some((p) => alive(p.pid)); i++) await new Promise((r) => setTimeout(r, 100));
  for (const p of processes) if (alive(p.pid)) process.kill(p.pid, "SIGKILL");
}

/**
 * Where a project's work lands: the repository's integration branch when its orchestrator.json
 * names one (on origin when that exists, else the local branch), otherwise the main checkout's
 * branch. `ref` is what git compares with, `name` what the founder and the lead are told.
 */
export function landingRef(repoRoot: string, integrationBranch: string | null): { ref: string; name: string } {
  const has = (ref: string) => {
    try {
      git(repoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      return true;
    } catch (err) {
      rethrowPending(err);
      return false;
    }
  };
  if (integrationBranch) {
    for (const ref of [`refs/remotes/origin/${integrationBranch}`, `refs/heads/${integrationBranch}`]) if (has(ref)) return { ref, name: integrationBranch };
  }
  let name = "the main checkout";
  try {
    const branch = git(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branch && branch !== "HEAD") name = branch;
  } catch (err) { rethrowPending(err); /* An unborn or unreadable HEAD keeps the generic name. */ }
  return { ref: "HEAD", name };
}

/** Commits checked out in a worktree that `ref` (read in the repository's main checkout) does not have. */
export function notLanded(repoRoot: string, top: string, ref: string): number {
  try {
    const target = git(repoRoot, ["rev-parse", "--verify", `${ref}^{commit}`]);
    return Number(git(top, ["rev-list", "--count", `${target}..HEAD`]));
  } catch (err) {
    rethrowPending(err);
    return 0;
  }
}

/** Deletes the branch only when it is merged into the main checkout's branch; true when it did. */
export function deleteMergedBranch(repoRoot: string, branch: string): boolean {
  try {
    git(repoRoot, ["branch", "-d", branch]);
    return true;
  } catch {
    return false;
  }
}

/** A project's worktree and branch, beside the main checkout: `lantern-search` on `worktree-search`. */
export function placeFor(repoRoot: string, name: string): { slug: string; path: string; branch: string } | null {
  const slug = projectSlug(name);
  if (!slug) return null;
  return { slug, path: join(dirname(repoRoot), `${basename(repoRoot)}-${slug}`), branch: `worktree-${slug}` };
}

/** What a landing ref is called where people read it: `origin/dev`, `dev`, or the main checkout's branch for its HEAD. */
export function refName(landing: { ref: string; name: string }): string {
  if (landing.ref.startsWith("refs/remotes/")) return landing.ref.slice("refs/remotes/".length);
  if (landing.ref.startsWith("refs/heads/")) return landing.ref.slice("refs/heads/".length);
  return landing.name;
}

/** Runs git in `cwd` without blocking the event loop; rejects with git's own message. */
function gitAsync(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    execFile("git", args, { cwd, encoding: "utf8", timeout: 60_000 }, (err, out, stderr) => {
      if (err) fail(new Error(String(stderr ?? "").trim() || err.message)); else done(String(out ?? ""));
    });
  });
}

/**
 * Makes a new branch track nothing. A crew branch made from `origin/dev` would otherwise track it, and `git push` or
 * `git pull` there would reach the integration branch itself. Best effort: a branch git cannot change is left as it is.
 */
export function untrack(repoRoot: string, branch: string): void {
  try {
    git(repoRoot, ["rev-parse", "--verify", "--quiet", `${branch}@{upstream}`]);
  } catch {
    return;
  }
  try { git(repoRoot, ["branch", "--unset-upstream", branch]); } catch { /* left tracking */ }
}

/**
 * Removes a crew worktree with git, when herdr is not running to remove it. `--force` only lets git also delete what the
 * office never counts as work: ignored files (a `node_modules`) and Finder's `.DS_Store`s; the caller has already refused
 * anything else uncommitted (`uncommitted` with `dependencyLinks`) and unlinked any `node_modules` link (`unlinkDependencyLinks`).
 */
export async function removeWorktreeWithGit(repoRoot: string, path: string): Promise<void> {
  await gitAsync(repoRoot, ["worktree", "remove", "--force", path]);
}

/**
 * Unlinks the untracked `node_modules` symlinks in a worktree about to be removed (`dependencyLink`): only the links,
 * never what they point at. Without this a plain `git worktree remove`, as herdr runs it, refuses the worktree as untracked.
 */
export function unlinkDependencyLinks(top: string): void {
  const args = ["status", "--porcelain=v1", "-z"];
  const out = gitOutput({ cwd: top, args, timeout: 5000, maxBuffer: 20_000_000 }, () => execFileSync("git", args, { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000, maxBuffer: 20_000_000 }));
  for (const token of out.split("\0").filter(Boolean)) {
    if (dependencyLink(top, token)) unlinkSync(join(top, token.slice(3)));
  }
}

/** Deletes a branch every commit of which is on `ref` (its landing branch), so deleting it loses nothing; true when it did. */
export function deleteLandedBranch(repoRoot: string, branch: string, ref: string): boolean {
  try {
    git(repoRoot, ["merge-base", "--is-ancestor", `refs/heads/${branch}`, `${ref}^{commit}`]);
    git(repoRoot, ["branch", "-D", branch]);
    return true;
  } catch {
    return false;
  }
}

/** Deletes a branch the office made a moment ago that never got a commit of its own (its tip is still `start`): a crew worktree whose pane could not open. */
export function deleteUntouchedBranch(repoRoot: string, branch: string, start: string): boolean {
  try {
    if (git(repoRoot, ["rev-parse", `refs/heads/${branch}`]) !== git(repoRoot, ["rev-parse", `${start}^{commit}`])) return false;
    git(repoRoot, ["branch", "-D", branch]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The name for a crew worktree nobody named: `crew-1`, `crew-2`, …, the first whose folder, branch and record are all free
 * (`taken` says whether the office holds or is making that folder).
 */
export function crewSlug(repoRoot: string, taken: (path: string) => boolean): string {
  for (let n = 1; ; n++) {
    const place = placeFor(repoRoot, `crew-${n}`)!;
    if (existsSync(place.path) || taken(place.path)) continue;
    try {
      git(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${place.branch}`]);
      continue;
    } catch { /* no such branch: free */ }
    return place.slug;
  }
}

/** Whether something already listens on `port`, on any interface or on loopback, as a dev server would bind it. */
export async function portBusy(port: number): Promise<boolean> {
  const tryListen = (host?: string) => new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(true));
    server.once("listening", () => server.close(() => resolve(false)));
    if (host) server.listen(port, host); else server.listen(port);
  });
  return (await tryListen()) || (await tryListen("127.0.0.1"));
}

/**
 * The port to hand a new crew worktree: the lowest in `[from, to]` that is not `taken` (held by a worktree, or being handed
 * out; asked afresh for each port) and nothing listens on now (a lane's own dev server on a port picked by hand, or one
 * left running after its worktree's record went). Null when every port in the range is taken.
 */
export async function freePort(range: readonly [number, number], taken: (port: number) => boolean, busy: (port: number) => Promise<boolean> = portBusy): Promise<number | null> {
  for (let port = range[0]; port <= range[1]; port++) {
    if (taken(port)) continue;
    if (!(await busy(port))) return port;
  }
  return null;
}

/** Where a crew worktree's dev server answers: the repository's preview address with that port, else localhost. */
export function devUrl(port: number, previewBase: string | null): string {
  try {
    if (previewBase) {
      const url = new URL(previewBase);
      url.port = String(port);
      return url.origin;
    }
  } catch { /* not an address: localhost */ }
  return `http://localhost:${port}`;
}

/** A project's name from its worktree's folder: `lantern-note-search` → "Note search". */
export function nameFor(checkout: Checkout): string {
  const folder = basename(checkout.top);
  const rest = folder.startsWith(`${checkout.repoName}-`) ? folder.slice(checkout.repoName.length + 1) : folder;
  const words = rest.replace(/[-_]+/g, " ").trim() || folder;
  return words[0]!.toUpperCase() + words.slice(1);
}

/**
 * The main checkouts directly inside a folder: a subfolder whose `.git` is a directory. A linked
 * worktree (its `.git` is a file) is left out, so `lantern-search` is not offered beside
 * `lantern`. One level only, and no git process: a readdir and a stat per folder.
 */
export function checkoutsIn(parent: string): Array<{ name: string; root: string; branch: string | null }> {
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return [];
  }
  const found: Array<{ name: string; root: string; branch: string | null }> = [];
  for (const name of names.sort()) {
    if (name.startsWith(".")) continue;
    const root = join(parent, name);
    try {
      if (!statSync(join(root, ".git")).isDirectory()) continue;
      const branch = readFileSync(join(root, ".git", "HEAD"), "utf8").match(/^ref: refs\/heads\/(.+)$/m)?.[1] ?? null;
      found.push({ name, root, branch });
    } catch {
      continue;
    }
  }
  return found;
}

/** Whether a folder's repositories are worth listing: not the home folder or the root, which hold everything and are noise. */
export function isProjectsFolder(parent: string): boolean {
  return parent !== "/" && parent !== homedir();
}
