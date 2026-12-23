// Moving an agent's Claude session between its terminal (a herdr pane) and the office (src/server/sdk/move.ts): the same
// conversation goes on, resumed by claude under its session id, in the same checkout, under the same name, so the office
// knows it as the same agent. The old process ends before the new one starts; a new one that does not start is resumed where
// it was (`claude --resume` in a pane, or the office again). Only with the preview on (Settings), for crew or a v2 lead (in its seat, with its brief), while free.
// Claude is the scripted stand-in, herdr a fake that keeps what it was asked; no process, no model.

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Harness, WorldAgent } from "../src/shared/types.ts";
import type { AgentSource, LiveAgent } from "../src/server/agent-source.ts";
import { AgentSources } from "../src/server/agent-sources.ts";
import { InboxError } from "../src/server/errors.ts";
import { createInboxServer } from "../src/server/http.ts";
import { SessionFiles } from "../src/server/models.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { briefFlags, firstMate } from "../src/server/briefs.ts";
import { leadBrief, leadPrefixV2 } from "../src/server/leadrole.ts";
import { Moves, type MoveOffice, type MoveOptions } from "../src/server/sdk/move.ts";
import { SdkPreview } from "../src/server/sdk/preview.ts";
import { type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { DYNAMIC_BOUNDARY } from "../src/server/seats.ts";
import { officeToolsFlags } from "../src/server/talkflags.ts";
import { World } from "../src/server/world.ts";
import { LEAD_TOOLS } from "../src/shared/lead-seat.ts";
import { moveButton } from "../src/ui/move.ts";
import { listenMade, tempOffice } from "./helpers.ts";
import { type ClaudeScript, scriptedClaude } from "./scripted-claude.ts";

const SID = "6f1c2b9e-0d3a-4c51-9a7e-2b8f4d0e1a33";
const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const nobody = (home: string): Person => ({ executable: "/nonexistent/claude", env: { HOME: home, PATH: "/usr/bin:/bin" }, home, rules: RULES });

/** Claude's own record of a conversation: what lets it resume one, and says its model and effort. Answers how to write more to it. */
function transcript(home: string, cwd: string, id: string): (...entries: object[]) => void {
  const folder = join(home, ".claude", "projects", encodeClaudeProjectDir(cwd));
  mkdirSync(folder, { recursive: true });
  const write = (...entries: object[]) => appendFileSync(join(folder, `${id}.jsonl`), entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
  write({ type: "user", sessionId: id, message: { role: "user", content: "hello" } }, reply("high"));
  return write;
}
const reply = (effort: string) => ({ type: "assistant", isSidechain: false, timestamp: new Date().toISOString(), message: { model: "claude-opus-5-6", content: [] }, effort });
/** What claude writes as a session ends: from here its transcript says no effort until the next reply. */
const ended = { type: "cost-state", sessionId: SID, totalCostUSD: 1 };
const RUNS = { model: { id: "claude-opus-5-6", label: "Opus 5.6" }, effort: { current: "high", request: null } };

/** herdr as a move uses it: panes that close, open in a folder and start claude under a name; each call kept, in order. */
function terminal(live: LiveAgent[]) {
  const calls: string[] = [];
  const started: Array<{ paneId: string; name: string; harness: Harness; args: string[] }> = [];
  const behaviour = { closeFails: false, startFails: false, onClose: (_pane: string) => {} };
  const folders = new Map<string, string>();
  const source: AgentSource & { openPane(cwd: string, beside: string | null, label: string): Promise<string> } = {
    available: () => true,
    live: () => live,
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async () => { throw new Error("not in this test"); },
    removeWorktree: async () => {},
    openPane: async (cwd, _beside, label) => {
      calls.push(`open ${cwd} as ${label}`);
      const paneId = `p-new-${folders.size + 1}`;
      folders.set(paneId, cwd);
      return paneId;
    },
    startAgent: async (paneId, name, harness, args) => {
      calls.push(`start ${paneId} ${name}`);
      if (behaviour.startFails) throw new Error("herdr: the agent did not start");
      started.push({ paneId, name, harness, args });
      const resume = args.indexOf("--resume");
      live.push({ paneId, harness, sessionId: resume >= 0 ? args[resume + 1]! : null, cwd: folders.get(paneId) ?? null, status: "idle", title: null, name });
    },
    closePane: async (paneId) => {
      calls.push(`close ${paneId}`);
      behaviour.onClose(paneId);
      if (behaviour.closeFails) throw new Error("herdr: no");
      const at = live.findIndex((l) => l.paneId === paneId);
      if (at >= 0) live.splice(at, 1);
    },
  };
  return { source, calls, started, behaviour };
}

function moveOffice(t: TestContext, script: ClaudeScript = {}, extra: Partial<MoveOptions> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mv-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "repo");
  mkdirSync(cwd);
  const write = transcript(root, cwd, SID);
  const { db, inbox } = tempOffice(t, { prefix: "sdk-move" });
  const live: LiveAgent[] = [{ paneId: "p-ada", harness: "claude", sessionId: SID, cwd, status: "idle", title: null, name: "Ada" }];
  const herdr = terminal(live);
  const claude = scriptedClaude(script);
  const sessions = new SdkSessions(db, join(root, "sessions"));
  const sdk = new SdkSource(sessions, {
    runtime: { person: async () => nobody(root), connect: async () => ({ detach: () => {} }), query: claude.query },
    receiptMs: 2000,
    driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 },
    release: { releaseMs: 50, pollMs: 5 },
  });
  t.after(() => sdk.stop());
  const preview = new SdkPreview(db);
  let moves!: Moves;
  /** The office reads a transcript again only after a while: `later` is after it. */
  const clock = { ahead: 0 };
  const later = () => { clock.ahead += 20_000; world.invalidate(); };
  const world = new World(db, new AgentSources(herdr.source, sdk), () => inbox.state(), () => new Date(Date.now() + clock.ahead), new SessionFiles({ claude: join(root, ".claude", "projects"), codex: join(root, "none") }), { moves: () => moves });
  moves = new Moves({ terminal: herdr.source, office: sdk, agents: () => world.state().agents, preview: () => preview.enabled(), goneMs: 200, pollMs: 5, ...extra });
  const ada = () => world.state().agents.find((a) => a.name === adaName)!;
  const adaName = world.state().agents.find((a) => a.paneId === "p-ada")!.name;
  return { root, cwd, db, live, herdr, claude, sessions, sdk, preview, world, moves, ada, write, later };
}

