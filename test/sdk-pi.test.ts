// A Pi session the office runs (sdk-source.ts over pi-driver.ts): opened for pi and started from the flags a herdr start
// gives Pi, on the person's own pi with only the office's extension and its session file in the office's data folder;
// known by that file, so the session's own calls find it; prompted with a receipt; read from its session file; a
// question its extension asks answered by the founder; refused where it cannot run. The scripted Pi stands in for most
// (no process, no model); the last tests run the fake pi CLI behind a real keeper, so the office can go and come back.

import { PATIENT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import { openDatabase } from "../src/server/db.ts";
import { InboxError } from "../src/server/errors.ts";
import { PermissionItems } from "../src/server/sdk/permission-items.ts";
import { piRecorded, readPiConversation } from "../src/server/sdk/pi-conversation.ts";
import { piDeliveryText } from "../src/server/sdk/pi-driver.ts";
import { piEnv } from "../src/server/sdk/pi-env.ts";
import { OFFICE_PI_EXTENSION, piStart } from "../src/server/sdk/pi-start.ts";
import { type Connection, keeperRuntime, type Person, SdkSource, type SdkRuntime, SeatUnsupportedError } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { alive, until } from "./keeper-helpers.ts";
import { type PiScript, ScriptedPi } from "./scripted-pi.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const bounded = { timeout: PATIENT_MS };
const FLAGS = ["--model", "openai-codex/gpt-6-luna:high", "--append-system-prompt", "You are on the search team.", "--inbox-talk", "2"];

function scripted(t: TestContext, script: PiScript = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sp-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(root, "sessions"));
  const permissions = new PermissionItems(db);
  const pi = new ScriptedPi(script);
  const harnesses: (string | undefined)[] = [];
  const runtime: SdkRuntime = {
    person: async (_cwd, harness): Promise<Person> => {
      harnesses.push(harness);
      return { executable: "/person/bin/pi", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules: RULES };
    },
    // The keeper link's spawn serves both harnesses; the scripted Pi gives the part a Pi driver uses.
    connect: async () => ({ spawn: pi.spawn as unknown as Connection["spawn"], detach: () => {} }),
  };
  const source = new SdkSource(sessions, { runtime, permissions, receiptMs: 2000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 } });
  let conversations = 0;
  source.onConversation = () => conversations++;
  return { root, db, sessions, permissions, pi, harnesses, source, conversations: () => conversations };
}

const record = (sessions: SdkSessions, handle: string) => sessions.get(handle.slice("sdk:".length))!;

test("a Pi session starts on the person's pi with only the office's extension, its file in the office, and the start's flags; it is known by that file", bounded, async (t) => {
  const o = scripted(t);
  const handle = o.source.open(o.root, { harness: "pi", teamId: "team-1" });
  assert.equal(record(o.sessions, handle).harness, "pi");
  assert.equal(record(o.sessions, handle).sessionId, null, "a new Pi session is named by Pi");
  await o.source.startAgent(handle, "Ada", "pi", FLAGS);

  assert.deepEqual(o.harnesses, ["pi"], "the person's pi, not their claude");
  const spawn = o.pi.spawns[0]!;
  assert.equal(spawn.command, "/person/bin/pi");
  assert.deepEqual(spawn.args, ["--mode", "rpc", "--no-extensions", "-e", OFFICE_PI_EXTENSION, "--session-dir", join(o.root, "sessions", "pi"), ...FLAGS]);
  assert.equal(spawn.cwd, o.root);
  assert.match(String(spawn.env.INBOX_URL), /^http:\/\/127\.0\.0\.1:\d+$/, "the extension reaches the office that runs it");
  assert.ok(!Object.keys(spawn.env).some((k) => /^(HERDR_|CLAUDE)/.test(k)));

  const r = record(o.sessions, handle);
  assert.deepEqual([r.name, r.model, r.effort, r.state, r.sessionId], ["Ada", "openai-codex/gpt-6-luna", "high", "idle", o.pi.sessionFile]);
  assert.deepEqual(o.source.live(), [{ paneId: handle, harness: "pi", sessionId: null, cwd: o.root, status: "idle", title: null, name: "Ada" }]);
  assert.equal(o.source.handleOf("pi", o.pi.sessionFile), handle, "the extension's calls, by the session file, find the session");
  assert.equal(o.source.handleOf("claude", o.pi.sessionFile), null);
  assert.deepEqual(o.source.harnessSession(handle), { sessionId: o.pi.sessionFile, transcript: null }, "no claude transcript: a comment is given again");
});

