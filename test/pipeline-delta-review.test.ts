import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import { validateGraph } from "../src/server/pipelines/model.ts";
import type { PipelineGraph, PipelineNode, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, gitTemplate, tempDir } from "./helpers.ts";

// Cheap rounds (founder: "1 and 2, not 3"): a review step that declares `carry: "delta-review"` keeps its review over a
// re-pin that only added commits, and asks only for a review of the added commits; done needs both.
const nodes: PipelineNode[] = [
  { id: "build", label: "Crew builds", kind: "step", source: "builtin:work", evidence: ["report"] },
  { id: "review", label: "Architecture review", kind: "step", source: "builtin:work", evidence: ["report"], carry: "delta-review" },
  { id: "checks", label: "Tests", kind: "step", source: "builtin:check", evidence: ["check"], command: "npm test" },
  { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" },
];
const graph: PipelineGraph = { version: 1, id: "wave", label: "Cheap rounds", entry: "build", fields: [], nodes,
  edges: [{ id: "a", from: "build", to: "review" }, { id: "b", from: "review", to: "checks" }, { id: "c", from: "checks", to: "dev" }] };
const lines = (edits: Record<number, string> = {}) => Array.from({ length: 12 }, (_, i) => edits[i + 1] ?? `export const line${i + 1} = ${i + 1};`).join("\n") + "\n";
const short = (sha: string) => sha.slice(0, 10);

const copyTemplate = gitTemplate("pipeline-delta", (dir) => {
  const root = join(dir, "repo"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "src.ts"), lines()); writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
  const origin = join(dir, "origin.git"); git(dir, "init", "--bare", "-q", origin); git(root, "remote", "add", "origin", origin); git(root, "push", "-q", "origin", "dev");
  git(dir, "clone", "-q", "-b", "dev", origin, join(dir, "upstream"));
}, ["repo", "upstream"]);

function office(t: TestContext) {
  const dir = tempDir(t, "pipeline-delta"); copyTemplate(dir);
  const root = join(dir, "repo"), upstream = join(dir, "upstream");
  git(root, "checkout", "-q", "-b", "wave");
  let current = lines();
  const edit = (edits: Record<number, string>, message: string) => {
    current = current.split("\n").map((l, i) => edits[i + 1] ?? l).join("\n"); writeFileSync(join(root, "src.ts"), current); git(root, "commit", "-qam", message); return git(root, "rev-parse", "HEAD");
  };
  const advance = (edits: Record<number, string>) => { writeFileSync(join(upstream, "src.ts"), lines(edits)); git(upstream, "commit", "-qam", "upstream"); git(upstream, "push", "-q", "origin", "dev"); git(root, "fetch", "-q", "origin"); };
  const db = openDatabase(join(dir, "office.sqlite")); t.after(() => db.close());
  const lead = { id: "captain", name: "captain", identity: "captain", harness: "manual", cwd: root, teamId: "authors", role: "lead", paneId: null, status: "offline", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false } as WorldAgent;
  const state = { agents: [lead], teams: [{ id: "authors", name: "Authors", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }], repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('authors', 'Authors', 1, 'now')").run();
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('captain', 'captain', 'captain', 'authors', 'lead', 'now')").run();
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  const reports = join(dir, "reports"); mkdirSync(reports);
  let n = 0;
  const report = (run: PipelineRun, nodeId: string, complete = true) => {
    const file = join(reports, `${nodeId}-${++n}.md`); writeFileSync(file, `# ${nodeId}\nAll good.\n`);
    const input = { runId: run.id, clientId: `${nodeId}-${n}`, expectedRevision: p.get(run.id).revision, nodeId, notes: `${nodeId} done`, evidence: [{ kind: "report" as const, summary: `${nodeId}: all good`, path: file }] };
    return complete ? p.done(lead, input) : p.report(lead, input);
  };
  const endorse = (run: PipelineRun, nodeId: string) => p.done(lead, { runId: run.id, clientId: `endorse-${++n}`, expectedRevision: p.get(run.id).revision, nodeId, notes: "carried log still holds", evidence: [] });
  const check = (run: PipelineRun) => p.done(lead, { runId: run.id, clientId: `check-${++n}`, expectedRevision: p.get(run.id).revision, nodeId: "checks", notes: "passed",
    evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0, candidate: p.get(run.id).candidate.head }] });
  const repin = (run: PipelineRun, base?: string) => p.branch(lead, { runId: run.id, clientId: `repin-${++n}`, expectedRevision: p.get(run.id).revision, selections: {}, rationale: "repair commit", candidate: "HEAD", ...(base ? { base } : {}) });
  const step = (run: PipelineRun, id: string) => p.get(run.id).steps.find(s => s.nodeId === id)!;
  const gate = (run: PipelineRun) => p.gate(lead, { runId: run.id, delivery: "dev", round: p.get(run.id).round, candidate: p.get(run.id).candidate.head });
  const events = (kind: string) => db.prepare("SELECT detail FROM events WHERE kind = ?").all(kind).map(r => JSON.parse(String(r.detail)));
  const telemetry = () => { p.telemetry.flush(); return events("pipeline.telemetry.integration"); };
  return { root, p, lead, edit, advance, report, endorse, check, repin, step, gate, events, telemetry, start: () => p.start(lead, { clientId: `start-${++n}`, base: "origin/dev" }) };
}

