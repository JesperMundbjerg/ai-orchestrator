// A crew member moves a run's pin over the commits it added (founder, 2026-12-22: "hiro met a build refute, make sure
// agent have less friction and make a framework fix if needed"). Hiro committed a fix on the pinned candidate, every step
// then refused it, and the refusal named a command only the first mate could run. DESIGN "A crew member moves the pin over
// commits it added"; PIPELINES "Moving the pin yourself".
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { InboxError } from "../src/server/errors.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import { addsCommits, validateGraph, weaker } from "../src/server/pipelines/model.ts";
import { createInboxServer } from "../src/server/http.ts";
import { World, type AgentSource } from "../src/server/world.ts";
import { pipelineCommand } from "../src/cli/pipeline.ts";
import { inboxCommand } from "../src/shared/pipeline-cli.ts";
import type { PipelineBranchInput, PipelineEdge, PipelineGraph, PipelineNode, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, gitTemplate, listenMade, noPresence, tempDir } from "./helpers.ts";

const step = (id: string, label: string, more: Partial<PipelineNode> = {}): PipelineNode => ({ id, label, kind: "step", source: "builtin:work", evidence: ["report"], ...more });
const edge = (from: string, to: string, more: Partial<PipelineEdge> = {}): PipelineEdge => ({ id: `${from}-${to}`, from, to, ...more });
// The two crew reviews are written as plain work, so only what the graph declares tells them from the build.
const graph: PipelineGraph = validateGraph({
  version: 1, id: "wave", label: "Bounded delivery", entry: "plan",
  fields: [{ id: "visible", label: "User-visible", type: "boolean" }, { id: "danish", label: "Danish", type: "boolean" }, { id: "docs", label: "Docs only", type: "boolean" }],
  nodes: [
    step("plan", "Plan the wave", { binding: "run" }),
    step("build", "Crew builds", { by: "crew", carry: "added-commits" }),
    step("repairs", "Repairs", { by: "crew", carry: "added-commits" }),
    step("visual", "Visual check", { by: "crew", evidence: ["artifact", "report"] }),
    step("read", "Crew reads the diff", { by: "crew" }),
    step("architecture", "Architecture review", { by: "crew", carry: "delta-review" }),
    step("danish", "Danish review"), step("docs", "Docs review"),
    step("checks", "Tests", { source: "builtin:check", evidence: ["check"], command: "npm test" }),
    step("pin", "Pin the candidate", { evidence: ["pin"] }),
    { id: "approve", label: "Founder approves", kind: "approval", source: "builtin:founder-approval", evidence: ["approval"] },
    { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" },
  ],
  edges: [edge("plan", "build"), edge("build", "repairs"), edge("repairs", "visual", { when: { field: "visible", equals: true } }), edge("repairs", "read"), edge("repairs", "architecture"),
    edge("repairs", "danish", { when: { field: "danish", equals: true } }), edge("repairs", "docs", { when: { field: "docs", equals: true } }),
    edge("visual", "checks"), edge("read", "checks"), edge("architecture", "checks"), edge("danish", "checks"), edge("docs", "checks"), edge("checks", "pin"), edge("pin", "approve"), edge("approve", "dev")],
  pathRules: [
    { prefixes: ["messages/da"], set: { field: "danish", equals: true, otherwise: false }, message: "Danish files changed" },
    { prefixes: ["src", "app", "messages"], set: { field: "docs", equals: false, otherwise: true }, message: "Code changed: not docs only" },
    { prefixes: ["app"], require: { field: "visible", equals: true }, message: "Pages are user-visible: choose the visible branch" },
  ],
});

const copyTemplate = gitTemplate("pipeline-crew-pin", (dir) => {
  const root = join(dir, "repo"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "src.ts"), "export const value = 1;\n");
  writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base"); git(root, "checkout", "-q", "-b", "wave");
  mkdirSync(join(root, "src")); writeFileSync(join(root, "src", "wave.ts"), "export const wave = 1;\n"); git(root, "add", "."); git(root, "commit", "-qm", "wave");
});

