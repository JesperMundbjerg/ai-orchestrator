import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import { validateGraph } from "../src/server/pipelines/model.ts";
import { pipelineSchemas } from "../src/server/pipelines/protocol.ts";
import type { PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, gitTemplate, tempDir } from "./helpers.ts";

// Cheap rounds (founder: "1 and 2, not 3"): a bookkeeping pin step is done by the call that pins the candidate
// (`evidence: ["pin"]`), for exactly that candidate, so nobody files a report saying "pinned".
const graph: PipelineGraph = { version: 1, id: "wave", label: "Pinned delivery", entry: "build", fields: [],
  nodes: [
    { id: "build", label: "Crew builds", kind: "step", source: "builtin:work", evidence: ["report"] },
    { id: "pin", label: "Pin the final candidate", kind: "step", source: "builtin:work", evidence: ["pin"] },
    { id: "checks", label: "Tests", kind: "step", source: "builtin:check", evidence: ["check"] },
    { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" },
  ],
  edges: [{ id: "a", from: "build", to: "pin" }, { id: "b", from: "pin", to: "checks" }, { id: "c", from: "checks", to: "dev" }] };

const copyTemplate = gitTemplate("pipeline-pin-step", (dir) => {
  const root = join(dir, "repo"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "src.ts"), "export const value = 1;\n"); writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
}, ["repo"]);

function office(t: TestContext) {
  const dir = tempDir(t, "pipeline-pin-step"); copyTemplate(dir);
  const root = join(dir, "repo"); git(root, "checkout", "-q", "-b", "wave");
  const db = openDatabase(join(dir, "office.sqlite")); t.after(() => db.close());
  const lead = { id: "captain", name: "captain", identity: "captain", harness: "manual", cwd: root, teamId: "authors", role: "lead", paneId: null, status: "offline", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false } as WorldAgent;
  const state = { agents: [lead], teams: [{ id: "authors", name: "Authors", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }], repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('authors', 'Authors', 1, 'now')").run();
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('captain', 'captain', 'captain', 'authors', 'lead', 'now')").run();
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  let n = 0;
  const commit = (text: string) => { writeFileSync(join(root, "src.ts"), text); git(root, "commit", "-qam", "edit"); return git(root, "rev-parse", "HEAD"); };
  const build = (run: PipelineRun) => p.done(lead, { runId: run.id, clientId: `build-${++n}`, expectedRevision: p.get(run.id).revision, nodeId: "build", notes: "built",
    evidence: [{ kind: "report", summary: "built", url: `https://example.invalid/build/${n}` }] });
  const check = (run: PipelineRun) => p.done(lead, { runId: run.id, clientId: `check-${++n}`, expectedRevision: p.get(run.id).revision, nodeId: "checks", notes: "passed",
    evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0 }] });
  const repin = (run: PipelineRun) => p.branch(lead, { runId: run.id, clientId: `repin-${++n}`, expectedRevision: p.get(run.id).revision, selections: {}, rationale: "repair commit", candidate: "HEAD" });
  const step = (run: PipelineRun, id: string) => p.get(run.id).steps.find(s => s.nodeId === id)!;
  const gate = (run: PipelineRun) => p.gate(lead, { runId: run.id, delivery: "dev", round: p.get(run.id).round, candidate: p.get(run.id).candidate.head });
  return { root, p, lead, commit, build, check, repin, step, gate, start: () => p.start(lead, { clientId: `start-${++n}`, base: "dev" }) };
}

