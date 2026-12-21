import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Messages } from "../src/server/messages.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import type { PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, tempDir } from "./helpers.ts";

// A protected team like Mission Control: its graph has a dev delivery node and no review node.
const graph: PipelineGraph = { version: 1, id: "wave", label: "Bounded delivery", entry: "checks", fields: [],
  nodes: [{ id: "checks", label: "Verify candidate", kind: "step", source: "builtin:check", evidence: ["check"] }, { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" }],
  edges: [{ id: "finish", from: "checks", to: "dev" }] };

/** Authors hand work to Reviewers, whose pipeline lands on dev (published to a bare origin) and never reviews. */
function office(t: TestContext, policy = graph) {
  const dir = tempDir(t, "landing-accepts");
  const root = join(dir, "repo"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "src.ts"), "export const value = 1;\n"); writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: null }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
  const origin = join(dir, "origin.git"); git(dir, "init", "--bare", "-q", origin); git(root, "remote", "add", "origin", origin); git(root, "push", "-q", "origin", "dev");
  git(root, "checkout", "-q", "-b", "wave");
  const commit = (text: string) => { writeFileSync(join(root, "src.ts"), `export const value = ${JSON.stringify(text)};\n`); git(root, "commit", "-qam", text); return git(root, "rev-parse", "HEAD"); };
  const db = openDatabase(join(dir, "office.sqlite")); t.after(() => db.close());
  const agent = (id: string, teamId: string, role: "lead" | "member") => ({ id, name: id, identity: id, harness: "manual", cwd: teamId === "reviewers" ? root : dir, teamId, role, paneId: null, status: "offline", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false }) as WorldAgent;
  const imani = agent("imani", "authors", "lead"), clara = agent("clara", "reviewers", "lead");
  const team = (id: string) => ({ id, name: id, purpose: "", standing: true, path: null, branch: null, worktrees: id === "reviewers" ? [root] : [], handsTo: id === "authors" ? "reviewers" : null, createdAt: "now" });
  const state = { agents: [imani, clara], teams: [team("authors"), team("reviewers")], repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  for (const x of state.teams) db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES (?, ?, 1, 'now')").run(x.id, x.name);
  db.prepare("UPDATE teams SET hands_to = 'reviewers' WHERE id = 'authors'").run();
  for (const a of state.agents) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, ?, ?, 'now')").run(a.id, a.identity, a.name, a.teamId, a.role);
  // Wired as the world wires it, and the same office as it was before landings accepted work; `gate` stands in for a failing acceptance.
  let gate: "wired" | "missing" = "wired";
  const m: Messages = new Messages(db, null, () => state, () => new Date(), () => {}, { pipelines: () => gate === "wired" ? p : null });
  const p: Pipelines = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies"), landedWork: run => m.acceptLanded(run) });
  const before = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  p.saveOverride("reviewers", { expectedRevision: 0, graph: policy, repoRoot: root });

  const handoff = (title = "Feature") => m.handoff(imani, { title, summary: "ready", clientId: `hand-${Math.random()}` }).work;
  const done = (run: PipelineRun) => p.done(clara, { runId: run.id, clientId: `done-${Math.random()}`, expectedRevision: run.revision, nodeId: "checks", notes: "Verified", evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0 }] });
  const start = (work?: { id: string; round: number }) => done(p.start(clara, { clientId: `run-${Math.random()}`, base: "origin/dev", ...(work ? { workId: work.id, workRound: work.round } : {}) }));
  const land = (sha: string) => git(root, "push", "-q", "origin", `${sha}:dev`);
  const row = (id: string) => db.prepare("SELECT state, round, reviewer_id, notes FROM work WHERE id = ?").get(id)!;
  const reviews = (id: string) => db.prepare("SELECT m.id, m.from_agent_id, m.from_office, m.text, d.agent_id FROM messages m LEFT JOIN message_deliveries d ON d.message_id = m.id WHERE m.kind = 'review' AND m.work_id = ?").all(id).map(r => ({ ...r }));
  const binding = (id: string) => db.prepare("SELECT run_id, fingerprint FROM pipeline_work_bindings WHERE work_id = ?").all(id).map(r => ({ ...r }));
  return { db, m, p, before, imani, clara, commit, handoff, start, land, row, reviews, binding, unwire: () => { gate = "missing"; }, rewire: () => { gate = "wired"; } };
}

