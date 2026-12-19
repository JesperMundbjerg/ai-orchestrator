// Switching an agent to the other harness when either end is a session the office runs (switch.ts through
// agent-sources.ts): the old session is asked, waited for and closed where it runs, and the new one starts where the old
// one ran, or where its choice's backend says while sessions in the office are followed; a lead's in herdr. Fakes stand in
// for herdr and the office's sessions; the last test starts the new session through a real keeper and the fake claude.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import type { SessionPlace } from "../src/server/agent-source.ts";
import { AgentSources, type SessionSource } from "../src/server/agent-sources.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { openDatabase } from "../src/server/db.ts";
import { createOffice } from "../src/server/office.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { keeperRuntime, type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { Switches, switchWiring, type SwitchSource } from "../src/server/switch.ts";
import { type LiveAgent, World } from "../src/server/world.ts";
import type { CrewTree } from "../src/shared/crewtree.ts";
import type { WorldAgent } from "../src/shared/types.ts";
import { alive, until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";

const TIMING = { pollMs: 5, freeMs: 2000, handoffMs: 2000, quietMs: 60_000 };
const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };

/** The agent asked for a handoff writes it, as a real one would. */
function writesHandoff(text: string): void {
  const file = /Write a handoff for it now to (\S+\.md):/.exec(text)?.[1];
  if (file) writeFileSync(file, "Where things stand.\n");
}

/** herdr as the switch sees it; `up` false is herdr not running. */
function fakeHerdr() {
  let live: LiveAgent[] = [];
  const events: string[] = [];
  const state = { up: true, panes: 0 };
  const source: SwitchSource = {
    available: () => state.up,
    live: () => live,
    prompt: async (pane, text) => {
      events.push(`herdr prompt ${pane}`);
      writesHandoff(text);
    },
    notify: async () => {},
    createWorktree: async () => ({ paneId: "unused" }),
    startAgent: async (pane, name, harness, args) => {
      events.push(`herdr start ${pane} ${harness} ${name} ${args.slice(0, 4).join(" ")}`);
      live = [...live, { paneId: pane, harness, sessionId: `s-${pane}`, cwd: null, status: "idle", title: null, name }];
    },
    closePane: async (pane) => {
      events.push(`herdr close ${pane}`);
      live = live.filter((a) => a.paneId !== pane);
    },
    removeWorktree: async () => {},
    refresh: async () => {},
    openPane: async (_cwd, beside) => {
      const pane = `new${++state.panes}`;
      events.push(`herdr open ${pane} beside ${beside}`);
      return pane;
    },
    rename: async (pane, name) => {
      events.push(`herdr rename ${pane} ${name}`);
      live = live.map((a) => (a.paneId === pane ? { ...a, name } : a));
    },
  };
  return { source, events, state, setLive: (next: LiveAgent[]) => void (live = next) };
}

/** The office's own sessions as the composite sees them: opened with a place, started, prompted, renamed and closed. */
function fakeOffice() {
  let live: LiveAgent[] = [];
  const events: string[] = [];
  const places: Array<{ handle: string; cwd: string; place: SessionPlace | undefined }> = [];
  const prompts: Array<{ handle: string; text: string }> = [];
  const fails = new Set<string>();
  let n = 1;
  const source: SessionSource = {
    live: () => live,
    canPrompt: async (h) => live.find((l) => l.paneId === h)?.status === "idle",
    prompt: async (h, text) => {
      events.push(`office prompt ${h}`);
      prompts.push({ handle: h, text });
      writesHandoff(text);
    },
    startAgent: async (h, name, harness, args) => {
      events.push(`office start ${h} ${harness} ${name} ${args.join(" ")}`);
      if (fails.has(h)) throw new Error("its harness would not start");
      live = [...live, { paneId: h, harness, sessionId: null, cwd: places.find((p) => p.handle === h)?.cwd ?? null, status: "idle", title: null, name }];
    },
    closePane: async (h) => {
      events.push(`office close ${h}`);
      live = live.filter((a) => a.paneId !== h);
    },
    rename: async (h, name) => {
      events.push(`office rename ${h} ${name}`);
      live = live.map((a) => (a.paneId === h ? { ...a, name } : a));
    },
    inOffice: () => true,
    conversation: () => ({ entries: [], earlier: false }),
    interrupt: async () => {},
    open: (cwd, place) => {
      const handle = `sdk:${++n}`;
      places.push({ handle, cwd, place });
      events.push(`office open ${handle}`);
      return handle;
    },
    claudeProjects: async () => "",
    harnessSession: (h) => ({ sessionId: `conversation-of-${h}`, transcript: `/transcripts/${h.slice(4)}.jsonl` }),
    handleOf: () => null,
  };
  return { source, events, places, prompts, fails, setLive: (next: LiveAgent[]) => void (live = next) };
}

