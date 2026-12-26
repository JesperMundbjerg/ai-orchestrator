import { test } from "node:test";
import assert from "node:assert/strict";
import { runSummary, sessionEvents, type RunState, type SessionRuns } from "../src/server/metrics/measure.ts";
import { claudeLine, type ReaderState } from "../src/server/metrics/readers.ts";
import { gateKind, toolPhase } from "../src/server/metrics/phases.ts";

// How a Claude transcript is cut into runs and timed (metrics/readers.ts, measure.ts), where Claude Code runs its hooks.
// Made-up lines only.

const T0 = Date.parse("2026-12-16T12:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
/** Every run in a transcript of these rows, in order: the ones a later prompt closed and the last. */
function run(...rows: object[]): RunState[] {
  const runs: RunState[] = [], session: SessionRuns = { current: null }, state: ReaderState = { cwd: null };
  for (const row of rows) sessionEvents(session, claudeLine(JSON.stringify(row), state), { checks: [], scripts: [] }, (r) => runs.push(r));
  if (session.current) runs.push(session.current);
  return runs;
}
const typed = (s: number) => ({ type: "user", promptSource: "typed", timestamp: at(s), message: { role: "user", content: "go" } });
const stop = (s: number) => ({ type: "system", subtype: "stop_hook_summary", timestamp: at(s) });

test("a prompt typed while the agent works opens its run when it was queued; a notification absorbed mid-turn when it was absorbed", () => {
  const runs = run(
    typed(0),
    { type: "queue-operation", operation: "enqueue", timestamp: at(10), content: "and also this" },
    { type: "user", promptSource: "queued", timestamp: at(12), message: { role: "user", content: "and also this" } },
    { type: "queue-operation", operation: "enqueue", timestamp: at(20), content: "<agent-message from=\"x\">hi</agent-message>" },
    { type: "queue-operation", operation: "remove", reason: "absorbed_mid_turn", timestamp: at(25), content: "<agent-message from=\"x\">hi</agent-message>" },
    { type: "user", isMeta: true, timestamp: at(26), message: { role: "user", content: "a reminder the client added" } },
    stop(30),
  );
  assert.deepEqual(runs.map((r) => r.startedAt - T0), [0, 10_000, 25_000], "the queued line and the client's own line open nothing");
});

test("one message's calls run one after another unless all are safe to run beside each other", () => {
  const [serial] = run(
    typed(0),
    { type: "assistant", timestamp: at(1), message: { id: "m1", content: [
      { type: "tool_use", id: "a", name: "Bash", input: { command: "npm test" } },
      { type: "tool_use", id: "b", name: "Edit", input: {} },
    ] } },
    { type: "user", timestamp: at(11), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "ok" }] } },
    { type: "user", timestamp: at(15), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "ok" }] } },
    stop(16),
  );
  const s = runSummary(serial!);
  assert.deepEqual([s.phases.gatesMs, s.phases.applyMs], [10_000, 4_000], "the edit waited for the check and is timed from its end");
  const [parallel] = run(
    typed(0),
    { type: "assistant", timestamp: at(1), message: { id: "m1", content: [
      { type: "tool_use", id: "a", name: "Agent", input: {} },
      { type: "tool_use", id: "b", name: "Read", input: {} },
    ] } },
    { type: "user", timestamp: at(3), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "ok" }] } },
    { type: "user", timestamp: at(21), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "ok" }] } },
    stop(22),
  );
  assert.equal(runSummary(parallel!).phases.reviewMs, 20_000, "a child agent beside a read is review the whole time");
});

test("checks: npm scripts by name, a chain as one, the project's own check commands and common runners", () => {
  assert.deepEqual(gateKind("npm run typecheck && npm run test", [], ["typecheck", "test"]).script, "npm run typecheck && npm run test");
  assert.equal(toolPhase("bash", "make verify", ["make verify"]), "gatesMs");
  assert.equal(toolPhase("bash", "pytest -q"), "gatesMs");
  assert.equal(toolPhase("bash", "git commit -m x"), "commitMs");
  assert.equal(toolPhase("edit", ""), "applyMs");
});
