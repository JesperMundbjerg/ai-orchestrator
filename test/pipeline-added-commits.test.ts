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

// Cheap rounds (founder: "1 and 2, not 3"): a report-only step that declares `carry: "added-commits"` (a build or repair
// log) keeps its reports over a re-pin that only added commits, as reported, for the first mate to complete with `done`.
const nodes: PipelineNode[] = [
  { id: "build", label: "Crew builds", kind: "step", source: "builtin:work", evidence: ["report"], carry: "added-commits" },
  { id: "review", label: "Code review", kind: "step", source: "builtin:work", evidence: ["report"] },
  { id: "checks", label: "Tests", kind: "step", source: "builtin:check", evidence: ["check"], command: "npm test" },
  { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" },
];
const graph: PipelineGraph = { version: 1, id: "wave", label: "Cheap rounds", entry: "build", fields: [], nodes,
  edges: [{ id: "a", from: "build", to: "review" }, { id: "b", from: "review", to: "checks" }, { id: "c", from: "checks", to: "dev" }] };
const lines = (edits: Record<number, string> = {}) => Array.from({ length: 12 }, (_, i) => edits[i + 1] ?? `export const line${i + 1} = ${i + 1};`).join("\n") + "\n";
const short = (sha: string) => sha.slice(0, 10);

const copyTemplate = gitTemplate("pipeline-added", (dir) => {
  const root = join(dir, "repo"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "src.ts"), lines()); writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
  const origin = join(dir, "origin.git"); git(dir, "init", "--bare", "-q", origin); git(root, "remote", "add", "origin", origin); git(root, "push", "-q", "origin", "dev");
  git(dir, "clone", "-q", "-b", "dev", origin, join(dir, "upstream"));
}, ["repo", "upstream"]);

