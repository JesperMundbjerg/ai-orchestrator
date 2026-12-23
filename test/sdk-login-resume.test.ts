// Founder decision 9's login resume (src/server/sdk/login-resume.ts, Moves.resumeCut): an office its LaunchAgent started
// starts again in the office the sessions a reboot or a logout cut, each on its conversation as it ran; one cut mid-turn is
// told once to carry on, one cut mid-turn again before a turn of its ended is held; the founder hears what happened. An
// office started any other way changes nothing. A reboot here is a SIGKILL to the keeper and claude this test started,
// verified by pid and start time, so no exit report is written, as a power loss leaves none.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { KEEPER_FILES, type KeeperRecord } from "../src/keeper/protocol.ts";
import { openDatabase } from "../src/server/db.ts";
import { InboxError } from "../src/server/errors.ts";
import { createOffice } from "../src/server/office.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { CARRY_ON_TEXT, type LoginResumeOptions, resumeAtLogin } from "../src/server/sdk/login-resume.ts";
import { Moves, type MoveOffice, type MoveTerminal } from "../src/server/sdk/move.ts";
import { keeperRuntime, type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { type CutAway, type Processes, type SdkSessionRecord, SdkSessions } from "../src/server/sdk/sessions.ts";
import { officeToolsFlags } from "../src/server/talkflags.ts";
import type { WorldAgent } from "../src/shared/types.ts";
import { alive, until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const SID = "6f1c2b9e-0d3a-4c51-9a7e-2b8f4d0e1a33";
const agent = (over: Partial<WorldAgent> = {}): WorldAgent => ({ id: "a1", name: "Ada", harness: "claude", role: "member", status: "offline", paneId: null, teamId: "t1", model: null, ...over }) as WorldAgent;

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null;
  } catch {
    return null;
  }
}

/** Ends what the keeper record names, only while it is verifiably that process: a reboot's end, or the test's clean-up. */
function kill(k: KeeperRecord | null): void {
  const harness = k?.harness;
  if (harness && alive(harness.pid) && startOf(harness.pid) === harness.start) process.kill(-harness.pgid, "SIGKILL");
  if (k && alive(k.pid) && startOf(k.pid) === k.start) process.kill(k.pid, "SIGKILL");
}

