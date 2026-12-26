// Finishing a crew worktree or a project ends a session the office runs itself in it (an SDK session, such as a crew member
// moved into the office), as it closes a herdr pane there: refused while it works, else through the session's safe close
// (its running calls finish, claude exits, its keeper goes) before the folder is removed and before its last transcript copy.
// herdr is a fake that makes and removes worktrees with git; the session is the scripted claude (no process, no model).

import { WAIT_MS } from "./patient.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentSources } from "../src/server/agent-sources.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { World, type AgentSource } from "../src/server/world.ts";
import { git, noPresence, tempDir } from "./helpers.ts";
import { replay, result, scriptedClaude, state } from "./scripted-claude.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const desktop = (cwd: string, sessionId = "lead") => ({ harness: "claude" as const, sessionId, cwd });

async function office(t: TestContext) {
  const dir = realpathSync(tempDir(t, "finish-sdk-"));
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", root);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");

  // What the office's sessions were doing when each folder was removed.
  const removedWhile: Array<{ path: string; sessions: number }> = [];
  let sdk!: SdkSource;
  let roots = 0;
  const herdrUp = { on: true };
  const herdr: AgentSource = {
    available: () => herdrUp.on,
    live: () => [],
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: `w9:p${++roots}` };
    },
    startAgent: async () => {},
    closePane: async () => {},
    panes: async () => [],
    workspaces: async () => [],
    closeWorkspace: async () => {},
    removeWorktree: async (repoRoot, path) => {
      removedWhile.push({ path, sessions: sdk.live().length });
      git(repoRoot, "worktree", "remove", "--force", path);
    },
  };

  // Each turn is held until the test lets it finish: the session is working until then.
  const claude = scriptedClaude({ onInput: (m, at) => { at.emit(state("running")); at.emit(replay(m)); } });
  const finishTurn = () => { const at = claude.latest(); at.emit(result()); at.emit(state("idle")); };
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(dir, "s"));
  const person: Person = { executable: "/nonexistent/claude", env: { HOME: dir, PATH: "/usr/bin:/bin" }, home: dir, rules: RULES };
  sdk = new SdkSource(sessions, {
    runtime: { person: async () => person, connect: async () => ({ detach: () => {} }), query: claude.query },
    receiptMs: 2000,
    driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 },
    release: { releaseMs: 20, pollMs: 5 },
  });
  t.after(() => sdk.stop());
  // Whether each session's folder was still there once its safe close had finished.
  const closedWhile: Array<{ cwd: string; folderThere: boolean }> = [];
  const close = sdk.closePane.bind(sdk);
  sdk.closePane = async (handle) => {
    const cwd = sessions.get(handle.slice(4))!.cwd;
    await close(handle);
    closedWhile.push({ cwd, folderThere: existsSync(cwd) });
  };
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const world = new World(db, new AgentSources(herdr, sdk), () => inbox.state(), undefined, undefined, { decisions: inbox });

  const { team } = await world.createDesktopTeam(desktop(root), { name: "Atlas" });
  const mate = desktop(team.path, "mate");
  world.hello(mate);
  const until = async (check: () => boolean, what: string) => {
    for (const end = Date.now() + WAIT_MS; !check(); await new Promise((r) => setTimeout(r, 5))) if (Date.now() > end) throw new Error(`timed out: ${what}`);
  };
  /** A session the office runs in `cwd`, started and idle. */
  const session = async (cwd: string, name: string) => {
    const handle = sdk.open(cwd);
    await sdk.startAgent(handle, name, "claude", []);
    return handle;
  };
  const statusOf = (handle: string) => world.state().agents.find((a) => a.paneId === handle)?.status;
  return { dir, root, team, mate, world, sdk, sessions, claude, finishTurn, removedWhile, closedWhile, until, session, statusOf, herdrUp };
}

const refuses = (code: string) => (e: { status: number; code: string }) => e.status === 409 && e.code === code;

