import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import type { PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, gitTemplate, tempDir } from "./helpers.ts";

// Cheap rounds (founder: "1 and 2, not 3"): a re-pin that leaves the run's scope unchanged never resets a run-bound step.
// New bytes are a new round for what describes the candidate; a plan describes the run and its selection scope.
const graph: PipelineGraph = { version: 1, id: "wave", label: "Planned delivery", entry: "plan",
  fields: [{ id: "docs", label: "Docs changed (set by the changed paths)?", type: "boolean" }],
  nodes: [
    { id: "plan", label: "First mate plans the wave", kind: "step", source: "builtin:work", evidence: ["report"], binding: "run" },
    { id: "build", label: "Crew builds", kind: "step", source: "builtin:work", evidence: ["report"] },
    { id: "proof", label: "Docs proofread", kind: "step", source: "builtin:work", evidence: ["report"] },
    { id: "checks", label: "Tests", kind: "step", source: "builtin:check", evidence: ["check"] },
    { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" },
  ],
  edges: [{ id: "a", from: "plan", to: "build" }, { id: "b", from: "build", to: "checks" }, { id: "c", from: "build", to: "proof", when: { field: "docs", equals: true } },
    { id: "d", from: "proof", to: "checks" }, { id: "e", from: "checks", to: "dev" }],
  pathRules: [{ prefixes: ["docs/"], set: { field: "docs", equals: true, otherwise: false }, message: "Docs changed" }] };

const copyTemplate = gitTemplate("pipeline-run-bound", (dir) => {
  const root = join(dir, "repo"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "src.ts"), "export const value = 1;\n"); writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
}, ["repo"]);

function office(t: TestContext) {
  const dir = tempDir(t, "pipeline-run-bound"); copyTemplate(dir);
  const root = join(dir, "repo"); git(root, "checkout", "-q", "-b", "wave");
  const db = openDatabase(join(dir, "office.sqlite")); t.after(() => db.close());
  const lead = { id: "captain", name: "captain", identity: "captain", harness: "manual", cwd: root, teamId: "authors", role: "lead", paneId: null, status: "offline", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false } as WorldAgent;
  const state = { agents: [lead], teams: [{ id: "authors", name: "Authors", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }], repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('authors', 'Authors', 1, 'now')").run();
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('captain', 'captain', 'captain', 'authors', 'lead', 'now')").run();
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  let n = 0;
  const commit = (file: string, text: string) => { mkdirSync(join(root, file, ".."), { recursive: true }); writeFileSync(join(root, file), text); git(root, "add", "."); git(root, "commit", "-qm", `edit ${file}`); };
  const report = (run: PipelineRun, nodeId: string) => p.done(lead, { runId: run.id, clientId: `${nodeId}-${++n}`, expectedRevision: p.get(run.id).revision, nodeId, notes: `${nodeId} done`,
    evidence: [{ kind: "report", summary: `${nodeId} report`, url: `https://example.invalid/${nodeId}/${n}` }] });
  const repin = (run: PipelineRun) => p.branch(lead, { runId: run.id, clientId: `repin-${++n}`, expectedRevision: p.get(run.id).revision, selections: {}, rationale: "repair commit", candidate: "HEAD" });
  const step = (run: PipelineRun, id: string) => p.get(run.id).steps.find(s => s.nodeId === id)!;
  return { p, lead, commit, report, repin, step, start: () => p.start(lead, { clientId: `start-${++n}` }) };
}

test("a re-pin to new bytes that leaves the scope unchanged keeps a run-bound plan done, while the candidate-bound steps start over", t => {
  const o = office(t);
  o.commit("src.ts", "export const value = 2;\n");
  const run = o.report(o.report(o.start(), "plan"), "build");
  const planned = o.step(run, "plan").evidence[0]!;
  o.commit("src.ts", "export const value = 3;\n");
  const moved = o.repin(run);
  assert.equal(moved.round, run.round + 1, "new intended bytes are a new round");
  assert.equal(o.step(moved, "plan").state, "done", "the plan is not reset by a re-pin within the same scope");
  assert.equal(o.step(moved, "plan").completedBy, o.lead.id);
  assert.deepEqual(o.step(moved, "plan").evidence.map(e => e.id), [planned.id], "the same record: nothing is copied or rewritten");
  assert.equal(o.step(moved, "build").state, "stale", "candidate-bound evidence describes the old bytes");
  assert.equal(o.step(moved, "build").completedBy, null);
});

test("a re-pin whose changed paths re-scope the run resets the run-bound plan, and an old plan never revives", t => {
  const o = office(t);
  o.commit("src.ts", "export const value = 2;\n");
  const run = o.report(o.start(), "plan");
  o.commit("docs/guide.md", "# Guide\n");
  const moved = o.repin(run);
  assert.equal(moved.scopeRevision, 1, "the diff now sets docs = true: a new scope");
  assert.equal(o.step(moved, "plan").state, "stale");
  assert.equal(o.step(moved, "proof").state, "blocked", "the re-scoped run activates the proofread");
  const replanned = o.report(moved, "plan");
  assert.equal(o.step(replanned, "plan").state, "done");
});
