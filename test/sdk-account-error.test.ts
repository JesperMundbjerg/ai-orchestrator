// A session the office runs that its harness stopped on the person's account (claude's rate_limit when its usage limit is
// reached, Codex's usage limit, Pi's spent allowance, a sign-in that failed) asks nobody anything: the office says why it
// stopped (WorldAgent.stoppedWhy, which the service fills) on the agent, its lane, its team's line and the founder's
// notification, never "stuck at a prompt" or waiting on the founder, and Needs you gains nothing. It still takes the
// office's deliveries, messages and the founder's replies, as its harness does: the next one clears the stop, so "the limits
// are back, carry on" reaches it.

import { PATIENT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { AgentSources } from "../src/server/agent-sources.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { projectQueue } from "../src/server/queue.ts";
import { ClaudeDriver } from "../src/server/sdk/claude-driver.ts";
import type { ClaudeSessionSpec } from "../src/server/sdk/claude-options.ts";
import { CodexDriver } from "../src/server/sdk/codex-driver.ts";
import { PiDriver } from "../src/server/sdk/pi-driver.ts";
import { type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { whyBlocked, whyStuck } from "../src/shared/stuck.ts";
import type { WorldAgent } from "../src/shared/types.ts";
import { agentLabel, teamLine } from "../src/ui/talk/status.ts";
import { needsYou } from "../src/ui/queue.ts";
import { git } from "./helpers.ts";
import { until } from "./keeper-helpers.ts";
import { ScriptedAppServer } from "./scripted-codex.ts";
import { ScriptedPi } from "./scripted-pi.ts";
import { assistantError, type ClaudeScript, replay, result, scriptedClaude, state } from "./scripted-claude.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const text = (m: SDKUserMessage) => (typeof m.message.content === "string" ? m.message.content : JSON.stringify(m.message.content));

/** A claude whose every turn ends on its usage limit (claude's `rate_limit`) while `limit.on`, as Rawiri's did live. */
function limitedClaude(limit: { on: boolean }): ClaudeScript {
  return {
    onInput: (message, at) => {
      if (message.shouldQuery === false) return at.emit(replay(message));
      at.emit(state("running"));
      at.emit(replay(message));
      if (limit.on) at.emit(assistantError("rate_limit"));
      at.emit(result());
      at.emit(state("idle"));
    },
  };
}

/**
 * An office in a repository whose adapter has Ada's lane: Ada is a session the office runs (scripted claude), Bo a herdr
 * agent; what herdr is told and typed is kept.
 */
async function office(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "account-error-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "lantern");
  execFileSync("git", ["init", "-q", "-b", "dev", repo]);
  writeFileSync(join(repo, "orchestrator.json"), JSON.stringify({ project: "lantern", lanes: [{ name: "search", worktree: "." }] }));
  git(repo, "add", "orchestrator.json");
  git(repo, "commit", "-q", "-m", "init");

  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(root, "sessions"));
  let ada = "";
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(root, "files"), presence, undefined, {
    officeSession: (session) => (ada && session.harness === "claude" && session.sessionId === sessions.get(ada.slice(4))?.sessionId ? ada : null),
  });
  const limit = { on: true };
  const claude = scriptedClaude(limitedClaude(limit));
  const person: Person = { executable: "/nonexistent/claude", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules: RULES };
  const source = new SdkSource(sessions, { runtime: { person: async () => person, connect: async () => ({ detach: () => {} }), query: claude.query }, receiptMs: 5000 });
  t.after(() => source.stop());
  const herdrLive: LiveAgent[] = [];
  const typed: string[] = [];
  const notices: Array<{ title: string; body: string }> = [];
  const refused = async () => { throw new Error("not in this test"); };
  const herdr: AgentSource = {
    available: () => true, live: () => herdrLive, canPrompt: async () => true,
    prompt: async (pane, words) => void typed.push(`${pane}: ${words}`), notify: async (title, body) => void notices.push({ title, body }),
    createWorktree: refused, startAgent: async () => {}, closePane: async () => {}, removeWorktree: async () => {},
  };
  const world = new World(db, new AgentSources(herdr, source), () => inbox.state(), undefined, undefined, { replies: inbox });
  ada = source.open(repo);
  await source.startAgent(ada, "Ada", "claude", []);
  const agent = (pane: string) => world.state().agents.find((a) => a.paneId === pane)!;
  const inputs = () => claude.latest().inputs.filter((m) => m.shouldQuery !== false);
  return { repo, sessions, inbox, world, source, limit, inputs, herdrLive, typed, notices, ada, agent };
}

