// Sessions the office runs keep their project's committed PostToolUseFailure, SubagentStop and StopFailure hooks, as kept
// copies on Claude Code's wire (project-hooks.ts, hook-steps.ts): claude's own input for each reaches the hook, its matcher
// read against the call's tool, the child agent's type or the error's kind; a call's id (`tool_use_id`) and a child's
// `agent_id` reach the call hooks too, so a measuring hook can close a failed call and tell a child's calls from the
// session's. Pi runs the failure after a call and a turn that failed through the office's extension; it has no child agents.

import { PATIENT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HookEvent, HookInput, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { openDatabase } from "../src/server/db.ts";
import { failureAnswer, PI_HOOK_SET_ENV } from "../src/server/sdk/hook-steps.ts";
import projectHooks from "../src/server/sdk/pi-project-hooks.ts";
import { SdkPreview } from "../src/server/sdk/preview.ts";
import { claudeProjectHooks, keepHookSet, keptHookSet, readHookSet } from "../src/server/sdk/project-hooks.ts";
import { type Person, SdkSource, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { type Attachment, type ClaudeScript, replay, result, scriptedClaude, state } from "./scripted-claude.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
const MEASURE = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/measure.mjs"';
const hook = (timeout = 10) => ({ type: "command", command: MEASURE, timeout });

const SETTINGS = {
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [hook()] }],
    PostToolUse: [{ hooks: [hook()] }],
    PostToolUseFailure: [{ matcher: "Bash", hooks: [hook(15)] }],
    SubagentStop: [{ matcher: "review", hooks: [hook(20)] }],
    StopFailure: [{ matcher: "rate_limit|server_error", hooks: [hook(5)] }],
  },
};

/** The committed measuring hook: it logs what it read, and answers as one might. */
const MEASURE_HOOK = `import { appendFileSync, readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(process.env.HOOK_LOG, JSON.stringify(input) + "\\n");
const say = (out) => process.stdout.write(JSON.stringify(out));
if (input.hook_event_name === "PostToolUseFailure") say({ hookSpecificOutput: { hookEventName: "PostToolUseFailure", additionalContext: "failure measured: " + input.tool_use_id } });
if (input.hook_event_name === "SubagentStop" && !input.stop_hook_active && String(input.last_assistant_message).includes("not done")) say({ decision: "block", reason: "child: finish the review first" });
if (input.hook_event_name === "StopFailure" && input.error === "server_error") { process.stderr.write("could not record the failure"); process.exit(1); }
`;

type Logged = Record<string, unknown> & { hook_event_name: string };

/** A repository whose main checkout commits the measuring hooks, and a crew worktree whose copy measures nothing. */
function project(t: TestContext, settings: object = SETTINGS) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "failures-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const wt = join(root, "wt");
  mkdirSync(join(repo, ".claude", "hooks"), { recursive: true });
  const gitEnv = { ...process.env, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "maintenance.auto=false", "-C", repo, ...args], { encoding: "utf8", env: gitEnv });
    assert.equal(r.status, 0, r.stderr);
  };
  writeFileSync(join(repo, ".claude/settings.json"), JSON.stringify(settings, null, 2));
  writeFileSync(join(repo, ".claude/hooks/measure.mjs"), MEASURE_HOOK);
  git("init", "-b", "dev");
  git("config", "user.name", "Scratch");
  git("config", "user.email", "scratch@invalid");
  git("add", ".");
  git("commit", "-m", "hooks");
  git("worktree", "add", "-b", "crew", wt);
  writeFileSync(join(wt, ".claude/hooks/measure.mjs"), "\n");
  const log = join(root, "hooks.jsonl");
  const logged = (): Logged[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  return { root, repo, wt, log, logged, env: { HOME: root, PATH, HOOK_LOG: log } };
}

function kept(p: ReturnType<typeof project>) {
  const read = readHookSet(p.wt)!;
  const folder = join(p.root, "kept");
  const ref = keepHookSet(folder, read);
  const loaded = keptHookSet(folder, ref);
  assert.ok(!("error" in loaded), "the kept set loads");
  return { read, ref, folder, loaded: loaded as Exclude<typeof loaded, { error: string }> };
}

