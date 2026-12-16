import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { MIGRATIONS } from "../src/server/schema/migrations.ts";
import { SdkSessions, osProcesses, type Processes } from "../src/server/sdk/sessions.ts";
import { KEEPER_FILES, type KeeperRecord } from "../src/keeper/protocol.ts";
import { Conn, alive, gone, inLine, startKeeper } from "./keeper-helpers.ts";

// The SDK backend's session records: written before anything is spawned, read back after a restart, and the only way the
// office finds what to end. Nothing is signalled unless it is verifiably the process recorded.

function folderFor(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ss-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, sessions: join(dir, "sessions"), db: join(dir, "office.sqlite") };
}

/** A pretend OS: the processes it has, and every signal asked of it. */
function fakeOs(procs: Record<number, { start: string; pgid: number; command: string }>) {
  const signals: Array<[number, string]> = [];
  const os: Processes = {
    start: (pid) => procs[pid]?.start ?? null,
    pgid: (pid) => procs[pid]?.pgid ?? null,
    command: (pid) => procs[pid]?.command ?? null,
    signal: (target, sig) => void signals.push([target, sig]),
  };
  return { os, signals, procs };
}

function keeperJson(folder: string, k: Partial<KeeperRecord> & Pick<KeeperRecord, "pid" | "start">): void {
  mkdirSync(folder, { recursive: true });
  const full: KeeperRecord = { v: 1, keeper: "1", token: "t", pgid: k.pid, socket: join(folder, KEEPER_FILES.socket), harness: null, exit: null, ...k };
  writeFileSync(join(folder, KEEPER_FILES.record), JSON.stringify(full));
}

const START = "Wed Dec 16 15:00:00 2026";
const LATER = "Wed Dec 16 15:30:00 2026";

test("a record is written before anything is spawned, in a private folder, and a restart reads it back", (t) => {
  const f = folderFor(t);
  const db = openDatabase(f.db);
  assert.equal(Number(db.prepare("PRAGMA user_version").get()!.user_version), MIGRATIONS.length);
  const sessions = new SdkSessions(db, f.sessions);
  const r = sessions.open({ harness: "claude", sessionId: "raw-claude-id", agentId: "a1", teamId: "t1", cwd: "/repo-crew", worktree: "/repo-crew", model: "claude-haiku-5-5", effort: "low" });
  assert.equal(r.state, "starting");
  assert.match(r.id, /^[0-9a-f]{16}$/);
  assert.notEqual(r.id, r.sessionId, "the handle is the office's own id, never the harness's");
  assert.equal(statSync(sessions.folder(r.id)).mode & 0o777, 0o700);

  sessions.keeperStarted(r.id, { pid: 4242, start: START, harness: { pid: 4243, pgid: 4243, start: START, command: "claude" } });
  sessions.setState(r.id, "working");
  db.close();

  const again = new SdkSessions(openDatabase(f.db), f.sessions);
  const [back] = again.live();
  assert.deepEqual([back?.id, back?.state, back?.sessionId, back?.keeperPid, back?.harnessPgid, back?.model], [r.id, "working", "raw-claude-id", 4242, 4243, "claude-haiku-5-5"]);
  again.ended(r.id);
  assert.equal(again.live().length, 0);
  assert.equal(again.get(r.id)?.state, "ended", "an ended record stays, for resume and revive");
});

test("one live record per harness session: two processes on one conversation would corrupt it", (t) => {
  const f = folderFor(t);
  const sessions = new SdkSessions(openDatabase(f.db), f.sessions);
  const first = sessions.open({ harness: "claude", sessionId: "same", cwd: "/r" });
  assert.throws(() => sessions.open({ harness: "claude", sessionId: "same", cwd: "/r" }), /UNIQUE/);
  sessions.ended(first.id);
  assert.equal(sessions.open({ harness: "claude", sessionId: "same", cwd: "/r" }).state, "starting", "resumed after it ended");
});

test("on start: a running keeper is kept for reattach, a harness that lost its keeper is ended and cut, one that never started is ended", (t) => {
  const f = folderFor(t);
  const db = openDatabase(f.db);
  const { os, signals, procs } = fakeOs({});
  const sessions = new SdkSessions(db, f.sessions, { processes: os });

  const running = sessions.open({ harness: "claude", sessionId: "s-running", cwd: "/r" });
  procs[100] = { start: START, pgid: 100, command: `node keeper.ts --dir ${sessions.folder(running.id)}` };
  procs[101] = { start: START, pgid: 101, command: "claude" };
  keeperJson(sessions.folder(running.id), { pid: 100, start: START, harness: { pid: 101, pgid: 101, start: START, command: "claude" } });

  const lost = sessions.open({ harness: "claude", sessionId: "s-lost", cwd: "/r" });
  procs[201] = { start: START, pgid: 201, command: "claude" }; // its keeper (200) is gone
  keeperJson(sessions.folder(lost.id), { pid: 200, start: START, harness: { pid: 201, pgid: 201, start: START, command: "claude" } });

  const exited = sessions.open({ harness: "claude", sessionId: "s-exited", cwd: "/r" });
  keeperJson(sessions.folder(exited.id), { pid: 300, start: START, harness: { pid: 301, pgid: 301, start: START, command: "claude" }, exit: { code: 1, signal: null, at: START, reason: null, lastSeq: 9, stderrTail: "" } });

  const never = sessions.open({ harness: "claude", sessionId: "s-never", cwd: "/r" });

  const found = sessions.recover();
  assert.deepEqual(found.running.map((r) => r.id), [running.id]);
  assert.equal(found.running[0]!.keeperPid, 100, "what keeper.json says is recorded");
  const byId = (a: string[], b: string[]) => a[0]!.localeCompare(b[0]!);
  assert.deepEqual(found.cut.map((r) => [r.id, r.state!]).sort(byId), [[lost.id, "cut"], [exited.id, "cut"]].sort(byId));
  assert.match(sessions.get(exited.id)!.error!, /exit 1/);
  assert.deepEqual(found.ended.map((r) => [r.id, r.error]), [[never.id, "never started"]]);
  assert.deepEqual(signals, [[-201, "SIGTERM"]], "only the harness that lost its keeper, by its verified group");
  assert.deepEqual(found.orphans, []);
});

