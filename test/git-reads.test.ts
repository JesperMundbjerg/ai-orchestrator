// The git commands a lead's seat runs only to read (src/shared/git-reads.ts): judged by subcommand and flag, in its own
// checkout or, with -C, in another worktree of the same repository. Real git in temporary repositories shows what a
// refused flag would have done and that the allowed ones change nothing.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LEAD_ENV, leadPolicy, singleCommandWords } from "../src/shared/lead-seat.ts";
import { git } from "./helpers.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "git-reads-")));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
const repo = join(root, "repo");
const crew = join(root, "crew");
const other = join(root, "other");
for (const r of [repo, other]) {
  git(root, "init", "-q", "-b", "main", r);
  writeFileSync(join(r, "a.ts"), "a\n");
  git(r, "add", "a.ts");
  git(r, "commit", "-q", "-m", "one");
}
git(repo, "worktree", "add", "-q", "-b", "crew", crew);
writeFileSync(join(crew, "b.ts"), "b\n");
git(crew, "add", "b.ts");
git(crew, "commit", "-q", "-m", "two");
git(root, "init", "-q", "--bare", join(root, "origin.git"));
git(repo, "remote", "add", "origin", join(root, "origin.git"));
git(repo, "push", "-q", "origin", "main");

const verdict = (command: string, cwd = repo) => leadPolicy("Bash", { command }, cwd);
const refused = (command: string, why: RegExp, cwd = repo) => {
  const v = verdict(command, cwd);
  assert.equal(v.allow, false, command);
  assert.match((v as { reason: string }).reason, why, command);
};

/** Every file under a git folder with its size and time, so a write anywhere in it shows. */
function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => { const p = join(e.parentPath, e.name); const s = statSync(p); return `${p} ${s.size} ${s.mtimeMs}`; }).sort();
}

const READING = [
  "git merge-base main crew", "git merge-base --is-ancestor main crew", "git merge-base --fork-point main crew", "git merge-base -a main crew",
  "git rev-parse HEAD", "git rev-parse --verify --quiet crew", "git rev-parse --short=8 crew", "git rev-parse --abbrev-ref HEAD", "git rev-parse --show-toplevel",
  "git ls-remote origin", "git ls-remote", "git ls-remote --heads origin main", "git ls-remote -q --exit-code origin refs/heads/main",
  "git ls-tree -r --name-only crew", "git ls-tree -rl crew a.ts", "git ls-tree --format='%(path)' crew",
  "git range-diff main...crew", "git range-diff --stat main crew crew", "git cherry -v main crew", "git worktree list", "git worktree list --porcelain -z",
  `git -C ${crew} log --oneline -5`, `git -C ${crew} log -n 2 --format='%h %s' main..HEAD`, `git -C ${crew} show --stat HEAD`, `git -C ${crew} show HEAD:b.ts`,
  `git -C ${crew} diff --name-status -M main...HEAD -- ./b.ts`, `git -C ${crew} diff -U5 --cached`, `git -C ${crew} rev-parse HEAD`,
  `git -C ${crew} log @{0}`, "git -C ../crew merge-base main HEAD", `git -C ${repo} worktree list`,
];

