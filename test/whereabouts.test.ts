// With herdr closed for good, who may still run in a terminal is settled by the Mac: its start time and its processes. What
// cannot be read settles nobody, and a session still talking to the office is never called gone by this.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, sessionKey } from "../src/server/db.ts";
import { desktopIdentity } from "../src/server/identity.ts";
import { Inbox } from "../src/server/inbox.ts";
import { macStartedAt, type RunningClaude, runningClaudes } from "../src/server/sdk/restart-mark.ts";
import { Whereabouts } from "../src/server/whereabouts.ts";
import { World, type AgentSource } from "../src/server/world.ts";

const BOOT = Date.parse("2026-12-22T16:00:00Z"), NOW = Date.parse("2026-12-24T12:00:00Z");
const BEFORE = "2026-12-22T15:00:00.000Z", AFTER = "2026-12-22T18:00:00.000Z";
const claude = (cwd: string | null, ...sessions: string[]): RunningClaude => ({ sessions, cwd: async () => cwd });

function scratch(t: TestContext) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const f = { up: false, boot: BOOT as number | null, claudes: [] as RunningClaude[] | null, asked: 0, changes: 0 };
  const source = { available: () => f.up };
  const where = new Whereabouts(db, source, { now: () => new Date(NOW), bootedAt: async () => f.boot, claudes: async () => (f.asked++, f.claudes), onChange: () => void f.changes++ });
  /** An agent's record: where it worked, when it was last seen, and the conversation the office last saw it run. */
  const agent = (id: string, o: { seen?: string; ran?: boolean; in?: "office" | "terminal" | null; session?: string; identity?: string } = {}) => {
    db.prepare("INSERT INTO world_agents (id, identity, name, role, first_seen_at, last_seen_at, ran_at, ran_in) VALUES (?, ?, ?, 'member', ?, ?, ?, ?)")
      .run(id, o.identity ?? `claude:/work/${id}`, id, BEFORE, o.seen ?? AFTER, o.ran === false ? null : BEFORE, o.in ?? null);
    if (o.session) db.prepare("INSERT INTO world_agent_sessions (agent_id, session_key, seen_at) VALUES (?, ?, ?)").run(id, sessionKey("claude", o.session), AFTER);
  };
  const desktop = (id: string, spoke: string) => {
    db.prepare("INSERT INTO desktop_sessions (harness, session_id, cwd, registered_at, last_spoke_at) VALUES ('claude', ?, '/work', ?, ?)").run(id, BEFORE, spoke);
    agent(id, { ran: false, identity: desktopIdentity("claude", "/work", id) });
  };
  const unseen = async () => { await where.refresh(); return [...where.unseen()].sort(); };
  return { db, f, source, where, agent, desktop, unseen };
}

test("one last seen before the Mac started is settled without asking its processes, whether marked as in a terminal or not", async (t) => {
  const s = scratch(t);
  s.agent("old", { seen: BEFORE });
  s.agent("pane", { seen: BEFORE, in: "terminal" });
  s.agent("never", { ran: false });
  assert.deepEqual([...s.where.unseen()].sort(), ["never", "old", "pane"], "in doubt until the Mac has said when it started");
  assert.deepEqual(await s.unseen(), []);
  assert.deepEqual([s.f.asked, s.f.changes], [0, 1]);
  await s.unseen();
  assert.equal(s.f.changes, 1, "the same answer announces nothing");
});

test("one seen since the Mac started is in doubt while a claude may be it, and settled when none can be", async (t) => {
  const s = scratch(t);
  s.agent("ada", { session: "s-ada", in: "terminal" });
  assert.deepEqual(await s.unseen(), []);
  s.f.claudes = [claude("/elsewhere", "s-ada")];
  assert.deepEqual(await s.unseen(), ["ada"], "it says it has the conversation");
  s.f.claudes = [claude("/work/ada/src")];
  assert.deepEqual(await s.unseen(), ["ada"], "one in its checkout that says nothing of itself");
  s.f.claudes = [claude("/work/ada", "s-new")];
  assert.deepEqual(await s.unseen(), ["ada"], "a /clear gave it a conversation the office does not know");
  s.f.claudes = [claude(null)];
  assert.deepEqual(await s.unseen(), ["ada"], "one whose folder cannot be read");
  s.agent("bo", { session: "s-bo", seen: BEFORE });
  s.f.claudes = [claude("/work/ada", "s-bo"), claude("/work/adam")];
  assert.deepEqual(await s.unseen(), [], "someone else's conversation, and another folder");
  s.f.claudes = null;
  assert.deepEqual(await s.unseen(), ["ada"], "the processes cannot be read");
});

test("only claude says what it runs: an agent on another harness, seen since the start, stays in doubt", async (t) => {
  const s = scratch(t);
  s.agent("pi", { identity: "pi:/work/pi" });
  assert.deepEqual(await s.unseen(), ["pi"]);
});