test("at login, a session a reboot cut starts again in the office on its conversation; cut mid-turn it is told once, and held when cut mid-turn again before a turn ended", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lr-")));
  const home = join(root, "h");
  const cwd = join(root, "w");
  mkdirSync(home);
  mkdirSync(cwd);
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  const handles: string[] = [];
  t.after(() => {
    for (const h of handles) kill(readKeeperRecord(sessions.folder(h.slice(4))));
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const person = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, home, rules: RULES });
  const office = () => new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
  const told: Array<[string, string]> = [];
  const notices: Array<{ title: string; body: string; agentIds: string[] }> = [];
  const login = async (source: SdkSource) => {
    const away = await source.start();
    const moves = new Moves({ terminal: null, office: source, agents: () => [agent()], preview: () => false });
    const done = await resumeAtLogin(away, {
      resume: (record) => moves.resumeCut(record),
      carriedOn: (id, count) => sessions.carriedOn(id, count),
      tell: (agentId, text) => void told.push([agentId, text]),
      founder: (title, body, agentIds) => void notices.push({ title, body, agentIds }),
      log: () => {},
    });
    const handle = source.live()[0]?.paneId;
    if (handle) handles.push(handle);
    return { source, away, done, handle: handle! };
  };
  const reboot = async (source: SdkSource, handle: string) => {
    const k = readKeeperRecord(sessions.folder(handle.slice(4)))!;
    source.stop();
    kill(k);
    await until(() => !alive(k.pid) && !alive(k.harness!.pid), "the keeper and claude to be gone", 10_000);
  };
  const working = async (source: SdkSource, handle: string) => {
    await until(() => source.live()[0]?.status === "idle", "the session to be free", 10_000);
    await source.prompt(handle, "slow 20000");
    await until(() => source.live()[0]?.status === "working", "the long turn", 10_000);
  };
  const argv = (handle: string) => execFileSync("ps", ["-ww", "-o", "command=", "-p", String(readKeeperRecord(sessions.folder(handle.slice(4)))!.harness!.pid)], { encoding: "utf8" });

  // Ada works in the office for its agent, mid-turn when the Mac restarts.
  const first = office();
  const h1 = first.open(cwd, { agentId: "a1", teamId: "t1" });
  handles.push(h1);
  await first.startAgent(h1, "Ada", "claude", ["--model", "claude-haiku-5-5", "--effort", "low"]);
  await first.prompt(h1, "hi", { by: "founder" });
  const sessionId = sessions.get(h1.slice(4))!.sessionId!;
  await working(first, h1);
  await reboot(first, h1);

  const second = await login(office());
  assert.deepEqual(second.away.map((a) => [a.record.id, a.was, a.ownEnd]), [[h1.slice(4), "working", false]], "cut mid-turn, by no end of its own");
  assert.deepEqual([second.done.resumed, second.done.told, second.done.held, second.done.left], [["Ada"], ["Ada"], [], []]);
  const r2 = sessions.get(second.handle.slice(4))!;
  assert.notEqual(second.handle, h1, "a new session");
  assert.deepEqual([r2.name, r2.agentId, r2.teamId, r2.cwd, r2.sessionId, r2.model, r2.effort], ["Ada", "a1", "t1", cwd, sessionId, "claude-haiku-5-5", "low"], "as it ran, on the same conversation");
  assert.match(argv(second.handle), new RegExp(`--resume[ =]${sessionId}\\b`), "claude resumes it");
  assert.equal(sessions.get(h1.slice(4))!.state, "ended", "the cut record made way");
  assert.deepEqual(told, [["a1", CARRY_ON_TEXT]], "told once, by the office, to check what its turn finished");
  assert.equal(r2.carryOns, 1);
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.title, "Sessions after a restart");
  assert.match(notices[0]!.body, /^Started again in the office, each on its conversation: Ada\.\nTold to check what its cut turn finished and carry on: Ada\.$/);
  assert.deepEqual(notices[0]!.agentIds, ["a1"]);

  // The carried-on turn runs, and the Mac restarts again before any turn of Ada's ends.
  await working(second.source, second.handle);
  await reboot(second.source, second.handle);
  const third = await login(office());
  assert.deepEqual([third.done.resumed, third.done.told, third.done.held], [["Ada"], [], ["Ada"]], "started again, but not told again");
  assert.equal(told.length, 1);
  assert.match(notices[1]!.body, /so not told again: Ada\. Its conversation is open in the office; a message to it carries on\./);
  assert.equal(sessions.get(third.handle.slice(4))!.carryOns, 1, "the count goes with it");

  // A turn of its ends: the count clears, so a later cut mid-turn is told again.
  await until(() => third.source.live()[0]?.status === "idle", "the session to be free", 10_000);
  await third.source.prompt(third.handle, "again");
  await until(() => sessions.get(third.handle.slice(4))!.carryOns === 0, "the turn to end and the count to clear", 10_000);
  const last = readKeeperRecord(sessions.folder(third.handle.slice(4)))!;
  await third.source.closePane(third.handle);
  // Nothing of the test's outlives it: the last keeper and claude gone, and their office stopped.
  await until(() => !alive(last.pid) && !alive(last.harness!.pid), "the last keeper and claude to exit", 10_000);
  third.source.stop();
});

const record = (over: Partial<SdkSessionRecord> = {}): SdkSessionRecord => ({
  id: "0000000000000001", harness: "claude", name: "Ada", seat: "crew", sessionId: SID, agentId: "a1", teamId: "t1", cwd: "/w", worktree: null,
  model: "claude-haiku-5-5", effort: "low", keeperPid: 100, keeperStart: null, harnessPid: 101, harnessPgid: 101, harnessStart: null,
  state: "cut", error: null, createdAt: "", updatedAt: "", endedAt: null, hooks: null, carryOns: 0, cutTry: "open", usageStop: null, ...over,
});

