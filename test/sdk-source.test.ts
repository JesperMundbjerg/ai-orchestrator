// The office's SDK sessions as an agent source (src/server/sdk/sdk-source.ts) and beside herdr (agent-sources.ts): a
// session started from the start flags a herdr agent gets, live under its handle, prompted with a receipt, closed, renamed;
// a message to it delivered like any other, said by whoever said it. Claude is the scripted stand-in (no process, no model),
// except in the last test, where a real keeper holds the fake claude CLI so the office can go and come back.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { AgentSources } from "../src/server/agent-sources.ts";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import { openDatabase } from "../src/server/db.ts";
import { keeperRuntime, type Person, SdkSource, type SdkRuntime, sdkStart, statusOf } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { saidBy } from "../src/server/messages.ts";
import { officeToolsFlags } from "../src/server/talkflags.ts";
import { World } from "../src/server/world.ts";
import { fakeHerdr, tempOffice } from "./helpers.ts";
import { alive, until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";
import { type ClaudeScript, answering, replay, result, scriptedClaude, state } from "./scripted-claude.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const HANDLE = /^sdk:[0-9a-f]{16}$/;

/** A person who is nobody's: a made-up claude, no rules. The scripted query never starts it. */
const nobody = (home: string): Person => ({ executable: "/nonexistent/claude", env: { HOME: home, PATH: "/usr/bin:/bin" }, home, rules: RULES });

function scripted(t: TestContext, script: ClaudeScript = answering()) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ss-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(root, "sessions"));
  const claude = scriptedClaude(script);
  const detached: string[] = [];
  const runtime: SdkRuntime = {
    person: async () => nobody(root),
    connect: async (record) => ({ detach: () => detached.push(record.id) }),
    query: claude.query,
  };
  const source = new SdkSource(sessions, { runtime, receiptMs: 2000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 } });
  let changes = 0;
  source.onChange = () => changes++;
  return { root, db, sessions, claude, source, detached, changes: () => changes };
}

const record = (sessions: SdkSessions, handle: string) => sessions.get(handle.slice("sdk:".length))!;
const input = (m: SDKUserMessage) => (typeof m.message.content === "string" ? m.message.content : JSON.stringify(m.message.content));

test("a session started from a herdr start's flags is live under its handle, by the name it was started with, never its session id", async (t) => {
  const o = scripted(t);
  const handle = o.source.open(o.root);
  assert.match(handle, HANDLE);
  assert.deepEqual(o.source.live(), [], "made, not started: nothing runs yet");
  await o.source.startAgent(handle, "Ada", "claude", ["--model", "claude-haiku-5-5", "--effort", "low", "--settings", '{"hooks":{}}', "--append-system-prompt", "You are on the search team."]);

  const options = o.claude.latest().options;
  assert.equal(options.model, "claude-haiku-5-5");
  assert.equal(options.effort, "low");
  assert.deepEqual(options.systemPrompt, { type: "preset", preset: "claude_code", append: "You are on the search team." });
  assert.deepEqual(o.source.live(), [{ paneId: handle, harness: "claude", sessionId: null, cwd: o.root, status: "idle", title: null, name: "Ada" }]);
  const r = record(o.sessions, handle);
  assert.deepEqual([r.name, r.seat, r.model, r.effort, r.state], ["Ada", "crew", "claude-haiku-5-5", "low", "idle"]);
  assert.ok(!JSON.stringify(o.source.live()).includes(r.sessionId!), "the raw session id is the record's alone");
  assert.ok(o.changes() > 0, "the office hears a session start");
});

test("a prompt resolves on claude's receipt and carries who said it; a busy session refuses it as not yet startable", async (t) => {
  let hold = false;
  const o = scripted(t, {
    onInput: (m, at) => {
      at.emit(state("running"));
      at.emit(replay(m));
      if (hold) return;
      at.emit(result());
      at.emit(state("idle"));
    },
  });
  const handle = o.source.open(o.root);
  await o.source.startAgent(handle, "Ada", "claude", []);

  assert.equal(await o.source.canPrompt(handle), true);
  await o.source.prompt(handle, "Ship the search page.", { by: "founder" });
  await o.source.prompt(handle, "Can you review mine?", { by: "agent", agentId: "a-17" });
  const [founder, peer] = o.claude.latest().inputs;
  assert.deepEqual([input(founder!), founder!.origin], ["Ship the search page.", { kind: "human" }]);
  assert.deepEqual([input(peer!), peer!.origin?.kind], ["Can you review mine?", "peer"]);

  hold = true;
  await o.source.prompt(handle, "Start the long one.", { by: "office", about: "messages" });
  await until(() => o.source.live()[0]?.status === "working", "the turn to show as working");
  assert.equal(await o.source.canPrompt(handle), false, "a running turn is not free");
  await assert.rejects(o.source.prompt(handle, "And this.", { by: "agent", agentId: "a-17" }), AgentStartingError, "not written: the office keeps it queued");
  assert.equal(o.claude.latest().inputs.length, 3, "nothing written while busy");
  await assert.rejects(o.source.prompt("sdk:0000000000000000", "hello"), AgentStartingError, "no such session: queued, not failed");
});

