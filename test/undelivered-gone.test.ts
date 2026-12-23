import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDatabase } from "../src/server/db.ts";
import { Messages } from "../src/server/messages.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { WorldAgent } from "../src/shared/types.ts";

const HOUR = 3_600_000;
/** World gives a pane's record this long while nothing runs there; that is when someone not seen is gone. */
const GRACE = 24 * HOUR;
const GONE_LINE = (n: number, name: string) => `${n} message${n === 1 ? "" : "s"} to ${name} ${n === 1 ? "was" : "were"} not delivered: ${name} is gone; re-send to whoever took over.`;

function setup(t: { after: (fn: () => void) => void }, durable = false) {
  const dir = mkdtempSync(join(tmpdir(), "undelivered-gone-"));
  const file = durable ? join(dir, "office.sqlite") : ":memory:";
  let db = openDatabase(file);
  let at = Date.parse("2026-10-01T10:00:00Z");
  let available = true;
  const unused = async () => { throw new Error("not used"); };
  const pane = (id: string, status: LiveAgent["status"] = "idle"): LiveAgent => ({ paneId: id, harness: "manual", sessionId: id, cwd: null, status, title: null, name: id });
  let live: LiveAgent[] = [pane("sender"), pane("sleepy")];
  const office = new Set<string>(); // the panes that are sessions the office runs itself
  const source: AgentSource = { inOffice: (id) => office.has(id), available: () => available, live: () => live, prompt: unused,
    notify: async () => {}, createWorktree: unused, startAgent: unused, closePane: unused, removeWorktree: unused };
  let held: ReadonlySet<string> = new Set(); // agents being switched (switch.ts)
  const build = () => new World(db, source, () => ({ tasks: [], projects: [], items: [] }), () => new Date(at), undefined, { held: () => held });
  let world = build();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const find = (paneId: string): WorldAgent => world.state().agents.find((a) => a.paneId === paneId)!;
  const sender = find("sender");
  const sleepy = find("sleepy");
  /** On a standing team, so they are still listed, and can be written to, while nothing runs behind them. */
  const onTeam = (...ids: string[]) => {
    db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('crew', 'Crew', 1, '2026-10-01')").run();
    for (const id of ids) db.prepare("UPDATE world_agents SET team_id = 'crew' WHERE id = ?").run(id);
    db.prepare("UPDATE world_agents SET team_id = 'crew', role = 'lead' WHERE id = ?").run(sender.id); // nobody else is made its lead
  };
  return {
    world, db, office, onTeam, sender, sleepy,
    get messages() { return world.messages; },
    setLive: (next: LiveAgent[]) => { live = next; },
    pane,
    advance: (ms: number) => { at += ms; },
    hold: (ids: string[]) => { held = new Set(ids); },
    available: (v: boolean) => { available = v; },
    watch: () => world.messages.watch(world.state()),
    say: (text: string, to = sleepy.name) => world.messages.say(sender, { to, text }),
    deliveries: (agentId: string) => db.prepare("SELECT state, error FROM message_deliveries WHERE agent_id = ? ORDER BY rowid").all(agentId) as Array<{ state: string; error: string | null }>,
    toSender: () => (db.prepare(`SELECT m.text FROM messages m JOIN message_deliveries d ON d.message_id = m.id
      WHERE d.agent_id = ? AND m.from_office = 1 ORDER BY m.rowid`).all(sender.id) as Array<{ text: string }>).map((r) => r.text),
    restart: () => { db.close(); db = openDatabase(file); world = build(); },
  };
}

test("a recipient not seen for the grace period fails its deliveries once and tells the sender, batched", (t) => {
  const s = setup(t);
  s.say("first"); s.say("second"); s.say("third");
  s.setLive([s.pane("sender")]);
  s.advance(GRACE - HOUR);
  assert.equal(s.watch(), false, "gone only after the grace period, not before");
  assert.deepEqual(s.deliveries(s.sleepy.id).map((d) => d.state), ["queued", "queued", "queued"]);
  assert.deepEqual(s.toSender(), []);

  s.advance(2 * HOUR);
  assert.equal(s.watch(), true);
  const rows = s.deliveries(s.sleepy.id);
  assert.deepEqual(rows.map((d) => d.state), ["failed", "failed", "failed"]);
  assert.match(rows[0]!.error!, new RegExp(`${s.sleepy.name} is gone`));
  assert.deepEqual(s.toSender(), [GONE_LINE(3, s.sleepy.name)], "one notice, not one per message");

  assert.equal(s.watch(), false);
  s.advance(HOUR);
  s.watch();
  assert.equal(s.toSender().length, 1, "never told twice");
});

