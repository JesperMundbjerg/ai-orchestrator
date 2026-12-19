import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { PaneInfo, WorkspaceInfo } from "../src/server/finish-cleanup.ts";
import { encodeClaudeProjectDir, Transcripts } from "../src/server/records/transcripts.ts";
import { finishedRef } from "../src/server/records/finished.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { git, tempDir } from "./helpers.ts";

// What finishing a project keeps so it can be revived (records/finished.ts): per agent its harness, resume token, model,
// effort, folder, branch, brief digest and transcript copy, and the branch tip under refs/office/finished/<team>.
// herdr is a fake; every transcript is a fake file in a temporary HOME.

const LEAD = "aa11bb22-cc33-4d44-8e55-ff6677889900";
const CREW = "bb22cc33-dd44-4e55-9f66-007788990011";

function setup(t: TestContext) {
  const dir = tempDir(t, "finish-records");
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const atoms = join(dir, "repo-atoms");
  git(root, "worktree", "add", "-q", "-b", "worktree-atoms", atoms);
  writeFileSync(join(atoms, "b.txt"), "b\n");
  git(atoms, "add", ".");
  git(atoms, "commit", "-qm", "atoms work");
  const tip = git(atoms, "rev-parse", "HEAD");
  git(root, "merge", "-q", "--ff-only", "worktree-atoms"); // landed

  const projects = join(dir, "home/.claude/projects");
  const folder = join(projects, encodeClaudeProjectDir(atoms));
  mkdirSync(folder, { recursive: true });
  const transcript = (id: string) => join(folder, `${id}.jsonl`);
  writeFileSync(transcript(LEAD), `${JSON.stringify({ type: "user", uuid: "l1", message: { content: "plan" } })}\n`);
  writeFileSync(transcript(CREW), `${JSON.stringify({ type: "user", uuid: "c1", message: { content: "build" } })}\n`);

  type Pane = { id: string; workspace: string; cwd: string; session?: string };
  const f = { panes: [] as Pane[], sdk: [] as LiveAgent[], workspaces: [{ id: "wA", label: "Atoms", checkoutPath: atoms, linked: true }], closed: [] as string[] };
  const source: AgentSource = {
    available: () => true,
    live: () => [...f.panes.filter((p) => p.session).map((p): LiveAgent => ({ paneId: p.id, harness: "claude", sessionId: p.session!, cwd: p.cwd, status: "idle", title: null, name: null })), ...f.sdk],
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async () => { throw new Error("not in this test"); },
    startAgent: async () => {},
    closePane: async (paneId) => {
      const pane = f.panes.find((p) => p.id === paneId);
      // Claude writes its last lines as its session ends.
      if (pane?.session) appendFileSync(transcript(pane.session), `${JSON.stringify({ type: "system", uuid: `end-${pane.session}`, subtype: "end" })}\n`);
      f.closed.push(paneId);
      f.panes = f.panes.filter((p) => p.id !== paneId);
    },
    removeWorktree: async (repoRoot, path) => {
      git(repoRoot, "worktree", "remove", "--force", path);
      f.workspaces = f.workspaces.filter((w) => w.checkoutPath !== path);
    },
    panes: async () => f.panes.map((p): PaneInfo => ({ paneId: p.id, workspaceId: p.workspace, tabId: `${p.workspace}:t1`, cwd: p.cwd, foregroundCwd: p.cwd })),
    workspaces: async () => f.workspaces.map((w): WorkspaceInfo => ({ workspaceId: w.id, label: w.label, paneCount: f.panes.filter((p) => p.workspace === w.id).length, checkoutPath: w.checkoutPath, repoRoot: root, linked: w.linked })),
    closeWorkspace: async (id) => { f.workspaces = f.workspaces.filter((w) => w.id !== id); },
  };

  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(dir, "files"), presence);
  const transcripts = new Transcripts({ db, dir: join(dir, "data/transcripts"), claudeProjects: projects, log: () => {} });
  const world = new World(db, source, () => inbox.state(), undefined, undefined, { transcripts });
  return { dir, root, atoms, tip, f, db, world, transcripts, transcript };
}

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

