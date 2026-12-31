// What git says about a checkout: the worktree it is, the repository it belongs to and the
// branch it is on, and whether finishing a project there would lose anything.

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { readlink, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { projectSlug } from "../shared/slug.ts";
import { gitOutput, rethrowPending } from "./gitcache.ts";
import { checkoutFiles } from "../shared/checkout-files.ts";
import { InboxError } from "./errors.ts";
import { limit } from "../shared/patience.ts";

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
  return gitOutput({ cwd, args, timeout: limit(5000) }, () => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: limit(5000) })).trim();
}

/** The checkout a folder is in, from its own files in the ordinary case (shared/checkout-files.ts), else from Git; null in none. */
export function checkoutOf(cwd: string): Checkout | null {
  try {
    const read = checkoutFiles(cwd);
    const [top, common, gitDir, branch] = read ? [read.top, read.common, read.gitDir, read.head] : git(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir", "--abbrev-ref", "HEAD"]).split("\n");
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

/** Why git keeps a linked worktree locked (`git worktree lock`), from `worktree list --porcelain`; null when it is not locked. */
export function worktreeLock(repoRoot: string, path: string): string | null {
  let real = path;
  try { real = realpathSync(path); } catch { /* gone: compared as given */ }
  let out: string;
  try { out = git(repoRoot, ["worktree", "list", "--porcelain"]); } catch (err) { rethrowPending(err); return null; }
  for (const block of out.split("\n\n")) {
    const lines = block.split("\n");
    const top = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (top !== path && top !== real) continue;
    const locked = lines.find((l) => l === "locked" || l.startsWith("locked "));
    return locked === undefined ? null : locked.slice(7).trim();
  }
  return null;
}

/**
 * The Claude Code session a lock reason names: Claude Code locks the worktrees it makes under `.claude/worktrees` with
 * `claude session <name> (pid <pid> start <ps lstart>)`. Null for any other reason.
 */
export function claudeLock(reason: string): { session: string; pid: number; start: string } | null {
  const m = reason.match(/claude session (.+?) \(pid (\d+) start ([^)]+)\)/);
  return m ? { session: m[1]!, pid: Number(m[2]), start: m[3]!.trim() } : null;
}

/** When a process started, as `ps -o lstart=` says it in the C locale; null when no such process runs. */
export function processStart(pid: number): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return Promise.resolve(null);
  return new Promise((done) => {
    execFile("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", timeout: limit(5000), env: { ...process.env, LC_ALL: "C" } }, (err, out) => {
      const start = String(out ?? "").trim();
      done(err || !start ? null : start);
    });
  });
}

/** A linked worktree git keeps locked, which no finish may remove: who holds it, said to the founder. */
export class WorktreeLocked extends Error {
  readonly session: string | null;
  constructor(message: string, session: string | null) {
    super(message);
    this.session = session;
  }
}

/**
 * Lets a removal through a git lock only when the lock is stale: a Claude Code session's lock (`claudeLock`) whose process
 * is gone, meaning no process runs with that pid and that exact start time (a reused pid started later). Then the lock is
 * taken off (`git worktree unlock`). Throws `WorktreeLocked` for a session that still runs, naming it, and for a lock with
 * any other reason, which the office cannot judge. Nothing is unlocked on a guess.
 */
export async function unlockStaleClaude(repoRoot: string, path: string): Promise<"unlocked" | "not-locked"> {
  const reason = worktreeLock(repoRoot, path);
  if (reason === null) return "not-locked";
  const claude = claudeLock(reason);
  if (!claude) throw new WorktreeLocked(`git keeps ${path} locked${reason ? ` (${reason})` : ""}, and not by a Claude Code session the office can check: unlock it with git worktree unlock if nothing uses it, then finish again`, null);
  const running = await processStart(claude.pid);
  const same = (a: string, b: string) => a.replace(/\s+/g, " ") === b.replace(/\s+/g, " ");
  if (running !== null && same(running, claude.start)) {
    throw new WorktreeLocked(`Claude Code session ${claude.session} (pid ${claude.pid}) still holds ${path}: end that session, then finish again`, claude.session);
  }
  await gitAsync(repoRoot, ["worktree", "unlock", path]);
  return "unlocked";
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
  const files = gitOutput({ cwd: top, args, timeout: limit(5000), maxBuffer: 20_000_000 }, () => execFileSync("git", args, { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: limit(5000), maxBuffer: 20_000_000 })).split("\0").filter(Boolean);
  return files.length > 0 && files.every((file) => basename(file) === ".DS_Store");
}