test("a run bound to handed-over work that lands on dev accepts the work, tells the hander once and records the receipt", t => {
  const o = office(t);
  const work = o.handoff(); const head = o.commit("wave"); const run = o.start({ id: work.id, round: work.round });
  assert.equal(o.p.get(run.id).state, "open");
  assert.equal(o.row(work.id).state, "in_review", "nothing is accepted before the candidate is on dev");

  o.land(head);
  const delivered = o.p.get(run.id);
  assert.equal(delivered.state, "delivered");
  assert.equal(o.row(work.id).state, "accepted");
  assert.equal(o.row(work.id).reviewer_id, null, "the office is the actor: reviewer_id names an agent, so it stays empty");
  assert.match(String(o.row(work.id).notes), new RegExp(`landed this work's exact candidate on origin/dev as ${head.slice(0, 10)}`));
  const messages = o.reviews(work.id);
  assert.equal(messages.length, 1);
  assert.deepEqual([messages[0]!.agent_id, messages[0]!.from_agent_id, messages[0]!.from_office], ["imani", null, 1]);
  assert.match(String(messages[0]!.text), /Accepted by the office.*landed.*origin\/dev as /);
  assert.deepEqual(o.binding(work.id), [{ run_id: run.id, fingerprint: run.candidate.fingerprint }]);
  assert.equal(o.p.get(run.id).provenance?.some(e => e.kind === "review" && e.id === work.id && e.revision === work.round), true);

  // Reading the closed run again, or reconciling, changes nothing.
  o.p.get(run.id); assert.equal(o.p.reconcileLanded(), 0);
  assert.equal(o.reviews(work.id).length, 1);
});

test("nothing is accepted for an unbound run, a different handed-over candidate or work already sent back", t => {
  const o = office(t);
  // Unbound: lands, but was never started for this work.
  const unbound = o.handoff("Unbound"); const first = o.commit("first"); const plain = o.start();
  o.land(first); assert.equal(o.p.get(plain.id).state, "delivered");
  assert.equal(o.row(unbound.id).state, "in_review"); assert.equal(o.reviews(unbound.id).length, 0); assert.deepEqual(o.binding(unbound.id), []);

  // A receipt for other bytes: the run landed something else than what was handed over.
  const other = o.handoff("Other bytes"); const second = o.commit("second"); const run = o.start({ id: other.id, round: other.round });
  o.db.prepare("INSERT INTO pipeline_work_bindings (work_id, round, run_id, fingerprint) VALUES (?, ?, ?, 'other-bytes')").run(other.id, other.round, plain.id);
  o.land(second); assert.equal(o.p.get(run.id).state, "delivered");
  assert.equal(o.row(other.id).state, "in_review"); assert.equal(o.reviews(other.id).length, 0);
  assert.deepEqual(o.binding(other.id), [{ run_id: plain.id, fingerprint: "other-bytes" }], "the handing run's receipt is never overwritten");
  assert.equal(o.p.reconcileLanded(), 0, "the reconcile applies the same rule");

  // Sent back while its run was open: a "changes" verdict stands, and landing does not overturn it.
  const back = o.handoff("Sent back"); const third = o.commit("third"); const late = o.start({ id: back.id, round: back.round });
  const verdict = o.m.review(o.clara, { work: back.id, verdict: "changes", notes: "Rework the edge case", clientId: "changes" });
  assert.equal(verdict.work.state, "changes_requested");
  o.land(third); assert.equal(o.p.get(late.id).state, "delivered");
  assert.equal(o.row(back.id).state, "changes_requested"); assert.equal(o.row(back.id).notes, "Rework the edge case");
  assert.equal(o.reviews(back.id).length, 1, "only the reviewer's own message");
  assert.equal(o.p.reconcileLanded(), 0);
});

test("a landing that cannot accept its work still closes the run, and the reconcile accepts it later", t => {
  const o = office(t);
  const work = o.handoff(); const head = o.commit("wave"); const run = o.start({ id: work.id, round: work.round });
  o.unwire(); // the acceptance finds nothing to record the receipt with, as when it fails
  o.land(head);
  assert.equal(o.p.get(run.id).state, "delivered");
  assert.equal(o.row(work.id).state, "in_review");
  o.rewire();
  assert.equal(o.p.reconcileLanded(), 1); assert.equal(o.row(work.id).state, "accepted");
});

