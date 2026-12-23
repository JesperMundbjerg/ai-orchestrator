import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createInboxServer } from "../src/server/http.ts";
import { ChangeBus, createOffice, Sweeps, type ChangeReason, type OfficeConfig } from "../src/server/office.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { closeServer, listenMade, noPresence, tempDir, waitFor } from "./helpers.ts";

const changes = (db: DatabaseSync) => Number((db.prepare("SELECT total_changes() AS n").get() as { n: number }).n);
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** An office in a scratch folder with herdr disabled (no binary, no socket) and every integration off. */
function config(t: TestContext, dir = tempDir(t, "office")): OfficeConfig {
  const home = join(dir, "home");
  for (const d of [".claude/projects", ".codex/sessions", ".pi/agent/sessions"]) mkdirSync(join(home, d), { recursive: true });
  return {
    dir,
    startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
    herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" },
    mac: { bootedAt: async () => null, claudes: async () => null },
    piStore: join(dir, "no-pi.json"),
    claudeProjects: join(home, ".claude/projects"),
    usageRoots: { claude: join(home, ".claude/projects"), codex: join(home, ".codex/sessions"), pi: join(home, ".pi/agent/sessions"), claudeJson: join(home, ".claude.json") },
    stallWatch: false,
    log: () => {},
  };
}

function office(t: TestContext, cfg = config(t)) {
  const o = createOffice(cfg);
  t.after(async () => { await turn(); o.stop(); });
  return o;
}

test("createOffice builds every service with what it depends on: nothing is set afterwards", (t) => {
  const o = office(t);
  assert.equal(o.herdr.available(), false, "herdr is disabled");
  assert.ok(o.world.crew, "the crew tree is given to the world");
  assert.equal(o.world.usage, o.usage, "and the usage it shows");
  assert.equal(o.world.nudges, o.nudges, "and the one reminder ledger");
  assert.equal(o.machine, undefined, "no process watcher without browser cleanup");
  assert.equal(o.stalls, undefined);
  assert.ok(o.world.snapshot().switches, "the switches are drawn, though built after the world");
  assert.equal(o.world.crew!.pause(), null);
  o.usage.record("claude", [{ window: "five_hour", usedPercent: 95, resetsAt: new Date(Date.now() + 3600_000).toISOString() }], "statusline");
  assert.equal(o.world.crew!.pause()?.harness, "claude", "the crew tree pauses what the usage meters say");
  assert.deepEqual(o.sweeps.jobs.map((j) => j.name), ["landed work", "database upkeep", "whereabouts", "due items", "usage", "lane routing", "capture leases", "page comments", "marker milestones", "waivers", "nudges", "usage limits", "transcripts", "office"]);
  // main.ts composes nothing itself any more: it builds the office and serves it.
  const main = readFileSync(new URL("../src/server/main.ts", import.meta.url), "utf8");
  assert.doesNotMatch(main, /^\s*[\w.]+\.\w+ = /m, "no late assignment in main.ts");
  assert.ok(main.split("\n").length <= 20);
});

test("the office's wiring order: building it starts nothing; start() reconciles first, with every announcement on the bus", async (t) => {
  const cfg = config(t);
  // A session the office knows only by its task, from an earlier run of the same data directory.
  const earlier = openDatabase(join(cfg.dir, "inbox.sqlite"));
  new Inbox(earlier, join(cfg.dir, "files"), noPresence).submit({ session: { harness: "claude", sessionId: "s-away", cwd: join(cfg.dir, "away") }, item: { type: "milestone", title: "Shipped", fixed: "Fixed." } });
  earlier.close();
  const agents = (db: DatabaseSync) => Number((db.prepare("SELECT count(*) AS n FROM world_agents").get() as { n: number }).n);

  const o = office(t, cfg);
  await turn();
  assert.equal(agents(o.db), 0, "building the office starts nothing: no reconcile, no reaction");
  const heard: ChangeReason[] = [];
  o.bus.subscribe((reason) => heard.push(reason));
  let reactions = 0;
  const react = o.world.react.bind(o.world);
  o.world.react = () => { reactions++; return react(); };
  o.start();
  assert.equal(agents(o.db), 1, "start() records what the office sees first, before anything reads it");
  assert.equal(reactions, 0);
  await turn();
  assert.equal(reactions, 1, "and then reacts");
  o.sweeps.stop();
  reactions = 0;

  o.inbox.submit({ session: { harness: "claude", sessionId: "s-here", cwd: join(cfg.dir, "here") }, item: { type: "milestone", title: "Done", fixed: "Fixed." } });
  o.world.onChange("world");
  o.usage.record("claude", [{ window: "five_hour", usedPercent: 12 }], "statusline");
  o.herdr.onChange();
  for (const reason of ["item", "world", "usage", "presence"] as const) assert.ok(heard.includes(reason), `${reason} reaches the bus`);
  assert.equal(reactions, 0, "a reaction never runs inside the change that asked for it");
  await turn();
  assert.equal(reactions, 1, "the changes of one turn share one reaction");

  heard.length = 0;
  o.world.onChange("activity");
  o.usage.record("claude", [{ window: "five_hour", usedPercent: 40 }], "statusline");
  await turn();
  assert.deepEqual(heard, ["activity", "usage"]);
  assert.equal(reactions, 1, "what changes only the drawing asks no reaction");
});

