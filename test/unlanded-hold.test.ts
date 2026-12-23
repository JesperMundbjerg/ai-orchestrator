import { test } from "node:test";
import { officeTables } from "../src/server/schema/migrations.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type DatabaseSync as Db } from "node:sqlite";
import type { WorldAgent } from "../src/shared/types.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, InboxError, type PresenceSource } from "../src/server/inbox.ts";
import { Unlanded } from "../src/server/unlanded.ts";
import { unlandedSchema } from "../src/server/request-validation.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { createInboxServer } from "../src/server/http.ts";
import { createAgentClient, createAgentRequest } from "../src/shared/agent-client.ts";
import { OFFICE_TOOLS, runTool } from "../src/shared/office-tools.ts";
import { git, listenMade } from "./helpers.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-03-01T10:00:00Z");

/** A repository landing on `dev`, with a lead's worktree `repo-atoms`, a lane `repo-lane` and another team's `repo-other`. */
function repository() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "unlanded-hold-")));
  const origin = join(dir, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ integrationBranch: "dev" }));
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  git(root, "branch", "dev");
  git(root, "remote", "add", "origin", origin);
  git(root, "push", "-q", "origin", "main", "dev");
  const wt = (name: string, branch: string) => { const p = join(dir, name); git(root, "worktree", "add", "-q", "-b", branch, p, "dev"); return p; };
  return { root, atoms: wt("repo-atoms", "worktree-atoms"), lane: wt("repo-lane", "lane-b"), other: wt("repo-other", "worktree-other") };
}

type Status = LiveAgent["status"];

function office(db: Db = openDatabase(":memory:"), clock = { now: T0 }) {
  let live: LiveAgent[] = [];
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(mkdtempSync(join(tmpdir(), "unlanded-hold-test-")), "files"), presence);
  const none = async () => { throw new Error("not used"); };
  const source: AgentSource = { available: () => true, live: () => live, prompt: async () => {}, notify: async () => {}, createWorktree: none, startAgent: none, closePane: async () => {}, removeWorktree: none };
  const world = new World(db, source, () => inbox.state(), () => new Date(clock.now));
  return { db, inbox, world, clock, setLive: (next: LiveAgent[]) => void (live = next), live: () => live };
}

const pane = (paneId: string, cwd: string, sessionId: string, status: Status = "idle"): LiveAgent =>
  ({ paneId, harness: "pi", sessionId, cwd, status, title: null, name: null });

/** Team Atoms: its lead idles in repo-atoms and a crew member in the lane. Another team works in repo-other. */
async function scene() {
  const repo = repository();
  const o = office();
  o.setLive([pane("p1", repo.atoms, "s1")]);
  const team = o.world.state().teams[0]!;
  o.world.addWorktree(team.id, repo.lane);
  o.setLive([pane("p1", repo.atoms, "s1"), pane("p2", repo.lane, "s2"), pane("p3", repo.other, "s3")]);
  const agentAt = (cwd: string) => o.world.state().agents.find((a) => a.cwd === cwd)!;
  const lead = agentAt(repo.atoms);
  const crew = agentAt(repo.lane);
  o.world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  o.world.updateAgent(crew.id, { teamId: team.id, role: "member" });
  const stranger = agentAt(repo.other);
  const them = o.world.state().teams.find((t) => t.id === stranger.teamId)!;
  assert.notEqual(them.id, team.id, "the stranger is on another team");
  const fresh = (a: WorldAgent) => o.world.state().agents.find((x) => x.id === a.id)!;
  const set = (status: Status, which: "p1" | "p2" | "p3" = "p2") => o.setLive(o.live().map((l) => (l.paneId === which ? { ...l, status } : l)));
  const at = async (minutes: number) => { o.clock.now = T0 + minutes * MIN; await o.world.react(); };
  const clockAt = (minutes: number) => T0 + minutes * MIN;
  const said = (pattern: RegExp = /^Unlanded work: you/) => o.world.messages.list().filter((m) => m.fromOffice && pattern.test(m.text));
  const toFounder = (pattern: RegExp = /unlanded/) => o.world.messages.withFounder().filter((m) => m.toFounder && m.fromOffice && pattern.test(m.text));
  const hold = (who: WorldAgent, reason: string, minutes: number, path?: string) => o.world.unlanded.hold(fresh(who), reason, path, clockAt(minutes));
  const release = (who: WorldAgent, minutes: number, path?: string) => o.world.unlanded.release(fresh(who), path, clockAt(minutes));
  return { ...repo, ...o, team, them, lead, crew, stranger, fresh, set, at, said, toFounder, hold, release };
}