test("start flags an SDK session cannot honour are refused, and the record ends: nothing is silently dropped", async (t) => {
  assert.deepEqual(sdkStart(["--model", "m", "--effort", "high"]), { model: "m", effort: "high", append: null, tools: null });
  assert.throws(() => sdkStart(["--resume", "x"]), /does not take --resume/);
  assert.throws(() => sdkStart(["--effort", "ludicrous"]), /cannot run at effort ludicrous/);
  assert.throws(() => sdkStart(["--model"]), /needs a value/);

  const o = scripted(t);
  const handle = o.source.open(o.root);
  await assert.rejects(o.source.startAgent(handle, "Ada", "claude", ["--dangerously-skip-permissions", "x"]), /does not take/);
  assert.equal(record(o.sessions, handle).state, "ended");
  assert.equal(o.claude.attachments.length, 0, "nothing was started");

  const pi = o.source.open(o.root);
  await assert.rejects(o.source.startAgent(pi, "Bo", "pi", []), /opened for claude, not pi/, "a session runs the harness it was opened for");
  await assert.rejects(o.source.startAgent("sdk:0000000000000000", "Cy", "claude", []), /not a session waiting to start/);
});

test("a claude that refuses to start is an AgentStartingError and its record ends, with why", async (t) => {
  const o = scripted(t, { init: "fail" });
  const handle = o.source.open(o.root);
  await assert.rejects(o.source.startAgent(handle, "Ada", "claude", []), AgentStartingError);
  const r = record(o.sessions, handle);
  assert.equal(r.state, "ended");
  assert.match(r.error ?? "", /did not start/);
  assert.deepEqual(o.source.live(), []);
});

test("closing ends the session safely and its record; renaming keeps the new name in the record", async (t) => {
  const o = scripted(t);
  const handle = o.source.open(o.root);
  await o.source.startAgent(handle, "Ada", "claude", []);
  await o.source.rename(handle, "Ada Lovelace");
  assert.equal(o.source.live()[0]?.name, "Ada Lovelace");
  assert.equal(record(o.sessions, handle).name, "Ada Lovelace");

  await o.source.closePane(handle);
  assert.deepEqual(o.source.live(), []);
  assert.equal(record(o.sessions, handle).state, "ended");
  assert.ok(o.claude.latest().inputEnded(), "claude's input closed: it exits once its turn is over");
  await o.source.closePane(handle);

  const unstarted = o.source.open(o.root);
  await o.source.closePane(unstarted);
  assert.equal(record(o.sessions, unstarted).state, "ended", "a session closed before it started ends too");
});

test("a session whose claude goes is cut, not live, and a delivery waiting on its receipt stays the office's", async (t) => {
  const o = scripted(t, { onInput: (_m, at) => { at.emit(state("running")); setTimeout(() => at.fail(new Error("claude crashed")), 50); } });
  const handle = o.source.open(o.root);
  await o.source.startAgent(handle, "Ada", "claude", []);
  await assert.rejects(o.source.prompt(handle, "hello", { by: "founder" }), AgentStartingError, "no receipt and no transcript: requeued");
  assert.deepEqual(o.source.live(), []);
  assert.equal(record(o.sessions, handle).state, "cut", "cut: it resumes by id");
});

test("stopping the office lets every session go to its keeper without ending it", async (t) => {
  const o = scripted(t);
  const handle = o.source.open(o.root);
  await o.source.startAgent(handle, "Ada", "claude", []);
  o.source.stop();
  assert.deepEqual(o.detached, [handle.slice(4)]);
  assert.equal(o.claude.latest().inputEnded(), false, "its input stays open: the session runs on");
  assert.equal(record(o.sessions, handle).state, "idle", "still live, for the next office");
});

test("statuses: a waiting permission or an error is blocked, the turn and its ends are working, cut and ended are not live", () => {
  assert.deepEqual((["starting", "idle", "working", "needs-you", "stopping", "error", "cut", "ended"] as const).map(statusOf),
    ["working", "idle", "working", "blocked", "working", "blocked", null, null]);
});

