import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { InboxError } from "../src/server/errors.ts";
import { configureGit, defaultRunner, isGitPending, resetGitCache } from "../src/server/gitcache.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import type { PipelineGateInput, PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, gitTemplate, tempDir } from "./helpers.ts";

// The gate decides what may land. Every reason it has to refuse, and the delivery check before it, each from a run it allows.
const graph: PipelineGraph = { version: 1, id: "wave", label: "Bounded delivery", entry: "look", fields: [{ id: "visual", label: "Visual", type: "boolean" }],
  nodes: [
    { id: "look", label: "Visible change", kind: "condition", field: "visual" },
    { id: "shots", label: "Take pictures", kind: "step", source: "builtin:check", evidence: ["check"] },
    { id: "checks", label: "Verify candidate", kind: "step", source: "builtin:check", evidence: ["check"] },
    { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" },
    { id: "accept", label: "Accept the work", kind: "delivery", delivery: "review" }],
  edges: [{ id: "seen", from: "look", to: "shots", port: "true" }, { id: "unseen", from: "look", to: "checks", port: "false" }, { id: "taken", from: "shots", to: "checks" },
    { id: "land", from: "checks", to: "dev" }, { id: "verdict", from: "checks", to: "accept" }],
  pathRules: [{ prefixes: ["ui"], require: { field: "visual", equals: true }, message: "a change in ui is visible" }] };

/** A repository with dev published to a bare origin, a crew worktree on a feature branch, and another repository beside it. */
const copyTemplate = gitTemplate("pipeline-gate-refusals", (dir) => {
  const make = (name: string) => { const root = join(dir, name); mkdirSync(root); git(root, "init", "-q", "-b", "dev"); writeFileSync(join(root, "a.txt"), "a\n"); return root; };
  const root = make("repo"); writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  const other = make("other");
  for (const repo of [root, other]) { git(repo, "add", "."); git(repo, "commit", "-qm", "base"); }
  const origin = join(dir, "origin.git"); git(dir, "init", "--bare", "-q", origin); git(root, "remote", "add", "origin", origin); git(root, "push", "-q", "origin", "dev");
}, ["repo"]);

function office(t: TestContext) {
  const dir = realpathSync(tempDir(t, "pipeline-gate-refusals")); copyTemplate(dir);
  const root = join(dir, "repo"), other = join(dir, "other");
  const worktree = (name: string, file = "a.txt") => { const path = join(dir, name); git(root, "worktree", "add", "-q", "-b", name, path, "dev"); mkdirSync(join(path, file, ".."), { recursive: true }); writeFileSync(join(path, file), `${name}\n`); git(path, "add", "."); git(path, "commit", "-qm", name); return path; };
  const wave = worktree("wave");
  const db = openDatabase(join(dir, "office.sqlite")); t.after(() => db.close());
  const agent = (id: string, teamId: string, role: "lead" | "member") => ({ id, name: id, identity: id, harness: "manual", cwd: teamId === "authors" ? wave : dir, teamId, role, paneId: null, status: "offline", helpers: [], taskIds: [], doing: null, waitingOnYou: false }) as unknown as WorldAgent;
  const lead = agent("captain", "authors", "lead"), crew = agent("deckhand", "authors", "member"), outsider = agent("stranger", "others", "lead");
  const team = (id: string) => ({ id, name: id, purpose: "", standing: true, path: null, branch: null, worktrees: id === "authors" ? [wave] : [], handsTo: null, createdAt: "now" });
  const state = { agents: [lead, crew, outsider], teams: [team("authors"), team("others")], repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  for (const x of state.teams) db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES (?, ?, 1, 'now')").run(x.id, x.name);
  for (const a of state.agents) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, ?, ?, 'now')").run(a.id, a.identity, a.name, a.teamId, a.role);
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  // The reason codes of each gate result, as the office records them.
  let codes: string[] = []; const note = p.telemetry.note.bind(p.telemetry);
  p.telemetry.note = (...args) => { if (args[0] === "gate") codes = (args[3] as { reasons: { code: string }[] }).reasons.map(r => r.code); note(...args); };
  let n = 0; const edit = (run: PipelineRun) => ({ runId: run.id, clientId: `edit-${n++}`, expectedRevision: p.get(run.id).revision });
  const start = (options: { checkout?: string; visual?: boolean; work?: string } = {}) => {
    const run = p.start(lead, { clientId: `start-${n++}`, base: "origin/dev", checkout: options.checkout ?? wave, ...(options.work ? { workId: options.work, workRound: 1 } : {}) });
    return p.branch(lead, { ...edit(run), selections: { visual: options.visual ?? false }, rationale: "What the change shows" });
  };
  const done = (run: PipelineRun, nodeId = "checks") => p.done(lead, { ...edit(run), nodeId, notes: "Verified", evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0 }] });
  const push = (run: PipelineRun, change: Partial<PipelineGateInput> = {}): PipelineGateInput => ({ runId: run.id, delivery: "dev", round: run.round, candidate: run.candidate.head, operation: "push", repo: wave, ref: "refs/heads/dev", ...change });
  /** What one decision answered: "allowed", or its reason codes and what it said, whether it returned the refusal or threw it. */
  const ask = (decide: () => { allowed: boolean; reasons: string[] } | PipelineRun | null) => {
    codes = [];
    try { const answer = decide(); return !answer || !("allowed" in answer) || answer.allowed ? { codes: ["allowed"], text: "" } : { codes, text: answer.reasons.join("; ") }; }
    catch (err) { if (!(err instanceof InboxError) || isGitPending(err)) throw err; return { codes, text: err.message }; }
  };
  const gate = (input: PipelineGateInput, who = lead) => ask(() => p.gate(who, input));
  const deliver = (delivery: "handoff" | "review", input?: PipelineGateInput, who = lead) => ask(() => p.requireDelivery(who, delivery, input));
  const refuses = (what: string, answer: { codes: string[]; text: string }, expected: string[], says: RegExp) => { assert.deepEqual(answer.codes, expected, `${what}: ${answer.text}`); assert.match(answer.text, says, what); };
  return { dir, root, other, wave, worktree, db, state, lead, crew, outsider, p, start, done, push, gate, deliver, refuses, edit };
}

