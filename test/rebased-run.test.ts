import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { Messages } from "../src/server/messages.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import { asksRebase, manualRebases } from "../src/server/metrics/rebases.ts";
import { metric, reportIds, type MetricInput } from "../src/server/metrics/registry.ts";
import type { World } from "../src/server/world.ts";
import type { PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, gitTemplate, listenMade, noPresence, tempDir } from "./helpers.ts";

// The founder's decision on card 1452e7ce (2026-12-21): when another fix lands first, the office accepts an
// already-reviewed fix its landing tool only rebased on top of it, instead of the lead redoing that by hand. The
// landing tool reports the copy; the office records it only when it is the same change (the rule a re-base's
// carry-over uses), and delivers the run as that copy once it is on origin/dev. Anything else leaves the run as before.
const graph: PipelineGraph = { version: 1, id: "wave", label: "Approved delivery", entry: "checks", fields: [],
  nodes: [{ id: "checks", label: "Verify candidate", kind: "step", source: "builtin:check", evidence: ["check"] },
    { id: "approve", label: "Founder approves", kind: "approval", source: "builtin:founder-approval", evidence: ["approval"] },
    { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" }],
  edges: [{ id: "checked", from: "checks", to: "approve" }, { id: "finish", from: "approve", to: "dev" }] };
const lines = (edits: Record<number, string> = {}) => Array.from({ length: 12 }, (_, i) => edits[i + 1] ?? `export const line${i + 1} = ${i + 1};`).join("\n") + "\n";
const short = (sha: string) => sha.slice(0, 10);
const MIN = 60_000;
const BIN = fileURLToPath(new URL("../bin/inbox", import.meta.url));

const copyTemplate = gitTemplate("rebased-run", (dir) => {
  const root = join(dir, "repo"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "src.ts"), lines()); writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
  const origin = join(dir, "origin.git"); git(dir, "init", "--bare", "-q", origin); git(root, "remote", "add", "origin", origin); git(root, "push", "-q", "origin", "dev");
  git(dir, "clone", "-q", "-b", "dev", origin, join(dir, "upstream"));
}, ["repo", "upstream"]);

/** A team on branch `wave`, dev published to a bare origin another clone also pushes to, and an office over HTTP. */
async function office(t: TestContext) {
  const dir = tempDir(t, "rebased-run");
  copyTemplate(dir); const root = join(dir, "repo"), upstream = join(dir, "upstream");
  git(root, "checkout", "-q", "-b", "wave");
  const edit = (cwd: string, edits: Record<number, string>, message: string) => { writeFileSync(join(cwd, "src.ts"), lines(edits)); git(cwd, "commit", "-qam", message); return git(cwd, "rev-parse", "HEAD"); };
  /** Someone else's fix reaches origin/dev first, and this checkout fetches it. */
  const advance = (edits: Record<number, string>) => { const sha = edit(upstream, edits, "upstream"); git(upstream, "push", "-q", "origin", "dev"); git(root, "fetch", "-q", "origin"); return sha; };
  /**
   * What a landing tool does with a run-bound candidate behind origin/dev: rebases it in a throwaway checkout of the
   * same repository (`resolve` settles a conflict, as an agent's edit would), and later publishes the copy.
   */
  let copies = 0;
  const landCopy = (head: string, resolve?: () => void) => {
    const at = join(dir, `landing-${++copies}`);
    git(root, "worktree", "add", "-q", "--detach", at, head);
    const onto = git(root, "rev-parse", "origin/dev");
    if (resolve) {
      assert.throws(() => git(at, "rebase", "-q", onto), "the same line conflicts");
      resolve(); git(at, "add", "src.ts"); git(at, "-c", "core.editor=true", "rebase", "--continue");
    } else git(at, "rebase", "-q", onto);
    return { at, onto, rebased: git(at, "rev-parse", "HEAD") };
  };
  const publish = (at: string) => { git(at, "push", "-q", "origin", "HEAD:dev"); git(root, "fetch", "-q", "origin"); };

  let clock = Date.parse("2026-12-21T12:00:00.000Z");
  const db = openDatabase(join(dir, "office.sqlite"));
  const agent = (id: string, teamId: string, role: "lead" | "member") => ({ id, name: id, identity: id, harness: "manual", cwd: root, teamId, role, paneId: null, status: "offline", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false }) as unknown as WorldAgent;
  const lead = agent("captain", "authors", "lead"), crew = agent("deckhand", "authors", "member"), stranger = agent("visitor", "others", "lead");
  const team = (id: string, worktrees: string[]) => ({ id, name: id, purpose: "", standing: true, path: null, branch: null, worktrees, handsTo: null, createdAt: "now" });
  const state = { agents: [lead, crew, stranger], teams: [team("authors", [root]), team("others", [])], repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  for (const id of ["authors", "others"]) db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES (?, ?, 1, 'now')").run(id, id);
  for (const a of [lead, crew, stranger]) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, ?, ?, 'now')").run(a.id, a.id, a.id, a.teamId, a.role);
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies"), now: () => new Date(clock) });
  const m = new Messages(db, null, () => state, () => new Date(clock), () => {}, { pipelines: () => p });
  const inbox = new Inbox(db, join(dir, "inbox-files"), noPresence);
  const world = { pipelines: p, messages: m, state: () => state, snapshot: () => state, reconcile: () => {}, invalidate: () => {}, onChange: () => {}, react: async () => {}, resolve: (s: { sessionId?: string }) => state.agents.find(a => a.id === s.sessionId)! } as unknown as World;
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world }));
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); });
  const request = (method: string, path: string, body?: unknown) => new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = method !== "GET" ? JSON.stringify(body ?? {}) : undefined;
    const req = httpRequest({ host: "127.0.0.1", port, path, method, agent: false, headers: { "content-type": "application/json", ...(payload ? { "content-length": Buffer.byteLength(payload) } : {}) } }, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", chunk => { text += chunk; });
      res.on("end", () => { try { resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }); } catch (err) { reject(err); } });
    });
    req.on("error", reject); req.end(payload);
  });

  let n = 0;
  const start = () => p.start(lead, { clientId: `start-${++n}`, base: "origin/dev" });
  const check = (run: PipelineRun) => p.done(lead, { runId: run.id, clientId: `check-${++n}`, expectedRevision: p.get(run.id).revision, nodeId: "checks", notes: "Verified", evidence: [{ kind: "check", summary: "passed", command: "npm test", exitCode: 0 }] });
  const approve = async (run: PipelineRun) => {
    const presented = await request("POST", "/api/agent/items", { session: { harness: "manual", sessionId: lead.id, cwd: root }, pipeline: { runId: run.id }, item: { type: "milestone", fixed: "Fixed.", key: `present-${++n}`, title: "Wave ready", context: "Pinned candidate" } });
    assert.equal(presented.status, 200, JSON.stringify(presented.body));
    const item = { itemId: presented.body.itemId as string, revision: presented.body.revision as number };
    assert.equal((await request("POST", `/api/items/${item.itemId}/replies`, { revision: item.revision, action: "accept", text: "" })).status, 200);
    return p.done(lead, { runId: run.id, clientId: `approve-${++n}`, expectedRevision: p.get(run.id).revision, nodeId: "approve", notes: "Founder accepted", evidence: [{ kind: "approval", summary: "Explicit acceptance", approval: item }] });
  };
  /** What the landing tool sends, over HTTP as `inbox pipeline land` does. */
  const land = (who: WorldAgent, body: Record<string, unknown>) => request("POST", "/api/agent/pipeline/land", { session: { harness: "manual", sessionId: who.id, cwd: root }, ...body });
  const gate = (run: PipelineRun) => p.gate(lead, { runId: run.id, delivery: "dev", round: run.round, candidate: run.candidate.head, operation: "land", repo: root, ref: "refs/heads/dev" });
  const rebase = (run: PipelineRun) => p.branch(lead, { runId: run.id, clientId: `rebase-${++n}`, selections: {}, rationale: "rebased onto origin/dev", base: "origin/dev", candidate: "HEAD" });
  const events = (kind: string) => db.prepare("SELECT detail FROM events WHERE kind = ?").all(kind).map(r => JSON.parse(String(r.detail)));
  const reports = () => db.prepare("SELECT outcome, rebased, onto, reason, agent_id FROM pipeline_land_reports ORDER BY id").all().map(r => ({ ...r }));
  const tick = (ms: number) => { clock += ms; };
  let said = 0;
  const say = (from: WorldAgent, text: string) => db.prepare("INSERT INTO messages (id, kind, from_agent_id, team_id, text, created_at) VALUES (?, 'message', ?, ?, ?, ?)")
    .run(`m-${++said}`, from.id, from.teamId, text, new Date(clock).toISOString());
  /** bin/inbox in the team's checkout, against this office, as `who`, with nothing of the test runner's own session. */
  const cli = (who: WorldAgent, args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, INBOX_URL: `http://127.0.0.1:${port}` };
    for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "HERDR_PANE_ID", "PI_SESSION_FILE"]) delete env[k];
    execFile(process.execPath, [BIN, ...args, "--harness", "manual", "--session", who.id], { env, cwd: root }, (err, stdout, stderr) => resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
  });
  return { say, cli, dir, root, upstream, db, p, lead, crew, stranger, edit, advance, landCopy, publish, start, check, approve, land, gate, rebase, events, reports, tick };
}

