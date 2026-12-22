// Crew close their own steps (the founder's decision, 2026-12-16, page comment pc-dc6f1df4c8: "apply the other changes as
// suggested", on "The crew could close its own steps and leave me only the land"). DESIGN "A crew member completes the step
// assigned to it"; PIPELINES "Who completes a step".
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { InboxError } from "../src/server/inbox.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import { validateGraph } from "../src/server/pipelines/model.ts";
import { closingRule, closureText } from "../src/ui/pipelines/model.ts";
import type { PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git } from "./helpers.ts";

const wave = (closedBy?: "assignee" | "lead"): PipelineGraph => ({ version: 1, id: "wave", label: "Bounded delivery", entry: "plan", fields: [], ...(closedBy ? { closedBy } : {}),
  nodes: [
    { id: "plan", label: "Plan the wave", kind: "step", source: "builtin:work", evidence: ["report"], binding: "run" },
    { id: "build", label: "Crew builds", kind: "step", source: "builtin:work", evidence: ["report"], by: "crew" },
    { id: "review", label: "Reviewer reads", kind: "step", source: "builtin:work", evidence: ["report"] },
    { id: "approve", label: "Founder approves", kind: "approval", source: "builtin:founder-approval", evidence: ["approval"] },
    { id: "deliver", label: "Hand off", kind: "delivery", delivery: "handoff" }],
  edges: [{ id: "e1", from: "plan", to: "build" }, { id: "e2", from: "build", to: "review" }, { id: "e3", from: "review", to: "approve" }, { id: "e4", from: "approve", to: "deliver" }] });

/** A team with first mate Clara and crew Gal and Ada, on a repository whose pipeline is `graph`. */
function office(t: TestContext, graph = wave()) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "office-crew-steps-"))); const root = join(dir, "repo");
  mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
  const db = openDatabase(join(dir, "office.sqlite"));
  const agent = (id: string, name: string, role: "lead" | "member") =>
    ({ id, name, identity: `claude:${root}@${name.toLowerCase()}`, harness: "claude", cwd: root, teamId: "crew", role, paneId: `p-${id}`, status: "idle", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false }) as WorldAgent;
  const lead = agent("lead00000001", "Clara", "lead"); const gal = agent("gal000000001", "Gal", "member"); const ada = agent("ada000000001", "Ada", "member");
  const state = { agents: [lead, gal, ada], teams: [{ id: "crew", name: "crew", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }],
    repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('crew', 'crew', 1, 'now')").run();
  for (const a of state.agents) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, ?, ?, 'now')").run(a.id, a.identity, a.name, a.teamId, a.role);
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let n = 0;
  const evidence = (summary: string) => [{ kind: "report" as const, summary, url: `https://example.invalid/${n}` }];
  const fresh = (run: PipelineRun) => p.get(run.id);
  const assign = (run: PipelineRun, nodeId: string, to: WorldAgent) => p.assign(lead, { runId: run.id, clientId: `assign-${n++}`, expectedRevision: fresh(run).revision, nodeId, agentId: to.id });
  const report = (run: PipelineRun, nodeId: string, by: WorldAgent, notes = "result") => p.report(by, { runId: run.id, clientId: `report-${n++}`, expectedRevision: fresh(run).revision, nodeId, notes, evidence: evidence(notes) });
  const done = (run: PipelineRun, nodeId: string, by: WorldAgent, withEvidence = true) => p.done(by, { runId: run.id, clientId: `done-${n++}`, expectedRevision: fresh(run).revision, nodeId, notes: "done", evidence: withEvidence ? evidence("done") : [] });
  const reopen = (run: PipelineRun, nodeId: string, by: WorldAgent, notes = "the build misses the edge case") => p.reopen(by, { runId: run.id, clientId: `reopen-${n++}`, expectedRevision: fresh(run).revision, nodeId, notes });
  const refusal = (fn: () => unknown): InboxError => { try { fn(); } catch (err) { assert.ok(err instanceof InboxError, String(err)); return err; } assert.fail("expected a refusal"); };
  const step = (run: PipelineRun, nodeId: string) => fresh(run).steps.find(s => s.nodeId === nodeId)!;
  /** A started run whose plan the first mate has completed, so the build is ready. */
  const planned = () => { const run = p.start(lead, { clientId: `start-${n++}` }); done(run, "plan", lead); return fresh(run); };
  return { p, lead, gal, ada, assign, report, done, reopen, refusal, step, planned, fresh };
}