test("with herdr closed the office asks the Mac at start who may still run, and lets go of whoever cannot", async (t) => {
  const cfg = config(t);
  cfg.mac = { bootedAt: async () => Date.now(), claudes: async () => null };
  const db = openDatabase(join(cfg.dir, "inbox.sqlite"));
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
  db.prepare("INSERT INTO world_agents (id, identity, name, role, first_seen_at, last_seen_at, ran_at, ran_in, left_team_at) VALUES ('a-old', 'claude:/gone', 'Tern', 'member', ?, ?, ?, 'terminal', ?)").run(old, old, old, old);
  db.close();
  const o = office(t, cfg);
  o.start();
  o.sweeps.stop();
  const removed = () => Number(o.db.prepare("SELECT removed FROM world_agents WHERE id = 'a-old'").get()!.removed);
  assert.equal(removed(), 0, "in doubt until the Mac has answered");
  for (let i = 0; i < 200 && !removed(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(removed(), 1, "its team ended and it cannot run: it leaves");
});

test("the bus tells every subscriber; one that throws does not keep the others from hearing", () => {
  const logged: string[] = [];
  const bus = new ChangeBus((line) => logged.push(line));
  const heard: string[] = [];
  bus.subscribe(() => { throw new Error("broken view"); });
  const stop = bus.subscribe((reason) => heard.push(`a:${reason}`));
  bus.subscribe((reason) => heard.push(`b:${reason}`));
  bus.publish("task");
  stop();
  bus.publish("item");
  assert.deepEqual(heard, ["a:task", "b:task", "b:item"]);
  assert.deepEqual(logged, ["change task: broken view", "change item: broken view"]);
});

test("the sweep runs every named job inside its own boundary, times each, and logs an overrun", async () => {
  let clock = 0;
  const logged: string[] = [];
  const ran: string[] = [];
  const sweeps = new Sweeps([
    { name: "first", run: () => { ran.push("first"); clock += 5; } },
    { name: "throws", run: () => { ran.push("throws"); throw new Error("database is locked"); } },
    { name: "rejects", run: async () => { ran.push("rejects"); throw new Error("git timed out"); } },
    { name: "slow", run: async () => { ran.push("slow"); clock += 2500; } },
    { name: "last", run: () => { ran.push("last"); } },
  ], { budgetMs: 1000, clock: () => clock, log: (line) => logged.push(line) });
  const outcomes = (await sweeps.run())!;
  assert.deepEqual(ran, ["first", "throws", "rejects", "slow", "last"], "a job that fails stops none after it");
  assert.deepEqual(outcomes.map((o) => [o.name, o.ms, o.error]), [
    ["first", 5, null], ["throws", 0, "database is locked"], ["rejects", 0, "git timed out"], ["slow", 2500, null], ["last", 0, null],
  ]);
  assert.deepEqual(logged, ["sweep throws: database is locked", "sweep rejects: git timed out", "sweep slow: took 2500 ms (budget 1000 ms)"]);

  // A sweep still running when the next is due is skipped, not stacked.
  let release!: () => void;
  const held = new Sweeps([{ name: "held", run: () => new Promise<void>((resolve) => { release = resolve; }) }], { log: (line) => logged.push(line) });
  const running = held.run();
  assert.equal(await held.run(), null);
  release();
  assert.equal((await running)!.length, 1);
  assert.throws(() => new Sweeps([{ name: "x", run: () => {} }, { name: "x", run: () => {} }]), /listed twice/);
});

test("with usage wired, reading the office writes nothing: Claude Code's cached use is read by the usage scan", async (t) => {
  const cfg = config(t);
  const o = office(t, cfg);
  writeFileSync(cfg.usageRoots!.claudeJson, JSON.stringify({
    cachedUsageUtilization: { fetchedAtMs: Date.now() - 60_000, utilization: { five_hour: { utilization: 57, resets_at: new Date(Date.now() + 3600_000).toISOString() } } },
  }));
  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, o.herdr, { ...o, port, staticDir: null }));
  t.after(() => closeServer(server));
  const get = async (path: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(res.status, 200, path);
    return res.json();
  };
  await turn();
  await turn();
  const meter = (world: { usage: { meters: Array<{ id: string; usedPercent: number | null }> } }) => world.usage.meters.find((m) => m.id === "claude.five_hour")!.usedPercent;
  const before = changes(o.db);
  for (const path of ["/api/world", "/api/state", "/api/world"]) await get(path);
  o.world.invalidate();
  const cold = await get("/api/world");
  assert.equal(changes(o.db), before, "GETs write nothing, with usage wired");
  assert.equal(meter(cold), null, "a read shows only what was recorded");

  o.usage.scan();
  assert.ok(changes(o.db) > before, "the scan records Claude Code's cached use");
  await waitFor(async () => meter(await get("/api/world")) === 57, { ms: 5000, what: "the scanned reading" });
});

