// The git commands a lead's seat runs only to read (lead-seat.ts), judged by subcommand and flag: every flag must be on
// its subcommand's list, spelled in full, since git takes any unambiguous abbreviation (`--upload-p`). So a flag that
// writes (--output), runs a program (--upload-pack, --ext-diff, --textconv, --show-signature), names one through config
// (-c, --exec-path) or is new in a later git is refused by not being listed. What the repository's own config names is not
// judged: git reads it here as it does for the seat's plain `git diff`. That is why `git -C` reaches only a checkout of the
// same repository, whose config is that same one. One command, merge-tree, writes objects, and nothing else.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

interface Flags {
  /** Long flags, without their dashes; a value may follow `=` or as the next word. */
  long: string;
  /** Letters of its short flags, which may be joined (`-rt`) and end in a number (`-U5`). */
  short: string;
}

const DIFF: Flags = {
  long: "patch no-patch raw patch-with-raw patch-with-stat numstat shortstat stat stat-width stat-name-width stat-count compact-summary dirstat cumulative summary check "
    + "name-only name-status binary full-index color no-color abbrev no-abbrev no-prefix find-renames no-renames find-copies find-copies-harder diff-filter "
    + "minimal patience histogram diff-algorithm word-diff word-diff-regex color-words color-moved ignore-all-space ignore-space-change ignore-space-at-eol "
    + "ignore-cr-at-eol ignore-blank-lines function-context unified inter-hunk-context relative text exit-code quiet pickaxe-all pickaxe-regex find-object "
    + "no-ext-diff no-textconv",
  short: "psuUWwbaRMCBDSGz",
};
const more = (base: Flags, long: string, short = ""): Flags => ({ long: `${base.long} ${long}`, short: base.short + short });

const LOG = more(DIFF, "oneline format pretty graph decorate no-decorate decorate-refs decorate-refs-exclude all branches tags remotes glob exclude not max-count skip "
  + "since after until before author committer grep invert-grep all-match regexp-ignore-case extended-regexp fixed-strings perl-regexp merges no-merges "
  + "min-parents max-parents first-parent ancestry-path reverse topo-order date-order author-date-order date relative-date left-right left-only right-only "
  + "cherry cherry-pick cherry-mark boundary abbrev-commit no-abbrev-commit parents children follow full-history simplify-merges simplify-by-decoration "
  + "walk-reflogs no-walk source notes no-notes diff-merges cc", "niEFPgLm");

/** What may be read here, in the seat's own checkout or, with `-C`, in another of the same repository. */
const READS: Readonly<Record<string, Flags>> = {
  "merge-base": { long: "all octopus independent is-ancestor fork-point", short: "a" },
  "rev-parse": {
    long: "verify quiet short abbrev-ref symbolic symbolic-full-name show-toplevel show-prefix show-cdup show-superproject-working-tree git-dir absolute-git-dir "
      + "git-common-dir git-path path-format is-inside-work-tree is-inside-git-dir is-bare-repository is-shallow-repository show-object-format show-ref-format "
      + "all branches tags remotes glob exclude revs-only no-revs flags no-flags default not since after until before disambiguate",
    short: "q",
  },
  "ls-remote": { long: "quiet tags heads branches refs get-url exit-code symref sort", short: "qtbh" },
  "ls-tree": { long: "long name-only name-status object-only full-name full-tree format abbrev", short: "drtzl" },
  // The one that is not strictly reading: it leaves loose objects nothing points to (docs/DESIGN.md says why it is here).
  "merge-tree": { long: "write-tree name-only messages merge-base", short: "z" },
  "range-diff": more(DIFF, "creation-factor no-dual-color dual-color left-only right-only notes no-notes"),
  "cherry": { long: "abbrev verbose", short: "v" },
  "worktree list": { long: "porcelain verbose expire", short: "vz" },
};

/** What the seat runs in its own checkout with any flag (LEAD_COMMANDS), and elsewhere only to read. */
const READS_ELSEWHERE: Readonly<Record<string, Flags>> = {
  ...READS,
  "status": {
    long: "short branch show-stash porcelain long verbose untracked-files ignored ignore-submodules column no-column ahead-behind no-ahead-behind renames no-renames find-renames",
    short: "sbvz",
  },
  "diff": more(DIFF, "cached staged merge-base cc"),
  "log": LOG,
  "show": LOG,
};

/** The commands as claude's own allowed list names them: that list goes by a command's first words, and the hook judges the rest. */
export const GIT_READS: readonly string[] = [...Object.keys(READS).map((name) => `git ${name}`), "git -C"];