test("at login: one whose harness exited by itself stays cut, an idle one starts without a word, one that cannot start is named with why, and nothing cut says nothing", async () => {
  const calls: string[] = [];
  const notices: Array<{ title: string; body: string; agentIds: string[] }> = [];
  const o: LoginResumeOptions = {
    resume: async (r) => {
      calls.push(`resume ${r.name}`);
      if (r.name === "Cy") throw new InboxError(409, "claude has no record of Cy's conversation");
      return `sdk:${r.id.replace(/^0/, "f")}`;
    },
    carriedOn: (id, count) => void calls.push(`count ${id} ${count}`),
    tell: (agentId) => void calls.push(`tell ${agentId}`),
    founder: (title, body, agentIds) => void notices.push({ title, body, agentIds }),
    log: () => {},
  };
  const away: CutAway[] = [
    { record: record(), was: "idle", ownEnd: false },
    { record: record({ id: "0000000000000002", name: "Bob", agentId: "a2", carryOns: 1 }), was: "idle", ownEnd: false },
    { record: record({ id: "0000000000000003", name: "Cy", agentId: "a3" }), was: "working", ownEnd: false },
    { record: record({ id: "0000000000000004", name: "Dee", agentId: "a4" }), was: "working", ownEnd: true },
    { record: record({ id: "0000000000000005", name: "Eve", agentId: "a5" }), was: "needs-you", ownEnd: false },
  ];
  const done = await resumeAtLogin(away, o);
  assert.deepEqual(calls, [
    "resume Ada",
    "resume Bob", "count f000000000000002 1",
    "resume Cy",
    "resume Eve", "count f000000000000005 1", "tell a5",
  ], "Dee is never started; Bob's standing count goes with it; Eve, waiting on the founder when cut, is told");
  assert.deepEqual(done, { resumed: ["Ada", "Bob", "Eve"], told: ["Eve"], held: [], left: [{ name: "Cy", why: "claude has no record of Cy's conversation" }], ownEnd: ["Dee"] });
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.body, [
    "Started again in the office, each on its conversation: Ada, Bob, Eve.",
    "Told to check what its cut turn finished and carry on: Eve.",
    "Not started again: Cy (claude has no record of Cy's conversation).",
    "Left as it was, since its harness had exited by itself: Dee.",
  ].join("\n"));
  assert.deepEqual(notices[0]!.agentIds, ["a1", "a2", "a3", "a4", "a5"]);

  await resumeAtLogin([], o);
  assert.equal(notices.length, 1, "nothing cut: no notice");
});

