// A message that needs no action starts no turn of its own: it comes with the next one, or after 9 minutes.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { openDatabase } from "../src/server/db.ts";
import { Messages } from "../src/server/messages.ts";
import type { AgentSource } from "../src/server/world.ts";
import type { CrewReport, WorldAgent, WorldState } from "../src/shared/types.ts";

const START = Date.parse("2026-10-01T10:00:00Z");
const MINUTE = 60_000;

/** An idle lead, Alma, with one crew member, Ida; `typed` is what the lead was given, one entry per turn started. */
function office(t: TestContext) {
  const at = new Date(START).toISOString();
  const agent = (id: string, role: WorldAgent["role"]): WorldAgent => ({ id, identity: id, name: id, harness: "claude", role, teamId: "team", cwd: null, project: null, branch: null,
    status: "idle", title: null, paneId: id, taskIds: [], waitingOnYou: false, doing: null, helpers: [], model: null, sessionName: null, ran: true });
  const lead = agent("Alma", "lead"), crew = agent("Ida", "member");
  const state: WorldState = { agents: [lead, crew], teams: [{ id: "team", name: "Lantern", purpose: "", handsTo: null, path: null, branch: null, standing: true,
    worktrees: [], createdAt: at, status: "idle", blockedBy: [] }], messages: [], withFounder: [], work: [], repositories: [], herdr: "connected" };
  const db = openDatabase(":memory:");
  db.prepare("INSERT INTO teams (id, name, created_at) VALUES ('team', 'Lantern', ?)").run(at);
  for (const a of state.agents) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, ?, ?, ?)").run(a.id, a.identity, a.name, a.teamId, a.role, at);
  let time = START;
  const typed: string[] = [];
  const source = { available: () => true, live: () => [], prompt: async (_pane: string, text: string) => { typed.push(text); }, notify: async () => {} } as unknown as AgentSource;
  const messages = new Messages(db, source, () => state, () => new Date(time), () => {});
  t.after(() => db.close());
  return {
    lead, crew, messages, typed,
    report: (over: Partial<CrewReport> = {}) => messages.report(crew, { status: "progress", changed: [], why: "Halfway through.", verified: [], ...over }),
    /** The office looks for what to type, `minute` minutes after the start. */
    at: async (minute: number) => { time = START + minute * MINUTE; await messages.deliver(state); },
  };
}

test("a progress report that asks nothing starts no turn, and arrives by 9 minutes to a lead who stays idle", async (t) => {
  const o = office(t);
  o.report();
  await o.at(0);
  await o.at(8.9);
  assert.equal(o.typed.length, 0, "it waits, and has not failed");
  assert.equal(o.messages.list()[0]!.deliveries[0]!.state, "queued");
  await o.at(9);
  assert.equal(o.typed.length, 1);
  assert.match(o.typed[0]!, /Halfway through\./);
  await o.at(20);
  assert.equal(o.typed.length, 1, "once");
});

test("a report that asks, needs something, is blocked or is done wakes an idle lead at once", async (t) => {
  for (const over of [{ questions: "Which colour?" }, { needsOutside: "A line in types.ts" }, { status: "blocked" }, { status: "done", verified: ["node --test: 3 pass"] }] satisfies Array<Partial<CrewReport>>) {
    const o = office(t);
    o.report(over);
    await o.at(0);
    assert.equal(o.typed.length, 1, JSON.stringify(over));
  }
});

test("unmarked words wake at once whatever they say, and bring the waiting report with them, in the order they were said", async (t) => {
  const o = office(t);
  o.report();
  await o.at(1);
  assert.equal(o.typed.length, 0);
  o.messages.say(o.crew, { to: "Alma", text: "FYI, no action needed: progress is fine." });
  await o.at(2);
  assert.equal(o.typed.length, 1, "one turn for both");
  assert.match(o.typed[0]!, /Halfway through\.[\s\S]*FYI, no action needed/);
  assert.ok(o.messages.list().every((m) => m.deliveries.every((d) => d.state === "delivered")));
});

test("the founder's words and the office's notices wake at once", async (t) => {
  const o = office(t);
  o.messages.tell("Alma", { text: "Progress?" });
  await o.at(0);
  assert.equal(o.typed.length, 1);
  o.messages.notice("Alma", "Something changed.");
  await o.at(0);
  assert.equal(o.typed.length, 2);
});