test("a crew member completes the step assigned to it with its evidence, recorded as completed by it in the run and status", t => {
  const o = office(t);
  const run = o.planned();
  o.assign(run, "build", o.gal);
  const after = o.done(run, "build", o.gal);
  const build = after.steps.find(s => s.nodeId === "build")!;
  assert.equal(build.state, "done");
  assert.equal(build.completedBy, o.gal.id);
  assert.equal(build.evidence[0]!.byAgentId, o.gal.id);
  // A report first, then done endorsing it, is the same: the evidence evaluator is unchanged.
  o.assign(run, "review", o.ada); o.report(run, "review", o.ada, "reviewed");
  assert.equal(o.done(run, "review", o.ada, false).steps.find(s => s.nodeId === "review")!.completedBy, o.ada.id);
  const text = o.p.status(o.gal, run.id).text;
  assert.match(text, /build: done .*completed by Gal \(gal000000001\)/);
  assert.match(text, /plan: done .*completed by Clara \(lead00000001, first mate\)/);
  assert.match(text, /complete it with its evidence/, "the crew's briefing says it completes its own step");
  assert.equal(closureText(o.step(run, "build"), o.fresh(run)), "Completed by gal000000001");
  assert.equal(closureText(o.step(run, "plan"), o.fresh(run)), "Completed by lead00000001 (first mate)");
});