const leadMsgs = /^Unlanded work on your team/;
const heldMsgs = /^Unlanded work on hold on your team/;

test("a hold stops every stage for that state; the lead hears the reason once when it still waits after an hour, and the founder nothing", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  const answer = s.hold(s.crew, "  a snapshot\n that lands from the main checkout ", 1);
  assert.equal(answer.held!.reason, "a snapshot that lands from the main checkout", "one line");
  assert.equal(answer.held!.by, s.crew.name);
  assert.equal(answer.checkout, s.lane);
  for (const m of [15, 20, 60]) await s.at(m);
  assert.equal(s.said(/^Unlanded work/).length, 0, "nobody is told while it is young");
  for (const m of [61, 65, 300, 1000]) await s.at(m);
  assert.equal(s.said().length, 0, "the agent is not told");
  assert.equal(s.said(leadMsgs).length, 0, "nor its lead as of work left behind");
  const [told, ...more] = s.said(heldMsgs);
  assert.equal(more.length, 0, "the reason once");
  assert.deepEqual(told!.deliveries.map((d) => d.agentId), [s.lead.id]);
  assert.match(told!.text, new RegExp(`${s.lane} .*still holds 1 uncommitted file, not on dev, held by ${s.crew.name} for 60 minutes: a snapshot that lands from the main checkout\\n`));
  assert.equal(s.toFounder(/./).length, 0, "and the founder nothing");
  assert.equal(s.world.state().unlanded![0]!.held!.reason, "a snapshot that lands from the main checkout");
});

test("a hold placed after the agent was told also stops the lead and the founder", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  await s.at(15);
  assert.equal(s.said().length, 1);
  s.hold(s.crew, "must not land", 16);
  await s.at(21);
  await s.at(70);
  await s.at(400);
  assert.equal(s.said(leadMsgs).length, 0);
  assert.equal(s.toFounder(/left unlanded work/).length, 0);
  assert.equal(s.said().length, 1, "no second nudge either");
});

test("holding again with the same reason says nothing more; another reason is told an hour later, and a lead is never told of its own", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  s.hold(s.crew, "snapshot", 1);
  s.hold(s.crew, "snapshot", 2);
  s.hold(s.lead, "snapshot", 3, s.lane);
  await s.at(62);
  assert.equal(s.said(heldMsgs).length, 1);
  s.hold(s.crew, "snapshot", 63);
  await s.at(200);
  assert.equal(s.said(heldMsgs).length, 1, "the same reason is not told again");
  s.hold(s.crew, "a different reason", 201, s.lane);
  await s.at(260);
  assert.equal(s.said(heldMsgs).length, 1);
  await s.at(261);
  assert.equal(s.said(heldMsgs).length, 2);
  assert.ok(s.said(heldMsgs).some((m) => /: a different reason\n/.test(m.text)), "the new reason is told");
  s.hold(s.lead, "the lead's own", 262, s.lane);
  await s.at(1000);
  assert.equal(s.said(heldMsgs).length, 2, "a lead is not told of its own hold");
  assert.equal(s.toFounder(/./).length, 0);
});

