import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { guardPrePush, guardTool, installHooks, type HookConfig } from "../src/cli/pipeline-hooks.ts";
import { tempDir } from "./helpers.ts";

// Harness commands are run here with this process's environment; a surrounding Claude session's project is not theirs.
delete process.env.CLAUDE_PROJECT_DIR;

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
const OFFICE = ["/nonexistent/office"]; // Autonomous mode never asks the office; a call would fail the guard.

/** A repository on `feature`, one commit ahead of `main`, with a bare origin holding main. */
function repo(root: string, name: string) {
  const dir = join(root, name); mkdirSync(dir);
  const run = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "maintenance.auto=false", "-c", "gc.auto=0", "-C", dir, ...args], { encoding: "utf8", env: { ...GIT_ENV, HOME: root } });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`); return r.stdout.trim();
  };
  run("init", "-q", "-b", "main"); run("config", "user.name", "Scratch"); run("config", "user.email", "scratch@invalid");
  writeFileSync(join(dir, "file"), "one"); run("add", "file"); run("commit", "-qm", "seed");
  const origin = join(root, `${name}.git`);
  assert.equal(spawnSync("git", ["init", "-q", "--bare", origin], { env: GIT_ENV }).status, 0);
  run("remote", "add", "origin", origin); run("push", "-q", "origin", "main");
  run("checkout", "-qb", "feature"); writeFileSync(join(dir, "file"), "two"); run("commit", "-qam", "ahead");
  return { dir, git: run, origin };
}
/** The FysikLab shape: a session's project with autonomous hooks, an asset repository beside it with none, and another repository. */
function offices(t: TestContext) {
  const root = tempDir(t, "main-exempt");
  return { root, project: repo(root, "project"), assets: repo(root, "assets"), other: repo(root, "other") };
}
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const configOf = (dir: string): HookConfig => JSON.parse(readFileSync(join(dir, ".review-inbox-pipeline/config.json"), "utf8"));
/** The committed Claude entrypoint of the project, as its PreToolUse hook runs it: the real path an agent's command takes. */
function claudeHook(project: string, command: string): string | null {
  const r = spawnSync(process.execPath, [join(project, ".claude/hooks/review-inbox-pipeline.mjs"), "claude"], { cwd: project, input: JSON.stringify({ tool_input: { command } }), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).hookSpecificOutput?.permissionDecisionReason ?? null;
}

test("an exempted repository takes plain fast-forward pushes and merges to main from another project's guarded session", (t) => {
  const s = offices(t);
  installHooks(s.project.dir, { deliveryMode: "autonomous", inboxCommand: OFFICE, allowMainPush: [s.assets.dir] });
  const config = configOf(s.project.dir);
  assert.deepEqual(config.mainPushRepos, [s.assets.dir]);
  s.assets.git("checkout", "-q", "main");
  const allowed = [`cd ${s.assets.dir} && git push origin main`, `git -C ${s.assets.dir} push origin main`, `git -C ${s.assets.dir} push origin HEAD:refs/heads/main`,
    `git -C ${s.assets.dir} push`, `cd ${s.assets.dir} && git merge feature`, `cd ${s.assets.dir} && git checkout main && git merge --ff-only feature`];
  for (const command of allowed) {
    assert.equal(guardTool(config, { tool_input: { command } }, s.project.dir, "claude"), null, command);
    assert.equal(claudeHook(s.project.dir, command), null, command);
  }
  // A subfolder or a linked worktree of the exempted repository is that repository.
  mkdirSync(join(s.assets.dir, "heart"));
  const worktree = join(s.root, "assets-wt"); s.assets.git("worktree", "add", "-q", "-b", "wt", worktree, "feature");
  assert.equal(guardTool(config, { tool_input: { command: `cd ${join(s.assets.dir, "heart")} && git push origin HEAD:main` } }, s.project.dir, "claude"), null);
  assert.equal(guardTool(config, { tool_input: { command: `git -C ${worktree} push origin HEAD:main` } }, s.project.dir, "claude"), null);

  const refused = [`git -C ${s.assets.dir} push --force origin main`, `git -C ${s.assets.dir} push -f origin main`, `git -C ${s.assets.dir} push --force-with-lease origin main`,
    `git -C ${s.assets.dir} push origin +main`, `git -C ${s.assets.dir} push origin :main`, `git -C ${s.assets.dir} push --delete origin main`,
    `git -C ${s.assets.dir} push --no-verify origin main`, `cd ${s.assets.dir} && git merge --no-ff feature`, `cd ${s.assets.dir} && gh pr merge 1`,
    `git -C ${s.assets.dir} -c core.hooksPath=/dev/null push origin main`];
  for (const command of refused) {
    assert.match(guardTool(config, { tool_input: { command } }, s.project.dir, "claude") ?? "", /Protected delivery blocked/, command);
    assert.match(claudeHook(s.project.dir, command) ?? "", /Protected delivery blocked/, command);
  }
  // Every other repository, the project itself included, keeps the refusal.
  s.other.git("checkout", "-q", "main");
  for (const command of [`git -C ${s.other.dir} push origin main`, `git -C ${s.other.dir} push origin HEAD:master`, `cd ${s.other.dir} && git merge feature`,
    `git -C ${s.project.dir} push origin HEAD:main`, "git push origin HEAD:master"]) {
    assert.match(guardTool(config, { tool_input: { command } }, s.project.dir, "claude") ?? "", /main\/master remain forbidden in autonomous mode/, command);
    assert.match(claudeHook(s.project.dir, command) ?? "", /main\/master remain forbidden in autonomous mode/, command);
  }
  // A protected ref other than main/master is not what the exemption is about: dev in the asset repo stays an ordinary shared ref.
  assert.equal(guardTool(config, { tool_input: { command: `git -C ${s.assets.dir} push origin HEAD:dev` } }, s.project.dir, "claude"), null);
  assert.match(guardTool(config, { tool_input: { command: `git -C ${s.assets.dir} push --force origin HEAD:dev` } }, s.project.dir, "claude") ?? "", /force/);
});

test("without the opt-in nothing changes: the default install exempts no repository and its config has no exemption", (t) => {
  const s = offices(t);
  installHooks(s.project.dir, { deliveryMode: "autonomous", inboxCommand: OFFICE });
  const before = readFileSync(join(s.project.dir, ".review-inbox-pipeline/config.json"), "utf8");
  assert.equal("mainPushRepos" in JSON.parse(before), false);
  s.assets.git("checkout", "-q", "main");
  for (const command of [`git -C ${s.assets.dir} push origin main`, `cd ${s.assets.dir} && git merge feature`]) {
    assert.match(claudeHook(s.project.dir, command) ?? "", /main\/master remain forbidden in autonomous mode/, command);
  }
  installHooks(s.project.dir, { inboxCommand: OFFICE });
  assert.equal(readFileSync(join(s.project.dir, ".review-inbox-pipeline/config.json"), "utf8"), before, "a reinstall leaves the policy byte for byte");
  // An exemption another tool wrote by hand into an office-mode config, or a malformed one, exempts nothing.
  const config = configOf(s.project.dir);
  for (const mainPushRepos of [["assets"], [42], s.assets.dir]) {
    const odd = { ...config, mainPushRepos } as unknown as HookConfig;
    assert.match(guardTool(odd, { tool_input: { command: `git -C ${s.assets.dir} push origin main` } }, s.project.dir, "claude") ?? "", /remain forbidden/, JSON.stringify(mainPushRepos));
  }
  const office = { ...config, deliveryMode: "office", mainPushRepos: [s.assets.dir] } as HookConfig;
  const result = guardTool(office, { tool_input: { command: `git -C ${s.assets.dir} push origin main` } }, s.project.dir, "claude");
  assert.match(result ?? "", /office/i, "office mode still asks the office gate (here unavailable), exemption or not");
});

test("the opt-in is explicit, autonomous only, kept on reinstall and taken back by name", (t) => {
  const s = offices(t);
  const path = join(s.project.dir, ".review-inbox-pipeline/config.json");
  installHooks(s.project.dir, { inboxCommand: OFFICE });
  const office = readFileSync(path, "utf8");
  assert.throws(() => installHooks(s.project.dir, { inboxCommand: OFFICE, allowMainPush: [s.assets.dir] }), /needs --delivery-mode autonomous/);
  assert.throws(() => installHooks(s.project.dir, { deliveryMode: "autonomous", inboxCommand: OFFICE, allowMainPush: [join(s.root, "missing")] }), /does not exist/);
  mkdirSync(join(s.assets.dir, "heart"));
  assert.throws(() => installHooks(s.project.dir, { deliveryMode: "autonomous", inboxCommand: OFFICE, allowMainPush: [join(s.assets.dir, "heart")] }), /by its main checkout/);
  assert.equal(readFileSync(path, "utf8"), office, "a refused opt-in writes nothing");

  installHooks(s.project.dir, { deliveryMode: "autonomous", inboxCommand: OFFICE, allowMainPush: [s.assets.dir, s.assets.dir] });
  assert.deepEqual(configOf(s.project.dir).mainPushRepos, [s.assets.dir]);
  installHooks(s.project.dir, { inboxCommand: OFFICE });
  assert.deepEqual(configOf(s.project.dir).mainPushRepos, [s.assets.dir], "reinstall keeps it");
  const manifest = JSON.parse(readFileSync(join(s.project.dir, ".review-inbox-pipeline/manifest.json"), "utf8"));
  assert.deepEqual(manifest.policy.mainPushRepos, [s.assets.dir], "the manifest keeps it too, so a lost config is repaired with it");
  installHooks(s.project.dir, { inboxCommand: OFFICE, disallowMainPush: [s.assets.dir] });
  assert.equal("mainPushRepos" in configOf(s.project.dir), false);
  s.assets.git("checkout", "-q", "main");
  assert.match(claudeHook(s.project.dir, `git -C ${s.assets.dir} push origin main`) ?? "", /remain forbidden/);
  // Committed entrypoints never carry the exemption: it names this machine's paths.
  installHooks(s.project.dir, { deliveryMode: "autonomous", inboxCommand: OFFICE, allowMainPush: [s.assets.dir] });
  for (const file of [".claude/hooks/review-inbox-pipeline.mjs", ".pi/extensions/review-inbox-pipeline.ts", ".claude/hooks/review-inbox-pipeline.sh", ".claude/settings.json", ".codex/hooks.json"]) {
    assert.equal(readFileSync(join(s.project.dir, file), "utf8").includes(s.assets.dir), false, file);
  }
});

test("the Git pre-push backstop honours the exemption in a repository that exempts itself, and still refuses force and deletion", (t) => {
  const s = offices(t);
  installHooks(s.assets.dir, { deliveryMode: "autonomous", inboxCommand: OFFICE, allowMainPush: [s.assets.dir] });
  const tip = s.assets.git("rev-parse", "HEAD");
  const push = (...args: string[]) => spawnSync("git", ["-C", s.assets.dir, "push", ...args], { encoding: "utf8", env: { ...GIT_ENV, HOME: s.root } });
  const ok = push("origin", "HEAD:main");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(spawnSync("git", ["--git-dir", s.assets.origin, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim(), tip);
  s.assets.git("checkout", "-q", "-b", "sideways", "HEAD~1"); writeFileSync(join(s.assets.dir, "file"), "sideways"); s.assets.git("commit", "-qam", "sideways");
  for (const args of [["--force", "origin", "HEAD:main"], ["origin", ":main"]]) {
    const r = push(...args);
    assert.notEqual(r.status, 0, args.join(" ")); assert.match(r.stderr, /Protected delivery blocked/, args.join(" "));
  }
  assert.equal(spawnSync("git", ["--git-dir", s.assets.origin, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim(), tip, "main kept its tip");
  // The same hook config refuses main/master of any other repository it is asked about.
  const config = configOf(s.assets.dir);
  assert.match(guardPrePush(config, `refs/heads/feature ${tip} refs/heads/main ${"0".repeat(40)}\n`, s.other.dir) ?? "", /remain forbidden/);
  assert.equal(guardPrePush(config, `refs/heads/feature ${tip} refs/heads/main ${"0".repeat(40)}\n`, s.assets.dir), null);
});

test("install-hooks --status names an exempted repository, and the default says main is refused everywhere", (t) => {
  const s = offices(t);
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [resolve("bin/inbox"), "pipeline", "install-hooks", ...args], {
      encoding: "utf8", env: { ...process.env, HOME: s.root, INBOX_DATA_DIR: join(s.root, "office-data"), INBOX_URL: "http://127.0.0.1:1", HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    });
    assert.equal(r.status, 0, r.stderr); return r.stdout;
  };
  assert.match(cli(s.project.dir, "--status"), /not installed/);
  installHooks(s.project.dir, { deliveryMode: "autonomous", inboxCommand: OFFICE });
  assert.match(cli(s.project.dir, "--status"), /Delivery mode: autonomous\nMain\/master: pushes and merges refused in every repository/);
  const dry = cli(s.project.dir, "--allow-main-push", s.assets.dir, "--dry-run");
  assert.match(dry, new RegExp(`fast-forward pushes and merges allowed in ${literal(s.assets.dir)}`));
  assert.equal("mainPushRepos" in configOf(s.project.dir), false, "a dry run writes nothing");
  cli(s.project.dir, "--allow-main-push", s.assets.dir);
  const status = cli(s.project.dir, "--status");
  assert.match(status, new RegExp(`Main/master: fast-forward pushes and merges allowed in ${literal(s.assets.dir)} .*refused in every other repository`));
  const worktree = join(s.root, "project-wt"); s.project.git("worktree", "add", "-q", "-b", "wt", worktree, "feature");
  assert.equal(cli(worktree, "--status"), status, "a worktree reports its main checkout's install");
});
