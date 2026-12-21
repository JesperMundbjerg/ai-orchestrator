// What the office shows a Claude agent in a terminal runs on: the model and effort Claude Code itself wrote in the
// session's transcript. Records are shaped like Claude Code 2.1's.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeModel } from "../src/server/activity.ts";
import { openDatabase } from "../src/server/db.ts";
import { Efforts } from "../src/server/effort.ts";
import { claudeTranscript, SessionFiles } from "../src/server/models.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { InboxState } from "../src/shared/types.ts";

const START = Date.parse("2026-12-21T21:00:00.000Z");
/** `s`: seconds after START. */
const stamp = (s: number) => new Date(START + s * 1000).toISOString();
const reply = (s: number, model: string, effort?: string, extra: object = {}) =>
  ({ type: "assistant", isSidechain: false, timestamp: stamp(s), message: { model, content: [] }, ...(effort ? { effort, perTurnEffort: effort } : {}), ...extra });
const user = (s: number, content: string) => ({ type: "user", isSidechain: false, timestamp: stamp(s), message: { role: "user", content } });
const switched = (s: number, to: string) => [
  user(s, `<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args></command-args>`),
  user(s, `<local-command-stdout>Set model to \`${to}\` and saved as your default for new sessions</local-command-stdout>`),
];
const ended = { type: "cost-state", sessionId: "c1", totalCostUSD: 1 };
const lines = (entries: object[]) => entries.map((e) => `${JSON.stringify(e)}\n`).join("");

/** One Claude agent in a terminal, its transcript, and the office over them, `at` seconds after START. */
function office(t: TestContext, ...entries: object[]) {
  const root = mkdtempSync(join(tmpdir(), "agent-model-effort-"));
  mkdirSync(join(root, "-repo"));
  const transcript = join(root, "-repo", "c1.jsonl");
  writeFileSync(transcript, lines(entries));
  const live: LiveAgent[] = [{ paneId: "p1", harness: "claude", sessionId: "c1", cwd: "/no-such-model-test", status: "idle", title: null, name: "ada" }];
  const db = openDatabase(":memory:");
  let clock = START;
  const source = { available: () => true, live: () => live, prompt: async () => {} } as unknown as AgentSource;
  const world = new World(db, source, () => ({ tasks: [], items: [], projects: [] }) as unknown as InboxState, () => new Date(clock), new SessionFiles({ claude: root, codex: join(root, "none") }));
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  return {
    world, live, transcript,
    write: (...more: object[]) => appendFileSync(transcript, lines(more)),
    at: (s: number) => { clock = START + s * 1000; return world.state().agents[0]!; },
    /** What the installed hook posts as a session starts, resumes or is compacted. */
    hook: (s: number, input: Record<string, unknown>) => { clock = START + s * 1000; world.report({ harness: "claude", sessionId: "c1", cwd: "/no-such-model-test" }, [], null, () => claudeModel(input)); },
  };
}

test("a Claude agent in a terminal shows the effort its latest reply ran at, and offers no control over it", (t) => {
  const o = office(t, reply(1, "claude-opus-5-5", "high"));
  const agent = o.at(2);
  assert.deepEqual(agent.model, { id: "claude-opus-5-5", label: "Opus 5.5" });
  assert.deepEqual(agent.effort, { current: "high", request: null });
  assert.equal(agent.capabilities?.changeEffort, undefined);
  assert.match(agent.capabilities?.effortUnavailable ?? "", /also changes your defaults/);
  assert.throws(() => o.world.setEffort(agent.id, "low"), /no session-only effort control/);

  o.write(user(20, "go on"), reply(21, "claude-opus-5-5", "xhigh"));
  assert.equal(o.at(30).effort?.current, "xhigh", "a change shows with the next reply");
});

test("a /model switch shows before the next reply, though a hook named the old model as the session started", (t) => {
  const o = office(t, reply(1, "claude-opus-5-5", "high"));
  o.hook(2, { model: "claude-opus-5-5" });
  assert.equal(o.at(3).model?.label, "Opus 5.5");
  o.write(...switched(10, "claude-opus-5-6"));
  const idle = o.at(20);
  assert.deepEqual(idle.model, { id: "claude-opus-5-6", label: "Opus 5.6" });
  assert.deepEqual(idle.effort, { current: null, request: null }, "each model has its own effort: not said until it replies");
  o.write(reply(40, "claude-opus-5-6", "medium"));
  assert.equal(o.at(50).effort?.current, "medium");
  assert.equal(o.at(50).model?.label, "Opus 5.6");
});

