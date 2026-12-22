// Effort for a session the office runs, through the world the panel reads (GET /api/world, POST .../effort). A Claude
// session in the office has no integration to report it: the office says its level and changes it in the running claude
// (the first test, through a real keeper and the fake claude). A Pi session in the office reports and applies its own
// through the office's Pi extension, as in a terminal, under its conversation's id, which the session's presence leaves off
// (the second, behind the real composite). Either way, the record keeps the level for the session's next start.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import type { AgentSource } from "../src/server/agent-source.ts";
import { AgentSources, type SessionSource } from "../src/server/agent-sources.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { type Connection, keeperRuntime, type Person, SdkSource, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { type LiveAgent, World } from "../src/server/world.ts";
import { alive, until } from "./keeper-helpers.ts";
import { ScriptedPi } from "./scripted-pi.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };

/** herdr, not running unless given agents: the office's own sessions need none of it. */
function herdr(live: LiveAgent[] = []): AgentSource {
  return { available: () => live.length > 0, live: () => live, prompt: async () => {}, notify: async () => {} } as unknown as AgentSource;
}

function worldOver(t: TestContext, db: DatabaseSync, source: AgentSource, now: () => Date = () => new Date()): World {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sdk-effort-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(dir, "files"), presence);
  return new World(db, source, () => inbox.state(), now);
}

test("a Claude session the office runs has its effort changed from the panel: claude takes it in the same process, the record keeps it, a refusal changes nothing", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ke-")));
  const home = join(root, "h");
  const work = join(root, "w");
  mkdirSync(home);
  mkdirSync(work);
  const log = join(root, "claude.log");
  const refuse = join(root, "refuse");
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  const person = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_REFUSE: refuse }, home, rules: RULES });
  const sdk = new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
  t.after(async () => {
    for (const r of db.prepare("SELECT id FROM sdk_sessions").all() as Array<{ id: string }>) {
      await sdk.closePane(`sdk:${r.id}`).catch(() => {});
      const k = readKeeperRecord(sessions.folder(r.id));
      if (k?.harness && alive(k.harness.pid) && k.harness.start === startOf(k.harness.pid)) process.kill(-k.harness.pgid, "SIGKILL");
      if (k && alive(k.pid) && k.start === startOf(k.pid)) process.kill(k.pid, "SIGKILL");
    }
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  let clock = Date.now();
  const world = worldOver(t, db, new AgentSources(herdr(), sdk), () => new Date(clock));
  const handle = sdk.open(work);
  await sdk.startAgent(handle, "ada", "claude", ["--model", "opus", "--effort", "high"]);
  const ada = () => world.state().agents.find((a) => a.paneId === handle)!;
  const record = () => sessions.get(handle.slice(4))!;
  const lines = () => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);

  assert.deepEqual(ada().capabilities?.changeEffort, { levels: ["low", "medium", "high"] }, "the levels the crew guide offers for Opus 5.6");
  assert.throws(() => world.setEffort(ada().id, "xhigh"), /Opus 5\.6 runs at high effort at most/);
  assert.equal(ada().capabilities?.effortUnavailable, undefined, "not a terminal's reason for none");
  assert.equal(ada().effort?.current, "high", "the level it was started at");
  clock += 60_000;
  assert.ok(ada().capabilities?.changeEffort, "the office says it, so it never goes stale as an integration's report does");

  const claude = readKeeperRecord(sessions.folder(record().id))!.harness!.pid;
  assert.equal(world.setEffort(ada().id, "low").request?.state, "pending");
  await until(() => ada().effort?.request?.state === "confirmed", "claude to take low");
  assert.equal(ada().effort?.current, "low");
  assert.equal(record().effort, "low", "its resume and a restart at login start it at low");
  assert.deepEqual(lines().filter((l) => l.request === "apply_flag_settings").map((l) => l.settings), [{ effortLevel: "low" }], "claude's own flag settings: this session only");
  assert.equal(lines().filter((l) => l.started).length, 1, "the same claude, not started again");
  assert.ok(alive(claude));

  assert.throws(() => world.setEffort(ada().id, "ultra"), /unsupported effort level/);

  writeFileSync(refuse, "");
  world.setEffort(ada().id, "medium");
  await until(() => ada().effort?.request?.state === "failed", "claude's refusal to settle the request");
  assert.match(ada().effort?.request?.error ?? "", /Claude did not take effort medium/);
  assert.equal(ada().effort?.current, "low", "it runs at the level it had");
  assert.equal(record().effort, "low");
});

