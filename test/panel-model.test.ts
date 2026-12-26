import assert from "node:assert/strict";
import { test } from "node:test";
import { runsOn, runsOnTitle } from "../src/ui/world/panelModel.ts";

const effort = (current: string | null) => ({ current, request: null });

test("the agent panel names the model with its version, and the effort", () => {
  assert.deepEqual(runsOn({ model: { id: "claude-opus-5-6", label: "Opus 5.6" }, effort: effort("medium") }), { model: "Opus 5.6", effort: "medium effort" });
  const name = (id: string, label: string) => runsOn({ model: { id, label }, effort: effort(null) }).model;
  assert.equal(name("claude-opus-5-6", "Opus"), "Opus 5.6", "a label without the version takes it from the id");
  assert.equal(name("claude-opus-5-6[1m]", "Opus (1M)"), "Opus 5.6 (1M)", "a context size is no version");
  assert.equal(name("anthropic/claude-opus-5-6", "Claude Opus 5.6"), "Claude Opus 5.6", "a label that has it is kept");
  assert.equal(name("opus", "Opus"), "Opus (version not known yet)", "an alias says no version, so none is made up");
});

test("a model or effort nobody reported is said to be unknown", () => {
  assert.deepEqual(runsOn({ model: null, effort: undefined }), { model: "model not known yet", effort: "effort not known yet" });
  assert.equal(runsOn({ model: null, effort: effort(null) }).effort, "effort not known yet");
  assert.equal(runsOn({ model: null, effort: effort("high") }).effort, "high effort", "each is said on its own");
});

test("a member's row keeps the model's id and the effort in the title, and nothing for what is not known", () => {
  const model = { id: "claude-opus-5-6", label: "Opus 5.6" };
  assert.equal(runsOnTitle({ model, effort: effort("medium") }), "claude-opus-5-6 · medium effort");
  assert.equal(runsOnTitle({ model, effort: effort(null) }), "claude-opus-5-6");
  assert.equal(runsOnTitle({ model: null, effort: undefined }), undefined);
});
