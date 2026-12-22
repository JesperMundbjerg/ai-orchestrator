// Just after a start the office has not joined every session it left running. A call from one of those is never answered
// "unknown", nor taken for someone else in the same folder: the office says it has just started, and the shared client asks
// again (DESIGN, API 503 office_starting). Through a real keeper and a fake claude (no model, no network) for the source.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { AgentSource, LiveAgent } from "../src/server/agent-source.ts";
import { openDatabase } from "../src/server/db.ts";
import { Herdr } from "../src/server/herdr.ts";
import { createInboxServer } from "../src/server/http.ts";
import { AgentSources } from "../src/server/agent-sources.ts";
import { keeperRuntime, type Person, SdkSource, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { World } from "../src/server/world.ts";
import { AgentClientError, createAgentClient } from "../src/shared/agent-client.ts";
import type { SessionInput } from "../src/shared/types.ts";
import { listenMade, noPresence, tempOffice } from "./helpers.ts";
import { until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";

const none = async () => { throw new Error("not in this test"); };

test("a session on record is being picked up until the new office has joined it; one it has no record of is not", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "os-")));
  const home = join(root, "h");
  const cwd = join(root, "w");
  mkdirSync(home);
  mkdirSync(cwd);
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  const person = async (): Promise<Person> => ({
    executable: FAKE_CLAUDE, home, rules: { defaultMode: null, allow: [], ask: [], deny: [], notes: [] },
    env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: join(root, "claude.log") },
  });
  const runtime: SdkRuntime = keeperRuntime(sessions, person);
  let join_ = () => {};
  const held = new Promise<void>((r) => (join_ = r));
  const slow: SdkRuntime = { ...runtime, connect: async (...args) => { await held; return runtime.connect(...args); } };
  const office = (rt: SdkRuntime, pickingUpMs?: number) => new SdkSource(sessions, { runtime: rt, ...(pickingUpMs === undefined ? {} : { pickingUpMs }), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
  const first = office(runtime);
  const handle = first.open(cwd);
  const second = office(slow);
  t.after(async () => {
    join_();
    await second.closePane(handle).catch(() => {});
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  await first.startAgent(handle, "Ada", "claude", ["--model", "claude-haiku-5-5"]);
  const own: SessionInput = { harness: "claude", sessionId: sessions.get(handle.slice(4))!.sessionId!, cwd };
  const other: SessionInput = { harness: "claude", sessionId: "someone-else", cwd };
  assert.equal(first.pickingUp(own), false);
  first.stop();

  // One whose reattach hangs: only for a while is its caller told to try again.
  const hangs = office({ ...runtime, connect: () => new Promise<never>(() => {}) }, 150);
  void hangs.start();
  assert.equal(hangs.pickingUp(own), true);
  await until(() => !hangs.pickingUp(own), "the office to stop saying so");

  const started = second.start();
  assert.equal(second.pickingUp(own), true, "from the first moment: the office answers calls only after this");
  assert.equal(second.pickingUp({ paneId: handle }), true, "by its handle, as its tools call");
  assert.equal(second.pickingUp(other), false);
  assert.equal(second.handleOf("claude", own.sessionId!), null);
  join_();
  await started;
  assert.equal(second.pickingUp(own), false);
  assert.equal(second.handleOf("claude", own.sessionId!), handle);
});

test("a call from a session being picked up is told the office has just started, and the shared client asks again until it knows it", async (t) => {
  const { dir, db, inbox } = tempOffice(t, { prefix: "office-starting", presence: noPresence });
  const cwd = join(dir, "repo");
  mkdirSync(cwd);
  const ada: LiveAgent = { paneId: "sdk:ada", harness: "claude", sessionId: null, cwd, status: "idle", title: null, name: "Ada" };
  const lead: LiveAgent = { paneId: "p-lead", harness: "claude", sessionId: "lead", cwd, status: "idle", title: null, name: "Lead" };
  let joined = false;
  const source: AgentSource = {
    available: () => true, live: () => (joined ? [lead, ada] : [lead]), prompt: async () => {}, notify: async () => {},
    handleOf: (_h, id) => (joined && id === "s-ada" ? "sdk:ada" : null), pickingUp: (s) => !joined && s.sessionId === "s-ada",
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  };
  const world = new World(db, source, () => inbox.state());
  const { server, port } = await listenMade((p) => createInboxServer(inbox, null, { port: p, staticDir: null, world }));
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  const own: SessionInput = { harness: "claude", sessionId: "s-ada", cwd };
  const client = (gitPendingBudgetMs: number) => createAgentClient({ baseUrl: `http://127.0.0.1:${port}`, session: own, gitPendingRetryMs: 5, gitPendingBudgetMs });
  const starting = (err: unknown) => err instanceof AgentClientError && err.status === 503 && err.code === "office_starting" && /has just started.*try again/.test(err.message);
  await assert.rejects(client(0).team(), starting);
  await assert.rejects(client(0).hello(), starting);
  assert.equal(db.prepare("SELECT count(*) AS n FROM desktop_sessions").get()!.n, 0, "nor is it noted as a session from outside");
  await assert.rejects(createAgentClient({ baseUrl: `http://127.0.0.1:${port}`, session: { harness: "claude", sessionId: "nobody", cwd: "/nowhere" } }).team(), (err: unknown) => err instanceof AgentClientError && err.code === "unknown_session");
  const asked = client(10_000).team();
  setTimeout(() => { joined = true; world.invalidate(); }, 50);
  assert.ok((await asked).text.length > 0);
  assert.equal(world.resolve(own).paneId, "sdk:ada", "itself, not the other session in its folder");
});

test("until herdr has first answered, a call from one of its panes is told so too; either source is enough", async (t) => {
  const { dir } = tempOffice(t, { prefix: "herdr-starting" });
  // A herdr that answers only once it may.
  const bin = join(dir, "herdr");
  writeFileSync(bin, `#!/bin/sh\nwhile [ ! -e "${dir}/may" ]; do sleep 0.05; done\necho '{"result":{"agents":[]}}'\n`, { mode: 0o755 });
  const herdr = new Herdr(bin, join(dir, "no.sock"));
  t.after(() => herdr.stop());
  const pane: SessionInput = { harness: "claude", sessionId: "s", cwd: dir, paneId: "w1:p1" };
  assert.equal(herdr.pickingUp(pane), false, "one that is not listened to never holds anyone up");
  herdr.start();
  assert.equal(herdr.pickingUp(pane), true);
  assert.equal(herdr.pickingUp({ ...pane, paneId: undefined }), false);
  assert.equal(herdr.pickingUp({ ...pane, paneId: "sdk:x" }), false);
  const both = new AgentSources(herdr, { live: () => [] } as never);
  assert.equal(both.pickingUp(pane), true);
  writeFileSync(join(dir, "may"), "");
  await until(() => !herdr.pickingUp(pane), "herdr's first answer");
  assert.equal(both.pickingUp(pane), false);
});

test("a herdr that never answers holds its panes' calls up for 30 seconds after the office's start, not longer; one that is not there, until it is known", async (t) => {
  const { dir } = tempOffice(t, { prefix: "herdr-never" });
  const silent = join(dir, "herdr");
  writeFileSync(silent, "#!/bin/sh\nexec sleep 3\n", { mode: 0o755 });
  let now = 1_000_000;
  const herdr = new Herdr(silent, join(dir, "no.sock"), () => now);
  t.after(() => herdr.stop());
  const pane: SessionInput = { harness: "claude", sessionId: "s", cwd: dir, paneId: "w1:p1" };
  herdr.start();
  assert.equal(herdr.pickingUp(pane), true);
  now += 29_000;
  assert.equal(herdr.pickingUp(pane), true);
  now += 1_000;
  assert.equal(herdr.pickingUp(pane), false);
  const gone = new Herdr(join(dir, "no-such-herdr"), join(dir, "no.sock"));
  t.after(() => gone.stop());
  gone.start();
  await until(() => !gone.pickingUp(pane), "a herdr that cannot be run to count as an answer");
});