test("a re-pin that adds a commit carries the review and asks only for the added commits; done needs the carried review and a delta report", t => {
  const o = office(t);
  const first = o.edit({ 2: "export const line2 = 'wave';" }, "wave");
  const run = o.check(o.report(o.report(o.start(), "build"), "review"));
  const reviewed = o.step(run, "review").evidence[0]!;
  const repair = o.edit({ 5: "export const line5 = 'repair';" }, "repair");
  const moved = o.report(o.repin(run), "build");

  const review = o.step(moved, "review");
  assert.equal(review.state, "reported", "the carried review counts, but the added commit is not reviewed yet");
  assert.deepEqual(review.delta, { from: first, to: repair, commits: 1, round: moved.round, fromRound: run.round });
  const copy = review.evidence.find(e => e.round === moved.round)!;
  assert.deepEqual([copy.carriedFrom?.mode, copy.carriedFrom?.evidenceId, copy.carriedFrom?.round], ["delta-review", reviewed.id, run.round]);
  const ask = `review only ${short(first)}..${short(repair)} (1 added commit`;
  assert.ok(o.p.brief("authors", o.lead.id, o.p.get(run.id)).split("\n").some(l => l.startsWith("review: reported") && l.includes(ask)), "status and briefing name the range");
  assert.match(o.gate(moved).reasons.join(" "), new RegExp(`review: reported.*${short(first)}\\.\\.${short(repair)}`), "and so does the gate's refusal");

  assert.throws(() => o.endorse(moved, "review"), (err: Error & { code?: string }) => err.code === "pipeline_delta_review" && err.message.includes(`${short(first)}..${short(repair)}`), "the carried review alone is not enough");
  const delta = o.report(moved, "review", false);
  assert.equal(o.step(delta, "review").state, "reported");
  const done = o.endorse(delta, "review");
  assert.equal(o.step(done, "review").state, "done");
  assert.equal(o.gate(o.check(done)).allowed, true);
  assert.deepEqual((o.telemetry().at(-1) as { added?: { steps: unknown[] } }).added?.steps, [{ nodeId: "review", records: 1, done: false, delta: { from: first, to: repair, commits: 1 } }]);
});

