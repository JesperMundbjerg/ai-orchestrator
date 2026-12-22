// What git ignores in a worktree about to be removed. An agent's own scripts, logs and pictures often sit in an ignored
// folder and exist nowhere else, and removing a worktree would take them without a word. So before one goes, its ignored
// entries are moved, not copied, to `<data>/team-leftovers/DATE-WORKTREE/files`, with their paths kept, beside a list of
// them (`kept.json`). Known build output stays, to be deleted with the folder. An `.env*` file may hold secrets, so it is
// never moved: one whose every line the main checkout's has too, the dev server port aside, goes with the worktree; any other
// refuses the finish, naming the settings that differ, before anything closes. The office deletes nothing from team-leftovers.

import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { InboxError } from "./errors.ts";
import { gitAsync, leftoverStatus } from "./worktrees.ts";

/** Folders and files tools make again: never worth keeping. A file that only shares a folder's name is kept. */
const BUILT_FOLDERS: ReadonlySet<string> = new Set(["node_modules", ".next", "dist", "build", "coverage", ".cache", ".turbo", ".vite", ".parcel-cache", "__pycache__", ".pytest_cache", ".lint-stats"]);
const BUILT_FILES = /^(?:\.DS_Store|\.eslintcache.*|next-env\.d\.ts|.*\.tsbuildinfo)$/;
const BUILT_PATHS: ReadonlySet<string> = new Set([".pi/npm"]);

/** Above this one finish's note says what it kept before anything else. */
export const MUCH_KEPT = 1_000_000_000;

const LIST = "kept.json";

interface Entry {
  /** From the worktree's top, with no slash at the end. */
  path: string;
  files: number;
  bytes: number;
}

/** A worktree about to go: `head` for one git no longer lists (a removal that stopped part way), read against that commit. */
export interface Leaving {
  repoRoot: string;
  top: string;
  head?: string | null;
  /** The variable the project's dev server port is in (orchestrator.json `devServer`): the office gives each worktree its own. */
  portName?: string | null;
}

export interface Kept {
  folder: string;
  entries: Entry[];
  files: number;
  bytes: number;
  /** Everything in team-leftovers now, this included, by the lists. */
  total: { folders: number; bytes: number };
}

function built(entry: string): boolean {
  const path = entry.replace(/\/$/, "");
  const name = basename(path);
  // A linked node_modules is listed as a file; removing the worktree removes the link only.
  return BUILT_PATHS.has(path) || name === "node_modules" || (entry.endsWith("/") ? BUILT_FOLDERS.has(name) : BUILT_FILES.test(name));
}

const secret = (path: string): boolean => basename(path).startsWith(".env");

/** A line that sets something: its name (one too long to be a setting's is none) and what follows the `=`. */
const SETTING = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]{0,63})\s*=\s*(.*)$/;

/**
 * The lines of an `.env*` file by what may be said of them: a setting's name, or null for a line that is none or could be
 * part of a value. A name is never taken from inside a quoted value of several lines, nor from `text=` and `text==` with
 * nothing after, which is how a key or a certificate written over several lines ends.
 */
