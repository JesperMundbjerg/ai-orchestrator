// The talk switch on each crew guide choice (src/ui/crewChoice.ts, CrewGuide.tsx): ticking it on a rule's main or backup
// is saved as talk 2 on that choice, the guide leads read says so, and crew_start's choice for the rule carries it, under
// the founder's switch; clearing it returns the choice to today's protocol. A lead's choice that runs in the office is held
// on, as the office's validation requires. Tested on the live guide's shape: rule 1 a small mechanical change on Haiku,
// medium effort, in Claude Code, with the founder's switch on Claude Code only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinCrewTrees, CrewTreeStore } from "../src/server/crewtree.ts";
import { validateCrewTree, type CrewTree } from "../src/shared/crewtree.ts";
import { TALK_LABEL, talkSwitch, withTalk } from "../src/ui/crewChoice.ts";

function guide(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "crew-guide-talk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const crew = new CrewTreeStore(dir, { piStore: join(dir, "no-store") });
  const tree = structuredClone(crew.state().tree) as CrewTree;
  const rule = tree.rules[0]!;
  rule.when = "A small, mechanical change with no judgement call: rename, lint or type fix, copy or config tweak, moving code, where typecheck or tests prove it worked";
  rule.use = { harness: "claude", model: "haiku", effort: "medium" };
  rule.children = [];
  crew.save({ action: "edit", presetId: crew.state().activePreset, tree });
  crew.save({ action: "mode", mode: "claude" });
  return crew;
}

/** The founder ticks or clears the switch on rule 1's main or backup, and saves, as the crew guide page does. */
function tick(crew: CrewTreeStore, which: "use" | "backup", on: boolean) {
  const { tree, activePreset } = crew.state();
  const next = structuredClone(tree) as CrewTree;
  next.rules[0]![which] = withTalk(next.rules[0]![which]!, on);
  assert.deepEqual(validateCrewTree(next, crew.state().catalog), [], "the office accepts what the switch makes");
  return crew.save({ action: "edit", presetId: activePreset, tree: next });
}

const ruleOne = (crew: CrewTreeStore) => crew.text().split("\n").find((line) => line.includes("Use:") && line.includes("Haiku"))!;

test("ticking a rule's main choice starts its next crew member on talk 2, and clearing it returns new starts to today's protocol", (t) => {
  const crew = guide(t);
  assert.ok(ruleOne(crew), "rule 1 is the live guide's: Haiku, medium effort, in Claude Code");
  assert.equal(crew.choice("1").talk, undefined, "today: no talk 2");
  assert.equal(talkSwitch(crew.state().tree.rules[0]!.use!, false).checked, false);

  const saved = tick(crew, "use", true);
  const main = saved.tree.rules[0]!.use!;
  assert.deepEqual(main, { harness: "claude", model: "haiku", effort: "medium", talk: 2 }, "only talk is added; harness, model and effort stay");
  assert.equal(talkSwitch(main, false).checked, true);
  assert.equal(saved.tree.rules[0]!.backup!.talk, undefined, "the backup has its own switch");
  assert.match(ruleOne(crew), /Haiku 5\.5, medium effort, in Claude Code, with the office's tools/, "the guide leads read says so");
  assert.equal(crew.choice("1").talk, 2, "crew_start's choice for rule 1 carries talk 2");
  assert.equal(crew.choice("2").talk, undefined, "no other rule changes");
  assert.equal(crew.choice("otherwise").talk, undefined);
  assert.equal(crew.lead().talk, undefined, "nor the lead's choice");

  tick(crew, "use", false);
  assert.doesNotMatch(ruleOne(crew), /office's tools/);
  assert.equal(crew.choice("1").talk, undefined);
  assert.doesNotMatch(readFileSync(crew.file, "utf8"), /"talk"/, "cleared is no talk at all, not talk 1");
});

test("the backup's switch is its own: a start on the backup, when the founder's switch turns the main's harness off, is on talk 2 only if the backup is ticked", (t) => {
  const crew = guide(t);
  tick(crew, "use", true);
  const backupHarness = crew.state().tree.rules[0]!.backup!.harness;
  assert.notEqual(backupHarness, "claude");
  crew.save({ action: "mode", mode: backupHarness });
  assert.equal(crew.choice("1").harness, backupHarness, "the switch starts the backup");
  assert.equal(crew.choice("1").talk, undefined, "on today's protocol: only the main was ticked");
  tick(crew, "backup", true);
  assert.equal(crew.choice("1").talk, 2);
  crew.save({ action: "mode", mode: "claude" });
  assert.deepEqual([crew.choice("1").harness, crew.choice("1").talk], ["claude", 2]);
});

test("the switch reads as the office's tools, and a lead's choice that runs in the office is held on, as the office's validation requires", (t) => {
  const crew = guide(t);
  const { tree, catalog } = crew.state();
  assert.equal(TALK_LABEL, "With the office's tools (talk 2)");
  const crewSwitch = talkSwitch(tree.rules[0]!.use!, false);
  assert.equal(crewSwitch.locked, false);
  assert.match(crewSwitch.title, /^A crew member started on this talks through the office's tools/);
  assert.match(crewSwitch.title, /Sessions already running keep the talk they started on/);
  assert.match(talkSwitch(tree.lead.use, true).title, /^A new lead started on this/);
  assert.equal(talkSwitch({ ...tree.rules[0]!.use!, backend: "sdk" }, false).locked, false, "a crew member may run in the office on either talk");

  const inOffice = withTalk({ ...tree.lead.use, backend: "sdk" }, true);
  const held = talkSwitch(inOffice, true);
  assert.deepEqual([held.checked, held.locked], [true, true]);
  assert.match(held.title, /clear Runs in the office/);
  const cleared = structuredClone(tree) as CrewTree;
  cleared.lead.use = withTalk(inOffice, false);
  assert.ok(validateCrewTree(cleared, catalog).some((p) => p.path === "lead.use.backend"), "the office refuses what the lock keeps the founder from making");
  assert.equal(talkSwitch(withTalk(tree.lead.use, true), true).locked, false, "a lead in a terminal may clear it");
});
