// Opening a session the office runs itself on a conversation claude already has (sdk-source.ts open with a session id, and
// AgentSources.openSession, which teams.ts reaches): a move from a terminal, or a finished project's revive. The start
// resumes the conversation claude recorded and never starts a fresh one in its place; a lead's seat is refused with an error
// of its own and leaves no live record; two sessions never hold one conversation, and a cut record makes way.
// Claude is the scripted stand-in: no process, no model.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { AgentSources } from "../src/server/agent-sources.ts";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import { openDatabase } from "../src/server/db.ts";
import { InboxError } from "../src/server/errors.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { type Person, SdkSource, SeatUnsupportedError } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { fakeHerdr } from "./helpers.ts";
import { scriptedClaude } from "./scripted-claude.ts";

const SID = "6f1c2b9e-0d3a-4c51-9a7e-2b8f4d0e1a33";
const UNRECORDED = "0a0a0a0a-1b1b-4c2c-8d3d-4e4e4e4e4e4e";
const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };

function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rs-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // The session's HOME, which is not the office's: claude reads its transcripts there.
  const home = join(root, "home");
  const cwd = join(root, "repo");
  mkdirSync(cwd, { recursive: true });
  const folder = join(home, ".claude", "projects", encodeClaudeProjectDir(cwd));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${SID}.jsonl`), `${JSON.stringify({ type: "user", sessionId: SID })}\n`);
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(root, "sessions"));
  const claude = scriptedClaude();
  const person: Person = { executable: "/nonexistent/claude", env: { HOME: home, PATH: "/usr/bin:/bin" }, home, rules: RULES };
  const sdk = new SdkSource(sessions, {
    runtime: { person: async () => person, connect: async () => ({ detach: () => {} }), query: claude.query },
    receiptMs: 2000,
    driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 },
    release: { releaseMs: 20, pollMs: 5 },
  });
  t.after(() => sdk.stop());
  const sources = new AgentSources(fakeHerdr().source, sdk);
  return { root, home, cwd, db, sessions, claude, sdk, sources };
}

const record = (o: ReturnType<typeof setup>, handle: string) => o.sessions.get(handle.slice("sdk:".length))!;

test("a session opened on a recorded conversation resumes it at its start, through the agent sources as teams.ts reaches them", async (t) => {
  const o = setup(t);
  const handle = o.sources.openSession(o.cwd, { sessionId: SID, agentId: "a-lead", teamId: "t-1", worktree: o.cwd });
  assert.match(handle, /^sdk:[0-9a-f]{16}$/);
  const r = record(o, handle);
  assert.deepEqual([r.sessionId, r.agentId, r.teamId, r.worktree, r.seat, r.state], [SID, "a-lead", "t-1", o.cwd, "crew", "starting"], "kept in the record, nothing started");
  assert.equal(o.claude.attachments.length, 0);

  await o.sources.startAgent(handle, "Ada", "claude", ["--model", "claude-haiku-5-5"]);
  assert.equal(o.claude.latest().options.resume, SID, "claude goes on with the conversation it recorded");
  assert.equal(o.claude.latest().options.sessionId, undefined);
});

test("an id claude has no record of is refused at the start, before anything runs, and the record closes: never a fresh start in its place", async (t) => {
  const o = setup(t);
  const handle = o.sdk.open(o.cwd, { sessionId: UNRECORDED });
  await assert.rejects(o.sdk.startAgent(handle, "Ada", "claude", []), (err: unknown) => err instanceof AgentStartingError && /no record of the conversation to resume/.test((err as Error).message) && !(err as Error).message.includes(UNRECORDED));
  assert.equal(o.claude.attachments.length, 0, "nothing was spawned");
  assert.equal(record(o, handle).state, "ended");
  assert.deepEqual(o.sdk.live(), []);

  // Without a given id the office starts a new conversation under a new one.
  const fresh = o.sdk.open(o.cwd);
  await o.sdk.startAgent(fresh, "Bo", "claude", []);
  assert.equal(o.claude.latest().options.resume, undefined);
  assert.equal(o.claude.latest().options.sessionId, record(o, fresh).sessionId);
});

test("a lead's seat is refused with an error of its own and leaves no live record; a malformed id is refused", async (t) => {
  const o = setup(t);
  assert.throws(() => o.sources.openSession(o.cwd, { seat: "lead", sessionId: SID }), (err: unknown) => err instanceof SeatUnsupportedError && err instanceof InboxError && err.code === "seat_unsupported" && err.status === 409);
  assert.deepEqual(o.sessions.live(), [], "no record at all");
  assert.throws(() => o.sdk.open(o.cwd, { sessionId: "../../etc" }), (err: unknown) => err instanceof InboxError && err.status === 400);

  // A lead record from elsewhere (an older office, a hand edit) is refused at its start the same way, and closed.
  const handle = o.sdk.open(o.cwd);
  o.db.prepare("UPDATE sdk_sessions SET seat = 'lead' WHERE id = ?").run(handle.slice(4));
  await assert.rejects(o.sdk.startAgent(handle, "Ada", "claude", []), (err: unknown) => err instanceof SeatUnsupportedError && err.code === "seat_unsupported");
  assert.equal(record(o, handle).state, "ended");
  assert.equal(o.claude.attachments.length, 0);
});

test("two sessions never hold one conversation: a running or starting one refuses another; a cut record makes way", async (t) => {
  const o = setup(t);
  const first = o.sdk.open(o.cwd, { sessionId: SID });
  assert.throws(() => o.sdk.open(o.cwd, { sessionId: SID }), (err: unknown) => err instanceof InboxError && err.status === 409 && err.code === "session_running", "one still starting");
  await o.sdk.startAgent(first, "Ada", "claude", []);
  assert.throws(() => o.sdk.open(o.cwd, { sessionId: SID }), (err: unknown) => err instanceof InboxError && err.code === "session_running", "one running");

  // The office goes away and comes back to find its keeper gone: the record is cut, and nothing runs behind it.
  await o.sdk.closePane(first);
  const cut = o.sdk.open(o.cwd, { sessionId: SID });
  o.db.prepare("UPDATE sdk_sessions SET state = 'cut' WHERE id = ?").run(cut.slice(4));
  const next = o.sdk.open(o.cwd, { sessionId: SID });
  assert.equal(record(o, cut).state, "ended", "the cut record is closed, not a constraint error");
  assert.match(record(o, cut).error ?? "", /took over its conversation/);
  await o.sdk.startAgent(next, "Ada", "claude", []);
  assert.equal(o.claude.latest().options.resume, SID);
});

test("the projects folder the sessions' claude reads is under the session's HOME, which can differ from the office's", async (t) => {
  const o = setup(t);
  assert.equal(await o.sources.claudeProjects(o.cwd), join(o.home, ".claude", "projects"));
  assert.notEqual(await o.sdk.claudeProjects(o.cwd), join(process.env.HOME ?? "", ".claude", "projects"));
});

test("the conversation a running session holds is read inside the office by its handle: the session id and its transcript, never for a pane or a session not running", async (t) => {
  const o = setup(t);
  const handle = o.sources.openSession(o.cwd, { sessionId: SID });
  assert.equal(o.sources.harnessSession(handle), null, "not before it runs");
  await o.sources.startAgent(handle, "Ada", "claude", []);
  const transcript = join(o.home, ".claude", "projects", encodeClaudeProjectDir(o.cwd), `${SID}.jsonl`);
  assert.deepEqual(o.sources.harnessSession(handle), { sessionId: SID, transcript }, "under the session's own HOME");
  assert.equal(o.sources.live().find((l) => l.paneId === handle)?.sessionId, null, "and still never on its LiveAgent");
  assert.equal(o.sources.harnessSession("w1:p1"), null, "a herdr pane's is on its LiveAgent");
  assert.equal(o.sources.harnessSession("sdk:00000000000000ff"), null);

  // A new conversation has no transcript until claude writes one.
  const fresh = o.sources.openSession(o.cwd);
  await o.sources.startAgent(fresh, "Bo", "claude", []);
  const held = o.sources.harnessSession(fresh)!;
  assert.equal(held.sessionId, record(o, fresh).sessionId);
  assert.equal(held.transcript, null);

  await o.sources.closePane(handle);
  assert.equal(o.sources.harnessSession(handle), null, "not once it has ended");
});