test("the gate refuses a delivery that names another round, candidate, boundary, step, repository or branch than the run's", t => {
  const o = office(t);
  const run = o.done(o.start());
  assert.deepEqual(o.gate(o.push(run)).codes, ["allowed"]);
  const say = (what: string, change: Partial<PipelineGateInput>, codes: string[], says: RegExp) => o.refuses(what, o.gate(o.push(run, change)), codes, says);
  say("another round", { round: 2 }, ["stale_round"], /stale run round/);
  say("another candidate", { candidate: git(o.root, "rev-parse", "dev") }, ["stale_candidate"], /stale candidate/);
  say("a boundary the run does not have", { delivery: "handoff", operation: undefined }, ["no_boundary"], /no active handoff boundary/);
  say("a step that is no internal review", { delivery: "handoff", operation: undefined, nodeId: "checks" }, ["not_review_step"], /not an active internal review step/);
  say("no repository or branch", { repo: undefined, ref: undefined }, ["operation_incomplete", "ref_not_protected"], /needs dev boundary, repository and ref/);
  say("a pull request", { operation: "pr" }, ["operation_unsupported"], /no authorized release/);
  say("another repository", { repo: o.other }, ["operation_repo_mismatch"], /does not match run/);
  say("a repository that is gone", { repo: join(o.dir, "gone") }, ["operation_repo_unavailable"], /repository unavailable/);
  say("another branch", { ref: "refs/heads/main" }, ["ref_not_protected"], /not the run repository's protected dev/);
  o.refuses("someone who is not the first mate", o.gate(o.push(run), o.crew), ["pipeline_lead_required"], /Only the current first mate/);
  o.refuses("a run that does not exist", o.gate(o.push(run, { runId: "nothing" })), ["http_404"], /no pipeline run/);
  assert.deepEqual(o.gate(o.push(run)).codes, ["allowed"], "none of it changed the run");
});

test("the gate refuses a run whose steps, selections, paths, checkout, pipeline or state do not hold", t => {
  const o = office(t);
  let run = o.start();
  o.refuses("a step not done", o.gate(o.push(run)), ["step_ready"], /checks: ready/);
  run = o.done(run);
  assert.deepEqual(o.gate(o.push(run)).codes, ["allowed"]);

  writeFileSync(join(o.wave, "a.txt"), "edited\n");
  o.refuses("edited since", o.gate(o.push(run)), ["stale_candidate", "uncommitted_candidate", "step_stale"], /commit intended bytes/);
  writeFileSync(join(o.wave, "a.txt"), "wave\n");
  renameSync(o.wave, `${o.wave}-away`); o.state.teams[0]!.worktrees = [o.root];
  o.refuses("a checkout that is gone", o.gate(o.push(run, { repo: o.root })), ["stale_candidate", "candidate_unavailable", "step_stale"], /committed dev candidate is unavailable/);
  renameSync(`${o.wave}-away`, o.wave); o.state.teams[0]!.worktrees = [o.wave];
  assert.deepEqual(o.gate(o.push(run)).codes, ["allowed"], "back as it was");

  // The pipeline itself: a team with no repository any more, and an unknown integration branch.
  o.state.teams[0]!.worktrees = []; o.lead.cwd = o.dir; o.crew.cwd = o.dir;
  o.refuses("no repository", o.gate(o.push(run)), ["pipeline_unavailable"], /protected pipeline or repository is unavailable/);
  o.state.teams[0]!.worktrees = [o.other];
  o.refuses("another repository, with no pipeline", o.gate(o.push(run)), ["pipeline_unavailable"], /protected pipeline or repository is unavailable/);
  o.state.teams[0]!.worktrees = [o.wave]; o.lead.cwd = o.wave; o.crew.cwd = o.wave;
  const adapter = join(o.root, "orchestrator.json"); const valid = JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }); let bump = 0;
  const write = (text: string) => { writeFileSync(adapter, text); const at = new Date(Date.now() + ++bump * 60_000); utimesSync(adapter, at, at); };
  const snapshot = String(o.db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get(run.id)!.snapshot);
  write("{ not json"); o.db.prepare("UPDATE pipeline_runs SET snapshot = json_remove(snapshot, '$.integrationBranch') WHERE id = ?").run(run.id);
  o.refuses("an unknown integration branch", o.gate(o.push(run)), ["integration_branch_unknown"], /integration branch is unknown/);
  write(valid); o.db.prepare("UPDATE pipeline_runs SET snapshot = ? WHERE id = ?").run(snapshot, run.id);
  assert.deepEqual(o.gate(o.push(run)).codes, ["allowed"], "back as it was");

  // What the change selects and touches.
  const ui = o.worktree("ui", "ui/page.txt"); o.state.teams[0]!.worktrees.push(ui);
  const bare = o.p.start(o.lead, { clientId: "bare", base: "origin/dev", checkout: ui });
  o.refuses("nothing selected", o.gate(o.push(bare)), ["selection_missing", "path_scope", "no_boundary", "step_blocked"], /a change in ui is visible/);

  // Dev moved on: this candidate can no longer land as itself.
  const later = o.worktree("later", "later.txt"); git(later, "push", "-q", "origin", "later:dev");
  o.refuses("behind dev", o.gate(o.push(run)), ["candidate_behind"], /is behind origin\/dev/);
  o.p.abandon(o.lead, { ...o.edit(run), notes: "replaced" });
  o.refuses("a closed run", o.gate(o.push(run, { operation: undefined })), ["run_closed"], /already abandoned/);
  o.p.archiveTeam("authors", { reason: "deleted", teamName: "Authors" } as Parameters<Pipelines["archiveTeam"]>[1]);
  o.refuses("an archived run", o.gate(o.push(bare)), ["run_archived"], /run is archived/);
});

