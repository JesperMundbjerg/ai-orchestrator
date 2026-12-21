import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { createInboxServer } from "../src/server/http.ts";
import { configureGit, defaultRunner, isGitPending, resetGitCache } from "../src/server/gitcache.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import type { World } from "../src/server/world.ts";
import type { PipelineGraph } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, gitTemplate, listenMade, noPresence, tempDir } from "./helpers.ts";

// Under load, retried starts (each a new clientId) made 8 runs for one candidate in 3.5 minutes. A start for the same
// team, checkout, base, candidate and work round as an open, unarchived run returns that run instead.
const graph: PipelineGraph = { version: 1, id: "wave", label: "Delivery", entry: "checks", fields: [],
  nodes: [{ id: "checks", label: "Verify", kind: "step", source: "builtin:check", evidence: ["check"] }, { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" }],
  edges: [{ id: "finish", from: "checks", to: "dev" }] };

/** The repository every test starts from, built once and copied per test. */
const copyTemplate = gitTemplate("pipeline-start", (dir) => {
  const root = join(dir, "repo"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "a.txt"), "a\n"); writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
});

async function office(t: TestContext) {
  const dir = tempDir(t, "pipeline-start");
  copyTemplate(dir); const root = join(dir, "repo");
  git(root, "checkout", "-q", "-b", "wave");
  const commit = (text: string) => { writeFileSync(join(root, "a.txt"), text); git(root, "commit", "-qam", text); return git(root, "rev-parse", "HEAD"); };
  const db = openDatabase(join(dir, "office.sqlite"));
  const lead = { id: "captain", name: "captain", identity: "captain", harness: "manual", cwd: root, teamId: "authors", role: "lead", paneId: null, status: "offline", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false } as WorldAgent;
  const state = { agents: [lead], teams: [{ id: "authors", name: "Authors", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }], repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('authors', 'Authors', 1, 'now')").run();
  db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES ('captain', 'captain', 'captain', 'authors', 'lead', 'now')").run();
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  const inbox = new Inbox(db, join(dir, "inbox-files"), noPresence);
  const world = { pipelines: p, state: () => state, snapshot: () => state, reconcile: () => {}, invalidate: () => {}, onChange: () => {}, react: async () => {}, resolve: (s: { sessionId?: string }) => state.agents.find(a => a.id === s.sessionId)! } as unknown as World;
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world }));
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); });
  const post = (path: string, body: unknown) => new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "POST", agent: false, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } }, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", chunk => { text += chunk; });
      res.on("end", () => { try { resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }); } catch (err) { reject(err); } });
    });
    req.on("error", reject); req.end(payload);
  });
  const session = { harness: "manual", sessionId: lead.id, cwd: root };
  const runs = () => db.prepare("SELECT id FROM pipeline_runs").all().map(r => String(r.id));
  /** Another checkout of the same repository, with a commit of its own; nobody's until a test gives it to someone. */
  const worktree = (name: string) => { const path = join(dir, name); git(root, "worktree", "add", "-q", "-b", name, path, "dev"); writeFileSync(join(path, "a.txt"), name); git(path, "commit", "-qam", name); return realpathSync(path); };
  return { dir, root, db, p, lead, state, port, commit, post, session, runs, worktree };
}

test("a retried start for the same checkout, base and candidate returns the open run, saying it was already started", async t => {
  const o = await office(t);
  o.commit("wave\n");
  const first = o.p.start(o.lead, { clientId: "start-1", base: "dev" });
  assert.equal(first.note, undefined, "a new run carries no note");
  const again = o.p.start(o.lead, { clientId: "start-2", base: "dev" });
  assert.equal(again.id, first.id);
  assert.match(again.note ?? "", new RegExp(`^already started: run ${first.id} is open`));
  assert.deepEqual(o.runs(), [first.id], "one run, not two");
  assert.equal((o.p.get(first.id) as { note?: string }).note, undefined, "the note is the answer's, never stored on the run");
  // The same clientId still replays its own receipt.
  assert.equal(o.p.start(o.lead, { clientId: "start-2", base: "dev" }).id, first.id);
});

