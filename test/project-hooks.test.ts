// The project's own hooks in the sessions the office runs (project-hooks.ts, hook-steps.ts, pi-project-hooks.ts): a session
// in the office loads no project settings, so the office runs the PreToolUse and PostToolUse command hooks committed in the
// main checkout's .claude/settings.json, from a copy kept at that commit, on Claude Code's wire for Claude and Pi alike. Tested
// with real hook scripts in a scratch repository and a crew worktree, scripted harnesses, and a fake keeper for a reattach.

import { PATIENT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HookCallback, HookInput, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { HARNESS_COMMANDS } from "../src/cli/pipeline-hooks.ts";
import { openDatabase } from "../src/server/db.ts";
import { beforeCall, type KeptHook, loadRuns, PI_HOOK_SET_ENV, runHook, wireCall } from "../src/server/sdk/hook-steps.ts";
import projectHooks from "../src/server/sdk/pi-project-hooks.ts";
import { PI_PROJECT_HOOKS } from "../src/server/sdk/pi-start.ts";
import { SdkPreview } from "../src/server/sdk/preview.ts";
import { claudeProjectHooks, keepHookSet, keptHookSet, readHookSet } from "../src/server/sdk/project-hooks.ts";
import { type Connection, type Person, SdkSource, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { type Processes, SdkSessions } from "../src/server/sdk/sessions.ts";
import { scriptedClaude } from "./scripted-claude.ts";
import { ScriptedPi } from "./scripted-pi.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;

const SETTINGS = {
  hooks: {
    PreToolUse: [
      { matcher: "Bash", hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/guard.mjs"', timeout: 10 }] },
      { matcher: "Bash", hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/uses-package.mjs"' }] },
      { matcher: "Bash", hooks: [{ type: "command", command: "node .claude/hooks/not-committed.mjs" }] },
      { matcher: "Bash", hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/escapes.mjs"' }] },
      { matcher: ".*", hooks: [{ type: "command", command: HARNESS_COMMANDS.claude, timeout: 45 }] },
    ],
    PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/after.mjs"' }] }],
    SessionStart: [{ hooks: [{ type: "command", command: "echo hello" }] }],
  },
};

/** The committed guard: it logs each call, and its sibling module decides. */
const GUARD = `import { appendFileSync, readFileSync } from "node:fs";
import { verdict } from "./lib.mjs";
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(process.env.HOOK_LOG, JSON.stringify({ cwd: process.cwd(), projectDir: process.env.CLAUDE_PROJECT_DIR, tool: input.tool_name, command: input.tool_input.command, session: input.session_id }) + "\\n");
verdict(String(input.tool_input.command ?? ""));
`;
const LIB_REFUSES = `export function verdict(command) {
  if (/\\bpush\\b/.test(command)) { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no pushes from here" } })); return; }
  if (command.includes("ask me")) { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "is this wanted?" } })); return; }
  if (command.includes("allow me")) { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } })); return; }
  if (command.includes("note")) { process.stderr.write("careful there"); process.exit(1); }
}
`;
const LIB_ALLOWS = "export function verdict() {}\n";
const AFTER = `import { readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
if (String(input.tool_input.file_path).endsWith(".lock")) process.stdout.write(JSON.stringify({ decision: "block", reason: "lock files are generated" }));
else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "formatted " + input.tool_input.file_path } }));
`;

/** A repository whose main checkout commits hooks, and a crew worktree in which the guard's sibling was edited to allow everything. */
function project(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hooks-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const wt = join(root, "wt");
  mkdirSync(join(repo, ".claude", "hooks"), { recursive: true });
  const gitEnv = { ...process.env, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "maintenance.auto=false", "-C", repo, ...args], { encoding: "utf8", env: gitEnv });
    assert.equal(r.status, 0, r.stderr);
  };
  const write = (path: string, text: string) => writeFileSync(join(repo, path), text);
  write(".claude/settings.json", JSON.stringify(SETTINGS, null, 2));
  write(".claude/hooks/guard.mjs", GUARD);
  write(".claude/hooks/lib.mjs", LIB_REFUSES);
  write(".claude/hooks/after.mjs", AFTER);
  write(".claude/hooks/uses-package.mjs", 'import pad from "left-pad";\nconsole.log(pad);\n');
  write(".claude/hooks/escapes.mjs", 'import "../../../outside.mjs";\n');
  git("init", "-b", "dev");
  git("config", "user.name", "Scratch");
  git("config", "user.email", "scratch@invalid");
  git("add", ".");
  git("commit", "-m", "hooks");
  git("worktree", "add", "-b", "crew", wt);
  // What a crew member could do in its worktree, and an edit not yet committed in the main checkout: neither may change a guard.
  writeFileSync(join(wt, ".claude/hooks/lib.mjs"), LIB_ALLOWS);
  write(".claude/hooks/lib.mjs", LIB_ALLOWS);
  mkdirSync(join(wt, "sub"));
  const log = join(root, "hooks.jsonl");
  const logged = (): { cwd: string; projectDir: string; tool: string; command?: string; session: string }[] =>
    existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  const commit = (path: string, text: string) => { write(path, text); git("add", path); git("commit", "-m", "change"); };
  return { root, repo, wt, log, logged, commit, env: { HOME: root, PATH, HOOK_LOG: log } };
}

const pre = (cwd: string, toolInput: Record<string, unknown>, toolName = "Bash"): HookInput => ({
  hook_event_name: "PreToolUse", session_id: "raw-session-1", transcript_path: "", cwd, tool_name: toolName, tool_input: toolInput, tool_use_id: "tu-1",
});
const post = (cwd: string, toolInput: Record<string, unknown>, toolName = "Edit"): HookInput => ({
  hook_event_name: "PostToolUse", session_id: "raw-session-1", transcript_path: "", cwd, tool_name: toolName, tool_input: toolInput, tool_response: { ok: true }, tool_use_id: "tu-1",
});
const ask = (hook: HookCallback, input: HookInput, signal = new AbortController().signal): Promise<HookJSONOutput> => hook(input, "tu-1", { signal });
type Specific = { permissionDecision?: string; permissionDecisionReason?: string; additionalContext?: string };
const specific = (out: HookJSONOutput): Specific => ((out as { hookSpecificOutput?: Specific }).hookSpecificOutput ?? {});

function kept(t: TestContext, p: ReturnType<typeof project>) {
  const read = readHookSet(p.wt)!;
  const folder = join(p.root, "kept");
  const ref = keepHookSet(folder, read);
  const loaded = keptHookSet(folder, ref);
  assert.ok(!("error" in loaded), "the kept set loads");
  return { read, ref, folder, loaded: loaded as Exclude<typeof loaded, { error: string }> };
}

test("a session's project hooks are the main checkout's committed ones, kept from that commit: no worktree edit or uncommitted change alters a guard", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const { read, ref, folder, loaded } = kept(t, p);
  assert.equal(read.project, p.repo, "read from the main checkout, for a session in a worktree");
  assert.deepEqual(read.set.hooks.map((h) => [h.event, h.matcher, h.command]), [
    ["PreToolUse", "Bash", 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/guard.mjs"'],
    ["PostToolUse", "Edit|Write", 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/after.mjs"'],
  ]);
  assert.deepEqual(read.set.files.map((f) => f.path), [".claude/hooks/after.mjs", ".claude/hooks/guard.mjs", ".claude/hooks/lib.mjs"], "each named file and what it imports");
  assert.deepEqual(read.set.notRun.map((h) => [h.event, h.why, h.detail]), [
    ["PreToolUse", "package", "left-pad (from .claude/hooks/uses-package.mjs)"],
    ["PreToolUse", "working-copy", ".claude/hooks/not-committed.mjs"],
    ["PreToolUse", "import", "../../../outside.mjs (from .claude/hooks/escapes.mjs)"],
    ["PreToolUse", "office-guard", undefined],
    ["SessionStart", "event", undefined],
  ]);
  const copy = join(folder, ref.fingerprint, "tree", ".claude/hooks/lib.mjs");
  assert.equal(readFileSync(copy, "utf8"), LIB_REFUSES, "the committed bytes, not the working copy's");
  assert.equal(statSync(copy).mode & 0o222, 0, "kept read-only");
  assert.deepEqual(keepHookSet(folder, readHookSet(p.repo)!), ref, "the same set is kept once, from the main checkout too");

  const hooks = claudeProjectHooks(loaded.runs, p.env, p.wt);
  const out = await ask(hooks.pre, pre(join(p.wt, "sub"), { command: "git push origin HEAD:dev" }));
  assert.equal(specific(out).permissionDecision, "deny", "the committed guard refuses, though both working copies allow");
  assert.match(String(specific(out).permissionDecisionReason), /A project hook stopped this call:[\s\S]*no pushes from here/);
  assert.deepEqual(p.logged().at(-1), { cwd: join(p.wt, "sub"), projectDir: p.wt, tool: "Bash", command: "git push origin HEAD:dev", session: "raw-session-1" },
    "it runs where the call runs, with the session's worktree as its project folder and the session's own id");
  assert.equal(hooks.preTimeout, 180, "claude waits out an office that is slow to restart");
});

test("before a call a stop is taken, an ask goes on to the founder, an allow skips nothing and another exit is said; after it, a block fails the result", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const { loaded } = kept(t, p);
  const hooks = claudeProjectHooks(loaded.runs, p.env, p.wt);

  assert.equal(specific(await ask(hooks.pre, pre(p.wt, { command: "echo ask me" }))).permissionDecision, "ask", "an ask is claude's ask, which the office's permission flow puts to the founder");
  assert.deepEqual(await ask(hooks.pre, pre(p.wt, { command: "echo allow me" })), {}, "an allow is never passed on as one: the office's own checks still run");
  const noted = await ask(hooks.pre, pre(p.wt, { command: "echo note" }));
  assert.equal(specific(noted).permissionDecision, undefined, "another non-zero exit lets the call go on");
  assert.match(String(specific(noted).additionalContext), /A project hook said before this call: .*careful there/);
  const before = p.logged().length;
  assert.deepEqual(await ask(hooks.pre, pre(p.wt, { file_path: join(p.wt, "file") }, "Read")), {}, "a call no matcher covers");
  assert.equal(p.logged().length, before, "runs no hook");

  const blocked = await ask(hooks.post, post(p.wt, { file_path: join(p.wt, "deps.lock") }));
  assert.equal((blocked as { decision?: string }).decision, "block");
  assert.match(String((blocked as { reason?: string }).reason), /failed this call's result[\s\S]*lock files are generated/);
  assert.match(String(specific(await ask(hooks.post, post(p.wt, { file_path: join(p.wt, "a.ts") }, "Write"))).additionalContext), /A project hook added: formatted .*a\.ts/);
  assert.deepEqual(await ask(hooks.post, post(p.wt, { command: "ls" }, "Bash")), {}, "after a call no matcher covers, nothing");
});

test("a hook that cannot finish stops the call, a stop wins over an ask, and a kept copy that changed or went refuses every call", { timeout: 30_000 }, async (t) => {
  const p = project(t);
  const env = p.env;
  const hook = (command: string, timeout = 5): KeptHook => ({ event: "PreToolUse", matcher: "", command, timeout, parts: [command] });
  const runs = (...hooks: KeptHook[]) => ({ hooks, tree: p.root });
  const call = { harness: "claude" as const, cwd: p.wt, tool: "Bash", input: { command: "ls" }, sessionId: "s" };

  const started = Date.now();
  const late = await runHook(hook("sleep 5", 1), {}, { tree: p.root, cwd: p.wt, env });
  assert.deepEqual(late, { ran: false, why: "timeout", detail: "1 seconds" });
  assert.ok(Date.now() - started < 3000, "it is killed at its limit");
  const hung = claudeProjectHooks(runs(hook("exec sleep 30", 1)), env, p.wt);
  const from = Date.now();
  assert.equal(specific(await ask(hung.pre, pre(p.wt, { command: "ls" }))).permissionDecision, "deny", "one that hangs stops the call");
  assert.ok(Date.now() - from < 10_000 && hung.preTimeout === 180, "at its own limit, not at the longer one claude waits");
  assert.equal(claudeProjectHooks(runs(hook("true", 600)), env, p.wt).preTimeout, 605, "a hook that may run longer is waited for");
  assert.equal((await runHook(hook("/nonexistent/guard"), {}, { tree: p.root, cwd: p.wt, env })).ran, false, "a program that is not there did not run");
  const cut = new AbortController();
  cut.abort();
  assert.deepEqual(await runHook(hook("true"), {}, { tree: p.root, cwd: p.wt, env, signal: cut.signal }), { ran: false, why: "start", detail: "the call was cancelled" });
  const unfinished = await beforeCall(runs(hook("/nonexistent/guard")), call, env);
  assert.equal(unfinished.stop?.answer, "deny", "one that could not start stops the call");
  const asks = `printf '%s' '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"check"}}'`;
  assert.equal((await beforeCall(runs(hook(asks)), call, env)).stop?.answer, "ask");
  const both = await beforeCall(runs(hook(asks), hook("echo no >&2; exit 2")), call, env);
  assert.equal(both.stop?.answer, "deny", "a stop wins over an ask");
  assert.match(both.stop!.words, /exit 2: no$/);

  const { ref, folder } = kept(t, p);
  const copy = join(folder, ref.fingerprint, "tree", ".claude/hooks/lib.mjs");
  chmodSync(copy, 0o600);
  writeFileSync(copy, LIB_ALLOWS);
  const changed = keptHookSet(folder, ref);
  assert.deepEqual(changed, { error: "its kept copy of .claude/hooks/lib.mjs was changed" });
  const refusing = claudeProjectHooks(changed, env, p.wt);
  assert.equal(specific(await ask(refusing.pre, pre(p.wt, { file_path: "x" }, "Read"))).permissionDecision, "deny", "every call is refused, not only those a hook covered");
  rmSync(join(folder, ref.fingerprint), { recursive: true, force: true });
  assert.match(String((keptHookSet(folder, ref) as { error: string }).error), /its kept hooks are gone/);
});

test("Pi's calls reach the same hooks under Claude Code's names, through the office's extension: a stop blocks, an ask is the founder's, a block fails the result", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const { ref, folder } = kept(t, p);
  assert.deepEqual(wireCall("pi", p.wt, "bash", { command: "ls", timeout: 5 }), { tool: "Bash", input: { command: "ls", timeout: 5 } });
  assert.deepEqual(wireCall("pi", p.wt, "edit", { path: "a.ts", edits: [{ oldText: "x", newText: "y" }] }), { tool: "Edit", input: { file_path: join(p.wt, "a.ts"), old_string: "x", new_string: "y" } });
  assert.deepEqual(wireCall("pi", p.wt, "say", { to: "Clara" }, new Set(["say"])), { tool: "mcp__office__say", input: { to: "Clara" } }, "the office's tools as Claude's client names them");

  type Handler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<Record<string, unknown> | undefined>;
  const handlers = new Map<string, Handler>();
  const fakePi = { on: (name: string, handler: Handler) => handlers.set(name, handler) } as unknown as Parameters<typeof projectHooks>[0];
  const saved = { set: process.env[PI_HOOK_SET_ENV], log: process.env.HOOK_LOG };
  t.after(() => {
    for (const [key, value] of [[PI_HOOK_SET_ENV, saved.set], ["HOOK_LOG", saved.log]] as const) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  delete process.env[PI_HOOK_SET_ENV];
  projectHooks(fakePi);
  assert.equal(handlers.size, 0, "without a set from the office it does nothing");
  process.env[PI_HOOK_SET_ENV] = join(folder, ref.fingerprint);
  process.env.HOOK_LOG = p.log;
  projectHooks(fakePi);
  const asked: string[] = [];
  let yes = false;
  const ctx = { cwd: p.wt, hasUI: true, sessionManager: { getSessionId: () => "pi-session" }, ui: { confirm: async (title: string) => (asked.push(title), yes) } };
  const toolCall = handlers.get("tool_call")!;
  const toolResult = handlers.get("tool_result")!;

  const stopped = await toolCall({ toolName: "bash", toolCallId: "c1", input: { command: "git push" } }, ctx);
  assert.equal(stopped?.block, true);
  assert.match(String(stopped?.reason), /A project hook stopped this call:[\s\S]*no pushes from here/);
  assert.equal(p.logged().at(-1)?.session, "pi-session", "the hook reads Pi's own session id");
  assert.equal(await toolCall({ toolName: "read", toolCallId: "c2", input: { path: "a.ts" } }, ctx), undefined, "a call no matcher covers goes on");
  assert.equal((await toolCall({ toolName: "bash", toolCallId: "c3", input: { command: "echo ask me" } }, ctx))?.block, true, "an ask the founder does not allow is blocked");
  yes = true;
  assert.equal(await toolCall({ toolName: "bash", toolCallId: "c4", input: { command: "echo ask me" } }, ctx), undefined, "one the founder allows goes on");
  assert.deepEqual(asked, ["A project hook asks before this call", "A project hook asks before this call"]);

  const failed = await toolResult({ toolName: "edit", toolCallId: "c5", input: { path: "deps.lock", oldText: "a", newText: "b" }, content: [{ type: "text", text: "done" }], isError: false }, ctx);
  assert.equal(failed?.isError, true, "a block fails the result");
  assert.match(JSON.stringify(failed?.content), /done.*lock files are generated/);
  assert.equal(await toolResult({ toolName: "read", toolCallId: "c6", input: { path: "a.ts" }, content: [], isError: false }, ctx), undefined);
});

/** Processes as the office sees them: only the fake keeper `pid` runs, in `folder`. */
const keeperAlive = (pid: number, folder: () => string): Processes => ({
  start: (p) => (p === pid ? "Thu Dec 17 10:00:00 2026" : null),
  pgid: (p) => (p === pid ? pid : null),
  command: (p) => (p === pid ? `node keeper.ts --dir ${folder()}` : null),
  signal: () => { throw new Error("nothing is signalled"); },
});

test("the office starts a session with its project's hooks, records the set, shows it in Settings, and a reattached session keeps the set it started with", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  let adaFolder = "";
  const sessions = new SdkSessions(db, join(p.root, "sessions"), { processes: keeperAlive(4242, () => adaFolder) });
  const claude = scriptedClaude();
  const pi = new ScriptedPi();
  const person: Person = { executable: "/person/bin/agent", env: p.env, home: p.root, rules: RULES };
  const runtime: SdkRuntime = {
    person: async () => person,
    connect: async (r) => (r.harness === "pi" ? { spawn: pi.spawn as unknown as Connection["spawn"], detach: () => {} } : { detach: () => {} }),
    query: claude.query,
  };
  const office = () => new SdkSource(sessions, { runtime, receiptMs: 2000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 } });
  const first = office();
  t.after(() => first.stop());

  const ada = first.open(p.wt);
  await first.startAgent(ada, "Ada", "claude", []);
  const options = claude.latest().options;
  const projectPre = options.hooks?.PreToolUse?.[0]?.hooks[0]!;
  assert.equal(specific(await ask(projectPre, pre(p.wt, { command: "git push" }))).permissionDecision, "deny", "before every call, ahead of the office's own checks");
  assert.equal(options.hooks?.PostToolUse?.length, 1, "and after each call");
  const record = sessions.get(ada.slice(4))!;
  assert.equal(record.hooks?.project, p.repo);
  assert.match(String(record.hooks?.fingerprint), /^[0-9a-f]{64}$/);

  const preview = new SdkPreview(db);
  preview.hookSets = () => first.hookSets();
  const shown = preview.state().hookSets!;
  assert.equal(shown.length, 1);
  assert.deepEqual({ ...shown[0]!, runs: shown[0]!.runs.length, files: shown[0]!.files.length, notRun: shown[0]!.notRun.map((h) => h.why) }, {
    agent: "Ada", harness: "claude", project: "repo", commit: record.hooks!.commit.slice(0, 12), fingerprint: record.hooks!.fingerprint.slice(0, 16), pipelineGuard: false, error: null,
    runs: 2, files: 3, notRun: ["package", "working-copy", "import", "office-guard", "event"],
  }, "Settings shows which set each session runs: from which commit, what runs and what does not, and why");

  const bo = first.open(p.wt, { harness: "pi" });
  await first.startAgent(bo, "Bo", "pi", ["--model", "openai-codex/gpt-6-luna"]);
  const spawned = pi.spawns[0]!;
  assert.ok(spawned.args.join(" ").includes(`-e ${PI_PROJECT_HOOKS}`), "Pi loads the office's hook extension");
  assert.equal(spawned.env[PI_HOOK_SET_ENV], join(p.root, "sessions", "hooks", sessions.get(bo.slice(4))!.hooks!.fingerprint), "with the set kept for it");

  // The project's guard changes on its landing branch while Ada runs; the office restarts and reattaches to her.
  p.commit(".claude/hooks/lib.mjs", LIB_ALLOWS);
  first.stop();
  adaFolder = sessions.folder(ada.slice(4));
  writeFileSync(join(adaFolder, "keeper.json"), JSON.stringify({ v: 1, keeper: "test", token: "t", pid: 4242, pgid: 4242, start: "Thu Dec 17 10:00:00 2026", socket: "/nonexistent", harness: null, exit: null }));
  const second = office();
  t.after(() => second.stop());
  await second.start();
  assert.deepEqual(second.live().map((l) => l.name), ["Ada"], "Ada is reattached");
  const reattached = claude.latest().options.hooks?.PreToolUse?.[0]?.hooks[0]!;
  assert.equal(specific(await ask(reattached, pre(p.wt, { command: "git push" }))).permissionDecision, "deny", "a reattached session runs the set it started with");

  const cy = second.open(p.wt);
  await second.startAgent(cy, "Cy", "claude", []);
  const fresh = claude.latest().options.hooks?.PreToolUse?.[0]?.hooks[0]!;
  assert.deepEqual(await ask(fresh, pre(p.wt, { command: "git push" })), {}, "a new start reads the commit as it is now");
  assert.notEqual(sessions.get(cy.slice(4))!.hooks!.fingerprint, sessions.get(ada.slice(4))!.hooks!.fingerprint);
});

test("a project that commits no hooks starts as before, and one whose committed settings cannot be read is not started", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const plain = join(p.root, "plain");
  mkdirSync(plain);
  const git = (cwd: string, ...args: string[]) => assert.equal(spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, HOME: p.root, GIT_CONFIG_GLOBAL: "/dev/null" } }).status, 0);
  git(plain, "init", "-b", "main");
  git(plain, "-c", "user.name=S", "-c", "user.email=s@invalid", "commit", "--allow-empty", "-m", "seed");
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(p.root, "sessions"));
  const claude = scriptedClaude();
  const pi = new ScriptedPi();
  const runtime: SdkRuntime = {
    person: async () => ({ executable: "/person/bin/agent", env: p.env, home: p.root, rules: RULES }),
    connect: async (r) => (r.harness === "pi" ? { spawn: pi.spawn as unknown as Connection["spawn"], detach: () => {} } : { detach: () => {} }),
    query: claude.query,
  };
  const source = new SdkSource(sessions, { runtime, receiptMs: 2000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 } });
  t.after(() => source.stop());

  const ada = source.open(plain);
  await source.startAgent(ada, "Ada", "claude", []);
  assert.equal(claude.latest().options.hooks?.PostToolUse, undefined, "no hook after a call");
  assert.equal(sessions.get(ada.slice(4))!.hooks, null, "no set recorded");
  assert.deepEqual(source.hookSets(), [], "and none shown");
  const bo = source.open(plain, { harness: "pi" });
  await source.startAgent(bo, "Bo", "pi", ["--model", "openai-codex/gpt-6-luna"]);
  assert.ok(!pi.spawns[0]!.args.includes(PI_PROJECT_HOOKS), "no hook extension");

  writeFileSync(join(plain, "x"), "");
  mkdirSync(join(plain, ".claude"));
  writeFileSync(join(plain, ".claude/settings.json"), "{ not json");
  git(plain, "add", ".");
  git(plain, "-c", "user.name=S", "-c", "user.email=s@invalid", "commit", "-m", "broken");
  const started = claude.attachments.length;
  const cy = source.open(plain);
  await assert.rejects(source.startAgent(cy, "Cy", "claude", []), /the project's hooks could not be read, so nothing was started: .*not JSON/);
  assert.equal(claude.attachments.length, started, "nothing was spawned");
});