test("a pin step is done by the pin, for exactly the candidate pinned, once the steps before it are done", t => {
  const o = office(t);
  const first = o.commit("export const value = 2;\n");
  const run = o.start();
  const pinned = o.step(run, "pin");
  assert.equal(pinned.state, "blocked", "the pin does not let the checks start before the build is done");
  assert.deepEqual(pinned.evidence.map(e => [e.kind, e.candidate, e.byAgentId]), [["pin", first, o.lead.id]], "the office's own record of the start that pinned it");
  assert.equal(pinned.completedBy, o.lead.id);

  const built = o.build(run);
  assert.equal(o.step(built, "pin").state, "done", "nobody files the pin");
  assert.equal(o.step(built, "checks").state, "ready");
  assert.equal(o.gate(o.check(built)).allowed, true, "the gate takes the pin as done");
  assert.doesNotMatch(o.p.brief("authors", o.lead.id, o.p.get(run.id)), /pin: done[^\n]*done by the pin itself/);

  // A repair commit: the re-pin is a new round. The pin step is done again for the new candidate, by that call.
  const second = o.commit("export const value = 3;\n");
  const moved = o.repin(run);
  assert.equal(moved.round, run.round + 1);
  assert.deepEqual(o.step(moved, "pin").evidence.map(e => [e.kind, e.candidate, e.round]), [["pin", second, moved.round]], "a new record replaces the old one");
  assert.equal(o.step(moved, "pin").state, "blocked", "the build is asked again first");
  const rebuilt = o.check(o.build(moved));
  assert.equal(o.step(rebuilt, "pin").state, "done");
  assert.equal(o.gate(rebuilt).allowed, true);
});

test("a pin step is not done when the checkout moves on without a pin, and an agent can never file one", t => {
  const o = office(t);
  o.commit("export const value = 2;\n");
  const run = o.build(o.start());
  assert.equal(o.step(run, "pin").state, "done");
  writeFileSync(join(o.root, "src.ts"), "export const value = 'unpinned';\n");
  assert.equal(o.step(run, "pin").state, "stale", "the checkout no longer holds the pinned candidate");
  assert.match(o.step(run, "pin").problems!.join(" "), /refresh the pin/);
  git(o.root, "checkout", "--", "src.ts");
  assert.equal(o.step(run, "pin").state, "done", "back on the pinned candidate");

  // An agent's pin record is refused by the HTTP schema, and by the store whatever the step's state.
  const forged = { runId: run.id, clientId: "forged", expectedRevision: o.p.get(run.id).revision, nodeId: "pin", notes: "pinned", evidence: [{ kind: "pin" as const, summary: "pinned", candidate: o.p.get(run.id).candidate.head }] };
  assert.throws(() => pipelineSchemas.report.parse({ ...forged, session: { harness: "manual", sessionId: "captain" } }), /kind/);
  assert.throws(() => o.p.report(o.lead, forged));
  const reopened = o.p.branch(o.lead, { runId: run.id, clientId: "same-pin", expectedRevision: o.p.get(run.id).revision, selections: {}, rationale: "same candidate", candidate: "HEAD" });
  o.p["db"].prepare("UPDATE pipeline_runs SET snapshot = ? WHERE id = ?").run(JSON.stringify({ ...o.p.get(run.id), steps: reopened.steps.map(s => s.nodeId === "pin" ? { ...s, completedBy: null, evidence: [] } : s) }), run.id);
  assert.equal(o.step(run, "pin").state, "ready");
  assert.throws(() => o.p.report(o.lead, { ...forged, clientId: "forged-2", expectedRevision: o.p.get(run.id).revision }), { status: 422, code: "pipeline_pin_by_office" });
});

test("only a step whose evidence is the pin alone may declare it: reports, checks, approvals, run binding, crew, carry and commands are refused", () => {
  const withPin = (node: Record<string, unknown>) => validateGraph({ ...graph, nodes: graph.nodes.map(n => n.id === "pin" ? { ...n, ...node } : n) });
  assert.deepEqual(withPin({}).nodes.find(n => n.id === "pin")?.evidence, ["pin"], "kept through validation");
  for (const bad of [{ evidence: ["pin", "report"] }, { evidence: ["pin", "check"] }, { kind: "approval", evidence: ["pin"] }, { binding: "run" }, { by: "crew" }, { carry: "same-patch" }, { command: "npm test" }])
    assert.throws(() => withPin(bad), /"pin" evidence is written by the office/, JSON.stringify(bad));
});