test("the sender gets one notice for several gone recipients, a line each", (t) => {
  const s = setup(t);
  s.setLive([s.pane("sender"), s.pane("sleepy"), s.pane("second")]);
  const second = s.world.state().agents.find((a) => a.paneId === "second")!;
  s.say("a"); s.say("b", second.name);
  s.setLive([s.pane("sender")]);
  s.advance(GRACE + HOUR);
  s.watch();
  assert.deepEqual(s.toSender(), [[GONE_LINE(1, s.sleepy.name), GONE_LINE(1, second.name)].join("\n")]);
});

test("an agent that is only busy, offline briefly or back in the same pane is never failed", (t) => {
  const s = setup(t);
  s.say("while you were busy");
  s.setLive([s.pane("sender"), s.pane("sleepy", "working")]);
  s.advance(30 * 24 * HOUR);
  assert.equal(s.watch(), false, "still running after a month, busy or not");
  s.setLive([s.pane("sender"), s.pane("sleepy", "blocked")]);
  assert.equal(s.watch(), false, "stopped at a prompt is still there");

  // Its pane vanishes, then returns inside the grace period: restarting in the same pane.
  s.setLive([s.pane("sender")]);
  s.advance(GRACE - 2 * HOUR);
  assert.equal(s.watch(), false, "offline briefly");
  s.setLive([s.pane("sender"), s.pane("sleepy")]);
  s.world.state();
  s.advance(GRACE - 2 * HOUR);
  s.setLive([s.pane("sender")]);
  assert.equal(s.watch(), false, "the clock restarts from when it was last seen");
  assert.deepEqual(s.deliveries(s.sleepy.id).map((d) => d.state), ["queued"]);
  assert.deepEqual(s.toSender(), []);
});

test("a team's offline lead keeps what waits for it, and a switching agent is held", (t) => {
  const s = setup(t);
  s.db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('project', 'Lantern', 1, ?)").run(new Date().toISOString());
  s.world.updateAgent(s.sleepy.id, { teamId: "project", role: "lead" });
  s.say("for the lead");
  s.setLive([s.pane("sender")]);
  s.advance(GRACE * 3);
  assert.equal(s.watch(), false);
  assert.deepEqual(s.deliveries(s.sleepy.id).map((d) => d.state), ["queued"]);

  s.db.prepare("UPDATE world_agents SET team_id = NULL, role = 'member' WHERE id = ?").run(s.sleepy.id); // left its team
  s.hold([s.sleepy.id]);
  assert.equal(s.watch(), false, "a switch in progress holds, not fails");
  s.hold([]);
  assert.equal(s.watch(), true);
  assert.deepEqual(s.deliveries(s.sleepy.id).map((d) => d.state), ["failed"]);
});

test("a standing team's offline member keeps what waits for it, a project's member does not", (t) => {
  const s = setup(t);
  const at = new Date().toISOString();
  s.db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('lanes', 'Lanes', 1, ?)").run(at);
  s.db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('proj', 'Project', 0, ?)").run(at);
  s.world.updateAgent(s.sleepy.id, { teamId: "lanes" });
  s.say("for the lane");
  s.setLive([s.pane("sender")]);
  s.advance(GRACE * 5);
  assert.equal(s.watch(), false, "recovered onto a replacement later, it gets this then");
  assert.deepEqual(s.deliveries(s.sleepy.id).map((d) => d.state), ["queued"]);
  s.db.prepare("UPDATE world_agents SET team_id = 'proj', role = 'member' WHERE id = ?").run(s.sleepy.id);
  assert.equal(s.watch(), true, "a project's crew member is gone once unseen for the grace period");
  assert.deepEqual(s.toSender(), [GONE_LINE(1, s.sleepy.name)]);
});

test("nothing fails while herdr cannot be read", (t) => {
  const s = setup(t);
  s.say("hello");
  s.setLive([s.pane("sender")]);
  s.advance(GRACE * 2);
  s.available(false);
  assert.equal(s.watch(), false);
  assert.deepEqual(s.deliveries(s.sleepy.id).map((d) => d.state), ["queued"]);
  s.available(true);
  assert.equal(s.watch(), true);
});

test("removing an agent tells its senders what will be dropped", (t) => {
  const s = setup(t);
  s.say("one"); s.say("two");
  s.db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('project', 'Lantern', 1, ?)").run(new Date().toISOString());
  s.world.updateAgent(s.sleepy.id, { teamId: "project" });
  s.setLive([s.pane("sender")]);
  s.world.removeAgent(s.sleepy.id);
  assert.deepEqual(s.deliveries(s.sleepy.id), [], "waiting messages are dropped with the agent");
  assert.deepEqual(s.toSender(), [GONE_LINE(2, s.sleepy.name)]);
});