type Out = { decision?: string; reason?: string; continue?: boolean; systemMessage?: string; hookSpecificOutput?: { hookEventName?: string; additionalContext?: string } };
const signal = () => ({ signal: new AbortController().signal });

/** Waits until `ok` holds, or fails after `ms`. */
async function until(ok: () => boolean, ms: number, what: string): Promise<void> {
  for (const end = Date.now() + ms; !ok(); await new Promise((r) => setTimeout(r, 25))) if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
}

/** Each callback claude registered for an event, called with `input` as claude calls it, their answers in order. */
async function fire(at: Attachment, event: HookEvent, input: Record<string, unknown>): Promise<Out[]> {
  const outs: Out[] = [];
  for (const matcher of at.options.hooks?.[event] ?? []) for (const callback of matcher.hooks) outs.push((await callback({ ...input, hook_event_name: event } as HookInput, undefined, signal())) as Out);
  return outs;
}

test("a hook's answer after a call that failed is read as Claude Code reads it: it adds words to the error and never fails it again", () => {
  const ran = (code: number, stdout = "", stderr = "") => ({ ran: true as const, code, stdout, stderr });
  assert.deepEqual(failureAnswer(ran(0, JSON.stringify({ hookSpecificOutput: { additionalContext: "measured" } }))), { kind: "context", words: "measured" });
  assert.deepEqual(failureAnswer(ran(2, "out", "look at the path")), { kind: "context", words: "look at the path" }, "exit 2's error output reaches the model with the error");
  assert.deepEqual(failureAnswer(ran(1, "", "oops")), { kind: "note", words: "oops" }, "another exit is said");
  assert.deepEqual(failureAnswer({ ran: false, why: "timeout", detail: "15 seconds" }), { kind: "note", words: "it ran past its time limit (15 seconds)" }, "an unfinished hook is said, never skipped");
  assert.deepEqual(failureAnswer(ran(0, JSON.stringify({ decision: "block", reason: "no" }))), { kind: "none" }, "a call that failed is not failed again");
  assert.deepEqual(failureAnswer(ran(0, "plain words")), { kind: "none" });
});

/**
 * A claude that, at each delivery, fires the session's hooks as claude 2.1.353 fired them live, with its own inputs: a Bash
 * call that failed, a Read call that failed, a child agent of each of two types stopping, or a turn failing on each of three
 * errors. What each callback answered is kept.
 */
function claudeFiring(cwd: string, sessionId: () => string, answers: Map<string, Out[]>): ClaudeScript {
  return {
    onInput: async (message: SDKUserMessage, at) => {
      if (message.shouldQuery === false) return at.emit(replay(message));
      at.emit(state("running"));
      at.emit(replay(message));
      const base = { session_id: sessionId(), transcript_path: `/t/${sessionId()}.jsonl`, cwd, permission_mode: "default", prompt_id: "p-1", model: "claude-haiku-5-5" };
      const text = typeof message.message.content === "string" ? message.message.content : "";
      if (text === "calls") {
        answers.set("bash", await fire(at, "PostToolUseFailure", { ...base, tool_name: "Bash", tool_input: { command: "exit 3" }, tool_use_id: "toolu_bash", error: "Exit code 3", is_interrupt: false, duration_ms: 12 }));
        answers.set("read", await fire(at, "PostToolUseFailure", { ...base, tool_name: "Read", tool_input: { file_path: "/nope" }, tool_use_id: "toolu_read", error: "File does not exist." }));
        answers.set("child-call", await fire(at, "PostToolUse", { ...base, agent_id: "a-review", agent_type: "review", tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "toolu_child", tool_response: { stdout: "" } }));
        const child = { ...base, stop_hook_active: false, background_tasks: [], session_crons: [] };
        answers.set("review", await fire(at, "SubagentStop", { ...child, agent_id: "a-review", agent_type: "review", agent_transcript_path: "/t/subagents/agent-a-review.jsonl", last_assistant_message: "not done" }));
        answers.set("explore", await fire(at, "SubagentStop", { ...child, agent_id: "a-explore", agent_type: "Explore", agent_transcript_path: "/t/subagents/agent-a-explore.jsonl", last_assistant_message: "not done" }));
      } else if (text === "failures") {
        for (const error of ["rate_limit", "server_error", "authentication_failed"]) answers.set(error, await fire(at, "StopFailure", { ...base, error, last_assistant_message: `API Error: ${error}` }));
      }
      at.emit(result());
      at.emit(state("idle"));
    },
  };
}