test("a cut session starts again as it ran, composed now: a Claude crew member with its talk, a lead with its brief, Pi with its model and level; refused with why, before anything opens", async () => {
  const opened: Array<{ cwd: string; place: unknown }> = [];
  const started: Array<{ handle: string; name: string; harness: string; args: string[] }> = [];
  const closed: string[] = [];
  const behaviour = { recorded: true, startFails: false };
  const office: MoveOffice = {
    open: (cwd, place) => (opened.push({ cwd, place }), `sdk:000000000000000${opened.length}`),
    recorded: async () => behaviour.recorded,
    startAgent: async (handle, name, harness, args) => {
      if (behaviour.startFails) throw new Error("claude did not start");
      started.push({ handle, name, harness, args });
    },
    closePane: async (handle) => void closed.push(handle),
    released: async () => true,
    session: () => null,
  };
  let agents = [agent(), agent({ id: "l1", name: "Lea", role: "lead" }), agent({ id: "p1", name: "Pia", harness: "pi" })];
  const held = new Set<string>();
  const moves = new Moves({ terminal: null, office, agents: () => agents, preview: () => false, held: () => held, talk: () => 2, brief: (id) => (id === "l1" ? "Lead brief." : null) });

  assert.equal(await moves.resumeCut(record()), "sdk:0000000000000001");
  assert.deepEqual(opened.at(-1), { cwd: "/w", place: { sessionId: SID, agentId: "a1", teamId: "t1" } });
  assert.deepEqual(started.at(-1)!.args.slice(0, 4), ["--model", "claude-haiku-5-5", "--effort", "low"]);
  assert.ok(officeToolsFlags().every((f) => started.at(-1)!.args.includes(f)), "on talk v2, the office's tools");

  await moves.resumeCut(record({ name: "Lea", agentId: "l1", seat: "lead" }));
  assert.deepEqual((opened.at(-1)!.place as { seat?: string }).seat, "lead", "in its lead seat");
  assert.ok(started.at(-1)!.args.join(" ").includes("Lead brief."), "its brief, composed now");

  await moves.resumeCut(record({ name: "Pia", agentId: "p1", harness: "pi", sessionId: "/data/sessions/pi/x.jsonl", model: "openai-codex/gpt-6-astra", effort: "high" }));
  assert.deepEqual(opened.at(-1)!.place, { sessionId: "/data/sessions/pi/x.jsonl", agentId: "p1", teamId: "t1", harness: "pi" });
  assert.deepEqual(started.at(-1), { handle: "sdk:0000000000000003", name: "Pia", harness: "pi", args: ["--model", "openai-codex/gpt-6-astra:high", "--inbox-talk", "2"] });

  const refused = async (r: SdkSessionRecord, why: RegExp) => {
    const before = opened.length;
    await assert.rejects(moves.resumeCut(r), (err: InboxError) => err.status === 409 && why.test(err.message));
    assert.equal(opened.length, before, `nothing opened: ${why}`);
  };
  await refused(record({ agentId: "gone" }), /no longer knows Ada as an agent/);
  await refused(record({ agentId: null }), /no longer knows Ada/);
  await refused(record({ sessionId: null }), /kept no conversation of Ada's to start again/);
  agents = [agent({ paneId: "p-ada" }), ...agents.slice(1)];
  await refused(record(), /Ada runs already \(in a terminal\)/);
  agents = [agent(), ...agents.slice(1)];
  held.add("a1");
  await refused(record(), /being switched/);
  held.clear();
  behaviour.recorded = false;
  await refused(record(), /claude has no record of Ada's conversation/);
  behaviour.recorded = true;

  // A crew member the office lists no more, by its record; its crew worktree, and whoever else has its conversation or folder.
  const tree = { worktree: "/w", agentId: "k1", name: "Kit" };
  let heldBack: string | null = null;
  const herdr = { up: true, sessions: [] as string[] };
  let team: string | null = "t1";
  let there = true;
  const terminal = { available: () => herdr.up, live: () => herdr.sessions.map((sessionId) => ({ sessionId })) } as unknown as MoveTerminal;
  let runs: "runs" | "no" | { unsure: string } = { unsure: "a claude (pid 7) runs in its checkout" };
  const crew = new Moves({ runs: async () => runs, terminal, office: { ...office, heldBack: async () => heldBack }, agents: () => agents, preview: () => false, known: (id) => (id === "k1" ? { id, name: "Kit", role: "member", teamId: team } : null), crewWorktree: () => there });
  assert.match(await crew.resumeCut(record(tree), { byHand: true }), /^sdk:/);
  assert.deepEqual(opened.at(-1), { cwd: "/w", place: { sessionId: SID, agentId: "k1", teamId: "t1", worktree: "/w" } }, "in its crew worktree");
  const no = async (why: RegExp, how: { byHand?: boolean } = {}) => {
    const before = opened.length;
    await assert.rejects(crew.resumeCut(record(tree), how), (err: InboxError) => err.status === 409 && why.test(err.message));
    assert.equal(opened.length, before, `nothing opened: ${why}`);
  };
  herdr.sessions = [SID];
  await no(/Kit's conversation runs in a terminal/);
  herdr.sessions = [];
  herdr.up = false;
  await no(/herdr is not answering, and the office cannot tell .*Kit's conversation \(a claude \(pid 7\)/, { byHand: true });
  runs = "runs";
  await no(/Kit's conversation runs in a terminal/, { byHand: true });
  runs = "no";
  assert.match(await crew.resumeCut(record(tree), { byHand: true }), /^sdk:/, "herdr is silent, but the Mac's processes say nobody has it");
  await assert.rejects(crew.resumeCut(record({ ...tree, harness: "pi", sessionId: "/data/x.jsonl" }), { byHand: true }), /herdr is not answering.*only Claude's/, "a Pi conversation cannot be found that way");
  assert.match(await crew.resumeCut(record(tree)), /^sdk:/, "at login herdr may not be up yet");
  heldBack = "its conversation went on somewhere else after it was cut";
  await no(/went on somewhere else/);
  heldBack = null;
  team = null;
  await no(/Kit is on no team any more/);
  team = "t1";
  there = false;
  await no(/its worktree w is gone or no longer its team's/);
  there = true;
  agents = [...agents, agent({ id: "n1", name: "Nia", status: "idle", paneId: "p-nia", cwd: "/w/src" })];
  await no(/Nia works in its worktree w now/);

  behaviour.startFails = true;
  await assert.rejects(moves.resumeCut(record()), /claude did not start/);
  assert.deepEqual(closed, [`sdk:000000000000000${opened.length}`], "the record it opened is closed");
});

test("recovery says what each cut session was doing and whether its harness ended by itself; only the end of a turn clears the carry-on count", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lc-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDatabase(join(dir, "o.sqlite"));
  t.after(() => db.close());
  const os: Processes = { start: () => null, pgid: () => null, command: () => null, signal: () => {} };
  const sessions = new SdkSessions(db, join(dir, "sessions"), { processes: os });
  const START = "Wed Dec 16 15:00:00 2026";
  const keeper = (id: string, exit: KeeperRecord["exit"]) => {
    const folder = sessions.folder(id);
    mkdirSync(folder, { recursive: true });
    const k: KeeperRecord = { v: 1, keeper: "1", token: "t", pid: 300, pgid: 300, start: START, socket: join(folder, KEEPER_FILES.socket), harness: { pid: 301, pgid: 301, start: START, command: "claude" }, exit };
    writeFileSync(join(folder, KEEPER_FILES.record), JSON.stringify(k));
  };
  const exit = (over: Partial<NonNullable<KeeperRecord["exit"]>>) => ({ code: null, signal: null, at: START, reason: null, lastSeq: 0, stderrTail: "", ...over });
  const lost = sessions.open({ harness: "claude", sessionId: "s-lost", cwd: "/r" });
  keeper(lost.id, null);
  sessions.setState(lost.id, "working");
  const signalled = sessions.open({ harness: "claude", sessionId: "s-signal", cwd: "/r" });
  keeper(signalled.id, exit({ signal: "SIGTERM" }));
  sessions.setState(signalled.id, "idle");
  const told = sessions.open({ harness: "claude", sessionId: "s-told", cwd: "/r" });
  keeper(told.id, exit({ code: 143, reason: "signal" }));
  sessions.setState(told.id, "needs-you");
  const own = sessions.open({ harness: "claude", sessionId: "s-own", cwd: "/r" });
  keeper(own.id, exit({ code: 1 }));
  sessions.setState(own.id, "working");

  const found = sessions.recover();
  const byId = new Map(found.away.map((a) => [a.record.id, [a.was, a.ownEnd]]));
  assert.deepEqual(byId.get(lost.id), ["working", false], "no exit report: a power loss or a kill");
  assert.deepEqual(byId.get(signalled.id), ["idle", false], "its harness signalled");
  assert.deepEqual(byId.get(told.id), ["needs-you", false], "its keeper signalled");
  assert.deepEqual(byId.get(own.id), ["working", true], "its harness exited with a code of its own");
  assert.deepEqual(found.away.map((a) => a.record.state), ["cut", "cut", "cut", "cut"]);

  const next = sessions.open({ harness: "claude", sessionId: "s-next", cwd: "/r" });
  sessions.carriedOn(next.id, 1);
  sessions.setState(next.id, "idle");
  assert.equal(sessions.get(next.id)!.carryOns, 1, "a start's first idle is no end of a turn");
  sessions.setState(next.id, "working");
  assert.equal(sessions.get(next.id)!.carryOns, 1, "nor is a turn's start");
  sessions.setState(next.id, "idle");
  assert.equal(sessions.get(next.id)!.carryOns, 0, "a turn that ends clears it");
  sessions.carriedOn(next.id, 1);
  sessions.setState(next.id, "needs-you");
  sessions.setState(next.id, "idle");
  assert.equal(sessions.get(next.id)!.carryOns, 0, "so does one that waited on the founder");
});

/**
 * An office in a scratch folder with herdr disabled and every integration off (as office.test.ts builds it). `stop` stops
 * it once, here or when the test ends, so a test can stop each office once it has checked it.
 */
function officeAt(t: TestContext, startedByAgent: boolean | null) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lo-")));
  const home = join(dir, "home");
  for (const d of [".claude/projects", ".codex/sessions", ".pi/agent/sessions"]) mkdirSync(join(home, d), { recursive: true });
  // A session the office ran for an agent it no longer knows, cut while the office was away: what a login would find.
  const seed = openDatabase(join(dir, "inbox.sqlite"));
  const seeded = new SdkSessions(seed, join(dir, "sessions"));
  const cut = seeded.open({ harness: "claude", name: "Ada", sessionId: SID, agentId: "gone", cwd: dir });
  seeded.keeperStarted(cut.id, { pid: 2 ** 22 + 7, start: "Wed Dec 16 15:00:00 2026", harness: { pid: 2 ** 22 + 8, pgid: 2 ** 22 + 8, start: "Wed Dec 16 15:00:00 2026", command: "claude" } });
  seeded.setState(cut.id, "working");
  seed.close();
  const o = createOffice({
    dir,
    startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
    herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" },
    piStore: join(dir, "no-pi.json"),
    claudeProjects: join(home, ".claude/projects"),
    usageRoots: { claude: join(home, ".claude/projects"), codex: join(home, ".codex/sessions"), pi: join(home, ".pi/agent/sessions"), claudeJson: join(home, ".claude.json") },
    stallWatch: false,
    log: () => {},
    ...(startedByAgent === null ? {} : { launchAgent: { port: 0, startedByAgent } }),
  });
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    o.stop();
  };
  t.after(() => {
    stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { o, cut, stop };
}

const founderNotices = (db: { prepare(sql: string): { all(): unknown[] } }) =>
  (db.prepare("SELECT n.title, m.text FROM office_notices n JOIN messages m ON m.id = n.message_id").all() as Array<{ title: string; text: string }>).map((r) => ({ title: r.title, text: r.text }));

test("only an office its LaunchAgent started starts again what a reboot cut; any other leaves it cut and says nothing", async (t) => {
  // Each office's start is waited for (recovery, a login's resume, the switches resumed) before it is read and stopped,
  // so nothing it started still runs once its database is closed.
  for (const startedByAgent of [null, false]) {
    const { o, cut, stop } = officeAt(t, startedByAgent);
    await o.start();
    assert.equal(o.sdk.live().length, 0);
    assert.equal((o.db.prepare("SELECT state FROM sdk_sessions WHERE id = ?").get(cut.id) as { state: string }).state, "cut", "recovered as cut");
    assert.deepEqual(founderNotices(o.db), [], `started ${startedByAgent === null ? "with no LaunchAgent config" : "by hand"}: nothing said`);
    stop();
  }
  const { o, cut, stop } = officeAt(t, true);
  await o.start();
  assert.deepEqual(founderNotices(o.db), [{ title: "Sessions after a restart", text: "Not started again: Ada (the office no longer knows Ada as an agent)." }]);
  assert.equal((o.db.prepare("SELECT state FROM sdk_sessions WHERE id = ?").get(cut.id) as { state: string }).state, "cut", "left as it was");
  stop();
});
