// The founder's rule (2026-12-22): Opus 5.6 never above high effort, medium in most cases, on every team. It is data on the
// model in the crew catalog (crewtree.ts CLAUDE_MODELS), and everything that sets a level asks the same functions
// (shared/crewtree.ts). Here: the data and the functions, the crew guide, and what leads are told. A running session, a
// switch, a move and a revival are held to it in sdk-model, sdk-effort, switch and revive tests.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { CLAUDE_MODELS, CrewTreeStore, builtinCrewTrees, carriedEffort, crewCatalog, startFlags } from "../src/server/crewtree.ts";
import { LoweredEfforts } from "../src/server/effort.ts";
import { InboxError } from "../src/server/errors.ts";
import { allowedEffort, effortAllowed, effortLimit, effortRefusal, effortRule, effortsFor, validateCrewTree, withAllowedEffort, type CrewTree } from "../src/shared/crewtree.ts";
import { modelLabel } from "../src/shared/models.ts";
import { World } from "../src/server/world.ts";
import { fakeHerdr, tempOffice } from "./helpers.ts";
import { until } from "./keeper-helpers.ts";

const NONE = "/nonexistent/models.json";
const RULE = "Opus 5.6 runs on medium effort in most cases, on high when the work needs it, and never above high: this holds for every agent on your team, those you start by hand and subagents included.";

test("Opus 5.6 runs at high at most under every name it goes by, on either harness; no other model has a limit", () => {
  for (const name of ["opus", "Opus", "opus[1m]", "claude-opus-5-6", "claude-opus-5-6[1m]", "claude-opus-5-6-20261201", "anthropic/claude-opus-5-6", "openrouter/anthropic/claude-opus-5.6"]) {
    for (const e of ["off", "minimal", "low", "medium", "high"]) assert.equal(effortAllowed(CLAUDE_MODELS, name, e), true, `${name} ${e}`);
    for (const e of ["xhigh", "max"]) {
      assert.equal(effortAllowed(CLAUDE_MODELS, name, e), false, `${name} ${e}`);
      assert.equal(allowedEffort(CLAUDE_MODELS, name, e), "high");
      assert.equal(effortRefusal(CLAUDE_MODELS, name, e), `Opus 5.6 runs at high effort at most, on every team, so not at ${e}: choose high or lower`);
    }
  }
  for (const name of ["fable", "sonnet", "claude-fable-5-2", "openai-codex/gpt-6-astra", "", null]) assert.equal(effortRefusal(CLAUDE_MODELS, name, "max"), null, String(name));
  assert.deepEqual(startFlags({ harness: "claude", model: "opus", effort: "max" }), ["--model", "opus", "--effort", "high"]);
  assert.deepEqual(startFlags({ harness: "pi", model: "anthropic/claude-opus-5-6", effort: "xhigh" }), ["--model", "anthropic/claude-opus-5-6:high"]);
  assert.deepEqual(carriedEffort("claude-opus-5-6", null), { effort: null, said: null }, "a level nobody knows is not made up");
});

test("when an alias with a limit moves on to a later version, its full id must move with it: the label and the first id name one version", () => {
  const limited = CLAUDE_MODELS.filter((m) => m.effort);
  assert.ok(limited.length, "the founder's rule is set");
  for (const m of limited) {
    assert.equal(modelLabel(m.effort!.ids[0]!), m.label, `${m.id}: put the new version's full id first in effort.ids, the old ones behind it`);
    assert.ok(effortLimit(CLAUDE_MODELS, m.id), "the alias keeps the limit whatever version it runs");
  }
});

function store(t: TestContext) {
  const { dir } = tempOffice(t, { prefix: "effort-limit" });
  return new CrewTreeStore(dir, { piStore: NONE });
}