test("the review gate refuses work the run is not bound to, at another round, for another team or with other bytes", t => {
  const o = office(t);
  o.db.prepare("INSERT INTO work (id, title, summary, from_agent_id, from_team_id, to_team_id, state, created_at, updated_at) VALUES ('w1', 'Feature', '', 'stranger', 'others', 'authors', 'in_review', 'now', 'now')").run();
  const run = o.done(o.start({ work: "w1" }));
  const review = (change: Partial<PipelineGateInput> = {}): PipelineGateInput => ({ runId: run.id, delivery: "review", round: run.round, candidate: run.candidate.head, workId: "w1", workRound: 1, ...change });
  const both = (what: string, codes: string[], says: RegExp, change: Partial<PipelineGateInput> = {}) => { o.refuses(what, o.gate(review(change)), codes, says); o.refuses(`${what}, delivered`, o.deliver("review", review(change)), codes, says); };
  assert.deepEqual([o.gate(review()).codes, o.deliver("review", review()).codes], [["allowed"], ["allowed"]]);
  both("no work named", ["work_round_mismatch"], /bound to another work round/, { workId: undefined, workRound: undefined });
  both("another round of it", ["work_round_mismatch"], /bound to another work round/, { workRound: 2 });
  const set = (column: string, value: string | number) => o.db.prepare(`UPDATE work SET ${column} = ? WHERE id = 'w1'`).run(value);
  set("round", 2); both("a newer round", ["pipeline_stale_round"], /stale review work round/); set("round", 1);
  set("state", "accepted"); both("work already accepted", ["pipeline_stale_round"], /stale review work round/); set("state", "in_review");
  set("to_team_id", "others"); both("another team's to review", ["http_403"], /only the receiving team/); set("to_team_id", "authors");
  o.db.prepare("INSERT INTO pipeline_work_bindings (work_id, round, run_id, fingerprint) VALUES ('w1', 1, ?, 'other-bytes')").run(run.id);
  both("other bytes than were handed over", ["pipeline_stale_candidate"], /differs from the handed-over candidate/);
});