test("a prompt resolves on Pi's receipt of the marked message; while it runs, an agent's message waits and the founder's steers", bounded, async (t) => {
  const o = scripted(t, { run: "held" });
  const handle = o.source.open(o.root, { harness: "pi" });
  await o.source.startAgent(handle, "Ada", "pi", FLAGS);
  await o.source.prompt(handle, "hello", { by: "agent", agentId: "a-17" });
  const [prompt] = o.pi.commands("prompt");
  assert.match(String(prompt!.message), /^\[Review inbox delivery: [0-9a-f-]{36}\]\nhello$/);
  assert.ok(o.conversations() > 0, "an open conversation view hears it");
  assert.equal(o.source.live()[0]!.status, "working");
  assert.equal(await o.source.canPrompt(handle), false);
  await assert.rejects(o.source.prompt(handle, "and then", { by: "agent", agentId: "a-17" }), AgentStartingError, "kept queued for after the run");
  const steered = o.source.prompt(handle, "stop that", { by: "founder" });
  await until(() => o.pi.commands("prompt").length === 2, "the founder's steer to be written");
  assert.equal(o.pi.commands("prompt")[1]!.streamingBehavior, "steer");
  o.pi.finish();
  await steered;
  await until(() => o.source.live()[0]?.status === "idle", "the run to settle");
  assert.equal(await o.source.canPrompt(handle), true);
});

test("a delivery Pi refuses is told at once: its own sign-in check fails it with Pi's words, and a steer an interrupt took back from Pi's queue stays the office's", bounded, async (t) => {
  const signedOut = scripted(t, { refusePrompt: 'Authentication failed for "openai-codex". Run \'/login openai-codex\' to re-authenticate.' });
  const handle = signedOut.source.open(signedOut.root, { harness: "pi" });
  await signedOut.source.startAgent(handle, "Ada", "pi", FLAGS);
  const started = Date.now();
  await assert.rejects(signedOut.source.prompt(handle, "hello", { by: "agent", agentId: "a-17" }),
    (err: unknown) => !(err instanceof AgentStartingError) && /^Ada did not take the message in: Authentication failed for "openai-codex"/.test((err as Error).message));
  assert.ok(Date.now() - started < 1500, "not when the receipt's wait runs out");
  await until(() => record(signedOut.sessions, handle).state === "error", "the session to show the person's sign-in");
  assert.equal(signedOut.source.live()[0]!.status, "blocked");

  const o = scripted(t, { run: "held" });
  const busy = o.source.open(o.root, { harness: "pi" });
  await o.source.startAgent(busy, "Bo", "pi", FLAGS);
  await o.source.prompt(busy, "Go.", { by: "agent", agentId: "a-17" });
  const steered = o.source.prompt(busy, "And the docs.", { by: "founder" });
  await until(() => o.pi.steers.length === 1, "Pi to hold the founder's steer");
  await o.source.interrupt(busy);
  await assert.rejects(steered, (err: unknown) => err instanceof AgentStartingError && /stopped before it took this in/.test((err as Error).message), "kept queued: the office gives it again");
  assert.deepEqual(o.pi.steers, [], "Pi holds nothing to serve behind the next prompt");
  assert.equal(await o.source.canPrompt(busy), true);
});

