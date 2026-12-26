// Crew a restart cut (src/server/sdk/login-resume.ts, Moves.resumeCut, Teams.reviveCrew): started as crew_start starts them,
// in a whole office with real keepers and the fake claude (no model), since what a lead's session has from its start (its
// agent) a crew member's record gets only later. They come back at login as they ran, once per cut; one that stays down is
// its lead's to bring back or close. A restart here is a SIGKILL to the keeper and claude this test started, each verified
// by pid and start time.

import { WAIT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { KEEPER_FILES, type KeeperRecord } from "../src/keeper/protocol.ts";
import { openDatabase } from "../src/server/db.ts";
import { createOffice } from "../src/server/office.ts";
import { MIGRATIONS } from "../src/server/schema/migrations.ts";
import { locateTranscript } from "../src/server/sdk/claude-transcript.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { keeperRuntime, type Person } from "../src/server/sdk/sdk-source.ts";
import { type Processes, SdkSessions } from "../src/server/sdk/sessions.ts";
import type { CrewTree } from "../src/shared/crewtree.ts";
import { git } from "./helpers.ts";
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

function kill(k: KeeperRecord | null): void {
  const harness = k?.harness;
  if (harness && alive(harness.pid) && startOf(harness.pid) === harness.start) process.kill(-harness.pgid, "SIGKILL");
  if (k && alive(k.pid) && startOf(k.pid) === k.start) process.kill(k.pid, "SIGKILL");
}

type Office = ReturnType<typeof createOffice>;

/** One Mac: a repository, a home and the office's data, on which offices start one after another. */
async function mac(t: TestContext) {
  // Short, and the office's data in it directly, so the keeper's socket path fits.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "c")));
  const root = join(dir, "repo");
  const home = join(dir, "h");
  const data = dir;
  for (const d of [join(home, ".claude/projects"), join(home, ".codex/sessions"), join(home, ".pi/agent/sessions")]) mkdirSync(d, { recursive: true });
  git(dir, "init", "-q", "-b", "main", root);
  git(root, "commit", "-q", "--allow-empty", "-m", "init");
  const db = openDatabase(join(data, "inbox.sqlite"));
  const sessions = new SdkSessions(db, join(data, "sessions"));
  const person = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, home, rules: RULES });
  let running: Office | null = null;
  const stop = () => { running?.stop(); running = null; };
  const ids = () => (db.prepare("SELECT id FROM sdk_sessions").all() as Array<{ id: string }>).map((r) => r.id);
  t.after(() => {
    stop();
    for (const id of ids()) kill(readKeeperRecord(sessions.folder(id)));
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  /** An office on this Mac, started by its LaunchAgent (a login) or by hand. */
  const start = async (atLogin: boolean): Promise<Office> => {
    const o = createOffice({
      dir: data,
      startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
      herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" },
      piStore: join(dir, "no-pi.json"),
      claudeProjects: join(home, ".claude/projects"),
      usageRoots: { claude: join(home, ".claude/projects"), codex: join(home, ".codex/sessions"), pi: join(home, ".pi/agent/sessions"), claudeJson: join(home, ".claude.json") },
      stallWatch: false,
      log: () => {},
      launchAgent: { port: 0, startedByAgent: atLogin },
      sdkRuntime: keeperRuntime(sessions, person),
    });
    running = o;
    await o.start();
    return o;
  };
  /** The Mac goes down under the office: every keeper and claude with it. */
  const down = async () => {
    stop();
    const kept = ids().map((id) => readKeeperRecord(sessions.folder(id))).filter((k): k is KeeperRecord => !!k);
    for (const k of kept) kill(k);
    await until(() => kept.every((k) => !alive(k.pid) && !(k.harness && alive(k.harness.pid))), "the keepers and claudes to be gone", WAIT_MS);
  };
  const lead = { harness: "claude" as const, sessionId: "lead", cwd: root };
  const first = await start(true);
  first.sdkPreview.set(true);
  const tree = structuredClone(first.world.crewTree().state().tree) as CrewTree;
  first.world.crewTree().save({ ...tree, rules: tree.rules.map((r, i) => (i === 0 ? { ...r, use: { ...r.use!, backend: "sdk" as const } } : r)) });
  await first.world.createDesktopTeam(lead, { name: "Atlas" });
  /** A member as crew_start starts it, its task's turn over. */
  const member = async (o: Office, slug: string) => {
    const s = await o.world.startCrew(lead, { task: `Grind ${slug}.`, rule: "1", writes: [`${slug}*`], slug });
    const agent = o.world.state().agents.find((a) => a.paneId === s.paneId)!;
    await o.world.react();
    await until(() => o.sdk.live().find((l) => l.paneId === s.paneId)?.status === "idle", `${slug}'s first turn to end`, WAIT_MS);
    return { id: s.paneId.slice(4), slug, name: agent.name, agentId: agent.id, path: s.worktree!.path };
  };
  const latest = (agentId: string) => sessions.lastFor(agentId)!;
  const transcript = (id: string) => { const r = sessions.get(id)!; return locateTranscript(home, r.cwd, r.sessionId!)!; };
  const texts = () => (db.prepare("SELECT text FROM messages").all() as Array<{ text: string }>).map((r) => r.text);
  const toLead = () => texts().filter((x) => x.includes("Not running since the restart"));
  const notices = () => (db.prepare("SELECT m.text FROM office_notices n JOIN messages m ON m.id = n.message_id WHERE n.title = 'Sessions after a restart'").all() as Array<{ text: string }>).map((r) => r.text);
  return { dir, root, db, sessions, lead, first, start, stop, down, member, latest, transcript, toLead, notices };
}

/** herdr answers, with no agent of its own: what a lead's own asking needs. */
const herdrUp = (o: Office) => { o.herdr.available = () => true; o.herdr.live = () => []; };

test("crew cut by a restart come back at login as they ran: the same agent, team, worktree, conversation, model and effort, though the office lists no offline crew", async (t) => {
  const m = await mac(t);
  const a = await m.member(m.first, "lens");
  const b = await m.member(m.first, "mirror");
  assert.deepEqual([m.sessions.get(a.id)!.agentId, m.sessions.get(b.id)!.agentId], [a.agentId, b.agentId], "each record names its agent once the office knows it");
  const was = m.sessions.get(a.id)!;
  // b's record is one from before: its agent is found by its harness, folder and name.
  m.db.prepare("UPDATE sdk_sessions SET agent_id = NULL WHERE id = ?").run(b.id);
  await m.down();

  const o = await m.start(true);
  const shown = o.world.state().agents;
  for (const x of [a, b]) {
    const now = m.latest(x.agentId);
    assert.notEqual(now.id, x.id, `${x.slug}: a new session`);
    assert.equal(shown.find((s) => s.id === x.agentId)?.paneId, `sdk:${now.id}`, `${x.slug}: the same agent runs it`);
    assert.equal(m.sessions.get(x.id)!.state, "ended", `${x.slug}: the cut record made way`);
  }
  const now = m.latest(a.agentId);
  assert.deepEqual([now.sessionId, now.cwd, now.worktree, now.teamId, now.model, now.effort, now.cutTry], [was.sessionId, was.cwd, was.worktree, was.teamId, was.model, was.effort, null]);
  assert.deepEqual(m.toLead(), [], "nobody stayed down");
  assert.equal(m.notices().length, 1);
});

test("one a check holds back stays down after its one try: its lead is told once, no later login starts it or says it again, and its lead brings it back by name", async (t) => {
  const m = await mac(t);
  const a = await m.member(m.first, "lens");
  await m.down();
  // Another claude carried the conversation on after the cut.
  const file = m.transcript(a.id);
  const { atime, mtime } = statSync(file);
  const later = new Date(Date.now() + 10 * 60_000);
  utimesSync(file, later, later);

  let o = await m.start(true);
  assert.deepEqual([o.sdk.live().length, m.sessions.get(a.id)!.state, m.sessions.get(a.id)!.cutTry], [0, "cut", "done"]);
  assert.equal(m.toLead().length, 1);
  assert.match(m.toLead()[0]!, /went on somewhere else after it was cut\).*crew_revive NAME.*crew_finish NAME/);
  assert.equal(m.notices().length, 1);
  await assert.rejects(o.world.reviveCrew(m.lead, a.name), /was not brought back: its conversation went on somewhere else/, "by hand, the same checks, herdr or not");
  m.stop();

  utimesSync(file, atime, mtime);
  o = await m.start(true);
  assert.equal(o.sdk.live().length, 0, "nothing holds it back now, but its one try was had");
  assert.deepEqual([m.toLead().length, m.notices().length], [1, 1], "nothing said again");

  herdrUp(o);
  const conversation = m.sessions.get(a.id)!.sessionId;
  const back = await o.world.reviveCrew(m.lead, a.name);
  assert.deepEqual([back.name, back.path, back.inOffice], [a.name, a.path, true]);
  assert.deepEqual([m.latest(a.agentId).sessionId, m.latest(a.agentId).agentId], [conversation, a.agentId]);
  assert.deepEqual(o.sdk.live().map((l) => l.paneId), [`sdk:${m.latest(a.agentId).id}`]);
  await assert.rejects(o.world.reviveCrew(m.lead, a.name), (err: { code?: string }) => err.code === "already_back");

  // The next cut is a new one, with a try of its own.
  await m.down();
  o = await m.start(true);
  assert.equal(o.sdk.live().length, 1);
});

