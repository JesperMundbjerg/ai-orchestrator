// Which checkout a folder is in, read from the repository's own files instead of a Git process: `.git`, `HEAD`, the
// settings and whether the branch exists. The office, its hooks and every `inbox` call ask this, thousands of times a day.
//
// It never guesses. It answers only for the ordinary case, a repository or a linked worktree in which everything it reads
// is as Git writes it, and says undefined for anything else (`undefined` = ask Git): a submodule, a bare repository, a
// folder inside `.git`, `core.worktree`, a setting or format it does not know, a link in the way, another owner, a file it
// may not read, a branch Git would name otherwise, a GIT_ variable that steers Git. That a folder is in no checkout is
// Git's to say too. Nothing is kept between calls, so a folder moved, removed or made again is seen as it is.
// test/checkout-files.test.ts holds every one of these against Git's own answer.
import { lstatSync, readFileSync, realpathSync, type Stats } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface CheckoutFiles {
  /** The worktree's top folder, the shared Git folder and this worktree's own, as `git rev-parse --path-format=absolute` gives them. */
  top: string; common: string; gitDir: string;
  /** As `--abbrev-ref HEAD` gives it: the branch, or HEAD when it is on none. */
  head: string;
}

/** GIT_ variables that change nothing about which repository Git finds or what its HEAD is called. */
const HARMLESS = /^GIT_(EDITOR|SEQUENCE_EDITOR|PAGER|TERMINAL_PROMPT|OPTIONAL_LOCKS|ASKPASS|SSH|SSH_COMMAND|(AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)|TRACE2?(_[A-Z0-9_]+)?|MERGE_AUTOEDIT|CONFIG_NOSYSTEM)$/;
const ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})\n?$/;
/** What a repository's `[core]` may hold here, and the values Git takes for the ones it reads as yes or no. */
const CORE = new Map<string, RegExp>([
  ["repositoryformatversion", /^[01]$/], ["bare", /^false$/],
  ...["filemode", "logallrefupdates", "ignorecase", "precomposeunicode", "symlinks"].map((k) => [k, /^(?:true|false)$/] as const),
  ["autocrlf", /^(?:true|false|input)$/], ["hookspath", /^\S+$/],
]);

class AskGit extends Error {}
const ask = (): never => { throw new AskGit(); };

export function checkoutFiles(cwd: string, env: NodeJS.ProcessEnv = process.env): CheckoutFiles | undefined {
  try {
    if (Object.keys(env).some((k) => k.startsWith("GIT_") && !HARMLESS.test(k))) return undefined;
    return read(realpathSync.native(cwd));
  } catch {
    return undefined; // Unusual, gone or not readable: Git says what it is.
  }
}

function read(cwd: string): CheckoutFiles {
  const { dev } = lstatSync(cwd);
  for (let dir = cwd; ; dir = dirname(dir)) {
    const here = lstatSync(dir);
    // Git stops at the edge of a file system, and takes a folder with a HEAD for a repository of its own.
    if (here.dev !== dev || there(join(dir, "HEAD"))) ask();
    const dot = there(join(dir, ".git"));
    if (dot) return checkout(dir, here, dot);
    if (dirname(dir) === dir) ask();
  }
}

function checkout(top: string, here: Stats, dot: Stats): CheckoutFiles {
  let gitDir = join(top, ".git");
  if (dot.isFile()) {
    const named = /^gitdir: ([^\n]+)\n?$/.exec(text(gitDir))?.[1] ?? ask();
    gitDir = resolve(top, named);
    owned(lstatSync(gitDir));
  } else if (!dot.isDirectory()) ask();
  owned(here); owned(dot);
  // Only a linked worktree's folder has a `commondir`; the .git of a submodule names one without.
  const commondir = there(join(gitDir, "commondir")) ? /^([^\n]+)\n?$/.exec(text(join(gitDir, "commondir")))?.[1] ?? ask() : null;
  if (dot.isFile() !== (commondir !== null)) ask();
  const common = commondir === null ? gitDir : resolve(gitDir, commondir);
  for (const path of [top, gitDir, common]) if (realpathSync.native(path) !== path || /[^\x20-\x7e]/.test(path)) ask();
  for (const name of ["objects", "refs"]) if (!lstatSync(join(common, name)).isDirectory()) ask();
  if (settings(join(common, "config"), true)) settings(join(gitDir, "config.worktree"), false);
  return { top, common, gitDir, head: headName(gitDir, common) };
}

/** Refuses a setting that could move the worktree or change the format. Whether worktrees have settings of their own. */
function settings(file: string, required: boolean): boolean {
  if (!required && !there(file)) return false;
  let section = ""; let own = false;
  for (const line of text(file).split("\n")) {
    if (/^\s*(?:[#;].*)?$/.test(line)) continue;
    const header = /^\[([a-zA-Z0-9.-]+)(?: "[^"\\]*")?\]$/.exec(line);
    if (header) { section = header[1]!.toLowerCase(); if (section.startsWith("include")) ask(); continue; }
    // One plain value a line: quotes, comments behind it and continued lines are Git's to read.
    const [, name, value] = /^\s*([a-zA-Z][a-zA-Z0-9-]*) = ?([^"\\#;]*?)\s*$/.exec(line) ?? ask();
    const key = name!.toLowerCase();
    if (!section) ask();
    if (section === "core" && !CORE.get(key)?.test(value!)) ask();
    if (section === "extensions") { if (key !== "worktreeconfig" || !/^(?:true|false)$/.test(value!)) ask(); own = value === "true"; }
  }
  return own;
}

function headName(gitDir: string, common: string): string {
  const head = text(join(gitDir, "HEAD"));
  if (ID.test(head)) return "HEAD";
  const name = /^ref: refs\/heads\/([!-~]+)\n$/.exec(head)?.[1] ?? ask();
  // A branch without a commit has no name for Git yet, and one that shares its name with a tag or a remote gets a longer one.
  const loose = there(join(common, "refs/heads", name)) ? text(join(common, "refs/heads", name)) : null;
  const packed = there(join(common, "packed-refs")) ? text(join(common, "packed-refs")) : "";
  const has = (ref: string) => packed.includes(` ${ref}\n`);
  if (loose === null ? !has(`refs/heads/${name}`) : !ID.test(loose)) ask();
  for (const other of [`refs/${name}`, `refs/tags/${name}`, `refs/remotes/${name}`, `refs/remotes/${name}/HEAD`]) if (has(other) || there(join(common, other))) ask();
  if (there(join(gitDir, name)) || there(join(common, name))) ask();
  return name;
}

/** What is at `path`, a link as itself; null when nothing is. Anything else that goes wrong is Git's to judge. */
function there(path: string): Stats | null {
  try { return lstatSync(path); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}
function text(path: string): string {
  if (!lstatSync(path).isFile()) ask();
  return readFileSync(path, "utf8");
}
/** Git trusts only a repository of the person's own. */
function owned(s: Stats): void { if (!process.geteuid || s.uid !== process.geteuid() || s.uid === 0) ask(); }