/** First mate Clara; Gal holds the build and Hal the repairs, in the run's checkout; Ada the reviews and the visual check; Bo works in a worktree of his own. */
function office(t: TestContext, options: { path?: string } = {}) {
  const dir = tempDir(t, "pipeline-crew-pin"); copyTemplate(dir);
  const root = join(dir, "repo"), elsewhere = join(dir, "elsewhere");
  git(root, "worktree", "add", "-q", "-b", "bo", elsewhere, "wave");
  const db = openDatabase(join(dir, "office.sqlite")); t.after(() => db.close());
  const agent = (id: string, name: string, role: "lead" | "member", cwd: string | null = root) =>
    ({ id, name, identity: `claude:${cwd}@${name}`, harness: "claude", cwd, teamId: "crew", role, paneId: `p-${id}`, status: "idle", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false }) as unknown as WorldAgent;
  const lead = agent("lead00000001", "Clara", "lead"), gal = agent("gal000000001", "Gal", "member"), hal = agent("hal000000001", "Hal", "member", join(root, "src")),
    ada = agent("ada000000001", "Ada", "member"), bo = agent("bo0000000001", "Bo", "member", elsewhere);
  const state = { agents: [lead, gal, hal, ada, bo], teams: [{ id: "crew", name: "crew", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }],
    repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('crew', 'crew', 1, 'now')").run();
  for (const a of state.agents) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, ?, ?, 'now')").run(a.id, a.identity, a.name, a.teamId, a.role);
  const told: { to: string; text: string }[] = []; const talk = new Map<string, 1 | 2>();
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies"), talkOf: (id) => talk.get(id) ?? 1, notice: (to, text) => { if (/moved the pin/.test(text)) told.push({ to, text }); } }); // whose turn it is: pipeline-turns.test.ts
  let n = 0;
  const fresh = (run: PipelineRun) => p.get(run.id);
  const edit = (run: PipelineRun) => ({ runId: run.id, clientId: `c-${++n}`, expectedRevision: fresh(run).revision });
  const move = (by: WorldAgent, run: PipelineRun, more: Partial<PipelineBranchInput> = {}) => p.branch(by, { ...edit(run), selections: {}, rationale: "the fix", candidate: "HEAD", ...more });
  const assign = (run: PipelineRun, nodeId: string, to: WorldAgent) => p.assign(lead, { ...edit(run), nodeId, agentId: to.id });
  const file = (run: PipelineRun, nodeId: string, by: WorldAgent) => p.done(by, { ...edit(run), nodeId, notes: `${nodeId} done`, evidence: [{ kind: "report", summary: nodeId, url: `https://example.invalid/${++n}` }] });
  const check = (run: PipelineRun) => p.done(lead, { ...edit(run), nodeId: "checks", notes: "passed", evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0, candidate: fresh(run).candidate.head }] });
  const commit = (path: string, body: string, message = path) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), body); git(root, "add", path); git(root, "commit", "-qm", message); return git(root, "rev-parse", "HEAD"); };
  const refusal = (fn: () => unknown): InboxError => { try { fn(); } catch (err) { assert.ok(err instanceof InboxError, String(err)); return err; } assert.fail("expected a refusal"); };
  /** Refused, with nothing moved, recorded or told. */
  const refused = (run: PipelineRun, fn: () => unknown, code: string, words: RegExp) => {
    const before = fresh(run), notices = told.length; const err = refusal(fn); const after = fresh(run);
    assert.equal(err.code, code, err.message); assert.match(err.message, words);
    assert.deepEqual([after.revision, after.round, after.candidate.head, after.pins?.length ?? 0, told.length], [before.revision, before.round, before.candidate.head, before.pins?.length ?? 0, notices]);
    return err;
  };
  const stepOf = (run: PipelineRun, id: string) => fresh(run).steps.find(s => s.nodeId === id)!;
  /** A started run with its branches chosen, its plan done, and the crew's steps handed out; Gal has built. */
  const built = () => {
    const run = p.start(lead, { clientId: `start-${++n}`, base: "dev" });
    p.branch(lead, { ...edit(run), selections: { visible: false }, rationale: "nothing a visitor sees" });
    file(run, "plan", lead);
    for (const [id, to] of [["build", gal], ["repairs", hal], ["read", ada], ["architecture", ada]] as const) assign(run, id, to);
    file(run, "build", gal);
    return fresh(run);
  };
  const askFor = (sha: string) => `sk your first mate Clara (${lead.id}) to pin ${sha}`;
  const command = (run: PipelineRun) => inboxCommand(`pipeline branch ${run.id} --candidate HEAD --notes "why"`);
  return { ...options, dir, root, elsewhere, db, state, p, told, talk, lead, gal, hal, ada, bo, fresh, edit, move, assign, file, check, commit, refusal, refused, step: stepOf, built, askFor, command };
}

