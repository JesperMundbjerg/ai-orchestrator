import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import { configureGit, resetGitCache } from "../src/server/gitcache.ts";
import { createAgentRequest } from "../src/shared/agent-client.ts";
import type { World } from "../src/server/world.ts";
import type { PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { SessionInput, WorldAgent, WorldState } from "../src/shared/types.ts";
import { closeServer, git, gitTemplate, listenMade, noPresence, tempDir } from "./helpers.ts";

// `inbox pipeline done RUN visual` after a report of 82 screenshots timed out on every try (2026-12-20): each piece of
// the step's evidence asked who the first mate is, and a decision runs in a transaction, where the office's world is
// worked out afresh on every ask. Some 550 of them held the office past the CLI's 5 s in the background rerun alone,
// so nothing was ever committed. A pass now works the office out once, however much evidence the step holds.

const SHOTS = 100;
/** What working the office out cost the live office on each ask inside a decision's transaction, roughly halved. */
const WORLD_MS = 10;
const graph = { version: 1, id: "visual-wave", label: "Visual wave", entry: "visual", fields: [],
  nodes: [{ id: "visual", label: "Visual check", kind: "step", source: "builtin:work", evidence: ["artifact", "report"], by: "crew" },
    { id: "dev", label: "Deliver", kind: "delivery", delivery: "dev" }],
  edges: [{ id: "e1", from: "visual", to: "dev" }] } as PipelineGraph;

const copyTemplate = gitTemplate("office-done-artifacts", (dir) => {
  const root = join(dir, "lessons"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "lesson.ts"), "export const value = 1;\n");
  writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "lessons", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base"); git(root, "branch", "baseline");
  writeFileSync(join(root, "lesson.ts"), "export const value = 2;\n"); git(root, "commit", "-qam", "wave");
});

/** A first mate and a crew member whose visual step holds a report and SHOTS screenshots, served as the office serves it. */
async function office(t: TestContext) {
  const dir = tempDir(t, "office-done-artifacts"); copyTemplate(dir); const root = join(dir, "lessons");
  const db = openDatabase(join(dir, "office.sqlite"));
  const agent = (id: string, role: "lead" | "member") => ({ id, name: id, identity: id, harness: "manual", cwd: root, teamId: "visual", role, paneId: null, status: "idle",
    helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false }) as unknown as WorldAgent;
  const lead = agent("tahir", "lead"); const crew = agent("emre", "member");
  const state = { agents: [lead, crew], teams: [{ id: "visual", name: "visual", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }],
    repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('visual', 'visual', 1, 'now')").run();
  for (const a of [lead, crew]) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, 'visual', ?, 'now')").run(a.id, a.identity, a.name, a.role);
  let worked = 0;
  const p = new Pipelines(db, () => { worked++; const until = performance.now() + WORLD_MS; while (performance.now() < until); return state; }, { evidenceDir: join(dir, "copies") });
  let run: PipelineRun = p.start(lead, { clientId: "start", base: "baseline" });
  run = p.assign(lead, { runId: run.id, clientId: "assign", expectedRevision: run.revision, nodeId: "visual", agentId: crew.id });
  const shots = join(dir, "shots"); mkdirSync(shots);
  const summary = "Every screen captured";
  const report = join(shots, "visual-report.md"); writeFileSync(report, "# Visual check\n\nEvery screen looked at.\n");
  const evidence = [{ kind: "report" as const, summary, path: report }, ...Array.from({ length: SHOTS }, (_, i) => {
    const path = join(shots, `screen-${i}.png`); writeFileSync(path, `synthetic screenshot ${i}\n`.repeat(200)); return { kind: "artifact" as const, summary, path };
  })];
  run = p.report(crew, { runId: run.id, clientId: "report", expectedRevision: run.revision, nodeId: "visual", notes: summary, evidence });
  const inbox = new Inbox(db, join(dir, "inbox-files"), noPresence);
  const sessions = new Map([[lead.id, lead], [crew.id, crew]]);
  const world = { pipelines: p, state: () => state, snapshot: () => state, reconcile: () => {}, invalidate: () => {}, onChange: () => {}, react: async () => {},
    resolve: (session: SessionInput) => sessions.get(session.sessionId!)! } as unknown as World;
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world }));
  t.after(async () => { await closeServer(server); db.close(); });
  // The office's own git: off the event loop, a decision re-run in the background until it misses nothing. The
  // dispatcher waits for that rerun rather than answering git_pending, so one request is the whole done.
  configureGit({ nonblocking: true, runner: null, waitMs: 4_000 });
  t.after(() => { configureGit({ nonblocking: false, runner: null, waitMs: 150, changed: null }); resetGitCache(); });
  // The CLI's own transport: 5 s for an answer, a write never retried.
  const request = createAgentRequest({ baseUrl: `http://127.0.0.1:${port}` });
  return { db, p, run, crew, session: { harness: "manual", sessionId: crew.id, cwd: root } as SessionInput, request, worked: () => worked, reset: () => void (worked = 0) };
}

test("a crew member completes a step holding a report and 100 screenshots within the CLI's time, and a replay is its receipt", async (t) => {
  const o = await office(t);
  assert.equal(o.run.steps.find(s => s.nodeId === "visual")?.evidence.length, SHOTS + 1, "the report filed every screenshot");
  o.reset();
  // As `inbox pipeline done RUN visual` sends it: status first, then done at the revision status gave.
  const status = await o.request<{ run: PipelineRun }>("POST", "/api/agent/pipeline/status", { session: o.session, runId: o.run.id });
  const body = { session: o.session, runId: o.run.id, clientId: "done-visual", expectedRevision: status.run.revision, nodeId: "visual", notes: "Every screen checked", evidence: [] };
  const started = performance.now();
  const done = await o.request<PipelineRun>("POST", "/api/agent/pipeline/done", body);
  const took = performance.now() - started;
  const visual = done.steps.find(s => s.nodeId === "visual")!;
  assert.equal(visual.state, "done", `completed: ${JSON.stringify(visual.problems ?? [])}`);
  assert.equal(visual.completedBy, o.crew.id);
  assert.equal(visual.evidence.length, SHOTS + 1, "with every screenshot endorsed");
  assert.ok(took < 2_500, `answered in ${Math.round(took)} ms, well inside the CLI's 5 s (the background rerun alone held the office past it when each screenshot worked the office out)`);
  assert.ok(o.worked() <= 30, `the office was worked out ${o.worked()} times for status, the done and its background reruns: once a pass, not once per screenshot (over 600)`);

  // The same clientId and body again, as an agent whose answer was lost sends it: the receipt, never a second completion.
  const replay = await o.request<PipelineRun>("POST", "/api/agent/pipeline/done", body);
  assert.equal(replay.revision, done.revision, "the replay answers the recorded revision");
  const events = o.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'pipeline.done'").get() as { n: number };
  assert.equal(events.n, 1, "one done recorded");

  // A run read on its own (for the world, the lead watch) is a pass of its own: the office once, afresh each time.
  o.reset();
  o.p.get(o.run.id);
  assert.equal(o.worked(), 1, "a run read works the office out once, with the completed step's 101 pieces of evidence");
  o.p.get(o.run.id);
  assert.equal(o.worked(), 2, "the next read works it out afresh: nothing is kept from one request to the next");
});