const refusal = (status: number, text: RegExp) => (err: unknown) => err instanceof InboxError && err.status === status && text.test(err.message);

test("the preview is off by default: no agent is offered a move into the office, and a move is refused until it is on", async (t) => {
  const o = moveOffice(t);
  assert.equal(o.preview.enabled(), false);
  assert.equal(o.ada().capabilities?.move, undefined, "nothing offered");
  await assert.rejects(o.moves.move(o.ada().id, "office"), refusal(409, /turn them on in Settings/));
  assert.deepEqual(o.herdr.calls, [], "its terminal untouched");

  o.preview.set(true);
  assert.equal(new SdkPreview(o.db).enabled(), true, "the founder's choice is kept");
  o.world.invalidate();
  assert.equal(o.ada().capabilities?.move, "office");
});

test("moving into the office resumes the same conversation under the same name: the same agent, its pane closed before claude starts", async (t) => {
  const o = moveOffice(t);
  o.preview.set(true);
  const before = o.ada();
  o.herdr.behaviour.onClose = () => assert.equal(o.claude.attachments.length, 0, "nothing runs the conversation in the office yet");

  assert.deepEqual(await o.moves.move(before.id, "office"), { agentId: before.id, runs: "office" });
  assert.deepEqual(o.herdr.calls, ["close p-ada"], "its pane closed, nothing else started in herdr");
  const options = o.claude.latest().options;
  assert.equal(options.resume, SID, "claude resumes the conversation it recorded");
  assert.equal(options.sessionId, undefined);
  assert.equal(options.cwd, o.cwd);

  const after = o.ada();
  assert.equal(after.id, before.id, "the office knows it as the same agent");
  assert.match(after.paneId ?? "", /^sdk:[0-9a-f]{16}$/);
  assert.equal(after.capabilities?.conversation, true);
  assert.equal(after.capabilities?.move, "terminal", "and offers the way back");
  assert.ok(!JSON.stringify(o.world.state()).includes(SID), "the world never carries the raw session id");
});