test("the crew member who builds moves the pin over the commit it added, as the first mate's re-pin would, and the first mate is told once", t => {
  const o = office(t);
  const run = o.built(); const from = run.candidate.head;
  const to = o.commit("src/fix.ts", "export const fix = 1;\n");
  assert.equal(o.step(run, "build").state, "stale", "every step refuses the moved checkout, which is where Hiro was stuck");
  const input = { ...o.edit(run), selections: {}, rationale: "the empty-list case", candidate: "HEAD" };
  const moved = o.p.branch(o.gal, input);
  assert.deepEqual([moved.candidate.head, moved.round, moved.candidate.base], [to, run.round + 1, run.candidate.base], "new bytes are a new round, on the same base");
  assert.equal(o.step(moved, "build").state, "reported", "the build log carries over the added commit, as on any re-pin");
  assert.equal(o.step(moved, "plan").state, "done");
  assert.deepEqual([o.step(moved, "pin").completedBy, o.step(moved, "pin").evidence[0]!.candidate], [o.gal.id, to]);
  // The run says who moved it, and the first mate's own words on its branches stay.
  assert.deepEqual(moved.pins, [{ from, to, round: moved.round, byAgentId: o.gal.id, notes: "the empty-list case", at: moved.pins![0]!.at, commits: 1 }]);
  assert.deepEqual([moved.rationale, moved.selections], ["nothing a visitor sees", { visible: false }]);
  assert.match(o.p.status(o.lead, run.id).text, new RegExp(`Pin moved ${from.slice(0, 10)} → ${to.slice(0, 10)} \\(1 commit added\\): the empty-list case \\(by Gal, ${o.gal.id}, `));
  assert.deepEqual(o.told, [{ to: o.lead.id, text: `Gal (${o.gal.id}) moved the pin of run ${run.id} from ${from.slice(0, 10)} to ${to.slice(0, 10)}: 1 commit added, now round ${moved.round}.` }]);
  // A lost answer asked again with the same id is the same move, told once.
  assert.deepEqual(o.p.branch(o.gal, input), moved);
  assert.equal(o.told.length, 1);
  // Hal, who holds the repairs, works in a folder of the same checkout and adds two.
  o.commit("src/two.ts", "export const two = 2;\n"); const last = o.commit("src/three.ts", "export const three = 3;\n");
  const again = o.move(o.hal, run);
  assert.deepEqual([again.candidate.head, again.pins!.length, again.pins![1]!.commits, again.pins![1]!.byAgentId], [last, 2, 2, o.hal.id]);
  assert.match(o.told[1]!.text, /^Hal .*: 2 commits added, now round \d+\.$/);
});

test("only the holder of a step the graph declares as adding commits moves the pin: not a reviewer, a checker or anyone unassigned", t => {
  const o = office(t);
  const run = o.built(); const head = o.commit("src/fix.ts", "export const fix = 1;\n");
  // Ada holds two reviews, one of them written as plain crew work with a report, exactly like a build but for the declaration.
  const err = o.refused(run, () => o.move(o.ada, run), "pipeline_lead_required", /here that is Crew builds \(build\), Repairs \(repairs\), and none is assigned to you, Ada/);
  assert.equal(err.status, 403); assert.ok(err.message.endsWith(`A${o.askFor(head)}.`), err.message);
  o.assign(run, "danish", o.ada); o.assign(run, "visual", o.ada);
  o.refused(run, () => o.move(o.ada, run), "pipeline_lead_required", /none is assigned to you/);
  // The step taken from Gal takes the pin with it.
  o.assign(run, "build", o.ada); o.refused(run, () => o.move(o.gal, run), "pipeline_lead_required", /none is assigned to you, Gal/);
  assert.equal(o.move(o.ada, run).candidate.head, head);
  // The rule itself: what the graph declares, not the step's name or source.
  assert.deepEqual(graph.nodes.filter(addsCommits).map(n => n.id), ["build", "repairs"]);
  assert.equal(addsCommits({ ...graph.nodes.find(n => n.id === "build")!, by: undefined }), false, "a step the first mate may do itself");
});