test("a start that fails leaves the member cut on its conversation, for its lead", async (t) => {
  const m = await mac(t);
  const a = await m.member(m.first, "lens");
  const conversation = m.sessions.get(a.id)!.sessionId;
  await m.down();
  m.stop();
  const o = await m.start(false);
  herdrUp(o);
  const start = o.sdk.startAgent.bind(o.sdk);
  o.sdk.startAgent = async () => { throw new Error("claude did not start"); };
  await assert.rejects(o.world.reviveCrew(m.lead, a.name), /claude did not start/);
  assert.deepEqual([m.latest(a.agentId).state, m.latest(a.agentId).sessionId, m.latest(a.agentId).cutTry], ["cut", conversation, "done"]);
  o.sdk.startAgent = start;
  await o.world.reviveCrew(m.lead, a.name);
  assert.equal(o.sdk.live().length, 1);
});

test("an office that stopped before it had tried a cut member still tries it at the next login, once", async (t) => {
  const m = await mac(t);
  const a = await m.member(m.first, "lens");
  await m.down();
  // The office that found it cut went before it tried: recovery had written the cut, and no more.
  assert.deepEqual(m.sessions.recover().away.map((x) => [x.record.id, x.record.cutTry]), [[a.id, "open"]]);
  const o = await m.start(true);
  assert.deepEqual(o.sdk.live().map((l) => l.paneId), [`sdk:${m.latest(a.agentId).id}`]);
  assert.deepEqual(m.toLead(), []);
});