test("concurrent retries over HTTP make one run between them, each answered 200 with that run", async t => {
  const o = await office(t);
  o.commit("wave\n");
  const answers = await Promise.all(Array.from({ length: 6 }, (_, i) => o.post("/api/agent/pipeline/start", { session: o.session, clientId: `retry-${i}`, base: "dev" })));
  assert.deepEqual(answers.map(a => a.status), [200, 200, 200, 200, 200, 200], JSON.stringify(answers.map(a => a.body)));
  const ids = new Set(answers.map(a => a.body.id));
  assert.equal(ids.size, 1, "every retry got the same run");
  assert.deepEqual(o.runs(), [...ids]);
  assert.equal(answers.filter(a => /^already started/.test(a.body.note ?? "")).length, 5, "all but the first say so");
});

test("another candidate, another base, or a closed run starts a new run as before", async t => {
  const o = await office(t);
  const base = git(o.root, "rev-parse", "dev");
  o.commit("wave\n");
  const first = o.p.start(o.lead, { clientId: "s1", base: "dev" });
  const onHead = o.p.start(o.lead, { clientId: "s2", base: "HEAD" });
  assert.notEqual(onHead.id, first.id, "another base is another run");
  o.commit("more\n");
  const later = o.p.start(o.lead, { clientId: "s3", base });
  assert.notEqual(later.id, first.id, "another candidate commit is another run");
  assert.equal(later.note, undefined);
  o.p.abandon(o.lead, { runId: later.id, clientId: "drop", notes: "duplicate" });
  const restarted = o.p.start(o.lead, { clientId: "s4", base });
  assert.notEqual(restarted.id, later.id, "an abandoned run is never handed back");
  // Uncommitted intended bytes on the same commit are another candidate too.
  writeFileSync(join(o.root, "a.txt"), "more, edited\n");
  const dirty = o.p.start(o.lead, { clientId: "s5", base });
  assert.notEqual(dirty.id, restarted.id, "other intended bytes are another run");
  assert.equal(o.runs().length, 5);
});

/** Git as on a loaded machine: every read takes `ms`, off the event loop. Returns the folders it was read in. */
function slowGit(t: TestContext, ms: number): string[] {
  const folders: string[] = [];
  configureGit({ nonblocking: true, waitMs: 150, runner: async (call) => { folders.push(call.cwd); await new Promise(resolve => setTimeout(resolve, ms)); return defaultRunner(call); } });
  t.after(() => { configureGit({ nonblocking: false, runner: null, waitMs: 150 }); resetGitCache(); });
  return folders;
}

// "use a checkout owned by this team" took two timeouts to arrive (run 2d29b42d, 2026-12-22): every team folder and every open
// run was read from git first, one read after another.
test("a start in a checkout the team does not own is refused on that checkout's git alone, however many folders and runs the team has", async t => {
  const o = await office(t);
  o.commit("wave\n");
  o.p.start(o.lead, { clientId: "open", base: "dev" });
  o.state.teams[0]!.worktrees.push(...["one", "two", "three"].map(o.worktree));
  const theirs = o.worktree("theirs");
  const folders = slowGit(t, 5);
  for (let tries = 0; ; tries++) {
    assert.ok(tries < 10, "refused within a few reads");
    try { o.p.start(o.lead, { clientId: "not-ours", checkout: theirs, base: "dev" }); assert.fail("expected a refusal"); }
    catch (err) {
      if (isGitPending(err)) { await err.settled; continue; }
      assert.deepEqual([(err as { status?: number }).status, (err as Error).message], [403, "use a checkout owned by this team"]);
      break;
    }
  }
  assert.deepEqual([...new Set(folders)], [theirs], "no other folder was read");
  assert.equal(o.runs().length, 1, "nothing was started");
});