function officeWith(t: TestContext, opts: { preview?: boolean; db?: DatabaseSync; office?: SessionSource } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sdk-switch-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = opts.db ?? openDatabase(":memory:");
  const herdr = fakeHerdr();
  const office = fakeOffice();
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(dir, "files"), presence);
  const preview = { on: opts.preview ?? true };
  const crew = new CrewTreeStore(dir, { piStore: join(dir, "none.json") });
  const sources = new AgentSources(herdr.source, opts.office ?? office.source);
  const world: World = new World(db, sources, () => inbox.state(), undefined, undefined, { crew, ...switchWiring(() => switches) });
  const switches: Switches = new Switches(db, world, sources, dir, { timing: TIMING, office: () => preview.on });
  const live = (paneId: string, harness: LiveAgent["harness"], name: string): LiveAgent => ({ paneId, harness, sessionId: paneId.startsWith("sdk:") ? null : `s-${paneId}`, cwd: dir, status: "idle", title: null, name });
  // The office names an agent itself; a session's own name is what herdr or the office's record knows it by.
  const at = (paneId: string) => world.state().agents.find((a) => a.paneId === paneId)!;
  const byId = (id: string) => world.state().agents.find((a) => a.id === id)!;
  return { dir, db, herdr, office, world, switches, preview, crew, live, at, byId };
}

/** The guide's everyday pair, with its Claude half run in the office: what a switch of a Pi agent whose model is not known picks. */
function claudeInOffice(crew: CrewTreeStore): void {
  const tree = crew.state().tree;
  crew.save({ ...tree, fallback: { harness: "pi", model: "openai-codex/gpt-6-astra", effort: "high", backup: { harness: "claude", model: "opus", effort: "high", backend: "sdk" } } } satisfies CrewTree);
}

test("an agent the office runs is switched in the office: asked for its handoff there, its new session started there, the old one closed there, with herdr not running", async (t) => {
  const o = officeWith(t);
  o.herdr.state.up = false;
  o.office.setLive([o.live("sdk:1", "claude", "Ada")]);
  const ada = o.at("sdk:1");
  const offer = o.switches.view(o.world.state().agents).offers[ada.id]!;
  assert.equal(offer.refused, null, "herdr is not needed: neither end is its");

  const done = await o.switches.settled(o.switches.start(ada.id).id);
  assert.equal(done.step, "done", done.error ?? done.says);
  assert.deepEqual(o.office.events, [
    "office prompt sdk:1",
    "office open sdk:2",
    `office start sdk:2 pi ada-pi --model ${offer.model}:${offer.effort}`,
    "office close sdk:1",
    "office rename sdk:2 Ada",
    "office prompt sdk:2",
  ], "asked, opened, started, closed, named and briefed in the office, in the switch's order");
  assert.deepEqual(o.herdr.events, [], "nothing of it went to herdr");
  assert.deepEqual(o.office.places[0]!.place, { agentId: ada.id, teamId: ada.teamId, harness: "pi", seat: "crew" }, "opened for the agent it takes over, as crew, for Pi");
  assert.match(o.office.prompts[1]!.text, new RegExp(`You are ${ada.name} in the office now: you take over from ${ada.name}'s Claude Code session`));
  const after = o.byId(ada.id);
  assert.deepEqual([after.id, after.paneId, after.harness], [ada.id, "sdk:2", "pi"], "the same agent, now on Pi in the office");
});

