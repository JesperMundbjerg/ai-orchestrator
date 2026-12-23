// A lead finishes a crew member (`inbox crew finish NAME [--force]`, Teams.finishCrew). A commit replayed onto the integration
// branch (rebased or cherry-picked: the same patch under another id, `git cherry`'s `-`) has landed, so the member's crew
// worktree is finished and its branch deleted, the note giving the tip to bring it back. A commit whose patch is not there
// still refuses the finish; --force finishes it anyway and keeps the branch, as `inbox pane finish --force` does.
// The member is a session the office runs (the scripted claude: no process, no model); herdr is a fake that makes worktrees
// with git.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInboxServer } from "../src/server/http.ts";
import { AgentSources } from "../src/server/agent-sources.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { World, type AgentSource } from "../src/server/world.ts";
import { agentOperations } from "../src/shared/agent-protocol.ts";
import type { CrewTree } from "../src/shared/crewtree.ts";
import { git, gitTemplate, listenMade, noPresence, tempDir } from "./helpers.ts";
import { answering, scriptedClaude } from "./scripted-claude.ts";
import { until } from "./keeper-helpers.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };

const copyRepo = gitTemplate("crew-finish", (dir) => {
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", root);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
});

async function office(t: TestContext) {
  const dir = realpathSync(tempDir(t, "crew-finish-"));
  copyRepo(dir);
  const root = join(dir, "repo");

  const herdr: AgentSource = {
    available: () => true,
    live: () => [],
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: "w9:p1" };
    },
    startAgent: async () => {},
    closePane: async () => {},
    panes: async () => [],
    workspaces: async () => [],
    closeWorkspace: async () => {},
    removeWorktree: async (repoRoot, path) => { git(repoRoot, "worktree", "remove", "--force", path); },
  };
  const claude = scriptedClaude(answering());
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(dir, "s"));
  const person: Person = { executable: "/nonexistent/claude", env: { HOME: dir, PATH: "/usr/bin:/bin" }, home: dir, rules: RULES };
  const sdk = new SdkSource(sessions, {
    runtime: { person: async () => person, connect: async () => ({ detach: () => {} }), query: claude.query },
    receiptMs: 2000,
    driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 },
    release: { releaseMs: 20, pollMs: 5 },
  });
  t.after(() => sdk.stop());
  // The guide's first rule runs in the office, and sessions in the office are on.
  const crew = new CrewTreeStore(dir, { piStore: join(dir, "none.json"), office: () => true });
  const tree = structuredClone(crew.state().tree) as CrewTree;
  crew.save({ ...tree, rules: tree.rules.map((r, i) => (i === 0 ? { ...r, use: { ...r.use!, backend: "sdk" } } : r)) });
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const world = new World(db, new AgentSources(herdr, sdk), () => inbox.state(), undefined, undefined, { decisions: inbox, crew });
  const lead = { harness: "claude" as const, sessionId: "lead", cwd: root };
  const { team } = await world.createDesktopTeam(lead, { name: "Atlas" });

  /** A member started in a crew worktree of its own, its task delivered and its turn over. */
  const member = async () => {
    const s = await world.startCrew(lead, { task: "Grind the lens.", rule: "1", writes: ["lens*"] });
    await world.react();
    await until(() => world.state().agents.find((a) => a.paneId === s.paneId)?.status === "idle", "the member to be idle");
    return { ...s, folder: s.worktree!.path, branch: s.worktree!.branch };
  };
  /** A commit in `cwd`; its id. */
  const commit = (cwd: string, file: string, text: string, message: string) => {
    writeFileSync(join(cwd, file), text);
    git(cwd, "add", file);
    git(cwd, "commit", "-qm", message);
    return git(cwd, "rev-parse", "HEAD").trim();
  };
  /** The integration branch moves on, then takes `sha` as a copy: the same patch under another id, as a rebase or cherry-pick lands it. */
  const replay = (sha: string) => {
    commit(root, "other.txt", `other ${sha}\n`, "Meanwhile on main");
    git(root, "cherry-pick", sha);
  };
  const branchTip = (branch: string) => {
    try { return git(root, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).trim(); } catch { return null; }
  };
  const ended = (handle: string) => sessions.get(handle.slice(4))!.state === "ended";
  return { dir, root, world, team, lead, inbox, member, commit, replay, branchTip, ended };
}

