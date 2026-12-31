// Someone the office makes lead is told what a lead is told once (roster.ts, `lead:<team>` in the nudge ledger): not
// again by a reaction its own notice sets off (issue 1: hundreds of copies), and not lost or repeated by a restart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { MAX_TEXT } from "../src/server/messages.ts";
import { INBOX_BIN } from "../src/shared/pipeline-cli.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";

const pane = (paneId: string, cwd: string): LiveAgent => ({ paneId, harness: "pi", sessionId: `s-${paneId}`, cwd, status: "idle", title: null, name: null });

function office(t: { after(fn: () => void): void }) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const live = [pane("p1", "/ada"), pane("p2", "/bo")];
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(mkdtempSync(join(tmpdir(), "lead-announcement-")), "files"), presence);
  const unused = async () => { throw new Error("unused"); };
  const source: AgentSource = {
    available: () => true, live: () => live, prompt: async () => {}, notify: async () => {},
    createWorktree: unused, startAgent: unused, closePane: async () => {}, removeWorktree: unused,
  };
  /** A service start on the same database. */
  const start = () => new World(db, source, () => inbox.state());
  const told = (world: World) => world.messages.list().filter((m) => m.fromOffice && m.text.startsWith("You are now the lead of your team"));
  return { db, start, told };
}

/** A team with a role of its own (so a new lead is told it) whose lead has just left it: the office appoints another. */
async function leaderless(world: World) {
  const team = await world.createTeam({ name: "Mission Control", standing: true });
  world.updateTeam(team.id, { leadRole: "Dispatch only." });
  const [ada, bo] = world.state().agents;
  world.updateAgent(ada!.id, { teamId: team.id, role: "lead" });
  world.updateAgent(bo!.id, { teamId: team.id, role: "member" });
  world.updateAgent(ada!.id, { teamId: null });
  return { team, bo: bo! };
}

test("a lead the office appoints is told once, even when every change sets off a reaction at once", async (t) => {
  const o = office(t);
  const world = o.start();
  const { bo } = await leaderless(world);
  const before = o.told(world).length;
  // Wired the way that once flooded a new lead: each change reacts synchronously, inside the reaction that caused it.
  const pending: Array<Promise<void>> = [];
  world.onChange = () => { if (pending.length < 50) pending.push(world.react()); };
  world.state();
  assert.equal(world.agent(bo.id).role, "lead", "appointed");
  pending.push(world.react());
  while (pending.length) await pending.shift();
  assert.equal(o.told(world).length - before, 1);
  assert.equal(o.told(world).filter((m) => m.deliveries[0]!.agentId === bo.id).length, 1, "and it is the new lead who is told");
});

test("an appointment the office restarted before announcing is told after the restart, once", async (t) => {
  const o = office(t);
  let world = o.start();
  const { bo } = await leaderless(world);
  const before = o.told(world).length;
  world.state(); // appointed, not yet told: no reaction ran
  assert.equal(world.agent(bo.id).role, "lead");
  world = o.start();
  await world.react();
  assert.equal(o.told(world).length - before, 1);
  world = o.start();
  await world.react();
  await world.react();
  assert.equal(o.told(world).length - before, 1, "a second restart says nothing more");
});

test("a lead replaced and made lead again is told again; saying lead twice is not", async (t) => {
  const o = office(t);
  const world = o.start();
  const team = await world.createTeam({ name: "Mission Control", standing: true });
  world.updateTeam(team.id, { leadRole: "Dispatch only." });
  const [ada, bo] = world.state().agents;
  world.updateAgent(bo!.id, { teamId: team.id, role: "member" });
  world.updateAgent(ada!.id, { teamId: team.id, role: "lead" });
  const once = o.told(world).length;
  world.updateAgent(ada!.id, { role: "lead" });
  assert.equal(o.told(world).length, once);
  world.updateAgent(bo!.id, { role: "lead" });
  world.updateAgent(ada!.id, { role: "lead" });
  assert.equal(o.told(world).length, once + 2);
});

/**
 * Room for the next sentence in lead-protocol.md. The notice to someone made lead carries the whole protocol, and one over
 * MAX_TEXT is refused, so that lead is told nothing. It names the CLI by path, so it is measured as if the checkout lay
 * as deep as the clean copy a landing tests in (91 characters), whatever checkout runs this.
 */
const LANDING_BIN = 91;
const ROOM = 300;

test(`what someone made lead is told leaves ${ROOM} characters free under the ${MAX_TEXT} a message may have`, async (t) => {
  // A standing team's: a project's lead gets the same without the standing part.
  const o = office(t);
  const world = o.start();
  await leaderless(world);
  world.state();
  await world.react();
  const longest = Math.max(...o.told(world).map((m) => m.text.split(INBOX_BIN).join("x".repeat(LANDING_BIN)).length));
  const left = MAX_TEXT - longest;
  t.diagnostic(`${longest} characters, ${left} left for the protocol and for the team's own part together`);
  assert.ok(left >= ROOM, `${left} characters are left: shorten another sentence of lead-protocol.md before adding one`);
});