function office(t: TestContext) {
  const dir = tempDir(t, "pipeline-added"); copyTemplate(dir);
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
  const report = (run: PipelineRun, nodeId: string) => {
    const file = join(reports, `${nodeId}-${++n}.md`); writeFileSync(file, `# ${nodeId}\nAll good.\n`);
    return p.done(lead, { runId: run.id, clientId: `${nodeId}-${n}`, expectedRevision: p.get(run.id).revision, nodeId, notes: `${nodeId} done`, evidence: [{ kind: "report", summary: `${nodeId}: all good`, path: file }] });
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

test("a re-pin that adds a commit carries the build's reports as reported; one done completes it, and undeclared steps start over", t => {
  const o = office(t);
  const first = o.edit({ 2: "export const line2 = 'wave';" }, "wave");
  const run = o.check(o.report(o.report(o.start(), "build"), "review"));
  const built = o.step(run, "build").evidence[0]!;
  const repair = o.edit({ 5: "export const line5 = 'repair';" }, "repair");
  const moved = o.repin(run);
  assert.equal(moved.round, run.round + 1);

  const build = o.step(moved, "build");
  assert.equal(build.state, "reported", "carried, but the first mate completes it again");
  assert.equal(build.completedBy, null);
  const copy = build.evidence.find(e => e.round === moved.round)!;
  assert.notEqual(copy.id, built.id, "a new record, not the old one rewritten");
  assert.deepEqual([copy.carriedFrom?.mode, copy.carriedFrom?.round, copy.carriedFrom?.head, copy.carriedFrom?.evidenceId], ["added-commits", run.round, first, built.id]);
  assert.deepEqual(copy.carriedFrom?.added, { from: first, to: repair, commits: 1 }, "names the commits added on top of what was reported");
  assert.equal(o.p.evidenceFile(copy.id), built.storedPath, "the same hash-checked attachment under the copy's id");
  assert.match(o.p.brief("authors", o.lead.id, o.p.get(run.id)), new RegExp(`build: reported.*reports carried from round 1 \\(only commits were added: ${short(first)}\\.\\.${short(repair)}, 1\\)`));
  assert.equal(o.step(moved, "review").state, "stale", "a step without the declaration is asked again, as today");
  assert.equal(o.step(moved, "checks").state, "stale", "checks are never carried");

  const [event] = o.events("pipeline.evidence.added");
  assert.deepEqual([event.runId, event.round, event.fromRound, event.from, event.to, event.steps[0].mode, event.added.commits], [run.id, moved.round, run.round, first, repair, "added-commits", 1]);
  const noted = o.telemetry().at(-1) as { added?: unknown };
  assert.deepEqual(noted.added, { carried: true, fromRound: run.round, steps: [{ nodeId: "build", records: 1, done: false }], added: { from: first, to: repair, commits: 1 } });

  const again = o.check(o.report(o.endorse(moved, "build"), "review"));
  assert.equal(o.step(again, "build").state, "done");
  assert.equal(o.gate(again).allowed, true);
});

test("a rewritten old commit carries nothing: the build is reported again, and the office says why", t => {
  const o = office(t);
  const first = o.edit({ 2: "export const line2 = 'wave';" }, "wave");
  const run = o.report(o.start(), "build");
  git(o.root, "commit", "--amend", "-qam", "wave, reworded"); // same patch, new commit: still the same patch identity
  writeFileSync(join(o.root, "src.ts"), lines({ 2: "export const line2 = 'wave, rewritten';" })); git(o.root, "commit", "--amend", "-qam", "wave, rewritten");
  o.edit({ 5: "export const line5 = 'more';" }, "more");
  const moved = o.repin(run);
  assert.equal(o.step(moved, "build").state, "stale");
  assert.ok(o.step(moved, "build").evidence.every(e => !e.carriedFrom));
  assert.equal(o.events("pipeline.evidence.added").length, 0);
  const [rewritten] = o.events("pipeline.evidence.rewritten");
  assert.match(rewritten.why, new RegExp(`commit ${short(first)} was rewritten`));
  assert.equal((o.telemetry().at(-1) as { added?: { carried: boolean } }).added?.carried, false);
});

test("a clean rebase plus an added commit carries; uncommitted bytes in the new pin carry nothing", t => {
  const o = office(t);
  o.edit({ 2: "export const line2 = 'wave';" }, "wave");
  const run = o.report(o.start(), "build");
  o.advance({ 11: "export const line11 = 'upstream';" });
  git(o.root, "rebase", "-q", "origin/dev");
  const rebased = git(o.root, "rev-parse", "HEAD");
  const repair = o.edit({ 5: "export const line5 = 'repair';" }, "repair");
  const moved = o.repin(run, "origin/dev");
  assert.notEqual(moved.candidate.base, run.candidate.base, "the base moved");
  assert.deepEqual(o.step(moved, "build").evidence.find(e => e.round === moved.round)?.carriedFrom?.added, { from: rebased, to: repair, commits: 1 },
    "the added range starts at the rebased copy of the old head");
  assert.equal(o.step(moved, "build").state, "reported");

  const done = o.endorse(moved, "build");
  o.edit({ 6: "export const line6 = 'committed';" }, "committed");
  writeFileSync(join(o.root, "src.ts"), lines({ 2: "export const line2 = 'wave';", 5: "export const line5 = 'repair';", 6: "export const line6 = 'committed';", 11: "export const line11 = 'upstream';", 7: "export const line7 = 'dirty';" }));
  const dirty = o.repin(done);
  assert.equal(dirty.round, moved.round + 1);
  assert.equal(o.step(dirty, "build").state, "stale", "bytes no commit carries are never covered by a carried report");
  assert.match(o.events("pipeline.evidence.rewritten").at(-1).why, /uncommitted bytes/);
});

test("a rebase that adds no commit keeps a done step done, even after an earlier carry; a reported step stays reported", t => {
  const o = office(t);
  o.edit({ 2: "export const line2 = 'wave';" }, "wave");
  const run = o.report(o.start(), "build");
  o.edit({ 5: "export const line5 = 'repair';" }, "repair");
  const endorsed = o.endorse(o.repin(run), "build");
  assert.equal(o.step(endorsed, "build").state, "done", "one done after a carry over an added commit");

  // A clean rebase of the same two commits: nothing new to log, so the build stays done, with no done asked.
  o.advance({ 11: "export const line11 = 'upstream';" });
  git(o.root, "rebase", "-q", "origin/dev");
  const rebased = o.repin(endorsed, "origin/dev");
  assert.equal(rebased.round, endorsed.round + 1, "a new base is a new round");
  assert.equal(o.step(rebased, "build").state, "done", "the stale record of the first round does not stop it");
  assert.equal(o.step(rebased, "build").completedBy, o.lead.id);
  assert.deepEqual(o.step(rebased, "build").evidence.map(e => [e.round, e.carriedFrom?.mode, e.carriedFrom?.added?.commits]), [[rebased.round, "added-commits", 0]], "its evidence is the copies");
  assert.ok(o.step(rebased, "review").evidence.every(e => !e.carriedFrom), "an undeclared step carries nothing");
  assert.deepEqual(o.events("pipeline.evidence.added").at(-1).steps.map((s: { nodeId: string; done: boolean }) => [s.nodeId, s.done]), [["build", true]]);

  // A step that was only reported when the rebase came stays reported: a rebase never completes anything.
  o.edit({ 6: "export const line6 = 'again';", 11: "export const line11 = 'upstream';" }, "again");
  const reported = o.repin(rebased);
  assert.equal(o.step(reported, "build").state, "reported");
  o.advance({ 11: "export const line11 = 'upstream';", 12: "export const line12 = 'upstream again';" });
  git(o.root, "rebase", "-q", "origin/dev");
  const again = o.repin(reported, "origin/dev");
  assert.equal(o.step(again, "build").state, "reported");
  assert.equal(o.step(again, "build").completedBy, null);
});

test("edges that carry nothing, each with its reason: a merge, a shorter new range, an empty commit, old uncommitted bytes, an empty old range", t => {
  const carriesNothing = (o: ReturnType<typeof office>, moved: PipelineRun, why: RegExp) => {
    assert.equal(o.step(moved, "build").state, "stale", String(why));
    assert.ok(o.step(moved, "build").evidence.every(e => !e.carriedFrom), "no copy");
    assert.match(o.events("pipeline.evidence.rewritten").at(-1).why, why);
    assert.equal(o.events("pipeline.evidence.added").length, 0);
  };
  { // A merge in the new range has no single patch to compare.
    const o = office(t);
    o.edit({ 2: "export const line2 = 'wave';" }, "wave");
    const run = o.report(o.start(), "build");
    git(o.root, "checkout", "-q", "-b", "side", "HEAD~1"); writeFileSync(join(o.root, "side.ts"), "export const side = 1;\n"); git(o.root, "add", "."); git(o.root, "commit", "-qm", "side");
    git(o.root, "checkout", "-q", "wave"); git(o.root, "merge", "-q", "--no-ff", "-m", "merge side", "side");
    const merge = git(o.root, "rev-parse", "HEAD");
    carriesNothing(o, o.repin(run), new RegExp(`in the new range, commit ${short(merge)} is a merge`));
  }
  { // A new range shorter than the old one dropped a reported commit.
    const o = office(t);
    o.edit({ 2: "export const line2 = 'wave';" }, "wave");
    const second = o.edit({ 5: "export const line5 = 'second';" }, "second");
    const run = o.report(o.start(), "build");
    git(o.root, "reset", "-q", "--hard", "HEAD~1");
    carriesNothing(o, o.repin(run), new RegExp(`commit ${short(second)} is gone from the new range`));
  }
  { // An empty commit has no patch: named as empty, not as a merge.
    const o = office(t);
    o.edit({ 2: "export const line2 = 'wave';" }, "wave");
    const run = o.report(o.start(), "build");
    git(o.root, "commit", "-q", "--allow-empty", "-m", "empty");
    const empty = git(o.root, "rev-parse", "HEAD");
    o.edit({ 5: "export const line5 = 'repair';" }, "repair");
    carriesNothing(o, o.repin(run), new RegExp(`in the new range, commit ${short(empty)} is empty \\(it changes nothing\\)`));
  }
  { // The OLD candidate held bytes no commit carries: its report covered those, not a commit.
    const o = office(t);
    o.edit({ 2: "export const line2 = 'wave';" }, "wave");
    writeFileSync(join(o.root, "src.ts"), lines({ 2: "export const line2 = 'wave';", 7: "export const line7 = 'dirty';" }));
    const run = o.report(o.start(), "build");
    const dirtyHead = o.p.get(run.id).candidate.head;
    o.edit({ 7: "export const line7 = 'dirty';", 2: "export const line2 = 'wave';" }, "commit the dirty line");
    o.edit({ 9: "export const line9 = 'repair';" }, "repair");
    carriesNothing(o, o.repin(run), new RegExp(`candidate ${short(dirtyHead)} was pinned with uncommitted bytes`));
  }
  { // An empty OLD range (pinned before the work): a report on no commits covers none of what was added.
    const o = office(t);
    const run = o.report(o.start(), "build");
    assert.equal(run.candidate.base, run.candidate.head, "pinned before its work");
    o.edit({ 2: "export const line2 = 'wave';" }, "wave");
    carriesNothing(o, o.repin(run), new RegExp(`candidate ${short(run.candidate.head)} held no commits \\(pinned before its work\\)`));
  }
});

test("only a reports-only, candidate-bound step may declare added-commits: checks, artifacts, reviews, approvals and run binding are refused", () => {
  const withNode = (node: Record<string, unknown>) => validateGraph({ ...graph, nodes: graph.nodes.map(n => n.id === "build" ? { ...n, ...node } : n) });
  assert.equal(withNode({}).nodes.find(n => n.id === "build")?.carry, "added-commits", "kept through validation");
  for (const bad of [{ evidence: ["check"] }, { evidence: ["check"], command: "npm test" }, { evidence: ["report", "artifact"] }, { evidence: ["review"] }, { kind: "approval", evidence: ["approval"] }])
    assert.throws(() => withNode(bad), /"carry" is "same-patch".* belongs to a step whose evidence is reports only/, JSON.stringify(bad));
  assert.throws(() => withNode({ binding: "run" }), /belongs to a candidate-bound step/);
});
