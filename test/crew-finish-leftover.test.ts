// A lead finishes a crew worktree (`inbox crew finish`, `inbox pane finish`) in which a session of the office's own still runs
// though the office no longer runs it: cut when a reattach failed at a restart, its keeper and claude left running. The
// office ends that session itself, by its record (its keeper verified by pid, start time and folder), ends the record, and
// removes the worktree; it never calls the claude something it did not start. Through a real keeper and the real SDK with
// the fake claude (no model); herdr is a fake that makes worktrees with git. Only what each test started is stopped, by the
// pid and start time it recorded.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AgentSources } from "../src/server/agent-sources.ts";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { keeperRuntime, type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { World, type AgentSource } from "../src/server/world.ts";
import { git, noPresence } from "./helpers.ts";
import { alive, until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null;
  } catch {
    return null;
  }
}

/** An office whose session in a crew worktree was cut by a failed reattach: its keeper and claude still run there. */
async function leftover(t: TestContext, herdrUp = true) {
  // Short, so the keeper's socket path fits.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kl-")));
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", root);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const home = join(dir, "h");
  mkdirSync(home);

  const herdr: AgentSource = {
    available: () => herdrUp,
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
  const db = openDatabase(join(dir, "o.sqlite"));
  const sessions = new SdkSessions(db, join(dir, "s"));
  const reattach = { fails: false };
  const env = { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: join(dir, "claude.log") };
  const person = async (_cwd: string, _harness?: string, how?: "start" | "attach"): Promise<Person> => {
    if (how === "attach" && reattach.fails) throw new AgentStartingError("no claude is installed for this person: install Claude Code and sign in, then start the session again");
    return { executable: FAKE_CLAUDE, env, home, rules: RULES };
  };
  const sdk = new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
  const handles: string[] = [];
  t.after(() => {
    sdk.stop();
    for (const h of handles) {
      const k = readKeeperRecord(sessions.folder(h.slice(4)));
      const harness = k?.harness;
      if (harness && alive(harness.pid) && harness.start === startOf(harness.pid)) process.kill(-harness.pgid, "SIGKILL");
      if (k && alive(k.pid) && k.start === startOf(k.pid)) process.kill(k.pid, "SIGKILL");
    }
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const world = new World(db, new AgentSources(herdr, sdk), () => inbox.state(), undefined, undefined, { decisions: inbox });
  const lead = { harness: "claude" as const, sessionId: "lead", cwd: root };
  await world.createDesktopTeam(lead, { name: "Atlas" });
  const made = await world.openWorktree(lead, "decide-cards", { pane: false });

  const handle = sdk.open(made.path);
  handles.push(handle);
  await sdk.startAgent(handle, "Rawiri", "claude", ["--model", "claude-haiku-5-5"]);
  await sdk.prompt(handle, "hi", { by: "founder" });
  await until(() => sdk.live()[0]?.status === "idle", "the first turn to end");
  const keeper = readKeeperRecord(sessions.folder(handle.slice(4)))!;

  // The office restarts while claude cannot be found, and its reattach fails: the session is cut, still running.
  sdk.stop();
  reattach.fails = true;
  await sdk.start();
  assert.equal(sessions.get(handle.slice(4))!.state, "cut");
  assert.deepEqual(sdk.live(), [], "the office no longer runs it");
  assert.ok(alive(keeper.pid) && alive(keeper.harness!.pid), "its keeper and claude still run in the worktree");
  return { root, world, lead, made, sessions, handle, keeper };
}

test("finishing a crew worktree ends the session a failed reattach left running there, by its record, then removes the worktree and its branch", async (t) => {
  const o = await leftover(t);
  const done = await o.world.finishCrew(o.lead, "decide-cards");
  assert.match(done.note, /^repo-decide-cards is finished: .*repo-decide-cards is removed\./, done.note);
  assert.match(done.note, new RegExp(`Ended in the office: Rawiri's session, which the office no longer ran though its keeper and claude still did \\(${o.handle}\\)\\.`), done.note);
  assert.ok(done.closed.some((line) => line.includes(o.handle)), done.closed.join("; "));
  assert.ok(!alive(o.keeper.pid) && !alive(o.keeper.harness!.pid), "its keeper and claude are gone");
  const record = o.sessions.get(o.handle.slice(4))!;
  assert.deepEqual([record.state, record.error], ["ended", "its crew worktree was finished"]);
  assert.ok(!existsSync(o.made.path), "the worktree is removed");
  assert.throws(() => git(o.root, "rev-parse", "--verify", "--quiet", `refs/heads/${o.made.branch}`), "its branch, with nothing unlanded, is deleted");
});

test("with herdr down, the same leftover session is ended by its record and the worktree removed", async (t) => {
  const o = await leftover(t, false);
  const done = await o.world.finishWorktree(o.lead, "decide-cards");
  assert.match(done.note, /Ended in the office: Rawiri's session/, done.note);
  assert.ok(!alive(o.keeper.pid) && !alive(o.keeper.harness!.pid));
  assert.equal(o.sessions.get(o.handle.slice(4))!.state, "ended");
  assert.ok(!existsSync(o.made.path));
});
