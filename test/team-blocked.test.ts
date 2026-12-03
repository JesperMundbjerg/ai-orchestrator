// A team becoming blocked is announced once per blocked stretch (world.ts, `blocked:<team>` in the nudge ledger),
// and a restart neither repeats an announcement nor announces how things stood when it started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";

const lane = (status: LiveAgent["status"]): LiveAgent => ({ paneId: "p1", harness: "pi", sessionId: "s1", cwd: "/lead", status, title: null, name: null });

function office(t: { after(fn: () => void): void }) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  let live: LiveAgent[] = [];
  const notices: string[] = [];
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(mkdtempSync(join(tmpdir(), "team-blocked-")), "files"), presence);
  const unused = async () => { throw new Error("unused"); };
  const source: AgentSource = {
    available: () => true, live: () => live, prompt: async () => {}, notify: async (title) => void notices.push(title),
    createWorktree: unused, startAgent: unused, closePane: async () => {}, removeWorktree: unused,
  };
  /** A service start on the same database: a new World, which has not reacted yet. */
  const start = () => new World(db, source, () => inbox.state());
  return { start, notices, setLive: (next: LiveAgent[]) => void (live = next) };
}

test("a blocked team announced before a restart is not announced again after it; its next blocked stretch is", async (t) => {
  const o = office(t);
  o.setLive([lane("working")]);
  let world = o.start();
  const team = await world.createTeam({ name: "Mission Control", standing: true });
  world.updateAgent(world.state().agents[0]!.id, { teamId: team.id, role: "lead" });
  await world.react();
  o.setLive([lane("blocked")]);
  await world.react();
  assert.deepEqual(o.notices, ["Mission Control is blocked"]);

  world = o.start();
  await world.react();
  await world.react();
  assert.deepEqual(o.notices, ["Mission Control is blocked"], "the same blocked stretch, across a restart");

  o.setLive([lane("working")]);
  await world.react();
  o.setLive([lane("blocked")]);
  await world.react();
  assert.deepEqual(o.notices, ["Mission Control is blocked", "Mission Control is blocked"]);
});

test("a team that became blocked while the office was stopped is taken note of at start, not announced", async (t) => {
  const o = office(t);
  o.setLive([lane("working")]);
  let world = o.start();
  const team = await world.createTeam({ name: "Mission Control", standing: true });
  world.updateAgent(world.state().agents[0]!.id, { teamId: team.id, role: "lead" });
  await world.react();
  o.setLive([lane("blocked")]);
  world = o.start();
  await world.react();
  await world.react();
  assert.deepEqual(o.notices, []);
});