test("a member whose commit was replayed onto the integration branch is finished: its session ends, its worktree goes, and its branch is deleted with its tip in the note", async (t) => {
  const o = await office(t);
  const m = await o.member();
  const sha = o.commit(m.folder, "lens.txt", "ground\n", "Grind the lens");
  o.replay(sha);
  assert.equal(git(o.root, "rev-list", "--count", `main..${m.branch}`).trim(), "1", "by history its commit is not on main");
  assert.equal(git(o.root, "cherry", "main", m.branch).trim(), `- ${sha}`, "by patch it is");

  const done = await o.world.finishCrew(o.lead, m.name);
  assert.match(done.note, new RegExp(`Branch ${m.branch} is deleted: its commit is on main as a replayed copy, the same patch; its tip was ${sha.slice(0, 12)} \\(git branch ${m.branch} ${sha.slice(0, 12)} brings it back\\)`), done.note);
  assert.ok(!existsSync(m.folder), "its worktree is removed");
  assert.equal(o.branchTip(m.branch), null, "its branch is deleted");
  assert.ok(o.ended(m.paneId), "its session ended");
  assert.equal(git(o.root, "cat-file", "-t", sha).trim(), "commit", "and its tip is still there to bring back");
});

test("a commit whose patch is not on the integration branch refuses the finish, counted apart from one that was replayed; --force finishes it and keeps the branch", async (t) => {
  const o = await office(t);
  const m = await o.member();
  const copied = o.commit(m.folder, "lens.txt", "ground\n", "Grind the lens");
  o.replay(copied);
  const own = o.commit(m.folder, "lens.txt", "ground and polished\n", "Polish the lens");
  assert.equal(git(o.root, "rev-list", "--count", `main..${m.branch}`).trim(), "2");

  await assert.rejects(o.world.finishCrew(o.lead, m.name), (e: { status: number; code: string; message: string }) =>
    e.status === 409 && e.code === "finish_unlanded" && /: 1 commit not on main: land it first, or finish it anyway with --force and keep its branch/.test(e.message));
  assert.ok(existsSync(m.folder), "nothing removed");
  assert.ok(!o.ended(m.paneId), "nor its session ended");

  const done = await o.world.finishCrew(o.lead, m.name, { force: true });
  assert.match(done.note, new RegExp(`Branch ${m.branch} is kept: 1 commit is not on main yet\\.`), done.note);
  assert.ok(!existsSync(m.folder), "its worktree is removed");
  assert.equal(o.branchTip(m.branch), own, "its branch is kept, at its own commit");
  assert.ok(o.ended(m.paneId), "its session ended");
});

test("an amended commit is not a copy: a patch that differs from what landed still refuses", async (t) => {
  const o = await office(t);
  const m = await o.member();
  const sha = o.commit(m.folder, "lens.txt", "ground\n", "Grind the lens");
  o.replay(sha);
  // The member amends its commit after it was copied: the same message, another patch.
  writeFileSync(join(m.folder, "lens.txt"), "ground finer\n");
  git(m.folder, "commit", "-q", "-a", "--amend", "--no-edit");
  await assert.rejects(o.world.finishCrew(o.lead, m.name), (e: { code: string; message: string }) => e.code === "finish_unlanded" && /1 commit not on main/.test(e.message));
  assert.ok(existsSync(m.folder));
});

test("crewFinish takes force as a yes or no, and leaves it out by default", () => {
  const session = { harness: "claude", sessionId: "lead", cwd: "/repo" };
  assert.equal(agentOperations.crewFinish.request.parse({ session, member: "crew-1", force: true }).force, true);
  assert.equal(agentOperations.crewFinish.request.parse({ session, member: "crew-1" }).force, undefined);
  assert.throws(() => agentOperations.crewFinish.request.parse({ session, member: "crew-1", force: "yes" }));
});

const BIN = fileURLToPath(new URL("../bin/inbox", import.meta.url));

test("inbox crew finish NAME --force reaches the office: the worktree goes and the branch with its unlanded commit stays; without it, the refusal says so", async (t) => {
  const o = await office(t);
  const { server, port } = await listenMade((p) => createInboxServer(o.inbox, null, { port: p, staticDir: null, world: o.world })) as { server: Server; port: number };
  t.after(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));
  const env: NodeJS.ProcessEnv = { ...process.env, INBOX_URL: `http://127.0.0.1:${port}` };
  for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "HERDR_PANE_ID", "PI_SESSION_FILE", "INBOX_SESSION_ID"]) delete env[k];
  const inbox = (...args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
    execFile(process.execPath, [BIN, ...args, "--harness", "claude", "--session", o.lead.sessionId], { env, cwd: o.root }, (err, stdout, stderr) =>
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
  });
  const m = await o.member();
  const own = o.commit(m.folder, "lens.txt", "ground\n", "Grind the lens");

  const refused = await inbox("crew", "finish", m.name);
  assert.notEqual(refused.code, 0);
  assert.match(refused.out, /1 commit not on main: land it first, or finish it anyway with --force and keep its branch/, refused.out);
  assert.ok(existsSync(m.folder));

  const forced = await inbox("crew", "finish", m.name, "--force");
  assert.equal(forced.code, 0, forced.out);
  assert.match(forced.out, new RegExp(`Branch ${m.branch} is kept: 1 commit is not on main yet\\.`), forced.out);
  assert.ok(!existsSync(m.folder));
  assert.equal(o.branchTip(m.branch), own);
});
