// A page comment is not called fixed over a newer word the one who fixes it has not read (DESIGN, same words).
import "./patient.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Messages } from "../src/server/messages.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import type { AgentSource } from "../src/server/world.ts";
import type { SessionInput, WorldAgent, WorldState } from "../src/shared/types.ts";

const START = Date.parse("2026-12-22T19:00:00Z");

/** Sam leads; Hal is in one long turn, so what is said to Hal waits. One comment of the founder's, handed to Hal by name. */
async function office(t: TestContext) {
  const at = new Date(START).toISOString();
  const agent = (id: string, role: WorldAgent["role"], status: WorldAgent["status"]): WorldAgent => ({ id, identity: id, name: id, harness: "claude", role, teamId: "team", cwd: null, project: null, branch: null,
    status, title: null, paneId: id, taskIds: [], waitingOnYou: false, doing: null, helpers: [], model: null, sessionName: null, ran: true });
  const sam = agent("Sam", "lead", "idle"), hal = agent("Hal", "member", "idle"), zoe = agent("Zoe", "member", "idle");
  const state: WorldState = { agents: [sam, hal, zoe], teams: [{ id: "team", name: "Lantern", purpose: "", handsTo: null, path: null, branch: null, standing: true,
    worktrees: [], createdAt: at, status: "idle", blockedBy: [] }], messages: [], withFounder: [], work: [], repositories: [], herdr: "connected" };
  const dir = mkdtempSync(join(tmpdir(), "comment-unread-"));
  const db = openDatabase(":memory:");
  db.prepare("INSERT INTO teams (id, name, created_at) VALUES ('team', 'Lantern', ?)").run(at);
  for (const a of state.agents) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, ?, ?, ?)").run(a.id, a.identity, a.name, a.teamId, a.role, at);
  let time = START;
  const now = () => new Date(time);
  const typed: Array<{ to: string; text: string }> = [];
  let held: (() => Promise<void>) | null = null;
  /** The next prompt stays on its way until it is released. */
  const hold = () => {
    let release!: () => void, begin!: () => void;
    const released = new Promise<void>((done) => { release = done; });
    const begun = new Promise<void>((done) => { begin = done; });
    held = () => { begin(); return released; };
    return { begun, release };
  };
  const source = { available: () => true, live: () => [], prompt: async (to: string, text: string) => { typed.push({ to, text }); await held?.(); }, notify: async () => {} } as unknown as AgentSource;
  const messages = new Messages(db, source, () => state, now, () => {});
  const comments = new PageComments(db, {
    state: () => state, instruct: (team, input) => messages.instruct(team, input), message: (id) => messages.message(id),
    resolve: (s) => state.agents.find((a) => a.id === s.sessionId)!,
    takeUnread: (...a) => messages.takeUnread(...a), lastToldOf: (...a) => messages.lastToldOf(...a),
  }, join(dir, "page-comments.json"), now, { landingPollMs: 0 });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const as = (a: WorldAgent): SessionInput => ({ harness: "claude", sessionId: a.id });
  const later = (minutes = 1) => { time += minutes * 60_000; };
  const id = comments.enqueue("team", { text: "Make the shadow clearer." }).id;
  comments.sync();
  await messages.deliver(state);
  comments.sync();
  later();
  messages.say(sam, { to: "Hal", text: `Please take ${id}: the shadow must be clearer.` });
  await messages.deliver(state);
  later();
  hal.status = "working";
  typed.length = 0;
  return { sam, hal, zoe, state, messages, comments, id, typed, later, as, hold, deliver: () => messages.deliver(state),
    fixed: (who: WorldAgent = hal) => comments.setStatus(id, { status: "fixed", note: "Darker shadow", commit: "abc1234", session: as(who) }) };
}
const refusal = (run: () => unknown): string => {
  try { run(); } catch (err) { assert.equal((err as { code?: string }).code, "comment_unread", String(err)); return (err as Error).message; }
  throw new Error("expected a refusal");
};

