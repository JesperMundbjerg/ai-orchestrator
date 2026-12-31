// The founder's restart of a session in the office, so that it reads its folder's rules as they are now (src/server/sdk/
// move.ts `again`): the same conversation, name, folder, model and effort. Hardest here: a start that fails leaves the agent
// on what it had, or down with its conversation and messages kept; an office stopped halfway resumes it once, never twice.
// The World, its messages, the session records and the marks on disk are real; claude is the scripted stand-in, except in
// the last test, where real keepers hold the fake claude CLI so that an office can go and another come.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { AgentSources } from "../src/server/agent-sources.ts";
import { InboxError } from "../src/server/errors.ts";
import { createInboxServer } from "../src/server/http.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { Moves, type MoveOptions } from "../src/server/sdk/move.ts";
import { restartMarks } from "../src/server/sdk/restart-mark.ts";
import { keeperRuntime, type Person, SdkSource, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { World } from "../src/server/world.ts";
import { restartPrice } from "../src/shared/agentgiven.ts";
import { until } from "./keeper-helpers.ts";
import { fakeHerdr, git, listenMade, tempOffice } from "./helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";
import { answering, scriptedClaude } from "./scripted-claude.ts";

const refusal = (status: number, text: RegExp) => (err: unknown) => err instanceof InboxError && err.status === status && text.test(err.message);
const START = ["--model", "claude-opus-5-6", "--effort", "medium", "--append-system-prompt", "You are on the search team."];

/** The fake claude with a command of its own running in the background, as a real one leaves a dev server; it lists that only once `$HOME/lists` is there. */
const WITH_CHILD = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
spawn("/bin/sleep", ["60"], { stdio: "ignore" });
const look = setInterval(() => {
  if (!existsSync(process.env.HOME + "/lists")) return;
  clearInterval(look);
  process.stdout.write(JSON.stringify({ type: "system", subtype: "background_tasks_changed", tasks: [] }) + "\\n");
}, 20);
await import(${JSON.stringify(FAKE_CLAUDE)});
`;

/** `real`: real keepers hold the fake claude (or this one). `crew`: Ada works in a crew worktree of a project led from the main checkout. */
async function office(t: TestContext, extra: Partial<MoveOptions> = {}, real: boolean | string = false, crew = false) {
  const root = realpathSync(mkdtempSync("/tmp/ar-"));
  // The sessions end before their folder and database go: a keeper whose folder is gone can no longer be told to.
  const ends: Array<() => unknown> = [];
  t.after(async () => { try { for (const end of ends) await end(); } finally { rmSync(root, { recursive: true, force: true }); } });
  const repo = join(root, "repo");
  mkdirSync(repo);
  let cwd = repo;
  const rules = (text: string) => writeFileSync(join(cwd, "AGENTS.md"), text);
  if (crew) {
    git(root, "init", "-q", "-b", "main", repo);
    rules("old rules\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "init");
  } else rules("old rules\n");
  const executable = typeof real === "string" ? join(root, "claude.mjs") : FAKE_CLAUDE;
  if (typeof real === "string") { writeFileSync(executable, real); chmodSync(executable, 0o755); }
  /** Agents another part of the office holds (a switch). */
  const held = new Set<string>();
  const { db, inbox } = tempOffice(t, { prefix: "agentgiven-restart" });
  const sessions = new SdkSessions(db, join(root, "s"));
  const claude = scriptedClaude(answering());
  const person: Person = { executable: real ? executable : "/nonexistent/claude", env: { HOME: root, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: join(root, "claude.log") }, home: root, rules: { defaultMode: null, allow: [], ask: [], deny: [], notes: [] } };
  /** What the next starts do, in order: null starts; a function may stop the office first. */
  const starts: Array<null | (() => void | Promise<void>)> = [];
  const kept = keeperRuntime(sessions, async () => person);
  const runtime: SdkRuntime = real ? kept : {
    person: async () => person,
    connect: async (record) => {
      const fails = starts.shift();
      if (fails) await fails();
      // A harness on record whose process is none of this Mac's: its children are looked for, and there are none.
      return { detach: () => {}, started: () => sessions.keeperStarted(record.id, { pid: 2 ** 22 + 7, start: "Wed Dec 16 15:00:00 2026", harness: { pid: 2 ** 22 + 8, pgid: 2 ** 22 + 8, start: "Wed Dec 16 15:00:00 2026", command: "claude" } }) };
    },
    query: claude.query,
  };
  const marks = restartMarks(root);
  let sdk!: SdkSource;
  let moves!: Moves;
  const running = () => { for (const agent of world.state().agents) if (agent.paneId?.startsWith("sdk:")) return agent; return null; };
  let world!: World;
  const open = () => {
    sdk = new SdkSource(sessions, { runtime, receiptMs: 5000, driver: { wedgeMs: 3000, settleMs: 50, graceMs: 3000 }, release: { releaseMs: real ? 5000 : 50, pollMs: 5 } });
    world = new World(db, new AgentSources(fakeHerdr({ up: !crew, live: [{ paneId: "p-boss", harness: "claude", sessionId: "boss", cwd: root, status: "idle", title: null, name: "Boss" }] }).source, sdk), () => inbox.state(), undefined, undefined, { replies: inbox, moves: () => moves, held: () => held });
    const w = world;
    moves = new Moves({
      terminal: null, office: sdk, agents: () => w.state().agents, known: (id) => w.agentRecord(id), preview: () => true, talk: (id) => w.messages.talkOf(id), typing: (id) => w.messages.typing(id), finishing: (agent) => w.finishing(agent), runs: async () => "no",
      changed: () => w.invalidate(), marks, quietMs: 5, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))), ...extra,
    });
    sdk.onChange = () => w.invalidate();
  };
  const stop = () => { moves.stop(); sdk.stop(); };
  open();
  ends.push(async () => { for (const live of sdk.live()) await sdk.closePane(live.paneId); }, stop);
  const lead = { harness: "claude" as const, sessionId: "lead", cwd: repo };
  const project = crew ? (await world.createDesktopTeam(lead, { name: "Atlas" })).team : null;
  if (project) cwd = (await world.openWorktree(lead, "fix", { pane: false })).path;
  const first = sdk.open(cwd);
  await sdk.startAgent(first, "Ada", "claude", START);
  const id = running()!.id;
  sdk.knownAs(first, id);
  if (project) world.updateAgent(id, { name: "Ada" });
  else {
    const team = await world.createTeam({ name: "Search", standing: true });
    world.updateAgent(world.state().agents.find((a) => a.paneId === "p-boss")!.id, { teamId: team.id, role: "lead" });
    world.updateAgent(id, { teamId: team.id, role: "member", name: "Ada" });
  }
  const sid = sessions.get(first.slice(4))!.sessionId!;
  const folder = join(root, ".claude", "projects", encodeClaudeProjectDir(cwd));
  mkdirSync(folder, { recursive: true });
  appendFileSync(join(folder, `${sid}.jsonl`), `${JSON.stringify({ type: "user", timestamp: "2026-12-01T10:00:00.000Z", message: { content: "hello" } })}\n`);
  if (!crew) rules("new rules\n"); // a crew worktree is finished only with nothing uncommitted
  return {
    lead, project, held, root, cwd, db, sessions, claude, starts, marks, id, sid, first, rules, stop, inbox,
    get sdk() { return sdk; }, get world() { return world; }, get moves() { return moves; },
    ada: () => world.state().agents.find((a) => a.id === id)!,
    /** The office that ran is gone; the next one starts on the same disk, as office.ts does. */
    next: async () => { open(); const recovered = sdk.start(); const said = moves.unfinished(); await recovered; return said; },
    live: () => sessions.live().filter((r) => r.sessionId === sid),
    say: (text: string) => void world.messages.tell(id, { text, images: [], clientId: text }),
    settle: async () => { for (let i = 0; i < 100; i++) { await world.react(); await new Promise((r) => setTimeout(r, 5)); } },
  };
}
type Office = Awaited<ReturnType<typeof office>>;
const given = async (o: Office) => (await o.sdk.given.detail(o.ada())).rules.text;
const prompt = (o: Office) => JSON.stringify(o.claude.latest().options.systemPrompt);
const inputs = (o: Office) => o.claude.attachments.flatMap((a) => a.inputs.map((m) => JSON.stringify(m.message.content)));

test("a restart goes on with the same conversation, name, model and effort, on the rules its folder has now", async (t) => {
  const o = await office(t);
  assert.equal(await given(o), "old rules\n");
  assert.deepEqual(await o.moves.again(o.id), { agentId: o.id });
  const options = o.claude.latest().options;
  assert.deepEqual([options.resume, options.model, options.effort, options.cwd], [o.sid, "claude-opus-5-6", "medium", o.cwd]);
  assert.match(prompt(o), /new rules/);
  const ada = o.ada();
  assert.equal(ada.name, "Ada");
  assert.notEqual(ada.paneId, o.first);
  assert.equal(await given(o), "new rules\n");
  assert.equal(o.live().length, 1);
  assert.equal(o.marks.read(), null, "nothing left for the next office to finish");
});

test("what is said to it during a restart waits, and is delivered once when it is over", async (t) => {
  const o = await office(t);
  o.starts.push(() => { o.say("during"); });
  const again = o.moves.again(o.id);
  o.say("before");
  await o.world.react();
  assert.ok(o.moves.holding().has(o.id));
  await again;
  await o.settle();
  for (const text of ["before", "during"]) assert.equal(inputs(o).filter((m) => m.includes(text)).length, 1, `${text} delivered once`);
});

test("a start that fails is made once more on the rules it had: it runs as before, and the founder is told why", async (t) => {
  const o = await office(t);
  o.say("kept");
  o.starts.push(() => { throw new Error("the keeper did not start"); });
  await assert.rejects(o.moves.again(o.id), refusal(502, /did not start with the rules in its folder \(the keeper did not start\).*runs again with the rules it had, in the same conversation/));
  assert.equal(o.claude.latest().options.resume, o.sid);
  assert.match(prompt(o), /old rules/);
  assert.equal(await given(o), "old rules\n", "and it is still marked as on them");
  assert.equal(o.live().length, 1);
  await o.settle();
  assert.equal(inputs(o).filter((m) => m.includes("kept")).length, 1);
});

test("when neither start works it is down, its conversation and messages kept, and it can be brought back once", async (t) => {
  const o = await office(t);
  const no = () => { throw new Error("no room"); };
  o.starts.push(no, no);
  const again = o.moves.again(o.id);
  o.say("waiting");
  await assert.rejects(again, refusal(502, /does not run now, and what is said to it waits. Its conversation is kept: its lead brings it back with `inbox crew revive Ada`/));
  assert.equal(o.sdk.live().length, 0);
  const [cut] = o.sdk.cutSessions();
  assert.equal(cut?.agentId, o.id);
  assert.equal(o.live().length, 1);
  assert.equal(o.marks.read(), null);
  await o.moves.resumeCut(o.sdk.cutRecord(cut!.handle)!);
  await o.settle();
  assert.equal(inputs(o).filter((m) => m.includes("waiting")).length, 1);
});

test("an agent that is busy, holds a slot, runs something in the background or could not start again is refused, untouched", async (t) => {
  let leased = true;
  const held = new Set<string>();
  const o = await office(t, { leased: () => leased, held: () => held });
  const untouched = async (text: RegExp) => {
    await assert.rejects(o.moves.again(o.id), refusal(409, text));
    assert.equal(o.ada().paneId, o.first);
    assert.equal(o.claude.attachments.length, 1);
    assert.equal(o.marks.read(), null);
  };
  await untouched(/holds a capture or landing slot, or waits in line/);
  leased = false;
  held.add(o.id);
  await untouched(/being switched/);
  held.clear();
  const at = o.claude.latest();
  at.emit({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "1", task_type: "local_bash", description: "npm run dev" }, { task_id: "2", task_type: "watch", description: "a watcher", ambient: true }] });
  await new Promise((r) => setTimeout(r, 20));
  await untouched(/still runs something in the background \(npm run dev\)/);
  at.emit({ type: "system", subtype: "background_tasks_changed", tasks: [] });
  at.emit({ type: "system", subtype: "session_state_changed", state: "running" });
  await until(() => o.ada().status === "working", "the turn");
  await untouched(/working/);
  at.emit({ type: "system", subtype: "session_state_changed", state: "idle" });
  await until(() => o.ada().status === "idle", "idle again");
  // What would keep a new session from starting is found before the running one ends.
  execFileSync("git", ["init", "-q"], { cwd: o.cwd });
  mkdirSync(join(o.cwd, ".claude"));
  writeFileSync(join(o.cwd, ".claude", "settings.json"), "{ not json");
  execFileSync("git", ["add", "."], { cwd: o.cwd });
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "x"], { cwd: o.cwd });
  await untouched(/could not start again now/);
});

test("one restart at a time, whoever asks", async (t) => {
  const o = await office(t);
  const [one, two] = await Promise.allSettled([o.moves.again(o.id), o.moves.again(o.id)]);
  assert.equal(one.status, "fulfilled");
  assert.match(String((two as PromiseRejectedResult).reason), /being restarted; one at a time/);
  assert.equal(o.claude.attachments.length, 2, "one new session");
});

test("an office stopped between the two sessions: the next resumes the conversation once, and the one after that finds nothing to do", async (t) => {
  const o = await office(t);
  o.starts.push(() => { o.stop(); throw new Error("the office is gone"); });
  await assert.rejects(o.moves.again(o.id), /the office is stopping/);
  assert.ok(o.marks.read(), "the mark stays for the next office");
  assert.equal(o.claude.attachments.length, 1);

  const said = await o.next();
  assert.match(said!.title, /was restarted/);
  assert.equal(o.claude.attachments.length, 2);
  assert.equal(o.claude.latest().options.resume, o.sid);
  assert.equal(o.live().length, 1);
  assert.equal(o.ada().id, o.id);
  assert.equal(o.marks.read(), null);
  o.say("still there?");
  await o.settle();
  assert.equal(inputs(o).filter((m) => m.includes("still there")).length, 1);

  assert.equal(await (async () => { o.stop(); return o.next(); })(), null);
  assert.equal(o.claude.attachments.length, 2, "never a second time");
});

test("an office stopped again while it finishes a restart does not try a third time: the session is cut, to be brought back", async (t) => {
  const o = await office(t);
  const gone = () => { o.stop(); throw new Error("the office is gone"); };
  o.starts.push(gone, gone);
  await assert.rejects(o.moves.again(o.id));
  await assert.rejects(o.next(), /the office is stopping/);
  const said = await o.next();
  assert.match(said!.title, /is not running/);
  assert.match(said!.body, /crew revive Ada/);
  assert.equal(o.claude.attachments.length, 1, "nothing was started");
  assert.equal(o.sdk.cutSessions().length, 1);
  assert.equal(o.marks.read(), null);
});

test("an office stopped once the new session runs, or before the old one ended: the next joins what runs and starts nothing beside it", async (t) => {
  const o = await office(t, {}, true);
  const starts = () => readFileSync(join(o.root, "claude.log"), "utf8").split("\n").filter((l) => l.includes('"started":true')).length;
  await o.moves.again(o.id);
  assert.equal(starts(), 2);
  const handle = o.ada().paneId!;
  const mark = { agentId: o.id, name: "Ada", cwd: o.cwd, sessionId: o.sid, model: "claude-opus-5-6", effort: "medium", was: 1 as const, talk: 1 as const, pane: null, at: Date.now() };

  // The new one ran when the office stopped.
  o.stop();
  o.marks.write({ ...mark, handle: o.first, to: handle } as typeof mark);
  assert.equal(await o.next(), null, "the restart was done: nothing to say");
  assert.equal(o.ada().paneId, handle);

  // The old one had not been ended yet.
  o.stop();
  o.marks.write({ ...mark, handle } as typeof mark);
  assert.match((await o.next())!.title, /was not restarted/);
  assert.equal(o.ada().paneId, handle);
  assert.equal(starts(), 2, "no claude was started beside it");
  assert.equal(o.live().length, 1);
  assert.equal(o.marks.read(), null);
});

test("only the office's own page restarts an agent, and the price is told from what claude recorded", async (t) => {
  const o = await office(t);
  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world, sdk: o.sdk, moves: o.moves }));
  t.after(() => server.close());
  const press = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}/api/world/agents/${o.id}/restart`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" });
  assert.equal((await press({})).status, 403, "an agent's own request");
  assert.equal(o.claude.attachments.length, 1);

  assert.equal((await o.sdk.given.detail(o.ada())).conversationTokens, null, "no reply yet: not known");
  assert.doesNotMatch(restartPrice(null), /tokens/);
  const path = join(o.root, ".claude", "projects", encodeClaudeProjectDir(o.cwd), `${o.sid}.jsonl`);
  assert.ok(existsSync(path));
  const reply = (extra: object, usage: object) => appendFileSync(path, `${JSON.stringify({ type: "assistant", ...extra, message: { usage } })}\n`);
  reply({}, { input_tokens: 2, cache_creation_input_tokens: 14_500, cache_read_input_tokens: 165_000, output_tokens: 700 });
  reply({ isSidechain: true }, { input_tokens: 9_000 });
  const { conversationTokens } = await o.sdk.given.detail(o.ada());
  assert.equal(conversationTokens, 180_202);
  assert.match(restartPrice(conversationTokens), /read its whole conversation again, about 180,000 tokens/);
  appendFileSync(path, `${JSON.stringify({ type: "system", subtype: "compact_boundary" })}\n`);
  assert.equal((await o.sdk.given.detail(o.ada())).conversationTokens, null, "shortened since: the old number is not told");

  assert.equal((await press({ origin: `http://127.0.0.1:${port}` })).status, 200);
  assert.equal(o.claude.attachments.length, 2);
});