test("a keeper folder with no live record is an orphan, ended by its own keeper.json", (t) => {
  const f = folderFor(t);
  const { os, signals, procs } = fakeOs({});
  const sessions = new SdkSessions(openDatabase(f.db), f.sessions, { processes: os });
  const orphan = join(f.sessions, "0123456789abcdef");
  procs[500] = { start: START, pgid: 500, command: `node keeper.ts --dir ${orphan}` };
  keeperJson(orphan, { pid: 500, start: START, harness: { pid: 501, pgid: 501, start: START, command: "claude" } });
  // A finished keeper's folder, and one that is not a session folder at all, are left alone.
  keeperJson(join(f.sessions, "fedcba9876543210"), { pid: 600, start: START, exit: { code: 0, signal: null, at: START, reason: "end", lastSeq: 0, stderrTail: "" } });
  mkdirSync(join(f.sessions, "not-a-session"), { recursive: true });

  const found = sessions.recover();
  assert.deepEqual(found.orphans, ["0123456789abcdef"]);
  assert.deepEqual(signals, [[500, "SIGTERM"]], "the keeper, which ends its harness with a grace");
});

test("never signals a pid that is not verifiably the process recorded", (t) => {
  const f = folderFor(t);
  const { os, signals, procs } = fakeOs({});
  const sessions = new SdkSessions(openDatabase(f.db), f.sessions, { processes: os });
  const cases: Array<[string, (folder: string) => void]> = [
    ["pid reused by a later process", (folder) => {
      procs[700] = { start: LATER, pgid: 700, command: `node keeper.ts --dir ${folder}` };
      procs[701] = { start: LATER, pgid: 701, command: "claude" };
      keeperJson(folder, { pid: 700, start: START, harness: { pid: 701, pgid: 701, start: START, command: "claude" } });
    }],
    ["same start time, another folder's keeper", (folder) => {
      procs[710] = { start: START, pgid: 710, command: `node keeper.ts --dir ${folder}-other` };
      keeperJson(folder, { pid: 710, start: START });
    }],
    ["start time never recorded", (folder) => {
      procs[720] = { start: START, pgid: 720, command: `node keeper.ts --dir ${folder}` };
      procs[721] = { start: START, pgid: 721, command: "claude" };
      keeperJson(folder, { pid: 720, start: null, harness: { pid: 721, pgid: 721, start: null, command: "claude" } });
    }],
    ["the harness's pid now leads another group", (folder) => {
      procs[731] = { start: START, pgid: 999, command: "claude" };
      keeperJson(folder, { pid: 730, start: START, harness: { pid: 731, pgid: 731, start: START, command: "claude" } });
    }],
  ];
  for (const [why, seed] of cases) {
    const r = sessions.open({ harness: "claude", sessionId: why, cwd: "/r" });
    seed(sessions.folder(r.id));
  }
  const found = sessions.recover();
  assert.deepEqual(signals, []);
  assert.equal(found.running.length, 0);
  assert.ok(found.refused.length >= cases.length, found.refused.join("\n"));
});

test("with real processes: an orphaned keeper and its harness are ended by record, and nothing else is touched", async (t) => {
  const f = folderFor(t);
  // Sessions straight in the temporary folder: macOS's temporary paths are long, and a socket path has 104 bytes.
  const sessions = new SdkSessions(openDatabase(f.db), f.dir, { processes: osProcesses });
  const folder = join(f.dir, "00112233445566aa");
  const k = await startKeeper(t, ["--kill-after", "300"], folder);
  const c = await Conn.open(k.socket, { v: 1, token: k.token, start: k.spec });
  c.send(inLine({ child: true }));
  const grandchild = JSON.parse((await c.find((x) => x.seq === 1, "the child's pid")).out).child as number;
  const harness = k.record().harness!.pid;
  c.close();

  const found = sessions.recover();
  assert.deepEqual(found.orphans, ["00112233445566aa"]);
  assert.deepEqual(found.signalled, [`session 00112233445566aa: keeper ${k.child.pid}`]);
  await k.exited;
  await gone(harness, "the harness");
  await gone(grandchild, "the harness's own child");
  assert.equal(k.record().exit?.reason, "signal");
  assert.ok(alive(process.pid));
  assert.equal(existsSync(join(folder, KEEPER_FILES.socket)), false);
});
