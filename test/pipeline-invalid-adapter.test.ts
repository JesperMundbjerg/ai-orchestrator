import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import type { PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, tempDir } from "./helpers.ts";

const graph: PipelineGraph = { version: 1, id: "wave", label: "Bounded delivery", entry: "checks", fields: [],
  nodes: [{ id: "checks", label: "Verify candidate", kind: "step", source: "builtin:check", evidence: ["check"] }, { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" }],
  edges: [{ id: "finish", from: "checks", to: "dev" }] };

/** A team working in a linked worktree of a repository whose main checkout holds orchestrator.json and whose dev is on a bare origin. */
function office(t: TestContext, integrationBranch = "dev") {
  const dir = tempDir(t, "pipeline-invalid-adapter");
  const root = join(dir, "repo"), wt = join(dir, "wave"), origin = join(dir, "origin.git");
  mkdirSync(root); git(root, "init", "-q", "-b", integrationBranch);
  const adapterFile = join(root, "orchestrator.json");
  writeFileSync(join(root, "src.ts"), "export const value = 1;\n"); writeFileSync(adapterFile, JSON.stringify({ project: "test", integrationBranch, pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
  git(dir, "init", "--bare", "-q", origin); git(root, "remote", "add", "origin", origin); git(root, "push", "-q", "origin", integrationBranch);
  git(root, "worktree", "add", "-q", "-b", "wave", wt);
  const commit = (text: string) => { writeFileSync(join(wt, "src.ts"), `export const value = ${JSON.stringify(text)};\n`); git(wt, "commit", "-qam", text); return git(wt, "rev-parse", "HEAD"); };
  // An edit the office must notice even within the same mtime second.
  let bump = 10;
  const writeAdapter = (text: string) => { writeFileSync(adapterFile, text); const at = new Date(Date.now() + (bump += 10) * 1000); utimesSync(adapterFile, at, at); };
  const db = openDatabase(join(dir, "office.sqlite")); t.after(() => db.close());
  const lead = { id: "captain", name: "captain", identity: "captain", harness: "manual", cwd: wt, teamId: "authors", role: "lead", paneId: null, status: "offline", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false } as WorldAgent;
  const state = { agents: [lead], teams: [{ id: "authors", name: "Authors", purpose: "", standing: true, path: null, branch: null, worktrees: [wt], handsTo: null, createdAt: "now" }], repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('authors', 'Authors', 1, 'now')").run();
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('captain', 'captain', 'captain', 'authors', 'lead', 'now')").run();
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  const start = () => p.start(lead, { clientId: `start-${Math.random()}`, base: `origin/${integrationBranch}` });
  const done = (run: PipelineRun) => p.done(lead, { runId: run.id, clientId: `done-${Math.random()}`, expectedRevision: run.revision, nodeId: "checks", notes: "Verified", evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0 }] });
  const gate = (run: PipelineRun, ref = `refs/heads/${integrationBranch}`) => p.gate(lead, { runId: run.id, delivery: "dev", round: run.round, candidate: run.candidate.head, operation: "push", repo: wt, ref });
  return { dir, root, wt, db, p, lead, commit, writeAdapter, start, done, gate };
}

test("a run in flight keeps passing its gate from its own copy when orchestrator.json becomes invalid; a new start refuses", t => {
  const o = office(t);
  o.commit("wave");
  const started = o.start();
  assert.equal((JSON.parse(String(o.db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get(started.id)!.snapshot)) as { integrationBranch?: string }).integrationBranch, "dev", "the run captures its integration branch at start");
  const before = o.gate(o.done(started));
  assert.equal(before.allowed, true, before.reasons.join("; "));

  // An edit that fails validation: the pipeline loses its entry.
  o.writeAdapter(JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: { ...graph, entry: "nowhere" } }));
  const view = o.p.teamView("authors");
  assert.equal(view.graph, null);
  assert.ok(view.problems.some(p => /orchestrator\.json is invalid: open runs keep the workflow they started with/.test(p)), view.problems.join("\n"));

  const run = o.p.get(started.id);
  assert.deepEqual(run.steps.map(s => s.state), ["done", "ready"], "the run is projected from its own graph");
  const after = o.gate(run);
  assert.deepEqual({ allowed: after.allowed, reasons: after.reasons }, { allowed: before.allowed, reasons: before.reasons }, "the gate decides as before");
  const elsewhere = o.gate(run, "refs/heads/elsewhere");
  assert.equal(elsewhere.allowed, false, "the captured integration branch still bounds the ref");
  assert.deepEqual(elsewhere.reasons, ["ref is not the run repository's protected dev delivery branch"]);

  const status = o.p.status(o.lead, run.id);
  assert.match(status.text, /orchestrator\.json is invalid/);
  assert.match(status.text, new RegExp(`Run ${run.id} decides by the workflow it started with: Bounded delivery`));

  assert.throws(() => o.start(), (err: Error & { status?: number }) => err.status === 409 && /no usable pipeline/.test(err.message) && /pipeline: entry must be a root node/.test(err.message));

  // Not JSON at all decides the same way.
  o.writeAdapter("{ not json");
  assert.equal(o.gate(o.p.get(run.id)).allowed, true);
});

test("an in-flight run's step can still be completed and re-based while the file is invalid, on the branch it captured", t => {
  const o = office(t, "trunk");
  o.commit("wave");
  const started = o.start();
  o.writeAdapter(JSON.stringify({ project: "test", integrationBranch: 7, pipeline: graph }));
  assert.equal(o.p.teamView("authors").graph, null);

  const finished = o.done(o.p.get(started.id));
  assert.equal(finished.steps.find(s => s.nodeId === "checks")!.state, "done");
  assert.equal(o.gate(finished).allowed, true, "push to trunk, the branch the run captured, not a guessed dev");
  assert.match(o.gate(finished, "refs/heads/dev").reasons.join(), /protected dev delivery branch/);

  // The integration branch moves on; the run is re-based onto it while the file is still broken.
  git(o.root, "commit", "-q", "--allow-empty", "-m", "next"); git(o.root, "push", "-q", "origin", "trunk");
  git(o.wt, "rebase", "-q", "origin/trunk");
  const rebased = o.p.branch(o.lead, { runId: started.id, clientId: "rebase", base: "origin/trunk", selections: {}, rationale: "rebased onto origin/trunk" });
  assert.equal(rebased.candidate.base, git(o.root, "rev-parse", "origin/trunk"));
});

test("a run that captured no integration branch refuses a protected push while the file is invalid instead of guessing dev", t => {
  const o = office(t);
  o.commit("wave");
  const started = o.done(o.start());
  // As a run started before runs captured it.
  const row = o.db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get(started.id)!;
  const legacy = JSON.parse(String(row.snapshot)); delete legacy.integrationBranch;
  o.db.prepare("UPDATE pipeline_runs SET snapshot = ? WHERE id = ?").run(JSON.stringify(legacy), started.id);
  assert.equal(o.gate(o.p.get(started.id)).allowed, true, "a valid file still names the branch");

  o.writeAdapter("[]");
  const refused = o.gate(o.p.get(started.id));
  assert.equal(refused.allowed, false);
  assert.match(refused.reasons.join(), /integration branch is unknown while orchestrator\.json is invalid/);
  // A readiness preflight with no Git operation still passes from the run's copy.
  const preflight = o.p.gate(o.lead, { runId: started.id, delivery: "dev", round: started.round, candidate: started.candidate.head });
  assert.equal(preflight.allowed, true, preflight.reasons.join("; "));
});

const preflight = (o: ReturnType<typeof office>, run: PipelineRun) => o.p.gate(o.lead, { runId: run.id, delivery: "dev", round: run.round, candidate: run.candidate.head });

test("a founder reset with an invalid file still refuses an old run's gate", t => {
  const o = office(t);
  o.commit("wave");
  const run = o.done(o.start());
  assert.equal(preflight(o, run).allowed, true);
  // Broken first, so the reset's own read cannot re-protect the team from a valid repository graph.
  o.writeAdapter("{ not json");
  o.p.saveOverride("authors", { expectedRevision: o.p.teamView("authors").revision, graph: null });
  assert.equal(o.p.teamView("authors").protected, false);
  const refused = preflight(o, o.p.get(run.id));
  assert.equal(refused.allowed, false);
  assert.ok(refused.reasons.includes("protected pipeline or repository is unavailable"), refused.reasons.join("; "));
});

test("a team rebound to another repository whose file is invalid still refuses an old run's gate", t => {
  const o = office(t);
  o.commit("wave");
  const run = o.done(o.start());
  const other = join(o.dir, "other"); mkdirSync(other); git(other, "init", "-q", "-b", "dev");
  const otherFile = join(other, "orchestrator.json");
  writeFileSync(otherFile, JSON.stringify({ project: "other", pipeline: graph })); git(other, "add", "."); git(other, "commit", "-qm", "base");
  o.p.saveOverride("authors", { expectedRevision: o.p.teamView("authors").revision, graph: null, repoRoot: other });
  assert.equal(o.p.teamView("authors").protected, true, "the other repository's valid graph protects the team");
  writeFileSync(otherFile, "{ not json"); const at = new Date(Date.now() + 60_000); utimesSync(otherFile, at, at);
  const view = o.p.teamView("authors");
  assert.equal(view.graph, null); assert.equal(view.protected, true);
  const refused = preflight(o, o.p.get(run.id));
  assert.equal(refused.allowed, false, "another repository's invalid file never lets this run decide from its copy");
  assert.ok(refused.reasons.includes("protected pipeline or repository is unavailable"), refused.reasons.join("; "));
});

test("with a team override supplying the graph, an invalid file refuses a new start with pipeline_adapter_invalid", t => {
  const o = office(t);
  o.p.saveOverride("authors", { expectedRevision: o.p.teamView("authors").revision, graph });
  o.writeAdapter("{ not json");
  assert.ok(o.p.teamView("authors").graph, "the override still gives the team a graph");
  o.commit("wave");
  assert.throws(() => o.start(), (err: Error & { status?: number; code?: string }) => err.status === 409 && err.code === "pipeline_adapter_invalid" && /repair orchestrator\.json before starting a run: orchestrator\.json is not valid JSON/.test(err.message));
});