test("a session that does not start in the office is resumed in its terminal: claude --resume, under its name, in its checkout", async (t) => {
  const o = moveOffice(t, { init: "fail" });
  o.preview.set(true);
  const id = o.ada().id;

  await assert.rejects(o.moves.move(id, "office"), refusal(502, /did not start in the office .* runs in its terminal again, in the same conversation/));
  assert.deepEqual(o.herdr.calls, ["close p-ada", `open ${o.cwd} as ${o.ada().name}`, "start p-new-1 Ada"]);
  const [start] = o.herdr.started;
  assert.equal(start!.harness, "claude");
  assert.deepEqual(start!.args.slice(-4), ["--resume", SID, "--system-prompt-snapshot", "off"], "the same conversation, on the prompt passed now");
  assert.ok(start!.args.includes("--append-system-prompt"), "with the office's tag rules, as any start without a brief");
  assert.equal(o.sessions.live().length, 0, "the office's record of it is closed");
  const back = o.ada();
  assert.equal(back.id, id, "still the same agent");
  assert.equal(back.paneId, "p-new-1");
});

test("moving back to its terminal ends the office's session first, then resumes it there; a terminal that will not start puts it back", async (t) => {
  const o = moveOffice(t);
  o.preview.set(true);
  const id = o.ada().id;
  await o.moves.move(id, "office");
  const first = o.claude.latest();

  // Herdr refuses the start: claude resumes in the office again.
  o.herdr.behaviour.startFails = true;
  await assert.rejects(o.moves.move(id, "terminal"), refusal(502, /did not start in a terminal .* runs in the office again, in the same conversation/));
  assert.ok(first.closed(), "the first office session ended before the terminal was tried");
  assert.equal(o.claude.attachments.length, 2);
  assert.equal(o.claude.latest().options.resume, SID);
  assert.match(o.ada().paneId ?? "", /^sdk:/);

  o.herdr.behaviour.startFails = false;
  const second = o.claude.latest();
  o.preview.set(false);
  o.world.invalidate();
  assert.equal(o.ada().capabilities?.move, "terminal", "with the preview off, the way back is still offered");
  assert.deepEqual(await o.moves.move(id, "terminal"), { agentId: id, runs: "terminal" });
  assert.ok(second.closed(), "the office's claude ended before herdr resumed the conversation");
  const start = o.herdr.started.at(-1)!;
  assert.equal(start.name, "Ada");
  assert.deepEqual(start.args.slice(-4), ["--resume", SID, "--system-prompt-snapshot", "off"]);
  assert.equal(o.sessions.live().length, 0);
  const after = o.ada();
  assert.equal(after.id, id, "the same agent, in its terminal again");
  assert.equal(after.paneId, start.paneId);
  assert.equal(after.capabilities?.move, undefined, "the preview is off: no move into the office is offered");
});

test("a pane herdr will not close stays as it was: the office's record of the move is closed and nothing starts", async (t) => {
  const o = moveOffice(t);
  o.preview.set(true);
  o.herdr.behaviour.closeFails = true;
  await assert.rejects(o.moves.move(o.ada().id, "office"), refusal(502, /would not close .* stays in its terminal/));
  assert.equal(o.claude.attachments.length, 0);
  assert.equal(o.sessions.live().length, 0, "no live record holds its session id");
  assert.equal(o.ada().paneId, "p-ada");
});

