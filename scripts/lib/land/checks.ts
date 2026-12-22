// The checks half of `npm run land`: a clean copy of the replayed commit, and typecheck, build and the full suite in it.

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Stop, type Git } from "./git.ts";

const COPY_PREFIX = "review-inbox-land-";

/** A folder of the commit's files alone, with the main checkout's packages linked in. `noted` has its path before it is filled. */
export function cleanCopy(git: Git, main: string, sha: string, noted: (dir: string) => void): string {
  const dir = mkdtempSync(join(tmpdir(), COPY_PREFIX));
  noted(dir);
  const tar = join(dir, ".land.tar");
  git(["archive", "--format=tar", "-o", tar, sha]);
  const untar = spawnSync("tar", ["-xf", tar, "-C", dir], { encoding: "utf8" });
  if (untar.status !== 0) throw new Stop(`the clean copy could not be unpacked: ${untar.stderr.trim().slice(0, 400)}`);
  rmSync(tar);
  if (existsSync(join(main, "node_modules"))) symlinkSync(join(main, "node_modules"), join(dir, "node_modules"));
  return dir;
}

/** Removes a copy this command made, by its name and place, and nothing else. The packages behind its link stay. */
export function removeCopy(dir: string): void {
  if (dirname(dir) === tmpdir() && basename(dir).startsWith(COPY_PREFIX)) rmSync(dir, { recursive: true, force: true });
}

interface LockPackage { version?: string; optional?: boolean; link?: boolean }
const packagesOf = (file: string): Record<string, LockPackage> => (JSON.parse(readFileSync(file, "utf8")) as { packages?: Record<string, LockPackage> }).packages ?? {};

/** The packages whose installed version is not the one the commit's package-lock names; the checks would not be of that commit. */
export function packagesThatDiffer(copy: string, main: string): string[] {
  const wanted = join(copy, "package-lock.json");
  const installed = join(main, "node_modules", ".package-lock.json");
  if (!existsSync(wanted)) return [];
  if (!existsSync(installed)) return ["every package: none is installed in the main checkout"];
  const have = packagesOf(installed);
  return Object.entries(packagesOf(wanted)).flatMap(([path, p]) => {
    if (!path || p.link) return [];
    const got = have[path];
    // An optional package for another platform is never installed.
    if (!got) return p.optional ? [] : [`${path.replace(/^node_modules\//, "")} is not installed`];
    return got.version === p.version ? [] : [`${path.replace(/^node_modules\//, "")} is ${got.version}, not ${p.version}`];
  });
}

export interface Outcome { code: number; output: string }

/** Runs a command to its end with its output in a file; `line` gets each line of it that starts with `follow`. */
export async function runTo(file: string, command: readonly string[], cwd: string, follow?: { start: string; line: (line: string) => void }): Promise<Outcome> {
  const out = openSync(file, "w", 0o600);
  let seen = 0;
  const read = () => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
  const pass = () => {
    const text = read(); const upTo = text.lastIndexOf("\n") + 1;
    for (const line of text.slice(seen, upTo).split("\n")) if (follow && line.startsWith(follow.start)) follow.line(line);
    seen = Math.max(seen, upTo);
  };
  const timer = follow ? setInterval(pass, 5000) : null;
  try {
    const child = spawn(command[0]!, command.slice(1), { cwd, stdio: ["ignore", out, out] });
    const code = await new Promise<number>((done) => {
      child.on("error", () => done(127));
      child.on("exit", (c) => done(c ?? 1));
    });
    if (follow) pass();
    return { code, output: read() };
  } finally { if (timer) clearInterval(timer); closeSync(out); }
}

export interface Suite {
  pass: number; fail: number;
  /** The failing tests by name, and the files they are in. */
  tests: string[]; files: string[];
  /** Every failure is named with its file, so "nothing else failed" can be said. */
  exact: boolean;
}

/** What node's own report says at its end; null when the suite never got that far. */
export function readSuite(output: string): Suite | null {
  const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
  const count = (name: string) => { const all = [...plain.matchAll(new RegExp(`^(?:ℹ|#) ${name} (\\d+)$`, "gm"))]; return all.length ? Number(all.at(-1)![1]) : null; };
  const pass = count("pass"); const fail = count("fail"); const cancelled = count("cancelled") ?? 0;
  if (pass === null || fail === null) return null;
  const tests: string[] = []; const files = new Set<string>();
  const list = plain.slice(Math.max(0, plain.lastIndexOf("✖ failing tests:")));
  if (fail + cancelled > 0) for (const m of list.matchAll(/^test at (.+?):\d+:\d+\n✖ (.+?)(?: \([\d.]+ms\))?$/gm)) { files.add(m[1]!); tests.push(`${m[2]!} (${m[1]!})`); }
  return { pass, fail: fail + cancelled, tests, files: [...files], exact: tests.length >= fail + cancelled };
}