test("a question Pi's extension asks is the founder's to answer: a no with a note reaches Pi as a steer", bounded, async (t) => {
  const o = scripted(t, { run: "held" });
  const handle = o.source.open(o.root, { harness: "pi" });
  await o.source.startAgent(handle, "Ada", "pi", FLAGS);
  await o.source.prompt(handle, "deploy it", { by: "founder" });
  const answer = o.pi.dialog("confirm", { title: "Push to main?", message: "3 commits" }, "d-1");
  await until(() => o.permissions.list().some((i) => i.state === "waiting"), "the question to reach Needs you");
  const item = o.permissions.list().find((i) => i.state === "waiting")!;
  assert.equal(o.source.live()[0]!.status, "blocked");
  assert.equal(item.forSession, false);
  assert.throws(() => o.source.answerPermission(item.id, { answer: "allow-session" }), InboxError, "Pi asks once: there is no rule to keep");
  o.source.answerPermission(item.id, { answer: "deny", note: "not today" });
  assert.equal((await answer).confirmed, false);
  assert.ok(o.pi.commands("prompt").some((p) => p.streamingBehavior === "steer" && String(p.message).includes("not today")));
});

test("a Pi session opened to resume a session file goes on with it, and one Pi has no file for is refused with nothing spawned", bounded, async (t) => {
  const o = scripted(t);
  const file = join(o.root, "kept.jsonl");
  writeFileSync(file, "");
  o.pi.script.sessions = [file];
  const handle = o.source.open(o.root, { harness: "pi", sessionId: file });
  await o.source.startAgent(handle, "Ada", "pi", FLAGS);
  assert.deepEqual(o.pi.spawns[0]!.args.slice(0, 4), ["--mode", "rpc", "--session", file]);
  assert.equal(o.source.handleOf("pi", file), handle);
  assert.throws(() => o.source.open(o.root, { harness: "pi", sessionId: file }), (err: InboxError) => err.code === "session_running", "two sessions never hold one file");

  const missing = o.source.open(o.root, { harness: "pi", sessionId: join(o.root, "gone.jsonl") });
  await assert.rejects(o.source.startAgent(missing, "Bo", "pi", FLAGS), /pi has no record of the conversation to resume/);
  assert.equal(o.pi.spawns.length, 1, "nothing spawned for it");
  assert.equal(record(o.sessions, missing).state, "ended");
});

test("a Pi session is refused where the office cannot run it: as a lead, for codex, on another harness's start, or with a flag it does not take", bounded, async (t) => {
  const o = scripted(t);
  assert.throws(() => o.source.open(o.root, { harness: "pi", seat: "lead" }), SeatUnsupportedError);
  assert.throws(() => o.source.open(o.root, { harness: "codex" }), /runs claude and pi sessions/);
  assert.throws(() => o.source.open(o.root, { harness: "pi", sessionId: "5e551011-0000-4000-8000-000000000001" }), /not a pi session file/);

  const claude = o.source.open(o.root);
  await assert.rejects(o.source.startAgent(claude, "Ada", "pi", FLAGS), /opened for claude, not pi/);
  const pi = o.source.open(o.root, { harness: "pi" });
  await assert.rejects(o.source.startAgent(pi, "Ada", "claude", ["--model", "claude-haiku-5-5"]), /opened for pi, not claude/);
  await assert.rejects(o.source.startAgent(pi, "Ada", "pi", ["--model", "openai-codex/gpt-6-luna:high", "--settings", "{}"]), /does not take --settings/);
  assert.equal(record(o.sessions, pi).state, "ended");
  assert.equal(o.pi.spawns.length, 0);
  assert.deepEqual(o.source.live(), []);
});

