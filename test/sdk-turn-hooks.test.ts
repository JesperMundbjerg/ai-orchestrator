// The project's own hooks at a session's turns, in the sessions the office runs (hook-steps.ts, project-hooks.ts,
// pi-project-hooks.ts, claude-driver.ts, pi-driver.ts, sdk-source.ts): the UserPromptSubmit, Stop and SessionEnd command
// hooks committed in the main checkout's .claude/settings.json, from the copy kept at that commit, on Claude Code's wire.
// A prompt hook's context reaches the model and its block fails the delivery at once with its words; a stop hook may ask
// the turn to go on; the office runs the hooks at a session's end itself. Tested with a real hook script in a scratch
// repository, scripted harnesses that call the hooks as claude 2.1.353 was seen to (live, 2026-12-21), and a fake Pi.

import { PATIENT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HookCallback, HookInput, HookJSONOutput, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { openDatabase } from "../src/server/db.ts";
import { PI_HOOK_SET_ENV, piPromptBlocked, promptAnswer, stopAnswer } from "../src/server/sdk/hook-steps.ts";
import projectHooks, { PROMPT_CONTEXT, STOP_FEEDBACK } from "../src/server/sdk/pi-project-hooks.ts";
import { SdkPreview } from "../src/server/sdk/preview.ts";
import { claudeProjectHooks, keepHookSet, keptHookSet, readHookSet } from "../src/server/sdk/project-hooks.ts";
import { type Connection, type Person, SdkSource, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { type ClaudeScript, replay, result, scriptedClaude, state } from "./scripted-claude.ts";
import { ScriptedPi } from "./scripted-pi.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
const TURN = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/turn.mjs"';

const SETTINGS = {
  hooks: {
    UserPromptSubmit: [{ hooks: [{ type: "command", command: TURN, timeout: 20 }] }],
    Stop: [{ hooks: [{ type: "command", command: TURN, timeout: 10 }] }],
    SessionEnd: [{ hooks: [{ type: "command", command: TURN, timeout: 10 }] }],
    SessionStart: [{ hooks: [{ type: "command", command: "echo hello" }] }],
  },
};

/** The committed turn hook: it logs what it read, and answers as a measuring hook might. */
const HOOK = `import { appendFileSync, readFileSync } from "node:fs";
import { answer } from "./answer.mjs";
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(process.env.HOOK_LOG, JSON.stringify({ ...input, projectDir: process.env.CLAUDE_PROJECT_DIR, hookCwd: process.cwd() }) + "\\n");
answer(input);
`;
const ANSWER = `export function answer(input) {
  const say = (out) => process.stdout.write(JSON.stringify(out));
  if (input.hook_event_name === "UserPromptSubmit") {
    if (input.prompt.includes("block me")) return say({ decision: "block", reason: "not this prompt" });
    if (input.prompt.includes("fail me")) { process.stderr.write("could not measure"); process.exit(1); }
    return say({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "turn measured" } });
  }
  if (input.hook_event_name === "Stop") {
    if (input.stop_hook_active) return;
    const last = String(input.last_assistant_message ?? "");
    if (last.includes("not done")) return say({ decision: "block", reason: "finish the tests first" });
    if (last.includes("halt")) return say({ continue: false, stopReason: "measured enough" });
  }
}
`;

type Logged = { hook_event_name: string; session_id: string; transcript_path?: string; cwd: string; prompt?: string; stop_hook_active?: boolean; last_assistant_message?: string; reason?: string; projectDir: string; hookCwd: string };

/** A repository whose main checkout commits turn hooks, and a crew worktree. */
function project(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "turns-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const wt = join(root, "wt");
  mkdirSync(join(repo, ".claude", "hooks"), { recursive: true });
  const gitEnv = { ...process.env, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "maintenance.auto=false", "-C", repo, ...args], { encoding: "utf8", env: gitEnv });
    assert.equal(r.status, 0, r.stderr);
  };
  writeFileSync(join(repo, ".claude/settings.json"), JSON.stringify(SETTINGS, null, 2));
  writeFileSync(join(repo, ".claude/hooks/turn.mjs"), HOOK);
  writeFileSync(join(repo, ".claude/hooks/answer.mjs"), ANSWER);
  git("init", "-b", "dev");
  git("config", "user.name", "Scratch");
  git("config", "user.email", "scratch@invalid");
  git("add", ".");
  git("commit", "-m", "hooks");
  git("worktree", "add", "-b", "crew", wt);
  // A crew member's edit in its worktree changes no hook: the kept copy runs.
  writeFileSync(join(wt, ".claude/hooks/answer.mjs"), "export function answer() {}\n");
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

const call = (hook: HookCallback, input: HookInput): Promise<HookJSONOutput> => hook(input, undefined, { signal: new AbortController().signal });
const promptInput = (cwd: string, prompt: string): HookInput => ({ hook_event_name: "UserPromptSubmit", prompt, session_id: "raw-session-1", transcript_path: "/t/raw-session-1.jsonl", cwd, prompt_id: "p-1" } as HookInput);
const stopInput = (cwd: string, last: string, active = false): HookInput => ({ hook_event_name: "Stop", stop_hook_active: active, last_assistant_message: last, session_id: "raw-session-1", transcript_path: "/t/raw-session-1.jsonl", cwd } as HookInput);
type Out = { decision?: string; reason?: string; continue?: boolean; stopReason?: string; systemMessage?: string; hookSpecificOutput?: { hookEventName?: string; additionalContext?: string } };

/** Waits until `ok` holds, or fails after `ms`. */
async function until(ok: () => boolean, ms: number, what: string): Promise<void> {
  for (const end = Date.now() + ms; !ok(); await new Promise((r) => setTimeout(r, 25))) if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
}

test("a hook's answer at a prompt and at a stop is read as Claude Code reads it", () => {
  const ran = (code: number, stdout = "", stderr = "") => ({ ran: true as const, code, stdout, stderr });
  assert.deepEqual(promptAnswer(ran(0, "plain words\n")), { kind: "context", words: "plain words" }, "plain output reaches the model with the prompt");
  assert.deepEqual(promptAnswer(ran(0, JSON.stringify({ hookSpecificOutput: { additionalContext: "ctx" } }))), { kind: "context", words: "ctx" });
  assert.deepEqual(promptAnswer(ran(2, "", "no")), { kind: "block", words: "no" }, "exit 2 blocks the prompt, with its error output");
  assert.equal(promptAnswer(ran(0, JSON.stringify({ continue: false, stopReason: "enough" }))).kind, "block");
  assert.equal(promptAnswer(ran(1, "", "oops")).kind, "note", "another exit lets the prompt go on, and is said");
  assert.equal(promptAnswer({ ran: false, why: "timeout", detail: "20 seconds" }).kind, "note", "an unfinished hook never blocks a prompt");
  assert.deepEqual(promptAnswer(ran(0, "")), { kind: "none" });

  assert.deepEqual(stopAnswer(ran(2, "", "keep going")), { kind: "go-on", words: "keep going" });
  assert.deepEqual(stopAnswer(ran(0, JSON.stringify({ decision: "block", reason: "tests" }))), { kind: "go-on", words: "tests" });
  assert.deepEqual(stopAnswer(ran(0, JSON.stringify({ continue: false, stopReason: "done" }))), { kind: "halt", words: "done" });
  assert.deepEqual(stopAnswer(ran(0, "plain words")), { kind: "none" }, "a stop hook's plain output is no feedback");
  assert.equal(stopAnswer({ ran: false, why: "start", detail: "no such program" }).kind, "note");
});

test("a session keeps its project's committed prompt, stop and end hooks: claude's callbacks add context, block a prompt, ask a turn to go on, and report a hook that fails", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const { read, ref, folder, loaded } = kept(p);
  assert.deepEqual(read.set.hooks.map((h) => [h.event, h.matcher, h.timeout]), [["UserPromptSubmit", "", 20], ["Stop", "", 10], ["SessionEnd", "", 10]]);
  assert.deepEqual(read.set.notRun.map((h) => [h.event, h.why]), [["SessionStart", "event"]], "an event the office does not run is still said");
  const reported: string[] = [];
  const hooks = claudeProjectHooks(loaded.runs, p.env, p.wt, (line) => reported.push(line));
  assert.equal(hooks.promptTimeout, 25, "claude waits as long as the longest prompt hook may run, and a little more");
  assert.equal(hooks.stopTimeout, 15);

  const context = (await call(hooks.prompt!, promptInput(p.wt, "hello"))) as Out;
  assert.deepEqual(context.hookSpecificOutput, { hookEventName: "UserPromptSubmit", additionalContext: "turn measured" }, "the committed hook's context, though the worktree's copy says nothing");
  const seen = p.logged().at(-1)!;
  assert.deepEqual([seen.hook_event_name, seen.prompt, seen.session_id, seen.transcript_path, seen.cwd, seen.projectDir, seen.hookCwd], ["UserPromptSubmit", "hello", "raw-session-1", "/t/raw-session-1.jsonl", p.wt, p.wt, p.wt],
    "the hook reads claude's own input for the prompt, in the session's worktree");
  const blocked = (await call(hooks.prompt!, promptInput(p.wt, "please block me"))) as Out;
  assert.equal(blocked.decision, "block");
  assert.match(String(blocked.reason), /A project hook blocked this prompt:\n.*turn\.mjs.*: not this prompt/);
  const failed = (await call(hooks.prompt!, promptInput(p.wt, "fail me"))) as Out;
  assert.equal(failed.decision, undefined, "a hook that fails lets the prompt go on");
  assert.match(String(failed.systemMessage), /A project hook at this prompt did not run cleanly: .*could not measure/, "and the founder sees why");
  assert.match(reported.join("\n"), /at a prompt did not run cleanly: .*turn\.mjs": could not measure/, "as the office's log does");

  const goOn = (await call(hooks.stop!, stopInput(p.wt, "not done yet"))) as Out;
  assert.deepEqual([goOn.decision, goOn.reason], ["block", "finish the tests first"], "a stop hook asks the turn to go on");
  assert.deepEqual(await call(hooks.stop!, stopInput(p.wt, "not done yet", true)), {}, "and reads that it already did");
  assert.deepEqual(await call(hooks.stop!, stopInput(p.wt, "all done")), {});
  const halted = (await call(hooks.stop!, stopInput(p.wt, "halt now"))) as Out;
  assert.deepEqual([halted.continue, halted.stopReason], [false, "measured enough"]);
  assert.equal(p.logged().filter((l) => l.hook_event_name === "Stop").at(-1)?.last_assistant_message, "halt now");

  // A set that cannot run refuses every call as before, and runs nothing at a turn.
  const copy = join(folder, ref.fingerprint, "tree", ".claude/hooks/answer.mjs");
  chmodSync(copy, 0o600);
  writeFileSync(copy, "export function answer() {}\n");
  const changed = keptHookSet(folder, ref);
  assert.deepEqual(changed, { error: "its kept copy of .claude/hooks/answer.mjs was changed" });
  const refusing = claudeProjectHooks(changed as { error: string }, p.env, p.wt);
  assert.equal(refusing.prompt, undefined);
  assert.equal(refusing.stop, undefined);
});

/** A claude that runs the session's prompt hooks for each input as claude 2.1.353 does: a blocked prompt gets no replay. */
function claudeWithPromptHooks(cwd: string, sessionId: () => string): ClaudeScript {
  return {
    onInput: async (message: SDKUserMessage, at) => {
      if (message.shouldQuery === false) return at.emit(replay(message));
      const prompt = typeof message.message.content === "string" ? message.message.content : "";
      let blocked = "";
      for (const matcher of at.options.hooks?.UserPromptSubmit ?? []) {
        for (const hook of matcher.hooks) {
          const out = (await hook({ hook_event_name: "UserPromptSubmit", prompt, session_id: sessionId(), transcript_path: "", cwd, prompt_id: "p" } as HookInput, undefined, { signal: new AbortController().signal })) as Out;
          if (out.decision === "block") blocked = String(out.reason);
        }
      }
      if (blocked) {
        at.emit({ type: "system", subtype: "informational", content: `UserPromptSubmit operation blocked by hook:\n${blocked}`, level: "warning", prevent_continuation: true, session_id: "s", uuid: "i-1" });
        at.emit(result());
        at.emit(state("idle"));
        return;
      }
      at.emit(state("running"));
      at.emit(replay(message));
      at.emit(result());
      at.emit(state("idle"));
    },
  };
}

test("the office's deliveries run a Claude session's prompt hooks once each: one a hook blocks fails at once with its words, and the session ends with its end hooks run by the office", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(p.root, "sessions"));
  let handle = "";
  const claude = scriptedClaude(claudeWithPromptHooks(p.wt, () => sessions.get(handle.slice(4))!.sessionId!));
  const person: Person = { executable: "/person/bin/claude", env: p.env, home: p.root, rules: RULES };
  const runtime: SdkRuntime = { person: async () => person, connect: async () => ({ detach: () => {} }), query: claude.query };
  const logs: string[] = [];
  const source = new SdkSource(sessions, { runtime, receiptMs: 30_000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 }, log: (line) => logs.push(line) });
  t.after(() => source.stop());

  handle = source.open(p.wt);
  await source.startAgent(handle, "Ada", "claude", []);
  const hooks = claude.latest().options.hooks!;
  assert.equal(hooks.UserPromptSubmit?.length, 1, "claude runs the project's prompt hooks");
  assert.equal(hooks.Stop?.length, 1, "and its stop hooks");
  assert.equal(hooks.SessionEnd, undefined, "but not its end hooks: claude answers no callback once its input has closed");

  await source.prompt(handle, "first delivery");
  assert.deepEqual(p.logged().map((l) => [l.hook_event_name, l.prompt]), [["UserPromptSubmit", "first delivery"]], "once for the delivery");
  const started = Date.now();
  await assert.rejects(source.prompt(handle, "please block me"), /Ada did not take the message in: A project hook blocked this prompt:\n.*: not this prompt/);
  assert.ok(Date.now() - started < 10_000, "refused at once, not when the receipt's wait runs out");
  await source.prompt(handle, "after the block");
  assert.deepEqual(p.logged().map((l) => l.prompt), ["first delivery", "please block me", "after the block"], "each delivery ran the hooks once, and the session takes the next");

  const preview = new SdkPreview(db);
  preview.hookSets = () => source.hookSets();
  assert.deepEqual(preview.state().hookSets![0]!.runs.map((r) => r.event), ["UserPromptSubmit", "Stop", "SessionEnd"], "Settings shows the turn hooks as run");

  const record = sessions.get(handle.slice(4))!;
  await source.closePane(handle);
  await until(() => p.logged().some((l) => l.hook_event_name === "SessionEnd"), 15_000, "the end hook");
  const end = p.logged().find((l) => l.hook_event_name === "SessionEnd")!;
  assert.deepEqual([end.session_id, end.reason, end.cwd, end.projectDir], [record.sessionId, "other", p.wt, p.wt], "the office runs the end hooks with the session's own id, as Claude Code names an end it has no other word for");
  assert.equal(p.logged().filter((l) => l.hook_event_name === "SessionEnd").length, 1, "once");
  assert.deepEqual(logs.filter((l) => /did not run/.test(l)), []);
});

