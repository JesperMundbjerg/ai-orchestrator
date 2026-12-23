// Restarting a lead in its terminal on another talk version (src/server/sdk/move.ts `restart`): the same conversation in a
// new pane, with the office's tools and v2's brief or as before, which a lead needs before its first move into the office.
// Hardest here: what is said to it meanwhile waits, and is typed once, in the form of the session that takes it. The World,
// its messages and the inbox are real; herdr is a fake whose panes know which version their claude was started on, and whose
// claude says v2 as `inbox mcp` does, when it first lists its tools. No process, no model.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { AgentSource, LiveAgent } from "../src/server/agent-source.ts";
import { backgroundWork } from "../src/server/background-work.ts";
import { briefFlags } from "../src/server/briefs.ts";
import { InboxError } from "../src/server/errors.ts";
import { createInboxServer } from "../src/server/http.ts";
import type { PresenceSource } from "../src/server/inbox.ts";
import { Moves, type MoveOffice, type MoveOptions } from "../src/server/sdk/move.ts";
import { conversationRuns, type RestartMark, restartMarks } from "../src/server/sdk/restart-mark.ts";
import { Switches } from "../src/server/switch.ts";
import { officeToolsFlags } from "../src/server/talkflags.ts";
import { World } from "../src/server/world.ts";
import { restartButton } from "../src/ui/move.ts";
import { agentLabel } from "../src/ui/talk/status.ts";
import { listenMade, tempOffice } from "./helpers.ts";

const SID = "6f1c2b9e-0d3a-4c51-9a7e-2b8f4d0e1a33";
const session = (cwd: string) => ({ harness: "claude" as const, sessionId: SID, cwd });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const refusal = (status: number, text: RegExp) => (err: unknown) => err instanceof InboxError && err.status === status && text.test(err.message);

interface Pane { id: string; talk: 1 | 2; status: LiveAgent["status"]; shown: boolean; running: boolean }