function settings(text: string): { line: string; name: string | null }[] {
  let open = "";
  return text.split(/\r?\n/).map((line) => {
    if (open) {
      if (line.includes(open)) open = "";
      return { line, name: null };
    }
    const [, name, value] = SETTING.exec(line) ?? [];
    if (!name || !value || value.startsWith("=")) return { line, name: null };
    const quote = /^["'`]/.exec(value)?.[0];
    if (quote && !value.slice(1).includes(quote)) open = quote;
    return { line, name };
  });
}

/**
 * What would be lost with this `.env*` file, by name and never by value: null for nothing, which is when it is a link to a
 * file outside the worktree, or each of its non-empty lines is also in the main checkout's file at the same path or sets
 * the dev server port the office gave the worktree. Settings the main checkout's has besides do not matter.
 */
function lost({ repoRoot, top, portName }: Leaving, path: string): string | null {
  const here = join(top, path);
  // Byte for byte: latin1 gives every byte a character of its own.
  const read = (file: string) => settings(readFileSync(file, "latin1"));
  try {
    if (lstatSync(here).isSymbolicLink() && !`${realpathSync(here)}${sep}`.startsWith(`${realpathSync(top)}${sep}`)) return null;
    const main = new Set(existsSync(join(repoRoot, path)) ? read(join(repoRoot, path)).map((s) => s.line) : []);
    const own = read(here).flatMap(({ line, name }, i) => {
      const port = name !== null && name === portName && /=\s*\d+\s*$/.test(line);
      return !line.trim() || main.has(line) || port ? [] : [name ?? `line ${i + 1}`];
    });
    const said = [...new Set(own)];
    return said.length ? `${said.slice(0, 8).join(", ")}${said.length > 8 ? ` and ${said.length - 8} more` : ""}` : null;
  } catch {
    return "it cannot be read";
  }
}

/** The ignored entries that are not build output, each measured, and the `.env*` files among or inside them. No link is followed. */
async function ignored(leaving: Leaving): Promise<{ entries: Entry[]; secrets: string[] }> {
  // `matching`: what an ignore rule names, a folder as one entry. `traditional` would name a folder that only happens to
  // hold nothing but ignored files, build output and all.
  const args = ["status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all"];
  const tokens = leaving.head ? await leftoverStatus(leaving.repoRoot, leaving.top, leaving.head, args) : (await gitAsync(leaving.top, args)).split("\0");
  const entries: Entry[] = [];
  const secrets: string[] = [];
  for (const token of tokens) {
    if (!token.startsWith("!! ") || built(token.slice(3))) continue;
    const path = token.slice(3).replace(/\/$/, "");
    const entry: Entry = { path, files: 0, bytes: 0 };
    const measure = async (at: string): Promise<void> => {
      const st = await lstat(join(leaving.top, at));
      if (st.isDirectory()) {
        for (const name of await readdir(join(leaving.top, at))) await measure(join(at, name));
        return;
      }
      if (secret(at)) return void secrets.push(at);
      entry.files++;
      entry.bytes += st.size;
    };
    await measure(path);
    // A folder with nothing in it but folders, or only `.env*` files, holds nothing to keep.
    if (entry.files) entries.push(entry);
  }
  return { entries, secrets };
}

function refuseSecrets(leaving: Leaving, secrets: string[]): void {
  const own = secrets.flatMap((path) => { const what = lost(leaving, path); return what ? [`${path} (${what})`] : []; });
  if (!own.length) return;
  const one = own.length === 1;
  throw new InboxError(409, `${own.join(", ")} in ${leaving.top}: git ignores ${one ? "this file" : "these files"}, and what is named here is not the same in the main checkout's file, or not there at all. It may be secret, so the office neither deletes nor moves it: put what is needed in the main checkout or somewhere safe, delete ${one ? "the file" : "the files"} here, then finish again. Nothing was removed.`, "finish_env");
}

/** Refuses (`finish_env`) while the worktree holds an `.env*` file with something of its own: asked before anything is closed. */
export async function checkSecrets(leaving: Leaving): Promise<void> {
  refuseSecrets(leaving, (await ignored(leaving)).secrets);
}

/**
 * Moves what git ignores and no tool makes again out of a worktree about to be removed, into a new folder of its own under
 * `root` (0700). Null when there is nothing. Throws before anything is removed when it cannot: what was moved by then stays
 * where it is, and the error says where.
 */
export async function keepIgnored(leaving: Leaving, root: string | null, about: { team: string; branch: string | null; at: Date }): Promise<Kept | null> {
  const { entries, secrets } = await ignored(leaving);
  refuseSecrets(leaving, secrets);
  if (!entries.length) return null;
  if (!root) throw new Error(`git ignores ${names(entries)} in it, and this office has no folder to keep them in: nothing was removed`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  if (statSync(root).dev !== statSync(leaving.top).dev) throw new Error(`git ignores ${names(entries)} in it, and ${root}, where the office keeps such files, is on another disk: move them yourself, then finish again. Nothing was removed`);
  const folder = newFolder(root, `${day(about.at)}-${basename(leaving.top)}`);
  const write = (kept: Entry[]) => writeFileSync(join(folder, LIST), `${JSON.stringify({ v: 1, team: about.team, worktree: leaving.top, branch: about.branch, at: about.at.toISOString(), ...sum(kept), entries: kept }, null, 2)}\n`, { mode: 0o600 });
  write(entries);
  const moved: Entry[] = [];
  try {
    for (const entry of entries) {
      // An `.env*` file inside a kept folder is never moved, and nothing is lost with it: that was asked above.
      for (const path of secrets) if (path.startsWith(`${entry.path}/`)) unlinkSync(join(leaving.top, path));
      const to = join(folder, "files", entry.path);
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      renameSync(join(leaving.top, entry.path), to);
      moved.push(entry);
    }
  } catch (err) {
    write(moved);
    throw new Error(`the files git ignores in it could not all be moved to ${folder} (${(err as Error).message}): ${moved.length ? `${names(moved)} ${moved.length === 1 ? "is" : "are"} there now, the rest is where it was` : "all are where they were"}. Nothing was removed`);
  }
  return { folder, entries, ...sum(entries), total: totalKept(root) };
}

/** A folder nobody had: DATE-NAME, or with the next free number. Made here, so nothing in it can be written over. */
function newFolder(root: string, name: string): string {
  for (let n = 1; ; n++) {
    const folder = join(root, n === 1 ? name : `${name}-${n}`);
    try {
      mkdirSync(folder, { mode: 0o700 });
      return folder;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
}

function totalKept(root: string): Kept["total"] {
  const total = { folders: 0, bytes: 0 };
  for (const name of readdirSync(root)) {
    try {
      const { bytes } = JSON.parse(readFileSync(join(root, name, LIST), "utf8")) as { bytes?: unknown };
      if (typeof bytes !== "number") continue;
      total.folders++;
      total.bytes += bytes;
    } catch { /* not a folder the office made, or its list was taken away: not counted */ }
  }
  return total;
}

const sum = (entries: readonly Entry[]) => ({ files: entries.reduce((n, e) => n + e.files, 0), bytes: entries.reduce((n, e) => n + e.bytes, 0) });
const names = (entries: readonly Entry[]): string => `${entries.slice(0, 5).map((e) => e.path).join(", ")}${entries.length > 5 ? ` and ${entries.length - 5} more` : ""}`;
const day = (at: Date): string => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

export function size(bytes: number): string {
  for (const [unit, name] of [[1e9, "GB"], [1e6, "MB"], [1e3, "KB"]] as const) if (bytes >= unit) return `${(bytes / unit).toFixed(1)} ${name}`;
  return `${bytes} bytes`;
}

/** The finish note's words for what was kept. */
export function keptText(kept: Kept): string {
  return `Kept ${kept.files} ${kept.files === 1 ? "file" : "files"} git ignored there (${size(kept.bytes)}: ${names(kept.entries)}) in ${kept.folder}. The office keeps ${size(kept.total.bytes)} from ${kept.total.folders} finished ${kept.total.folders === 1 ? "worktree" : "worktrees"} and never deletes any of it.`;
}

/** What a note opens with when one finish kept much: nothing when it did not. */
export function muchKept(all: readonly (Kept | null | undefined)[]): string {
  const kept = all.filter((k): k is Kept => !!k);
  const bytes = kept.reduce((n, k) => n + k.bytes, 0);
  return bytes > MUCH_KEPT ? `This finish kept ${size(bytes)} of files git ignores; delete what nobody needs from ${kept.map((k) => k.folder).join(" and ")}. ` : "";
}