test("a lead's message that names the comment and waits refuses fixed with its whole text, once, and is never typed", async (t) => {
  const o = await office(t);
  const long = `NEWEST from the founder on ${o.id}: both must be five times as large. ${"detail ".repeat(400)}The end.`;
  o.messages.say(o.sam, { to: "Hal", text: long });
  o.messages.say(o.sam, { to: "Hal", text: "About something else entirely." });
  await o.deliver();
  assert.equal(o.typed.length, 0, "Hal is busy");
  const why = refusal(() => o.fixed());
  assert.ok(why.includes(long), "whole");
  assert.match(why, /not founder approval/, "with who said it, as it would have been typed");
  assert.doesNotMatch(why, /something else entirely/, "only what belongs to the comment");
  assert.equal(o.comments.get(o.id).status, "delivered", "nothing was marked");
  assert.equal(o.fixed().status, "fixed", "the same command again goes through");
  o.hal.status = "idle";
  await o.deliver();
  assert.equal(o.typed.length, 1);
  assert.doesNotMatch(o.typed[0]!.text, /NEWEST/, "not a second time");
  assert.match(o.typed[0]!.text, /something else entirely/, "the other one arrives as always");
});

test("something newer still refuses again after a refusal", async (t) => {
  const o = await office(t);
  o.messages.say(o.sam, { to: "Hal", text: `First on ${o.id}.` });
  assert.match(refusal(() => o.fixed()), /First on/);
  o.later();
  o.messages.say(o.sam, { to: "Hal", text: `Second on ${o.id}.` });
  const why = refusal(() => o.fixed());
  assert.match(why, /Second on/);
  assert.doesNotMatch(why, /First on/);
  assert.equal(o.fixed().status, "fixed");
});

test("the founder's own word on the comment, which goes to the lead, refuses the one who fixes it until read", async (t) => {
  const o = await office(t);
  o.comments.reply(o.id, { text: "Also say that it is 1 to 400 in reality." });
  assert.match(refusal(() => o.fixed()), /the founder at [^\n]*:\nAlso say that it is 1 to 400 in reality\./);
  assert.equal(o.fixed().status, "fixed");
});

test("a founder's word the lead has passed on since, and that arrived, refuses nothing", async (t) => {
  const o = await office(t);
  o.comments.reply(o.id, { text: "Also say 1 to 400." });
  o.later();
  o.hal.status = "idle";
  o.messages.say(o.sam, { to: "Hal", text: `The founder adds on ${o.id}: say 1 to 400.` });
  await o.deliver();
  assert.equal(o.fixed().status, "fixed");
});

test("a lead's waiting message that does not name the comment comes too when the lead has written on the comment since, and only then", async (t) => {
  const o = await office(t);
  o.messages.say(o.sam, { to: "Hal", text: "Two places are not clear enough yet; take them before you mark it." });
  o.comments.reply(o.id, { text: "The still picture is not clear enough yet; we go on.", session: o.as(o.sam) });
  const why = refusal(() => o.fixed());
  assert.match(why, /Sam at [^\n]*:\nThe still picture is not clear enough yet/);
  assert.match(why, /take them before you mark it/);
  assert.equal(o.fixed().status, "fixed");

  const plain = await office(t);
  plain.messages.say(plain.sam, { to: "Hal", text: "Lunch is at noon." });
  assert.equal(plain.fixed().status, "fixed", "a message the office cannot tie to the comment stops nothing");
  const answered = await office(t);
  answered.comments.reply(answered.id, { text: "Hal is on it.", session: answered.as(answered.sam) });
  assert.match(refusal(() => answered.fixed()), /Sam at [^\n]*:\nHal is on it\./, "the lead's own entry refuses by itself, whatever waits");
  assert.equal(answered.fixed().status, "fixed");
});

