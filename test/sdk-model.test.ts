// The model a running Claude session in the office is on, changed live (`inbox agent model NAME MODEL`, POST
// /api/world/agent-model, World.setModel → SdkSource.setModel → ClaudeDriver.setModel): in the same claude, a running turn
// going on; kept on its record, so a reattach reads it and a resume starts on it; refused with claude's own words, changing
// nothing; and offered (`capabilities.changeModel`) only where it works. The office shows the model each of its Claude sessions
// really runs (`WorldAgent.model`), by id and version, never an alias, and a changed one at once. Claude is the scripted stand-in, or the fake one behind a real keeper: no model.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type TestContext, test } from "node:test";
import { type AgentSource } from "../src/server/agent-source.ts";
import { AgentSources } from "../src/server/agent-sources.ts";
import { crewCatalog } from "../src/server/crewtree.ts";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import type { QueryFn } from "../src/server/sdk/claude-driver.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { Moves } from "../src/server/sdk/move.ts";
import { keeperRuntime, type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { type LiveAgent, World } from "../src/server/world.ts";
import type { WorldAgent } from "../src/shared/types.ts";
import { listenMade, noPresence } from "./helpers.ts";
import { alive, until } from "./keeper-helpers.ts";
import { init, scriptedClaude, state } from "./scripted-claude.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const SID = "6f1c2b9e-0d3a-4c51-9a7e-2b8f4d0e1a33";
const OPUS = "claude-opus-5-6";

/** The levels claude was asked for while it ran. */
const efforts = (o: { claude: ReturnType<typeof scriptedClaude> }) => o.claude.latest().flagSettings.map((x) => (x as { effortLevel?: string }).effortLevel);

/** An office on the scripted claude, with one agent in a terminal (Bob) and one session of its own (Ada), mid-turn. */
async function office(t: TestContext, start = ["--model", "opus", "--effort", "medium"]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sm-")));
  const home = join(root, "home");
  const cwd = join(root, "repo");
  mkdirSync(cwd, { recursive: true });
  // Ada's conversation, as claude records it: a resume needs it.
  const folder = join(home, ".claude", "projects", encodeClaudeProjectDir(cwd));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${SID}.jsonl`), `${JSON.stringify({ type: "user", sessionId: SID })}\n`);
  const db = openDatabase(":memory:");
  const sessions = new SdkSessions(db, join(root, "s"));
  const claude = scriptedClaude();
  const lowered: string[] = [];
  // What claude says to a change of model: taken, refused in its own words, or no answer yet.
  const answer = { how: "takes" as "takes" | "refuses" | "hangs", release: () => {} };
  const query: QueryFn = (input) => {
    const q = claude.query(input);
    const take = q.setModel.bind(q);
    return Object.assign(q, { setModel: async (model?: string) => {
      if (answer.how === "refuses") throw new Error(`Model '${model}' not found`);
      if (answer.how === "hangs") await new Promise<void>((done) => (answer.release = done));
      return take(model);
    } });
  };
  const person: Person = { executable: "/nonexistent/claude", env: { HOME: home, PATH: "/usr/bin:/bin" }, home, rules: RULES };
  const sdk = new SdkSource(sessions, {
    runtime: { person: async () => person, connect: async () => ({ detach: () => {} }), query },
    receiptMs: 2000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 }, release: { releaseMs: 20, pollMs: 5 }, modelMs: 200,
    lowered: (at, how) => void lowered.push(`${at === handle ? "Ada" : at} ${how}`),
  });
  const bob: LiveAgent = { paneId: "p1", harness: "claude", sessionId: "s-bob", cwd, status: "idle", title: null, name: "bob-pane" };
  const herdr = { available: () => true, live: () => [bob], prompt: async () => {}, notify: async () => {} } as unknown as AgentSource;
  const inbox = new Inbox(db, join(root, "files"), noPresence);
  const world = new World(db, new AgentSources(herdr, sdk), () => inbox.state());
  t.after(() => { sdk.stop(); db.close(); rmSync(root, { recursive: true, force: true }); });

  const handle = sdk.open(cwd, { sessionId: SID });
  await sdk.startAgent(handle, "lungjoin", "claude", start);
  claude.latest().emit(state("running"));
  await until(() => sdk.live()[0]?.status === "working", "Ada's turn to run");
  const ada = () => world.state().agents.find((a) => a.paneId === handle)!;
  // As the office has them: names of its own, beside the one a session was started under. Bob first: the office may have
  // drawn "Ada" for him, and never draws "Bob".
  world.updateAgent(world.state().agents.find((a) => a.paneId === "p1")!.id, { name: "Bob" });
  world.updateAgent(ada().id, { name: "Ada" });
  const record = () => sessions.get(handle.slice(4))!;
  /** A reply's message, as claude streams one per block: from `model`, in the reply `id`; a subagent's names its parent call. */
  const reply = (model: string, id: string, parent: string | null = null) =>
    claude.latest().emit({ type: "assistant", message: { id, model, role: "assistant", content: [{ type: "text", text: "…" }] }, parent_tool_use_id: parent, session_id: SID, uuid: randomUUID() } as never);
  return { reply, root, cwd, db, sessions, claude, answer, sdk, inbox, world, handle, ada, record, lowered };
}

test("a running session's model is changed mid-turn, by its office name, its session's name or its id, in the same claude, and its record keeps it", async (t) => {
  const o = await office(t);
  assert.equal(o.ada().capabilities?.changeModel?.current, "opus", "the model it was started on");
  assert.ok(o.ada().capabilities?.changeModel?.models.some((m) => m.id === "opus" && m.label === "Opus 5.6"), "what the office offers");

  assert.deepEqual(await o.world.setModel("ada", OPUS), { ok: true, agentName: "Ada", model: OPUS, was: "opus" });
  assert.deepEqual(o.claude.latest().models, [OPUS], "claude was asked once");
  assert.deepEqual([o.claude.attachments.length, o.claude.latest().closed(), o.claude.latest().interrupts()], [1, false, 0], "the same claude, not stopped");
  assert.equal(o.ada().status, "working", "its turn goes on");
  assert.equal(o.ada().capabilities?.changeModel?.current, OPUS, "the office shows it at once");
  assert.equal(o.record().model, OPUS);
  assert.equal(o.record().effort, "medium", "its effort is left alone");

  assert.deepEqual(await o.world.setModel("lungjoin", "sonnet"), { ok: true, agentName: "Ada", model: "sonnet", was: OPUS }, "by the name its session was started under");
  assert.equal((await o.world.setModel(o.ada().id, "claude-haiku-5-5")).was, "sonnet", "by id");
});

test("a session above Opus 5.6's highest effort is brought down before it changes to Opus, by alias or id, and says so; back up when claude refuses the model", async (t) => {
  for (const to of ["opus", OPUS]) {
    const o = await office(t, ["--model", "fable", "--effort", "xhigh"]);
    assert.ok(o.ada().capabilities?.changeEffort?.levels.includes("max"), "Fable has no limit");
    o.answer.how = "refuses";
    await assert.rejects(o.world.setModel("Ada", to), /did not take the model/);
    assert.deepEqual(efforts(o), ["high", "xhigh"], "down first, and back since it stays on Fable");
    assert.deepEqual([o.record().model, o.record().effort], ["fable", "xhigh"]);

    o.answer.how = "takes";
    assert.deepEqual(await o.world.setModel("Ada", to), { ok: true, agentName: "Ada", model: to, was: "fable", effort: "high" });
    assert.deepEqual(efforts(o), ["high", "xhigh", "high"]);
    assert.deepEqual([o.record().model, o.record().effort], [to, "high"], "its next start is at high too");
    assert.deepEqual(o.ada().capabilities?.changeEffort?.levels, ["low", "medium", "high"], "nothing above is offered now");
    assert.throws(() => o.world.setEffort(o.ada().id, "max"), /Opus 5\.6 runs at high effort at most, on every team, so not at max: choose high or lower/);
    assert.deepEqual(o.lowered, [], "whoever asked for the model is told in the answer");
  }
});

test("a session whose model claude only names as it runs is brought down when that is Opus 5.6, said once", async (t) => {
  const o = await office(t, ["--effort", "max"]);
  assert.deepEqual(efforts(o), [], "its model is not known yet");
  o.claude.latest().emit(init(OPUS) as never);
  await until(() => o.record().effort === "high", "it to be brought down");
  o.reply(OPUS, "m1");
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(efforts(o), ["high"]);
  assert.deepEqual(o.lowered, ["Ada at high effort, not max as before (Opus 5.6 runs at high at most)"]);
});

test("a session from before the rule, running Opus 5.6 at xhigh, is brought down when the next office reattaches it, and one cut resumes at high", async (t) => {
  const o = await office(t);
  o.sessions.setEffort(o.record().id, "xhigh");
  o.sdk.stop();
  const said: string[] = [];
  const next = new SdkSource(o.sessions, { runtime: { person: async () => ({ executable: "/nonexistent/claude", env: { HOME: join(o.root, "home"), PATH: "/usr/bin:/bin" }, home: join(o.root, "home"), rules: RULES }), connect: async () => ({ detach: () => {} }), query: o.claude.query }, lowered: (_s, how) => void said.push(how) });
  t.after(() => next.stop());
  o.sessions.recover = () => ({ running: [o.record()], cut: [], ended: [], signalled: [], refused: [], away: [] }) as never;
  await next.start();
  await until(() => o.record().effort === "high", "the reattached session to be brought down");
  assert.deepEqual(efforts(o), ["high"], "in the claude that runs");
  assert.equal(said.length, 1);
  next.stop();
  await next.start();
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(said.length, 1, "nothing more to say at the restart after that");

  // Cut at a level from before, as a reboot leaves it.
  o.sessions.setEffort(o.record().id, "max");
  o.claude.latest().fail(new Error("claude crashed"));
  await until(() => o.record().state === "cut", "the session to be cut");
  const agent = { id: "a1", name: "Ada", harness: "claude", role: "member", status: "offline", paneId: null, teamId: null, model: null } as unknown as WorldAgent;
  o.db.prepare("UPDATE sdk_sessions SET agent_id = 'a1' WHERE id = ?").run(o.handle.slice(4));
  const moved: string[] = [];
  await new Moves({ terminal: null, office: next, agents: () => [agent], preview: () => false, lowered: (a, how) => void moved.push(`${a.name} ${how}`) }).resumeCut(o.record());
  assert.equal(o.claude.latest().options.effort, "high");
  assert.deepEqual(moved, ["Ada at high effort, not max as before (Opus 5.6 runs at high at most)"]);
});

test("the office shows the model a session of its own really runs, by id and version: never its alias, a changed one at once, and whatever its replies come from", async (t) => {
  const o = await office(t);
  const shown = () => o.ada().model;
  const settle = () => new Promise((done) => setTimeout(done, 30));
  assert.equal(shown(), null, "started on opus, and claude has not said which that is");
  o.claude.latest().emit(init("claude-opus-5-5") as never);
  await settle();
  assert.deepEqual(shown(), { id: "claude-opus-5-5", label: "Opus 5.5" }, "claude says the model it begins the turn on, and the office just read is not shown again");

  o.reply("claude-opus-5-5", "m1");
  assert.equal((await o.world.setModel("Ada", OPUS)).was, "claude-opus-5-5", "what it ran, not the alias on its record");
  assert.deepEqual(shown(), { id: OPUS, label: "Opus 5.6" }, "at once");
  o.reply("claude-opus-5-5", "m1");
  o.reply("claude-haiku-4-5-20251001", "h1", "toolu_task");
  o.reply("<synthetic>", "s1");
  await settle();
  assert.equal(shown()?.id, OPUS, "the rest of the reply being written, a subagent's and claude's own notice change nothing");
  o.reply(OPUS, "m2");
  o.reply("claude-sonnet-5-5", "m3");
  await until(() => shown()?.id === "claude-sonnet-5-5", "a reply from another model (claude fell back) to be shown");

  o.answer.how = "refuses";
  await assert.rejects(o.world.setModel("Ada", "claude-opus-9-9"));
  assert.equal(shown()?.id, "claude-sonnet-5-5", "a refused one is never shown");
  o.answer.how = "takes";
  await o.world.setModel("Ada", "opus");
  assert.equal(shown(), null, "an alias says no version");
  o.claude.latest().emit(init(OPUS) as never);
  await until(() => shown()?.id === OPUS, "the next turn to say what the alias runs");
  assert.equal(o.record().model, "opus", "the record keeps what was asked");
});

test("what a hook or a transcript said of an office session's agent never stands in for what the session itself says it runs", async (t) => {
  const o = await office(t);
  const said = { id: "claude-sonnet-5-5", label: "Sonnet 5.5" };
  // As a hook reported it for its conversation, and as its transcript still says.
  assert.deepEqual(o.world.report({ harness: "claude", sessionId: SID }, [{ kind: "model", model: said }]), { ok: true });
  writeFileSync(join(o.root, "home", ".claude", "projects", encodeClaudeProjectDir(o.cwd), `${SID}.jsonl`), `${JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { model: said.id, content: [] } })}\n`);
  assert.equal(o.ada().model, null, "claude has not said, so it is not known: never the old one");
  o.claude.latest().emit(init(OPUS) as never);
  await until(() => o.ada().model !== null, "claude to say it");
  assert.deepEqual(o.ada().model, { id: OPUS, label: "Opus 5.6" });
});

test("a change claude took but whose replies still come from the old model is not shown as made", async (t) => {
  const o = await office(t);
  o.claude.latest().emit(init("claude-opus-5-5") as never);
  await until(() => o.ada().model !== null, "the first model");
  await o.world.setModel("Ada", OPUS);
  o.reply("claude-opus-5-5", "m1");
  o.reply("claude-opus-5-5", "m2");
  await until(() => o.ada().model?.id === "claude-opus-5-5", "the second reply on the old model to count");
});

test("a reply that dates its model's id is from the model shown, and the rest of one on the old model brings nothing back", async (t) => {
  const o = await office(t);
  o.claude.latest().emit(init("claude-haiku-4-5") as never);
  await until(() => o.ada().model !== null, "the first model");
  o.reply("claude-haiku-4-5-20251001", "m1");
  await o.world.setModel("Ada", OPUS);
  o.reply("claude-haiku-4-5-20251001", "m1");
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(o.ada().model?.id, OPUS);
});

test("a session cut after its model was changed resumes on the model it was changed to, not the one it was started on", async (t) => {
  const o = await office(t);
  await o.world.setModel("Ada", OPUS);
  o.claude.latest().fail(new Error("claude crashed"));
  await until(() => o.record().state === "cut", "the session to be cut");
  assert.equal(o.ada()?.capabilities?.changeModel, undefined, "nothing runs to change");
  const agent = { id: "a1", name: "Ada", harness: "claude", role: "member", status: "offline", paneId: null, teamId: null, model: null } as unknown as WorldAgent;
  o.db.prepare("UPDATE sdk_sessions SET agent_id = 'a1' WHERE id = ?").run(o.handle.slice(4));
  await new Moves({ terminal: null, office: o.sdk, agents: () => [agent], preview: () => false }).resumeCut(o.record());
  const again = o.claude.latest().options;
  assert.deepEqual([o.claude.attachments.length, again.resume, again.model], [2, SID, OPUS]);
});

test("a model claude refuses changes nothing and is told in claude's words; one it has not answered about is told as that, and kept once taken", async (t) => {
  const o = await office(t);
  o.answer.how = "refuses";
  await assert.rejects(o.world.setModel("Ada", "claude-opus-9-9"), (e: Error & { status?: number; code?: string }) =>
    e.status === 409 && e.code === "model_refused" && /Claude did not take the model claude-opus-9-9: Model 'claude-opus-9-9' not found/.test(e.message));
  assert.equal(o.record().model, "opus");
  assert.equal(o.ada().status, "working", "its turn goes on, on the model it had");

  o.answer.how = "hangs";
  await assert.rejects(o.world.setModel("Ada", OPUS), (e: Error & { code?: string }) => e.code === "model_unanswered" && /may still take it/.test(e.message));
  assert.equal(o.record().model, "opus", "not taken yet, so not recorded");
  o.answer.release();
  await until(() => o.record().model === OPUS, "the late answer to be recorded");
});

test("an agent in a terminal, nobody by the name, and what is no model id are refused before claude is asked", async (t) => {
  const o = await office(t);
  assert.equal(o.world.state().agents.find((a) => a.name === "Bob")!.capabilities?.changeModel, undefined, "a terminal's model is its own");
  await assert.rejects(o.world.setModel("Bob", OPUS), /Bob does not run in the office: change its model in its own terminal \(\/model\)/);
  await assert.rejects(o.world.setModel("Nobody", OPUS), /nobody called Nobody in the office/);
  for (const bad of ["--dangerously-skip-permissions", "opus 5.6", " "]) await assert.rejects(o.world.setModel("Ada", bad), /is not a model id/, bad);
  assert.deepEqual(o.claude.latest().models, []);
});

test("inbox agent model NAME MODEL changes it through the office and says what it was; a refusal is printed and exits 1", async (t) => {
  const o = await office(t);
  const { server, port } = await listenMade((p) => createInboxServer(o.inbox, null, { port: p, staticDir: null, world: o.world })) as { server: Server; port: number };
  t.after(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));
  const env: NodeJS.ProcessEnv = { ...process.env, INBOX_URL: `http://127.0.0.1:${port}` };
  for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "HERDR_PANE_ID", "PI_SESSION_FILE", "INBOX_SESSION_ID"]) delete env[k];
  const bin = fileURLToPath(new URL("../bin/inbox", import.meta.url));
  const inbox = (...args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
    execFile(process.execPath, [bin, ...args], { env, cwd: o.root }, (err, stdout, stderr) => resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
  });
  const done = await inbox("agent", "model", "Ada", OPUS);
  assert.deepEqual([done.code, o.record().model], [0, OPUS], done.out);
  assert.match(done.out, /^Ada runs on claude-opus-5-6 from its next request on, a running turn's included \(was opus\)\./);
  await o.world.setModel("Ada", "fable");
  o.world.setEffort(o.ada().id, "max");
  await until(() => o.record().effort === "max", "Fable at max");
  const down = await inbox("agent", "model", "Ada", "opus");
  assert.match(down.out, /Its effort came down to high, the highest that model may run at\./, down.out);
  o.answer.how = "refuses";
  const refused = await inbox("agent", "model", "Ada", "claude-opus-9-9");
  assert.equal(refused.code, 1);
  assert.match(refused.out, /Claude did not take the model claude-opus-9-9: Model 'claude-opus-9-9' not found/);
  assert.match((await inbox("agent", "model", "Ada")).out, /inbox agent model needs the agent and the model/);
});