test("an office started by hand starts no crew and tells their lead, and a later login leaves them down", async (t) => {
  const m = await mac(t);
  const a = await m.member(m.first, "lens");
  await m.down();
  await m.start(false);
  assert.match(m.toLead().join("\n"), /not started at login/);
  assert.deepEqual(m.notices(), []);
  m.stop();
  const o = await m.start(true);
  assert.deepEqual([o.sdk.live().length, m.sessions.get(a.id)!.state, m.toLead().length, m.notices().length], [0, "cut", 1, 0]);
});

test("crew_finish closes a cut member by its name: its worktree goes, its record ends, and no later login starts it", async (t) => {
  const m = await mac(t);
  const a = await m.member(m.first, "lens");
  const b = await m.member(m.first, "mirror");
  await m.down();
  let o = await m.start(false);
  writeFileSync(join(a.path, "left.txt"), "x");
  await assert.rejects(o.world.finishCrew(m.lead, a.name), /uncommitted change/, "what it left is still guarded");
  rmSync(join(a.path, "left.txt"));
  await o.world.finishCrew(m.lead, a.name);
  assert.ok(!existsSync(a.path));
  // b's folder went by other hands: finishing it still ends its record, with herdr down.
  rmSync(b.path, { recursive: true });
  await o.world.finishCrew(m.lead, "mirror");
  assert.deepEqual([m.sessions.get(a.id)!.state, m.sessions.get(b.id)!.state], ["ended", "ended"]);
  m.stop();
  o = await m.start(true);
  assert.deepEqual([o.sdk.live(), m.notices()], [[], []]);
});

