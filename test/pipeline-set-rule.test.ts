import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { derive, pathProblems, prerequisites, selected, validateGraph } from "../src/server/pipelines/model.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import type { PipelineGraph, PipelinePathRule } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, tempDir } from "./helpers.ts";

const DANISH: PipelinePathRule = { prefixes: ["messages/da"], set: { field: "danish", equals: true }, except: ["**/*.test.ts"], message: "Danish files changed: the Danish review applies" };
const graph = (...pathRules: PipelinePathRule[]): PipelineGraph => ({ version: 1, id: "wave", label: "Locales", entry: "checks",
  fields: [{ id: "danish", label: "Danish", type: "boolean" }],
  nodes: [
    { id: "checks", label: "Verify candidate", kind: "step", source: "builtin:check", evidence: ["check"] },
    { id: "lang", label: "Danish?", kind: "condition", field: "danish" },
    { id: "da", label: "Danish review", kind: "step", source: "builtin:check", evidence: ["report"] },
    { id: "deliver", label: "Deliver", kind: "delivery", delivery: "handoff" }],
  edges: [{ id: "a", from: "checks", to: "lang" }, { id: "yes", from: "lang", to: "da", port: "true" }, { id: "no", from: "lang", to: "deliver", port: "false" }, { id: "b", from: "da", to: "deliver" }],
  pathRules });

test("set: a matching change derives the field, which activates its step; no match leaves it unset", () => {
  const g = validateGraph(graph(DANISH));
  assert.deepEqual(g.pathRules, [DANISH], "set round-trips through validation");
  const da = derive(g, {}, ["messages/da/common.json", "src/app.ts"]);
  assert.deepEqual(da.values, { danish: true });
  assert.deepEqual(da.derived, [{ field: "danish", equals: true, message: DANISH.message }]);
  assert.deepEqual(da.conflicts, []);
  assert.deepEqual(selected(g, da.values), [], "the condition reads the derived value");
  const none = derive(g, {}, ["messages/en/common.json", "messages/da.json", "messages/da/x.test.ts"]);
  assert.deepEqual(none, { values: {}, derived: [], kept: [], conflicts: [] }, "a sibling prefix or an excepted path sets nothing");
  assert.deepEqual(selected(g, none.values), ["select Danish: danish=true|false"]);
  assert.deepEqual(derive(g, { danish: false }, ["src/app.ts"]).values, { danish: false }, "no match keeps the lead's own selection");
});