test("any change to the state ends the hold and the clocks start over", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  s.hold(s.crew, "snapshot", 1);
  await s.at(30);
  assert.equal(s.said().length, 0);
  // An edit is a new state: the hold is gone and the agent is told about it as usual.
  writeFileSync(join(s.lane, "b.txt"), "b changed\n");
  await s.at(31);
  assert.equal(s.world.state().unlanded![0]!.held, undefined, "not held any more");
  assert.equal(s.said().length, 1, "told about the new state");
  assert.equal(s.said(leadMsgs).length, 0);
  await s.at(35);
  assert.equal(s.said(leadMsgs).length, 0, "the lead's clock runs from the new nudge");
  await s.at(36);
  assert.equal(s.said(leadMsgs).length, 1);
  assert.equal(s.said(heldMsgs).length, 0, "nothing is said of the hold that is over");
  // A new commit ends a hold just as well.
  s.hold(s.crew, "again", 150);
  git(s.lane, "add", ".");
  git(s.lane, "commit", "-qm", "b");
  await s.at(151);
  assert.equal(s.world.state().unlanded![0]!.held, undefined);
  assert.equal(s.said().length, 2);
  // Landing it clears the hold with everything else.
  s.hold(s.crew, "once more", 160);
  git(s.lane, "push", "-q", "origin", "HEAD:refs/heads/dev");
  await s.at(161);
  assert.deepEqual(s.world.state().unlanded, []);
  writeFileSync(join(s.lane, "d.txt"), "d\n");
  await s.at(162);
  assert.equal(s.world.state().unlanded![0]!.held, undefined, "the same files dirty again are a new episode, not held");
});

test("releasing a hold restores the escalation, with the clocks starting again", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  await s.at(15);
  assert.equal(s.said().length, 1);
  s.hold(s.crew, "snapshot", 16);
  await s.at(100);
  assert.equal(s.said(leadMsgs).length, 0);
  s.release(s.crew, 100);
  assert.equal(s.world.state().unlanded![0]!.held, undefined);
  await s.at(101);
  await s.at(104);
  assert.equal(s.said(leadMsgs).length, 0, "five minutes from the release");
  await s.at(105);
  assert.equal(s.said(leadMsgs).length, 1, "the lead is told");
  await s.at(159);
  assert.equal(s.toFounder(/left unlanded work/).length, 0);
  await s.at(160);
  assert.equal(s.toFounder(/left unlanded work/).length, 1, "and the founder after the hour");
  assert.equal(s.said().length, 1, "the agent is not told twice about one state");
});

test("a release before anyone was told starts the agent's fifteen minutes from the release", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  s.hold(s.crew, "snapshot", 1);
  await s.at(60);
  s.release(s.crew, 60);
  await s.at(74);
  assert.equal(s.said().length, 0);
  await s.at(75);
  const [nudge] = s.said();
  assert.ok(nudge, "told");
  assert.match(nudge!.text, /idle for 75 minutes/, "how long it really has been idle");
  assert.throws(() => s.release(s.crew, 76), (e: unknown) => e instanceof InboxError && e.code === "unlanded_not_held");
});

test("the nudge tells the agent how to hold, and the lead's message does too", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  await s.at(15);
  assert.match(s.said()[0]!.text, /bin\/inbox unlanded hold "why"/);
  assert.ok(s.said()[0]!.text.includes(`(${s.lead.name} is told the reason once if it still waits after an hour; nothing more is sent about this state)`));
  await s.at(20);
  assert.ok(s.said(leadMsgs)[0]!.text.includes(`unlanded hold "why" --path ${s.lane}`));
});

test("a hold survives a restart of the service, and a working agent's held checkout is still listed", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  s.hold(s.crew, "snapshot", 1);
  s.set("working");
  await s.at(10);
  const [listed] = s.world.state().unlanded!;
  assert.equal(listed!.held!.reason, "snapshot", "a held state is listed while its agent works");
  const again = office(s.db, s.clock);
  again.setLive(s.live());
  for (const m of [200, 400]) { s.clock.now = T0 + m * MIN; await again.world.react(); }
  s.set("idle");
  again.setLive(s.live());
  const told = () => again.world.messages.list().filter((m) => m.fromOffice && /^Unlanded work/.test(m.text));
  for (const m of [401, 410, 460]) { s.clock.now = T0 + m * MIN; await again.world.react(); }
  assert.equal(told().length, 0, "the hour counts from when the work was left alone");
  s.clock.now = T0 + 461 * MIN; await again.world.react();
  assert.equal(told().length, 1);
  const third = office(s.db, s.clock);
  third.setLive(s.live());
  for (const m of [462, 530, 600]) { s.clock.now = T0 + m * MIN; await third.world.react(); }
  assert.equal(told().length, 1, "once, also over a restart");
  assert.equal(again.world.state().unlanded![0]!.held!.reason, "snapshot");
});