test("a cut member stays down once someone else was started in its worktree, or its team no longer has it", async (t) => {
  const m = await mac(t);
  const a = await m.member(m.first, "lens");
  const b = await m.member(m.first, "mirror");
  await m.down();
  m.sessions.open({ harness: "claude", name: "newcomer", sessionId: "s-new", agentId: "someone", cwd: a.path, worktree: a.path, cutTry: "done" });
  m.db.prepare("DELETE FROM team_worktrees WHERE path = ?").run(b.path);
  const o = await m.start(true);
  assert.equal(o.sdk.live().length, 0);
  assert.match(m.notices()[0]!, /newcomer was started in its worktree after it/);
  assert.match(m.notices()[0]!, /repo-mirror is gone or no longer its team's/);
});

test("on a database from before the one try, every session already cut has had it, and the others are untouched", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cm-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "o.sqlite");
  const old = new DatabaseSync(file);
  for (const migrate of MIGRATIONS.slice(0, 62)) migrate(old);
  old.exec("PRAGMA user_version = 62");
  const add = old.prepare("INSERT INTO sdk_sessions (id, harness, name, seat, session_id, cwd, state, created_at, updated_at) VALUES (?, 'claude', ?, ?, ?, '/r', ?, '2026-12-22', '2026-12-22')");
  const rows = [["cut", "crew"], ["cut", "lead"], ["idle", "crew"], ["working", "crew"], ["ended", "crew"]] as const;
  rows.forEach(([state, seat], i) => add.run(`000000000000000${i}`, `n${i}`, seat, `s${i}`, state));
  old.close();
  const db = openDatabase(file);
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(dir, "sessions"));
  assert.deepEqual(rows.map((_, i) => { const r = sessions.get(`000000000000000${i}`)!; return [r.state, r.cutTry]; }), [["cut", "done"], ["cut", "done"], ["idle", null], ["working", null], ["ended", null]]);
});

test("recovery: a shutdown's exit codes are a cut, an end the office began stays an end, and a start again it did not finish is still to be tried", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cr-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDatabase(join(dir, "o.sqlite"));
  t.after(() => db.close());
  const os: Processes = { start: () => null, pgid: () => null, command: () => null, signal: () => {} };
  const sessions = new SdkSessions(db, join(dir, "sessions"), { processes: os });
  const START = "Wed Dec 16 15:00:00 2026";
  const session = (name: string, exit: Partial<NonNullable<KeeperRecord["exit"]>> | null) => {
    const r = sessions.open({ harness: "claude", name, sessionId: `s-${name}`, cwd: "/r" });
    const folder = sessions.folder(r.id);
    const k: KeeperRecord = { v: 1, keeper: "1", token: "t", pid: 300, pgid: 300, start: START, socket: join(folder, KEEPER_FILES.socket), harness: { pid: 301, pgid: 301, start: START, command: "claude" }, exit: exit && { code: null, signal: null, at: START, reason: null, lastSeq: 0, stderrTail: "", ...exit } };
    writeFileSync(join(folder, KEEPER_FILES.record), JSON.stringify(k));
    sessions.keeperStarted(r.id, k);
    sessions.setState(r.id, "idle");
    return r.id;
  };
  const codes = [129, 130, 143].map((code) => session(`c${code}`, { code }));
  const own = session("own", { code: 1 });
  const closing = session("closing", { code: 143, reason: "end" });
  sessions.ending(closing);
  const closingUnsaid = session("closing-unsaid", null);
  sessions.ending(closingUnsaid);
  const again = sessions.open({ harness: "claude", name: "again", sessionId: "s-again", cwd: "/r", cutTry: "open" }).id;
  const fresh = sessions.open({ harness: "claude", name: "fresh", sessionId: "s-fresh", cwd: "/r" }).id;

  const found = sessions.recover();
  const away = new Map(found.away.map((x) => [x.record.id, x]));
  for (const id of codes) assert.deepEqual([away.get(id)?.ownEnd, away.get(id)?.record.cutTry], [false, "open"]);
  assert.equal(away.get(own)?.ownEnd, true);
  assert.deepEqual([sessions.get(closing)!.state, sessions.get(closingUnsaid)!.state], ["ended", "ended"]);
  assert.deepEqual([away.get(again)?.record.state, away.get(again)?.record.cutTry], ["cut", "open"]);
  assert.equal(sessions.get(fresh)!.state, "ended", "a first start that never ran is still that");
});