test("an office notice marked as needing no action comes with the next message, or after 9 minutes; an unmarked one brings it at once", async (t) => {
  const o = office(t);
  const moved = o.messages.notice("Alma", "Ida moved the pin.", { about: "pipeline" }, "fyi");
  assert.equal(moved.fyi, true);
  await o.at(8.9);
  assert.equal(o.typed.length, 0);
  o.messages.notice("Alma", "Your turn: Review.", { about: "pipeline" });
  await o.at(8.95);
  assert.equal(o.typed.length, 1, "one turn for both");
  assert.match(o.typed[0]!, /nobody needs to act on it[\s\S]*Ida moved the pin\.[\s\S]*Your turn: Review\./);
  assert.equal(o.typed[0]!.match(/nobody needs to act/g)!.length, 1);
  o.messages.notice("Alma", "Ida moved the pin again.", { about: "pipeline" }, "fyi");
  await o.at(17);
  assert.equal(o.typed.length, 1);
  await o.at(18);
  assert.match(o.typed[1]!, /^\[office notice · nobody needs to act on it\]\nIda moved the pin again\.$/);
});

test("long reports that need nothing never keep a question out of the next prompt", async (t) => {
  const o = office(t);
  for (let i = 0; i < 3; i++) o.report({ why: `Report ${i}. ${"detail ".repeat(500)}` });
  o.messages.say(o.crew, { to: "Alma", text: "Stop: which base do I use?" });
  await o.at(1);
  assert.equal(o.typed.length, 1);
  assert.match(o.typed[0]!, /Stop: which base do I use\?/);
  assert.match(o.typed[0]!, /1 more waits for your next turn/);
  await o.at(8);
  assert.equal(o.typed.length, 1, "what is left waits as before");
  await o.at(9);
  assert.match(o.typed[1]!, /Report 2\./);
});

test("a message marked fyi waits like a quiet report, says so when typed, and goes with an unmarked one", async (t) => {
  const o = office(t);
  const sent = o.messages.say(o.crew, { to: "Alma", text: "Tests are green.", fyi: true });
  assert.equal(sent.fyi, true, "the sender's receipt has the mark");
  await o.at(8.9);
  assert.equal(o.typed.length, 0);
  await o.at(9);
  assert.match(o.typed[0]!, /nobody needs to act on it[^\n]*\]\nTests are green\.$/);

  o.messages.say(o.crew, { thread: sent.thread, text: "Still green.", fyi: true });
  await o.at(10);
  assert.equal(o.typed.length, 1, "also on a thread");
  o.messages.tell("Alma", { text: "Stop." });
  await o.at(11);
  assert.equal(o.typed.length, 2);
  assert.match(o.typed[1]!, /Still green\.[\s\S]*Stop\./);
});

test("the same words with and without the mark are two different requests, and words for the founder take no mark", (t) => {
  const o = office(t);
  o.messages.say(o.crew, { to: "Alma", text: "Green.", clientId: "one" });
  assert.throws(() => o.messages.say(o.crew, { to: "Alma", text: "Green.", clientId: "one", fyi: true }));
  assert.throws(() => o.messages.say(o.crew, { to: "founder", text: "Green.", fyi: true }), /fyi is for agents/);
  const told = o.messages.say(o.crew, { to: "founder", text: "Green." });
  assert.throws(() => o.messages.say(o.crew, { thread: told.thread, text: "Still.", fyi: true }), /fyi is for agents/);
});

test("inbox say --fyi sends the mark, and only then, and its receipt says when it is read", async (t) => {
  const asked: Array<{ path?: string; body: Record<string, unknown> }> = [];
  const service = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as Record<string, unknown>;
    asked.push({ path: req.url, body });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "m1", kind: "message", fromAgentId: "Ida", teamId: null, text: "Green.", images: [], workId: null, createdAt: "", toFounder: false,
      deliveries: [{ agentId: "Alma", state: "queued", error: null, updatedAt: "" }], ...(body.fyi ? { fyi: true } : {}) }));
  });
  await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
  t.after(() => service.close());
  const env = { PATH: process.env.PATH, HOME: "/nonexistent", INBOX_URL: `http://127.0.0.1:${(service.address() as AddressInfo).port}`, HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false" };
  const say = async (...args: string[]) => (await promisify(execFile)(process.execPath, ["bin/inbox", "say", "Alma", "Green.", "--harness", "pi", "--session", "test-session", ...args], { env })).stdout.trim();
  assert.equal(await say("--fyi"), "Sent to Alma, to read with their next turn, or within 9 minutes.");
  assert.equal(await say(), "Sent to Alma.");
  assert.deepEqual(asked.map((a) => [a.path, a.body.fyi]), [["/api/agent/say", true], ["/api/agent/say", undefined]]);
});

test("on talk v2 the tag of a marked message says fyi=yes, and every other tag is as it was", async (t) => {
  const o = office(t);
  o.messages.setTalk(o.lead, 2);
  const marked = o.messages.say(o.crew, { to: "Alma", text: "Green.", fyi: true });
  const plain = o.messages.say(o.crew, { to: "Alma", text: "fyi=yes, or so I say." });
  await o.at(0);
  assert.equal(o.typed[0], `<office thread=${marked.thread} from=Ida role=crew authority=agent fyi=yes>\nGreen.\n\n<office thread=${plain.thread} from=Ida role=crew authority=agent>\nfyi=yes, or so I say.`);
});