test("a move is refused while the agent works, for a session herdr did not start by name, and when claude has no record of it", async (t) => {
  const o = moveOffice(t);
  o.preview.set(true);
  o.live[0]!.status = "working";
  o.world.invalidate();
  await assert.rejects(o.moves.move(o.ada().id, "office"), refusal(409, /is working; move it once it is idle/));

  o.live[0]!.status = "idle";
  o.live[0]!.name = null;
  o.world.invalidate();
  const unnamed = o.world.state().agents.find((a) => a.paneId === "p-ada")!;
  assert.equal(unnamed.capabilities?.move, undefined);
  await assert.rejects(o.moves.move(unnamed.id, "office"), refusal(409, /not started by name in herdr/));

  o.live[0]!.name = "Ada";
  o.live[0]!.sessionId = "0a0a0a0a-1b1b-4c2c-8d3d-4e4e4e4e4e4e";
  o.world.invalidate();
  await assert.rejects(o.moves.move(o.ada().id, "office"), refusal(409, /no record of .* conversation yet/));
  assert.deepEqual(o.herdr.calls, [], "nothing was closed");
  assert.equal(o.claude.attachments.length, 0);
});

test("a move never starts claude without the model and effort: unknown, it is refused with nothing closed; right after the office resumed it in a terminal, it is what it was resumed with, until something newer is said", async (t) => {
  const o = moveOffice(t);
  o.preview.set(true);
  const id = o.ada().id;
  const effort = () => o.ada().effort?.current ?? null;
  assert.equal(effort(), "high");
  // Resumed by someone else since: nothing says at which effort.
  o.write(ended);
  o.later();
  assert.equal(effort(), null);
  await assert.rejects(o.moves.move(id, "office"), refusal(409, /does not know which effort .* its next reply says it/));
  assert.deepEqual(o.herdr.calls, [], "its terminal untouched");
  assert.equal(o.sessions.live().length, 0);

  o.write(reply("medium"));
  o.later();
  await o.moves.move(id, "office");
  assert.equal(o.claude.latest().options.effort, "medium");
  o.write(ended);
  await o.moves.move(id, "terminal");
  o.later();
  assert.deepEqual([o.ada().model?.id, effort()], ["claude-opus-5-6", "medium"], "the transcript says none yet: as it was started");
  await o.moves.move(id, "office");
  assert.deepEqual([o.claude.latest().options.model, o.claude.latest().options.effort], ["claude-opus-5-6", "medium"], "moved on at once, at the same effort");

  await o.moves.move(id, "terminal");
  await new Promise((r) => setTimeout(r, 2));
  o.write({ type: "user", isSidechain: false, timestamp: new Date().toISOString(), message: { role: "user", content: "<local-command-stdout>Set model to `claude-opus-5-5` and saved as your default for new sessions</local-command-stdout>" } });
  o.later();
  assert.equal(effort(), null, "another model since has its own effort");
  o.write(reply("low"), ended);
  o.later();
  assert.equal(effort(), null, "it replied and ended since: what the office started is over");
  await assert.rejects(o.moves.move(id, "office"), refusal(409, /does not know which effort/));
});

test("a session in the office without a known model or effort is not moved to a terminal, and goes on", async () => {
  const shown = { id: "a1", name: "Ada", harness: "claude", role: "member", status: "idle", paneId: "sdk:0000000000000001", teamId: null, model: null } as WorldAgent;
  const held = { name: "Ada", cwd: "/x", sessionId: SID, model: null as string | null, effort: "high" as string | null };
  const closed: string[] = [];
  const office: MoveOffice = { open: () => "", recorded: async () => true, startAgent: async () => {}, closePane: async (h) => { closed.push(h); }, released: async () => true, session: () => held };
  const herdr = { available: () => true, live: () => [], openPane: async () => "p-2", startAgent: async () => {}, closePane: async () => {} };
  const moves = new Moves({ terminal: herdr, office, agents: () => [shown], preview: () => true });
  await assert.rejects(moves.move("a1", "terminal"), refusal(409, /does not know which model .* choose it in its panel/));
  Object.assign(held, { model: "claude-opus-5-6", effort: null });
  await assert.rejects(moves.move("a1", "terminal"), refusal(409, /does not know which effort/));
  assert.deepEqual(closed, []);
  held.effort = "high";
  await moves.move("a1", "terminal");
  assert.deepEqual(moves.startedWith("p-2", SID)?.effort, "high");
  assert.equal(moves.startedWith("p-9", SID), null, "only in the pane it was started in");
});