test("piStart reads a herdr start's flags for Pi: the model as provider/id, its thinking level as the effort, the brief and talk v2", () => {
  assert.deepEqual(piStart(FLAGS), { model: "openai-codex/gpt-6-luna", effort: "high", args: FLAGS });
  assert.deepEqual(piStart(["--model", "openrouter/vendor/model:free"]), { model: "openrouter/vendor/model:free", effort: null, args: ["--model", "openrouter/vendor/model:free"] }, "a colon that is no thinking level is the model's own");
  assert.deepEqual(piStart([]), { model: null, effort: null, args: [] });
  assert.throws(() => piStart(["--model", "gpt-6-luna:high"]), /provider\/id/);
  assert.throws(() => piStart(["--inbox-talk", "3"]), /talks v2 or today's/);
  assert.throws(() => piStart(["--model", "a/b", "--model", "c/d"]), /given twice/);
  assert.throws(() => piStart(["--session", "/x.jsonl"]), /does not take --session/);
  assert.throws(() => piStart(["--no-extensions", "x"]), /does not take --no-extensions/);
  assert.throws(() => piStart(["--model"]), /needs a value/);
});

test("a Pi session's environment is the allowlist only: no credential, provider setting, or office or herdr variable", () => {
  const env = piEnv({ HOME: "/h", PATH: "/bin", OPENAI_API_KEY: "sk-x", ANTHROPIC_API_KEY: "k", HERDR_PANE_ID: "p", INBOX_URL: "u", PI_CODING_AGENT_DIR: "/x", SECRET: "s" }, { PORT: "4999" });
  assert.deepEqual(env, { HOME: "/h", PATH: "/bin", PORT: "4999" });
  for (const key of ["OPENAI_API_KEY", "GEMINI_API_KEY", "PI_CODING_AGENT_DIR", "INBOX_URL", "HERDR_PANE_ID", "AWS_PROFILE"]) {
    assert.throws(() => piEnv({}, { [key]: "x" }), /never carries/, key);
  }
});

// ── through a real keeper ───────────────────────────────────────────────────────────────────────────────────────

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null;
  } catch {
    return null;
  }
}