test("finishing a project records every agent's resume token and transcript copy, and keeps the tip under a ref", async (t) => {
  const { root, atoms, tip, f, world, transcript } = setup(t);
  f.panes.push({ id: "wA:p1", workspace: "wA", cwd: atoms, session: LEAD }, { id: "wA:p2", workspace: "wA", cwd: join(atoms, "src"), session: CREW });
  world.state();
  const team = world.state().teams.find((x) => x.path === atoms)!;
  const lead = world.state().agents.find((a) => a.paneId === "wA:p1")!;
  const crew = world.state().agents.find((a) => a.paneId === "wA:p2")!;
  world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  world.updateAgent(crew.id, { teamId: team.id, role: "member" });

  await world.deleteTeam(team.id);
  assert.equal(world.state().teams.length, 0, "the team is gone, as before");
  assert.ok(!existsSync(atoms));
  assert.equal(execFileSync("git", ["branch", "--list", "worktree-atoms"], { cwd: root, encoding: "utf8" }).trim(), "", "its merged branch is deleted, as before");

  const p = world.finished.project(team.id)!;
  assert.ok(p, "the finished project is kept");
  assert.equal(p.name, team.name);
  assert.equal(p.path, atoms);
  assert.equal(p.branch, "worktree-atoms");
  assert.equal(p.tipSha, tip);
  assert.equal(p.landing, "main");
  assert.equal(p.landingSha, git(root, "rev-parse", "main"));
  assert.equal(p.base, tip, "landed by fast-forward: the tip is the merge base");
  assert.equal(p.leadAgentId, lead.id);
  assert.equal(p.ref, finishedRef(team.id));
  assert.equal(git(root, "rev-parse", finishedRef(team.id)), tip, "the tip outlives its branch");

  const [l, c] = [p.sessions.find((s) => s.agentId === lead.id)!, p.sessions.find((s) => s.agentId === crew.id)!];
  assert.deepEqual([l.role, l.harness, l.backend, l.resumeToken, l.cwd, l.branch], ["lead", "claude", "herdr", LEAD, atoms, "worktree-atoms"]);
  assert.deepEqual([c.role, c.harness, c.backend, c.resumeToken, c.cwd], ["member", "claude", "herdr", CREW, join(atoms, "src")]);
  assert.match(l.briefSha ?? "", /^[0-9a-f]{64}$/, "the lead's brief digest");
  assert.equal(c.briefSha, null, "crew briefs are their lead's, not the office's");
  for (const [s, id] of [[l, LEAD], [c, CREW]] as const) {
    assert.ok(s.copyPath && existsSync(s.copyPath), "a copy is recorded");
    assert.deepEqual(readFileSync(s.copyPath!), readFileSync(transcript(id)), "taken after the pane closed: its last line is in it");
    assert.match(readFileSync(s.copyPath!, "utf8"), new RegExp(`end-${id}`));
    assert.equal(s.copyBytes, readFileSync(transcript(id)).length);
    assert.equal(s.copySha256, sha(s.copyPath!));
  }

  // What anyone may see of it: names and whether each can be resumed, never a token or a path.
  const views = await world.finishedProjects();
  const view = JSON.stringify(views);
  assert.match(view, new RegExp(team.name));
  for (const secret of [LEAD, CREW, l.copyPath!, transcript(LEAD)]) assert.ok(!view.includes(secret));
  assert.deepEqual(views[0]!.lead, { name: lead.name, harness: "claude", conversation: true });
});

test("an agent whose pane closed before the finish is resumed by the session the office last saw it run, when its transcript is copied", async (t) => {
  const { atoms, f, world, transcripts } = setup(t);
  f.panes.push({ id: "wA:p1", workspace: "wA", cwd: atoms, session: LEAD }, { id: "wA:p2", workspace: "wA", cwd: join(atoms, "src"), session: CREW });
  world.state();
  const team = world.state().teams.find((x) => x.path === atoms)!;
  const lead = world.state().agents.find((a) => a.paneId === "wA:p1")!;
  const crew = world.state().agents.find((a) => a.paneId === "wA:p2")!;
  world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  world.updateAgent(crew.id, { teamId: team.id, role: "member" });
  // The office copied the crew session while it ran; then its pane closed.
  await transcripts.sweep(() => ({ live: [{ harness: "claude", sessionId: CREW, cwd: join(atoms, "src") }], others: [] }));
  f.panes = f.panes.filter((p) => p.id !== "wA:p2");
  world.invalidate();
  world.state();

  await world.deleteTeam(team.id);
  const p = world.finished.project(team.id)!;
  const c = p.sessions.find((s) => s.agentId === crew.id)!;
  assert.equal(c.resumeToken, CREW, "matched by the session hash the office kept, never guessed");
  assert.ok(c.copyPath && existsSync(c.copyPath));
});