test("the sweep never waits on a reaction: one that never settles stops no job and no later sweep", async (t) => {
  const o = office(t);
  let reactions = 0;
  o.world.react = () => { reactions++; return new Promise<void>(() => {}); }; // a delivery that hangs
  for (let sweep = 1; sweep <= 2; sweep++) {
    const outcomes = await o.sweeps.run();
    assert.ok(outcomes, `sweep ${sweep} ran rather than being skipped`);
    assert.deepEqual(outcomes.map((x) => [x.name, x.error]), o.sweeps.jobs.map((j) => [j.name, null]));
  }
  assert.equal(reactions, 2, "each sweep started a reaction");
});

test("the office copies its own sessions' transcripts with herdr down: running ones, one that ends, and at the first sweep those already over whose file Claude still has", async (t) => {
  const cfg = config(t);
  const o = office(t, cfg);
  const sessions = new SdkSessions(o.db, join(cfg.dir, "sessions"));
  const cwd = join(cfg.dir, "repo");
  const file = (id: string) => join(cfg.claudeProjects!, encodeClaudeProjectDir(cwd), `${id}.jsonl`);
  mkdirSync(join(cfg.claudeProjects!, encodeClaudeProjectDir(cwd)), { recursive: true });
  const line = (n: number) => `${JSON.stringify({ type: "user", uuid: `u${n}` })}\n`;
  const open = (id: string, name: string) => sessions.open({ harness: "claude", sessionId: id, cwd, name }).id;
  const kept = (id: string) => o.transcripts.get("claude", id);
  const sweep = async () => { await o.sweeps.run(); await o.transcripts.sweep(() => { throw new Error("the office's own sweep still runs"); }).catch(() => {}); };

  const running = open("aaaa-running", "Ada");
  sessions.ended(open("bbbb-over", "Bo"));
  sessions.ended(open("cccc-never-wrote", "Cy"));
  sessions.ended(open("dddd-shortened", "Di"));
  sessions.ended(open("eeee-purged", "Ed"));
  for (const id of ["aaaa-running", "bbbb-over", "eeee-purged"]) writeFileSync(file(id), line(1));
  // Copied in full before, and Claude's file has since become shorter.
  writeFileSync(file("dddd-shortened"), line(1) + line(2) + line(3));
  await o.transcripts.copy("claude", "dddd-shortened");
  const full = readFileSync(o.transcripts.copyPath("claude", "dddd-shortened", 1), "utf8");
  writeFileSync(file("dddd-shortened"), line(9));
  await o.transcripts.copy("claude", "eeee-purged");
  await o.transcripts.purge("claude", "eeee-purged");

  await sweep();
  assert.equal(readFileSync(kept("aaaa-running")!.path, "utf8"), line(1), "a running session is copied");
  assert.equal(readFileSync(kept("bbbb-over")!.path, "utf8"), line(1), "so is one that was over before the office started");
  assert.equal(kept("cccc-never-wrote"), null, "one Claude has no file of gets no empty copy");
  assert.equal(readFileSync(o.transcripts.copyPath("claude", "dddd-shortened", 1), "utf8"), full, "a fuller copy is never overwritten by a shorter file");
  assert.equal(kept("eeee-purged")!.state, "purged", "a purged one stays purged");
  assert.deepEqual((await o.transcripts.holdings()).sessions.map((h) => h.agent).sort(), ["Ada", "Bo", "Di"], "each is shown under the name it ran by");

  appendFileSync(file("aaaa-running"), line(2));
  await sweep();
  assert.equal(kept("aaaa-running")!.bytes, line(1).length, "between ticks a running one waits");
  sessions.ended(running);
  await sweep();
  assert.equal(readFileSync(kept("aaaa-running")!.path, "utf8"), line(1) + line(2), "one that ends is copied at once");
});