test("a lead on v1, another harness, an offline agent, one being switched and a second move at once are refused; the capability says the same", async () => {
  const agent = (over: Partial<WorldAgent>): WorldAgent => ({ id: "a1", name: "Ada", harness: "claude", role: "member", status: "idle", paneId: "p-ada", teamId: null, ...RUNS, ...over }) as WorldAgent;
  let shown: WorldAgent = agent({});
  let release!: () => void;
  const herdr = {
    available: () => true,
    live: (): LiveAgent[] => [{ paneId: "p-ada", harness: "claude", sessionId: SID, cwd: "/x", status: "idle", title: null, name: "Ada" }],
    openPane: async () => "p-2",
    startAgent: async () => {},
    closePane: () => new Promise<void>((r) => (release = r)),
  };
  const office: MoveOffice = { open: () => "sdk:0000000000000001", recorded: async () => true, startAgent: async () => {}, closePane: async () => {}, released: async () => true, session: () => null };
  const switching = new Set<string>();
  const moves = new Moves({ terminal: herdr, office, agents: () => [shown], preview: () => true, held: () => switching, goneMs: 50, pollMs: 5 });

  switching.add("a1");
  await assert.rejects(moves.move("a1", "office"), refusal(409, /being switched to another harness/));
  switching.clear();
  for (const [over, text] of [
    [{ role: "lead" }, /a lead on today's talk; a lead moves only on talk v2/],
    [{ harness: "codex" }, /only a Claude session moves/],
    [{ paneId: null, status: "offline" }, /is not running/],
    [{ status: "blocked" }, /waiting on you/],
  ] as const) {
    shown = agent(over as Partial<WorldAgent>);
    assert.equal(moves.offer(shown), shown.status === "blocked" ? "office" : null, `offered: ${JSON.stringify(over)}`);
    await assert.rejects(moves.move("a1", "office"), refusal(409, text));
  }
  shown = agent({});
  const first = moves.move("a1", "office");
  await new Promise((r) => setTimeout(r, 5));
  await assert.rejects(moves.move("a1", "office"), refusal(409, /being moved already/));
  release();
  await first.catch(() => {});
});

const LEAD_BRIEF = `You run the project "Orbit". ${firstMate(leadBrief("Orbit", false, { text: "", path: "" }, [], 2), 2)}`;

test("a lead on talk v2 moves with its brief: in the office it sits in its seat, and back in its terminal it has its brief and the office's tools", async (t) => {
  let brief: string | null = LEAD_BRIEF;
  const asked: string[] = [];
  const o = moveOffice(t, {}, { talk: () => 2, brief: (id, cwd) => (asked.push(`${id} ${cwd}`), brief) });
  o.preview.set(true);
  o.db.prepare("UPDATE world_agents SET role = 'lead' WHERE id = ?").run(o.ada().id);
  o.world.invalidate();
  const id = o.ada().id;
  assert.equal(o.ada().capabilities?.move, "office", "offered on v2");

  // One whose brief the office cannot compose stays where it is.
  brief = null;
  await assert.rejects(o.moves.move(id, "office"), refusal(409, /cannot compose .*lead brief/));
  assert.deepEqual(o.herdr.calls, [], "its terminal untouched");

  brief = LEAD_BRIEF;
  await o.moves.move(id, "office");
  assert.ok(asked.every((a) => a === `${id} ${o.cwd}`), "its brief composed for its checkout");
  const options = o.claude.latest().options;
  assert.equal(options.resume, SID, "the same conversation");
  const prompt = options.systemPrompt as { type: "custom"; prompt: string[]; snapshot: boolean };
  assert.equal(prompt.snapshot, false, "sent as composed now, not the prompt its conversation first ran with");
  const parts = prompt.prompt;
  assert.deepEqual([parts[0], parts[1]], [leadPrefixV2(), DYNAMIC_BOUNDARY], "its seat's prompt, from its brief");
  assert.match(parts[2]!, /^You run the project "Orbit"/);
  assert.deepEqual([options.tools, options.permissionMode], [LEAD_TOOLS, "dontAsk"], "the lead rule, not a coding session's tools");
  assert.match(o.ada().paneId ?? "", /^sdk:/);
  assert.equal(o.ada().capabilities?.move, "terminal");

  await o.moves.move(id, "terminal");
  const start = o.herdr.started.at(-1)!;
  const flags = briefFlags("claude", o.cwd, LEAD_BRIEF, 2);
  assert.deepEqual(start.args.slice(-flags.length - 4), [...flags, "--resume", SID, "--system-prompt-snapshot", "off"], "as a lead's start gives it: its brief and the office's tools, not the prompt claude recorded");
  assert.ok(officeToolsFlags().every((f) => start.args.includes(f)));
});

test("while what the office started has not exited, nothing resumes the conversation in a terminal", async () => {
  const shown = { id: "a1", name: "Ada", harness: "claude", role: "member", status: "idle", paneId: "p-ada", teamId: null, ...RUNS } as WorldAgent;
  const live: LiveAgent[] = [{ paneId: "p-ada", harness: "claude", sessionId: SID, cwd: "/x", status: "idle", title: null, name: "Ada" }];
  const started: string[] = [];
  const herdr = {
    available: () => true,
    live: () => live,
    openPane: async () => "p-2",
    startAgent: async (pane: string) => { started.push(pane); },
    closePane: async () => { live.length = 0; },
  };
  const office: MoveOffice = {
    open: () => "sdk:0000000000000001",
    recorded: async () => true,
    startAgent: async () => { throw new Error("claude did not answer its initialize"); },
    closePane: async () => {},
    released: async () => false,
    session: () => null,
  };
  const moves = new Moves({ terminal: herdr, office, agents: () => [shown], preview: () => true, goneMs: 50, pollMs: 5 });
  await assert.rejects(moves.move("a1", "office"), refusal(502, /has not exited yet\. Claude keeps its conversation/));
  assert.deepEqual(started, [], "no second claude on the same conversation");
});

test("over HTTP: the preview switch, read and set; a move with a bad destination is refused; a service without them says so", async (t) => {
  const o = moveOffice(t);
  const { inbox } = tempOffice(t, { prefix: "sdk-move-http" });
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, sdkPreview: o.preview, moves: o.moves }));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://localhost:${port}`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  assert.deepEqual(await (await fetch(`${base}/api/settings/sdk-preview`)).json(), { enabled: false });
  const on = await post("/api/settings/sdk-preview", { enabled: true });
  assert.deepEqual([on.status, await on.json()], [200, { enabled: true }]);
  assert.equal(o.preview.enabled(), true);
  assert.equal((await post("/api/settings/sdk-preview", { enabled: "yes" })).status, 400);
  assert.equal((await post(`/api/world/agents/${o.ada().id}/move`, { to: "elsewhere" })).status, 400);
  assert.equal((await post("/api/world/agents/nobody/move", { to: "office" })).status, 404);
  const moved = await post(`/api/world/agents/${o.ada().id}/move`, { to: "office" });
  assert.deepEqual([moved.status, await moved.json()], [200, { agentId: o.ada().id, runs: "office" }]);

  const bare = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null }));
  t.after(() => new Promise<void>((resolve) => bare.server.close(() => resolve())));
  assert.equal((await fetch(`http://localhost:${bare.port}/api/settings/sdk-preview`)).status, 404);
  assert.equal((await fetch(`http://localhost:${bare.port}/api/world/agents/x/move`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"to":"office"}' })).status, 404);
});

test("the Move button follows the capability alone, and is enabled only while the agent is free", () => {
  assert.equal(moveButton({ name: "Ada", status: "idle", capabilities: {} }), null, "not offered, not shown");
  assert.deepEqual(moveButton({ name: "Ada", status: "idle", capabilities: { move: "office" } }), {
    to: "office", label: "Move to the office", title: "Its terminal pane closes and the same conversation goes on in the office, where you read and answer it", enabled: true,
  });
  const back = moveButton({ name: "Ada", status: "done", capabilities: { move: "terminal" } })!;
  assert.deepEqual([back.to, back.label, back.enabled], ["terminal", "Move to its terminal", true]);
  const busy = moveButton({ name: "Ada", status: "working", capabilities: { move: "office" } })!;
  assert.deepEqual([busy.enabled, busy.title], [false, "Ada is busy: move it once it is idle"]);
});