test("an office Claude session runs its project's committed hooks after a failed call, at a child agent's stop and at a turn that failed, each from its kept copy with claude's own input and its matcher", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(p.root, "sessions"));
  let handle = "";
  const answers = new Map<string, Out[]>();
  const claude = scriptedClaude(claudeFiring(p.wt, () => sessions.get(handle.slice(4))!.sessionId!, answers));
  const person: Person = { executable: "/person/bin/claude", env: p.env, home: p.root, rules: RULES };
  const runtime: SdkRuntime = { person: async () => person, connect: async () => ({ detach: () => {} }), query: claude.query };
  const logs: string[] = [];
  const source = new SdkSource(sessions, { runtime, receiptMs: 30_000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 }, log: (line) => logs.push(line) });
  t.after(() => source.stop());

  handle = source.open(p.wt);
  await source.startAgent(handle, "Ada", "claude", []);
  const hooks = claude.latest().options.hooks!;
  for (const [event, timeout] of [["PostToolUseFailure", 20], ["SubagentStop", 25], ["StopFailure", 10]] as const) {
    assert.equal(hooks[event]?.length, 1, `claude runs the project's ${event} hooks`);
    assert.equal(hooks[event]![0]!.matcher, undefined, "for every one: the office reads each kept hook's matcher itself");
    assert.equal(hooks[event]![0]!.timeout, timeout, "waiting as long as its longest hook may run, and a little more");
  }

  await source.prompt(handle, "calls");
  await until(() => answers.has("explore"), 20_000, "claude's hooks for the calls");
  const failed = p.logged().filter((l) => l.hook_event_name === "PostToolUseFailure");
  assert.deepEqual(failed.map((l) => [l.tool_name, l.tool_use_id, l.error, l.is_interrupt, l.duration_ms, l.session_id]), [["Bash", "toolu_bash", "Exit code 3", false, 12, sessions.get(handle.slice(4))!.sessionId]],
    "the committed hook (the worktree's copy measures nothing) reads the failed Bash call with its id and error; its matcher leaves the Read call out");
  assert.match(String(answers.get("bash")![0]!.hookSpecificOutput?.additionalContext), /A project hook added: failure measured: toolu_bash/, "and what it adds reaches the model with the error");
  assert.equal(answers.get("bash")![0]!.hookSpecificOutput?.hookEventName, "PostToolUseFailure");
  assert.deepEqual(answers.get("read"), [{}]);

  const childCall = p.logged().find((l) => l.hook_event_name === "PostToolUse")!;
  assert.deepEqual([childCall.tool_use_id, childCall.agent_id, childCall.agent_type], ["toolu_child", "a-review", "review"], "a call hook reads the call's id and the child agent that made it");

  const stops = p.logged().filter((l) => l.hook_event_name === "SubagentStop");
  assert.deepEqual(stops.map((l) => [l.agent_id, l.agent_type, l.agent_transcript_path, l.stop_hook_active]), [["a-review", "review", "/t/subagents/agent-a-review.jsonl", false]],
    "a child's stop reaches the hook with the child's own fields, its matcher read against the child's type");
  assert.deepEqual([answers.get("review")![0]!.decision, answers.get("review")![0]!.reason], ["block", "child: finish the review first"], "and a hook may ask the child to go on");
  assert.deepEqual(answers.get("explore"), [{}]);

  await source.prompt(handle, "failures");
  await until(() => answers.has("authentication_failed"), 20_000, "claude's hooks for the failed turns");
  const turns = p.logged().filter((l) => l.hook_event_name === "StopFailure");
  assert.deepEqual(turns.map((l) => [l.error, l.last_assistant_message]), [["rate_limit", "API Error: rate_limit"], ["server_error", "API Error: server_error"]], "a turn that failed reaches the hooks whose matcher names its error");
  assert.deepEqual([...["rate_limit", "server_error", "authentication_failed"].map((e) => answers.get(e))], [[{}], [{}], [{}]], "claude reads nothing they answer");
  assert.equal(logs.filter((l) => /at a turn that failed did not run cleanly: .*measure\.mjs.*could not record the failure/.test(l)).length, 1, "a hook that fails there is reported");

  const preview = new SdkPreview(db);
  preview.hookSets = () => source.hookSets();
  assert.deepEqual(preview.state().hookSets![0]!.runs.map((r) => [r.event, r.matcher]), [["PreToolUse", "Bash"], ["PostToolUse", ""], ["PostToolUseFailure", "Bash"], ["SubagentStop", "review"], ["StopFailure", "rate_limit|server_error"]], "Settings shows them as run");
  assert.deepEqual(preview.state().hookSets![0]!.notRun, []);
});