test("beside herdr: each handle goes to its own backend, live is both, and what is herdr's alone stays herdr's", async (t) => {
  const o = scripted(t);
  const herdr = fakeHerdr({ live: [{ paneId: "p1", harness: "claude", sessionId: "s1", cwd: o.root, status: "idle", title: null, name: "Samir" }] });
  let closed: string[] = [];
  herdr.source.closePane = async (pane) => { closed.push(pane); };
  const both = new AgentSources(herdr.source, o.source);
  const handle = o.source.open(o.root);
  await both.startAgent(handle, "Ada", "claude", []);

  assert.deepEqual(both.live().map((l) => [l.paneId, l.name]), [["p1", "Samir"], [handle, "Ada"]]);
  await both.prompt("p1", "to the pane");
  await both.prompt(handle, "to the session", { by: "founder" });
  assert.deepEqual(herdr.typed, [{ paneId: "p1", text: "to the pane" }], "herdr types only to its pane");
  assert.equal(input(o.claude.latest().inputs[0]!), "to the session");
  assert.equal(await both.canPrompt("p1"), true, "herdr without a delivery guard: as before");

  assert.equal(both.openPane, undefined, "herdr's optional pane methods are here only when herdr has them");
  assert.equal(both.openConversation, undefined);
  herdr.source.openConversation = async () => {};
  const withPanes = new AgentSources(herdr.source, o.source);
  await assert.rejects(withPanes.openConversation!(handle), /no pane to open/);

  herdr.state.up = false;
  assert.equal(both.available(), false, "herdr not answering: who runs there is unknown, so nobody may be failed as gone");
  await both.closePane("p1");
  await both.closePane(handle);
  assert.deepEqual(closed, ["p1"]);
  assert.equal(record(o.sessions, handle).state, "ended");
  closed = [];
});

test("a message to an SDK session is delivered like any other, said by its sender: an agent as a peer, the founder as the human", async (t) => {
  const s = scripted(t);
  const { dir, db, inbox } = tempOffice(t, { prefix: "sdk-messages" });
  const herdr = fakeHerdr();
  herdr.live.push({ paneId: "p-samir", harness: "claude", sessionId: "samir", cwd: dir, status: "idle", title: null, name: null });
  const sessions = new SdkSessions(db, join(s.root, "office-sessions"));
  const source = new SdkSource(sessions, { runtime: { person: async () => nobody(s.root), connect: async () => ({ detach: () => {} }), query: s.claude.query }, receiptMs: 2000 });
  const world = new World(db, new AgentSources(herdr.source, source), () => inbox.state());
  const handle = source.open(dir);
  await source.startAgent(handle, "Ada", "claude", []);

  const ada = world.state().agents.find((a) => a.paneId === handle);
  assert.ok(ada, "the session is seated in the office by its handle");
  assert.ok(!JSON.stringify(world.state()).includes(record(sessions, handle).sessionId!), "and the world never carries its raw session id");
  const samir = world.resolve({ harness: "claude", sessionId: "samir", cwd: dir });
  const said = world.messages.say(samir, { to: ada.name, text: "Can you take the search page?" });
  await world.messages.deliver(world.state());
  assert.equal(world.messages.message(said.id).deliveries[0]!.state, "delivered");
  assert.deepEqual(herdr.typed, [], "nothing typed into a pane");
  const [first] = s.claude.latest().inputs;
  assert.match(input(first!), /Can you take the search page\?/);
  assert.deepEqual(first!.origin, { kind: "peer", from: `office:${samir.id}`, fromMode: "prompting" });

  world.messages.tell(ada.id, { text: "Thanks, Ada." });
  await world.messages.deliver(world.state());
  const second = s.claude.latest().inputs[1]!;
  assert.match(input(second), /Thanks, Ada\./);
  assert.deepEqual(second.origin, { kind: "human" }, "the founder's own words");
});

test("who said a prompt of several messages: one agent, or the founder, only when every message is theirs; else the office", () => {
  const agent = (id: string) => ({ fromAgentId: id, fromOffice: false });
  const founder = { fromAgentId: null, fromOffice: false };
  const office = { fromAgentId: null, fromOffice: true };
  assert.deepEqual(saidBy([agent("a1"), agent("a1")]), { by: "agent", agentId: "a1" });
  assert.deepEqual(saidBy([founder, founder]), { by: "founder" });
  assert.deepEqual(saidBy([agent("a1"), agent("a2")]), { by: "office", about: "messages" });
  assert.deepEqual(saidBy([founder, office]), { by: "office", about: "messages" }, "an office notice is never the founder's words");
  assert.deepEqual(saidBy([founder, agent("a1")]), { by: "office", about: "messages" }, "nor is an agent's beside them");
  assert.deepEqual(saidBy([office]), { by: "office", about: "messages" });
});

// ── through a real keeper ───────────────────────────────────────────────────────────────────────────────────────

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null;
  } catch {
    return null;
  }
}

