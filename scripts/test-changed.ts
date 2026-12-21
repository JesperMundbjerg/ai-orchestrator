// `npm run test:changed`: only the tests this checkout's changes can affect, for while you work. Changed is everything
// since the merge base with review-inbox: commits, uncommitted edits and untracked files. It says what it picked and why
// (lib/test-reach.ts), and runs the full suite, saying why, where it cannot tell. It is no substitute for one full
// `npm test` on the final commit. `-- --list` runs nothing; `-- --base REV` compares with another commit.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { availableParallelism, constants } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Files, selectTests } from "./lib/test-reach.ts";

const root = process.cwd();
const { values } = parseArgs({ options: { list: { type: "boolean" }, base: { type: "string" } }, strict: true });

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 });
const paths = (...args: string[]) => git(...args).split("\0").filter(Boolean);
const tryGit = (...args: string[]): string | null => { try { return git(...args).trim(); } catch { return null; } };

/** Runs a command with this terminal's output, and ends as it ended. Ctrl-C reaches it too, so this waits for it. */
function run(command: string, args: string[]): void {
  const child = spawn(command, args, { cwd: root, stdio: "inherit" });
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  child.on("error", (err) => { console.error(`test:changed: ${command} did not start: ${err.message}`); process.exit(1); });
  child.on("exit", (code, signal) => process.exit(code ?? 128 + (signal ? constants.signals[signal] : 1)));
}

function fullSuite(reasons: readonly string[]): void {
  console.log(`test:changed: the full suite, because ${reasons.join("; ")}.`);
  if (!values.list) run("npm", ["test"]);
}

const bases = values.base ? [values.base] : ["review-inbox", "origin/review-inbox", "origin/main", "main"];
const against = bases.find((name) => tryGit("rev-parse", "--verify", "--quiet", `${name}^{commit}`));
const base = against ? tryGit("merge-base", "HEAD", against) : null;
if (values.base && !base) throw new Error(`--base ${values.base} is no commit this checkout shares history with`);

if (!base) fullSuite([tryGit("rev-parse", "--git-dir") === null ? "this folder is no git checkout, so what changed is unknown" : `none of ${bases.join(", ")} shares history with this checkout`]);
else {
  // A rename is a file gone and a file new: both count, and a file gone still has the tests that named it.
  const untracked = paths("ls-files", "-z", "--others", "--exclude-standard");
  const changed = [...new Set([...paths("diff", "-z", "--name-only", "--no-renames", base), ...untracked])].sort();
  const files = new Files([...paths("ls-files", "-z"), ...changed]);
  const read = (file: string) => { try { return readFileSync(join(root, file), "utf8"); } catch { return null; } };
  console.log(`test:changed: ${changed.length} file${changed.length === 1 ? "" : "s"} changed since ${against} (${base.slice(0, 7)})`);
  const picked = selectTests(files, read, changed);
  for (const w of picked.why) console.log(`  ${w.file}: ${w.note ?? `${w.tests} test file${w.tests === 1 ? "" : "s"}`}`);
  const tests = picked.tests?.filter((test) => existsSync(join(root, test)));
  if (!tests) fullSuite(picked.full);
  else if (!tests.length) console.log("test:changed: no test to run.");
  else {
    console.log(`test:changed: ${tests.length} of ${picked.total} test files:\n  ${tests.join("\n  ")}`);
    // Half the cores: several checkouts run this at once while their agents work.
    if (!values.list) run(process.execPath, ["--test", `--test-concurrency=${Math.max(1, Math.floor(availableParallelism() / 2))}`, ...tests]);
  }
}