test("a reviewed candidate its landing tool only rebased is delivered as that copy once it is on origin/dev, its history naming both commits", async t => {
  const o = await office(t);
  // Two commits: the change is judged whole, as the carry-over judges it.
  o.edit(o.root, { 2: "export const line2 = 'wave';" }, "first half");
  const head = o.edit(o.root, { 2: "export const line2 = 'wave';", 3: "export const line3 = 'wave';" }, "second half");
  const run = await o.approve(o.check(o.start()));
  const base = run.candidate.base;
  // Another fix lands first; land rebases the candidate onto it, conflict-free.
  o.advance({ 11: "export const line11 = 'upstream';" });
  assert.equal(o.gate(run).allowed, false, "the exact candidate is behind, as before");
  const copy = o.landCopy(head);
  assert.notEqual(copy.rebased, head);

  // Reported before it is published: recorded, and the run waits for the copy to reach origin/dev.
  const early = await o.land(o.crew, { runId: run.id, candidate: head, outcome: "rebased", rebased: copy.rebased, onto: copy.onto, checked: "npm run typecheck" });
  assert.equal(early.status, 200, JSON.stringify(early.body));
  assert.equal(early.body.state, "open");
  assert.match(early.body.note, new RegExp(`recorded: ${short(copy.rebased)} is the same change as the candidate ${short(head)}\\. The run is delivered as that copy once it is on origin/dev`));
  assert.equal(o.p.get(run.id).landed, undefined);
  assert.deepEqual(o.reports(), [{ outcome: "rebased", rebased: copy.rebased, onto: copy.onto, reason: null, agent_id: "deckhand" }]);
  const again = await o.land(o.crew, { runId: run.id, candidate: head, outcome: "rebased", rebased: copy.rebased, onto: copy.onto });
  assert.equal(again.status, 200);
  assert.equal(o.reports().length, 1, "the same copy reported twice is recorded once");

  o.publish(copy.at);
  const delivered = o.p.get(run.id);
  assert.equal(delivered.state, "delivered");
  assert.equal(delivered.round, run.round, "no new round: the steps done for the candidate count for its copy");
  assert.equal(delivered.candidate.head, head);
  assert.deepEqual(delivered.landed?.rebased, { candidate: head, commit: copy.rebased, onto: copy.onto, checked: "npm run typecheck" });
  assert.equal(delivered.landed?.tip, copy.rebased);
  assert.equal(delivered.landed?.ref, "refs/remotes/origin/dev");

  // The run's history says plainly it was delivered as a rebased copy, naming both commits.
  const entry = delivered.rebases?.at(-1)!;
  assert.deepEqual(entry.delivered, { candidate: head, commit: copy.rebased, onto: copy.onto, checked: "npm run typecheck", ref: "refs/remotes/origin/dev", stepChecks: ["npm test"] });
  assert.deepEqual([entry.oldBase, entry.newBase, entry.byAgentId], [base, copy.onto, "deckhand"]);
  assert.match(entry.notes, new RegExp(`^delivered as a rebased copy: origin/dev holds ${short(copy.rebased)}, which its landing tool made by rebasing the candidate ${short(head)} onto ${short(copy.onto)}`));
  // Which tree each check ran on: the steps' on the pinned candidate, the landing tool's on the copy.
  assert.match(entry.notes, new RegExp(`The steps' checks \\(npm test\\) ran on the pinned candidate ${short(head)}; the landing tool's npm run typecheck ran on the rebased commit ${short(copy.rebased)}$`));
  assert.match(o.p.brief("authors", o.lead.id, delivered), new RegExp(`delivered: on origin/dev at ${short(copy.rebased)}, as a rebased copy ${short(copy.rebased)} of ${short(head)} onto ${short(copy.onto)}`));
  const [landed] = o.events("pipeline.landed");
  assert.deepEqual([landed.runId, landed.candidate, landed.tip, landed.rebased, landed.onto], [run.id, head, copy.rebased, copy.rebased, copy.onto]);
});