test("a failed gone delivery cannot be retried, and the founder is told about their own messages", (t) => {
  const s = setup(t);
  const told = s.messages.tell(s.sleepy.id, { text: "From the founder" });
  s.setLive([s.pane("sender")]);
  s.advance(GRACE + HOUR);
  s.watch();
  assert.throws(() => s.messages.retry(told.id, s.sleepy.id), /left before it arrived/);
  const notices = s.messages.withFounder().filter((m) => m.fromOffice);
  assert.deepEqual(notices.map((m) => m.text), [GONE_LINE(1, s.sleepy.name)]);
  assert.equal(notices[0]!.toFounder, true);
  assert.deepEqual(s.toSender(), [], "no agent sent it");
});

test("old rows are swept once at startup, on a restart with the data kept", (t) => {
  const s = setup(t, true);
  s.say("ancient");
  s.advance(GRACE * 2);
  s.setLive([s.pane("sender")]);
  s.restart();
  const before = s.deliveries(s.sleepy.id);
  assert.deepEqual(before.map((d) => d.state), ["queued"]);
  assert.equal(s.watch(), true);
  assert.deepEqual(s.deliveries(s.sleepy.id).map((d) => d.state), ["failed"]);
  assert.equal(s.watch(), false);
  assert.equal(s.toSender().length, 1);
});

test("with herdr silent, one last seen in the office is judged by the office's own records; one last seen in a terminal stays unknown", (t) => {
  const s = setup(t);
  s.office.add("sender"); s.office.add("ofc");
  s.setLive([s.pane("sender"), s.pane("sleepy"), s.pane("ofc")]);
  const ofc = s.world.state().agents.find((a) => a.paneId === "ofc")!;
  const record = (state: string) => s.db.prepare(`INSERT INTO sdk_sessions (id, harness, agent_id, cwd, state, created_at, updated_at) VALUES ('s1', 'claude', ?, '/w', ?, '2026-10-01', '2026-10-01')
    ON CONFLICT (id) DO UPDATE SET state = excluded.state`).run(ofc.id, state);
  record("idle");
  s.onTeam(ofc.id, s.sleepy.id);
  s.available(false);
  s.setLive([s.pane("sender")]);

  assert.equal(s.say("still there?", ofc.name).deliveries[0]!.offline, undefined, "its session is not taken up again yet: unknown");
  record("ended");
  s.advance(2_000);
  assert.equal(s.say("and now?", ofc.name).deliveries[0]!.offline, ofc.name, "the office ended it, so it is offline");
  assert.equal(s.say("and you?").deliveries[0]!.offline, undefined, "a terminal's agent may run unseen");

  s.db.exec("UPDATE teams SET standing = 0"); // a standing team's member is never failed
  record("idle");
  s.advance(GRACE + HOUR);
  assert.equal(s.watch(), false, "not taken up again yet: not gone either");
  record("ended");
  assert.equal(s.watch(), true);
  assert.deepEqual(s.deliveries(ofc.id).map((d) => d.state), ["failed", "failed"]);
  assert.deepEqual(s.deliveries(s.sleepy.id).map((d) => d.state), ["queued"], "nothing is failed on herdr's silence");
  assert.deepEqual(s.toSender(), [GONE_LINE(2, ofc.name)]);

  s.available(true);
  assert.equal(s.watch(), true);
  assert.deepEqual(s.deliveries(s.sleepy.id).map((d) => d.state), ["failed"], "herdr answers: as before");
});

test("an agent that moves between the office and a terminal is judged by where it was seen last", (t) => {
  const s = setup(t);
  s.onTeam(s.sleepy.id);
  const seen = (inOffice: boolean) => {
    if (inOffice) s.office.add("sleepy"); else s.office.delete("sleepy");
    s.available(true);
    s.setLive([s.pane("sender"), s.pane("sleepy")]);
    s.advance(5_000);
    s.world.state();
    s.available(false);
    s.setLive([s.pane("sender")]);
    s.advance(5_000);
    return s.say("there?").deliveries[0]!.offline;
  };
  assert.deepEqual([seen(true), seen(false), seen(true)], [s.sleepy.name, undefined, s.sleepy.name]);
});

test("with herdr silent, one whose team ended leaves the office once its session there ends; one last seen in a terminal waits", (t) => {
  const s = setup(t);
  s.office.add("ofc");
  s.setLive([s.pane("sender"), s.pane("sleepy"), s.pane("ofc")]);
  const ofc = s.world.state().agents.find((a) => a.paneId === "ofc")!;
  s.db.prepare("UPDATE world_agents SET left_team_at = '2026-10-01T10:00:00Z' WHERE id IN (?, ?)").run(ofc.id, s.sleepy.id);
  s.available(false);
  s.setLive([s.pane("sender")]);
  s.world.state();
  const removed = (id: string) => Number(s.db.prepare("SELECT removed FROM world_agents WHERE id = ?").get(id)!.removed);
  assert.deepEqual([removed(ofc.id), removed(s.sleepy.id)], [1, 0]);
});