test("when the Mac's start time cannot be read nobody is settled", async (t) => {
  const s = scratch(t);
  s.agent("old", { seen: BEFORE });
  s.agent("ada", { session: "s-ada" });
  s.agent("never", { ran: false });
  s.agent("ours", { in: "office" });
  s.f.boot = null;
  assert.deepEqual(await s.unseen(), ["ada", "never", "old"]);
  s.f.boot = BOOT;
  assert.deepEqual(await s.unseen(), []);
  s.f.boot = null;
  assert.deepEqual(await s.unseen(), ["ada", "never", "old"], "an earlier answer is not kept");
});

test("herdr answering again discards what the Mac said, so closing it later starts in doubt", async (t) => {
  const s = scratch(t);
  s.agent("ada", { session: "s-ada" });
  assert.deepEqual(await s.unseen(), []);
  s.f.up = true;
  assert.deepEqual(await s.unseen(), []);
  assert.equal(s.f.asked, 1, "the Mac is not asked while herdr answers");
  s.f.up = false;
  assert.deepEqual([...s.where.unseen()], ["ada"]);
});

test("a desktop session that called the office within a day is never called gone by this; one quiet for longer is judged as ever", async (t) => {
  const s = scratch(t);
  s.desktop("talks", new Date(NOW - 3 * 3_600_000).toISOString());
  s.desktop("quiet", BEFORE);
  assert.deepEqual(await s.unseen(), ["talks"]);

  // What the office does with it: both teams ended, and a message waits for each. Only the quiet one leaves.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "whereabouts-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  s.db.exec("UPDATE world_agents SET left_team_at = '2026-12-22T17:00:00.000Z'");
  const inbox = new Inbox(s.db, join(dir, "files"), { available: () => false, forSession: () => null, resolvePane: () => null });
  const world = new World(s.db, { ...s.source, live: () => [], prompt: async () => {}, notify: async () => {} } as unknown as AgentSource, () => inbox.state(), () => new Date(NOW), undefined, { decisions: inbox, unseen: () => s.where.unseen() });
  world.state();
  assert.deepEqual(s.db.prepare("SELECT id, removed FROM world_agents ORDER BY id").all().map((r) => [r.id, r.removed]), [["quiet", 1], ["talks", 0]]);
});

test("a message waiting for someone settled as not running fails as gone; for someone in doubt it waits", async (t) => {
  const s = scratch(t);
  s.agent("old", { seen: BEFORE });
  s.agent("ada", { session: "s-ada", seen: "2026-12-22T17:00:00.000Z" });
  s.f.claudes = [claude("/work/ada")];
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "whereabouts-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const id of ["old", "ada"]) {
    s.db.prepare("INSERT INTO messages (id, kind, text, created_at, from_office) VALUES (?, 'message', 'hi', ?, 1)").run(`m-${id}`, BEFORE);
    s.db.prepare("INSERT INTO message_deliveries (message_id, agent_id, state, updated_at) VALUES (?, ?, 'queued', ?)").run(`m-${id}`, id, BEFORE);
  }
  const inbox = new Inbox(s.db, join(dir, "files"), { available: () => false, forSession: () => null, resolvePane: () => null });
  const world = new World(s.db, { ...s.source, live: () => [], prompt: async () => {}, notify: async () => {} } as unknown as AgentSource, () => inbox.state(), () => new Date(NOW), undefined, { decisions: inbox, unseen: () => s.where.unseen() });
  const states = () => s.db.prepare("SELECT agent_id, state FROM message_deliveries ORDER BY agent_id").all().map((r) => [r.agent_id, r.state]);
  await world.react();
  assert.deepEqual(states(), [["ada", "queued"], ["old", "queued"]], "before the Mac was asked");
  await s.where.refresh();
  await world.react();
  assert.deepEqual(states(), [["ada", "queued"], ["old", "failed"]]);
});

test("the Mac's start time and its claudes are read as the system gives them, or not at all", async (t) => {
  assert.equal(await macStartedAt(async () => "{ sec = 1797954592, usec = 551508 } Tue Dec 22 16:49:52 2026\n"), 1797954592000);
  assert.equal(await macStartedAt(async () => "nonsense"), null);
  assert.equal(await macStartedAt(async () => { throw new Error("no sysctl"); }), null);

  const home = realpathSync(mkdtempSync(join(tmpdir(), "whereabouts-home-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, ".claude", "sessions"), { recursive: true });
  writeFileSync(join(home, ".claude", "sessions", "20.json"), JSON.stringify({ pid: 20, sessionId: "said" }));
  const id = "0b7f3c1e-1111-4222-8333-444455556666";
  const list = async () => ["  1 /sbin/launchd", " 20 claude", ` 21 /x/claude/versions/2.1.0 --resume ${id}`, " 22 vim claude.md"].join("\n");
  const found = await runningClaudes(home, { list, cwd: async (pid) => `/at/${pid}` });
  assert.deepEqual(found!.map((c) => c.sessions), [["said"], [id]]);
  assert.equal(await found![1]!.cwd(), "/at/21");
  assert.equal(await runningClaudes(home, { list: async () => { throw new Error("no ps"); }, cwd: async () => null }), null);
});