test("a copy reported after it was published delivers the run at once; the report authorizes nothing the steps have not", async t => {
  const o = await office(t);
  const head = o.edit(o.root, { 2: "export const line2 = 'wave';" }, "wave");
  // Not yet checked or approved.
  const run = o.start();
  o.advance({ 11: "export const line11 = 'upstream';" });
  const copy = o.landCopy(head);
  o.publish(copy.at);

  const reported = await o.land(o.lead, { runId: run.id, candidate: head, outcome: "rebased", rebased: copy.rebased, onto: copy.onto });
  assert.equal(reported.status, 200, JSON.stringify(reported.body));
  assert.equal(reported.body.state, "open", "the copy is the same change, but nothing was reviewed yet");
  const dev = o.p.get(run.id).steps.find(s => s.nodeId === "dev")!;
  assert.match(dev.problems?.join() ?? "", new RegExp(`a rebased copy ${short(copy.rebased)} of candidate ${short(head)} is already on origin/dev, but this run's steps are not all done for the candidate`));

  const checked = o.check(o.p.get(run.id));
  assert.equal(checked.state, "open", "the founder has not accepted it yet");
  await o.approve(checked);
  const delivered = o.p.get(run.id);
  assert.equal(delivered.state, "delivered", "every step done for the candidate, its published copy delivers it");
  assert.equal(delivered.landed?.rebased?.commit, copy.rebased);
  assert.match(delivered.rebases!.at(-1)!.notes, new RegExp(`ran on the pinned candidate ${short(head)}; the landing tool named no check of the rebased commit ${short(copy.rebased)}$`));
  assert.match((await o.land(o.lead, { runId: run.id, candidate: head, outcome: "rebased", rebased: copy.rebased, onto: copy.onto })).body.error ?? "", /already delivered/);
});