test("a team owns a checkout through any folder of it, by whatever path; a repository nested in it owns nothing", async t => {
  const o = await office(t);
  const crew = { ...o.lead, id: "crew", name: "crew", identity: "crew", role: "member" } as WorldAgent;
  o.state.agents.push(crew);
  let n = 0; const start = (checkout: string) => o.p.start(o.lead, { clientId: `own-${n++}`, checkout, base: "dev" });
  const refused = { status: 403, message: "use a checkout owned by this team" };
  const theirs = o.worktree("theirs");
  mkdirSync(join(theirs, "src")); mkdirSync(join(theirs, "vendor"));
  crew.cwd = join(theirs, "vendor"); git(crew.cwd, "init", "-q");
  assert.throws(() => start(theirs), refused, "a nested repository is another checkout");
  rmSync(crew.cwd, { recursive: true });
  crew.cwd = join(o.dir, "gone");
  assert.throws(() => start(theirs), refused, "a folder that is gone owns nothing");
  crew.cwd = join(theirs, "src");
  assert.equal(start(theirs).candidate.checkout, theirs, "a crew member works in a folder of it");
  const linked = o.worktree("linked"); symlinkSync(linked, join(o.dir, "link")); crew.cwd = join(o.dir, "link");
  assert.equal(start(linked).candidate.checkout, linked, "through a link");
  const cased = o.worktree("cased"); crew.cwd = join(o.dir, "CASED");
  if (existsSync(crew.cwd)) assert.equal(start(cased).candidate.checkout, cased, "in another case, where the disk ignores case");
});

test("a start whose client gave up while git was read, then retried under new client ids, makes one run", async t => {
  const o = await office(t);
  o.commit("wave\n");
  slowGit(t, 40);
  const body = (clientId: string) => ({ session: o.session, clientId, base: "dev" });
  // The client hangs up mid-request, as the CLI does at its 5 s; the office goes on reading for it.
  await new Promise<void>(resolve => {
    const payload = JSON.stringify(body("gave-up"));
    const req = httpRequest({ host: "127.0.0.1", port: o.port, path: "/api/agent/pipeline/start", method: "POST", agent: false, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } });
    req.on("error", () => {}); req.on("close", () => resolve()); req.end(payload); setTimeout(() => req.destroy(), 60);
  });
  const retry = async (clientId: string) => {
    for (let tries = 0; tries < 60; tries++) {
      const answer = await o.post("/api/agent/pipeline/start", body(clientId));
      if (answer.status !== 503) return answer;
      assert.equal(answer.body.code, "git_pending");
    }
    return assert.fail("never answered");
  };
  const answers = await Promise.all(["again-1", "again-2", "gave-up"].map(retry));
  assert.deepEqual(answers.map(a => a.status), [200, 200, 200], JSON.stringify(answers.map(a => a.body)));
  assert.equal(new Set(answers.map(a => a.body.id)).size, 1, "every retry got the same run");
  assert.deepEqual(o.runs(), [answers[0]!.body.id]);
});

test("a start on a candidate whose open run has landed closes that run and starts another, as before", async t => {
  const o = await office(t);
  o.commit("wave\n");
  const first = o.p.start(o.lead, { clientId: "s1", base: "dev" });
  const base = git(o.root, "rev-parse", "dev");
  o.p.assign(o.lead, { runId: first.id, clientId: "a1", expectedRevision: first.revision, nodeId: "checks", agentId: o.lead.id });
  o.p.done(o.lead, { runId: first.id, clientId: "d1", expectedRevision: o.p.get(first.id).revision, nodeId: "checks", notes: "ok", evidence: [{ kind: "check", summary: "ok", command: "true", exitCode: 0 }] });
  git(o.root, "branch", "-f", "dev", "wave");
  const again = o.p.start(o.lead, { clientId: "s2", base });
  assert.notEqual(again.id, first.id);
  assert.equal(again.note, undefined);
  assert.equal(o.p.get(first.id).state, "delivered");
});

test("a team's own checkout of a repository its pipeline is not bound to is refused as another repository's", async t => {
  const o = await office(t);
  const other = join(o.dir, "other"); mkdirSync(other); git(other, "init", "-q", "-b", "dev"); writeFileSync(join(other, "a.txt"), "a\n"); git(other, "add", "."); git(other, "commit", "-qm", "base");
  o.p.saveOverride("authors", { graph: null, repoRoot: o.root, expectedRevision: o.p.teamView("authors").revision });
  o.state.teams[0]!.worktrees.push(other);
  assert.throws(() => o.p.start(o.lead, { clientId: "elsewhere", checkout: other }), { status: 403, message: "candidate belongs to another repository" });
});