test("a delta still owed carries its start over the next re-pin; a finished one moves it to the old head", t => {
  const o = office(t);
  const first = o.edit({ 2: "export const line2 = 'wave';" }, "wave");
  const run = o.report(o.report(o.start(), "build"), "review");
  o.edit({ 5: "export const line5 = 'repair';" }, "repair");
  const owed = o.repin(run);
  const second = o.edit({ 6: "export const line6 = 'repair 2';" }, "repair 2");
  const again = o.report(o.repin(owed), "build");
  assert.deepEqual(o.step(again, "review").delta, { from: first, to: second, commits: 2, round: again.round, fromRound: owed.round }, "the first added commit is still owed");
  const done = o.endorse(o.report(again, "review", false), "review");
  const third = o.edit({ 7: "export const line7 = 'repair 3';" }, "repair 3");
  const later = o.repin(done);
  assert.equal(o.step(later, "review").state, "blocked", "the build is asked again first");
  assert.deepEqual(o.step(later, "review").delta, { from: second, to: third, commits: 1, round: later.round, fromRound: done.round });
  assert.deepEqual(o.step(later, "review").evidence.filter(e => e.round === later.round).map(e => e.carriedFrom?.mode), ["delta-review", "delta-review"], "the carried review and the delta report both carry");
});

test("a rewritten old commit carries nothing: the full review is asked again, as today", t => {
  const o = office(t);
  o.edit({ 2: "export const line2 = 'wave';" }, "wave");
  const run = o.report(o.report(o.start(), "build"), "review");
  writeFileSync(join(o.root, "src.ts"), lines({ 2: "export const line2 = 'wave, rewritten';" })); git(o.root, "commit", "--amend", "-qam", "wave, rewritten");
  o.edit({ 5: "export const line5 = 'more';" }, "more");
  const moved = o.repin(run);
  const review = o.step(moved, "review");
  assert.equal(review.state, "stale");
  assert.equal(review.delta, undefined);
  assert.ok(review.evidence.every(e => !e.carriedFrom));
  assert.doesNotMatch(o.p.brief("authors", o.lead.id, o.p.get(run.id)), /delta review/);
});

test("a rebase plus an added commit asks for the added commit from the rebased old head; a rebase that adds nothing leaves the review done", t => {
  const o = office(t);
  o.edit({ 2: "export const line2 = 'wave';" }, "wave");
  const run = o.report(o.report(o.start(), "build"), "review");
  o.advance({ 11: "export const line11 = 'upstream';" });
  git(o.root, "rebase", "-q", "origin/dev");
  const rebased = git(o.root, "rev-parse", "HEAD");
  const same = o.repin(run, "origin/dev");
  assert.equal(same.round, run.round + 1, "the merged bytes changed");
  assert.equal(o.step(same, "review").state, "done", "no commit was added: nothing more to review");
  assert.equal(o.step(same, "review").delta, undefined);
  o.report(same, "build");
  const repair = o.edit({ 5: "export const line5 = 'repair';" }, "repair");
  const moved = o.repin(same);
  assert.deepEqual(o.step(moved, "review").delta, { from: rebased, to: repair, commits: 1, round: moved.round, fromRound: same.round });
});

test("over an empty old range (pinned before its work) the review carries and owes the whole new range", t => {
  const o = office(t);
  const run = o.report(o.report(o.start(), "build"), "review");
  assert.equal(run.candidate.base, run.candidate.head);
  const work = o.edit({ 2: "export const line2 = 'wave';" }, "wave");
  const moved = o.repin(run);
  assert.deepEqual(o.step(moved, "review").delta, { from: run.candidate.base, to: work, commits: 1, round: moved.round, fromRound: run.round }, "nothing was reviewed, so everything is owed");
  assert.equal(o.step(moved, "build").state, "stale", "the undeclared build is done again");
});

test("only a reports-only, candidate-bound step may declare delta-review: checks, artifacts, reviews, approvals and run binding are refused", () => {
  const withNode = (node: Record<string, unknown>) => validateGraph({ ...graph, nodes: graph.nodes.map(n => n.id === "review" ? { ...n, ...node } : n) });
  assert.equal(withNode({}).nodes.find(n => n.id === "review")?.carry, "delta-review", "kept through validation");
  for (const bad of [{ evidence: ["check"] }, { evidence: ["check"], command: "npm test" }, { evidence: ["report", "artifact"] }, { evidence: ["review"] }, { kind: "approval", evidence: ["approval"] }])
    assert.throws(() => withNode(bad), /"carry" is "same-patch".* belongs to a step whose evidence is reports only/, JSON.stringify(bad));
  assert.throws(() => withNode({ binding: "run" }), /belongs to a candidate-bound step/);
});