test("a copy whose change differs (a conflict resolved by an edit) is refused, records nothing and leaves the run as before", async t => {
  const o = await office(t);
  const head = o.edit(o.root, { 2: "export const line2 = 'wave';" }, "wave");
  const run = await o.approve(o.check(o.start()));
  o.advance({ 2: "export const line2 = 'upstream';" });
  const copy = o.landCopy(head, () => writeFileSync(join(o.dir, "landing-1", "src.ts"), lines({ 2: "export const line2 = 'wave and upstream';" })));
  o.publish(copy.at);

  const refused = await o.land(o.lead, { runId: run.id, candidate: head, outcome: "rebased", rebased: copy.rebased, onto: copy.onto });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "pipeline_rebased_differs");
  assert.match(refused.body.error, new RegExp(`not recorded: ${short(copy.rebased)} is not the same change as the candidate: the patch identity of ${short(copy.onto)}\\.\\.${short(copy.rebased)} differs from that of ${short(run.candidate.base)}\\.\\.${short(head)}`));
  assert.match(refused.body.error, new RegExp(`pipeline branch ${run.id} --base origin/dev --candidate HEAD`));
  assert.deepEqual(o.reports(), []);
  const open = o.p.get(run.id);
  assert.equal(open.state, "open"); assert.equal(open.landed, undefined); assert.equal(open.rebases, undefined);
  assert.equal(o.events("pipeline.landed").length, 0);

  // The same pair re-based by hand: the carry-over judges it as the delivery did, and asks the founder again.
  git(o.root, "reset", "-q", "--hard", copy.rebased);
  const moved = o.rebase(open);
  assert.notEqual(moved.steps.find(s => s.nodeId === "approve")!.state, "done");
  assert.equal((moved.rebases?.at(-1) as { approval?: { carried: boolean } }).approval?.carried, false);
});