test("a word already on its way into the session is announced once, not repeated, and its delivery is left alone", async (t) => {
  const o = await office(t);
  o.messages.say(o.sam, { to: "Hal", text: `Stop ${o.id}: it changes.` });
  const typing = o.hold();
  o.hal.status = "idle";
  const delivery = o.deliver();
  await typing.begun;
  o.hal.status = "working";
  const state = () => o.messages.list().find((m) => m.text.startsWith("Stop"))!.deliveries[0]!.state;
  assert.equal(state(), "sending");
  const why = refusal(() => o.fixed());
  assert.match(why, /already on the way to you, and reaches you after this call/);
  assert.doesNotMatch(why, /it changes/);
  assert.equal(state(), "sending");
  assert.equal(o.fixed().status, "fixed", "by the next call the session has it");
  typing.release();
  await delivery;
  assert.equal(state(), "delivered");
  assert.equal(o.typed.filter((p) => p.text.includes("it changes")).length, 1);
});

test("a message on a thread that carries the comment counts; a colleague's or the office's does not", async (t) => {
  const o = await office(t);
  const { thread } = o.messages.say(o.hal, { to: "Sam", text: `Started on ${o.id}.` });
  o.messages.say(o.sam, { thread, text: "Wait with the ring." });
  o.messages.say(o.zoe, { to: "Hal", text: `I like ${o.id}.` });
  o.messages.notice("Hal", `Something about ${o.id}.`);
  const why = refusal(() => o.fixed());
  assert.match(why, /Wait with the ring/);
  assert.doesNotMatch(why, /I like|Something about/);
});

test("the lead who marks it is refused over the founder's waiting reply; a call without a session is not", async (t) => {
  const o = await office(t);
  o.sam.status = "working";
  o.comments.reply(o.id, { text: "One more thing." });
  assert.match(refusal(() => o.fixed(o.sam)), /One more thing\./);
  assert.equal(o.comments.setStatus(o.id, { status: "fixed", note: "Done", commit: "abc1234" }).status, "fixed");
});

test("a landing script asks first: the word is given once, and the mark after the landing goes through", async (t) => {
  const o = await office(t);
  assert.deepEqual(o.comments.unread(o.id, { session: o.as(o.hal) }), { unread: null });
  o.messages.say(o.sam, { to: "Hal", text: `Stop ${o.id}: it changes.` });
  assert.match(o.comments.unread(o.id, { session: o.as(o.hal) }).unread!, /it changes/);
  assert.deepEqual(o.comments.unread(o.id, { session: o.as(o.hal) }), { unread: null });
  assert.equal(o.fixed().status, "fixed");
});

test("inbox comment unread prints the word and exits 3, and 0 when there is none", async (t) => {
  let unread: string | null = "Stop: it changes.";
  const service = createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ unread })); });
  await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
  t.after(() => service.close());
  const env = { PATH: process.env.PATH, HOME: "/nonexistent", INBOX_URL: `http://127.0.0.1:${(service.address() as AddressInfo).port}`, HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false" };
  const run = () => new Promise<{ code: number; out: string }>((done) => execFile(process.execPath, ["bin/inbox", "comment", "unread", "pc-0123456789", "--harness", "pi", "--session", "s"], { env }, (err, out) => done({ code: err ? Number(err.code) : 0, out })));
  const some = await run();
  assert.equal(some.code, 3);
  assert.match(some.out, /Stop: it changes\./);
  unread = null;
  assert.deepEqual(await run(), { code: 0, out: "Nothing unread about pc-0123456789.\n" });
});

test("a word sent about the comment after a moment is known, read or not; one before it, or about something else, is not", async (t) => {
  const o = await office(t);
  const leads = new Set(["Sam"]);
  const since = () => o.messages.toldSince("Hal", o.id, leads, mark);
  let mark = new Date(START + 1.5 * 60_000).toISOString();
  assert.equal(since(), false, "the handover came before");
  o.messages.say(o.sam, { to: "Hal", text: "Lunch is at noon." });
  o.messages.say(o.zoe, { to: "Hal", text: `I like ${o.id}.` });
  assert.equal(since(), false);
  o.messages.say(o.sam, { to: "Hal", text: `Wait with ${o.id}.` });
  assert.equal(since(), true);
  o.hal.status = "idle";
  await o.deliver();
  assert.equal(since(), true, "also once it is read");
  mark = new Date(START + 60 * 60_000).toISOString();
  assert.equal(since(), false);
});