test("an agent the office never saw run is recorded without a resume token", async (t) => {
  const { atoms, f, world, db } = setup(t);
  f.panes.push({ id: "wA:p1", workspace: "wA", cwd: atoms, session: LEAD });
  world.state();
  const team = world.state().teams.find((x) => x.path === atoms)!;
  const lead = world.state().agents.find((a) => a.paneId === "wA:p1")!;
  world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  db.prepare("DELETE FROM world_agent_sessions").run();
  f.panes = [];
  world.invalidate();

  await world.deleteTeam(team.id);
  const l = world.finished.project(team.id)!.sessions[0]!;
  assert.equal(l.resumeToken, null);
  assert.equal(l.copyPath, null);
  assert.equal((await world.finishedProjects())[0]!.lead?.conversation, false);
});

test("an SDK session is recorded by its own record: backend sdk, its raw id as the resume token, and its transcript copied", async (t) => {
  const { dir, db, atoms, f, world, transcript } = setup(t);
  const sessions = new SdkSessions(db, join(dir, "data/sessions"));
  f.panes.push({ id: "wA:p1", workspace: "wA", cwd: atoms, session: LEAD });
  // As SdkSource reports it: under its handle, with no raw session id.
  const record = sessions.open({ harness: "claude", sessionId: CREW, cwd: join(atoms, "src"), seat: "crew" });
  sessions.started(record.id, { name: "forge", model: "claude-sonnet-5-5", effort: "high" });
  f.sdk.push({ paneId: `sdk:${record.id}`, harness: "claude", sessionId: null, cwd: join(atoms, "src"), status: "idle", title: null, name: "forge" });
  world.state();
  const team = world.state().teams.find((x) => x.path === atoms)!;
  const lead = world.state().agents.find((a) => a.paneId === "wA:p1")!;
  const crew = world.state().agents.find((a) => a.paneId === `sdk:${record.id}`)!;
  world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  world.updateAgent(crew.id, { teamId: team.id, role: "member" });

  await world.deleteTeam(team.id);
  const c = world.finished.project(team.id)!.sessions.find((s) => s.agentId === crew.id)!;
  assert.deepEqual([c.backend, c.resumeToken, c.cwd, c.model, c.effort], ["sdk", CREW, join(atoms, "src"), "claude-sonnet-5-5", "high"]);
  assert.ok(c.copyPath && existsSync(c.copyPath), "its transcript is copied as any Claude session's is");
  assert.deepEqual(readFileSync(c.copyPath!), readFileSync(transcript(CREW)));
  const l = world.finished.project(team.id)!.sessions.find((s) => s.agentId === lead.id)!;
  assert.equal(l.backend, "herdr", "a herdr agent beside it is still herdr's");
});

test("an SDK agent whose session has ended is recorded by its newest record", async (t) => {
  const { dir, db, atoms, f, world } = setup(t);
  const sessions = new SdkSessions(db, join(dir, "data/sessions"));
  f.panes.push({ id: "wA:p1", workspace: "wA", cwd: atoms, session: LEAD });
  world.state();
  const team = world.state().teams.find((x) => x.path === atoms)!;
  const lead = world.state().agents.find((a) => a.paneId === "wA:p1")!;
  world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  // The lead once ran as an SDK session too; the newest record is the one to resume.
  const old = sessions.open({ harness: "claude", sessionId: "cc33dd44-ee55-4f66-8a77-118899001122", cwd: atoms, agentId: lead.id });
  sessions.ended(old.id);
  const newer = sessions.open({ harness: "claude", sessionId: LEAD, cwd: atoms, agentId: lead.id, model: "claude-opus-5-5" });
  sessions.ended(newer.id);
  f.panes = f.panes.map((p) => ({ ...p, session: undefined }));
  world.invalidate();

  await world.deleteTeam(team.id);
  const l = world.finished.project(team.id)!.sessions[0]!;
  assert.deepEqual([l.backend, l.resumeToken, l.model], ["sdk", LEAD, "claude-opus-5-5"]);
});

test("a herdr session the office saw an agent run comes before an older SDK record of it", async (t) => {
  const { dir, db, atoms, f, world } = setup(t);
  const sessions = new SdkSessions(db, join(dir, "data/sessions"));
  f.panes.push({ id: "wA:p1", workspace: "wA", cwd: atoms, session: LEAD });
  world.state();
  const team = world.state().teams.find((x) => x.path === atoms)!;
  const lead = world.state().agents.find((a) => a.paneId === "wA:p1")!;
  world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  sessions.ended(sessions.open({ harness: "claude", sessionId: CREW, cwd: atoms, agentId: lead.id }).id);

  await world.deleteTeam(team.id);
  const l = world.finished.project(team.id)!.sessions[0]!;
  assert.deepEqual([l.backend, l.resumeToken], ["herdr", LEAD]);
});