test("a command left running in the background is seen, by a new office too, and stops the restart", async (t) => {
  const o = await office(t, {}, WITH_CHILD);
  const refused = async (text: RegExp) => {
    await assert.rejects(o.moves.again(o.id), refusal(409, text));
    assert.equal(o.ada().paneId, o.first);
  };
  await refused(/still runs something in the background \(sleep \(pid \d+\)\)/);
  o.stop();
  await o.next();
  await until(() => o.ada()?.status === "idle", "joined");
  await refused(/cannot see yet what Ada's session runs in the background/);
  writeFileSync(join(o.root, "lists"), "");
  const listed = async () => o.sdk.beforeAgain(o.first).then((r) => r.work !== null);
  for (let i = 0; i < 200 && !(await listed()); i++) await new Promise((r) => setTimeout(r, 25));
  await refused(/sleep \(pid \d+\)/);
});

/** A gate a start or a close waits at, and when it was reached. */
function gate() {
  let open!: () => void, arrive!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  const reached = new Promise<void>((r) => (arrive = r));
  return { open, reached, wait: () => { arrive(); return opened; } };
}

/**
 * Waits for a finish that was let on, whichever way it ends. Once the sessions are closed it asks the Mac what still runs in
 * the folder, and on a busy Mac that may keep the folder: a matter of the finish's own tests, not of these.
 */
const over = (finished: Promise<unknown>) => finished.then(() => {}, () => {});

for (const [what, finish] of [
  ["its crew worktree", (o: Office) => o.world.finishWorktree(o.lead, "fix")],
  ["its project", (o: Office) => o.world.deleteTeam(o.project!.id)],
] as const) {
  test(`${what} is not finished while an agent there is being restarted`, async (t) => {
    const o = await office(t, {}, false, true);
    const starting = gate();
    o.starts.push(starting.wait);
    const again = o.moves.again(o.id);
    await starting.reached;
    await assert.rejects(finish(o), refusal(409, /Ada is being restarted.*Nothing was closed or removed/));
    starting.open();
    await again;
    assert.ok(existsSync(o.cwd));
    assert.equal(o.ada().status, "idle");
    await over(finish(o));
    assert.equal(o.sdk.live().length, 0, "the finish is let on now, and ends its session");
  });

  test(`an agent is not restarted once ${what} is being finished`, async (t) => {
    const o = await office(t, {}, false, true);
    const closing = gate();
    const close = o.sdk.closePane.bind(o.sdk);
    let first = true;
    o.sdk.closePane = async (handle) => { if (first) { first = false; await closing.wait(); } await close(handle); };
    const finished = finish(o);
    await Promise.race([closing.reached, finished]); // one refused before it closes anything fails here, saying why
    await assert.rejects(o.moves.again(o.id), refusal(409, /folder or team is being finished/));
    closing.open();
    await over(finished);
    assert.equal(o.claude.attachments.length, 1, "nothing was started");
    assert.equal(o.sdk.live().length, 0, "and its session ended");
    assert.equal(o.world.finishing({ cwd: o.cwd, teamId: o.project!.id }), false, "the finish is over");
  });

  test(`${what} is looked at again just before anything is closed`, async (t) => {
    const o = await office(t, {}, false, true);
    const own = o.sdk.ownProcesses.bind(o.sdk);
    o.sdk.ownProcesses = (folder) => { o.held.add(o.id); return own(folder); };
    await assert.rejects(finish(o), refusal(409, /Ada is being restarted or switched/));
    assert.equal(o.ada().paneId, o.first);
    assert.ok(existsSync(o.cwd));
  });
}

test("the next office starts nothing while it cannot tell whether a terminal runs the conversation", async (t) => {
  const o = await office(t, { runs: async () => ({ unsure: "a claude runs in its checkout" }) });
  o.starts.push(() => { o.stop(); throw new Error("the office is gone"); });
  await assert.rejects(o.moves.again(o.id));
  const said = await o.next();
  assert.match(said!.title, /is not running/);
  assert.match(said!.body, /cannot tell whether a terminal runs its conversation \(a claude runs in its checkout\).*crew revive Ada/);
  assert.equal(o.claude.attachments.length, 1);
  assert.equal(o.sdk.cutSessions().length, 1);
});

test("a model, effort or name changed after the press is kept", async (t) => {
  const o = await office(t);
  const before = o.sdk.beforeAgain.bind(o.sdk);
  o.sdk.beforeAgain = async (handle) => {
    const said = await before(handle);
    o.sdk.keepEffort(handle, "high");
    o.world.updateAgent(o.id, { name: "Grace" });
    return said;
  };
  await o.moves.again(o.id);
  assert.equal(o.claude.latest().options.effort, "high");
  assert.equal(o.ada().name, "Grace");
});

test("a restart the office cannot write down leaves the agent running, or down with a session that can be brought back", async (t) => {
  const o = await office(t);
  const write = o.marks.write;
  o.marks.write = () => { throw new Error("no space left"); };
  await assert.rejects(o.moves.again(o.id), refusal(502, /no space left.*runs as before/));
  assert.equal(o.ada().paneId, o.first);

  o.marks.write = (mark) => { if ("to" in mark) throw new Error("no space left"); write(mark); };
  await assert.rejects(o.moves.again(o.id), refusal(502, /no space left.*does not run now.*crew revive Ada/));
  o.marks.write = write;
  assert.deepEqual(o.live().map((r) => r.state), ["cut"]);
  await o.moves.resumeCut(o.sdk.cutRecord(o.sdk.cutSessions()[0]!.handle)!);
  assert.equal(o.claude.latest().options.resume, o.sid);
});

test("a lead that ends down is told how it comes back", async (t) => {
  const o = await office(t, { talk: () => 2, brief: () => "You lead the search team." });
  o.world.updateAgent(o.id, { role: "lead" });
  const no = () => { throw new Error("no room"); };
  o.starts.push(no, no);
  await assert.rejects(o.moves.again(o.id), (err: Error) => /does not run now.*`claude --resume` in its checkout picks it up/.test(err.message) && !/crew revive/.test(err.message));
});

test("a wake-up the agent planned is told beside the button while it is ahead, never one that is over, stopped or another session's", async (t) => {
  const o = await office(t);
  const path = join(o.root, ".claude", "projects", encodeClaudeProjectDir(o.cwd), `${o.sid}.jsonl`);
  const write = (entry: object, timestamp = new Date().toISOString()) => appendFileSync(path, `${JSON.stringify({ timestamp, ...entry })}\n`);
  const planned = (scheduledFor: number, at?: string) => write({ type: "user", toolUseResult: { scheduledFor, clampedDelaySeconds: 1200, wasClamped: false } }, at);
  const wakes = async () => (await o.sdk.given.detail(o.ada())).wakesAt;
  const ahead = Date.now() + 20 * 60_000;

  planned(ahead, "2026-01-01T10:00:00.000Z");
  assert.equal(await wakes(), null, "set in an earlier session: gone already");
  planned(ahead);
  write({ type: "assistant", message: { usage: { input_tokens: 5_000 } } });
  assert.equal(await wakes(), new Date(ahead).toISOString(), "found behind the last reply");
  const given = await o.sdk.given.detail(o.ada());
  assert.match(restartPrice(given.conversationTokens, given.wakesAt), /about 5,000 tokens.* It planned to wake itself at \d\d:\d\d; a restart drops that\.$/);
  planned(0);
  assert.equal(await wakes(), null, "stopped");
  write({ type: "attachment", attachment: { type: "session_cron_carry", tasks: [], wakeup: { scheduledFor: ahead } } });
  assert.equal(await wakes(), new Date(ahead).toISOString(), "written down again after a compaction");
  planned(Date.now() - 1000);
  assert.equal(await wakes(), null, "over");
  assert.doesNotMatch(restartPrice(5_000, null), /wake/);
});