/** The reading commands, as a refusal names them. */
export const GIT_READS_SAID = `only to read ${Object.keys(READS).map((name) => `git ${name}`).join(", ")}, or git -C PATH (another worktree of this repository) with one of those or ${Object.keys(READS_ELSEWHERE).filter((name) => !(name in READS)).join(", ")}`;

/** The git folder a checkout's config is read from, links followed; null unless `top` is the top of a checkout. */
function commonDir(top: string): string | null {
  try {
    const own = join(top, ".git");
    if (statSync(own).isDirectory()) return realpathSync(own);
    const named = readFileSync(own, "utf8").match(/^gitdir: (.+)$/m)?.[1]?.trim();
    if (!named) return null;
    const worktrees = dirname(realpathSync(resolve(top, named)));
    return basename(worktrees) === "worktrees" ? dirname(worktrees) : null;
  } catch {
    return null;
  }
}

/** The common git folder of the checkout `cwd` is in, at its top or below it. */
function repositoryOf(cwd: string): string | null {
  for (let at = resolve(cwd); ; at = dirname(at)) {
    const found = commonDir(at);
    if (found || at === dirname(at)) return found;
  }
}

/**
 * Whether `path` is the top of a checkout of the repository `cwd` is in. Only the top: git looks for the repository from
 * the path upwards, and below the top it could meet another one, with a config of its own.
 */
export function sameRepository(cwd: string, path: string): boolean {
  if (/^~|[*?[{]/.test(path)) return false; // the shell would make another path of it
  const theirs = commonDir(isAbsolute(path) ? path : resolve(cwd, path));
  return theirs !== null && theirs === repositoryOf(cwd);
}

/** The subcommand `words` start with, of `reads`: its name and the words after it. */
function subcommand(words: readonly string[], reads: Readonly<Record<string, Flags>>) {
  for (const name of [words[0] ?? "", words.slice(0, 2).join(" ")]) {
    if (Object.hasOwn(reads, name)) return { name, flags: reads[name]!, rest: words.slice(name.split(" ").length) };
  }
  return null;
}

function listed(word: string, flags: Flags): boolean {
  if (word === "-" || word === "--" || /^-\d+$/.test(word)) return true;
  if (word.startsWith("--")) return flags.long.split(" ").includes(word.slice(2).split("=")[0]!);
  const letters = word.slice(1).replace(/\d+%?$/, "");
  return letters.length > 0 && [...letters].every((l) => flags.short.includes(l));
}

/**
 * A git command judged as a read: null when it is none of these commands, so the seat's other rules word the refusal;
 * otherwise whether it only reads, and if not, why. A word with a dash is judged wherever it stands, after `--` too, since
 * `--` can itself be a flag's value.
 */
export function gitRead(words: readonly string[], cwd: string): { allow: true } | { allow: false; reason: string } | null {
  if (words[0] !== "git") return null;
  const no = (reason: string) => ({ allow: false as const, reason });
  const elsewhere = words[1] === "-C";
  const found = subcommand(words.slice(elsewhere ? 3 : 1), elsewhere ? READS_ELSEWHERE : READS);
  if (!found) return elsewhere ? no(`With git -C a lead only reads: ${Object.keys(READS_ELSEWHERE).join(", ")}. Land from your own checkout; delegate a change in another one.`) : null;
  if (elsewhere && !sameRepository(cwd, words[2]!)) return no("git -C reads only in a worktree of this same repository, named by its top folder's path (no ~ or pattern). git worktree list shows them.");
  const { name, flags, rest } = found;
  for (const word of rest) {
    if (word.startsWith("-") && !listed(word, flags)) return no(`A lead runs git ${name} only to read, and "${word}" is not one of the flags it may give: write a reading flag in full, and one that writes a file or runs a program not at all.`);
    // The shell could make a flag of a word that starts with a pattern, from a file's name or the braces' own text.
    if (/^[*?[{]/.test(word)) return no(`"${word}" starts with a shell pattern, which could turn into a flag. Start it with ./ instead.`);
    if (word.includes("%G")) return no("%G in a format runs the signature program. Leave it out.");
  }
  if (name === "ls-remote") {
    const [remote] = rest.filter((w) => !w.startsWith("-"));
    if ((remote !== undefined && !/^\w[\w.-]*$/.test(remote)) || rest.some((w) => !w.startsWith("-") && w.includes(":"))) {
      return no("git ls-remote reads only a remote this repository names, such as origin: no URL or path, which could run a program.");
    }
  }
  return { allow: true };
}