test("a lead reads its repository and its crew's worktrees with git, and none of it writes to the repository", () => {
  const before = files(join(repo, ".git"));
  for (const command of READING) {
    assert.deepEqual(verdict(command), { allow: true }, command);
    // git's own answer may be an exit of 1 (--fork-point finds none): it ran, on flags this git knows.
    try {
      execFileSync("git", singleCommandWords(command)!.slice(1), { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      assert.equal((err as { status: number }).status, 1, `${command}: ${(err as { stderr: Buffer }).stderr}`);
    }
  }
  assert.deepEqual(files(join(repo, ".git")), before);
  for (const command of [`git -C ${crew} status -sb`, `git -C ${crew} status --porcelain=v2 --branch`]) assert.deepEqual(verdict(command), { allow: true }, command);
  assert.deepEqual(verdict(`git -C ${repo} log`, crew), { allow: true }, "from a linked worktree to the main checkout");
  mkdirSync(join(repo, "src"), { recursive: true });
  assert.deepEqual(verdict(`git -C ${crew} log`, join(repo, "src")), { allow: true }, "a lead whose folder is below its checkout's top");
});

test("a lead's status in a crew worktree leaves its index alone, so it never holds the lock a crew commit needs", () => {
  const index = join(repo, ".git", "worktrees", "crew", "index");
  const wrote = (env: Record<string, string>) => {
    // The file's time changes and its bytes do not: what makes git refresh the index.
    const at = statSync(join(crew, "b.ts")).mtimeMs / 1000 - 100;
    utimesSync(join(crew, "b.ts"), at, at);
    const before = statSync(index).mtimeMs;
    execFileSync("git", ["-C", crew, "status", "-s"], { env: { ...process.env, ...env } });
    return statSync(index).mtimeMs !== before;
  };
  assert.deepEqual([wrote({ GIT_OPTIONAL_LOCKS: "1" }), wrote({ ...LEAD_ENV })], [true, false]);
});

test("a flag that writes, runs a program or is not known is refused by name, abbreviated, joined or after -- too", () => {
  const flag = /is not one of the flags it may give/;
  for (const command of [
    "git ls-remote --upload-pack=./x origin", "git ls-remote --upload-pack ./x origin", "git ls-remote --upload-p=./x origin", "git ls-remote --exec=./x origin", "git ls-remote -o x origin",
    "git range-diff --output=f main...crew", "git range-diff --outp=f main...crew", "git range-diff --ext-diff main...crew", "git range-diff --textconv main...crew",
    `git -C ${crew} diff --output=f`, `git -C ${crew} diff --output f`, `git -C ${crew} diff --ext-diff`, `git -C ${crew} log -p --textconv`, `git -C ${crew} log --show-signature`,
    `git -C ${crew} log -S -- --output=f`, `git -C ${crew} log -pO`, `git -C ${crew} show --remerge-diff`, `git -C ${crew} diff "--output=f"`,
    "git merge-tree --stdin", "git merge-tree -X ours main crew", "git merge-tree --strategy-option=renormalize main crew", "git merge-tree --trivial-merge main main crew", "git merge-tree --allow-unrelated-histories main crew", "git merge-tree --quiet main crew",
    "git merge-base --made-up main crew", "git worktree list --made-up", `git -C ${crew} log --onel`,
  ]) refused(command, flag);
  refused(`git -C ${crew} log --format=%G?`, /signature program/);
  refused(`git -C ${crew} log --format %GS`, /signature program/);

  // What the shell would make of a pattern: a flag, from the braces' own text or a file's name.
  const made = execFileSync("bash", ["-c", "echo {--output=f,HEAD}"], { encoding: "utf8" }).trim();
  assert.equal(made, "--output=f HEAD");
  for (const command of [`git -C ${crew} diff {--output=f,HEAD}`, `git -C ${crew} diff *`, `git -C ${crew} diff [-]-output=f`]) refused(command, /shell pattern/);

  const only = /A lead's seat runs only/;
  for (const command of ["git -c core.fsmonitor=./x status", "git --exec-path=./x status", "git --git-dir=x log", "git --work-tree=x status",
    "git worktree add x", "git worktree remove x", "git worktree prune", "git worktree", "git branch -D crew", "git config core.pager x", "git constructor"]) refused(command, only);
});

test("ls-remote asks only a remote the repository names: an address can name a program for git to run", () => {
  const ran = join(root, "ran");
  try { execFileSync("git", ["-c", "protocol.ext.allow=always", "ls-remote", `ext::touch ${ran}`], { cwd: repo, stdio: "ignore" }); } catch { /* no answer from it */ }
  assert.ok(existsSync(ran), "what such an address does");
  for (const command of ["git ls-remote ext::x", "git ls-remote 'ext::touch x'", "git ls-remote https://example.com/x.git", "git ls-remote git@example.com:x.git", `git ls-remote ${other}`, "git ls-remote ../other",
    "git ls-remote --sort refname ext::x", `git -C ${crew} ls-remote ext::x`]) refused(command, /only a remote this repository names/);
});

test("git -C only reads, and only at the top of a checkout of the same repository, whose git config is the seat's own", () => {
  for (const sub of ["add .", "commit -m x", "fetch", "push", "merge main", "rebase main", "checkout main", "reset --hard", "worktree remove x", "worktree add x", "-c a=b log", `-C ${repo} log`, "", "config -l"]) {
    refused(`git -C ${crew} ${sub}`, /With git -C a lead only reads/);
  }
  refused("git -C", /only reads/);

  const where = /worktree of this same repository/;
  mkdirSync(join(crew, "src"), { recursive: true });
  // A repository of its own inside a crew worktree, one git would take for a bare repository, and forged .git files.
  git(crew, "init", "-q", join(crew, "nested"));
  const forged = join(root, "forged");
  mkdirSync(forged);
  writeFileSync(join(forged, ".git"), `gitdir: ${join(other, ".git")}\n`);
  const module = join(root, "module");
  mkdirSync(join(repo, ".git", "modules", "m"), { recursive: true });
  mkdirSync(module);
  writeFileSync(join(module, ".git"), `gitdir: ${join(repo, ".git", "modules", "m")}\n`);
  for (const path of [other, join(crew, "src"), join(crew, "nested"), join(repo, ".git"), forged, module, root, join(root, "gone"), "~/crew", `${root}/cre*`, `${root}/{crew,other}`]) refused(`git -C ${path} log`, where);

  symlinkSync(crew, join(root, "cr*w"));
  refused(`git -C ${root}/cr*w log`, where); // the name is there, but the shell may open another
  symlinkSync(crew, join(root, "link"));
  assert.equal(verdict(`git -C ${join(root, "link")} log`).allow, true, "a link to one of its worktrees");
  assert.equal(verdict(`git -C ${crew} log`, other).allow, false, "a lead of another repository");
  assert.equal(readFileSync(join(crew, ".git"), "utf8").startsWith("gitdir: "), true);
});

test("git merge-tree shows a conflict beforehand: the one command here that writes, and only objects nothing points to", () => {
  git(repo, "branch", "clash", "main");
  const clash = join(root, "clash");
  git(repo, "worktree", "add", "-q", clash, "clash");
  writeFileSync(join(clash, "b.ts"), "other\n");
  git(clash, "add", "b.ts");
  git(clash, "commit", "-q", "-m", "three");
  const kept = () => files(join(repo, ".git")).filter((f) => !f.startsWith(join(repo, ".git", "objects")));
  // A plain `git status` writes the index itself when a file is as new as the index: this look must change nothing.
  const status = () => git(repo, "--no-optional-locks", "status", "--porcelain");
  const before = [status(), kept(), git(repo, "for-each-ref")];
  for (const [command, exit] of [
    ["git merge-tree --write-tree --name-only --messages crew clash", 1], ["git merge-tree -z crew main", 0], ["git merge-tree --merge-base=main crew clash", 1],
    [`git -C ${crew} merge-tree --write-tree HEAD clash`, 1],
  ] as const) {
    assert.deepEqual(verdict(command), { allow: true }, command);
    const ran = spawnSync("git", singleCommandWords(command)!.slice(1), { cwd: repo, encoding: "utf8" });
    assert.equal(ran.status, exit, `${command}: ${ran.stderr}`);
    if (exit) assert.match(ran.stdout, /b\.ts/, "the file in conflict is named");
  }
  assert.deepEqual([status(), kept(), git(repo, "for-each-ref")], before, "no ref, index or file changed");
});
