// Office notices on talk v2 (agent-talk DESIGN §7 step 11): a session on v2 is typed `<office kind=notice … about=X>`
// and one line naming the office's tools, never an inbox command; a v1 session is still typed today's text, which is
// what the office stores either way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { DELEGATION_RULE } from "../src/server/leadrole.ts";
import { promptV2 } from "../src/server/messages.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { Message } from "../src/shared/types.ts";
import { git } from "./helpers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The notice as typed for a session on v2: its tag says what it is about, and its body is one line with no inbox command. */
function oneLine(turn: string, about: string): string {
  const [tag, ...body] = turn.split("\n");
  assert.match(tag!, new RegExp(`^<office kind=notice thread=\\S+ from=office authority=office about=${about}>$`));
  assert.equal(body.length, 1, `one line: ${turn}`);
  assert.doesNotMatch(body[0]!, /\binbox\s+[a-z]/);
  assert.doesNotMatch(body[0]!, /\/bin\//);
  return body[0]!;
}

function typedV2(world: World, message: Message, agentId: string): string {
  const state = world.state();
  return promptV2(message, state.agents.find((a) => a.id === agentId)!, state, null);
}

/** A project worktree with one commit its idle lead has not shown the founder, in an office that types what it delivers. */
function project(t: { after(fn: () => void): void }, talk: 1 | 2) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "notices-v2-")));
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "base", root]);
  git(root, "commit", "--allow-empty", "-qm", "Base");
  const path = join(dir, "repo-video");
  git(root, "worktree", "add", "-qb", "worktree-video", path);
  let time = Date.parse("2026-06-01T00:00:00Z");
  const db = openDatabase(join(dir, "inbox.sqlite"));
  const live: LiveAgent[] = [{ paneId: "p1", sessionId: "lead", name: "lead", cwd: path, harness: "pi", status: "idle", title: null }];
  const prompts: string[] = [];
  const unused = async () => { throw new Error("not used"); };
  const source: AgentSource = {
    available: () => true, live: () => live, prompt: async (_pane, text) => { prompts.push(text); }, notify: async () => {},
    createWorktree: unused, startAgent: unused, closePane: async () => {}, removeWorktree: unused,
  };
  const inbox = new Inbox(db, join(dir, "files"), {
    available: () => true, resolvePane: () => null,
    forSession: (_h, s) => { const a = live.find((a) => a.sessionId === s); return a ? { source: "herdr", paneId: a.paneId, status: a.status, name: null, title: null, seenAt: "" } : null; },
  }, () => new Date(time));
  const world = new World(db, source, () => inbox.state(), () => new Date(time));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const lead = world.state().agents[0]!;
  if (talk === 2) world.messages.setTalk(lead, 2);
  git(path, "commit", "--allow-empty", "-qm", "Tutor-free cut");
  // The unlanded-work watch speaks about the same idle worktree; this is about the presentation reminders.
  const reminders = () => world.messages.list().filter((m) => m.fromOffice && !m.text.startsWith("Unlanded work"));
  return { world, prompts, reminders, advance: (ms: number) => { time += ms; } };
}