test("an inactive step gives no say over the pin, and a resumed session is still its step's assignee", t => {
  const o = office(t);
  const run = o.built(); o.commit("src/fix.ts", "export const fix = 1;\n");
  const stored = JSON.parse(String(o.db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get(run.id)!.snapshot)) as PipelineRun;
  // The same run whose build and repairs sit on a branch it did not take.
  const inactive = structuredClone(stored); for (const e of inactive.graph.edges) if (e.from === "plan") e.when = { field: "visible", equals: true };
  const save = (r: PipelineRun) => o.db.prepare("UPDATE pipeline_runs SET snapshot = ? WHERE id = ?").run(JSON.stringify(r), run.id);
  save(inactive); o.refused(run, () => o.move(o.gal, run), "pipeline_lead_required", /this run has no such step active/); save(stored);
  // Gal's session comes back under a new agent id: the same session, so the same assignee; without that proof, not.
  const session = (id: string, key: string) => o.db.prepare("INSERT OR REPLACE INTO world_agent_sessions (agent_id, session_key, seen_at) VALUES (?, ?, 'now')").run(id, key);
  const resumed = { ...o.gal, id: "gal000000002" }; o.state.agents.push(resumed);
  o.db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, 'Gal', 'crew', 'member', 'now')").run(resumed.id, `${resumed.identity}-2`);
  session(o.gal.id, "one"); session(resumed.id, "another");
  o.refused(run, () => o.move(resumed, run), "pipeline_lead_required", /none is assigned to you/);
  session(resumed.id, "one");
  assert.equal(o.move(resumed, run).pins![0]!.byAgentId, resumed.id);
});

test("crew elsewhere cannot move it: HEAD in the call is the pinned checkout's, never the caller's own", t => {
  const o = office(t);
  const run = o.built(); o.assign(run, "repairs", o.bo);
  const theirs = o.commit("src/fix.ts", "export const fix = 1;\n");
  writeFileSync(join(o.elsewhere, "bo.ts"), "export const bo = 1;\n"); git(o.elsewhere, "add", "."); git(o.elsewhere, "commit", "-qm", "bo");
  const err = o.refused(run, () => o.move(o.bo, run), "pipeline_pin_checkout", new RegExp(`This run is pinned in ${o.root}, and you work in ${o.elsewhere}`));
  assert.ok(err.message.includes(`A${o.askFor(theirs)}`), err.message);
  o.refused(run, () => o.move(o.bo, run, { candidate: git(o.elsewhere, "rev-parse", "HEAD") }), "pipeline_pin_checkout", /pinned in/);
  // A folder the office does not know is no proof of working there.
  o.bo.cwd = null as never; o.refused(run, () => o.move(o.bo, run), "pipeline_pin_checkout", /does not know which folder you work in/);
  // Nor is a worktree inside the checkout's own folder.
  const nested = join(o.root, "src", "nested"); git(o.root, "worktree", "add", "-q", "-b", "nested", nested, "wave");
  o.bo.cwd = nested; o.refused(run, () => o.move(o.bo, run), "pipeline_pin_checkout", /you work in .*nested/);
  git(o.root, "worktree", "remove", nested);
  // The checkout itself is told by its real path: a folder in it, reached through a link, is there.
  symlinkSync(join(o.root, "src"), join(o.dir, "link")); o.bo.cwd = join(o.dir, "link");
  assert.equal(o.move(o.bo, run).candidate.head, theirs);
});

test("uncommitted and untracked files stop the crew's move, by name; the first mate may still pin them", t => {
  const o = office(t);
  const run = o.built(); o.commit("src/fix.ts", "export const fix = 1;\n");
  writeFileSync(join(o.root, "src", "wave.ts"), "export const wave = 2;\n");
  const err = o.refused(run, () => o.move(o.gal, run), "pipeline_pin_uncommitted", /holds uncommitted or untracked files, which only the first mate may pin: src\/wave\.ts\. Commit what belongs to your step/);
  assert.ok(err.message.includes(o.command(run)), "what is left to do is Gal's own");
  git(o.root, "add", "src/wave.ts"); o.refused(run, () => o.move(o.gal, run), "pipeline_pin_uncommitted", /src\/wave\.ts/);
  git(o.root, "commit", "-qm", "more"); writeFileSync(join(o.root, "notes.txt"), "scratch");
  o.refused(run, () => o.move(o.gal, run), "pipeline_pin_uncommitted", /notes\.txt/);
  const pinned = o.move(o.lead, run);
  assert.ok(pinned.candidate.changedPaths.includes("notes.txt"), "as before, the first mate's pin takes the checkout's bytes as they are");
  // That pin held a byte no commit has; gone again, there is no commit to move to either.
  rmSync(join(o.root, "notes.txt"));
  o.refused(run, () => o.move(o.gal, run), "pipeline_pin_no_commits", /no commit was added on top/);
  o.commit("src/last.ts", "export const last = 1;\n");
  assert.equal(o.move(o.gal, run).pins!.at(-1)!.commits, 1);
});

