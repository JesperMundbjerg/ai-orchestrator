import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { createInboxServer } from "../src/server/http.ts";
import type { SwitchSource } from "../src/server/switch.ts";

const NOTICE = "You are now the lead of your team";

/** One idle agent in a team with a lead role and no lead yet: the office appoints it at the next look. */
async function office(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "react-reentry-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, "work");
  mkdirSync(cwd);
  const live: LiveAgent[] = [{ paneId: "p1", harness: "pi", sessionId: "session-p1", cwd, status: "idle", title: null, name: null }];
  const source: SwitchSource = {
    available: () => true,
    live: () => live,
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async () => ({ paneId: "unused" }),
    startAgent: async () => {},
    closePane: async () => {},
    removeWorktree: async () => {},
    refresh: async () => {},
    openPane: async () => "unused",
    renameAgent: async () => {},
  };
  const db = openDatabase(":memory:");
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(dir, "files"), presence);
  const world = new World(db, source, () => inbox.state());
  world.crew = new CrewTreeStore(dir, { piStore: join(dir, "none.json") });
  const team = await world.createTeam({ name: "Mission Control", standing: true });
  world.updateTeam(team.id, { leadRole: "Dispatch only." });
  const agent = world.state().agents.find((a) => a.paneId === "p1")!;
  world.updateAgent(agent.id, { teamId: team.id, role: "member" });
  const notices = () => world.messages.list().filter((m) => m.fromOffice && m.text.startsWith(NOTICE));
  return { inbox, world, agent, notices };
}

test("a lead the office appoints is told once even when every change reacts at once", async (t) => {
  const o = await office(t);
  // The wiring http.ts had: every change reacts synchronously, inside the change.
  o.world.onChange = (reason) => {
    if (reason !== "activity") void o.world.react();
  };
  await o.world.react();
  assert.equal(o.world.agent(o.agent.id).role, "lead");
  assert.equal(o.notices().length, 1);
  assert.deepEqual(o.notices()[0]!.deliveries.map((d) => d.agentId), [o.agent.id]);
});

test("through the service's own wiring, a change is reacted to once, after it, with one notice", async (t) => {
  const o = await office(t);
  let reactions = 0;
  const react = o.world.react.bind(o.world);
  o.world.react = () => {
    reactions++;
    return react();
  };
  const server = createInboxServer(o.inbox, null, { port: 0, staticDir: null, world: o.world });
  t.after(() => server.close());
  // Three changes in one turn: none reacts inside the change, and they share one reaction.
  o.world.onChange("world");
  o.world.onChange("world");
  o.inbox.onChange("test");
  assert.equal(reactions, 0, "no reaction runs inside the change that asked for it");
  await flush(o.world);
  assert.equal(o.world.agent(o.agent.id).role, "lead");
  assert.equal(o.notices().length, 1);
});

/** Lets scheduled reactions start, then waits for the office to settle. */
async function flush(world: World): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await world.react();
}