test("a whole idle team with unshown work: one line naming milestone, decide and say on v2; today's text on v1", async (t) => {
  const run = async (talk: 1 | 2) => {
    const p = project(t, talk);
    await p.world.react();
    p.advance(15 * MINUTE);
    await p.world.react();
    assert.equal(p.prompts.length, 1, "the reminders and the unlanded-work nudge, typed as one batch");
    return { typed: p.prompts[0]!, stored: p.reminders() };
  };
  const v1 = await run(1);
  const v2 = await run(2);
  const [reminder, unlanded, ...more] = v2.typed.split(/\n\n(?=<office )/);
  assert.equal(more.length, 0);
  assert.match(oneLine(reminder!, "team-idle"), new RegExp("^Your whole team has been idle for 5 minutes: present finished work \\(milestone\\), ask for what you need \\(decide\\), "
    + "or tell the founder what happens next \\(say\\)\\. 1 commit since you last showed the founder \\([0-9a-f]+ Tutor-free cut\\): show it \\(milestone\\), or tell the founder why it is not ready \\(say\\)\\.$"));
  assert.match(unlanded!, /^<office kind=notice thread=\S+ from=office authority=office about=unlanded>\nUnlanded work: /);
  assert.match(unlanded!, /If it must not land yet: unlanded \{action: hold, path: \S+repo-video, why\} \(nothing more is sent about this state\)\. To ask instead: say to founder\./);
  assert.doesNotMatch(unlanded!, /\binbox |\/bin\//, "a lead on v2 reads no command");
  assert.match(v1.typed, /If it must not land yet: \S*inbox unlanded hold "why"/);
  assert.match(v1.typed, /^\[office notice · 2, newest last\]\n/);
  assert.doesNotMatch(v1.typed, /<office /);
  assert.match(v1.typed, /Your whole team has been idle for 5 minutes\. Present the work \(\S*inbox milestone.*Unpresented work: 1 commit since you last showed the founder \([0-9a-f]+ Tutor-free cut\)\. Show it now with \S*inbox milestone/s);
  const sha = (m: Message) => m.text.replace(/[0-9a-f]{7,} Tutor-free cut/, "Tutor-free cut");
  assert.equal(v2.stored.length, 1);
  assert.equal(sha(v2.stored[0]!), sha(v1.stored[0]!), "the office stores today's text whichever version the lead reads");
});

/** Two sessions that can say things to each other (undelivered-gone.test.ts's office). */
function office(t: { after(fn: () => void): void }) {
  const db = openDatabase(":memory:");
  let at = Date.parse("2026-10-01T10:00:00Z");
  const unused = async () => { throw new Error("not used"); };
  const pane = (id: string): LiveAgent => ({ paneId: id, harness: "manual", sessionId: id, cwd: null, status: "idle", title: null, name: id });
  let live: LiveAgent[] = [pane("sender"), pane("sleepy"), pane("second")];
  const source: AgentSource = { available: () => true, live: () => live, prompt: unused,
    notify: async () => {}, createWorktree: unused, startAgent: unused, closePane: unused, removeWorktree: unused };
  const world = new World(db, source, () => ({ tasks: [], projects: [], items: [] }), () => new Date(at));
  t.after(() => db.close());
  const find = (paneId: string) => world.state().agents.find((a) => a.paneId === paneId)!;
  const toAgent = (id: string) => world.messages.list().filter((m) => m.fromOffice && m.deliveries.some((d) => d.agentId === id));
  return { world, find, toAgent, setLive: (ids: string[]) => { live = ids.map(pane); }, advance: (ms: number) => { at += ms; } };
}

test("an acknowledgment loop is typed about=ack-loop, in today's one line", (t) => {
  const o = office(t);
  const sender = o.find("sender");
  const sleepy = o.find("sleepy");
  o.world.messages.setTalk(sender, 2);
  for (let i = 0; i < 8; i++) {
    o.world.messages.say(i % 2 ? sleepy : sender, { to: i % 2 ? sender.name : sleepy.name, text: "Thanks, noted." });
    o.advance(MINUTE);
  }
  const [loop, ...more] = o.toAgent(sender.id);
  assert.equal(more.length, 0);
  assert.deepEqual(loop!.notice, { about: "ack-loop" });
  assert.equal(loop!.report, undefined, "nothing of the message that tripped it is carried over");
  assert.equal(oneLine(typedV2(o.world, loop!, sender.id), "ack-loop"), loop!.text, "it names no command, so v2 is typed today's text");
  assert.deepEqual(loop!.deliveries.map((d) => d.agentId).sort(), [sender.id, sleepy.id].sort(), "one notice, to both");
});

test("messages to someone gone: one line on v2 for several recipients, a line each on v1", (t) => {
  const o = office(t);
  const sender = o.find("sender");
  const [sleepy, second] = [o.find("sleepy").name, o.find("second").name];
  o.world.messages.setTalk(sender, 2);
  o.world.messages.say(sender, { to: sleepy, text: "first" });
  o.world.messages.say(sender, { to: sleepy, text: "second" });
  o.world.messages.say(sender, { to: second, text: "third" });
  o.setLive(["sender"]);
  o.advance(25 * HOUR);
  o.world.messages.watch(o.world.state());
  const [gone, ...more] = o.toAgent(sender.id);
  assert.equal(more.length, 0);
  assert.equal(gone!.text, `2 messages to ${sleepy} were not delivered: ${sleepy} is gone; re-send to whoever took over.\n`
    + `1 message to ${second} was not delivered: ${second} is gone; re-send to whoever took over.`);
  assert.equal(gone!.notice?.about, "undelivered");
  assert.equal(oneLine(typedV2(o.world, gone!, sender.id), "undelivered"), gone!.text.replace("\n", " "));
});

test("a lead the office appoints on v2 is told about=lead with the v2 brief; the stored text is today's", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const pane = (paneId: string, cwd: string): LiveAgent => ({ paneId, harness: "pi", sessionId: `s-${paneId}`, cwd, status: "idle", title: null, name: null });
  const live = [pane("p1", "/ada"), pane("p2", "/bo")];
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(mkdtempSync(join(tmpdir(), "notices-v2-lead-")), "files"), presence);
  const unused = async () => { throw new Error("unused"); };
  const source: AgentSource = { available: () => true, live: () => live, prompt: async () => {}, notify: async () => {},
    createWorktree: unused, startAgent: unused, closePane: async () => {}, removeWorktree: unused };
  const world = new World(db, source, () => inbox.state());
  const team = await world.createTeam({ name: "Mission Control", standing: true });
  world.updateTeam(team.id, { leadRole: "Dispatch only." });
  const [ada, bo] = world.state().agents;
  world.updateAgent(ada!.id, { teamId: team.id, role: "lead" });
  world.updateAgent(bo!.id, { teamId: team.id, role: "member" });
  world.messages.setTalk(bo!, 2);
  world.updateAgent(ada!.id, { teamId: null });
  world.state();
  await world.react();
  const told = world.messages.list().filter((m) => m.fromOffice && m.deliveries.some((d) => d.agentId === bo!.id) && m.notice?.about === "lead");
  assert.equal(told.length, 1);
  const notice = told[0]!;
  assert.match(notice.text, /^You are now the lead of your team\. /);
  assert.match(notice.text, /Run `[^`]*inbox team` for your crew/, "today's text, for a session that reads v1 when it is delivered");
  const turn = typedV2(world, notice, bo!.id);
  assert.match(turn, /^<office kind=notice thread=\S+ from=office authority=office about=lead>\nYou are now the lead of your team\. /);
  assert.ok(turn.includes(DELEGATION_RULE));
  assert.ok(turn.includes("Dispatch only."), "its team's own part");
  assert.doesNotMatch(turn, /\binbox\s+[a-z]/);
  assert.doesNotMatch(turn, /\/bin\//);
});