test("a session its usage limit stopped says so on the agent, its lane, its team's line and the founder's notification, never stuck at a prompt or waiting on the founder", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  const team = await o.world.createTeam({ name: "Mission Control", standing: true });
  o.world.updateAgent(o.agent(o.ada).id, { teamId: team.id, role: "lead" });
  await o.world.react();

  await o.source.prompt(o.ada, "Start on the search page.");
  await until(() => o.agent(o.ada).status === "blocked", "Ada stopped", 5000);
  const ada = o.agent(o.ada);
  assert.equal(ada.stoppedWhy, "usage limit reached", "the office says why, in plain words, not claude's code");
  assert.equal(ada.waitingOnYou, false, "it asks the founder nothing");
  assert.deepEqual(needsYou(o.inbox.state(), "all", null), [], "and Needs you gains nothing");
  assert.equal(agentLabel(ada), "stopped: usage limit reached", "its lamp says why it stopped");

  const state = o.world.state();
  const blocked = state.teams.find((x) => x.id === team.id)!;
  assert.deepEqual([blocked.status, blocked.blockedBy], ["blocked", [ada.id]], "its team is held up by it");
  const agents = new Map(state.agents.map((a) => [a.id, a]));
  assert.equal(teamLine(blocked, agents).text, `Blocked · ${ada.name} stopped: usage limit reached`);
  assert.equal(projectQueue(state, "lantern").lanes[0]!.why, `${ada.name} stopped: usage limit reached`, "its lane says why, never stuck at a prompt");

  await o.world.react();
  assert.deepEqual(o.notices, [{ title: "Mission Control is blocked", body: `${ada.name} stopped: usage limit reached.` }], "the founder's notification says why");
  assert.ok(!JSON.stringify(state).includes("rate_limit"), "claude's own code is not what the office shows");
});

test("a session its usage limit stopped still takes the founder's reply and the lead's messages; the next one clears the stop and it carries on, while a herdr agent stuck at a prompt is never typed into", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  await o.source.prompt(o.ada, "Start on the search page.");
  await until(() => o.agent(o.ada).stoppedWhy !== undefined, "Ada stopped", 5000);

  // Bo is blocked at a prompt in his herdr pane: nothing is typed into him, and he is still stuck at a prompt.
  o.herdrLive.push({ paneId: "p-bo", harness: "claude", sessionId: "bo", cwd: o.repo, status: "blocked", title: null, name: "Bo" });
  const bo = o.agent("p-bo");
  o.world.messages.tell(bo.id, { text: "Bo, look at the tests." });

  // The founder answers something Ada asked: the office types it into her stopped session.
  const session = { harness: "claude" as const, sessionId: o.sessions.get(o.ada.slice(4))!.sessionId!, cwd: o.repo };
  const { itemId } = o.inbox.submit({ session, item: { type: "decide", title: "Which index for the search?", options: ["Trigram: matches inside words, so a search finds partial names; the index grows about threefold", "Prefix: matches word starts only, a small index that is quick to build; it can be swapped later"] } });
  const reply = o.inbox.answer(itemId, { revision: 1, action: "choose", choice: "a", text: "Trigram." });
  await o.world.react();
  await until(() => o.inputs().length === 2, "the reply typed in", 5000);
  assert.match(text(o.inputs()[1]!), /Trigram\./, "the founder's reply reached the stopped session");
  assert.deepEqual(o.inputs()[1]!.origin, { kind: "human" }, "from the founder");
  await until(() => o.inbox.reply(reply.id).state === "delivered", "the reply delivered", 5000);
  await until(() => o.agent(o.ada).stoppedWhy === "usage limit reached", "Ada stopped again", 5000);
  assert.deepEqual(o.typed, [], "Bo, blocked at a prompt, is never typed into");

  // The lead's message once the limits are back: it reaches her, and she carries on.
  o.limit.on = false;
  const lead = o.world.messages.tell(o.agent(o.ada).id, { text: "The limits are back, carry on." });
  await o.world.messages.deliver(o.world.state());
  assert.equal(o.world.messages.message(lead.id).deliveries[0]!.state, "delivered");
  assert.match(text(o.inputs()[2]!), /The limits are back, carry on\./);
  await until(() => o.agent(o.ada).status === "idle", "Ada carrying on", 5000);
  assert.equal(o.agent(o.ada).stoppedWhy, undefined, "the stop cleared");
  assert.deepEqual(o.typed, []);
  assert.equal(whyStuck([o.agent("p-bo")]), `${bo.name} is stuck at a prompt`);
});

test("why a team is held up names each kind: an answer owed the founder, a session stopped (one line per reason), a prompt", () => {
  const a = (name: string, more: Partial<WorldAgent> = {}) => ({ name, waitingOnYou: false, status: "blocked", ...more }) as WorldAgent;
  assert.equal(
    whyStuck([a("Ada", { stoppedWhy: "usage limit reached" }), a("Bo"), a("Cy", { waitingOnYou: true }), a("Di", { stoppedWhy: "usage limit reached" }), a("Ed", { stoppedWhy: "account needs attention: billing" })]),
    "Cy waits for your answer; Ada and Di stopped: usage limit reached; Ed stopped: account needs attention: billing; Bo is stuck at a prompt",
  );
  assert.equal(whyStuck([a("Ada", { waitingOnYou: true, stoppedWhy: "usage limit reached" })]), "Ada waits for your answer; Ada stopped: usage limit reached", "both, when it is both");
  assert.equal(whyBlocked(a("Ada", { stoppedWhy: "usage limit reached" })), "Ada stopped: usage limit reached");
  assert.equal(whyBlocked(a("Bo")), "Bo is stuck at a prompt");
  assert.equal(agentLabel(a("Bo")), "waiting at a prompt");
});

