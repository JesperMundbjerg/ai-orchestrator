import { test } from "node:test";
import assert from "node:assert/strict";
import { causes, compareRun, hookSlack, matchRun, runSummary, transcriptRuns } from "../scripts/lib/metrics-parity.ts";

// The parity proof's rules (scripts/lib/metrics-parity.ts) over a made-up transcript and a FysikLab record written the way
// FysikLab's hooks write one (space-app/lib/dev/metrics core.mjs metricsSummary). No real session or record is read here.

const T0 = Date.parse("2026-12-16T12:00:00Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();
const usage = { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 400 };
const lines = [
  { type: "user", promptSource: "typed", timestamp: at(100), message: { role: "user", content: "go" } },
  { type: "assistant", timestamp: at(1_000), message: { id: "m1", model: "claude-opus-5-5", usage, content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }] } },
  { type: "user", timestamp: at(31_000), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
  { type: "assistant", timestamp: at(40_000), message: { id: "m2", model: "claude-opus-5-5", usage, content: [{ type: "text", text: "done" }] } },
  { type: "system", subtype: "stop_hook_summary", timestamp: at(41_000) },
].map((l) => JSON.stringify(l));

/** FysikLab's record of the same run: its hooks ran ~80 ms before each row was written. */
function fysikRecord(over: Record<string, unknown> = {}) {
  return {
    startedAt: T0 + 20, updatedAt: T0 + 40_950, status: "idle", elapsedMs: 40_930, activeMs: 40_930, idleMs: 0,
    phases: { applyMs: 0, gatesMs: 30_060, reviewMs: 0, commitMs: 0, waitMs: 0, setupMs: 0, otherMs: 10_870 },
    worker: { input: 20, output: 40, cacheWrite: 60, cacheRead: 800, tokens: 120 }, childUsage: { total: 0, known: 0 }, children: [],
    turns: 1, toolUses: 1, gateInvocations: 1, gateScripts: { "npm test": { calls: 1, ms: 30_060 } },
    __state: { running: false, status: "idle" },
    ...over,
  };
}

test("a run measured from its transcript agrees with FysikLab's record within 5% or the floor, and exactly on tokens and counts", () => {
  const runs = transcriptRuns(lines);
  assert.equal(runs.length, 1);
  const office = matchRun(runs, T0 + 20);
  assert.ok(office, "the run is matched to FysikLab's by its prompt, 80 ms apart");
  const results = compareRun(fysikRecord(), runSummary(office));
  assert.deepEqual(results.filter((r) => !r.agrees), []);
  assert.equal(results.find((r) => r.field === "worker.tokens")!.office, 120, "cache reads are not tokens on either side");
  assert.equal(results.find((r) => r.field === "worker.cacheRead")!.office, 800);
});

test("a difference is explained only by a cause the records show; one with none is left unexplained", () => {
  const office = runSummary(transcriptRuns(lines)[0]!);
  // FysikLab's SessionEnd closed a run the transcript ended: its time runs on with no row.
  const ended = fysikRecord({ status: "interrupted", updatedAt: T0 + 600_000, elapsedMs: 599_980, activeMs: 599_980 });
  assert.ok(compareRun(ended, office).some((r) => !r.agrees));
  assert.deepEqual(causes(ended, office, T0 + 41_000), ["session ended mid-turn (SessionEnd hook, no transcript row)", "run still open in FysikLab after the transcript's last row"]);
  // An unnamed SubagentStop with no record: FysikLab counts a child the office cannot.
  const ghost = fysikRecord({ childUsage: { total: 1, known: 0 }, children: [{ name: "unnamed-agent", usage: null }] });
  assert.deepEqual(causes(ghost, office, T0 + 41_000), ["FysikLab counts a child that left no record (a SubagentStop, unnamed, usage unknown)"]);
  // Tokens off with nothing to say why: no cause, so the parity run reports it as unexplained.
  const off = fysikRecord({ worker: { input: 21, output: 40, cacheWrite: 60, cacheRead: 800, tokens: 121 } });
  assert.ok(compareRun(off, office).some((r) => r.field === "worker.input" && !r.agrees));
  assert.deepEqual(causes(off, office, T0 + 41_000), []);
  assert.deepEqual(causes(fysikRecord(), null, T0 + 41_000), ["no matching prompt in the transcript"]);
});

test("hook timing is measured per call and capped; a call FysikLab closed at Stop is counted apart", () => {
  const office = transcriptRuns(lines)[0]!;
  const near = hookSlack({ t1: { startedAt: T0 + 920, endedAt: T0 + 30_980 } }, office);
  assert.deepEqual([near.slackMs, near.far, near.missedEnds], [100, 0, 0]);
  const missed = hookSlack({ t1: { startedAt: T0 + 920, endedAt: T0 + 41_000, interrupted: true } }, office);
  assert.deepEqual([missed.missedEnds, missed.missedMs], [1, 10_000]);
});