test("the crew guide refuses a level above the model's highest, in a choice or a backup, and offers none", (t) => {
  const crew = store(t);
  const catalog = crewCatalog(NONE);
  const over = (fn: (tree: CrewTree) => void) => { const tree = structuredClone(crew.state().tree); fn(tree); return tree; };
  const lead = over((x) => void (x.lead.use = { harness: "claude", model: "opus", effort: "xhigh" }));
  assert.throws(() => crew.save(lead), (e: Error) => e instanceof InboxError && e.status === 422 && /lead\.use\.effort: Opus 5\.6 runs at high effort at most/.test(e.message));
  const backup = over((x) => void (x.rules[1]!.backup = { harness: "claude", model: "claude-opus-5-6", effort: "max" }));
  assert.deepEqual(validateCrewTree(backup, catalog).map((p) => p.path), ["rules.1.backup.effort"]);
  assert.deepEqual(validateCrewTree(over((x) => void (x.lead.use = { harness: "claude", model: "fable", effort: "max" })), catalog), []);

  assert.deepEqual(effortsFor(catalog, "claude", "opus"), ["low", "medium", "high"]);
  assert.deepEqual(effortsFor(catalog, "claude", "fable"), ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(withAllowedEffort(catalog, { harness: "claude", model: "opus", effort: "max" }).effort, "high", "a choice changed to Opus comes down with it");
  for (const [name, tree] of Object.entries(builtinCrewTrees())) assert.deepEqual(validateCrewTree(tree, { harnesses: catalog.harnesses }), [], name);
});

test("a guide file with a level above it, edited by hand or saved before the rule, is brought down as it is read and says so, the rest of it kept", (t) => {
  const crew = store(t);
  crew.seed();
  const file = JSON.parse(readFileSync(crew.file, "utf8"));
  file.activePreset = "my-guide";
  file.copies[0].tree.lead.use = { harness: "claude", model: "opus", effort: "max" };
  file.copies[0].tree.rules[0].when = "My own first rule";
  const written = JSON.stringify(file);
  writeFileSync(crew.file, written);
  const state = crew.state();
  assert.equal(state.tree.rules[0]!.when, "My own first rule", "not the default standing in for it");
  assert.equal(state.tree.lead.use.effort, "high");
  assert.match(state.problem ?? "", /Opus 5\.6 from max to high/);
  assert.equal(crew.lead().effort, "high", "a new lead starts at high");
  assert.match(crew.text(), /Note: The guide's file has levels above/);
  assert.equal(readFileSync(crew.file, "utf8"), written, "reading writes nothing");
  crew.save({ action: "mode", mode: "claude" });
  assert.equal(crew.state().problem, null, "a save writes it at high");

  file.copies[0].tree.lead.use.effort = "ludicrous";
  writeFileSync(crew.file, JSON.stringify(file));
  assert.match(crew.state().problem ?? "", /cannot be used/, "what is no level at all is still refused");
});

test("every lead is told the rule once, from the same data: in the crew guide and in its brief, on either talk", async (t) => {
  assert.equal(effortRule(CLAUDE_MODELS), RULE);
  assert.equal(effortRule(CLAUDE_MODELS.map(({ id, label }) => ({ id, label }))), "", "no rule, nothing said");
  const crew = store(t);
  for (const tools of [true, false]) assert.equal(crew.text({ tools }).split(RULE).length - 1, 1);
  const { db, inbox } = tempOffice(t, { prefix: "effort-brief" });
  const world = new World(db, fakeHerdr().source, () => inbox.state());
  const team = await world.createTeam({ name: "Mission Control", standing: true });
  const briefs = (world as unknown as { briefs: { leadStart(team: unknown, members: [], talk: 1 | 2): string } }).briefs;
  for (const talk of [1, 2] as const) assert.equal(briefs.leadStart(team, [], talk).split(RULE).length - 1, 1, `talk v${talk}`);
});

test("what the office brought down is told to each team's lead in one line naming everyone, a lead's own to itself, and once", () => {
  const agent = (id: string, name: string, teamId: string | null, role: "lead" | "member") => ({ id, name, teamId, role, paneId: `sdk:${id}` });
  const told: string[] = [];
  const logged: string[] = [];
  const lowered = new LoweredEfforts({
    agents: () => [agent("l1", "Clara", "t1", "lead"), agent("a", "Ada", "t1", "member"), agent("b", "Bob", "t1", "member"), agent("l2", "Ida", "t2", "lead"), agent("c", "Cy", null, "member")],
    tell: (lead, text) => void told.push(`${lead}: ${text}`), log: (line) => void logged.push(line),
  });
  const how = carriedEffort("opus", "xhigh").said!;
  for (const id of ["l1", "sdk:a", "b", "l2", "c"]) lowered.add(id, how);
  assert.deepEqual(told, [], "gathered first");
  lowered.flush();
  assert.deepEqual(told, [
    "l1: The office brought down the effort on your team; nothing to do. Now at high effort, not xhigh as before (Opus 5.6 runs at high at most): Clara, Ada, Bob.",
    "l2: The office brought down the effort on your team; nothing to do. Now at high effort, not xhigh as before (Opus 5.6 runs at high at most): Ida.",
  ]);
  assert.match(logged.join(), /Cy runs at high effort/, "with no lead it is only logged");
  lowered.flush();
  assert.equal(told.length, 2);
});

test("levels brought down while the office starts wait until its sessions are back, then go in one line", async () => {
  const told: string[] = [];
  const lowered = new LoweredEfforts({ agents: () => ["a", "b"].map((id) => ({ id, name: id, teamId: "t", role: id === "a" ? "lead" : "member", paneId: null })), tell: (_lead, text) => void told.push(text), log: () => {}, waitMs: 5 });
  let back!: () => void;
  lowered.gather(new Promise<void>((done) => (back = done)));
  lowered.add("a", "X");
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(told, []);
  lowered.add("b", "X");
  back();
  await until(() => told.length > 0, "the one line");
  assert.match(told.join("\n"), /^[^\n]*Now X: a, b\.$/);
});