test("who may hold: an agent working there, or the lead of the team whose worktree it is; nobody else", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  const refused = (fn: () => unknown) => assert.throws(fn, (e: unknown) => e instanceof InboxError && e.status === 403 && e.code === "unlanded_not_yours");
  // Another team's member, even its lead, may not.
  refused(() => s.hold(s.stranger, "not mine", 1, s.lane));
  s.world.updateAgent(s.stranger.id, { role: "lead" });
  refused(() => s.hold(s.stranger, "not mine", 1, s.lane));
  refused(() => s.release(s.stranger, 1, s.lane));
  assert.equal(s.world.state().unlanded!.filter((u) => u.held).length, 0, "a refusal holds nothing");
  // A member of the team who does not work there may not either: only its lead.
  writeFileSync(join(s.other, "x.txt"), "x\n");
  refused(() => s.hold(s.crew, "not mine", 1, s.other));
  refused(() => s.hold(s.crew, "not mine", 1, s.atoms));
  // The team's lead may hold its lane without working in it; the agent working there may hold its own.
  s.hold(s.lead, "by the lead", 2, s.lane);
  assert.equal(s.fresh(s.crew).cwd, s.lane);
  s.release(s.crew, 3);
  s.hold(s.crew, "by the agent", 4);
  assert.equal(s.world.unlanded.answer(s.fresh(s.crew), s.lane).held!.by, s.crew.name);
  // An agent that works in a worktree may hold it, whatever team it is on.
  assert.equal(s.hold(s.stranger, "my own", 5, s.other).held!.reason, "my own");
});

test("only unlanded work in a watched worktree can be held, with a reason", async () => {
  const s = await scene();
  const code = (fn: () => unknown, status: number, c: string) => assert.throws(fn, (e: unknown) => e instanceof InboxError && e.status === status && e.code === c);
  code(() => s.hold(s.crew, "nothing here", 1), 409, "unlanded_nothing");
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  code(() => s.hold(s.crew, "   ", 1), 400, "unlanded_reason");
  code(() => s.hold(s.crew, "x".repeat(301), 1), 400, "unlanded_reason");
  code(() => s.hold(s.crew, "relative", 1, "repo-lane"), 400, "unlanded_path");
  code(() => s.hold(s.crew, "gone", 1, join(s.lane, "nope")), 404, "unlanded_path");
  s.set("idle", "p2");
  s.setLive([...s.live(), pane("p4", s.root, "s4")]);
  const main = s.world.state().agents.find((a) => a.cwd === s.root)!;
  writeFileSync(join(s.root, "scratch.txt"), "x\n");
  code(() => s.hold(main, "main checkout", 1), 409, "unlanded_main");
});

test("the list is the caller's team's: watched and held entries, with how far each has been told", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  writeFileSync(join(s.other, "x.txt"), "x\n");
  await s.at(0);
  await s.at(15);
  const mine = s.world.unlanded.answer(s.fresh(s.crew));
  assert.deepEqual(mine.items.map((i) => [i.checkout, i.stage]), [[s.lane, "agent"]], "the other team's is not listed");
  s.hold(s.crew, "snapshot", 16);
  const held = s.world.unlanded.answer(s.fresh(s.lead));
  assert.equal(held.items[0]!.held!.reason, "snapshot");
  assert.equal(held.items[0]!.stage, "agent", "how far it had got is kept");
  assert.deepEqual(s.world.unlanded.answer(s.fresh(s.stranger)).items.map((i) => i.checkout), [s.other]);
});