function keeperOffice(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kp-")));
  const home = join(root, "h");
  const cwd = join(root, "w");
  mkdirSync(home);
  mkdirSync(cwd);
  // The person's pi: the fake, runnable as Pi is (the driver spawns it as it is, with no interpreter in front).
  const pi = join(root, "pi");
  copyFileSync(join(import.meta.dirname, "fake-pi.mjs"), pi);
  chmodSync(pi, 0o755);
  const log = join(root, "pi.log");
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  const handles: string[] = [];
  t.after(() => {
    for (const h of handles) {
      const k = readKeeperRecord(sessions.folder(h.slice(4)));
      const harness = k?.harness;
      if (harness && alive(harness.pid) && harness.start === startOf(harness.pid)) process.kill(-harness.pgid, "SIGKILL");
      if (k && alive(k.pid) && k.start === startOf(k.pid)) process.kill(k.pid, "SIGKILL");
    }
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const person = async (): Promise<Person> => ({ executable: pi, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_PI_LOG: log }, home, rules: RULES });
  let conversations = 0;
  const office = () => {
    const source = new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
    source.onConversation = () => conversations++;
    return source;
  };
  return { root, cwd, log, sessions, handles, office, conversations: () => conversations, reset: () => (conversations = 0) };
}

test("a Pi session behind its keeper: the office reads its session file, restarts and reattaches it with nothing handed over twice, and ends it", { timeout: PATIENT_MS }, async (t) => {
  const k = keeperOffice(t);
  const first = k.office();
  const handle = first.open(k.cwd, { harness: "pi" });
  k.handles.push(handle);
  await first.startAgent(handle, "Ada", "pi", ["--model", "fake/fake-1:low", "--append-system-prompt", "You are crew."]);
  const ran = JSON.parse(readFileSync(k.log, "utf8").trim().split("\n")[0]!) as { args: string[]; env: string[]; inboxUrl: string | null };
  assert.deepEqual(ran.args.slice(0, 7), ["--mode", "rpc", "--no-extensions", "-e", OFFICE_PI_EXTENSION, "--session-dir", k.sessions.piFolder()]);
  assert.ok(ran.inboxUrl && !ran.env.some((name) => /^(HERDR_|INBOX_PORT|CLAUDE_CODE_SESSION_ID)/.test(name)));

  await first.prompt(handle, "[office · founder · reply: Search]\nhi", { by: "founder" });
  await until(() => first.live()[0]?.status === "idle", "the first run to settle");
  const file = k.sessions.get(handle.slice(4))!.sessionId!;
  assert.equal(dirname(file), k.sessions.piFolder(), "its session file lives in the office");
  const said = first.conversation(handle).entries.map((e) => [e.kind, e.text, e.from]);
  assert.deepEqual(said, [["prompt", "hi", "founder"], ["say", "ok: hi", null]], "read from Pi's file, without the office's delivery mark");
  const keeper = readKeeperRecord(k.sessions.folder(handle.slice(4)))!;
  first.stop();

  k.reset();
  const second = k.office();
  await second.start();
  assert.deepEqual(second.live().map((l) => [l.paneId, l.harness, l.name, l.status]), [[handle, "pi", "Ada", "idle"]]);
  assert.equal(readKeeperRecord(k.sessions.folder(handle.slice(4)))!.pid, keeper.pid, "the same keeper and pi");
  assert.equal(second.handleOf("pi", file), handle);
  assert.equal(k.conversations(), 0, "the first run's lines were acknowledged when it settled: the keeper replays none of them");
  await second.prompt(handle, "again", { by: "founder" });
  await until(() => second.live()[0]?.status === "idle", "the second run to settle");
  assert.equal(readFileSync(k.log, "utf8").trim().split("\n").length, 1, "one pi, started once");

  await second.closePane(handle);
  assert.equal(k.sessions.get(handle.slice(4))!.state, "ended");
  await until(() => !alive(keeper.pid), "the keeper to exit once pi has");
});

test("Pi's session file as the conversation view shows it: prompts without the office's mark and with who said them, words, calls, results, errors", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pc-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "s.jsonl");
  const uuid = "0d1e2f30-0000-4000-8000-000000000001";
  const at = "2026-12-19T00:00:00.000Z";
  const entry = (id: string, message: object, type = "message") => JSON.stringify({ type, id, parentId: null, timestamp: at, message });
  writeFileSync(file, [
    JSON.stringify({ type: "session", version: 3, id: "s", timestamp: at, cwd: root }),
    entry("a0", { role: "system", content: "", sections: { preamble: "You are Pi." } }),
    entry("a1", { role: "user", content: [{ type: "text", text: piDeliveryText(uuid, "[office · Bo, lead of Search · reply]\nlook at it") }, { type: "image", data: "", mimeType: "image/png" }] }),
    entry("a2", { role: "assistant", content: [{ type: "thinking", thinking: "hm" }, { type: "text", text: "Looking." }, { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } }], stopReason: "toolUse" }),
    entry("a3", { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "a.txt" }], isError: true }),
    entry("a4", { role: "custom", customType: "x", content: "hidden", display: false }),
    entry("a5", { role: "assistant", content: [], stopReason: "error", errorMessage: "429 rate limited" }),
    JSON.stringify({ type: "model_change", id: "a6", parentId: null, timestamp: at, provider: "p", modelId: "m" }),
    "{\"type\":\"message\",\"id\":\"a7\"", // a line Pi is still writing
  ].join("\n"));
  const { entries, earlier } = readPiConversation(file);
  assert.equal(earlier, false);
  assert.deepEqual(entries.map((e) => [e.key, e.kind, e.text, e.tool, e.error, e.from]), [
    ["a1:0", "prompt", "look at it", null, false, "Bo, lead of Search"],
    ["a1:1", "prompt", "[an image]", null, false, null],
    ["a2:1", "say", "Looking.", null, false, null],
    ["a2:2", "tool", "ls", "bash", false, null],
    ["a3:0", "result", "a.txt", "bash", true, null],
    ["a5:error", "say", "429 rate limited", null, true, null],
  ]);
  assert.ok(entries.every((e) => e.at === at));
  assert.ok(!JSON.stringify(entries).includes(uuid), "the office's delivery mark is its own bookkeeping");
  assert.equal(readPiConversation(file, { maxEntries: 2 }).earlier, true);
  assert.deepEqual(readPiConversation(join(root, "none.jsonl")), { entries: [], earlier: false });

  assert.equal(piRecorded(file, uuid), true, "a receipt lost with a cut: Pi's file holds the delivery");
  assert.equal(piRecorded(file, "0d1e2f30-0000-4000-8000-000000000002"), false);
  assert.equal(piRecorded(join(root, "none.jsonl"), uuid), false);
});