test("the same pair the delivery accepts carries the founder's approval when the lead re-bases by hand instead", async t => {
  const o = await office(t);
  const head = o.edit(o.root, { 2: "export const line2 = 'wave';" }, "wave");
  const run = await o.approve(o.check(o.start()));
  o.advance({ 11: "export const line11 = 'upstream';" });
  const copy = o.landCopy(head);
  // The lead moves the run to the very copy land would have reported.
  git(o.root, "reset", "-q", "--hard", copy.rebased);
  const moved = o.rebase(run);
  assert.equal(moved.candidate.head, copy.rebased);
  assert.equal(moved.steps.find(s => s.nodeId === "approve")!.state, "done");
  assert.equal((moved.rebases?.at(-1) as { approval?: { carried: boolean } }).approval?.carried, true);
});

test("a copy that is no copy of the candidate is refused: no change to compare, not on top of onto, or no commit at all", async t => {
  const o = await office(t);
  const head = o.edit(o.root, { 2: "export const line2 = 'wave';" }, "wave");
  const run = await o.approve(o.check(o.start()));
  // Upstream already holds the same edit, so the "rebased" copy carries no change: its identity cannot be computed.
  const onto = o.advance({ 2: "export const line2 = 'wave';" });
  const empty = join(o.dir, "empty"); git(o.root, "worktree", "add", "-q", "--detach", empty, onto);
  git(empty, "commit", "-q", "--allow-empty", "-m", "wave (already on dev)");
  const hollow = git(empty, "rev-parse", "HEAD");
  const send = (rebased: string, base: string) => o.land(o.lead, { runId: run.id, candidate: head, outcome: "rebased", rebased, onto: base });

  const unknown = await send(hollow, onto);
  assert.equal(unknown.status, 409);
  assert.match(unknown.body.error, /the office could not compare .* \(Git gave no patch identity\), and an unknown is never the same/);
  assert.match((await send(onto, onto)).body.error, new RegExp(`${short(onto)} is not a commit on top of ${short(onto)}`));
  assert.match((await send(head, onto)).body.error, new RegExp(`${short(head)} is not a commit on top of ${short(onto)}`), "the candidate itself was never rebased onto onto");
  assert.match((await send("a".repeat(40), onto)).body.error, /is not a commit in /);
  assert.deepEqual(o.reports(), []);
  assert.equal(o.p.get(run.id).state, "open");
});

test("a recorded copy delivers only on origin/dev and only for the round, base and candidate it was found for", async t => {
  const o = await office(t);
  const head = o.edit(o.root, { 2: "export const line2 = 'wave';" }, "wave");
  const run = await o.approve(o.check(o.start()));
  o.advance({ 11: "export const line11 = 'upstream';" });
  const copy = o.landCopy(head);
  assert.equal((await o.land(o.lead, { runId: run.id, candidate: head, outcome: "rebased", rebased: copy.rebased, onto: copy.onto })).status, 200);

  // Published to another branch only: not delivered.
  git(copy.at, "push", "-q", "origin", "HEAD:refs/heads/elsewhere"); git(o.root, "fetch", "-q", "origin");
  assert.equal(o.p.get(run.id).state, "open");

  // The lead re-pins further work first: the copy recorded for the old candidate no longer counts.
  o.edit(o.root, { 2: "export const line2 = 'wave';", 5: "export const line5 = 'more';" }, "more");
  const repinned = o.p.branch(o.lead, { runId: run.id, clientId: "repin", expectedRevision: o.p.get(run.id).revision, selections: {}, rationale: "more work", candidate: "HEAD" });
  assert.equal(repinned.round, run.round + 1);
  // Every step done for the new candidate: only the copy's binding to its round keeps the run open.
  await o.approve(o.check(repinned));
  o.publish(copy.at);
  const after = o.p.get(run.id);
  assert.equal(after.state, "open", "an old round's copy delivers nothing, however done the new round is");
  assert.equal(after.landed, undefined);
  const stale = await o.land(o.lead, { runId: run.id, candidate: head, outcome: "rebased", rebased: copy.rebased, onto: copy.onto });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "pipeline_stale_candidate");
  assert.match(stale.body.error, new RegExp(`the landing was of ${short(head)}, but this run's candidate is ${short(repinned.candidate.head)} \\(round ${repinned.round}\\)`));
});