test("finishing a crew worktree refuses while a session the office runs works in it, then ends that session before the folder goes", async (t) => {
  const o = await office(t);
  const made = await o.world.openWorktree(o.mate, "fix", { pane: false });
  const handle = await o.session(made.path, "Kepler");
  const kepler = o.world.state().agents.find((a) => a.paneId === handle)!;
  assert.equal(kepler.teamId, o.team.id, "it works in the team's crew worktree, so it is crew");

  await o.sdk.prompt(handle, "Fix the search page.", { by: "founder" });
  await o.until(() => o.statusOf(handle) === "working", "working");
  await assert.rejects(o.world.finishWorktree(o.mate, "fix"), refuses("finish_working"));
  assert.ok(existsSync(made.path), "nothing removed");
  assert.equal(o.sdk.live().length, 1, "nor ended");

  o.finishTurn();
  await o.until(() => o.statusOf(handle) === "idle", "idle");
  const done = await o.world.finishWorktree(o.mate, "fix");
  assert.ok(done.closed.some((line) => line.includes(handle)), `said what it closed: ${done.closed.join("; ")}`);
  assert.equal(o.sessions.get(handle.slice(4))!.state, "ended");
  assert.ok(o.claude.latest().inputEnded(), "through the safe close: claude's input ended");
  assert.deepEqual(o.closedWhile, [{ cwd: made.path, folderThere: true }], "the session had ended while its folder was still there");
  assert.ok(!existsSync(made.path));
});

test("finishing a project refuses while its session in the office works, then ends it before the project's worktree is removed", async (t) => {
  const o = await office(t);
  const handle = await o.session(o.team.path, "Vera");
  assert.equal(o.world.state().agents.find((a) => a.paneId === handle)!.teamId, o.team.id);

  await o.sdk.prompt(handle, "One more pass.", { by: "founder" });
  await o.until(() => o.statusOf(handle) === "working", "working");
  await assert.rejects(o.world.deleteTeam(o.team.id), (e: { status: number; message: string }) => e.status === 409 && /still working on Atlas/.test(e.message));
  assert.ok(existsSync(o.team.path));
  assert.equal(o.sdk.live().length, 1);

  o.finishTurn();
  await o.until(() => o.statusOf(handle) === "idle", "idle");
  await o.world.deleteTeam(o.team.id);
  assert.equal(o.sessions.get(handle.slice(4))!.state, "ended");
  assert.ok(o.claude.latest().inputEnded());
  assert.deepEqual(o.closedWhile, [{ cwd: o.team.path, folderThere: true }], "ended while its folder was still there");
  assert.deepEqual(o.removedWhile, [{ path: o.team.path, sessions: 0 }], "and nothing of the office's ran when herdr removed the worktree");
  assert.ok(!existsSync(o.team.path));
});

test("with herdr down, a crew worktree's session in the office is refused while it works and ended once idle, as with herdr up", async (t) => {
  const o = await office(t);
  const made = await o.world.openWorktree(o.mate, "fix", { pane: false });
  const handle = await o.session(made.path, "Kepler");
  o.herdrUp.on = false;
  await o.sdk.prompt(handle, "Fix the search page.", { by: "founder" });
  await o.until(() => o.statusOf(handle) === "working", "working");
  await assert.rejects(o.world.finishWorktree(o.mate, "fix"), refuses("finish_working"));
  assert.ok(existsSync(made.path) && o.sdk.live().length === 1);

  o.finishTurn();
  await o.until(() => o.statusOf(handle) === "idle", "idle");
  const done = await o.world.finishWorktree(o.mate, "fix");
  assert.ok(done.closed.some((line) => line.includes(handle)), done.closed.join("; "));
  assert.deepEqual(o.closedWhile, [{ cwd: made.path, folderThere: true }], "ended while its folder was still there");
  assert.ok(!existsSync(made.path));
});