test("a session started on another model than its transcript's shows that model, without the old one's effort", (t) => {
  const o = office(t, reply(1, "claude-opus-5-5", "high"));
  o.hook(60, { model: "claude-sonnet-5-5" });
  assert.equal(o.at(61).model?.label, "Sonnet 5.5");
  assert.equal(o.at(61).effort?.current, null);
  // The replies leave out the context size the hook gives: the same model, told more exactly.
  o.hook(70, { model: "claude-sonnet-5-5[1m]" });
  o.write(reply(80, "claude-sonnet-5-5", "medium"));
  assert.equal(o.at(90).model?.label, "Sonnet 5.5 (1M)");
  assert.equal(o.at(90).effort?.current, "medium");
});

test("what a turn's end reads in the transcript is no newer than the transcript says", (t) => {
  const o = office(t, reply(1, "claude-opus-5-5", "high"));
  o.hook(30, { hook_event_name: "Stop", transcript_path: o.transcript });
  o.write(...switched(20, "claude-opus-5-6"));
  assert.equal(o.at(45).model?.label, "Opus 5.6");
});

test("an effort nothing says is not reported, never the last one known", (t) => {
  const read = (...entries: object[]) => {
    const file = join(mkdtempSync(join(tmpdir(), "agent-model-effort-")), "c1.jsonl");
    t.after(() => rmSync(join(file, ".."), { recursive: true, force: true }));
    writeFileSync(file, lines(entries));
    const { model, effort } = claudeTranscript(file);
    return [model?.id ?? null, effort];
  };
  const high = reply(1, "claude-opus-5-5", "high");
  assert.deepEqual(read(high, ended), ["claude-opus-5-5", null], "a session that ended may be resumed at another effort");
  assert.deepEqual(read(high, ended, reply(9, "claude-opus-5-5", "medium")), ["claude-opus-5-5", "medium"]);
  assert.deepEqual(read(high, reply(9, "claude-haiku-4-5")), ["claude-haiku-4-5", null], "a model without an effort");
  assert.deepEqual(read(high, reply(9, "claude-opus-5-5", "High\n/exit")), ["claude-opus-5-5", null], "not a level");
  assert.deepEqual(read(high, reply(9, "<synthetic>", undefined, { perTurnEffort: "low" })), ["claude-opus-5-5", "high"], "a reply Claude Code made up itself says nothing");
  assert.deepEqual(read(high, reply(9, "claude-haiku-4-5", "low", { isSidechain: true })), ["claude-opus-5-5", "high"], "nor does a helper's");
  assert.deepEqual(read(high, ...switched(9, "Opus 5.6")), [null, null], "a pick told by its name has no id to give");
  assert.deepEqual(read(high, user(9, "it printed <local-command-stdout>Set model to `claude-fable-5-2`")), ["claude-opus-5-5", "high"], "a message that quotes a switch is not one");
  assert.deepEqual(read(user(1, "hi")), [null, null]);
});

test("without a transcript a Claude agent's model and effort stay unknown, and another harness gets no effort from one", (t) => {
  const o = office(t);
  assert.equal(o.at(1).model, null);
  assert.deepEqual(o.at(1).effort, { current: null, request: null });
  o.live[0] = { ...o.live[0]!, harness: "pi", sessionId: "/no/such/pi.jsonl" };
  assert.equal(o.at(20).effort, undefined);
});

test("the level the office held is not said for a session that has moved to a terminal", () => {
  const efforts = new Efforts();
  efforts.held("claude", "c1", "high", ["low", "high"], 0);
  assert.equal(efforts.view("claude", "c1", 20_000, "low").effort?.current, "low");
  assert.equal(efforts.view("claude", "c1", 20_000, "low").capabilities.changeEffort, undefined);
  assert.equal(efforts.view("claude", "c1", 20_000, null).effort?.current, null);
});

test("an idle agent's switch redraws the office at its next reaction, once", async (t) => {
  const o = office(t, reply(1, "claude-opus-5-5", "high"));
  const redraws: string[] = [];
  o.at(1);
  await o.world.react();
  o.world.onChange = (reason) => void redraws.push(reason);
  o.at(20);
  await o.world.react();
  assert.deepEqual(redraws, [], "nothing changed");
  o.write(...switched(21, "claude-opus-5-6"));
  o.at(40);
  await o.world.react();
  assert.deepEqual(redraws, ["activity"]);
  o.at(60);
  await o.world.react();
  assert.deepEqual(redraws, ["activity"]);
});
