// The office's own pipeline guard in the sessions it runs (pipeline-guard.ts): a session in the office loads no project
// settings and no project extensions, so the host runs the guard the installer generated, from the main checkout, as a
// terminal there would: Claude's launcher from the session's PreToolUse callback, Pi's extension by name. Tested against
// the real generated guard (installHooks) with a fake office gate, in a crew worktree that does not have the guard's files.

import { PATIENT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HookCallback, HookInput, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { installHooks } from "../src/cli/pipeline-hooks.ts";
import { openDatabase } from "../src/server/db.ts";
import { claudeOptions, GUARD_HOOK_TIMEOUT_SECONDS } from "../src/server/sdk/claude-options.ts";
import { claudeGuard, PIPELINE_GUARD_MARK, pipelineGuard } from "../src/server/sdk/pipeline-guard.ts";
import { OFFICE_PI_EXTENSION } from "../src/server/sdk/pi-start.ts";
import { type Connection, type Person, SdkSource, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { scriptedClaude } from "./scripted-claude.ts";
import { ScriptedPi } from "./scripted-pi.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const LAUNCHER = ".claude/hooks/review-inbox-pipeline.sh";
const PI_EXTENSION = ".pi/extensions/review-inbox-pipeline.ts";

/** A project with the guard installed in its main checkout, its gate a fake that records each call, and a crew worktree made before the install. */
function project(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "guard-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const wt = join(root, "wt");
  mkdirSync(repo);
  const gitEnv = { ...process.env, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "maintenance.auto=false", "-C", repo, ...args], { encoding: "utf8", env: gitEnv });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-b", "feature");
  git("config", "user.name", "Scratch");
  git("config", "user.email", "scratch@invalid");
  writeFileSync(join(repo, "file"), "one");
  git("add", "file");
  git("commit", "-m", "seed");
  git("branch", "dev");
  git("worktree", "add", "-b", "crew", wt);
  const calls = join(root, "calls.jsonl");
  const gate = join(root, "fake-gate.mjs");
  writeFileSync(gate, `import {appendFileSync} from 'node:fs'; appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: process.argv.slice(2), url: process.env.INBOX_URL }) + '\\n'); process.exit(Number(process.env.SCRATCH_GATE_EXIT || 0));`);
  installHooks(repo, { inboxCommand: [process.execPath, gate], node: process.execPath, warn: () => {} });
  const readCalls = (): { args: string[]; url?: string }[] => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map((s) => JSON.parse(s)) : []);
  const env = (gateExit: number) => ({ HOME: root, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, INBOX_URL: "http://127.0.0.1:59999", SCRATCH_GATE_EXIT: String(gateExit) });
  return { root, repo, wt, readCalls, env };
}

const call = (cwd: string, toolInput: Record<string, unknown>, toolName = "Bash"): HookInput => ({
  hook_event_name: "PreToolUse",
  session_id: "raw-session-1",
  transcript_path: "",
  cwd,
  tool_name: toolName,
  tool_input: toolInput,
  tool_use_id: "tu-1",
});

const ask = (hook: HookCallback, input: HookInput, signal = new AbortController().signal): Promise<HookJSONOutput> => hook(input, "tu-1", { signal });
const refusal = (out: HookJSONOutput): string | null => {
  const d = (out as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;
  return d?.permissionDecision === "deny" ? (d.permissionDecisionReason ?? "") : null;
};

test("a session in the office runs the project's own guard from the main checkout: a delivery the gate refuses is refused, under the session's own id and this office's address", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const guard = pipelineGuard(p.wt);
  assert.deepEqual(guard, { claude: join(p.repo, LAUNCHER), pi: join(p.repo, PI_EXTENSION) }, "the main checkout's copy");
  assert.ok(!existsSync(join(p.wt, LAUNCHER)), "the worktree has no copy of its own to run");

  const refused = await ask(claudeGuard(guard.claude!, p.env(1)), call(p.wt, { command: "git push origin HEAD:dev" }));
  assert.match(refusal(refused) ?? "", /refused by the office pipeline gate/);
  const asked = p.readCalls().at(-1)!;
  assert.deepEqual(asked.args.slice(asked.args.indexOf("--harness"), asked.args.indexOf("--harness") + 4), ["--harness", "claude", "--session", "raw-session-1"], "the caller is the session, which the office resolves to its handle");
  assert.equal(asked.url, "http://127.0.0.1:59999", "the gate is this office's");

  assert.deepEqual(await ask(claudeGuard(guard.claude!, p.env(0)), call(p.wt, { command: "git push origin HEAD:dev" })), {}, "an approved delivery is left to the session's other checks");
  const before = p.readCalls().length;
  assert.deepEqual(await ask(claudeGuard(guard.claude!, p.env(1)), call(p.wt, { command: "npm test && git commit -m local" })), {}, "work that delivers nothing goes on");
  assert.deepEqual(await ask(claudeGuard(guard.claude!, p.env(1)), call(p.wt, { file_path: join(p.wt, "file") }, "Read")), {}, "a call without a command is not delivery");
  assert.equal(p.readCalls().length, before, "neither asked the gate");
});