test("through a real keeper, a session whose model was changed is reattached by the next office on it, the same claude running, and can be changed again", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "km-")));
  const home = join(root, "h");
  const work = join(root, "w");
  mkdirSync(home);
  mkdirSync(work);
  const log = join(root, "claude.log");
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  const person = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: log }, home, rules: RULES });
  const start = () => new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
  const first = start();
  const second = start();
  const third = start();
  let handle = "";
  t.after(() => {
    first.stop();
    second.stop();
    third.stop();
    const k = handle ? readKeeperRecord(sessions.folder(handle.slice(4))) : null;
    if (k?.harness && alive(k.harness.pid) && k.harness.start === startOf(k.harness.pid)) process.kill(-k.harness.pgid, "SIGKILL");
    if (k && alive(k.pid) && k.start === startOf(k.pid)) process.kill(k.pid, "SIGKILL");
    db.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  handle = first.open(work);
  await first.startAgent(handle, "Ada", "claude", ["--model", "opus"]);
  const claude = readKeeperRecord(sessions.folder(handle.slice(4)))!.harness!.pid;
  await first.setModel(handle, OPUS);
  first.stop();

  await second.start();
  assert.deepEqual(second.model(handle), { current: OPUS, runs: OPUS });
  await second.setModel(handle, "claude-haiku-5-5");
  assert.deepEqual(second.model(handle), { current: "claude-haiku-5-5", runs: "claude-haiku-5-5" });

  // On an alias, a third office reads what its last reply came from, before claude says anything to it.
  await second.setModel(handle, "opus");
  second.stop();
  const folder = join(home, ".claude", "projects", encodeClaudeProjectDir(work));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${sessions.get(handle.slice(4))!.sessionId}.jsonl`), `${JSON.stringify({ type: "assistant", message: { model: OPUS, content: [] } })}\n`);
  await third.start();
  assert.deepEqual(third.model(handle), { current: "opus", runs: OPUS });
  const lines = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(lines.filter((l) => l.request === "set_model").length, 3, "each reached claude");
  assert.equal(lines.filter((l) => l.started).length, 1, "one claude all along");
  assert.ok(alive(claude));
});

test("the crew guide names the version claude's opus runs", () => {
  const models = crewCatalog("/nonexistent").harnesses.find((h) => h.id === "claude")!.models;
  assert.deepEqual(models.filter((m) => /opus/.test(m.id)).map((m) => [m.id, m.label]), [["opus", "Opus 5.6"]]);
});

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null;
  } catch {
    return null;
  }
}