test("only commits added on top: an amend, a rebase, a reset, a merge and a commit that is not checked out are refused", t => {
  const o = office(t);
  const run = o.built(); const pinned = run.candidate.head;
  const rewritten = (words: RegExp) => { const at = git(o.root, "rev-parse", "HEAD"); const err = o.refused(run, () => o.move(o.gal, run), "pipeline_pin_rewritten", words); assert.ok(err.message.includes(`A${o.askFor(at)}`), err.message); git(o.root, "reset", "-q", "--hard", pinned); };
  writeFileSync(join(o.root, "src", "wave.ts"), "export const wave = 2;\n"); git(o.root, "commit", "-qa", "--amend", "-m", "amended");
  rewritten(/does not build on the pinned .*amended, rebased or dropped/);
  git(o.root, "checkout", "-q", "dev"); const upstream = o.commit("other.txt", "upstream"); git(o.root, "checkout", "-q", "wave"); git(o.root, "rebase", "-q", "dev");
  rewritten(/does not build on the pinned/);
  git(o.root, "reset", "-q", "--hard", "HEAD~1"); rewritten(/does not build on the pinned/);
  // A merge in the middle, with ordinary commits on both sides of it.
  o.commit("src/a.ts", "1"); git(o.root, "merge", "-q", "--no-ff", "-m", "merge dev", upstream); const merge = git(o.root, "rev-parse", "HEAD"); o.commit("src/b.ts", "2");
  o.refused(run, () => o.move(o.gal, run), "pipeline_pin_merge", new RegExp(`^${merge.slice(0, 10)}, added since the pinned ${pinned.slice(0, 10)}, is a merge`));
  git(o.root, "reset", "-q", "--hard", pinned);
  // A commit named that is not the checkout's HEAD.
  const first = o.commit("src/a.ts", "1"); o.commit("src/b.ts", "2");
  o.refused(run, () => o.move(o.gal, run, { candidate: first }), "pipeline_stale_candidate", /must be checked out/);
  assert.equal(o.move(o.gal, run, { candidate: "wave" }).pins![0]!.commits, 2);
});

test("a new base, a branch choice and a call without a candidate stay the first mate's, before anything is read", t => {
  const o = office(t);
  const run = o.built(); o.commit("src/fix.ts", "export const fix = 1;\n");
  for (const [more, words] of [[{ base: "dev" }, /can re-base a run/], [{ selections: { visible: true } }, /can select a run's branches/], [{ candidate: undefined }, /can select a run's branches/]] as const) {
    const err = o.refused(run, () => o.move(o.gal, run, more), "pipeline_lead_required", words); assert.equal(err.status, 403);
  }
  // Everything around it is as it was.
  for (const fn of [() => o.p.start(o.gal, { clientId: "own" }), () => o.p.assign(o.gal, { ...o.edit(run), nodeId: "repairs", agentId: o.gal.id }),
    () => o.p.reopen(o.gal, { ...o.edit(run), nodeId: "build", notes: "again" }), () => o.p.abandon(o.gal, { runId: run.id, clientId: "drop", notes: "no" }),
    () => o.p.gate(o.gal, { runId: run.id, delivery: "dev", round: run.round, candidate: run.candidate.head })]) assert.equal(o.refusal(fn).code, "pipeline_lead_required");
  // Nor does a step give a member of another team a say.
  assert.equal(o.refusal(() => o.move({ ...o.gal, teamId: "others" } as WorldAgent, run)).code, "pipeline_lead_required");
});