test("a guard that cannot answer refuses the call; one that allows is not taken as an allow; a file not the office's is never found", { timeout: PATIENT_MS }, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "guard-fake-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const launcher = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n# ${PIPELINE_GUARD_MARK}\ncat >/dev/null\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const env = { PATH: "/usr/bin:/bin" };
  const push = call(dir, { command: "git push origin HEAD:main" });
  assert.match(refusal(await ask(claudeGuard(launcher("exit.sh", "echo boom >&2; exit 3"), env), push)) ?? "", /did not answer \(it exited 3: boom\)/);
  assert.match(refusal(await ask(claudeGuard(launcher("text.sh", "echo not json"), env), push)) ?? "", /not JSON/);
  const started = Date.now();
  assert.match(refusal(await ask(claudeGuard(launcher("slow.sh", "sleep 5; echo '{}'"), env, 200), push)) ?? "", /no answer in 0 s/);
  assert.ok(Date.now() - started < 3000, "stopped, not waited out");
  const cut = new AbortController();
  cut.abort();
  assert.match(refusal(await ask(claudeGuard(launcher("cut.sh", "echo '{}'"), env), push, cut.signal)) ?? "", /cut/);
  const allow = launcher("allow.sh", `echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'`);
  assert.deepEqual(await ask(claudeGuard(allow, env), push), {}, "the session's own checks still run");
  const runs = join(dir, "runs");
  const counted = claudeGuard(launcher("count.sh", `echo run >> '${runs}'; echo '{}'`), env);
  await ask(counted, call(dir, { file_path: "/etc/hosts" }, "Read"));
  assert.ok(!existsSync(runs), "a call without a command starts no process");
  await ask(counted, call(dir, { cmd: ["git", "push"] }, "exec"));
  assert.equal(readFileSync(runs, "utf8"), "run\n", "a command given as words is asked about");

  assert.deepEqual(pipelineGuard(dir), { claude: null, pi: null }, "outside a git checkout, none");
  const repo = join(dir, "repo");
  mkdirSync(join(repo, ".claude/hooks"), { recursive: true });
  const env0 = { ...process.env, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  for (const args of [["init", "-q"], ["-c", "user.name=S", "-c", "user.email=s@invalid", "commit", "-q", "--allow-empty", "-m", "seed"]]) {
    assert.equal(spawnSync("git", ["-C", repo, ...args], { env: env0 }).status, 0);
  }
  writeFileSync(join(repo, LAUNCHER), "#!/bin/sh\necho '{}'\n");
  assert.deepEqual(pipelineGuard(repo), { claude: null, pi: null }, "a launcher the installer did not write is not run");
  writeFileSync(join(repo, LAUNCHER), `#!/bin/sh\n# ${PIPELINE_GUARD_MARK}\necho '{}'\n`);
  assert.equal(pipelineGuard(repo).claude, join(repo, LAUNCHER), "the same place with the installer's mark is");
});