test("set: a conflicting explicit selection is refused with the rule's message, an agreeing one stands", () => {
  const g = graph(DANISH);
  const [refusal, ...rest] = pathProblems(g, { danish: false }, ["messages/da/common.json"]);
  assert.equal(rest.length, 0);
  assert.match(refusal!, /^Danish files changed: the Danish review applies \(the changed paths set Danish = true; the selection Danish = false would activate fewer steps or prerequisites, or other delivery boundaries, so it is refused/);
  assert.deepEqual(derive(g, { danish: false }, ["messages/da/common.json"]).values, { danish: false }, "never silently overridden");
  assert.deepEqual(pathProblems(g, { danish: true }, ["messages/da/common.json"]), []);
  assert.deepEqual(derive(g, { danish: true }, ["messages/da/common.json"]).derived, [], "a value the lead selected is the lead's, not derived");
  // Two rules that disagree for one diff are refused, not resolved by order.
  const off: PipelinePathRule = { prefixes: ["messages/da/legacy"], set: { field: "danish", equals: false }, message: "legacy Danish is not reviewed" };
  const both = graph(DANISH, off);
  assert.match(pathProblems(both, {}, ["messages/da/legacy/x.json"]).join(), /path rules disagree for this diff: "Danish files changed: the Danish review applies" sets Danish = true and "legacy Danish is not reviewed" sets Danish = false\. Select Danish explicitly with a value that activates every step either would; if no value does, abandon the run/);
  // The lead resolves it by selecting the value that activates every step either would.
  assert.deepEqual(pathProblems(both, { danish: true }, ["messages/da/legacy/x.json"]), []);
  assert.deepEqual(derive(both, { danish: true }, ["messages/da/legacy/x.json"]).kept, [{ field: "danish", selected: true, derived: false, message: "legacy Danish is not reviewed" }]);
});

const check = { id: "checks", label: "Verify candidate", kind: "step" as const, source: "builtin:check", evidence: ["check" as const] };
const review = { id: "review", label: "Review", kind: "step" as const, source: "builtin:review", evidence: ["review" as const] };

test("a kept selection is judged on the final values: a later rule's set can make the derived value activate a step", () => {
  // The Danish review sits behind a condition on big, which a LATER rule sets: judged mid-loop, neither danish value reached it.
  const g = validateGraph({ version: 1, id: "late", label: "Late", entry: "checks",
    fields: [{ id: "danish", label: "Danish", type: "boolean" }, { id: "big", label: "Big", type: "boolean" }],
    nodes: [check, { id: "size", label: "Big?", kind: "condition", field: "big" }, { id: "lang", label: "Danish?", kind: "condition", field: "danish" },
      { id: "da", label: "Danish review", kind: "step", source: "builtin:check", evidence: ["report"] }, { id: "deliver", label: "Deliver", kind: "delivery", delivery: "handoff" }],
    edges: [{ id: "a", from: "checks", to: "size" }, { id: "big", from: "size", to: "lang", port: "true" }, { id: "small", from: "size", to: "deliver", port: "false" },
      { id: "yes", from: "lang", to: "da", port: "true" }, { id: "no", from: "lang", to: "deliver", port: "false" }, { id: "b", from: "da", to: "deliver" }],
    pathRules: [DANISH, { prefixes: ["messages"], set: { field: "big", equals: true }, message: "message changes are big" }] });
  const paths = ["messages/da/common.json"];
  assert.deepEqual(derive(g, {}, paths).values, { danish: true, big: true });
  const refused = pathProblems(g, { danish: false }, paths);
  assert.equal(refused.length, 1);
  assert.match(refused[0]!, /^Danish files changed: the Danish review applies \(the changed paths set Danish = true; the selection Danish = false would activate fewer/);
  assert.deepEqual(derive(g, { danish: false }, paths).kept, []);
});

test("a kept selection is compared with the re-derived world: a later rule whose when reads the field fires there", () => {
  // Rule 2 sets legal=true only when danish=true. Swapping danish alone changes no node; re-deriving fires rule 2 and its legal review.
  const g = validateGraph({ version: 1, id: "chain", label: "Chain", entry: "checks",
    fields: [{ id: "danish", label: "Danish", type: "boolean" }, { id: "legal", label: "Legal", type: "boolean" }],
    nodes: [check, { id: "law", label: "Legal?", kind: "condition", field: "legal" }, { id: "lr", label: "Legal review", kind: "step", source: "builtin:check", evidence: ["report"] },
      { id: "deliver", label: "Deliver", kind: "delivery", delivery: "handoff" }],
    edges: [{ id: "a", from: "checks", to: "law" }, { id: "yes", from: "law", to: "lr", port: "true" }, { id: "no", from: "law", to: "deliver", port: "false" }, { id: "b", from: "lr", to: "deliver" }],
    pathRules: [{ ...DANISH, set: { field: "danish", equals: true } }, { prefixes: ["messages"], when: { field: "danish", equals: true }, set: { field: "legal", equals: true }, message: "Danish copy needs a legal review" }] });
  const paths = ["messages/da/terms.json"];
  assert.deepEqual(derive(g, {}, paths).values, { danish: true, legal: true });
  for (const selections of [{ danish: false }, { danish: false, legal: false }] as Array<Record<string, boolean>>) {
    const refused = pathProblems(g, selections, paths);
    assert.equal(refused.length, 1, JSON.stringify(selections));
    assert.match(refused[0]!, /^Danish files changed: the Danish review applies \(the changed paths set Danish = true; the selection Danish = false would activate fewer/);
  }
  assert.deepEqual(pathProblems(g, { danish: true, legal: true }, paths), []);
  // A differing selection judged on its own keeps its value in the other's world: legal=false here is refused for itself.
  assert.match(pathProblems(g, { danish: true, legal: false }, paths).join(), /^Danish copy needs a legal review \(the changed paths set Legal = true; the selection Legal = false would activate fewer/);
});

test("selections that pass one by one are refused together when the fully derived world reaches a step they do not", () => {
  // S is active only for a=true AND b=true: Q is active when a=true or b=false, and Q->S needs b=true. Activation is not monotone.
  const g = validateGraph({ version: 1, id: "pair", label: "Pair", entry: "checks",
    fields: [{ id: "a", label: "A", type: "boolean" }, { id: "b", label: "B", type: "boolean" }],
    nodes: [check, { id: "q", label: "Q", kind: "step", source: "builtin:check", evidence: ["report"] }, { id: "s", label: "S", kind: "step", source: "builtin:check", evidence: ["report"] },
      { id: "deliver", label: "Deliver", kind: "delivery", delivery: "handoff" }],
    edges: [{ id: "qa", from: "checks", to: "q", when: { field: "a", equals: true } }, { id: "qb", from: "checks", to: "q", when: { field: "b", equals: false } },
      { id: "qs", from: "q", to: "s", when: { field: "b", equals: true } }, { id: "c", from: "checks", to: "deliver" }, { id: "d", from: "q", to: "deliver" }, { id: "e", from: "s", to: "deliver" }],
    pathRules: [{ prefixes: ["x"], set: { field: "a", equals: true }, message: "x sets A" }, { prefixes: ["x"], set: { field: "b", equals: true }, message: "x sets B" }] });
  const paths = ["x/1"];
  assert.deepEqual(derive(g, {}, paths).values, { a: true, b: true });
  const refused = pathProblems(g, { a: false, b: false }, paths);
  assert.deepEqual(refused, ["the selections A = false, B = false together would activate fewer steps or prerequisites, or other delivery boundaries, than the changed paths set (A = true: x sets A; B = true: x sets B), so they are refused: a derived value is never weakened"]);
  assert.deepEqual(derive(g, { a: false, b: false }, paths).kept, []);
  assert.deepEqual(pathProblems(g, { a: true, b: true }, paths), []);
  // b=false alone (a derived true) is blamed on its own: the derived world reaches S.
  assert.match(pathProblems(g, { b: false }, paths).join(), /^x sets B \(the changed paths set B = true; the selection B = false would activate fewer/);
});

test("a kept selection must keep every prerequisite: a node-scoped review's prerequisites travel over edges", () => {
  // f=false activates the same nodes as f=true, but drops the edge that makes prepare a prerequisite of review.
  const g = validateGraph({ version: 1, id: "edges", label: "Edges", entry: "checks", fields: [{ id: "f", label: "Prepared", type: "boolean" }],
    nodes: [check, { id: "prepare", label: "Prepare", kind: "step", source: "builtin:check", evidence: ["report"] }, review, { id: "deliver", label: "Deliver", kind: "delivery", delivery: "handoff" }],
    edges: [{ id: "a", from: "checks", to: "prepare" }, { id: "b", from: "checks", to: "review" }, { id: "gated", from: "prepare", to: "review", when: { field: "f", equals: true } },
      { id: "c", from: "prepare", to: "deliver" }, { id: "d", from: "review", to: "deliver" }],
    pathRules: [{ prefixes: ["src"], set: { field: "f", equals: true }, message: "source changes are reviewed after preparation" }] });
  assert.deepEqual([...prerequisites(g, { f: false }).get("review")!], ["checks"]);
  assert.deepEqual([...prerequisites(g, { f: true }).get("review")!].sort(), ["checks", "prepare"]);
  assert.match(pathProblems(g, { f: false }, ["src/a.ts"]).join(), /^source changes are reviewed after preparation \(the changed paths set Prepared = true; the selection Prepared = false would activate fewer steps or prerequisites/);
});

test("a kept selection must keep the same delivery boundaries: adding dev beside handoff is refused", () => {
  const g = validateGraph({ version: 1, id: "boundary", label: "Boundary", entry: "checks", fields: [{ id: "direct", label: "Direct to dev", type: "boolean" }],
    nodes: [check, { id: "handoff", label: "Hand off", kind: "delivery", delivery: "handoff" }, { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" }],
    edges: [{ id: "a", from: "checks", to: "handoff" }, { id: "b", from: "checks", to: "dev", when: { field: "direct", equals: true } }],
    pathRules: [{ prefixes: ["infra"], set: { field: "direct", equals: false }, message: "infrastructure changes are handed off" }] });
  // direct=true activates every node and edge direct=false does, plus a dev boundary: still refused.
  assert.match(pathProblems(g, { direct: true }, ["infra/x.tf"]).join(), /^infrastructure changes are handed off \(the changed paths set Direct to dev = false; the selection Direct to dev = true would activate fewer steps or prerequisites, or other delivery boundaries/);
  assert.deepEqual(pathProblems(g, { direct: false }, ["infra/x.tf"]), []);
});

test("set never weakens a run: an explicit selection that activates more steps stands, so set and require cannot deadlock", () => {
  const docs: PipelinePathRule = { prefixes: ["docs"], set: { field: "danish", equals: false }, message: "docs need no Danish review" };
  const src: PipelinePathRule = { prefixes: ["src"], require: { field: "danish", equals: true }, message: "source changes need the Danish review" };
  const g = graph(docs, src); const paths = ["docs/a.md", "src/app.ts"];
  assert.deepEqual(pathProblems(g, {}, paths), ["source changes need the Danish review"], "the derived false does not satisfy the require");
  assert.deepEqual(pathProblems(g, { danish: true }, paths), [], "the lead's explicit true activates more steps, so it stands");
  const d = derive(g, { danish: true }, paths);
  assert.deepEqual(d.values, { danish: true });
  assert.deepEqual(d.kept, [{ field: "danish", selected: true, derived: false, message: "docs need no Danish review" }]);
  assert.deepEqual(d.conflicts, []);
});

test("set: a later rule's require and when read the derived value; require alone behaves as before", () => {
  const require: PipelinePathRule = { prefixes: ["messages"], when: { field: "danish", equals: true }, require: { field: "visible", equals: true }, message: "Danish copy is visible" };
  const g = graph(DANISH, require);
  assert.deepEqual(pathProblems(g, {}, ["messages/da/a.json"]), ["Danish copy is visible"]);
  assert.deepEqual(pathProblems(g, { visible: true }, ["messages/da/a.json"]), []);
  assert.deepEqual(pathProblems(g, {}, ["messages/en/a.json"]), [], "nothing set, so the guarded rule does not apply");
  const plain = graph({ prefixes: ["messages"], require: { field: "visible", equals: true }, message: "visible" });
  assert.deepEqual(pathProblems(plain, { visible: false }, ["messages/en/a.json"]), ["visible"]);
  assert.deepEqual(pathProblems(plain, { visible: true }, ["messages/en/a.json"]), []);
  assert.deepEqual(derive(plain, { visible: false }, ["messages/en/a.json"]), { values: { visible: false }, derived: [], kept: [], conflicts: [] }, "require derives nothing");
});

test("set: validation names the field and its legal values", () => {
  const refused = (rule: object, pattern: RegExp) => assert.throws(() => validateGraph({ ...graph(), pathRules: [rule] }), { code: "pipeline_invalid", message: pattern });
  refused({ ...DANISH, set: { field: "nope", equals: true } }, /invalid match for nope/);
  refused({ ...DANISH, set: { field: "danish", equals: "yes" } }, /invalid match for danish/);
  refused({ ...DANISH, set: "danish" }, /expected an object/);
  refused({ ...DANISH, require: { field: "visible", equals: true } }, /sets a field neither requires one nor sets only/);
  refused({ ...DANISH, only: true }, /sets a field neither requires one nor sets only/);
  refused({ ...DANISH, when: { field: "danish", equals: false } }, /cannot both read and set danish/);
  refused({ prefixes: ["messages/da"], message: "nothing" }, /needs only, require or set/);
  const en = { ...graph(), fields: [{ id: "locale", label: "Locale", type: "enum", options: ["en", "da"] }], nodes: graph().nodes.map(n => n.id === "lang" ? { ...n, field: "locale" } : n),
    edges: graph().edges.map(e => e.port === "true" ? { ...e, port: "da" } : e.port === "false" ? { ...e, port: "en" } : e) };
  assert.deepEqual(validateGraph({ ...en, pathRules: [{ ...DANISH, set: { field: "locale", equals: "da" } }] }).pathRules![0]!.set, { field: "locale", equals: "da" });
  assert.throws(() => validateGraph({ ...en, pathRules: [{ ...DANISH, set: { field: "locale", equals: "de" } }] }), /invalid match for locale/);
});

function office(t: TestContext, rules: PipelinePathRule[] = [DANISH], make: (...rules: PipelinePathRule[]) => PipelineGraph = graph) {
  const dir = tempDir(t, "pipeline-set-rule"); const root = join(dir, "repo");
  mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", pipeline: make(...rules) }));
  mkdirSync(join(root, "messages", "da"), { recursive: true }); writeFileSync(join(root, "messages", "da", "common.json"), "{}\n");
  git(root, "add", "."); git(root, "commit", "-qm", "base"); git(root, "checkout", "-q", "-b", "wave");
  const db = openDatabase(join(dir, "office.sqlite")); t.after(() => db.close());
  const lead = { id: "captain", name: "captain", identity: "captain", harness: "manual", cwd: root, teamId: "authors", role: "lead", paneId: null, status: "offline", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false } as WorldAgent;
  const state = { agents: [lead], teams: [{ id: "authors", name: "Authors", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }], repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('authors', 'Authors', 1, 'now')").run();
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('captain', 'captain', 'captain', 'authors', 'lead', 'now')").run();
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  const change = (path: string, text: string) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text); git(root, "add", "-A"); git(root, "commit", "-qm", path); };
  const start = () => p.start(lead, { clientId: `start-${Math.random()}`, base: "dev" });
  const states = (id: string) => Object.fromEntries(p.get(id).steps.map(s => [s.nodeId, s.state]));
  const gate = (id: string) => { const run = p.get(id); return p.gate(lead, { runId: id, delivery: "handoff", round: run.round, candidate: run.candidate.head }); };
  return { root, p, lead, change, start, states, gate };
}

test("a Danish change activates the Danish step at start without a selection; status says why", t => {
  const o = office(t);
  o.change("messages/da/common.json", '{"hello": "hej"}\n');
  const run = o.start();
  assert.deepEqual(run.selections, {}, "nothing is written into the lead's selections");
  assert.deepEqual(o.states(run.id), { checks: "ready", lang: "blocked", da: "blocked", deliver: "blocked" });
  o.p.done(o.lead, { runId: run.id, clientId: "checks", expectedRevision: o.p.get(run.id).revision, nodeId: "checks", notes: "ok", evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0 }] });
  assert.deepEqual(o.states(run.id), { checks: "done", lang: "done", da: "ready", deliver: "blocked" }, "the derived value resolves the condition");
  const text = o.p.status(o.lead, run.id).text;
  assert.match(text, /Set by the changed paths: danish=true \(Danish files changed: the Danish review applies\)\./);
  assert.match(text, /^da: ready/m);
  const refused = o.gate(run.id);
  assert.equal(refused.allowed, false);
  assert.match(refused.reasons.join(), /da: ready/, "the gate requires the step the diff activated");
  assert.doesNotMatch(refused.reasons.join(), /select Danish/);

  // The lead may not switch it off against the diff, and is told the rule's message.
  assert.throws(() => o.p.branch(o.lead, { runId: run.id, clientId: "off", expectedRevision: o.p.get(run.id).revision, selections: { danish: false }, rationale: "no Danish review" }),
    (err: Error & { status?: number; code?: string }) => err.status === 422 && err.code === "pipeline_branch_conflict" && /^Danish files changed: the Danish review applies \(the changed paths set Danish = true/.test(err.message));
  // Agreeing explicitly is fine and changes no scope.
  const agreed = o.p.branch(o.lead, { runId: run.id, clientId: "on", expectedRevision: o.p.get(run.id).revision, selections: { danish: true }, rationale: "Danish copy changed" });
  assert.equal(agreed.scopeRevision ?? 0, 0);
  assert.equal(agreed.steps.find(s => s.nodeId === "checks")!.state, "done");
});

test("a change outside the Danish files leaves the field unset: the lead must select it", t => {
  const o = office(t);
  o.change("src/app.ts", "export {};\n");
  const run = o.start();
  o.p.done(o.lead, { runId: run.id, clientId: "checks", expectedRevision: o.p.get(run.id).revision, nodeId: "checks", notes: "ok", evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0 }] });
  assert.equal(o.states(run.id).lang, "blocked");
  assert.doesNotMatch(o.p.status(o.lead, run.id).text, /Set by the changed paths/);
  assert.match(o.gate(run.id).reasons.join(), /select Danish/);
  const chosen = o.p.branch(o.lead, { runId: run.id, clientId: "no", expectedRevision: o.p.get(run.id).revision, selections: { danish: false }, rationale: "no Danish change" });
  assert.equal(chosen.steps.find(s => s.nodeId === "da")!.state, "inactive");
  // A new selection re-scopes the run, so its checks are done again for that scope.
  o.p.done(o.lead, { runId: run.id, clientId: "checks-again", expectedRevision: chosen.revision, nodeId: "checks", notes: "ok", evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0 }] });
  const allowed = o.gate(run.id);
  assert.equal(allowed.allowed, true, allowed.reasons.join("; "));
});

test("an explicit selection kept over a derived value is named in status with both values", t => {
  const off: PipelinePathRule = { prefixes: ["messages/da"], set: { field: "danish", equals: false }, message: "Danish copy needs no review" };
  const o = office(t, [off]);
  o.change("messages/da/common.json", '{"hello": "hej"}\n');
  const run = o.start();
  const kept = o.p.branch(o.lead, { runId: run.id, clientId: "on", expectedRevision: run.revision, selections: { danish: true }, rationale: "review it anyway" });
  assert.equal(kept.steps.find(s => s.nodeId === "da")!.state, "blocked", "the review stays active");
  assert.match(o.p.status(o.lead, run.id).text, /Selected over the changed paths, activating at least as many steps: danish=true \(the changed paths set false: Danish copy needs no review\)\./);
});

test("a re-pin that changes a derived value re-scopes the run, with no selection changed", t => {
  const o = office(t, [DANISH, { prefixes: ["src"], set: { field: "danish", equals: false }, message: "source alone needs no Danish review" }]);
  o.change("messages/da/common.json", '{"hello": "hej"}\n');
  const run = o.start();
  assert.equal(o.states(run.id).da, "blocked");
  o.change("messages/da/common.json", "{}\n"); o.change("src/app.ts", "export {};\n");
  const repinned = o.p.branch(o.lead, { runId: run.id, clientId: "repin", expectedRevision: o.p.get(run.id).revision, candidate: "HEAD", selections: {}, rationale: "Danish change reverted" });
  assert.deepEqual(repinned.candidate.changedPaths, ["src/app.ts"]);
  assert.deepEqual(repinned.selections, {});
  assert.equal(repinned.scopeRevision, 1, "the diff now sets danish=false instead of true: a new selection scope");
  assert.equal(o.states(run.id).da, "inactive");
});

// A field only set rules decide: shared code (lib/) needs the cross-team review; with `otherwise`, a change that touches no
// shared code derives shared=false instead of waiting for a manual selection.
const SHARED: PipelinePathRule = { prefixes: ["lib"], set: { field: "shared", equals: true, otherwise: false }, message: "Shared code changed: the cross-team review applies" };
const sharedGraph = (...pathRules: PipelinePathRule[]): PipelineGraph => ({ version: 1, id: "shared", label: "Shared", entry: "checks",
  fields: [{ id: "shared", label: "Shared", type: "boolean" }],
  nodes: [check, { id: "who", label: "Shared?", kind: "condition", field: "shared" },
    { id: "cross", label: "Cross-team review", kind: "step", source: "builtin:check", evidence: ["report"] }, { id: "deliver", label: "Deliver", kind: "delivery", delivery: "handoff" }],
  edges: [{ id: "a", from: "checks", to: "who" }, { id: "yes", from: "who", to: "cross", port: "true" }, { id: "no", from: "who", to: "deliver", port: "false" }, { id: "b", from: "cross", to: "deliver" }],
  pathRules });

test("otherwise: no matching set rule derives the default, a match derives the rule's value, through the same evaluator", () => {
  const g = validateGraph(sharedGraph(SHARED));
  assert.deepEqual(g.pathRules, [SHARED], "otherwise round-trips through validation");
  const da = derive(g, {}, ["messages/da/common.json"]);
  assert.deepEqual(da, { values: { shared: false }, derived: [{ field: "shared", equals: false, message: "no rule matched", unmatched: true }], kept: [], conflicts: [] });
  assert.deepEqual(selected(g, da.values), [], "no manual selection is needed");
  assert.deepEqual(pathProblems(g, {}, ["messages/da/common.json"]), []);
  const lib = derive(g, {}, ["lib/a.ts", "messages/da/common.json"]);
  assert.deepEqual(lib.values, { shared: true });
  assert.deepEqual(lib.derived, [{ field: "shared", equals: true, message: SHARED.message }]);
  // The default is judged like any derived value: a stricter selection stands, named with both values.
  assert.deepEqual(pathProblems(g, { shared: true }, ["messages/da/common.json"]), []);
  assert.deepEqual(derive(g, { shared: true }, ["messages/da/common.json"]).kept, [{ field: "shared", selected: true, derived: false, message: "no rule matched" }]);
  assert.deepEqual(derive(g, { shared: false }, ["messages/da/common.json"]), { values: { shared: false }, derived: [], kept: [], conflicts: [] }, "an agreeing selection is the lead's");
  // ...and a weaker one against a match is still refused.
  assert.match(pathProblems(g, { shared: false }, ["lib/a.ts"]).join(), /^Shared code changed: the cross-team review applies \(the changed paths set Shared = true; the selection Shared = false would activate fewer/);
  // A later rule whose when reads the field sees the default where it is set, as it would a rule's value.
  const chained = validateGraph({ ...sharedGraph(SHARED, { prefixes: ["messages"], when: { field: "shared", equals: false }, set: { field: "small", equals: true }, message: "local copy is small" }),
    fields: [{ id: "shared", label: "Shared", type: "boolean" }, { id: "small", label: "Small", type: "boolean" }],
    edges: sharedGraph().edges.map(e => e.id === "b" ? { ...e, when: { field: "small", equals: false } } : e).concat([{ id: "c", from: "cross", to: "deliver" }]) });
  assert.deepEqual(derive(chained, {}, ["messages/da/common.json"]).values, { shared: false, small: true });
});

test("otherwise: without the opt-in nothing changes; a weaker selection against a stricter default is refused", () => {
  const plain: PipelinePathRule = { ...SHARED, set: { field: "shared", equals: true } };
  const g = validateGraph(sharedGraph(plain));
  assert.deepEqual(derive(g, {}, ["messages/da/common.json"]), { values: {}, derived: [], kept: [], conflicts: [] });
  assert.deepEqual(selected(g, {}), ["select Shared: shared=true|false"]);
  // The default can be the stricter value too: then the lead may not select a weaker one where no rule matched.
  const strict = validateGraph(sharedGraph({ prefixes: ["messages"], set: { field: "shared", equals: false, otherwise: true }, message: "copy-only changes stay local" }));
  assert.deepEqual(derive(strict, {}, ["lib/a.ts"]).values, { shared: true });
  assert.match(pathProblems(strict, { shared: false }, ["lib/a.ts"]).join(), /^no rule matched \(the changed paths set Shared = true; the selection Shared = false would activate fewer/);
});

test("otherwise: validation allows it only on a field only set rules decide, on its last set rule, with a legal value", () => {
  const refused = (rules: object[], pattern: RegExp) => assert.throws(() => validateGraph({ ...sharedGraph(), pathRules: rules }), { code: "pipeline_invalid", message: pattern });
  refused([{ ...SHARED, set: { field: "shared", equals: true, otherwise: "no" } }], /invalid otherwise for shared/);
  refused([SHARED, { prefixes: ["src"], require: { field: "shared", equals: true }, message: "src is shared" }], /otherwise for shared needs a field only set rules decide/);
  refused([SHARED, { prefixes: ["src"], when: { field: "shared", equals: false }, only: true, message: "local only" }], /otherwise for shared needs a field only set rules decide/);
  refused([SHARED, { prefixes: ["pkg"], set: { field: "shared", equals: true }, message: "pkg is shared" }], /otherwise for shared belongs on its last set rule/);
  const two = validateGraph(sharedGraph({ prefixes: ["pkg"], set: { field: "shared", equals: true }, message: "pkg is shared" }, SHARED));
  assert.deepEqual(derive(two, {}, ["pkg/x.ts"]).derived, [{ field: "shared", equals: true, message: "pkg is shared" }], "an earlier rule that fired keeps the default out");
  assert.deepEqual(derive(two, {}, ["docs/x.md"]).values, { shared: false });
});

test("otherwise: a da-only change starts with shared=false and no selection; status says no rule matched", t => {
  const o = office(t, [SHARED], sharedGraph);
  o.change("messages/da/common.json", '{"hello": "hej"}\n');
  const run = o.start();
  assert.deepEqual(run.selections, {});
  o.p.done(o.lead, { runId: run.id, clientId: "checks", expectedRevision: o.p.get(run.id).revision, nodeId: "checks", notes: "ok", evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0 }] });
  assert.deepEqual(o.states(run.id), { checks: "done", who: "done", cross: "inactive", deliver: "ready" });
  assert.match(o.p.status(o.lead, run.id).text, /Set by the changed paths \(no rule matched\): shared=false\./);
  const allowed = o.gate(run.id);
  assert.equal(allowed.allowed, true, allowed.reasons.join("; "));
  // The lead may choose the stricter value; it stands and status names both.
  const kept = o.p.branch(o.lead, { runId: run.id, clientId: "on", expectedRevision: o.p.get(run.id).revision, selections: { shared: true }, rationale: "review it across teams anyway" });
  assert.equal(kept.steps.find(s => s.nodeId === "cross")!.state, "blocked");
  assert.match(o.p.status(o.lead, run.id).text, /Selected over the changed paths, activating at least as many steps: shared=true \(the changed paths set false: no rule matched\)\./);
});

test("otherwise: a lib/ change derives shared=true and activates the cross-team review", t => {
  const o = office(t, [SHARED], sharedGraph);
  o.change("lib/a.ts", "export {};\n");
  const run = o.start();
  o.p.done(o.lead, { runId: run.id, clientId: "checks", expectedRevision: o.p.get(run.id).revision, nodeId: "checks", notes: "ok", evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0 }] });
  assert.equal(o.states(run.id).cross, "ready");
  const text = o.p.status(o.lead, run.id).text;
  assert.match(text, /Set by the changed paths: shared=true \(Shared code changed: the cross-team review applies\)\./);
  assert.doesNotMatch(text, /no rule matched/);
});