// ── each harness's words ────────────────────────────────────────────────────────────────────────────────────────────

const spec: ClaudeSessionSpec = {
  shape: { seat: "crew", systemPrompt: { preset: "claude_code", append: "You are crew." } },
  cwd: "/w",
  executable: "/person/bin/claude",
  env: { HOME: "/person", PATH: "/usr/bin", CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" },
  rules: RULES,
  instructions: null,
  session: { id: "11111111-2222-3333-4444-555555555555" },
};
const say = (d: { deliver: ClaudeDriver["deliver"] }, words: string) => d.deliver({ uuid: randomUUID(), text: words, said: { by: "agent", agentId: "a1" } });

test("claude's account errors are said in plain words while the session is stopped, and free; the next delivery clears them", { timeout: PATIENT_MS }, async () => {
  const words: Array<[string, string]> = [
    ["rate_limit", "usage limit reached"],
    ["authentication_failed", "account needs attention: its sign-in failed"],
    ["billing_error", "account needs attention: billing"],
    ["account_on_hold", "account needs attention: it is on hold"],
  ];
  for (const [error, why] of words) {
    const claude = scriptedClaude({ onInput: (m, at) => (at.emit(state("running")), at.emit(replay(m)), at.emit(assistantError(error)), at.emit(state("idle"))) });
    const d = new ClaudeDriver(spec, () => {}, { query: claude.query, wedgeMs: 200, settleMs: 20, graceMs: 200 });
    await d.open();
    assert.equal(d.stoppedWhy, null, "not before");
    say(d, "Go.");
    await until(() => d.state === "error", "the stop", 3000);
    assert.equal(d.stoppedWhy, why, error);
    assert.equal(d.why, error, "its record keeps claude's code");
    assert.equal(d.free, true);
    assert.equal(say(d, "Again."), true, "the next delivery is written");
    assert.equal(d.stoppedWhy, null, "and clears it");
    await d.end();
  }
  const other = scriptedClaude({ onInput: (m, at) => (at.emit(state("running")), at.emit(replay(m)), at.emit(assistantError("server_error")), at.emit(state("idle"))) });
  const d = new ClaudeDriver(spec, () => {}, { query: other.query, wedgeMs: 200, settleMs: 20, graceMs: 200 });
  await d.open();
  say(d, "Go.");
  await until(() => d.state === "idle", "the turn's end", 3000);
  assert.equal(d.stoppedWhy, null, "an error that is not the account's stops nothing");
  await d.end();
});

test("Codex's usage limit and sign-in, and Pi's spent allowance and failed sign-in, are said the same way, free, and cleared by the next delivery", { timeout: PATIENT_MS }, async () => {
  for (const [kind, why] of [["usageLimitExceeded", "usage limit reached"], ["unauthorized", "account needs attention: its sign-in failed"]] as const) {
    const server = new ScriptedAppServer({ turn: "held" });
    const d = new CodexDriver({ cwd: "/w", executable: "/person/bin/codex", env: { HOME: "/person" }, spawn: server.spawn }, () => {}, { wedgeMs: 200, settleMs: 20, graceMs: 200, openMs: 300 });
    await d.open();
    say(d, "Go.");
    await until(() => server.turnId !== null, "the turn", 3000);
    server.completeTurn("failed", { message: "Codex's own words", codexErrorInfo: kind, additionalDetails: null });
    await until(() => d.state === "error", "the stop", 3000);
    assert.equal(d.stoppedWhy, why, kind);
    assert.equal(d.why, "Codex's own words");
    assert.equal(d.free, true);
    assert.equal(say(d, "Again."), true);
    assert.equal(d.stoppedWhy, null);
    await d.end();
  }
  for (const [refusal, why] of [
    ["429 You have hit your ChatGPT usage limit. Try again in 3 hours.", "usage limit reached"],
    ['Authentication failed for "openai-codex". Credentials may have expired.', "account needs attention: its sign-in failed"],
  ] as const) {
    const pi = new ScriptedPi({ refusePrompt: refusal });
    const d = new PiDriver({ cwd: "/w", executable: "/person/bin/pi", env: { HOME: "/person" }, spawn: pi.spawn }, () => {}, { wedgeMs: 200, settleMs: 20, graceMs: 200, openMs: 300 });
    await d.open();
    say(d, "Go.");
    await until(() => d.state === "error", "the stop", 3000);
    assert.equal(d.stoppedWhy, why, refusal);
    assert.equal(d.free, true);
    assert.equal(say(d, "Again."), true);
    assert.equal(d.stoppedWhy, null);
    await d.end();
  }
});
