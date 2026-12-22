// The office restarts while a session it runs is alive behind its keeper: it reattaches to that session whatever happened to
// the harness's executable meanwhile (Homebrew reinstalling claude, an update replacing it), since a reattach joins the claude
// the keeper runs and spawns nothing. A session cut because a reattach failed all the same, its keeper verifiably alive, is
// never resumed into a second claude: the next start reattaches it. Through a real keeper and the real SDK, with the fake
// claude (no model); only the processes each test started are stopped, by the pid and start time they recorded.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import { openDatabase } from "../src/server/db.ts";
import { type HarnessFinders, keeperRuntime, localPerson, type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { alive, until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
/** No claude or pi to be found: what the office sees while Homebrew reinstalls Claude Code. */
const NOTHING_INSTALLED: HarnessFinders = { claude: async () => null, pi: async () => null };
type PersonFn = (cwd: string, harness?: "claude" | "pi", how?: "start" | "attach") => Promise<Person>;

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null;
  } catch {
    return null;
  }
}

/** A session started by one office through a real keeper, idle after its first turn; the office then goes, leaving it running. */
async function running(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kr-")));
  const home = join(root, "h");
  const cwd = join(root, "w");
  mkdirSync(home);
  mkdirSync(cwd);
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  const handles: string[] = [];
  t.after(() => {
    for (const h of handles) {
      const k = readKeeperRecord(sessions.folder(h.slice(4)));
      const harness = k?.harness;
      if (harness && alive(harness.pid) && harness.start === startOf(harness.pid)) process.kill(-harness.pgid, "SIGKILL");
      if (k && alive(k.pid) && k.start === startOf(k.pid)) process.kill(k.pid, "SIGKILL");
    }
    db.close();
    // The keeper just killed may still be writing its last file here.
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const env = { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: join(root, "claude.log") };
  const installed = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env, home, rules: RULES });
  const office = (person: PersonFn) => new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });

  const first = office(installed);
  const handle = first.open(cwd);
  handles.push(handle);
  await first.startAgent(handle, "Rawiri", "claude", ["--model", "claude-haiku-5-5"]);
  await first.prompt(handle, "hi", { by: "founder" });
  await until(() => first.live()[0]?.status === "idle", "the first turn to end");
  const keeper = readKeeperRecord(sessions.folder(handle.slice(4)))!;
  first.stop();
  /** The office's own person lookup, run against this test's HOME with nothing installed. */
  const reinstalling: PersonFn = (at, harness, how) => localPerson(env, at, harness, how, NOTHING_INSTALLED);
  return { cwd, sessions, handle, keeper, office, installed, reinstalling };
}

test("an office restarted while claude cannot be found reattaches the session its keeper runs: the same claude, under the same handle and name, taking the next prompt", async (t) => {
  const r = await running(t);
  const second = r.office(r.reinstalling);
  await second.start();
  assert.deepEqual(second.live().map((l) => [l.paneId, l.name, l.status]), [[r.handle, "Rawiri", "idle"]], "reattached, not cut");
  const now = readKeeperRecord(r.sessions.folder(r.handle.slice(4)))!;
  assert.deepEqual([now.pid, now.harness?.pid], [r.keeper.pid, r.keeper.harness?.pid], "the same keeper and the same claude");

  await second.prompt(r.handle, "again", { by: "founder" });
  await until(() => second.live()[0]?.status === "idle", "the second turn to end");
  assert.notEqual(r.sessions.get(r.handle.slice(4))!.state, "cut");
  second.stop();
});

test("with claude not to be found, a start is still refused before anything is spawned, while a reattach goes on", async (t) => {
  const r = await running(t);
  await assert.rejects(localPerson({ HOME: "/nonexistent" }, r.cwd, "claude", "start", NOTHING_INSTALLED), (e: Error) =>
    e instanceof AgentStartingError && /no claude is installed for this person/.test(e.message));
  await assert.rejects(localPerson({ HOME: "/nonexistent" }, r.cwd, "pi", "start", NOTHING_INSTALLED), /no pi is installed for this person/);
  const attach = await localPerson({ HOME: "/nonexistent" }, r.cwd, "claude", "attach", NOTHING_INSTALLED);
  assert.equal(attach.home, "/nonexistent", "the person's HOME, for its transcripts");

  const second = r.office(r.reinstalling);
  await second.start();
  const fresh = second.open(r.cwd);
  await assert.rejects(second.startAgent(fresh, "Ada", "claude", []), /no claude is installed for this person/);
  assert.equal(r.sessions.get(fresh.slice(4))!.state, "ended", "the start that found no claude ran nothing");
  assert.deepEqual(second.live().map((l) => l.paneId), [r.handle], "the reattached session runs on");
  second.stop();
});

test("a session cut because its reattach failed, its keeper still running, is never resumed into a second claude: the next start reattaches it", async (t) => {
  const r = await running(t);
  // An office whose reattach fails for a reason of its own: the session is cut, its keeper and claude left running.
  const failing = r.office(async (_cwd, _harness, how) => {
    if (how === "attach") throw new AgentStartingError("the person's settings could not be read");
    return r.installed();
  });
  await failing.start();
  assert.deepEqual(failing.live(), [], "not reattached");
  const record = r.sessions.get(r.handle.slice(4))!;
  assert.equal(record.state, "cut");
  assert.ok(alive(r.keeper.pid) && alive(r.keeper.harness!.pid), "its keeper and claude still run");

  // Resuming its conversation as a new session would start a second claude on it: refused while the first runs.
  assert.throws(() => failing.open(r.cwd, { sessionId: record.sessionId! }), (e: Error & { code?: string }) => e.code === "session_running");
  assert.equal(r.sessions.live().length, 1, "nothing new was opened");
  failing.stop();

  const third = r.office(r.reinstalling);
  await third.start();
  assert.deepEqual(third.live().map((l) => [l.paneId, l.name, l.status]), [[r.handle, "Rawiri", "idle"]], "reattached at the next start");
  const now = readKeeperRecord(r.sessions.folder(r.handle.slice(4)))!;
  assert.deepEqual([now.pid, now.harness?.pid], [r.keeper.pid, r.keeper.harness?.pid], "the one claude it had");
  await third.prompt(r.handle, "still there?", { by: "founder" });
  await until(() => third.live()[0]?.status === "idle", "a turn on the reattached session");
  assert.notEqual(r.sessions.get(r.handle.slice(4))!.state, "cut");
  third.stop();
});