test("Pi's prompts and run ends reach the same hooks through the office's extension: context after the prompt, a blocked delivery named, a stop's ask answered once the run settles", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const { ref, folder } = kept(p);
  type Handler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<Record<string, unknown> | undefined> | void;
  const handlers = new Map<string, Handler>();
  const sent: { text: string; options: unknown }[] = [];
  const fakePi = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    sendUserMessage: (text: string, options?: unknown) => sent.push({ text, options }),
  } as unknown as Parameters<typeof projectHooks>[0];
  const saved = { set: process.env[PI_HOOK_SET_ENV], log: process.env.HOOK_LOG };
  t.after(() => {
    for (const [key, value] of [[PI_HOOK_SET_ENV, saved.set], ["HOOK_LOG", saved.log]] as const) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  process.env[PI_HOOK_SET_ENV] = join(folder, ref.fingerprint);
  process.env.HOOK_LOG = p.log;
  projectHooks(fakePi);
  const notified: [string, string][] = [];
  const ctx = { cwd: p.wt, hasUI: true, isIdle: () => true, sessionManager: { getSessionId: () => "pi-session" }, ui: { notify: (message: string, type: string) => notified.push([message, type]) } };
  const input = handlers.get("input")!;
  const agentEnd = handlers.get("agent_end")!;
  const settled = handlers.get("agent_settled")!;
  const assistant = (text: string, stopReason = "stop") => ({ role: "assistant", content: [{ type: "text", text }], stopReason });

  const marked = "[Review inbox delivery: 11111111-2222-3333-4444-555555555555]\nhello there";
  const transformed = await input({ type: "input", text: marked, source: "rpc" }, ctx);
  assert.deepEqual(transformed, { action: "transform", text: `${marked}${PROMPT_CONTEXT}turn measured` }, "the hook's context follows the prompt, the office's mark still first");
  assert.deepEqual([p.logged().at(-1)?.prompt, p.logged().at(-1)?.session_id], ["hello there", "pi-session"], "the hook reads the prompt without the office's mark, and Pi's own session id");
  const blocked = await input({ type: "input", text: "[Review inbox delivery: aaaa-bbbb]\nplease block me", source: "rpc" }, ctx);
  assert.deepEqual(blocked, { action: "handled" }, "a blocked prompt is dropped");
  assert.equal(notified.at(-1)?.[1], "warning");
  assert.match(notified.at(-1)![0], new RegExp(`^${piPromptBlocked("aaaa-bbbb", "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*: not this prompt`), "and the office is told which delivery it was");

  await agentEnd({ type: "agent_end", messages: [assistant("not done yet")] }, ctx);
  assert.deepEqual(sent, [], "nothing goes on until the run has settled");
  await settled({ type: "agent_settled" }, ctx);
  assert.deepEqual(sent, [{ text: `${STOP_FEEDBACK}finish the tests first`, options: undefined }], "then the stop hook's feedback goes on, as claude frames it");
  const before = p.logged().length;
  assert.deepEqual(await input({ type: "input", text: `${STOP_FEEDBACK}finish the tests first`, source: "extension" }, ctx), { action: "continue" }, "the feedback is no prompt of the person's");
  assert.equal(p.logged().length, before, "so it runs no prompt hook");
  await agentEnd({ type: "agent_end", messages: [assistant("not done yet")] }, ctx);
  assert.equal(p.logged().at(-1)?.stop_hook_active, true, "the stop after it says a stop hook is already active");
  await settled({ type: "agent_settled" }, ctx);
  assert.equal(sent.length, 1, "and this hook lets it end");

  const runs = p.logged().length;
  await agentEnd({ type: "agent_end", messages: [assistant("not done", "aborted")] }, ctx);
  await agentEnd({ type: "agent_end", messages: [assistant("not done", "error")] }, ctx);
  assert.equal(p.logged().length, runs, "a run stopped or failed runs no stop hook");
});