test("reconcile closes work stuck behind runs delivered before landings accepted it, once", t => {
  const o = office(t);
  // Delivered as the office used to close it: the run landed, the work stayed in review.
  const stuck = o.handoff("Stuck"); const head = o.commit("stuck"); const run = o.start({ id: stuck.id, round: stuck.round });
  o.land(head);
  const old = o.before.get(run.id);
  assert.equal(old.state, "delivered"); assert.ok(old.landed);
  assert.equal(o.row(stuck.id).state, "in_review"); assert.equal(o.reviews(stuck.id).length, 0);
  const unrelated = o.handoff("Not landed"); // in review, its run never landed: not touched
  const open = o.commit("open"); const waiting = o.start({ id: unrelated.id, round: unrelated.round });

  assert.equal(o.p.reconcileLanded(), 1);
  assert.equal(o.row(stuck.id).state, "accepted");
  assert.equal(o.reviews(stuck.id).length, 1);
  assert.deepEqual(o.binding(stuck.id), [{ run_id: run.id, fingerprint: run.candidate.fingerprint }]);
  assert.equal(o.row(unrelated.id).state, "in_review");
  assert.equal(o.p.get(waiting.id).state, "open"); assert.ok(open);

  assert.equal(o.p.reconcileLanded(), 0, "a second reconcile is a no-op");
  assert.equal(o.reviews(stuck.id).length, 1);

  // Settled work costs nothing: with every landed run's work accepted, a reconcile opens no transaction at all.
  const statements: string[] = []; const exec = o.db.exec.bind(o.db);
  o.db.exec = (sql: string) => { statements.push(sql); return exec(sql); };
  assert.equal(o.p.reconcileLanded(), 0);
  assert.deepEqual(statements.filter(sql => /BEGIN|SAVEPOINT/.test(sql)), []);
});

test("a manual accept after the landing accepted the work is the same accept, not a gate refusal", t => {
  const o = office(t);
  const work = o.handoff(); const head = o.commit("wave"); const run = o.start({ id: work.id, round: work.round });
  o.land(head); o.p.get(run.id);
  const [office_] = o.reviews(work.id);

  const again = o.m.review(o.clara, { work: work.id, verdict: "accept", round: work.round, clientId: "manual", pipeline: { runId: run.id, delivery: "review", round: run.round, candidate: run.candidate.head } });
  assert.equal(again.work.state, "accepted");
  assert.equal(again.message.id, office_!.id, "the office's own acceptance is returned");
  assert.equal(o.reviews(work.id).length, 1, "no second message to the hander");

  // Anything else on that work says why, rather than quoting a gate.
  assert.throws(() => o.m.review(o.clara, { work: work.id, verdict: "changes", notes: "No", clientId: "late" }), { status: 409, message: /already accepted when it landed on dev/ });
  assert.throws(() => o.m.review(o.imani, { work: work.id, verdict: "accept" }), { status: 403 });
});

// A start and a gate read no run of the team but their own and those bound to the same work, which is what settles it.
test("work whose run landed before anyone read that run is settled first: a start and a review gate on it refuse", t => {
  const both: PipelineGraph = { ...graph, nodes: [...graph.nodes, { id: "review", label: "Accept the work", kind: "delivery", delivery: "review" }], edges: [...graph.edges, { id: "accept", from: "checks", to: "review" }] };
  const o = office(t, both);
  const work = o.handoff(); const bound = { id: work.id, round: work.round };
  const first = o.commit("wave"); const landed = o.start(bound);
  o.commit("another try"); const open = o.start(bound);
  const gate = { runId: open.id, delivery: "review" as const, round: open.round, candidate: open.candidate.head, workId: work.id, workRound: work.round };
  assert.equal(o.p.gate(o.clara, gate).allowed, true, "in review: the gate allows");

  o.land(first);
  const stale = { status: 409, code: "pipeline_stale_round" };
  assert.throws(() => o.m.review(o.clara, { work: work.id, verdict: "accept", pipeline: gate, clientId: "accept" }), stale);
  assert.equal(o.row(work.id).reviewer_id, null, "no reviewer accepted what a landing had settled");
  const runs = () => o.db.prepare("SELECT count(*) AS n FROM pipeline_runs").get()!.n;
  const before = runs();
  assert.throws(() => o.p.start(o.clara, { clientId: "late", base: "origin/dev", workId: work.id, workRound: work.round }), stale);
  assert.equal(runs(), before, "nothing was started");
  assert.throws(() => o.p.gate(o.clara, gate), stale);
  assert.equal(o.p.get(landed.id).state, "delivered");
  assert.equal(o.row(work.id).state, "accepted");
});