test("a guard that hangs while the office is there is ended at its own 45 s, however long claude would wait", { timeout: 30_000 }, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "guard-hung-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const launcher = join(dir, "hung.sh");
  const pidFile = join(dir, "pid");
  writeFileSync(launcher, `#!/bin/sh\n# ${PIPELINE_GUARD_MARK}\necho $$ > '${pidFile}.new'; mv '${pidFile}.new' '${pidFile}'\nexec sleep 120\n`);
  const running = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const wait = async (ok: () => boolean) => { while (!ok()) await new Promise((r) => setImmediate(r)); };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answer: HookJSONOutput | null = null;
  void ask(claudeGuard(launcher, { PATH: "/usr/bin:/bin" }), call(dir, { command: "git push origin HEAD:main" })).then((out) => (answer = out));
  await wait(() => existsSync(pidFile));
  const pid = Number(readFileSync(pidFile, "utf8"));
  t.mock.timers.tick(44_999);
  await new Promise((r) => setImmediate(r));
  assert.equal(answer, null);
  assert.ok(running(pid));
  t.mock.timers.tick(1);
  await wait(() => answer !== null);
  assert.match(refusal(answer!) ?? "", /no answer in 45 s/);
  await wait(() => !running(pid));
});

test("claude registers the guard on every call ahead of the session's own hooks, failing closed", () => {
  const guard = (async () => ({})) as HookCallback;
  const gate = (async () => ({})) as HookCallback;
  const spec = {
    shape: { seat: "crew" as const, systemPrompt: { preset: "claude_code" as const, append: "" } },
    cwd: "/w",
    executable: "/bin/claude",
    env: {},
    rules: RULES,
    instructions: null,
    session: { id: "s-1" },
  };
  const options = claudeOptions({ ...spec, guard }, { canUseTool: async () => ({ behavior: "allow" as const }), gate });
  const [first, second] = options.hooks?.PreToolUse ?? [];
  assert.deepEqual(first, { hooks: [guard], timeout: GUARD_HOOK_TIMEOUT_SECONDS, onFailure: "block" });
  assert.equal(GUARD_HOOK_TIMEOUT_SECONDS, 180, "claude waits out an office that is slow to restart");
  assert.equal(second?.hooks[0], gate);
  assert.equal(claudeOptions(spec, { canUseTool: async () => ({ behavior: "allow" as const }), gate }).hooks?.PreToolUse?.[0]?.hooks[0], gate, "no guard where the project has none");
});

test("the office starts Claude and Pi in such a project with its guard, and Claude with this office's address", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(p.root, "sessions"));
  const claude = scriptedClaude();
  const pi = new ScriptedPi();
  const person: Person = { executable: "/person/bin/agent", env: { HOME: p.root, PATH: p.env(1).PATH, SCRATCH_GATE_EXIT: "1" }, home: p.root, rules: RULES };
  const runtime: SdkRuntime = {
    person: async () => person,
    connect: async (r) => (r.harness === "pi" ? { spawn: pi.spawn as unknown as Connection["spawn"], detach: () => {} } : { detach: () => {} }),
    query: claude.query,
  };
  const source = new SdkSource(sessions, { runtime, receiptMs: 2000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 } });
  t.after(() => source.stop());

  const ada = source.open(p.wt);
  await source.startAgent(ada, "Ada", "claude", []);
  const options = claude.latest().options;
  assert.match(String(options.env?.INBOX_URL), /^http:\/\/127\.0\.0\.1:\d+$/, "its own commands reach this office");
  const hook = options.hooks?.PreToolUse?.[0]?.hooks[0]!;
  const out = await ask(hook, call(p.wt, { command: "git push origin HEAD:dev" }));
  assert.ok(refusal(out) !== null, "a push to a protected branch the gate does not approve is refused");
  assert.equal(p.readCalls().at(-1)?.url, options.env?.INBOX_URL, "the guard asks the office that runs the session");

  const bo = source.open(p.wt, { harness: "pi" });
  await source.startAgent(bo, "Bo", "pi", ["--model", "openai-codex/gpt-6-luna", "--inbox-talk", "2"]);
  const args = pi.spawns[0]!.args;
  assert.deepEqual(args.slice(args.indexOf("--no-extensions"), args.indexOf("--session-dir")), ["--no-extensions", "-e", OFFICE_PI_EXTENSION, "-e", join(p.repo, PI_EXTENSION)], "the generated extension, by name, from the main checkout");
});
