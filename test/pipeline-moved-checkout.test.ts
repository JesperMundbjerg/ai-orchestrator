import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import type { PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, gitTemplate, tempDir } from "./helpers.ts";

// A gated run whose checkout another agent moved to a different commit (run 1999be60, 2026-12-06): every
// candidate-bound step reads stale and done refuses, naming the checkout and where it is. Nothing is lost:
// checking the candidate out again makes the same stored evidence count, with no write.
const graph: PipelineGraph = { version: 1, id: "wave", label: "Bounded delivery", entry: "plan", fields: [],
  nodes: [{ id: "plan", label: "Plan", kind: "step", source: "builtin:check", binding: "run", evidence: ["report"] },
    { id: "checks", label: "Verify candidate", kind: "step", source: "builtin:check", evidence: ["check"] },
    { id: "final", label: "Final check", kind: "step", source: "builtin:check", evidence: ["check"] },
    { id: "deliver", label: "Deliver", kind: "delivery", delivery: "handoff" }],
  edges: [{ id: "planned", from: "plan", to: "checks" }, { id: "checked", from: "checks", to: "final" }, { id: "finish", from: "final", to: "deliver" }] };

const copyTemplate = gitTemplate("pipeline-moved-checkout", (dir) => {
  const root = join(dir, "repo"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "src.ts"), "export const value = 1;\n"); writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
});

function office(t: TestContext) {
  const dir = tempDir(t, "pipeline-moved-checkout"); copyTemplate(dir); const root = join(dir, "repo");
  const base = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "-qb", "wave"); writeFileSync(join(root, "src.ts"), "export const value = 2;\n"); git(root, "commit", "-qam", "the wave");
  const db = openDatabase(join(dir, "office.sqlite"));
  const lead = { id: "captain", name: "captain", identity: "captain", harness: "manual", cwd: root, teamId: "authors", role: "lead", paneId: null, status: "offline", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false } as WorldAgent;
  const state = { agents: [lead], teams: [{ id: "authors", name: "Authors", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }], repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('authors', 'Authors', 1, 'now')").run();
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('captain', 'captain', 'captain', 'authors', 'lead', 'now')").run();
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  t.after(() => db.close());
  let n = 0;
  const done = (run: PipelineRun, nodeId: string) => p.done(lead, { runId: run.id, clientId: `${nodeId}-${++n}`, expectedRevision: run.revision, nodeId, notes: "verified",
    evidence: [nodeId === "plan" ? { kind: "report", summary: "Planned", url: "https://example.invalid/plan" } : { kind: "check", summary: "Pass", command: "npm test", exitCode: 0 }] });
  return { dir, root, base, db, p, lead, done };
}

test("a gated run whose checkout moved to another commit reads stale, done names the drift, and checking the candidate out again restores it", t => {
  const o = office(t);
  let run = o.p.start(o.lead, { clientId: "start", base: o.base });
  for (const id of ["plan", "checks"]) run = o.done(run, id);
  const candidate = run.candidate.head;
  assert.deepEqual(run.steps.map(s => s.state), ["done", "done", "ready", "blocked"]);

  // Another agent's commit, made elsewhere, is checked out detached in this run's checkout; the work tree is clean.
  git(o.root, "checkout", "-q", "dev"); writeFileSync(join(o.root, "other.ts"), "export const other = 1;\n"); git(o.root, "add", "."); git(o.root, "commit", "-qm", "another wave");
  const other = git(o.root, "rev-parse", "HEAD"); git(o.root, "checkout", "-q", "wave"); git(o.root, "checkout", "-q", "--detach", other);

  run = o.p.get(run.id);
  // The run-bound plan still counts; every candidate-bound step is stale, and says where the checkout is.
  assert.deepEqual(run.steps.map(s => s.state), ["done", "stale", "blocked", "blocked"]);
  assert.match(run.steps[1]!.problems!.join("\n"), new RegExp(`is at ${other.slice(0, 10)}, not the pinned candidate ${candidate.slice(0, 10)}`));
  // A branch call with the same selections changes nothing, which is what the live run's last event showed.
  const stored = JSON.parse(String(o.db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get(run.id)!.snapshot)) as PipelineRun;
  run = o.p.branch(o.lead, { runId: run.id, clientId: "same", expectedRevision: run.revision, selections: {}, rationale: "re-select" });
  assert.equal(run.round, stored.round); assert.equal(run.candidate.head, candidate);
  assert.deepEqual(run.steps.map(s => s.evidence.map(e => e.fingerprint)), stored.steps.map(s => s.evidence.map(e => e.fingerprint)));
  assert.throws(() => o.done(run, "checks"), (err: Error) => /step is inactive, blocked or candidate is stale: checkout .* is at [0-9a-f]{10}, not the pinned candidate/.test(err.message));
  assert.throws(() => o.done(run, "final"), /step is inactive, blocked or candidate is stale: Final check \(final\) is blocked/);

  // The repair: the candidate checked out again. The same evidence counts at the same fingerprint, and the run goes on.
  git(o.root, "checkout", "-q", "wave");
  run = o.p.get(run.id);
  assert.deepEqual(run.steps.map(s => s.state), ["done", "done", "ready", "blocked"]);
  run = o.done(run, "final");
  assert.deepEqual(run.steps.map(s => s.state), ["done", "done", "done", "ready"]);
});

test("a run stored before integrationBranch and scopeRevision keeps its gated steps across a same-selection branch", t => {
  const o = office(t);
  let run = o.p.start(o.lead, { clientId: "start", base: o.base });
  for (const id of ["plan", "checks"]) run = o.done(run, id);
  // The old snapshot shape: no captured integration branch, no scope revision.
  const old = JSON.parse(String(o.db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get(run.id)!.snapshot)) as PipelineRun & { integrationBranch?: string };
  delete old.integrationBranch; delete old.scopeRevision;
  o.db.prepare("UPDATE pipeline_runs SET snapshot = ? WHERE id = ?").run(JSON.stringify(old), run.id);
  run = o.p.get(run.id);
  assert.deepEqual(run.steps.map(s => s.state), ["done", "done", "ready", "blocked"]);
  run = o.p.branch(o.lead, { runId: run.id, clientId: "same", expectedRevision: run.revision, selections: {}, rationale: "re-select" });
  assert.deepEqual(run.steps.map(s => s.state), ["done", "done", "ready", "blocked"]);
  assert.equal(run.scopeRevision ?? 0, 0);
});