test("a Pi delivery a project hook blocks fails at once with the hook's words and frees the session; its end hooks run with Pi's own session id", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(p.root, "sessions"));
  // The office's extension blocks the delivery as pi-project-hooks.ts does: it names the delivery, and Pi starts no run.
  const pi = new ScriptedPi({
    handles: (message) => {
      const uuid = /^\[Review inbox delivery: ([^\]]+)\]\n.*block me/.exec(message)?.[1];
      return uuid ? [{ type: "extension_ui_request", id: "n-1", method: "notify", message: piPromptBlocked(uuid, "turn.mjs: not this prompt"), notifyType: "warning" }] : null;
    },
  });
  const file = join(p.root, "pi-session.jsonl");
  writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id: "pi-own-id", timestamp: "2026-12-21T10:00:00.000Z", cwd: p.wt })}\n`);
  pi.sessionFile = file;
  const person: Person = { executable: "/person/bin/pi", env: p.env, home: p.root, rules: RULES };
  const runtime: SdkRuntime = { person: async () => person, connect: async () => ({ spawn: pi.spawn as unknown as Connection["spawn"], detach: () => {} }) };
  const logs: string[] = [];
  const source = new SdkSource(sessions, { runtime, receiptMs: 12_000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 }, log: (line) => logs.push(line) });
  t.after(() => source.stop());

  const bo = source.open(p.wt, { harness: "pi" });
  await source.startAgent(bo, "Bo", "pi", ["--model", "openai-codex/gpt-6-luna"]);
  const started = Date.now();
  await assert.rejects(source.prompt(bo, "please block me"), /Bo did not take the message in: A project hook blocked this prompt:\nturn\.mjs: not this prompt/);
  assert.ok(Date.now() - started < 10_000, "refused at once");
  assert.equal(source.live().find((l) => l.name === "Bo")?.status, "idle", "and the session is free again");
  await source.prompt(bo, "the next one");
  assert.deepEqual(logs.filter((l) => /pi: /.test(l)), [], "the blocked notice is the refusal, not a note");

  await source.closePane(bo);
  await until(() => p.logged().some((l) => l.hook_event_name === "SessionEnd"), 15_000, "the end hook");
  const end = p.logged().find((l) => l.hook_event_name === "SessionEnd")!;
  assert.deepEqual([end.session_id, end.reason, end.transcript_path], ["pi-own-id", "other", undefined]);
});