test("a herdr agent whose choice runs in the office starts there while that is followed, and in a pane beside it when not; a lead's starts in herdr", async (t) => {
  for (const preview of [true, false]) {
    const o = officeWith(t, { preview });
    claudeInOffice(o.crew);
    o.herdr.setLive([o.live("p1", "pi", "bob")]);
    const bob = o.at("p1");
    const done = await o.switches.settled(o.switches.start(bob.id).id);
    assert.equal(done.step, "done", done.error ?? done.says);
    if (preview) {
      assert.deepEqual(o.herdr.events, ["herdr prompt p1", "herdr close p1"], "the old session asked and closed in herdr");
      assert.equal(o.office.events[0], "office open sdk:2");
      assert.ok(o.office.events[1]!.startsWith("office start sdk:2 claude bob-claude --model opus --effort high --settings "), "its choice, as a herdr start gives it (the office drops --settings)");
      assert.deepEqual(o.office.events.slice(2), ["office rename sdk:2 bob", "office prompt sdk:2"]);
      assert.equal(o.byId(bob.id).paneId, "sdk:2");
    } else {
      assert.deepEqual(o.office.events, [], "sessions in the office not followed: nothing opened there");
      assert.deepEqual(o.herdr.events.slice(0, 3), ["herdr prompt p1", "herdr open new1 beside p1", "herdr start new1 claude bob-claude --model opus --effort high"]);
    }
  }

  const o = officeWith(t);
  claudeInOffice(o.crew);
  o.office.setLive([o.live("sdk:1", "claude", "lea")]);
  o.db.prepare("INSERT INTO teams (id, name, lead_pane, created_at) VALUES ('t1', 'Orbit', 'sdk:1', '2026-12-20T00:00:00Z')").run();
  const lea = o.at("sdk:1");
  o.db.prepare("UPDATE world_agents SET role = 'lead', team_id = 't1' WHERE id = ?").run(lea.id);
  o.world.onChange("world");
  assert.equal(o.byId(lea.id).role, "lead");
  const done = await o.switches.settled(o.switches.start(lea.id).id);
  assert.equal(done.step, "done", done.error ?? done.says);
  assert.deepEqual(o.office.events, ["office prompt sdk:1", "office close sdk:1"], "a lead runs in the office only on v2 in its seat: its new session is herdr's");
  assert.equal(o.herdr.events[0], "herdr open new1 beside null");
  assert.equal(o.byId(lea.id).paneId, "new1");
  assert.equal((o.db.prepare("SELECT lead_pane FROM teams WHERE id = 't1'").get() as { lead_pane: string }).lead_pane, "new1", "the project's lead pane moves with it");
});

test("herdr not running refuses only a switch with a herdr end", (t) => {
  const o = officeWith(t);
  // Bob's new session would run in the office; his old pane is still herdr's to ask and close.
  claudeInOffice(o.crew);
  o.herdr.state.up = false;
  o.herdr.setLive([o.live("p1", "pi", "bob")]);
  o.office.setLive([o.live("sdk:1", "claude", "Ada")]);
  const offers = () => o.switches.view(o.world.state().agents).offers;
  assert.equal(offers()[o.at("sdk:1").id]!.refused, null, "in the office, to the office");
  assert.equal(offers()[o.at("p1").id]!.refused, "herdr is not running, and the switch goes through it", "its old pane is herdr's");
  o.preview.on = false;
  assert.equal(offers()[o.at("sdk:1").id]!.refused, "herdr is not running, and the switch goes through it", "not followed: its new session would be herdr's");
});