test("migration 29 adds the hold's columns to an existing table once, keeping what was latched", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE unlanded_watch (checkout TEXT PRIMARY KEY, state_key TEXT NOT NULL, first_seen INTEGER NOT NULL, agent_at INTEGER, lead_at INTEGER, founder_at INTEGER)`);
  db.prepare("INSERT INTO unlanded_watch (checkout, state_key, first_seen, agent_at) VALUES ('/x', 'k', 1, 2)").run();
  officeTables(db);
  officeTables(db);
  const columns = (db.prepare("PRAGMA table_info(unlanded_watch)").all() as Array<{ name: string }>).map((c) => c.name);
  for (const c of ["hold_reason", "hold_by", "held_at", "resume_at"]) assert.equal(columns.filter((n) => n === c).length, 1, c);
  const row = db.prepare("SELECT * FROM unlanded_watch").get() as Record<string, unknown>;
  assert.equal(row.agent_at, 2, "what was latched is kept");
  assert.equal(row.hold_reason, null);
});

test("the request: hold needs a reason and a session; list and release do not", () => {
  const session = { harness: "pi", sessionId: "s", cwd: "/x" };
  assert.throws(() => unlandedSchema.parse({ session, action: "hold" }), /reason/);
  assert.throws(() => unlandedSchema.parse({ session, action: "hold", reason: "  " }), /reason/);
  assert.throws(() => unlandedSchema.parse({ session, action: "pause" }));
  assert.throws(() => unlandedSchema.parse({ action: "list" }));
  assert.equal(unlandedSchema.parse({ session, action: "hold", reason: "why", path: "/x" }).path, "/x");
  assert.equal(unlandedSchema.parse({ session, action: "release" }).action, "release");
  assert.equal(unlandedSchema.parse({ session, action: "list" }).action, "list");
});

test("a lead sees, holds and releases its own team's worktrees by tool; no reason, another team's worktree and the main checkout are refused", async (t) => {
  const s = await scene();
  const { server, port } = await listenMade((port) => createInboxServer(s.inbox, null, { port, staticDir: null, world: s.world }));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); });
  const baseUrl = `http://127.0.0.1:${port}`;
  let calls = 0;
  const run = async (args: Record<string, unknown>, sessionId = "s1") => {
    const session = { harness: "pi" as const, sessionId };
    const out = await runTool(OFFICE_TOOLS.find((x) => x.name === "unlanded")!, args, { client: createAgentClient({ baseUrl, session }), request: createAgentRequest({ baseUrl }), session, callId: `toolu_${++calls}` });
    return { isError: out.isError === true, text: out.text, ...JSON.parse(out.text) as { unlanded?: Array<Record<string, unknown>>; path?: string; held?: { reason: string; by: string } | false } };
  };
  for (const dir of [s.lane, s.other, s.atoms]) writeFileSync(join(dir, "b.txt"), "b\n");
  s.set("idle", "p3");
  await s.at(0);

  const seen = await run({ action: "see" });
  assert.deepEqual(seen.unlanded!.map((w) => w.path).sort(), [s.atoms, s.lane].sort(), "its own team's only");
  assert.deepEqual((await run({ action: "see", path: s.lane })).unlanded!.map((w) => [w.branch, w.uncommitted, w.members]), [["lane-b", 1, [s.crew.name]]]);

  for (const why of [undefined, "  "]) {
    const none = await run({ action: "hold", path: s.lane, ...(why === undefined ? {} : { why }) });
    assert.equal(none.isError, true); assert.match(none.text, /why is empty/);
  }
  for (const [path, says] of [[s.other, /is not yours/], [s.root, /main checkout/], ["repo-lane", /not an absolute path/]] as const) {
    const refused = await run({ action: "hold", path, why: "waits" });
    assert.equal(refused.isError, true, path); assert.match(refused.text, says);
  }
  assert.ok((await run({ action: "see" })).unlanded!.every((w) => !w.held), "a refused hold holds nothing");

  const held = await run({ action: "hold", path: s.lane, why: "waits for the founder's answer" });
  assert.equal(held.path, s.lane); assert.equal((held.held as { reason: string }).reason, "waits for the founder's answer");
  assert.equal(((await run({ action: "see", path: s.lane })).unlanded![0]!.held as { by: string }).by, s.lead.name);
  assert.equal((await run({ action: "release", path: s.other })).isError, true);
  assert.deepEqual(await run({ action: "release", path: s.lane }).then((r) => [r.isError, r.held]), [false, false]);
  assert.match((await run({ action: "release", path: s.lane })).text, /nothing is on hold/);

  // Without a path it is the lead's own worktree.
  assert.equal((await run({ action: "hold", why: "a draft" })).path, s.atoms);
});