test("a crew member is refused on another member's step, an unassigned step, the plan, an approval, branches, re-pins, assignment, abandon and delivery", t => {
  const o = office(t);
  const started = o.p.start(o.lead, { clientId: "start" });
  // The plan stays the first mate's, even assigned to a crew member.
  o.assign(started, "plan", o.gal);
  let err = o.refusal(() => o.done(started, "plan", o.gal));
  assert.equal(err.status, 403); assert.equal(err.code, "pipeline_lead_required");
  assert.match(err.message, /Plan the wave \(plan\) is the run's plan \(run-bound\), which only the first mate completes/);
  assert.ok(err.message.includes("your first mate Clara (lead00000001)"), err.message);
  assert.equal(o.step(started, "plan").completedBy, null);
  o.done(started, "plan", o.lead);
  const run = o.fresh(started);
  o.assign(run, "build", o.gal);
  // Another member's step: the same refusal a report gets, naming the holder and how to take it over.
  err = o.refusal(() => o.done(run, "build", o.ada));
  assert.equal(err.code, "pipeline_not_assignee");
  assert.match(err.message, /^complete only your assigned step: Crew builds \(build\) is assigned to Gal \(gal000000001\)/);
  // A step nobody was given.
  o.done(run, "build", o.gal);
  err = o.refusal(() => o.done(run, "review", o.ada));
  assert.equal(err.code, "pipeline_not_assignee"); assert.match(err.message, /is not assigned to anyone/);
  o.assign(run, "review", o.ada); o.done(run, "review", o.ada);
  // An approval is the founder's, endorsed by the first mate: refused before anything else is judged.
  o.assign(run, "approve", o.ada);
  err = o.refusal(() => o.p.done(o.ada, { runId: run.id, clientId: "approve", expectedRevision: o.fresh(run).revision, nodeId: "approve", notes: "approved", evidence: [] }));
  assert.equal(err.code, "pipeline_lead_required"); assert.match(err.message, /endorses a founder approval, which only the first mate completes/);
  // Everything that is not closing one's own step stays the first mate's.
  const lead = (fn: () => unknown) => { const e = o.refusal(fn); assert.equal(e.code, "pipeline_lead_required", e.message); assert.match(e.message, /^Only the current first mate can start a run, select branches, re-base or re-pin, assign or reopen steps, abandon a run or deliver; a crew member reports and completes only the step assigned to it/); };
  err = o.refusal(() => o.p.branch(o.gal, { runId: run.id, clientId: "sel", expectedRevision: o.fresh(run).revision, selections: {}, rationale: "mine" }));
  assert.equal(err.code, "pipeline_lead_required"); assert.match(err.message, /^Only the current first mate can select a run's branches: .* Ask your first mate Clara \(lead00000001\)\.$/);
  // Its build does not declare that it adds commits, so the pin is the first mate's too (test/pipeline-crew-pin.test.ts has the crew's own case).
  err = o.refusal(() => o.p.branch(o.gal, { runId: run.id, clientId: "pin", expectedRevision: o.fresh(run).revision, selections: {}, rationale: "re-pin", candidate: "HEAD" }));
  assert.equal(err.code, "pipeline_lead_required"); assert.match(err.message, /^The pin is the first mate's to move, .*this run has no such step active\. Ask your first mate Clara \(lead00000001\) to pin [0-9a-f]{40}\.$/);
  lead(() => o.p.assign(o.gal, { runId: run.id, clientId: "take", expectedRevision: o.fresh(run).revision, nodeId: "approve", agentId: o.gal.id }));
  lead(() => o.p.reopen(o.gal, { runId: run.id, clientId: "undo", expectedRevision: o.fresh(run).revision, nodeId: "review", notes: "redo" }));
  lead(() => o.p.abandon(o.gal, { runId: run.id, clientId: "drop", notes: "no" }));
  lead(() => o.p.gate(o.gal, { runId: run.id, delivery: "handoff", round: run.round, candidate: run.candidate.head }));
  lead(() => o.p.start(o.gal, { clientId: "own-run" }));
});

test("the first mate reopens a step a crew member closed; the crew closes it again only with new evidence, the first mate as it stands", t => {
  const o = office(t);
  const run = o.planned();
  o.assign(run, "build", o.gal); o.done(run, "build", o.gal);
  const closed = o.step(run, "build"); const first = closed.evidence.map(e => e.id);
  const reopened = o.reopen(run, "build", o.lead).steps.find(s => s.nodeId === "build")!;
  assert.equal(reopened.completedBy, null);
  assert.equal(reopened.state, "reported", "its evidence stays, as history the first mate may still endorse");
  assert.deepEqual(reopened.reopened && { by: reopened.reopened.byAgentId, was: reopened.reopened.completedBy, ids: reopened.reopened.evidenceIds, notes: reopened.reopened.notes },
    { by: o.lead.id, was: o.gal.id, ids: first, notes: "the build misses the edge case" });
  assert.equal(o.step(run, "review").state, "blocked", "the step after it waits again");
  assert.match(o.p.status(o.gal, run.id).text, /build: reported .*reopened by Clara \(lead00000001, first mate\) \(completed by Gal \(gal000000001\) before\): the build misses the edge case/);
  assert.match(closureText(o.step(run, "build"), o.fresh(run))!, /^Reopened by lead00000001 \(first mate\): the build misses the edge case/);
  // The crew cannot close it again on what it was reopened over.
  const err = o.refusal(() => o.done(run, "build", o.gal, false));
  assert.equal(err.status, 409); assert.equal(err.code, "pipeline_reopened");
  assert.ok(err.message.includes("reopened by Clara (lead00000001): the build misses the edge case"), err.message);
  // New evidence closes it.
  o.report(run, "build", o.gal, "edge case fixed");
  assert.equal(o.done(run, "build", o.gal, false).steps.find(s => s.nodeId === "build")!.completedBy, o.gal.id);
  // The first mate may complete a reopened step as it stands (here by endorsing the crew's report on crew work).
  o.reopen(run, "build", o.lead, "second look");
  const lead = o.done(run, "build", o.lead, false).steps.find(s => s.nodeId === "build")!;
  assert.equal(lead.state, "done"); assert.equal(lead.completedBy, o.lead.id);
  // Only a completed step reopens; a condition or delivery never does.
  assert.equal(o.refusal(() => o.reopen(run, "review", o.lead)).code, "pipeline_not_done");
  assert.equal(o.refusal(() => o.reopen(run, "deliver", o.lead)).status, 409);
});

test("a workflow may keep completing steps to the first mate with closedBy: lead", t => {
  const o = office(t, wave("lead"));
  const run = o.planned();
  o.assign(run, "build", o.gal);
  const err = o.refusal(() => o.done(run, "build", o.gal));
  assert.equal(err.code, "pipeline_lead_required");
  assert.match(err.message, /this workflow \(Bounded delivery\) keeps completing steps to the first mate \("closedBy": "lead"\)/);
  assert.equal(o.step(run, "build").state, "ready", "the refused done recorded nothing");
  o.report(run, "build", o.gal);
  assert.equal(o.done(run, "build", o.lead, false).steps.find(s => s.nodeId === "build")!.completedBy, o.lead.id);
  assert.match(o.p.status(o.gal, run.id).text, /only your first mate may complete steps or deliver/);
  assert.equal(closingRule(o.fresh(run).graph), "This workflow keeps completing steps to the current first mate.");
  assert.match(closingRule(wave()), /^A crew member completes the step assigned to it/);
});

test("closedBy is assignee or lead, kept in the graph and its policy", () => {
  assert.equal(validateGraph(wave("lead")).closedBy, "lead");
  assert.equal(validateGraph(wave()).closedBy, undefined, "omitted means the crew closes its own steps");
  assert.throws(() => validateGraph({ ...wave(), closedBy: "crew" }), { code: "pipeline_invalid", message: /"closedBy" is "assignee"/ });
});

// Einstein read "assign a crew member" on a build already assigned, and took it to be unassigned (run 2d29b42d, 2026-12-22).
test("an assigned crew step names who has it and what they do next; the assign command shows only while nobody has it", t => {
  const o = office(t);
  const run = o.planned();
  const line = (nodeId: string) => o.p.status(o.lead, run.id).text.split("\n").find(l => l.startsWith(`${nodeId}: `))!;
  const gate = () => o.p.gate(o.lead, { runId: run.id, round: 1, candidate: run.candidate.head, delivery: "handoff" }).reasons.find(r => r.startsWith("build: "))!;
  const built = () => o.refusal(() => o.report(run, "build", o.lead)).message;
  const assign = new RegExp(`assign ${run.id} build AGENT`);
  assert.match(line("build"), /so assign a crew member .* who reports and completes it/);
  for (const text of [line("build"), gate(), built()]) assert.match(text, assign, "nobody has it");

  o.assign(run, "build", o.gal);
  assert.match(line("build"), /; crew work: Gal \(gal000000001\) has it: they report and complete it next/);
  assert.match(gate(), /; crew work: Gal \(gal000000001\) has it: they report and complete it next/);
  assert.match(built(), /is refused\. Gal \(gal000000001\) has it; they report with .*pipeline report/);
  for (const text of [line("build"), gate(), built()]) assert.doesNotMatch(text, /pipeline assign/, "Gal already has it");
  o.gal.status = "offline";
  assert.match(line("build"), /Gal \(gal000000001\) has it, but is offline: they report/);
  o.gal.status = "idle";

  // Not yet its turn: a reopened plan holds the build back.
  o.reopen(run, "plan", o.lead);
  assert.match(line("build"), /^build: blocked .*Gal \(gal000000001\) has it: they report and complete it once the steps before it are done/);
  o.done(run, "plan", o.lead);

  // Assigned to someone who cannot do it is nobody having it: the first mate never builds, and Gal may leave the team.
  o.assign(run, "build", o.lead);
  assert.match(line("build"), assign);
  o.assign(run, "build", o.gal); o.gal.teamId = "elsewhere";
  assert.match(line("build"), assign);
  o.gal.teamId = "crew";

  // Gal reports, then becomes first mate: that report no longer counts, and whoever has the step now must report it.
  o.report(run, "build", o.gal);
  o.lead.role = "member"; o.gal.role = "lead";
  const status = () => o.p.status(o.gal, run.id).text; const problem = () => o.step(run, "build").problems!.join("; ");
  assert.match(problem(), assign, "the new first mate cannot have it");
  o.p.assign(o.gal, { runId: run.id, clientId: "hand-on", expectedRevision: o.fresh(run).revision, nodeId: "build", agentId: o.ada.id });
  assert.match(problem(), /whose own evidence never counts for it; Ada \(ada000000001\) has it, and must report it$/);
  assert.match(status(), /build: stale .*Ada \(ada000000001\) has it: they report and complete it next/);
});

test("where the first mate closes steps, an assigned crew step says the crew member reports and the first mate completes", t => {
  const o = office(t, wave("lead"));
  const run = o.planned();
  o.assign(run, "build", o.gal);
  assert.match(o.p.status(o.lead, run.id).text, /build: ready .*Gal \(gal000000001\) has it: they report it next, and the first mate then completes it/);
});