/**
 * What is uncommitted in a worktree, and a fingerprint that changes when any of it does: the changed
 * paths with their sizes and times, so editing a file that was already dirty is a change too. The
 * count is that of `uncommitted`.
 */
export function dirtyState(top: string, opts: { dependencyLinks?: boolean } = {}): { count: number; paths: string[]; fingerprint: string } {
  const args = ["status", "--porcelain=v1", "-z"];
  const out = gitOutput({ cwd: top, args, timeout: limit(5000), maxBuffer: 20_000_000 }, () => execFileSync("git", args, { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: limit(5000), maxBuffer: 20_000_000 }));
  const tokens = out.split("\0").filter(Boolean);
  const paths: string[] = [];
  const entries: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    // Finder writes a .DS_Store into any folder it shows: untracked, never work to land, and rewritten on every view.
    if (finderMetadataOnly(top, token)) continue;
    // Finishing a crew worktree, and the unlanded watch, also pass over a linked node_modules (`dependencyLink`).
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
  return { count: paths.length, paths, fingerprint: hash.digest("hex").slice(0, 16) };
}

/**
 * A process by its program's name. On Linux lsof says the main thread's name, and node calls that "MainThread", which tells
 * nobody what to stop: the program's own file says it. What cannot be read keeps lsof's word.
 */
export async function programName(pid: number, said: string, file: (pid: number) => Promise<string> = (pid) => readlink(`/proc/${pid}/exe`)): Promise<string> {
  if (said !== "MainThread") return said;
  return file(pid).then((path) => basename(path.replace(/ \(deleted\)$/, "")) || said, () => said);
}

/**
 * Processes running inside a worktree (their working directory is in it), such as a dev server
 * an agent left behind: closing its panes does not stop them, and they keep writing into it.
 * lsof reads every process on the machine, so it runs asynchronously, off the event loop.
 * Throws `processes_unknown` when it could not look (lsof missing, stopped or timed out, or without a word): that is never
 * "nothing runs", and whoever would remove or stop something on the answer refuses with it.
 */
export async function processesIn(path: string, program = "lsof", timeout = limit(10_000)): Promise<Array<{ pid: number; command: string }>> {
  const out = await new Promise<string>((resolve, reject) => {
    const env = { ...process.env, PATH: [process.env.PATH, "/usr/sbin", "/usr/bin"].filter(Boolean).join(":") };
    execFile(program, ["-a", "-d", "cwd", "-F", "pcn"], { encoding: "utf8", timeout, maxBuffer: 20_000_000, env }, (err, stdout) => {
      // It exits 1 when some processes could not be read, but still prints the rest. It always sees itself, so silence is a failure.
      const finished = !err || (err.code as unknown === 1 && !err.killed && !err.signal);
      const why = !finished ? (err!.killed ? "it did not finish in time" : err!.message.split("\n")[0]) : stdout.trim() ? null : "it said nothing";
      if (why) reject(new InboxError(503, `the office could not see what runs in ${path} (lsof: ${why}), and it never takes that for nothing: try again in a moment`, "processes_unknown"));
      else resolve(stdout);
    });
  });
  const found: Array<{ pid: number; command: string }> = [];
  let pid = 0;
  let command = "";
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) (pid = Number(line.slice(1))), (command = "");
    else if (line.startsWith("c")) command = line.slice(1);
    else if (line.startsWith("n") && pid !== process.pid && (line.slice(1) === path || line.slice(1).startsWith(`${path}/`))) found.push({ pid, command });
  }
  for (const process of found) process.command = await programName(process.pid, process.command);
  return found;
}

/** Those of `processes` still running that neither are one of `own` nor were started, however far back, by one that still runs. */
export async function notStartedBy(processes: Array<{ pid: number; command: string }>, own: number[]): Promise<Array<{ pid: number; command: string }>> {
  if (!processes.length) return processes;
  const listed = await new Promise<string>((resolve, reject) => {
    execFile("ps", ["-axo", "pid=,ppid="], { encoding: "utf8", timeout: limit(10_000), maxBuffer: 20_000_000 }, (err, stdout) => {
      if (err || !stdout.trim()) reject(new InboxError(503, `the office could not see who started what still runs (ps: ${err ? err.message.split("\n")[0] : "it said nothing"}): try again in a moment`, "processes_unknown"));
      else resolve(stdout);
    });
  });
  const parent = new Map(listed.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number) as [number, number]));
  const mine = new Set(own);
  return processes.filter((p) => {
    if (!parent.has(p.pid)) return false; // over since it was seen
    for (let pid: number | undefined = p.pid, seen = 0; pid && pid > 1 && seen < 100; pid = parent.get(pid), seen++) if (mine.has(pid)) return false;
    return true;
  });
}