test("only the run's team reports its landing, naming full commit ids and one outcome", async t => {
  const o = await office(t);
  const head = o.edit(o.root, { 2: "export const line2 = 'wave';" }, "wave");
  const run = o.start();
  const status = async (who: WorldAgent, body: Record<string, unknown>) => (await o.land(who, { runId: run.id, candidate: head, ...body })).status;
  assert.equal(await status(o.stranger, { outcome: "deferred", reason: "run-pinned" }), 403);
  assert.equal(await status(o.lead, { outcome: "deferred", reason: "run-pinned", candidate: short(head) }), 400, "a short id is refused");
  assert.equal(await status(o.lead, { outcome: "rebased", rebased: head }), 400, "a rebased landing names onto");
  assert.equal(await status(o.lead, { outcome: "deferred" }), 400, "a deferral names its class");
  assert.equal(await status(o.lead, { outcome: "deferred", reason: "Run Pinned" }), 400);
  assert.equal(await status(o.lead, { outcome: "deferred", reason: "run-pinned", rebased: head, onto: head }), 400, "a deferral landed no copy");
  assert.equal(await status(o.lead, { outcome: "deferred", reason: "run-pinned", checked: "npm run typecheck" }), 400, "nor checked one");
  assert.equal(await status(o.lead, { outcome: "rebased", rebased: head, onto: head, checked: "npm run typecheck\nrm -rf" }), 400, "a check is one line");
  assert.deepEqual(o.reports(), []);
  const deferred = await o.land(o.crew, { runId: run.id, candidate: head, outcome: "deferred", reason: "run-pinned" });
  assert.equal(deferred.status, 200, JSON.stringify(deferred.body));
  assert.match(deferred.body.note, /deferred \(run-pinned\)\. The office times the rebase by hand from now until the run's rebased round/);
  assert.equal(deferred.body.revision, run.revision, "a report changes nothing in the run itself");
  assert.deepEqual(o.reports(), [{ outcome: "deferred", rebased: null, onto: null, reason: "run-pinned", agent_id: "deckhand" }]);

  // What a landing tool runs: inbox pipeline land.
  const said = await o.cli(o.crew, ["pipeline", "land", run.id, "--candidate", head, "--deferred", "rebase-conflict"]);
  assert.equal(said.code, 0, said.out);
  assert.match(JSON.parse(said.out).note, /deferred \(rebase-conflict\)/);
  assert.equal(o.reports().length, 2);
  const stale = await o.cli(o.lead, ["pipeline", "land", run.id, "--candidate", "b".repeat(40), "--rebased", head, "--onto", run.candidate.base, "--checked", "npm run typecheck"]);
  assert.notEqual(stale.code, 0);
  assert.match(stale.out, /the landing was of bbbbbbbbbb, but this run's candidate is/);
  const usage = await o.cli(o.lead, ["pipeline", "land", run.id, "--candidate", head, "--deferred", "run-pinned", "--onto", head]);
  assert.notEqual(usage.code, 0);
  assert.match(usage.out, /inbox pipeline land RUN --candidate SHA \(--rebased SHA --onto SHA/);
  assert.equal(o.reports().length, 2, "a refusal or a usage error records nothing");
});

test("the rebase by hand is measured: from a deferred landing, the gate's refusal or the lead's 'dev moved, rebase' to the rebased round, its median, tail and count", async t => {
  const o = await office(t);
  o.edit(o.root, { 2: "export const line2 = 'wave';" }, "wave");
  const run = await o.approve(o.check(o.start()));
  o.advance({ 11: "export const line11 = 'upstream';" });
  // Land defers the run-bound candidate; a repeated refusal while the lead rebases is the same wait.
  assert.equal((await o.land(o.lead, { runId: run.id, candidate: run.candidate.head, outcome: "deferred", reason: "run-pinned" })).status, 200);
  o.tick(5 * MIN); o.gate(run);
  o.tick(15 * MIN); git(o.root, "rebase", "-q", "origin/dev");
  const second = o.rebase(run);
  assert.deepEqual(manualRebases(o.db).map(w => [w.runId, w.teamId, w.ms / MIN]), [[run.id, "authors", 20]]);

  // Dev moves again: this time only the gate says so, and the lead takes 40 minutes.
  o.check(second);
  o.tick(MIN); o.advance({ 12: "export const line12 = 'upstream';" });
  assert.equal(o.gate(second).allowed, false); o.p.telemetry.flush();
  o.tick(40 * MIN); git(o.root, "rebase", "-q", "origin/dev");
  o.rebase(second);
  // A re-base nothing asked for is no wait: "rebase" only as a noun, or said by crew, asks nothing of the run.
  o.tick(MIN); o.say(o.lead, "FYI: the motion-check fix is on origin/dev; you get it on your next rebase.");
  o.say(o.crew, "Rebase onto origin/dev done, no conflicts.");
  o.edit(o.root, { 2: "export const line2 = 'wave';", 5: "export const line5 = 'more';" }, "more");
  const third = o.p.get(run.id);
  o.p.branch(o.lead, { runId: run.id, clientId: "plain", expectedRevision: third.revision, selections: {}, rationale: "re-based", base: "origin/dev", candidate: "HEAD" });
  assert.deepEqual(manualRebases(o.db).map(w => w.ms / MIN), [20, 40]);

  // FysikLab's lead tells its crew when dev moves: that asks it of the team's open run, which re-bases 12 minutes later.
  o.tick(MIN); const moved = o.advance({ 10: "export const line10 = 'upstream';" });
  o.say(o.lead, `Dev moved: ${short(moved)} (ch5 torso). Rebase before your next report.`);
  o.tick(12 * MIN); git(o.root, "rebase", "-q", "origin/dev");
  o.p.branch(o.lead, { runId: run.id, clientId: "told", selections: {}, rationale: "rebased onto origin/dev", base: "origin/dev", candidate: "HEAD" });
  const waits = manualRebases(o.db);
  assert.deepEqual(waits.map(w => w.ms / MIN), [20, 40, 12]);
  // Over a window: the waits asked for in it. The first ask is the one that counts, so a refusal repeated in the window of a
  // wait asked for before it is no wait of its own.
  const within = (from: number, to: number) => manualRebases(o.db, { from, to }).map(w => w.ms / MIN);
  assert.deepEqual(within(waits[0]!.at, waits[2]!.at + 1), [20, 40, 12]);
  assert.deepEqual(within(waits[0]!.at + 1, waits[2]!.at), [40]);
  assert.deepEqual(within(waits[2]!.at + 1, waits[2]!.at + 60 * MIN), []);
  for (const text of ["Dev moved: 9fe935bef5. Rebase before your next report.", "Land deferred: dev moved. Rebase crew-3 onto origin/dev", "Re-base onto origin/dev first."]) assert.ok(asksRebase(text), text);
  for (const text of ["rebased cleanly onto origin/dev", "you get it on your next rebase", "visual went stale with the rebase"]) assert.ok(!asksRebase(text), text);

  const input = (rebaseWaits: MetricInput["rebaseWaits"]): MetricInput => ({ runs: [], landings: [], comments: [], items: null, landed: new Set(), from: 0, to: Date.parse("2027-01-01"), rebaseWaits });
  const project = waits.map(w => ({ project: "lab", at: w.at, ms: w.ms }));
  assert.deepEqual(metric("rebase-wait-min@lab")?.compute(input(project)), { value: 20, n: 3 });
  assert.deepEqual(metric("rebase-wait-min-p90@lab")?.compute(input(project)), { value: 40, n: 3 });
  assert.deepEqual(metric("rebase-wait-min@all")?.compute(input([...project, { project: "other", at: 1, ms: 5 * MIN }])), { value: 16, n: 4 }, "the mean of the middle two");
  assert.deepEqual(metric("rebase-wait-min@lab")?.compute(input(null)), { value: null, n: 0 }, "unread is unmeasured, not zero");
  assert.ok(reportIds("lab", []).includes("rebase-wait-min@lab") && reportIds("lab", []).includes("rebase-wait-min-p90@lab"), "every report shows both");
});