test("claude's own input reaches a call's hooks whole, with the call's id and a child's agent id; a set that cannot run runs none of the three", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const { ref, folder, loaded } = kept(p);
  const hooks = claudeProjectHooks(loaded.runs, p.env, p.wt);
  const input = { hook_event_name: "PreToolUse", session_id: "raw-1", transcript_path: "/t/raw-1.jsonl", cwd: p.wt, permission_mode: "default", tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "toolu_pre", agent_id: "a-1", agent_type: "review" } as HookInput;
  assert.deepEqual(await hooks.pre(input, undefined, signal()), {});
  const seen = p.logged().at(-1)!;
  assert.deepEqual([seen.hook_event_name, seen.tool_use_id, seen.agent_id, seen.agent_type, seen.permission_mode, seen.tool_name], ["PreToolUse", "toolu_pre", "a-1", "review", "default", "Bash"]);

  const copy = join(folder, ref.fingerprint, "tree", ".claude/hooks/measure.mjs");
  chmodSync(copy, 0o600);
  writeFileSync(copy, "\n");
  const changed = keptHookSet(folder, ref);
  assert.ok("error" in changed);
  const refusing = claudeProjectHooks(changed, p.env, p.wt);
  assert.deepEqual([refusing.failure, refusing.childStop, refusing.turnFailed], [undefined, undefined, undefined]);
  const denied = (await refusing.pre(input, undefined, signal())) as { hookSpecificOutput?: { permissionDecision?: string } };
  assert.equal(denied.hookSpecificOutput?.permissionDecision, "deny", "its calls are refused as before");
});

test("Pi runs a failed call's failure hooks through the office's extension, in place of its after-call hooks, with Pi's call id and the error's words; what they add follows the error", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const pi = piExtension(t, p);
  const events = () => p.logged().map((l) => l.hook_event_name);

  assert.equal(await pi.on("tool_call", { type: "tool_call", toolName: "bash", toolCallId: "call-1", input: { command: "exit 3" } }), undefined);
  assert.equal(p.logged().at(-1)!.tool_use_id, "call-1", "a call's hooks read Pi's own id for it");
  const failed = await pi.on("tool_result", { type: "tool_result", toolName: "bash", toolCallId: "call-1", input: { command: "exit 3" }, content: [{ type: "text", text: "Command exited with code 3" }], details: {}, isError: true });
  assert.deepEqual(events(), ["PreToolUse", "PostToolUseFailure"], "a failed call runs the failure hooks in place of the after-call hooks, as Claude Code does");
  assert.deepEqual([p.logged().at(-1)!.tool_name, p.logged().at(-1)!.tool_use_id, p.logged().at(-1)!.error, p.logged().at(-1)!.session_id], ["Bash", "call-1", "Command exited with code 3", "pi-session"]);
  assert.deepEqual(failed, { content: [{ type: "text", text: "Command exited with code 3" }, { type: "text", text: "A project hook added: failure measured: call-1" }] }, "what the hook adds follows the error, which stays an error");
  await pi.on("tool_result", { type: "tool_result", toolName: "read", toolCallId: "call-3", input: { path: "x" }, content: [{ type: "text", text: "ENOENT" }], details: {}, isError: true });
  assert.deepEqual(events(), ["PreToolUse", "PostToolUseFailure"], "its matcher leaves a failed Read out");
  await pi.on("tool_result", { type: "tool_result", toolName: "bash", toolCallId: "call-2", input: { command: "ls" }, content: [{ type: "text", text: "a" }], details: {}, isError: false });
  assert.deepEqual([p.logged().at(-1)!.hook_event_name, p.logged().at(-1)!.tool_use_id], ["PostToolUse", "call-2"], "a call that worked runs the after-call hooks");
  assert.deepEqual(pi.notified, []);
});