for (const herdr of [true, false]) test(`a member whose dev server still runs is not ended by its refused finish, and one ended before a later refusal comes back in its conversation (herdr ${herdr ? "up" : "down"})`, async (t) => {
  const m = await mac(t);
  const a = await m.member(m.first, "lens");
  let o = m.first;
  const setUp = () => { if (herdr) { herdrUp(o); o.herdr.panes = async () => []; o.herdr.workspaces = async () => []; } };
  setUp();
  const serve = () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: a.path, stdio: "ignore" });
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    const end = async () => { child.kill("SIGKILL"); await exited; };
    t.after(end);
    return { pid: child.pid!, end };
  };
  const live = () => o.sdk.live().map((l) => l.paneId);
  const dev = serve();
  await assert.rejects(o.world.finishCrew(m.lead, a.name), (e: { code: string; message: string }) => e.code === "finish_running" && e.message.includes(`(pid ${dev.pid}) runs in`) && /Nothing was closed/.test(e.message));
  assert.deepEqual(live(), [`sdk:${a.id}`], "its member is still there to stop it");
  await dev.end();

  // One that starts while its session is being ended is found only after.
  const conversation = m.sessions.get(a.id)!.sessionId;
  const close = o.sdk.closePane.bind(o.sdk);
  let late: ReturnType<typeof serve> | null = null;
  o.sdk.closePane = async (handle) => { await close(handle); late ??= serve(); };
  await assert.rejects(o.world.finishCrew(m.lead, a.name), (e: { status: number; code: string; message: string }) => e.status === 409 && e.code === "finish_running"
    && e.message.includes(`(pid ${late!.pid}) still runs in`) && e.message.includes(`${a.name}'s session has ended: crew_revive ${a.name}`));
  o.sdk.closePane = close;
  assert.deepEqual([live(), m.sessions.get(a.id)!.state], [[], "cut"]);

  // No login starts it: its lead was finishing it.
  o = await m.start(true);
  setUp();
  assert.deepEqual([live(), m.toLead(), m.notices()], [[], [], []]);
  const back = await o.world.reviveCrew(m.lead, a.name);
  assert.deepEqual([back.name, back.path], [a.name, a.path]);
  assert.deepEqual([m.latest(a.agentId).sessionId, live()], [conversation, [`sdk:${m.latest(a.agentId).id}`]], "the same agent on its conversation");

  await late!.end();
  await until(() => o.sdk.live()[0]?.status === "idle", "it to be idle", WAIT_MS);
  await o.world.finishCrew(m.lead, a.name);
  assert.ok(!existsSync(a.path));
  assert.equal(m.latest(a.agentId).state, "ended", "finished for good");
  await assert.rejects(o.world.reviveCrew(m.lead, a.name), (e: { code?: string }) => e.code === "not_revived");
});
