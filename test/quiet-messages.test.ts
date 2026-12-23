// A message that needs no action starts no turn of its own: it comes with the next one, or after 9 minutes, but to an
// agent quiet for over an hour only with a turn something else starts.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Messages } from "../src/server/messages.ts";
import type { AgentSource } from "../src/server/world.ts";
import { tempDir } from "./helpers.ts";
import type { CrewReport, WorldAgent, WorldState } from "../src/shared/types.ts";

const START = Date.parse("2026-10-01T10:00:00Z");
const MINUTE = 60_000;

/** An idle lead, Alma, with one crew member, Ida; `typed` is what the lead was given, one entry per turn started. */
function office(t: TestContext, file = ":memory:") {
  const at = new Date(START).toISOString();
  const agent = (id: string, role: WorldAgent["role"]): WorldAgent => ({ id, identity: id, name: id, harness: "claude", role, teamId: "team", cwd: null, project: null, branch: null,
    status: "idle", title: null, paneId: id, taskIds: [], waitingOnYou: false, doing: null, helpers: [], model: null, sessionName: null, ran: true });
  const lead = agent("Alma", "lead"), crew = agent("Ida", "member");
  const state: WorldState = { agents: [lead, crew], teams: [{ id: "team", name: "Lantern", purpose: "", handsTo: null, path: null, branch: null, standing: true,
    worktrees: [], createdAt: at, status: "idle", blockedBy: [] }], messages: [], withFounder: [], work: [], repositories: [], herdr: "connected" };
  let db = openDatabase(file);
  db.prepare("INSERT INTO teams (id, name, created_at) VALUES ('team', 'Lantern', ?)").run(at);
  for (const a of state.agents) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, ?, ?, ?)").run(a.id, a.identity, a.name, a.teamId, a.role, at);
  let time = START;
  const typed: string[] = [];
  const source = { available: () => true, live: () => [], prompt: async (_pane: string, text: string) => { typed.push(text); }, notify: async () => {} } as unknown as AgentSource;
  const open = () => new Messages(db, source, () => state, () => new Date(time), () => {});
  let messages = open();
  t.after(() => db.close());
  return {
    lead, crew, typed,
    get messages() { return messages; },
    get db() { return db; },
    report: (over: Partial<CrewReport> = {}) => messages.report(crew, { status: "progress", changed: [], why: "Halfway through.", verified: [], ...over }),
    /** The office looks for what to type, `minute` minutes after the start. */
    at: async (minute: number) => { time = START + minute * MINUTE; await messages.deliver(state); },
    /** The whole look, as the office does it: what to type, then what waits too long. */
    look: async (minute: number) => { time = START + minute * MINUTE; await messages.deliver(state); messages.watch(state); },
    /** The office stops and starts again on the same data. */
    restart: () => { db.close(); db = openDatabase(file); messages = open(); },
    fyi: (text: string) => messages.say(crew, { to: "Alma", text, fyi: true }),
    told: () => messages.withFounder().filter((m) => m.fromOffice).map((m) => m.text),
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
  assert.equal(await say("--fyi"), "Sent to Alma, to read with their next turn: within 9 minutes, or, once they have been quiet for an hour, when something else starts one.");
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

// ── an agent quiet for over an hour ─────────────────────────────────────────────────────────────────────────────────

test("quiet for up to an hour a note comes after 9 minutes; over an hour it waits for a turn something else starts, with every note whole and in order", async (t) => {
  const o = office(t);
  await o.at(0);
  o.fyi("One.");
  await o.at(51);
  assert.equal(o.typed.length, 1, "after 9 minutes, as ever");

  const p = office(t);
  await p.at(0);
  await p.at(51);
  p.fyi("Said at 51.");
  await p.at(60);
  assert.equal(p.typed.length, 1, "at an hour exactly it still comes");

  const q = office(t);
  await q.at(0);
  await q.at(52);
  q.fyi("First.");
  await q.at(61);
  await q.at(70);
  q.report();
  await q.at(600);
  assert.equal(q.typed.length, 0, "nine hours on, nothing was started");
  q.messages.say(q.crew, { to: "Alma", text: "Which base do I use?" });
  await q.at(601);
  assert.equal(q.typed.length, 1);
  assert.match(q.typed[0]!, /First\.[\s\S]*Halfway through\.[\s\S]*Which base do I use\?/);
  assert.ok(q.messages.list().every((m) => m.deliveries.every((d) => d.state === "delivered")));
  q.fyi("After that turn.");
  await q.at(602);
  await q.at(612);
  assert.equal(q.typed.length, 2, "its hour starts over with the turn it was given");
});

test("the hour runs from the end of the last turn: a turn seen running starts it over, one asking something has not ended its turn", async (t) => {
  for (const status of ["working", "blocked"] as const) {
    const o = office(t);
    await o.at(0);
    o.lead.status = status;
    await o.at(50);
    o.lead.status = "idle";
    await o.at(100);
    o.fyi("Tests are green.");
    await o.at(130);
    assert.equal(o.typed.length, 1, status);
  }
  const o = office(t);
  await o.at(0);
  o.lead.status = "unknown";
  await o.at(50);
  o.lead.status = "offline";
  o.lead.paneId = null;
  await o.at(60);
  o.lead.status = "idle";
  o.lead.paneId = "Alma";
  o.fyi("Tests are green.");
  await o.at(80);
  assert.equal(o.typed.length, 0, "away or unreadable is not a turn");
});

test("the hour survives an office restart; an agent the office knows nothing of gets a note after 9 minutes", async (t) => {
  const o = office(t, join(tempDir(t, "quiet"), "office.sqlite"));
  await o.at(0);
  await o.at(50);
  o.restart();
  await o.at(55);
  o.fyi("Tests are green.");
  await o.at(70);
  assert.equal(o.typed.length, 0, "quiet since before the restart");

  o.db.prepare("UPDATE world_agents SET turn_ended_at = NULL").run();
  await o.at(71);
  assert.equal(o.typed.length, 1);
});

test("a turn that ended while the office was away counts from its start", async (t) => {
  const o = office(t, join(tempDir(t, "quiet"), "office.sqlite"));
  await o.at(0);
  o.lead.status = "working";
  await o.at(1);
  o.restart();
  o.lead.status = "idle";
  await o.at(100);
  o.fyi("Tests are green.");
  await o.at(115);
  assert.equal(o.typed.length, 1);
});

test("what needs action wakes an agent quiet for hours at once, as before", async (t) => {
  const says: Array<(o: ReturnType<typeof office>) => unknown> = [
    (o) => o.messages.tell("Alma", { text: "Progress?" }),
    (o) => o.messages.say(o.crew, { to: "Alma", text: "Green." }),
    (o) => o.report({ questions: "Which colour?" }),
    (o) => o.report({ status: "done", verified: ["node --test: 3 pass"] }),
    (o) => o.messages.notice("Alma", "Something changed."),
  ];
  for (const say of says) {
    const o = office(t);
    await o.at(0);
    await o.at(300);
    say(o);
    await o.at(300);
    assert.equal(o.typed.length, 1);
  }
});

test("a note that waits for a quiet agent is never told as undelivered, and does not count in or keep open an episode of others", async (t) => {
  const o = office(t);
  await o.look(0);
  await o.look(61);
  o.fyi("Tests are green.");
  await o.look(300);
  assert.deepEqual(o.told(), []);
  assert.equal(o.messages.queuedPanes({ agents: [o.lead], teams: [] } as unknown as WorldState).size, 0, "nor is its screen read for it");

  // Nothing can be typed now: what needs action is told of, alone.
  const stuck = new Messages(o.db, null, () => ({ agents: [o.lead, o.crew], teams: [] }) as unknown as WorldState, () => new Date(START + 320 * MINUTE), () => {});
  o.messages.tell("Alma", { text: "Progress?" });
  stuck.watch({ agents: [o.lead, o.crew], teams: [] } as unknown as WorldState);
  assert.equal(o.told().length, 1);
  assert.match(o.told()[0]!, /free but 1 messages have waited 20 minutes/);
  o.db.prepare("UPDATE message_deliveries SET state = 'delivered' WHERE message_id IN (SELECT id FROM messages WHERE fyi = 0)").run();
  stuck.watch({ agents: [o.lead, o.crew], teams: [] } as unknown as WorldState);
  assert.equal(o.db.prepare("SELECT resolved_at IS NOT NULL AS over FROM nudges WHERE key = 'undelivered:Alma'").get()!.over, 1, "over, though the note still waits");
});

test("removing an agent tells the sender of a note that waited, as before", async (t) => {
  const o = office(t);
  await o.at(0);
  await o.at(61);
  o.fyi("Tests are green.");
  await o.at(200);
  o.messages.removing("Alma", { agents: [o.lead, o.crew], teams: [] } as unknown as WorldState);
  assert.ok(o.messages.list().some((m) => m.fromOffice && m.deliveries.some((d) => d.agentId === "Ida") && /1 message to Alma was not delivered/.test(m.text)));
});

test("the rule is the same for every harness", async (t) => {
  for (const harness of ["claude", "codex", "pi", "manual"] as const) {
    const o = office(t);
    o.lead.harness = harness;
    await o.at(0);
    await o.at(55);
    o.fyi("Tests are green.");
    await o.at(120);
    assert.equal(o.typed.length, 0, harness);
  }
});