/** The office's Pi extension loaded on a project's kept set, as pi loads it, with a fake ExtensionAPI. */
function piExtension(t: TestContext, p: ReturnType<typeof project>) {
  const { ref, folder } = kept(p);
  type Handler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<Record<string, unknown> | undefined> | void;
  const handlers = new Map<string, Handler>();
  const saved = { set: process.env[PI_HOOK_SET_ENV], log: process.env.HOOK_LOG };
  t.after(() => {
    for (const [key, value] of [[PI_HOOK_SET_ENV, saved.set], ["HOOK_LOG", saved.log]] as const) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  process.env[PI_HOOK_SET_ENV] = join(folder, ref.fingerprint);
  process.env.HOOK_LOG = p.log;
  projectHooks({ on: (name: string, handler: Handler) => handlers.set(name, handler), sendUserMessage: () => {} } as unknown as Parameters<typeof projectHooks>[0]);
  const notified: string[] = [];
  const ctx = { cwd: p.wt, isIdle: () => true, sessionManager: { getSessionId: () => "pi-session" }, ui: { notify: (message: string) => notified.push(message) } };
  return { on: (name: string, event: Record<string, unknown>) => handlers.get(name)!(event, ctx), notified };
}

test("a Pi turn whose last run failed runs its StopFailure hooks once Pi has settled past its retries, with Pi's error words and the unknown kind; one Pi retried, or the person stopped, runs none", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t, { hooks: { StopFailure: [{ hooks: [hook(5)] }], SubagentStop: [{ hooks: [hook(5)] }] } });
  const pi = piExtension(t, p);
  const assistant = (stopReason: string, errorMessage?: string) => ({ role: "assistant", content: [{ type: "text", text: "half an answer" }], stopReason, ...(errorMessage ? { errorMessage } : {}) });
  const end = (message: object) => pi.on("agent_end", { type: "agent_end", messages: [message] });
  const settle = () => pi.on("agent_settled", { type: "agent_settled" });

  await end(assistant("error", "429 too many requests"));
  await end(assistant("stop"));
  await settle();
  assert.deepEqual(p.logged(), [], "an error Pi retried past runs no failure hook");
  await end(assistant("aborted"));
  await settle();
  assert.deepEqual(p.logged(), [], "nor a run the person stopped");
  await end(assistant("error", "Connection error."));
  assert.deepEqual(p.logged(), [], "nor an error Pi may yet retry");
  await settle();
  assert.deepEqual(p.logged().map((l) => [l.hook_event_name, l.error, l.error_details, l.last_assistant_message, l.session_id, l.cwd]), [["StopFailure", "unknown", "Connection error.", "half an answer", "pi-session", p.wt]],
    "the turn that failed runs them once Pi has settled");
  await settle();
  assert.equal(p.logged().length, 1, "once");
  assert.deepEqual(pi.notified, []);
});

test("a Pi StopFailure hook that does not run cleanly is said in the session", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t, { hooks: { StopFailure: [{ hooks: [{ type: "command", command: "exit 1" }] }] } });
  const pi = piExtension(t, p);
  await pi.on("agent_end", { type: "agent_end", messages: [{ role: "assistant", content: [], stopReason: "error", errorMessage: "boom" }] });
  await pi.on("agent_settled", { type: "agent_settled" });
  assert.equal(pi.notified.length, 1);
  assert.match(pi.notified[0]!, /^A project hook at a turn that failed did not run cleanly: exit 1: no reason given$/);
});