test("the office restarts: its session is reattached under the same handle and name, takes the next prompt, and ends when closed", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ks-")));
  const home = join(root, "h");
  const cwd = join(root, "w");
  mkdirSync(home);
  mkdirSync(cwd);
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
  const person = async (): Promise<Person> => ({
    executable: FAKE_CLAUDE,
    env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: join(root, "claude.log") },
    home,
    rules: RULES,
  });
  const office = () => new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });

  const first = office();
  const handle = first.open(cwd);
  handles.push(handle);
  await first.startAgent(handle, "Ada", "claude", ["--model", "claude-haiku-5-5"]);
  await first.prompt(handle, "hi", { by: "founder" });
  await until(() => first.live()[0]?.status === "idle", "the first turn to end");
  const keeper = readKeeperRecord(sessions.folder(handle.slice(4)))!;
  first.stop();

  const second = office();
  await second.start();
  assert.deepEqual(second.live().map((l) => [l.paneId, l.name, l.status]), [[handle, "Ada", "idle"]], "the same agent: its identity is its handle and name");
  assert.equal(readKeeperRecord(sessions.folder(handle.slice(4)))!.pid, keeper.pid, "the same keeper and claude");
  await second.prompt(handle, "again", { by: "founder" });
  await until(() => second.live()[0]?.status === "idle", "the second turn to end");

  await second.closePane(handle);
  assert.equal(sessions.get(handle.slice(4))!.state, "ended");
  await until(() => !alive(keeper.pid), "the keeper to exit once claude has");
});

test("a session the office resumes runs on the prompt its start composes: claude is told not to send the conversation's first one again", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kp-")));
  const home = join(root, "h");
  const cwd = join(root, "w");
  const log = join(root, "claude.log");
  mkdirSync(home);
  mkdirSync(cwd);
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
  const person = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: log }, home, rules: RULES });
  const office = new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
  type Prompt = { system?: string[]; append?: string; snapshot?: boolean };
  // The system prompt claude itself was handed, as each harness the keeper started read it in its initialize.
  const handed = async (handle: string): Promise<Prompt> => {
    await until(() => !!readKeeperRecord(sessions.folder(handle.slice(4)))?.harness, "claude to run");
    const pid = readKeeperRecord(sessions.folder(handle.slice(4)))!.harness!.pid;
    const read = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { pid: number; request?: string; prompt?: Prompt }) : [])
      .find((l) => l.pid === pid && l.request === "initialize");
    await until(() => !!read(), "claude to be initialized");
    return read()!.prompt!;
  };
  // One conversation started, then started again by the office on its id with another brief.
  const twice = async (name: string, seat: { seat?: "lead" }, extra: string[]) => {
    const first = office.open(cwd, seat);
    handles.push(first);
    await office.startAgent(first, name, "claude", ["--model", "claude-haiku-5-5", "--append-system-prompt", "First brief.", ...extra]);
    const fresh = await handed(first);
    await office.prompt(first, "hi", { by: "founder" });
    await until(() => office.live().find((l) => l.paneId === first)?.status === "idle", "the first turn to end");
    const sessionId = sessions.get(first.slice(4))!.sessionId!;
    await office.closePane(first);
    const again = office.open(cwd, { ...seat, sessionId });
    handles.push(again);
    await office.startAgent(again, name, "claude", ["--model", "claude-haiku-5-5", "--append-system-prompt", "Second brief.", ...extra]);
    const resumed = await handed(again);
    const argv = execFileSync("ps", ["-ww", "-o", "command=", "-p", String(readKeeperRecord(sessions.folder(again.slice(4)))!.harness!.pid)], { encoding: "utf8" });
    assert.match(argv, new RegExp(`--resume[ =]${sessionId}\\b`), `${name}: the same conversation`);
    await office.closePane(again);
    return { fresh, resumed };
  };

  const crew = await twice("Ada", {}, []);
  assert.equal(crew.fresh.snapshot, undefined, "a new conversation lets claude record its first prompt");
  assert.match(crew.fresh.append ?? "", /First brief\./);
  assert.equal(crew.resumed.snapshot, false, "a resume tells claude not to send the recorded one");
  assert.match(crew.resumed.append ?? "", /Second brief\./, "a crew member's brief, as composed now");
  assert.doesNotMatch(crew.resumed.append ?? "", /First brief/);

  const lead = await twice("lead-orbit", { seat: "lead" }, officeToolsFlags());
  assert.equal(lead.fresh.snapshot, undefined);
  assert.equal(lead.resumed.snapshot, false);
  assert.match((lead.resumed.system ?? []).join("\n"), /Second brief\./, "a lead's whole prompt, its brief as composed now");
  assert.doesNotMatch((lead.resumed.system ?? []).join("\n"), /First brief/);
});