test("the office's switch drives its sessions too and follows the preview: an agent it runs is offered a switch with herdr off only while sessions in the office are on", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sw-office-")));
  const home = join(dir, "home");
  for (const d of [".claude/projects", ".codex/sessions", ".pi/agent/sessions"]) mkdirSync(join(home, d), { recursive: true });
  const o = createOffice({
    dir,
    startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
    herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" },
    piStore: join(dir, "no-pi.json"),
    claudeProjects: join(home, ".claude/projects"),
    usageRoots: { claude: join(home, ".claude/projects"), codex: join(home, ".codex/sessions"), pi: join(home, ".pi/agent/sessions"), claudeJson: join(home, ".claude.json") },
    stallWatch: false,
    log: () => {},
  });
  t.after(() => {
    o.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  // What the offer reads of an agent the office runs as crew on claude.
  const ada = { id: "a1", name: "Ada", harness: "claude", paneId: "sdk:0000000000000001", cwd: dir, role: "member", teamId: null, model: null } as unknown as WorldAgent;
  const refused = () => o.switches.view([ada]).offers.a1!.refused;
  assert.equal(o.herdr.available(), false);
  assert.equal(refused(), "herdr is not running, and the switch goes through it", "sessions in the office off: its new session would be herdr's");
  o.sdkPreview.set(true);
  assert.equal(refused(), null, "on: asked, started and closed in the office");
});

test("a new session the office cannot start is closed and the agent left as it was; the office's own handoff names the session's conversation", async (t) => {
  const o = officeWith(t);
  o.office.setLive([o.live("sdk:1", "claude", "Ada")]);
  const ada = o.at("sdk:1");
  o.office.fails.add("sdk:2");
  const failed = await o.switches.settled(o.switches.start(ada.id).id);
  assert.equal(failed.step, "failed");
  assert.match(failed.error ?? "", /^Pi did not start \(the office: its harness would not start\)$/);
  assert.deepEqual(o.office.events.slice(-2), [o.office.events.at(-2), "office close sdk:2"], "the new session it opened is closed");
  assert.ok(!o.office.events.includes("office close sdk:1"), "the old one is never closed");
  assert.deepEqual([o.byId(ada.id).paneId, o.byId(ada.id).harness], ["sdk:1", "claude"], "left as it was");

  o.office.fails.clear();
  const done = await o.switches.settled(o.switches.start(ada.id, { handoff: false }).id);
  assert.equal(done.step, "done", done.error ?? done.says);
  const handoff = readFileSync(done.handoff!, "utf8");
  assert.match(handoff, /\/transcripts\/1\.jsonl/, "the old session's transcript, which the office keeps off its presence");
  assert.equal(o.office.prompts.filter((p) => p.handle === "sdk:1").length, 1, "not asked: only the first switch asked it");
});

test("a herdr agent switched into the office runs there on claude, through a real keeper: the old pane closed, the brief delivered to the new session", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kw-")));
  const home = join(root, "h");
  mkdirSync(home);
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  const person = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, home, rules: RULES });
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
  const o = officeWith(t, { db, office: sdk });
  claudeInOffice(o.crew);
  o.herdr.setLive([o.live("p1", "pi", "bob")]);
  const bob = o.at("p1");

  const done = await o.switches.settled(o.switches.start(bob.id).id);
  assert.equal(done.step, "done", done.error ?? done.says);
  assert.deepEqual(o.herdr.events, ["herdr prompt p1", "herdr close p1"]);
  const after = o.byId(bob.id);
  assert.match(after.paneId ?? "", /^sdk:/);
  assert.deepEqual([after.harness, after.name], ["claude", bob.name], "the same agent, on claude in the office");
  const record = sessions.get(after.paneId!.slice(4))!;
  assert.deepEqual([record.name, record.agentId, record.seat, record.model, record.effort], ["bob", bob.id, "crew", "opus", "high"]);
  const k = readKeeperRecord(sessions.folder(record.id))!;
  assert.ok(alive(k.harness!.pid), "its claude runs under its keeper");
  const transcripts = join(home, ".claude", "projects");
  const said = () => existsSync(transcripts) ? readdirSync(transcripts, { recursive: true }).filter((f) => String(f).endsWith(".jsonl")).map((f) => readFileSync(join(transcripts, String(f)), "utf8")).join("") : "";
  await until(() => said().includes(`You are ${bob.name} in the office now`), "claude to have the brief");
});

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}