/**
 * Asks the processes to stop, and ends those still running after a few seconds. Each is signalled only while its pid still
 * has the start time given, read again right before the signal: a pid may be another process by then.
 */
export async function stopProcesses(processes: Array<{ pid: number; start: string }>, graceMs = 3000): Promise<void> {
  const signal = async (p: { pid: number; start: string }, sig: NodeJS.Signals) => {
    if (p.pid === process.pid || (await processStart(p.pid)) !== p.start) return false;
    try { process.kill(p.pid, sig); } catch { return false; /* over, or not ours to signal */ }
    return true;
  };
  let left: typeof processes = [];
  for (const p of processes) if (await signal(p, "SIGTERM")) left.push(p);
  for (const end = Date.now() + graceMs; left.length && Date.now() < end;) {
    await new Promise((r) => setTimeout(r, 100));
    left = left.filter((p) => { try { process.kill(p.pid, 0); return true; } catch { return false; } });
  }
  for (const p of left) await signal(p, "SIGKILL");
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

export interface FreePlace {
  /** `slug` is always the name's own; `path` and `branch` are numbered when an earlier number was taken. */
  slug: string;
  path: string;
  branch: string;
  /** Branches passed over: left from before, and never touched. */
  left: string[];
}

/**
 * The first place for `name` whose folder and branch are both free: placeFor's own, else numbered (`lantern-search-2` on
 * `worktree-search-2`). `taken` says whether the office holds or is making something at a folder. What stands in the way is
 * only passed over. Null when the name names no folder, or a hundred are taken.
 */
export function freePlace(repoRoot: string, name: string, taken: (path: string) => boolean): FreePlace | null {
  const slug = projectSlug(name);
  if (!slug) return null;
  const left: string[] = [];
  for (let n = 1; n < 100; n++) {
    // A long name is cut to make room for its number, which would otherwise be what is cut.
    const numbered = n === 1 ? slug : `${slug.slice(0, 40 - `-${n}`.length).replace(/-+$/, "")}-${n}`;
    const place = placeFor(repoRoot, numbered)!;
    const branch = branchExists(repoRoot, place.branch);
    if (branch) left.push(place.branch);
    // git makes nothing at a folder it still lists as a worktree, though the folder is gone.
    if (!branch && !existsSync(place.path) && !taken(place.path) && !listsWorktree(repoRoot, place.path)) return { ...place, slug, left };
  }
  return null;
}

/** What a landing ref is called where people read it: `origin/dev`, `dev`, or the main checkout's branch for its HEAD. */
export function refName(landing: { ref: string; name: string }): string {
  if (landing.ref.startsWith("refs/remotes/")) return landing.ref.slice("refs/remotes/".length);
  if (landing.ref.startsWith("refs/heads/")) return landing.ref.slice("refs/heads/".length);
  return landing.name;
}

/** Runs git in `cwd` without blocking the event loop; rejects with git's own message. */
export function gitAsync(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<string> {
  return new Promise((done, fail) => {
    execFile("git", args, { cwd, encoding: "utf8", timeout: 60_000, maxBuffer: 50_000_000, env: { ...process.env, ...env } }, (err, out, stderr) => {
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
 * Removes a worktree with plain `git worktree remove`, never `--force`: git itself refuses a changed or new file, also one
 * written a moment ago, and takes ignored files (a `node_modules`) with it. A refusal over files names them. When all it
 * refuses over is what the office never counts as work, that is cleared by name (`clearDisposable`) and it is asked again, a
 * few times, since Finder may write its file anew. Refused for anything else (a lock, submodules), nothing has been touched.
 */
export async function removeWorktreeWithGit(repoRoot: string, path: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await gitAsync(repoRoot, ["worktree", "remove", path], { LC_ALL: "C" });
      return;
    } catch (err) {
      const said = (err as Error).message;
      if (!/contains modified or untracked files/.test(said) || !existsSync(path)) throw err;
      const { paths } = dirtyState(path, { dependencyLinks: true });
      if (paths.length) throw new Error(`git found ${paths.length === 1 ? "a file" : `${paths.length} files`} there that ${paths.length === 1 ? "is" : "are"} not committed (${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ", …" : ""})`);
      if (attempt >= 4 || !clearDisposable(path)) throw err;
    }
  }
}

/**
 * Deletes what is never work from a worktree about to be removed: untracked files named exactly `.DS_Store`, and the untracked
 * `node_modules` symlinks (`dependencyLink`), only the links, never what they point at. Nothing tracked or ignored, and
 * nothing else, is touched. Returns how many went.
 */
export function clearDisposable(top: string): number {
  const args = ["status", "--porcelain=v1", "-z", "--untracked-files=all"];
  const out = gitOutput({ cwd: top, args, timeout: limit(5000), maxBuffer: 20_000_000 }, () => execFileSync("git", args, { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: limit(5000), maxBuffer: 20_000_000 }));
  const gone = out.split("\0").filter((token) => dependencyLink(top, token) || (token.startsWith("?? ") && basename(token.slice(3)) === ".DS_Store"));
  for (const token of gone) rmSync(join(top, token.slice(3)), { force: true });
  return gone.length;
}

/**
 * The repository a folder's `.git` file names (`gitdir: <repository>/.git/worktrees/<name>`), whether or not git still has
 * that entry: a worktree folder whose removal stopped part way keeps its `.git` file after git has let the worktree go.
 */
export function gitfileRepo(folder: string): string | null {
  try {
    if (!lstatSync(join(folder, ".git")).isFile()) return null;
    const named = readFileSync(join(folder, ".git"), "utf8").match(/^gitdir: (.+)$/m)?.[1]?.trim();
    if (!named) return null;
    const gitDir = resolve(folder, named);
    if (basename(dirname(gitDir)) !== "worktrees") return null;
    const common = dirname(dirname(gitDir));
    return basename(common) === ".git" ? dirname(common) : null;
  } catch {
    return null;
  }
}

/** Whether git lists `path` as one of the repository's linked worktrees, one whose folder is gone included. */
export function listsWorktree(repoRoot: string, path: string): boolean {
  const listed = linkedWorktrees(repoRoot);
  let real = path;
  try { real = realpathSync(path); } catch { /* gone: compared as given */ }
  return listed.includes(path) || listed.includes(real);
}

/** What is in a folder, for saying what is left of it: how many files (links included), and the first few by path. */
export function whatIsIn(folder: string, shown = 5): { files: number; sample: string[] } {
  const out = { files: 0, sample: [] as string[] };
  const walk = (dir: string) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (++out.files <= shown) out.sample.push(relative(folder, path));
    }
  };
  walk(folder);
  return out;
}

/**
 * The files left in a worktree folder git no longer lists (a removal that stopped part way) that `ref` does not hold as they
 * are: changed, or untracked and not ignored by the folder's own ignore rules. Finder's `.DS_Store` and an untracked
 * `node_modules` link are never counted (`dirtyState`). Read through a throwaway index, so neither the repository's index
 * nor any worktree is touched; nothing is written but that index.
 */
export async function leftoverNotOn(repoRoot: string, folder: string, ref: string): Promise<string[]> {
  const tokens = (await leftoverStatus(repoRoot, folder, ref, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])).filter(Boolean);
  const unsaved: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const path = token.slice(3);
    // A rename or copy is followed by the path it came from.
    if (token[0] === "R" || token[0] === "C" || token[1] === "R" || token[1] === "C") i++;
    // The first column compares that index with the repository's HEAD, which says nothing here; the second compares the
    // folder with `ref`: blank is the same, D is what the removal already deleted.
    if (token.startsWith("?? ")) {
      if (basename(path) === ".DS_Store" || dependencyLink(folder, token)) continue;
    } else if (token[1] === " " || token[1] === "D") continue;
    unsaved.push(path);
  }
  return unsaved;
}

/** `git status`, with these arguments, of a folder git no longer lists, against `ref`: its NUL-separated tokens. */
export async function leftoverStatus(repoRoot: string, folder: string, ref: string, args: string[]): Promise<string[]> {
  const common = git(repoRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const scratch = mkdtempSync(join(tmpdir(), "inbox-leftover-"));
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: join(scratch, "index"), GIT_OPTIONAL_LOCKS: "0" };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  const base = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "--git-dir", common, "--work-tree", folder];
  const run = (args: string[]) => new Promise<string>((done, fail) => {
    execFile("git", [...base, ...args], { cwd: folder, env, encoding: "utf8", timeout: 60_000, maxBuffer: 50_000_000 }, (err, out, stderr) => {
      if (err) fail(new Error(String(stderr ?? "").trim() || err.message)); else done(String(out ?? ""));
    });
  });
  try {
    await run(["read-tree", ref]);
    return (await run(args)).split("\0");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Removes a crew worktree's folder with git, whose panes and workspace are already closed (`removeWorktreeWithGit`; the
 * caller refused anything uncommitted and moved the ignored files worth keeping away, leftovers.ts). git
 * stops at the first entry it cannot delete, often a `.DS_Store` Finder writes into a folder it shows while that folder is
 * emptied, yet still forgets the worktree; so a folder git no longer lists is finished here, once every file left in it is
 * on `head` (the commit it had checked out) as it is, ignored, or a `.DS_Store`. Throws, saying what is left, when that
 * cannot be done: nothing that is not on `head` is ever deleted.
 */
export async function removeCrewFolder(repoRoot: string, folder: string, head: string): Promise<void> {
  let gitSaid: string | null = null;
  if (listsWorktree(repoRoot, folder)) {
    try { await removeWorktreeWithGit(repoRoot, folder); } catch (err) { gitSaid = (err as Error).message; }
    if (!existsSync(folder)) return;
    if (listsWorktree(repoRoot, folder)) throw new Error(`git could not remove it (${gitSaid ?? "it gave no reason"}) and still lists it as a worktree, so nothing in it is lost`);
  }
  const stopped = gitSaid ? `git stopped part way (${gitSaid}) and no longer lists it` : "git no longer lists it";
  let unsaved: string[];
  try {
    unsaved = await leftoverNotOn(repoRoot, folder, head);
  } catch (err) {
    const left = whatIsIn(folder);
    throw new Error(`${stopped}; what is left in it could not be compared with ${head} (${(err as Error).message}), so it was left: ${leftSentence(left)}`);
  }
  if (unsaved.length) {
    throw new Error(`${stopped}, and ${unsaved.length} ${unsaved.length === 1 ? "file in it is" : "files in it are"} not on ${head} as ${unsaved.length === 1 ? "it is" : "they are"} (${unsaved.slice(0, 5).join(", ")}${unsaved.length > 5 ? ", …" : ""}), so nothing more was removed`);
  }
  let rmSaid: string | null = null;
  // Retried: a .DS_Store written while a folder is emptied makes its removal fail once (ENOTEMPTY).
  try { await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (err) { rmSaid = (err as Error).message; }
  if (existsSync(folder)) throw new Error(`${stopped}, and the rest could not be deleted${rmSaid ? ` (${rmSaid})` : ""}: ${leftSentence(whatIsIn(folder))}`);
}

function leftSentence(left: { files: number; sample: string[] }): string {
  if (!left.files) return "only empty folders are left";
  return `${left.files} ${left.files === 1 ? "file is" : "files are"} left (${left.sample.join(", ")}${left.files > left.sample.length ? ", …" : ""})`;
}

/** Commits on `branch` that `ref` lacks, read in the repository: for a branch whose worktree is gone. */
export function branchNotLanded(repoRoot: string, branch: string, ref: string): number {
  try {
    return Number(git(repoRoot, ["rev-list", "--count", `${ref}^{commit}..refs/heads/${branch}`]));
  } catch (err) {
    rethrowPending(err);
    return 0;
  }
}

/** Whether a local branch exists. */
export function branchExists(repoRoot: string, branch: string): boolean {
  try {
    git(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch (err) {
    rethrowPending(err);
    return false;
  }
}

/** The checkout that has a branch checked out, as git lists them: the main one, or a worktree, one whose folder is gone included; null when none has. */
export function checkedOutAt(repoRoot: string, branch: string): string | null {
  for (const block of git(repoRoot, ["worktree", "list", "--porcelain"]).split("\n\n")) {
    const lines = block.split("\n");
    if (lines.includes(`branch refs/heads/${branch}`)) return lines.find((l) => l.startsWith("worktree "))?.slice(9) ?? null;
  }
  return null;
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