async function office(t: TestContext, extra: Partial<MoveOptions> = {}) {
  const panes: Pane[] = [{ id: "p-0", talk: 1, status: "idle", shown: true, running: true }];
  const presence: PresenceSource = {
    available: () => true,
    forSession: (_h, sessionId) => {
      const p = panes.find((x) => x.shown && x.running);
      return p && sessionId === SID ? { source: "herdr", paneId: p.id, status: p.status, name: null, title: null, seenAt: "" } : null;
    },
    resolvePane: () => null,
  };
  const { dir, db, inbox } = tempOffice(t, { prefix: "talk-restart", presence });
  const cwd = join(dir, "orbit");
  mkdirSync(cwd);
  const calls: string[] = [];
  const typed: Array<{ pane: string; talk: 1 | 2; text: string }> = [];
  const wrong: string[] = [];
  /** What the next starts do; `at` runs at each stage of a restart. */
  const does = { fails: [] as Array<"start" | "tools" | null>, delay: async () => {}, at: async (_stage: string) => {}, work: [] as string[] | null, asks: [] as boolean[], closeFails: false, taking: null as Promise<void> | null };
  const stage = async (name: string) => { calls.push(name); await does.at(name); await does.delay(); };
  const none = async () => { throw new Error("not in this test"); };
  const herdr: AgentSource & NonNullable<MoveOptions["terminal"]> = {
    available: () => true,
    live: () => [
      { paneId: "p-crew", harness: "claude", sessionId: "crew", cwd: join(dir, "crew"), status: "idle", title: null, name: "crew" },
      ...panes.filter((p) => p.shown && p.running).map((p): LiveAgent => ({ paneId: p.id, harness: "claude", sessionId: SID, cwd, status: p.status, title: null, name: "lead-orbit" })),
    ],
    canPrompt: async (id) => { await does.delay(); return id === "p-crew" || panes.find((p) => p.id === id)?.status === "idle"; },
    // A pane herdr shows no agent in is asked too: whether a claude is in front there.
    workIn: async (id) => {
      const pane = panes.find((p) => p.id === id);
      if (pane && !pane.shown) return pane.running ? [] : null;
      await stage("work");
      return does.work;
    },
    screen: async (id) => screens.get(id) ?? [],
    prompt: async (id, text) => {
      if (id === "p-crew") return;
      const pane = panes.find((p) => p.id === id);
      if (!pane?.running) { wrong.push(`typed into ${id}, which runs nothing`); throw new Error("no such pane"); }
      if (does.taking) await does.taking;
      if (!pane.running) { wrong.push(`${id} closed while it was typed into`); throw new Error("the pane is gone"); }
      typed.push({ pane: id, talk: pane.talk, text });
      pane.status = "working";
      await does.delay();
      setTimeout(() => (pane.status = "idle"), 1);
    },
    notify: async () => {},
    createWorktree: none, removeWorktree: none,
    openPane: async () => { await stage("open"); panes.push({ id: `p-${panes.length}`, talk: 1, status: "idle", shown: false, running: false }); return panes.at(-1)!.id; },
    startAgent: async (id, name, _harness, args) => {
      assert.equal(name, "lead-orbit");
      if (panes.some((p) => p.running)) wrong.push("two processes on one conversation");
      const pane = panes.find((p) => p.id === id)!;
      pane.talk = args.includes("--mcp-config") ? 2 : 1;
      pane.running = true;
      started.push(args);
      const fails = does.fails.shift();
      const asks = does.asks.shift();
      await stage("start");
      if (fails === "start") { pane.running = false; throw new Error("herdr gave up waiting"); }
      if (asks) { pane.status = "blocked"; pane.shown = true; screens.set(id, ["Something new?", "❯ 1. One", "2. Two"]); await stage("asks"); return; }
      // Claude lists its tools before herdr shows the session: the office must know it all the same.
      if (pane.talk === 2 && fails !== "tools") world.messages.setTalk(world.resolve(session(cwd)), 2);
      await stage("started");
      pane.shown = true;
    },
    closePane: async (id) => {
      await stage(`close ${id}`);
      if (does.closeFails) throw new Error("herdr: no");
      const pane = panes.find((p) => p.id === id)!;
      pane.running = pane.shown = false;
    },
  };
  const started: string[][] = [];
  const screens = new Map<string, string[]>();
  const told: Array<{ agentId: string; title: string; body: string }> = [];
  /** A person answers the question in the pane: its claude is ready, and its tools join when it has any (`tools`). */
  const answer = (id: string, tools = true) => {
    const pane = panes.find((p) => p.id === id)!;
    pane.status = "idle";
    screens.delete(id);
    if (pane.talk === 2 && tools) world.messages.setTalk(world.resolve(session(cwd)), 2);
  };
  let moves!: Moves;
  const preview = { on: true };
  const world = new World(db, herdr, () => inbox.state(), undefined, undefined, { replies: inbox, moves: () => moves });
  const recorded = { yes: true };
  const switching = new Set<string>();
  const model: { model: unknown; effort: unknown } = { model: { id: "claude-opus-5-6" }, effort: { current: "medium" } };
  // The mark on disk, as the next office finds it; and whether a process has the conversation, herdr showing it or not.
  const disk = { mark: null as RestartMark | null };
  const runs = { says: async (): Promise<"runs" | "no" | { unsure: string }> => (panes.some((p) => p.running) ? "runs" : "no") };
  const boot = { at: 0 };
  const newMoves = () => new Moves({
    terminal: herdr, office: { recorded: async () => recorded.yes } as unknown as MoveOffice,
    agents: () => world.state().agents.map((a) => (a.role === "lead" ? { ...a, ...model } as typeof a : a)),
    preview: () => preview.on, held: () => switching, talk: (id) => world.messages.talkOf(id), setTalk: (id, talk) => void world.messages.setTalk({ id }, talk),
    typing: (id) => world.messages.typing(id), brief: (_id, _cwd, talk) => `Brief on v${talk}.`,
    changed: () => { world.invalidate(); void world.react(); }, readsMs: 60, steadyMs: 0, askedMs: 1, tell: (said) => void told.push(said), goneMs: 200, pollMs: 1, quietMs: 5, booted: () => boot.at,
    marks: { read: () => (disk.mark ? { ...disk.mark } : null), write: (m) => { calls.push("mark"); disk.mark = { ...m }; }, clear: () => { disk.mark = null; } },
    runs: () => runs.says(), ...extra,
  });
  moves = newMoves();
  t.after(() => moves.stop());
  /** The office that ran is gone, and a new one starts on the same disk. */
  const nextOffice = () => { moves = newMoves(); return moves.unfinished(); };
  const team = await world.createTeam({ name: "Orbit", standing: true });
  const at = (pane: string) => world.state().agents.find((a) => a.paneId === pane)!;
  const id = at("p-0").id;
  world.updateAgent(id, { teamId: team.id, role: "lead" });
  world.updateAgent(at("p-crew").id, { teamId: team.id, role: "member" });
  const lead = () => world.state().agents.find((a) => a.id === id)!;
  let said = 0;
  /** One more message to the lead, its text a word of its own. */
  const say = () => { const word = `word${++said}x`; world.messages.say(at("p-crew"), { to: lead().name, text: word }); return word; };
  /** Everything said was typed once, in the form of the session that took it, with nothing left waiting. */
  const settle = async () => {
    for (let i = 0; i < 400; i++) {
      await world.react();
      await wait(1);
      if (!db.prepare("SELECT 1 FROM message_deliveries WHERE agent_id = ? AND state IN ('queued', 'sending') UNION ALL SELECT 1 FROM replies WHERE state = 'queued'").get(id)) break;
    }
    assert.deepEqual(wrong, []);
    for (let n = 1; n <= said; n++) assert.equal(typed.filter((x) => x.text.includes(`word${n}x`)).length, 1, `word${n}x typed once`);
    for (const x of typed) assert.match(x.text, x.talk === 2 ? /^<office / : /^\[(?:office|Review inbox)/, `v${x.talk} in ${x.pane}: ${x.text.slice(0, 60)}`);
    assert.equal(db.prepare("SELECT count(*) AS n FROM message_deliveries WHERE agent_id = ? AND state != 'delivered'").get(id)!.n, 0);
  };
  return { screens, told, answer, get moves() { return moves; }, nextOffice, disk, runs, boot, cwd, db, inbox, world, panes, calls, typed, started, does, preview, recorded, switching, model, id, lead, say, settle };
}

test("a lead is restarted with the office's tools and v2's brief, and back without: the same conversation, name, model and effort", async (t) => {
  const o = await office(t);
  assert.equal(o.lead().capabilities?.restartTalk, 2);
  assert.equal(o.lead().capabilities?.move, undefined, "no move into the office before");
  assert.deepEqual(await o.moves.restart(o.id, 2), { agentId: o.id, talk: 2 });
  assert.deepEqual(o.calls, ["work", "mark", "close p-0", "open", "mark", "start", "started"]);
  const same = ["--model", "claude-opus-5-6", "--effort", "medium"];
  const resumed = ["--resume", SID, "--system-prompt-snapshot", "off"];
  assert.deepEqual(o.started[0], [...same, ...briefFlags("claude", o.cwd, "Brief on v2.", 2), ...resumed]);
  assert.ok(officeToolsFlags().every((f) => o.started[0]!.includes(f)));
  assert.deepEqual([o.lead().id, o.lead().role, o.lead().paneId, o.world.messages.talkOf(o.id)], [o.id, "lead", "p-1", 2]);
  assert.deepEqual([o.lead().capabilities?.restartTalk, o.lead().capabilities?.move], [1, "office"], "the way back, and the way on");
  assert.deepEqual([o.lead().model?.id, o.lead().effort?.current], ["claude-opus-5-6", "medium"], "known at once, before its first reply: what it was started with, so a move right after keeps it");

  o.preview.on = false;
  o.world.invalidate();
  assert.equal(o.lead().capabilities?.restartTalk, 1, "the way back does not hang on the setting");
  assert.deepEqual(await o.moves.restart(o.id, 1), { agentId: o.id, talk: 1 });
  assert.deepEqual(o.started[1], [...same, ...briefFlags("claude", o.cwd, "Brief on v1.", 1), ...resumed]);
  assert.ok(!o.started[1]!.includes("--mcp-config"));
  assert.deepEqual([o.lead().paneId, o.world.messages.talkOf(o.id), o.lead().capabilities?.restartTalk], ["p-2", 1, undefined]);
});

for (const [what, from, to, fails] of [
  ["to v2", 1, 2, []], ["back to v1", 2, 1, []],
  ["to v2, which does not start", 1, 2, ["start"]], ["to v2, whose tools never answer", 1, 2, ["tools"]], ["back to v1, which does not start", 2, 1, ["start"]],
] as const) {
  test(`what is said at any stage of a restart ${what} waits and is typed once, in the form of the session that takes it`, async (t) => {
    const o = await office(t);
    if (from === 2) await o.moves.restart(o.id, 2);
    const item = o.inbox.submit({ session: session(o.cwd), item: { type: "milestone", fixed: "Fixed.", title: "Look at this" } });
    o.say();
    await o.settle();
    const before = o.typed.length;
    o.does.fails = [...fails];
    let answered = false;
    o.does.at = async (stage) => {
      o.say();
      // The founder answers in the middle, and the new session's own hook asks for answers as it starts.
      if (stage === "open" && !answered) { answered = true; o.inbox.answer(item.itemId, { revision: 1, action: "accept", text: "Goodwork." }); }
      assert.equal(o.moves.restarting(session(o.cwd)), o.id);
      assert.deepEqual(o.world.collectMessages(session(o.cwd), "boundary"), [], "nor is anything handed over");
      await o.world.react();
      assert.equal(o.typed.length, before, `${stage}: nothing is typed`);
    };
    const done = o.moves.restart(o.id, to);
    if (fails.length) await assert.rejects(done, refusal(502, /was not restarted \(.*\), so it runs in its terminal as before, in the same conversation/));
    else await done;
    o.does.at = async () => {};
    o.say();
    await o.settle();
    const now = fails.length ? from : to;
    assert.ok(o.typed.slice(before).every((x) => x.talk === now));
    assert.equal(o.typed.filter((x) => x.text.includes("Goodwork.")).length, 1, "the founder's answer too");
    assert.equal(o.world.messages.talkOf(o.id), now);
    assert.equal(o.panes.filter((p) => p.running).length, 1);
    assert.equal(o.moves.restarting(session(o.cwd)), null);
  });
}

test("messages at random moments while the lead goes to v2 and back, some starts failing: each typed once, in the right form", async (t) => {
  // A generator of its own, so a failure is the same one the next time.
  let seed = 20261222;
  const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const o = await office(t, { readsMs: 15 });
  o.does.delay = () => wait(random() * 3);
  let on = true;
  const talkers = [0, 1].map(async () => {
    while (on) {
      if (random() < 0.5) o.say();
      void o.world.react();
      await wait(random() * 4);
    }
  });
  let went = 0;
  let failed = 0;
  let busy = 0;
  for (let i = 0; i < 60 || went < 12; i++) {
    assert.ok(i < 600, `only ${went} restarts went through`);
    o.does.fails = random() < 0.3 ? [random() < 0.5 ? "start" : "tools"] : [];
    try {
      await o.moves.restart(o.id, o.world.messages.talkOf(o.id) === 2 ? 1 : 2);
      went++;
    } catch (err) {
      const { status, message } = err as InboxError;
      if (status === 409) { assert.match(message, /is working|is typing/); busy++; } else { assert.match(message, /as before/); failed++; }
    }
    await wait(random() * 5);
  }
  on = false;
  await Promise.all(talkers);
  o.does.delay = async () => {};
  await o.settle();
  t.diagnostic(`${went} restarts, ${failed} that came back, ${busy} refused while it worked, ${o.typed.length} turns typed`);
  assert.ok(failed > 0 && busy > 0);
});

test("a message on its way into the pane, which herdr still shows as free, refuses the restart and arrives once", async (t) => {
  const o = await office(t);
  let arrive!: () => void;
  o.does.taking = new Promise((r) => (arrive = r));
  o.say();
  const typing = o.world.react();
  for (let i = 0; i < 200 && !o.world.messages.typing(o.id); i++) await wait(1);
  await assert.rejects(o.moves.restart(o.id, 2), refusal(409, /is working/));
  arrive();
  await typing;
  o.does.taking = null;
  await o.settle();
  assert.deepEqual([o.typed.length, o.started.length], [1, 0]);
});

test("everything that can refuse is asked before the pane closes", async (t) => {
  const o = await office(t);
  const no = async (talk: 1 | 2, why: RegExp, change: () => void, back: () => void) => {
    change();
    o.world.invalidate();
    await assert.rejects(o.moves.restart(o.id, talk), refusal(409, why));
    back();
    assert.ok(!o.calls.some((c) => c.startsWith("close")) && o.started.length === 0, `${why}: its terminal untouched`);
    assert.deepEqual([...o.moves.holding()], [], "and its messages go on");
  };
  const nothing = () => {};
  await no(2, /turn them on in Settings/, () => (o.preview.on = false), () => (o.preview.on = true));
  await no(1, /without the office's tools already/, nothing, nothing);
  await no(2, /is working/, () => (o.panes[0]!.status = "working"), () => (o.panes[0]!.status = "idle"));
  await no(2, /waiting on you/, () => (o.panes[0]!.status = "blocked"), () => (o.panes[0]!.status = "idle"));
  await no(2, /switched to another harness/, () => o.switching.add(o.id), () => o.switching.clear());
  await no(2, /no record of/, () => (o.recorded.yes = false), () => (o.recorded.yes = true));
  await no(2, /does not know which effort/, () => (o.model.effort = undefined), () => (o.model.effort = { current: "medium" }));
  await no(2, /does not know which model/, () => (o.model.model = null), () => (o.model.model = { id: "claude-opus-5-6" }));
  await no(2, /still runs npm \(pid 7\), which would stop with its pane/, () => (o.does.work = ["npm (pid 7)"]), () => (o.does.work = []));
  await no(2, /cannot see what .* runs in the background/, () => (o.does.work = null), () => (o.does.work = []));
  // It takes up a prompt of the founder's own after the first checks.
  await no(2, /is working/, () => (o.does.at = async () => void (o.panes[0]!.status = "working")), () => { o.does.at = async () => {}; o.panes[0]!.status = "idle"; });
  await assert.rejects(o.moves.restart("nobody", 2), refusal(404, /no such agent/));
  await assert.rejects(o.moves.restart(o.world.state().agents.find((a) => a.role !== "lead")!.id, 2), refusal(409, /is not a lead on Claude/));

  o.does.closeFails = true;
  await assert.rejects(o.moves.restart(o.id, 2), refusal(502, /it stays in its terminal/));
  assert.equal(o.started.length, 0);
  assert.equal(o.world.messages.talkOf(o.id), 1);
});

test("one restart at a time, no switch meanwhile, and Opus above high comes down to high", async (t) => {
  const o = await office(t);
  o.model.effort = { current: "max" };
  let second: Promise<unknown> | undefined;
  const switches = new Switches(o.db, o.world, null, o.cwd);
  o.does.at = async (stage) => {
    if (stage !== "open") return;
    assert.throws(() => switches.start(o.id), refusal(409, /is being restarted; switch it once that is done/));
    second = assert.rejects(o.moves.restart(o.world.state().agents.find((a) => a.role !== "lead")!.id, 2), refusal(409, /is being restarted; one at a time/));
  };
  await o.moves.restart(o.id, 2);
  await second;
  assert.ok(second);
  assert.deepEqual(o.started[0]!.slice(0, 4), ["--model", "claude-opus-5-6", "--effort", "high"]);
});

test("over HTTP: the restart, and a session being restarted is handed none of the founder's answers", async (t) => {
  const o = await office(t);
  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world, moves: o.moves }));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const post = async (path: string, body: unknown) => {
    const r = await fetch(`http://localhost:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return [r.status, await r.json()] as [number, unknown];
  };
  const { itemId } = o.inbox.submit({ session: session(o.cwd), item: { type: "milestone", fixed: "Fixed.", title: "Look at this" } });
  let asked: [number, unknown] | undefined;
  o.does.at = async (stage) => {
    if (stage === "open") o.inbox.answer(itemId, { revision: 1, action: "accept", text: "Goodwork." });
    if (stage === "started") asked = await post("/api/agent/replies", { session: session(o.cwd), mode: "boundary" });
  };
  assert.equal((await post(`/api/world/agents/${o.id}/talk`, { talk: 3 }))[0], 400);
  assert.deepEqual(await post(`/api/world/agents/${o.id}/talk`, { talk: 2 }), [200, { agentId: o.id, talk: 2 }]);
  assert.deepEqual(asked, [200, []]);
  await o.settle();
  assert.equal(o.typed.filter((x) => x.talk === 2 && x.text.includes("Goodwork.")).length, 1);
});

test("what a claude runs in the background is told from what it keeps for itself, and is never shown as typed", () => {
  const table = [
    " 100     1 claude --resume x",
    " 201   100 caffeinate -i -t 300",
    " 202   100 node /x/ai-orchestrator/bin/inbox statusline",
    " 203   100 node /x/ai-orchestrator/bin/inbox mcp",
    ` 204   100 /bin/sh -c exec 3<&0; "$@" & watcher=$!; (read -r _ <&3; kill 0) & wait $watcher sh /opt/homebrew/bin/git -c protocol.ext.allow=never cat-file --batch`,
    ` 205   100 osascript -e tell application "Terminal" to name of current settings of front window`,
    " 206   204 /opt/homebrew/bin/git -c protocol.ext.allow=never cat-file --batch",
    " 301   100 /bin/zsh -c source /x/.claude/shell-snapshots/snapshot-zsh-a.sh 2>/dev/null || true && eval 'TOKEN=hunter2 ./serve'",
    " 302   100 npm run dev",
    " 303   301 ./serve",
    " 304   999 npm run other",
  ].join("\n");
  assert.deepEqual(backgroundWork(table, 100), ["a shell command (pid 301)", "npm (pid 302)"]);
  assert.deepEqual(backgroundWork(table, 5), []);
});

test("the restart button follows the capability alone, and is enabled only while the lead is free", () => {
  const lead = (over: object) => ({ name: "Ada", status: "idle" as const, capabilities: {}, ...over });
  assert.equal(restartButton(lead({})), null);
  assert.deepEqual([restartButton(lead({ capabilities: { restartTalk: 2 } }))?.label, restartButton(lead({ capabilities: { restartTalk: 1 } }))?.label], ["Restart with the office's tools", "Restart without the office's tools"]);
  assert.equal(restartButton(lead({ status: "working", capabilities: { restartTalk: 2 } }))?.enabled, false);
});

/** The office is gone at `stage` of a restart to `to`: killed (its restart stops where it stands), or stopped in order. */
async function goneAt(o: Awaited<ReturnType<typeof office>>, stage: string, to: 1 | 2, how: "killed" | "stopped"): Promise<void> {
  let reached = () => {};
  const there = new Promise<void>((r) => (reached = r));
  o.does.at = async (at) => {
    if (at !== stage) return;
    reached();
    if (how === "killed") await new Promise(() => {});
    o.moves.stop();
  };
  const restart = o.moves.restart(o.id, to).then(() => {}, () => {});
  await there;
  if (how === "stopped") await restart;
  o.does.at = async () => {};
}

for (const to of [2, 1] as const) {
  for (const how of ["killed", "stopped"] as const) {
    for (const stage of ["open", "start"] as const) {
      test(`the office ${how} at "${stage}" while a lead goes to v${to}: the next one resumes it once, as it was, and what was said is typed once`, async (t) => {
        const o = await office(t);
        const was = to === 2 ? 1 : 2;
        if (was === 2) await o.moves.restart(o.id, 2);
        await goneAt(o, stage, to, how);
        assert.equal(o.disk.mark?.sessionId, SID);
        // Killed before herdr was asked to start it: nothing runs. Stopped in order: herdr had the request, or it was never made.
        for (const p of o.panes) if (how === "killed") p.running = p.shown = false;
        if (how === "stopped" && stage === "start") o.panes.at(-1)!.running = o.panes.at(-1)!.shown = false;
        const starts = o.started.length;
        o.say();
        const next = o.nextOffice();
        assert.equal(o.moves.restarting(session(o.cwd)), o.id, "its messages wait from the first moment");
        await assert.rejects(o.moves.restart(o.id, to), refusal(409, /is being restarted; one at a time/));
        const said = await next;
        assert.match(said!.title, /runs again as before/);
        assert.equal(o.started.length, starts + 1);
        assert.deepEqual(o.started.at(-1), ["--model", "claude-opus-5-6", "--effort", "medium", ...briefFlags("claude", o.cwd, `Brief on v${was}.`, was), "--resume", SID, "--system-prompt-snapshot", "off"]);
        assert.equal(o.world.messages.talkOf(o.id), was);
        assert.equal(o.disk.mark, null);
        assert.equal(await o.nextOffice(), null, "once");
        o.say();
        await o.settle();
        assert.equal(o.panes.filter((p) => p.running).length, 1);
      });
    }
  }
}

test("a restart the office was stopped in whose lead runs after all is left alone, and told", async (t) => {
  // Its old pane was never closed; and the new one started, which herdr does not show yet, only the Mac's processes.
  for (const stage of ["close p-0", "started"]) {
    const o = await office(t);
    await goneAt(o, stage, 2, "killed");
    const starts = o.started.length;
    // herdr shows the new one a moment later.
    setTimeout(() => { for (const p of o.panes) if (p.running) p.shown = true; }, 25);
    const said = await o.nextOffice();
    assert.match(said!.title, /runs after a cut restart/, stage);
    assert.equal(o.started.length, starts);
    assert.equal(o.disk.mark, null);
    assert.equal(o.panes.filter((p) => p.running).length, 1);
  }
});

test("a pane still closing, or a claude still starting, is waited for before the office is sure", async (t) => {
  const closing = await office(t);
  await goneAt(closing, "close p-0", 2, "killed");
  let looks = 0;
  closing.runs.says = async () => { if (++looks === 1) { closing.panes[0]!.running = closing.panes[0]!.shown = false; return "runs"; } return "no"; };
  closing.panes[0]!.shown = false;
  assert.match((await closing.nextOffice())!.title, /runs again as before/);
  assert.equal(looks, 3, "two looks in a row that see nothing");

  const starting = await office(t);
  await goneAt(starting, "start", 2, "killed");
  const pane = starting.panes.at(-1)!;
  pane.running = false;
  let seen = 0;
  starting.runs.says = async () => { if (++seen === 1) { pane.running = pane.shown = true; return "no"; } return "runs"; };
  const starts = starting.started.length;
  assert.match((await starting.nextOffice())!.title, /runs after a cut restart/);
  assert.equal(starting.started.length, starts, "never two on one conversation");
});

test("when the office cannot be sure nothing runs the conversation it starts nothing, and says so", async (t) => {
  const unsure: Array<[string, (o: Awaited<ReturnType<typeof office>>) => void, RegExp]> = [
    ["a claude it cannot tell", (o) => { o.runs.says = async () => ({ unsure: "a claude (pid 7) runs in its checkout" }); }, /a claude \(pid 7\) runs in its checkout/],
    ["the Mac restarted since", (o) => { o.boot.at = Date.now() + 1; }, /the Mac has restarted since/],
    ["its new pane is old", (o) => { o.disk.mark!.at -= 60 * 60_000; }, /someone may be using it/],
  ];
  for (const [what, make, says] of unsure) {
    const o = await office(t);
    await goneAt(o, "start", 2, "killed");
    for (const p of o.panes) p.running = p.shown = false;
    make(o);
    const calls = o.calls.length;
    const said = await o.nextOffice();
    assert.match(said!.title, /may not be running/, what);
    assert.match(said!.body, says);
    assert.match(said!.body, /claude --resume/);
    assert.deepEqual(o.calls.slice(calls), [], "nothing closed, opened or started");
    assert.equal(o.disk.mark, null);
  }
});

test("an office stopped while it resumes such a lead leaves it to no third try", async (t) => {
  const o = await office(t);
  await goneAt(o, "open", 2, "killed");
  let reached = () => {};
  const there = new Promise<void>((r) => (reached = r));
  o.does.at = async (at) => { if (at === "open") { reached(); await new Promise(() => {}); } };
  void o.nextOffice();
  await there;
  o.does.at = async () => {};
  const starts = o.started.length;
  assert.match((await o.nextOffice())!.title, /is not running/);
  assert.equal(o.started.length, starts);
  assert.equal(o.disk.mark, null);
});

test("a mark that cannot be written refuses the restart before the pane closes; one that ends leaves none", async (t) => {
  const o = await office(t, { marks: { read: () => null, write: () => { throw new Error("disk full"); }, clear: () => {} } });
  await assert.rejects(o.moves.restart(o.id, 2), /disk full/);
  assert.ok(!o.calls.some((c) => c.startsWith("close")));
  const p = await office(t);
  p.does.fails = ["start"];
  await assert.rejects(p.moves.restart(p.id, 2));
  assert.equal(p.disk.mark, null);
  const marks = restartMarks(p.cwd);
  assert.equal(marks.read(), null);
  const mark: RestartMark = { agentId: "a", name: "n", cwd: "/c", sessionId: SID, model: null, effort: null, was: 1, talk: 2, pane: null, at: 5 };
  marks.write(mark);
  assert.deepEqual(marks.read(), mark);
  marks.clear();
  assert.equal(marks.read(), null);
});

test("whether a conversation runs: a command that names it, a claude that says it, or a silent claude in its checkout, which leaves it unsure", async (t) => {
  const { dir } = tempOffice(t, { prefix: "conversation-runs" });
  const cwd = join(dir, "orbit");
  mkdirSync(cwd);
  mkdirSync(join(dir, ".claude", "sessions"), { recursive: true });
  const says = (pid: number, sessionId: string) => writeFileSync(join(dir, ".claude", "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId }));
  const ask = (rows: string[], folder: string | null = "/elsewhere") => conversationRuns(SID, cwd, dir, { list: async () => ["    1 /sbin/launchd", ...rows].join("\n"), cwd: async () => folder });
  assert.equal(await ask([]), "no");
  assert.equal(await ask([` 40 claude --model opus --resume ${SID}`]), "runs");
  says(41, SID);
  assert.equal(await ask([" 41 claude --resume"]), "runs");
  assert.equal(await ask([]), "no", "what a claude that is gone said does not count");
  assert.equal(await ask([" 41 /usr/bin/vim notes"]), "no", "nor does its number, taken by another program");
  says(42, "another-conversation");
  assert.equal(await ask([" 42 claude"], cwd), "no", "a claude in the checkout on another conversation");
  assert.equal(await ask([" 43 claude"]), "no", "a silent one elsewhere");
  assert.match((await ask([" 43 /Users/me/.local/share/claude/versions/2.1.355 --print"], join(cwd, "src")) as { unsure: string }).unsure, /pid 43\) runs in its checkout/);
  assert.match((await ask([" 43 claude"], null) as { unsure: string }).unsure, /where the office cannot see/);
  assert.equal(await ask([" 44 node /Users/me/.claude/hooks/guard.mjs"], cwd), "no", "a hook is no claude");
  assert.ok(typeof await conversationRuns(SID, cwd, dir, { list: async () => { throw new Error("no ps"); }, cwd: async () => null }) === "object");
});

/** Until `check` holds. */
const until = async (what: string, check: () => boolean) => { for (let i = 0; !check(); i++) { assert.ok(i < 2000, `waited for ${what}`); await wait(1); } };
/** While its session asks: one process, nothing typed, nothing closed or started beside it, and its row says what stands there. */
async function stands(o: Awaited<ReturnType<typeof office>>, pane: string) {
  const [starts, typed, calls] = [o.started.length, o.typed.length, o.calls.length];
  o.say();
  for (let i = 0; i < 8; i++) { await o.world.react(); await wait(2); }
  assert.deepEqual([o.started.length, o.typed.length], [starts, typed]);
  assert.ok(!o.calls.slice(calls).some((c) => /^(close|open|start)/.test(c)), "nothing closed, opened or started");
  assert.equal(o.panes.filter((p) => p.running).length, 1);
  assert.ok(o.disk.mark, "the mark stays");
  o.world.invalidate();
  assert.deepEqual([o.lead().status, o.lead().terminalAsks], ["blocked", { pane, lines: ["Something new?", "❯ 1. One", "2. Two"] }]);
  assert.match(agentLabel(o.lead()), /waits for you in its terminal \(herdr pane .*Something new\? \/ ❯ 1\. One/);
}

test("a session that asks something on its way to v2 is left there and told; answered, the restart finishes by itself", async (t) => {
  const o = await office(t);
  o.does.asks = [true];
  await assert.rejects(o.moves.restart(o.id, 2), (err) => refusal(409, /not ready yet.*herdr pane p-1.*never answers for you.*Something new\?\n❯ 1\. One/s)(err) && (err as InboxError).code === "terminal_asks");
  await stands(o, "p-1");
  await assert.rejects(o.moves.restart(o.id, 2), refusal(409, /Something new/), "asked again meanwhile: the same");
  const crew = o.world.state().agents.find((a) => a.role !== "lead")!;
  await assert.rejects(o.moves.restart(crew.id, 2), refusal(409, /is being restarted; one at a time/));
  o.answer("p-1");
  await until("the restart to finish", () => o.told.length > 0);
  assert.match(o.told[0]!.title, /runs with the office's tools/);
  await o.settle();
  assert.deepEqual([o.disk.mark, o.world.messages.talkOf(o.id), o.lead().terminalAsks, o.started.length, [...o.moves.holding()]], [null, 2, undefined, 1, []]);
});

test("one that asks on the way back is left there too, and what was said is typed in v1's form", async (t) => {
  const o = await office(t);
  // To v2 its claude does not start; resumed as it was, it asks.
  o.does.fails = ["start"];
  o.does.asks = [false, true];
  await assert.rejects(o.moves.restart(o.id, 2), refusal(409, /was not restarted \(herdr gave up waiting\), and the office resumed it as it was before.*Something new/s));
  await stands(o, "p-2");
  o.answer("p-2");
  await until("the restart to finish", () => o.told.length > 0);
  assert.match(o.told[0]!.title, /runs without the office's tools/);
  await o.settle();
  assert.ok(o.typed.every((x) => x.talk === 1));
  // And on the way from v2 to v1.
  const p = await office(t);
  await p.moves.restart(p.id, 2);
  p.does.asks = [true];
  await assert.rejects(p.moves.restart(p.id, 1), refusal(409, /Something new/));
  await stands(p, "p-2");
  p.answer("p-2");
  await until("the restart to finish", () => p.told.length > 0);
  await p.settle();
  assert.equal(p.world.messages.talkOf(p.id), 1);
});

test("a question that comes after its tools joined is a question all the same, and one herdr cannot read too", async (t) => {
  const o = await office(t);
  o.does.at = async (stage) => { if (stage === "started") o.panes.at(-1)!.status = "blocked"; };
  await assert.rejects(o.moves.restart(o.id, 2), refusal(409, /not ready yet.*could not be read/s));
  o.does.at = async () => {};
  o.answer("p-1");
  await until("the restart to finish", () => o.told.length > 0);
  await o.settle();
  const p = await office(t);
  p.does.fails = ["tools"];
  p.does.at = async (stage) => { if (stage === "started") p.panes.at(-1)!.status = "unknown"; };
  await assert.rejects(p.moves.restart(p.id, 2), refusal(409, /not ready yet/));
  assert.equal(p.panes.filter((x) => x.running).length, 1);
  p.answer("p-1");
  await until("the restart to finish", () => p.told.length > 0);
  assert.match(p.told[0]!.title, /with the office's tools/);
});

test("answered, but its tools stay silent: it goes back as it was once nobody uses it; closed at the question: nothing is started", async (t) => {
  const o = await office(t);
  o.does.asks = [true];
  await assert.rejects(o.moves.restart(o.id, 2), refusal(409, /Something new/));
  o.does.work = ["npm (pid 7)"];
  o.answer("p-1", false);
  await wait(120);
  assert.deepEqual([o.started.length, o.told.length], [1, 0], "a command runs there: it is left");
  o.does.work = [];
  await until("the way back", () => o.told.length > 0);
  assert.match(o.told[0]!.title, /runs again as before/);
  assert.deepEqual([o.started.length, o.panes.filter((p) => p.running).length, o.world.messages.talkOf(o.id)], [2, 1, 1]);

  const p = await office(t);
  p.does.asks = [true];
  await assert.rejects(p.moves.restart(p.id, 2), refusal(409, /Something new/));
  p.panes.at(-1)!.running = p.panes.at(-1)!.shown = false;
  await until("its end", () => p.told.length > 0);
  assert.match(p.told[0]!.title, /is not running/);
  assert.deepEqual([p.started.length, p.disk.mark, [...p.moves.holding()]], [1, null, []]);
});

for (const [way, to] of [["on its way to v2", 2], ["resumed as it was by the next office", 1]] as const) {
  test(`an office that stops while a lead asks something ${way}: the next one waits at the same question, starts nothing, and finishes it`, async (t) => {
    const o = await office(t);
    if (to === 2) {
      o.does.asks = [true];
      await assert.rejects(o.moves.restart(o.id, 2), refusal(409, /Something new/));
    } else {
      await goneAt(o, "open", 2, "killed");
      o.does.asks = [true];
      const said = await o.nextOffice();
      assert.match(said!.title, /waits in its terminal/);
      assert.match(said!.body, /resumed it as it was before.*Something new/s);
    }
    const pane = o.panes.at(-1)!.id;
    await stands(o, pane);
    o.moves.stop();
    await wait(5);
    assert.ok(o.disk.mark, "the mark outlives the office");
    const starts = o.started.length;
    const again = await o.nextOffice();
    assert.match(again!.title, /waits in its terminal/);
    assert.match(again!.body, /Something new/);
    await stands(o, pane);
    o.answer(pane);
    await until("the restart to finish", () => o.told.length > 0);
    assert.match(o.told[0]!.title, to === 2 ? /with the office's tools/ : /without the office's tools/);
    await o.settle();
    assert.deepEqual([o.started.length, o.disk.mark, o.world.messages.talkOf(o.id)], [starts, null, to]);
    assert.ok(o.typed.every((x) => x.talk === to));
  });
}
