// The run ledger names how each carried record was carried, and the editor offers only the pin and carry declarations
// graph validation accepts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { carriedText, carryChoices, withEvidence } from "../src/ui/pipelines/model.ts";
import { validateGraph } from "../src/server/pipelines/model.ts";
import type { PipelineCarriedFrom, PipelineGraph, PipelineNode } from "../src/shared/pipeline.ts";

const old = "a".repeat(40), next = "b".repeat(40);
const carried: PipelineCarriedFrom = { head: old, base: "c".repeat(40), patch: "d".repeat(64), evidenceId: "ev-1", round: 2 };

test("a carried record reads by its mode: same change, commits added X..Y, delta review X..Y", () => {
  assert.equal(carriedText(carried).label, "same change");
  assert.match(carriedText(carried).title, /identical \(patch dddddddddddd\)\. Original record ev-1\./);
  const added = carriedText({ ...carried, mode: "added-commits", added: { from: old, to: next, commits: 2 } });
  assert.equal(added.label, "commits added aaaaaaaaaa..bbbbbbbbbb");
  assert.match(added.title, /only added 2 commits \(aaaaaaaaaa\.\.bbbbbbbbbb\)/);
  const delta = carriedText({ ...carried, mode: "delta-review", added: { from: old, to: next, commits: 1 } });
  assert.equal(delta.label, "delta review aaaaaaaaaa..bbbbbbbbbb");
  assert.match(delta.title, /only aaaaaaaaaa\.\.bbbbbbbbbb \(1 commit\) still needs review/);
  for (const mode of ["added-commits", "delta-review"] as const)
    assert.equal(carriedText({ ...carried, mode, added: { from: next, to: next, commits: 0 } }).label, "same commits, rebased", `${mode} with nothing added`);
});

const graph = (node: PipelineNode): PipelineGraph => ({ version: 1, id: "g", label: "G", entry: "s", fields: [],
  nodes: [node, { id: "dev", label: "Dev", kind: "delivery", delivery: "dev" }], edges: [{ id: "e", from: "s", to: "dev" }] });
const step: PipelineNode = { id: "s", label: "Step", kind: "step", source: "builtin:work", evidence: ["report"] };

test("the editor offers each carry only where validation accepts it, and every choice it makes validates", () => {
  assert.deepEqual(carryChoices(step), ["same-patch", "added-commits", "delta-review"]);
  assert.deepEqual(carryChoices({ ...step, binding: "run" }), ["same-patch"], "a run-bound step is already kept over a re-pin");
  for (const evidence of [["check"], ["artifact"], ["report", "artifact"], ["pin"]] as PipelineNode["evidence"][]) assert.deepEqual(carryChoices({ ...step, evidence }), [], JSON.stringify(evidence));
  assert.deepEqual(carryChoices({ ...step, kind: "approval", evidence: ["approval"] }), []);
  for (const carry of carryChoices(step)) assert.equal(validateGraph(graph({ ...step, carry })).nodes[0]!.carry, carry);
});

test("pin stands alone: ticking it clears the rest, ticking another kind drops it, and a carry the evidence no longer allows goes", () => {
  const busy: PipelineNode = { ...step, by: "crew", carry: "added-commits" };
  const pinned = withEvidence(busy, "pin", true);
  assert.deepEqual([pinned.evidence, pinned.by, pinned.carry, pinned.command, pinned.binding], [["pin"], undefined, undefined, undefined, undefined]);
  assert.deepEqual(validateGraph(graph(pinned)).nodes[0]!.evidence, ["pin"], "what the editor makes, the office accepts");
  assert.deepEqual(withEvidence(pinned, "report", true).evidence, ["report"]);
  const checked = withEvidence(busy, "check", true);
  assert.deepEqual([checked.evidence, checked.carry], [["report", "check"], undefined], "checks are never carried");
  const kept = withEvidence({ ...step, carry: "delta-review" }, "report", true);
  assert.deepEqual([kept.evidence, kept.carry], [["report"], "delta-review"], "a kind ticked twice is listed once and keeps the carry");
});