test("a Pi session the office runs shows and changes its effort through its own extension, under its conversation's id, and its record keeps what it reports; a herdr pane's record is not the office's", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const cwd = "/no-such-effort-checkout";
  const conversations: Record<string, string> = { "sdk:1": "pi-1", "sdk:2": "c-2" };
  const kept: string[] = [];
  const changed: string[] = [];
  const office = {
    live: (): LiveAgent[] => [
      { paneId: "sdk:1", harness: "pi", sessionId: null, cwd, status: "idle", title: null, name: "ada" },
      { paneId: "sdk:2", harness: "claude", sessionId: null, cwd, status: "working", title: null, name: "bob" },
    ],
    inOffice: () => true,
    harnessSession: (handle: string) => (conversations[handle] ? { sessionId: conversations[handle]!, transcript: null } : null),
    handleOf: (harness: string, sessionId: string) => Object.keys(conversations).find((h) => conversations[h] === sessionId && (harness === "pi") === (h === "sdk:1")) ?? null,
    // Neither has a level the office holds: Pi's is its extension's, and this Claude session is still starting.
    effort: () => null,
    setEffort: async (handle: string, level: string) => void changed.push(`${handle} ${level}`),
    keepEffort: (handle: string, level: string) => void kept.push(`${handle} ${level}`),
  } as unknown as SessionSource;
  const world = worldOver(t, db, new AgentSources(herdr([{ paneId: "p1", harness: "pi", sessionId: "s-p1", cwd, status: "idle", title: null, name: "cy" }]), office));
  const at = (pane: string) => world.state().agents.find((a) => a.paneId === pane)!;

  assert.equal(at("sdk:1").capabilities?.changeEffort, undefined, "nothing reported yet");
  assert.equal(at("sdk:2").capabilities?.effortUnavailable, undefined, "a Claude session still starting in the office: no control, and no terminal's reason for none");

  const session = { harness: "pi" as const, sessionId: "pi-1", cwd };
  const report = { current: "high", levels: ["off", "low", "high"] };
  assert.deepEqual(world.pollEffort(session, report), { request: null });
  assert.deepEqual(at("sdk:1").capabilities?.changeEffort, { levels: ["off", "low", "high"] }, "the extension's report reaches the agent the office runs");
  assert.equal(at("sdk:1").effort?.current, "high");

  const asked = world.setEffort(at("sdk:1").id, "low").request!;
  assert.deepEqual(world.pollEffort(session, report).request, { id: asked.id, level: "low" }, "the extension fetches the change, as in a terminal");
  world.pollEffort(session, { ...report, current: "low", result: { id: asked.id } });
  assert.equal(at("sdk:1").effort?.request?.state, "confirmed");
  assert.equal(at("sdk:1").effort?.current, "low");
  assert.deepEqual(changed, [], "the office does not change it a second way");
  assert.deepEqual([...new Set(kept)], ["sdk:1 high", "sdk:1 low"], "the record keeps the level it reported");

  world.report({ harness: "pi", sessionId: "s-p1", paneId: "p1" }, [{ kind: "effort", effort: { ...report, current: "off" } }]);
  assert.equal(at("p1").effort?.current, "off");
  assert.ok(!kept.some((k) => k.endsWith(" off")), "a herdr pane's level is not kept by the office");
});

test("the office holds no level for a Pi session it runs, and keeps the one its extension reports, a level Pi has, for its next start", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pe-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(root, "sessions"));
  const pi = new ScriptedPi({});
  const runtime: SdkRuntime = {
    person: async (): Promise<Person> => ({ executable: "/person/bin/pi", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules: RULES }),
    connect: async () => ({ spawn: pi.spawn as unknown as Connection["spawn"], detach: () => {} }),
  };
  const source = new SdkSource(sessions, { runtime, receiptMs: 2000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 } });
  const handle = source.open(root, { harness: "pi" });
  await source.startAgent(handle, "Ada", "pi", ["--model", "openai-codex/gpt-6-luna:high"]);
  t.after(() => source.closePane(handle).catch(() => {}));
  const level = () => sessions.get(handle.slice(4))!.effort;

  assert.equal(source.effort(handle), null, "its extension says it, as in a terminal");
  await assert.rejects(source.setEffort(handle, "low"), /has no effort the office changes/);
  assert.equal(level(), "high");
  source.keepEffort(handle, "minimal");
  assert.equal(level(), "minimal", "a level Pi has, though Claude has none of that name");
  source.keepEffort(handle, "ludicrous");
  assert.equal(level(), "minimal", "nothing Pi could start at");
});

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}