test("paths that add a step let the pin move; paths that drop one, or need a branch choice, leave it to the first mate", t => {
  const o = office(t);
  const added = o.built(); assert.equal(o.step(added, "danish").state, "inactive");
  o.commit("messages/da/menu.json", "{}"); const moved = o.move(o.gal, added);
  assert.notEqual(o.step(moved, "danish").state, "inactive", "the Danish review now applies");
  assert.deepEqual([o.step(added, "plan").completedBy, o.step(moved, "plan").completedBy], [null, null], "and the changed scope clears the plan, as on the first mate's re-pin");
  assert.equal(moved.scopeRevision, (added.scopeRevision ?? 0) + 1);
  const page = o.commit("app/page.tsx", "1");
  const err = o.refused(added, () => o.move(o.gal, added), "pipeline_branch_conflict", /need a branch choice, which is the first mate's: Pages are user-visible: choose the visible branch/);
  assert.equal(err.status, 422); assert.ok(err.message.includes(`A${o.askFor(page)}`), err.message);
  o.p.abandon(o.lead, { runId: added.id, clientId: "drop", notes: "next" });
  // A docs-only candidate has a docs review; a code file added to it would drop that review.
  git(o.root, "checkout", "-q", "-b", "words", "dev"); o.commit("docs/a.md", "words");
  const docs = o.built(); assert.notEqual(o.step(docs, "docs").state, "inactive");
  o.commit("src/fix.ts", "1");
  o.refused(docs, () => o.move(o.gal, docs), "pipeline_pin_scope", /change what the run's paths ask for: Docs review \(docs\) would drop out/);
  assert.equal(o.step(o.move(o.lead, docs), "docs").state, "inactive", "the first mate's re-pin decides it, as before");
});

test("less strict is more than a step gone: a step that waits for less, or a new way to deliver", () => {
  const g = validateGraph({ version: 1, id: "g", label: "g", entry: "a", fields: [{ id: "x", label: "X", type: "boolean" }],
    nodes: [step("a", "A"), step("b", "B"), step("c", "C"), { id: "hand", label: "Hand off", kind: "delivery", delivery: "handoff" }, { id: "dev", label: "Dev", kind: "delivery", delivery: "dev" }],
    edges: [edge("a", "b"), edge("a", "c"), edge("b", "c", { when: { field: "x", equals: false } }), edge("c", "hand"), edge("c", "dev", { when: { field: "x", equals: true } })] });
  assert.deepEqual(weaker(g, { x: true }, { x: false }), ["C (c) would no longer wait for B (b)", "Hand off (hand) would no longer wait for B (b)", "Dev (dev) would become a way to deliver"]);
  assert.deepEqual(weaker(g, { x: false }, { x: true }), ["Dev (dev) would drop out"]);
  assert.deepEqual(weaker(g, { x: true }, { x: true }), []);
});

test("two crew at once: one moves the pin, the other is told the run changed and then that it is there already", t => {
  const o = office(t);
  const run = o.built(); const to = o.commit("src/fix.ts", "export const fix = 1;\n");
  const both = [o.gal, o.hal].map(who => ({ who, input: { ...o.edit(run), selections: {}, rationale: `${who.name}'s move`, candidate: "HEAD" } }));
  const first = o.p.branch(both[0]!.who, both[0]!.input);
  const late = o.refusal(() => o.p.branch(both[1]!.who, both[1]!.input));
  assert.deepEqual([late.status, late.code], [409, "pipeline_revision_conflict"]);
  const again = o.move(o.hal, run);
  assert.match(again.note!, new RegExp(`^already pinned at ${to.slice(0, 10)}, .*nothing to move$`));
  const now = o.fresh(run);
  assert.deepEqual([now.revision, now.round, now.pins!.length, now.pins![0]!.byAgentId, o.told.length], [first.revision, first.round, 1, o.gal.id, 1]);
});

test("the first mate's re-pin is as before: any commit, bytes, base or choice, its own words, and no notice", t => {
  const o = office(t);
  const run = o.built(); const pinned = run.candidate.head;
  writeFileSync(join(o.root, "src", "wave.ts"), "export const wave = 2;\n"); git(o.root, "commit", "-qa", "--amend", "-m", "amended");
  const moved = o.move(o.lead, run, { rationale: "reworded" });
  assert.deepEqual([moved.round, moved.rationale], [run.round + 1, "reworded"]);
  assert.deepEqual(moved.pins!.map(({ at: _at, ...m }) => m), [{ from: pinned, to: moved.candidate.head, round: moved.round, byAgentId: o.lead.id, notes: "reworded" }], "in the run's history too, so it never names an earlier mover as the last");
  assert.equal(o.move(o.lead, run).pins!.length, 1, "pinning the same candidate again moves nothing");
  o.commit("app/page.tsx", "1");
  assert.equal(o.move(o.lead, run, { selections: { visible: true } }).selections.visible, true);
  assert.deepEqual(o.told, []);
});

test("a founder's approval does not outlive a crew member's new bytes, and outlives none the first mate's re-pin would not", t => {
  const o = office(t);
  const run = o.built(); const inbox = new Inbox(o.db, join(o.dir, "inbox"), noPresence);
  const finish = () => { o.file(run, "build", o.gal); o.file(run, "repairs", o.hal); o.file(run, "architecture", o.ada); o.file(run, "read", o.ada); o.check(run); };
  o.file(run, "repairs", o.hal); o.file(run, "architecture", o.ada); o.file(run, "read", o.ada); o.check(run);
  const item = inbox.submit({ session: { harness: "claude", sessionId: "s", cwd: o.root }, item: { type: "milestone", key: "wave", title: "Wave ready", context: "Pinned", fixed: "Fixed." } }, (made) => o.p.bindItem(o.lead, run.id, made.itemId, made.revision));
  inbox.answer(item.itemId, { revision: item.revision, action: "accept" });
  const approve = () => o.p.done(o.lead, { ...o.edit(run), nodeId: "approve", notes: "accepted", evidence: [{ kind: "approval", summary: "accepted", approval: { itemId: item.itemId, revision: item.revision } }] });
  const gate = () => { const now = o.fresh(run); return o.p.gate(o.lead, { runId: run.id, delivery: "dev", round: now.round, candidate: now.candidate.head }); };
  approve(); assert.equal(gate().allowed, true, gate().reasons.join("; "));
  const approved = o.fresh(run);
  o.commit("src/fix.ts", "export const fix = 1;\n"); o.move(o.gal, run); finish();
  assert.match(o.refusal(approve).message, /accepted an earlier round, selection scope or intended bytes/);
  assert.equal(gate().allowed, false);
  // Undone in another added commit: the bytes the founder saw, two rounds on. Still not what the founder accepted.
  git(o.root, "revert", "--no-edit", "HEAD"); const back = o.move(o.gal, run); finish();
  assert.deepEqual([back.candidate.fingerprint, back.round], [approved.candidate.fingerprint, approved.round + 2]);
  assert.match(o.refusal(approve).message, /accepted an earlier round/);
  // The gate the first mate opened for the approved candidate names that candidate and round, so it opens nothing now.
  assert.equal(o.p.gate(o.lead, { runId: run.id, delivery: "dev", round: approved.round, candidate: approved.candidate.head }).allowed, false);
});

test("the refusal at a moved checkout names what its reader can do: the command, whom to ask for which commit, or the first mate's text", t => {
  const o = office(t);
  const run = o.built(); o.assign(run, "repairs", o.bo);
  const head = o.commit("src/fix.ts", "export const fix = 1;\n");
  const drift = `checkout ${o.root} is at ${head.slice(0, 10)}, not the pinned candidate ${run.candidate.head.slice(0, 10)}`;
  const report = (who: WorldAgent, nodeId = "build") => o.refusal(() => o.p.report(who, { ...o.edit(run), nodeId, notes: "built", evidence: [{ kind: "report", summary: "r", url: "https://example.invalid/r" }] })).message;
  const problems = (who: WorldAgent) => o.p.status(who, run.id).run!.steps.find(s => s.nodeId === "build")!.problems!.join("\n");
  const yours = `move the pin yourself: ${o.command(run)}`, ask = `a${o.askFor(head)}`, today = `refresh the pin: ${o.command(run)}`;
  assert.equal(report(o.gal), `step is inactive, blocked or candidate is stale: ${drift}; check the candidate out there again, or ${yours}`);
  for (const [who, way] of [[o.gal, yours], [o.ada, ask], [o.bo, ask], [o.lead, today]] as const) {
    assert.ok(problems(who).includes(`(${drift}); check the candidate out there again, or ${way}`), `${who.name}: ${problems(who)}`);
    assert.ok(problems(who).split("\n").every(line => !line.includes("no longer matches the pinned candidate") || line.endsWith(way)), problems(who));
    assert.equal(o.p.status(who, run.id).repin, who === o.lead ? undefined : way, who.name);
  }
  assert.ok(o.fresh(run).steps.find(s => s.nodeId === "build")!.problems!.some(x => x.endsWith(today)), "the founder's own views read as before");
  // Who may move it is told so while there is nothing to move yet; the others read that re-pins are the first mate's.
  const role = (who: WorldAgent) => o.p.status(who, run.id).text.split("\n")[0]!;
  assert.ok(role(o.gal).includes(`Once you have committed on top of the pinned candidate, ${yours}. The plan, approvals, branches, re-bases and delivery are your first mate's.`), role(o.gal));
  assert.ok(role(o.ada).endsWith("The plan, approvals, branches, re-pins and delivery are your first mate's."), role(o.ada));
  // On talk v2 no tool of a crew seat moves the pin, so the command is still what is named; the first mate's is its tool.
  o.talk.set(o.gal.id, 2); o.talk.set(o.ada.id, 2); o.talk.set(o.lead.id, 2);
  assert.ok(problems(o.gal).endsWith(yours)); assert.ok(problems(o.ada).endsWith(ask));
  assert.ok(problems(o.lead).endsWith(`refresh the pin: pipeline_run branch {run: ${run.id}, candidate: HEAD, notes}`));
  // What it offers is what it takes: with loose files it says to commit first, over a merge it says whom to ask, and the command works.
  writeFileSync(join(o.root, "src", "wave.ts"), "export const wave = 2;\n");
  assert.ok(problems(o.gal).endsWith(`commit your changes there first, then ${yours}`), problems(o.gal));
  git(o.root, "checkout", "-q", "src/wave.ts"); const side = o.commit("src/side.ts", "1"); git(o.root, "reset", "-q", "--hard", head); o.commit("src/b.ts", "2"); git(o.root, "merge", "-q", "-m", "merge", side);
  assert.ok(problems(o.gal).endsWith(`a${o.askFor(git(o.root, "rev-parse", "HEAD"))}`), problems(o.gal));
  git(o.root, "reset", "-q", "--hard", head); assert.ok(problems(o.gal).endsWith(yours));
  o.move(o.gal, run); assert.equal(o.step(run, "build").state, "reported"); assert.equal(o.p.status(o.gal, run.id).repin, undefined);
});

test("from a crew member's shell, `inbox pipeline branch RUN --candidate HEAD` moves the pin and the first mate gets one office notice", async t => {
  const o = office(t);
  const live = ["clara", "gal", "ada"].map(name => ({ paneId: `w1:${name}`, harness: "claude", sessionId: name, name, cwd: o.root, status: "idle", title: null }));
  const db = openDatabase(join(o.dir, "real.sqlite")); const inbox = new Inbox(db, join(o.dir, "real-inbox"), noPresence);
  const world = new World(db, { available: () => true, live: () => live, prompt: () => new Promise(() => {}), notify: async () => {} } as unknown as AgentSource, () => inbox.state());
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world }));
  const url = process.env.INBOX_URL, log = console.log, error = console.error; process.env.INBOX_URL = `http://127.0.0.1:${port}`;
  t.after(async () => { console.log = log; console.error = error; if (url === undefined) delete process.env.INBOX_URL; else process.env.INBOX_URL = url; await new Promise<void>(resolve => server.close(() => resolve())); db.close(); });
  const seat = (name: string) => world.state().agents.find(a => a.paneId === `w1:${name}`)!, id = (name: string) => seat(name).id;
  const team = await world.createTeam({ name: "crew", standing: true });
  for (const name of ["clara", "gal", "ada"]) world.updateAgent(id(name), { teamId: team.id, role: name === "clara" ? "lead" : "member" });
  const cli = async (session: string, args: string[], flags: Parameters<typeof pipelineCommand>[1] = {}) => {
    const out: string[] = []; console.log = (line: string) => { out.push(line); }; console.error = () => {};
    try { await pipelineCommand(args, flags, { harness: "claude", sessionId: session, cwd: o.root }); return out.join("\n"); } finally { console.log = log; console.error = error; }
  };
  const run = JSON.parse(await cli("clara", ["start"], { base: "dev" })) as PipelineRun;
  await cli("clara", ["branch", run.id], { select: ["visible=false"], notes: "nothing visible" });
  await cli("clara", ["assign", run.id, "build", id("gal")]);
  const to = o.commit("src/fix.ts", "export const fix = 1;\n");
  await assert.rejects(cli("ada", ["branch", run.id], { candidate: "HEAD", notes: "mine" }), new RegExp(`ask your first mate ${seat("clara").name} \\(${id("clara")}\\) to pin ${to}`, "i"));
  await assert.rejects(cli("gal", ["check", run.id, "checks"]), new RegExp(`re-pin the run first: move the pin yourself: .* pipeline branch ${run.id} --candidate HEAD`));
  const moved = JSON.parse(await cli("gal", ["branch", run.id], { candidate: "HEAD", notes: "the fix" })) as PipelineRun;
  assert.deepEqual([moved.candidate.head, moved.pins!.at(-1)!.byAgentId], [to, id("gal")]);
  const notices = db.prepare("SELECT m.text, m.fyi, d.agent_id FROM messages m JOIN message_deliveries d ON d.message_id = m.id WHERE m.from_office = 1 AND m.text LIKE '%moved the pin%'").all();
  assert.deepEqual(notices.map(r => [r.agent_id, r.fyi, String(r.text).startsWith(`${seat("gal").name} (${id("gal")}) moved the pin of run ${run.id} from `)]), [[id("clara"), 1, true]]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM messages WHERE from_office = 1 AND text LIKE '%Your turn%' AND fyi = 1").get()!.n, 0, "a turn is theirs to take, so it wakes them");
});
