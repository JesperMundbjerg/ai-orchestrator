import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutFiles } from "../src/shared/checkout-files.ts";
import { git, tempDir } from "./helpers.ts";

// Which checkout a folder is in is read from files (checkout-files.ts), and must never differ from what Git says: each
// case asks both. `reads` says whether the files answer or leave it to Git; an answer is always held against Git's.

const ASK = ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir", "--abbrev-ref", "HEAD"];
function gits(cwd: string, env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync("git", ASK, { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  if (r.error || r.status !== 0) return null;
  const [top, common, gitDir, head] = r.stdout.trim().split("\n");
  return { top, common, gitDir, head };
}
function same(cwd: string, reads: boolean, what: string, env: NodeJS.ProcessEnv = {}): void {
  const files = checkoutFiles(cwd, { ...process.env, ...env });
  if (files) assert.deepEqual(files, gits(cwd, env), `${what}: as Git says`);
  assert.equal(files !== undefined, reads, `${what}: ${reads ? "read from the files" : "left to Git"}`);
}

/** A repository `repo` on main with a folder in it, and a linked worktree `lane` on a branch with a slash. */
function scene(t: TestContext) {
  const dir = tempDir(t, "checkout-files"); const repo = join(dir, "repo"); const lane = join(dir, "lane");
  git(dir, "init", "-q", "-b", "main", repo);
  mkdirSync(join(repo, "src/deep"), { recursive: true }); writeFileSync(join(repo, "src/deep/a.ts"), "a\n");
  git(repo, "add", "."); git(repo, "commit", "-qm", "init"); git(repo, "worktree", "add", "-q", "-b", "team/lane", lane);
  return { dir, repo, lane };
}

test("a repository and its worktrees are read from their files, as Git says, through every ordinary change", (t) => {
  const { dir, repo, lane } = scene(t);
  const all = (what: string) => { for (const at of [repo, join(repo, "src/deep"), lane, join(lane, "src")]) same(at, true, `${what}, ${at.slice(dir.length)}`); };
  all("as made");
  git(repo, "pack-refs", "--all"); all("refs packed");
  git(lane, "checkout", "-q", "-b", "next"); all("another branch");
  git(lane, "checkout", "-q", "--detach"); all("on no branch");
  git(repo, "commit", "-q", "--allow-empty", "-m", "two"); git(repo, "gc", "-q"); all("after gc");
  git(repo, "config", "user.name", "Somebody"); git(repo, "remote", "add", "origin", "https://example.invalid/x.git"); all("settings that say nothing of it");
  git(repo, "config", "extensions.worktreeConfig", "true"); all("worktrees with settings of their own");
  git(lane, "config", "--worktree", "user.email", "a@example.invalid"); all("and one that has some");
  git(repo, "worktree", "move", lane, join(dir, "moved")); same(join(dir, "moved"), true, "a worktree moved by Git"); same(lane, false, "where it was");
});

test("a folder moved, removed or made again is seen as it is now", (t) => {
  const { dir, repo, lane } = scene(t);
  same(lane, true, "at first");
  renameSync(lane, join(dir, "by-hand")); same(lane, false, "gone"); same(join(dir, "by-hand"), true, "moved by hand");
  mkdirSync(lane); same(lane, false, "an ordinary folder now");
  git(dir, "init", "-q", "-b", "other", lane); same(lane, false, "a repository without a commit");
  git(lane, "commit", "-q", "--allow-empty", "-m", "x"); same(lane, true, "a repository of its own");
  assert.equal(checkoutFiles(lane)!.common, join(lane, ".git"));
  renameSync(repo, join(dir, "repo-2")); same(join(dir, "repo-2/src"), true, "the main checkout moved"); same(join(dir, "by-hand"), false, "a worktree whose repository moved");
  rmSync(join(dir, "repo-2/.git"), { recursive: true }); same(join(dir, "repo-2"), false, "no repository any more");
});

test("whatever is unusual is left to Git: submodules, bare repositories, folders in .git, core.worktree and settings it does not know", (t) => {
  const { dir, repo, lane } = scene(t);
  const sub = join(dir, "sub"); git(dir, "init", "-q", "-b", "main", sub); git(sub, "commit", "-q", "--allow-empty", "-m", "s");
  git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "part"); git(repo, "commit", "-qm", "part");
  same(join(repo, "part"), false, "a submodule"); same(repo, true, "the repository around it");
  git(dir, "clone", "-q", "--bare", repo, "bare.git"); same(join(dir, "bare.git"), false, "a bare repository"); same(join(dir, "bare.git/refs"), false, "inside one");
  git(join(dir, "bare.git"), "worktree", "add", "-q", join(dir, "of-bare"), "main"); same(join(dir, "of-bare"), false, "a worktree of a bare repository");
  for (const inside of [".git", ".git/refs/heads", ".git/worktrees/lane"]) same(join(repo, inside), false, inside);
  git(sub, "init", "-q", "--separate-git-dir", join(dir, "elsewhere")); same(sub, false, "a Git folder kept elsewhere");
  mkdirSync(join(repo, "src/.git")); same(join(repo, "src"), false, "an empty .git on the way");
  rmSync(join(repo, "src/.git"), { recursive: true });
  const config = join(repo, ".git/config"); const was = readFileSync(config, "utf8");
  for (const [what, more] of [["core.worktree", `[core]\n\tworktree = ${dir}\n`], ["core.worktree on the section's line", `[core] worktree = ${dir}\n`], ["in other letters", `[CORE]\n\tWorkTree = ${dir}\n`],
    ["bare", "[core]\n\tbare = true\n"], ["bare without a value", "[core]\n\tbare\n"], ["an include", `[include]\n\tpath = ${join(dir, "more")}\n`], ["a conditional include", `[includeIf "gitdir:${dir}/"]\n\tpath = ${join(dir, "more")}\n`],
    ["an extension", "[extensions]\n\tpartialClone = origin\n"], ["a later format", "[core]\n\trepositoryformatversion = 7\n"], ["a wrong value", "[core]\n\tfilemode = perhaps\n"],
    ["a broken line", "[user\n"], ["a quoted value", "[user]\n\tname = \"A B\"\n"], ["a continued line", "[user]\n\tname = a\\\nb\n"]] as const) {
    writeFileSync(join(dir, "more"), `[core]\n\tworktree = ${dir}\n`);
    appendFileSync(config, more); same(repo, false, what); same(lane, false, `${what}, in a worktree`); writeFileSync(config, was);
  }
  git(repo, "config", "extensions.worktreeConfig", "true"); writeFileSync(join(repo, ".git/config.worktree"), `[core]\n\tworktree = ${dir}\n`);
  same(repo, false, "core.worktree of this worktree alone"); same(lane, true, "which says nothing of another");
});

test("a branch Git gives another name, a HEAD it reads otherwise and a branch without a commit are left to Git", (t) => {
  const { repo, lane } = scene(t);
  for (const [what, make] of [["a tag of the same name", ["tag", "main"]], ["a remote of the same name", ["update-ref", "refs/remotes/main/HEAD", "HEAD"]], ["a ref just so called", ["update-ref", "refs/main", "HEAD"]]] as const) {
    git(repo, ...make); same(repo, false, what); git(repo, "pack-refs", "--all"); same(repo, false, `${what}, packed`); same(lane, true, "another branch");
    git(repo, "update-ref", "-d", { tag: "refs/tags/main", "update-ref": make[1] }[make[0]]!);
    rmSync(join(repo, ".git/refs/remotes"), { recursive: true, force: true });
  }
  same(repo, true, "none of them left");
  writeFileSync(join(repo, ".git/main"), "x"); same(repo, false, "a file of that name beside HEAD"); rmSync(join(repo, ".git/main"));
  git(repo, "checkout", "-q", "--orphan", "fresh"); same(repo, false, "a branch without a commit");
  for (const head of ["ref: refs/remotes/origin/main\n", "ref:  refs/heads/main\n", "nonsense\n", ""]) { writeFileSync(join(repo, ".git/HEAD"), head); same(repo, false, JSON.stringify(head)); }
  writeFileSync(join(repo, ".git/HEAD"), "ref: refs/heads/main\n"); same(repo, true, "as it was");
  git(repo, "symbolic-ref", "refs/heads/alias", "refs/heads/main"); git(repo, "symbolic-ref", "HEAD", "refs/heads/alias"); same(repo, false, "a branch that stands for another");
});

test("links are followed as Git follows them, and one inside the repository's own files is left to Git", (t) => {
  const { dir, repo, lane } = scene(t);
  symlinkSync(repo, join(dir, "link")); symlinkSync(join(repo, "src"), join(lane, "to-src"));
  same(join(dir, "link"), true, "a link to it"); same(join(dir, "link/src/deep"), true, "below a link"); same(join(lane, "to-src"), true, "a link into the other checkout");
  assert.equal(checkoutFiles(join(lane, "to-src"))!.top, repo);
  same(join(dir, "REPO"), process.platform === "darwin", "typed in other letters");
  writeFileSync(join(lane, ".git"), "gitdir: ../repo/.git/worktrees/lane\n"); same(lane, true, "a relative .git");
  writeFileSync(join(lane, ".git"), `gitdir: ${join(dir, "link")}/.git/worktrees/lane\n`); same(lane, false, "a .git that goes by a link");
  renameSync(join(repo, ".git"), join(dir, "real-git")); symlinkSync(join(dir, "real-git"), join(repo, ".git")); same(repo, false, ".git is a link");
  cpSync(join(dir, "real-git"), join(dir, "rånd"), { recursive: true }); mkdirSync(join(dir, "måne")); cpSync(join(dir, "real-git"), join(dir, "måne/.git"), { recursive: true });
  same(join(dir, "måne"), false, "letters the file system may write in two ways");
});

test("a folder or file without rights, and a GIT_ variable that steers Git, are left to Git", { skip: process.getuid?.() === 0 ? "root reads any file" : false }, (t) => {
  const { dir, repo, lane } = scene(t);
  for (const [path, mode] of [[".git/HEAD", 0o600], [".git/config", 0o600], [".git", 0o700], ["src", 0o700]] as const) {
    chmodSync(join(repo, path), 0); same(join(repo, "src/deep"), false, `${path} without rights`); chmodSync(join(repo, path), mode);
  }
  same(join(repo, "src/deep"), true, "rights given back");
  for (const env of [{ GIT_DIR: join(repo, ".git") }, { GIT_DIR: "/nonexistent" }, { GIT_WORK_TREE: dir }, { GIT_COMMON_DIR: join(repo, ".git") }, { GIT_CEILING_DIRECTORIES: dir }, { GIT_OBJECT_DIRECTORY: dir }, { GIT_CONFIG_COUNT: "0" }, { GIT_NAMESPACE: "x" }] as NodeJS.ProcessEnv[]) same(lane, false, JSON.stringify(env), env);
  same(lane, true, "one that only says how to edit", { GIT_EDITOR: "true", GIT_OPTIONAL_LOCKS: "0" });
});