test("the delivery check refuses before the gate: no run named, another team's run or not the first mate; a team without a pipeline is not governed", t => {
  const o = office(t);
  const run = o.done(o.start());
  const handoff: PipelineGateInput = { runId: run.id, delivery: "handoff", round: run.round, candidate: run.candidate.head };
  o.refuses("no run named", o.deliver("handoff"), ["gate_required"], /needs a pipeline run, candidate and round/);
  o.refuses("another delivery named", o.deliver("review", handoff), ["gate_required"], /needs a pipeline run/);
  o.refuses("not the first mate", o.deliver("handoff", handoff, o.crew), ["pipeline_lead_required"], /Only the current first mate/);
  o.refuses("a run that does not exist", o.deliver("handoff", { ...handoff, runId: "nothing" }), ["http_404"], /no pipeline run/);
  o.db.prepare("INSERT INTO pipeline_runs (id, team_id, ledger_team_id, snapshot, created_at) SELECT 'theirs', 'others', 'others', json_set(snapshot, '$.id', 'theirs', '$.teamId', 'others'), created_at FROM pipeline_runs WHERE id = ?").run(run.id);
  o.refuses("another team's run", o.deliver("handoff", { ...handoff, runId: "theirs" }), ["other_team_run"], /another team's run/);
  o.refuses("what the gate refuses", o.deliver("handoff", handoff), ["no_boundary"], /^delivery refused: no active handoff boundary$/);
  assert.equal(o.p.requireDelivery(o.outsider, "handoff"), null, "a team with no pipeline hands over as before");
});

// A decision reads git one fact after another, so what it reads for other runs is time every delivery waits on a loaded machine.
test("the gate and the delivery check read no more git because the team has other open runs", async t => {
  const o = office(t);
  o.db.prepare("INSERT INTO work (id, title, summary, from_agent_id, from_team_id, to_team_id, state, created_at, updated_at) VALUES ('w1', 'Feature', '', 'stranger', 'others', 'authors', 'in_review', 'now', 'now')").run();
  const others = ["one", "two", "three"].map(name => o.worktree(name)); o.state.teams[0]!.worktrees.push(...others);
  const run = o.done(o.start({ work: "w1" }));
  let reads = 0;
  t.after(() => { configureGit({ nonblocking: false, runner: null }); resetGitCache(); });
  const count = async (decide: () => unknown) => {
    resetGitCache(); reads = 0;
    configureGit({ nonblocking: true, runner: (call) => { reads++; return defaultRunner(call); } });
    for (let tries = 0; ; tries++) {
      assert.ok(tries < 60, "answered within a bounded number of reads");
      try { decide(); break; } catch (err) { if (!isGitPending(err)) throw err; await err.settled; }
    }
    configureGit({ nonblocking: false, runner: null });
    return reads;
  };
  const review: PipelineGateInput = { runId: run.id, delivery: "review", round: run.round, candidate: run.candidate.head, workId: "w1", workRound: 1 };
  const measure = async () => [await count(() => assert.equal(o.p.gate(o.lead, o.push(run)).allowed, true)), await count(() => assert.equal(o.p.requireDelivery(o.lead, "review", review)?.id, run.id))];
  const alone = await measure();
  for (const checkout of others) o.start({ checkout });
  assert.deepEqual(await measure(), alone);
});
