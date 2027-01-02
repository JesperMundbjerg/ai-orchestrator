// A session the office runs that stopped on its usage limit carries on by itself once the limit has reset
// (src/server/sdk/limit-resume.ts), with one turn: what waited for it, else one office notice. Never before a known reset;
// with none known, at a slow pace; leads first and a few at a time; not one the founder stopped, nor one whose account
// needs seeing to. The stop outlives the office, a reattach and a login. The clock is a fake one, claude a scripted one or,
// where the office goes and comes back, the fake claude CLI behind a real keeper. No model, no network.

import { PATIENT_MS } from "./patient.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { AgentSources } from "../src/server/agent-sources.ts";
import { openDatabase } from "../src/server/db.ts";
import { createOffice } from "../src/server/office.ts";
import { ClaudeDriver } from "../src/server/sdk/claude-driver.ts";
import type { ClaudeSessionSpec } from "../src/server/sdk/claude-options.ts";
import { CodexDriver } from "../src/server/sdk/codex-driver.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { dueAt, LIMIT_RESET_TEXT, LimitResume, PER_SWEEP, resetsSoon, SIGN_IN_TEXT } from "../src/server/sdk/limit-resume.ts";
import { type LoginResumeOptions, resumeAtLogin } from "../src/server/sdk/login-resume.ts";
import { PiDriver } from "../src/server/sdk/pi-driver.ts";
import { keeperRuntime, limitReading, type Person, SdkSource, type StoppedOnUsage } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions, type UsageStop } from "../src/server/sdk/sessions.ts";
import { sayAnswer } from "../src/cli/inbox.ts";
import { Undelivered } from "../src/server/undelivered.ts";
import { Usage } from "../src/server/usage.ts";
import { teamStatus, World } from "../src/server/world.ts";
import type { WorldAgent } from "../src/shared/types.ts";
import { signInLine } from "../src/ui/signIn.ts";
import { agentLabel } from "../src/ui/talk/status.ts";
import { fakeHerdr, nameAgent } from "./helpers.ts";
import { alive, until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";
import { assistantError, type ClaudeScript, replay, result, scriptedClaude, state, toolUse } from "./scripted-claude.ts";
import { ScriptedAppServer } from "./scripted-codex.ts";
import { ScriptedPi } from "./scripted-pi.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const MIN = 60_000;
const T0 = Date.parse("2026-12-23T13:20:00Z");
const RESET = Date.parse("2026-12-23T14:40:00Z");
const iso = (at: number) => new Date(at).toISOString();
const clockTime = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const text = (m: SDKUserMessage) => (typeof m.message.content === "string" ? m.message.content : JSON.stringify(m.message.content));

/** claude's refusal of a spent allowance, with its reset, as it came live on 23 December (claude 2.1.353). */
const spentError = (resetsAt: number) => ({
  ...assistantError("rate_limit"), api_error: "usage_limit_reached", api_error_status: 429,
  api_error_params: { rate_limit_info: { status: "rejected", resetsAt: resetsAt / 1000, rateLimitType: "five_hour" } },
});
const briefError = () => ({ ...assistantError("rate_limit"), api_error_status: 429, api_error_type: "rate_limit_error" });
const failed = () => ({ ...result(), subtype: "error_during_execution", is_error: true });

// ── the whole way, with a scripted claude ───────────────────────────────────────────────────────────────────────────

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

interface Refusal { error: () => unknown }

async function office(t: TestContext, names: string[] = ["Ada"]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ul-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const clock = { at: T0 };
  const now = () => new Date(clock.at);
  const sessions = new SdkSessions(db, join(root, "sessions"), { now });
  /** What refuses a turn now; null lets it run. `hold`: a turn runs until it is interrupted. */
  const limit: { now: Refusal | null; hold: boolean } = { now: { error: () => spentError(RESET) }, hold: false };
  const script: ClaudeScript = {
    onInput: (message, at) => {
      at.emit(state("running"));
      at.emit(replay(message));
      if (limit.hold) return;
      if (limit.now) at.emit(limit.now.error());
      at.emit(limit.now ? failed() : result());
      at.emit(state("idle"));
    },
    onInterrupt: (at) => {
      if (limit.now) at.emit(limit.now.error());
      at.emit(failed());
      at.emit(state("idle"));
    },
  };
  const claude = scriptedClaude(script);
  const person: Person = { executable: "/nonexistent/claude", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules: RULES };
  const source = new SdkSource(sessions, { runtime: { person: async () => person, connect: async () => ({ detach: () => {} }), query: claude.query }, receiptMs: 5000, now });
  t.after(() => source.stop());
  const world = new World(db, new AgentSources(fakeHerdr().source, source), () => ({ tasks: [], items: [] }) as never, now);
  const handles = new Map<string, string>();
  const inputs = new Map<string, () => string[]>();
  const attachments = new Map<string, ReturnType<typeof claude.latest>>();
  for (const name of names) {
    const cwd = join(root, name);
    mkdirSync(cwd);
    const handle = source.open(cwd);
    await source.startAgent(handle, name, "claude", []);
    const at = claude.latest();
    handles.set(name, handle);
    attachments.set(name, at);
    inputs.set(name, () => at.inputs.map(text));
  }
  const meters = { until: null as number | null };
  const mac = { asked: 0, awake: (): boolean | null => true };
  const limits = new LimitResume({
    stopped: () => source.usageStops(),
    agent: (handle) => world.state().agents.find((a) => a.paneId === handle)?.id ?? null,
    spentUntil: () => meters.until,
    startsTurn: (agentId, handle) => world.messages.startsTurn(agentId, handle),
    tell: (agentId, words, about) => void world.messages.notice(agentId, words, { about }),
    trying: () => source.tryingSignIn(),
    keep: (handle, change) => source.usageStop(handle, change),
    awake: async () => { mac.asked++; return mac.awake(); },
    now, log: () => {},
  });
  const agent = (name = "Ada") => world.state().agents.find((a) => a.paneId === handles.get(name))!;
  const handle = (name = "Ada") => handles.get(name)!;
  return {
    db, clock, sessions, limit, source, world, limits, meters, mac, agent, handle,
    emit: (name: string, message: unknown) => attachments.get(name)!.emit(message),
    said: (name = "Ada") => inputs.get(name)!(),
    record: (name = "Ada") => sessions.get(handle(name).slice(4))!,
    /** One turn that the limit refuses. */
    async stop(name = "Ada") {
      await source.prompt(handle(name), "Build the search page.");
      await until(() => source.usageStops().some((s) => s.handle === handle(name)), `${name} to stop`, 3000);
    },
    /** The clock moves to `at`, the office sweeps once and delivers what waits. */
    async sweepAt(at: number) {
      clock.at = at;
      const on = await limits.sweep();
      await world.messages.deliver(world.state());
      return on.map((h) => names.find((n) => handles.get(n) === h)!);
    },
  };
}

test("a session its usage limit stopped says when it carries on, is left alone until then, and gets one turn after the reset, from the office", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  await o.stop();
  assert.equal(o.agent().status, "blocked");
  assert.equal(o.agent().stoppedWhy, `usage limit reached, carries on at ${clockTime(RESET)}`);
  assert.equal(o.record().usageStop!.resetsAt, iso(RESET), "the reset claude gave, on its record");

  assert.deepEqual(await o.sweepAt(RESET - 1000), [], "never before the reset");
  assert.deepEqual(await o.sweepAt(RESET), [], "nor at its very second, by this Mac's clock");
  assert.equal(o.said().length, 1);

  o.limit.now = null;
  assert.deepEqual(await o.sweepAt(RESET + MIN), ["Ada"]);
  await until(() => o.agent().status === "idle", "the turn to end", 3000);
  assert.equal(o.said().length, 2, "one turn");
  assert.ok(o.said()[1]!.includes(LIMIT_RESET_TEXT), "told that the limit has reset and to carry on without repeating");
  assert.match(o.said()[1]!, /^(?:<office|\[office)/, "in the office's envelope");
  assert.equal(o.record().usageStop, null, "the stop is over");
  assert.equal(o.agent().stoppedWhy, undefined);
  for (const later of [2, 30, 300]) assert.deepEqual(await o.sweepAt(RESET + later * MIN), []);
  assert.equal(o.said().length, 2, "and never a second");
});

test("a Mac asleep over the reset: the first sweep after it wakes carries the session on", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  await o.stop();
  o.limit.now = null;
  assert.deepEqual(await o.sweepAt(RESET + 9 * 60 * MIN), ["Ada"], "by the clock, though no sweep ran for hours");
});

test("in a short background wake nobody is let on; the Mac fully awake, or not telling, is no hindrance, and it is asked only when someone is due", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  await o.sweepAt(T0);
  await o.stop();
  await o.sweepAt(RESET - MIN);
  assert.equal(o.mac.asked, 0, "no process for nothing");
  o.limit.now = null;
  o.mac.awake = () => false;
  assert.deepEqual(await o.sweepAt(RESET + MIN), []);
  assert.deepEqual(await o.sweepAt(RESET + 16 * MIN), []);
  assert.equal(o.said().length, 1);
  o.mac.awake = () => null;
  assert.deepEqual(await o.sweepAt(RESET + 32 * MIN), ["Ada"]);

  await until(() => o.agent().status === "idle", "the turn to end", 3000);
  o.clock.at = T0;
  o.limit.now = { error: () => spentError(RESET) };
  await o.stop();
  o.limit.now = null;
  o.mac.awake = () => { throw new Error("no pmset"); };
  assert.deepEqual(await o.sweepAt(RESET + MIN), ["Ada"], "one that cannot be asked holds nobody back either");
});

test("one started while the Mac is asked gets no second turn, and two sweeps at once let nobody on twice", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  await o.stop();
  o.limit.now = null;
  o.clock.at = RESET + MIN;
  let answer!: (awake: boolean) => void;
  const asked = new Promise<boolean>((resolve) => (answer = resolve));
  o.mac.awake = () => asked as never;
  const [first, second] = [o.limits.sweep(), o.limits.sweep()];
  await o.source.prompt(o.handle(), "Carry on, please.", { by: "founder" });
  await until(() => o.agent().status === "idle", "the turn to end", 3000);
  answer(true);
  assert.deepEqual([await first, await second], [[], []]);
  assert.equal(o.said().length, 2);
});

test("until the reset, agents' and the office's messages wait instead of being refused; one that waited is the start, and no notice is sent", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  await o.stop();
  const m = o.world.messages.notice(o.agent().id, "Your run landed: take the next one.");
  await o.sweepAt(T0 + 30 * MIN);
  assert.equal(o.world.messages.message(m.id).deliveries[0]!.state, "queued", "not used up on a refusal");
  assert.equal(o.said().length, 1);

  o.limit.now = null;
  assert.deepEqual(await o.sweepAt(RESET + MIN), ["Ada"]);
  await until(() => o.agent().status === "idle", "the turn to end", 3000);
  assert.equal(o.said().length, 2);
  assert.match(o.said()[1]!, /Your run landed/);
  assert.ok(!o.said()[1]!.includes(LIMIT_RESET_TEXT), "what waited is its start");
  assert.deepEqual(await o.sweepAt(RESET + 20 * MIN), []);
  assert.equal(o.said().length, 2);
});

test("a message that needs no action starts no turn, so the office's notice still goes, with it", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  await o.stop();
  o.world.messages.notice(o.agent().id, "The pin was moved.", undefined, "fyi");
  o.limit.now = null;
  assert.deepEqual(await o.sweepAt(RESET + MIN), ["Ada"]);
  assert.equal(o.said().length, 2);
  assert.ok(o.said()[1]!.includes(LIMIT_RESET_TEXT));
  assert.match(o.said()[1]!, /The pin was moved/);
});

test("a note never starts a session its limit stopped, before or after the reset: it goes with the office's notice, or with a message that needs action", { timeout: PATIENT_MS }, async (t) => {
  for (const message of [false, true]) {
    const o = await office(t);
    // Within the hour of its stop, so it is the stop that holds the note, not the long quiet.
    o.clock.at = RESET - 20 * MIN;
    await o.stop();
    await o.world.messages.deliver(o.world.state());
    o.world.messages.notice(o.agent().id, "The pin was moved.", undefined, "fyi");
    // Over 9 minutes old, and the reset is past, but the office has not let the session on yet.
    o.clock.at = RESET + 20 * MIN;
    await o.world.messages.deliver(o.world.state());
    assert.equal(o.said().length, 1, "still only the turn the limit refused");
    if (message) o.world.messages.tell(o.agent().id, { text: "Now the footer." });
    o.limit.now = null;
    assert.deepEqual(await o.sweepAt(RESET + 21 * MIN), ["Ada"]);
    assert.equal(o.said().length, 2, "one turn");
    assert.match(o.said()[1]!, /The pin was moved/);
    assert.equal(o.said()[1]!.includes(LIMIT_RESET_TEXT), !message);
    assert.equal(o.said()[1]!.includes("Now the footer."), message);
  }
});

test("with no reset known a note does not start a stopped session either: the office's try does, with it", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  o.limit.now = { error: () => assistantError("rate_limit") };
  await o.stop();
  await o.world.messages.deliver(o.world.state());
  o.world.messages.notice(o.agent().id, "The pin was moved.", undefined, "fyi");
  o.clock.at = T0 + 12 * MIN;
  await o.world.messages.deliver(o.world.state());
  assert.equal(o.said().length, 1, "12 minutes on, still only the turn the limit refused");
  o.limit.now = null;
  assert.deepEqual(await o.sweepAt(T0 + 16 * MIN), ["Ada"]);
  assert.equal(o.said().length, 2);
  assert.match(o.said()[1]!, /The pin was moved/);
  assert.ok(o.said()[1]!.includes(LIMIT_RESET_TEXT));
});

test("what waits for the reset is no undelivered message and is not given up on; its sender hears when it comes, and the team tool says when the member carries on", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t, ["Ada", "Bo"]);
  // Not the name of its session: the team tool shows that one too only when they differ.
  const [ada, bo] = [nameAgent(o.world, o.agent("Ada").id, "Grace"), o.agent("Bo")];
  const team = await o.world.createTeam({ name: "Search", standing: true });
  o.world.updateAgent(bo.id, { teamId: team.id, role: "lead" });
  o.world.updateAgent(ada.id, { teamId: team.id });
  assert.equal(o.world.messages.say(o.agent("Bo"), { to: ada.name, text: "Before." }).deliveries[0]!.waits, undefined, "nothing holds yet");
  await o.stop("Ada");
  const when = `usage limit reached, carries on at ${clockTime(RESET)}`;
  for (const extra of [{}, { fyi: true }, { urgent: true }]) {
    const m = o.world.messages.say(o.agent("Bo"), { to: ada.name, text: "Next: the menu.", ...extra });
    assert.equal(m.deliveries[0]!.waits, `${ada.name} stopped (${when}): this reaches them once they carry on, so nobody needs to write again`);
    assert.match(sayAnswer(m, ada.name, false), /^Sent to .*carries on at/);
  }
  const brief = o.world.brief({ harness: "claude", sessionId: o.record("Bo").sessionId!, cwd: o.record("Bo").cwd });
  assert.ok(brief.text.includes(`${ada.name} (herdr Ada): stopped, ${when}.`), "in the team tool");

  const notices = o.world.messages.founderNotices;
  const undelivered = new Undelivered(o.db, new Set(["idle", "done"]));
  const later = Date.now() + 60 * MIN;
  assert.equal(undelivered.tick(o.world.state(), later, notices), false, "the founder hears of no undelivered message");
  assert.deepEqual(undelivered.gone(o.world.state(), later, new Set(), 1), [], "nor is anything given up on");
});

test("a limit of the whole account lifted early: another session's turn that goes well lets the others on, once; a turn begun before, one model's limit or a fill-in reply shows nothing", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t, ["Ada", "Bo", "Cy"]);
  const good = (model = "claude-opus-5-6") => ({ ...toolUse("t"), message: { role: "assistant", model, content: [] } });
  o.limit.hold = true;
  await o.source.prompt(o.handle("Bo"), "A long one.");
  o.limit.hold = false;
  o.clock.at = T0 + MIN;
  await o.stop("Ada");
  o.limit.now = { error: () => { const e = spentError(RESET); return { ...e, api_error_params: { rate_limit_info: { ...e.api_error_params.rate_limit_info, rateLimitType: "seven_day_opus" } } }; } };
  await o.stop("Cy");
  o.clock.at = T0 + 2 * MIN;
  o.emit("Bo", good());
  await settle();
  assert.deepEqual(await o.sweepAt(T0 + 3 * MIN), [], "its turn began before the limit");
  o.emit("Bo", state("idle"));
  await until(() => o.agent("Bo").status === "idle", "Bo's turn to end", 3000);

  o.limit.hold = true;
  await o.source.prompt(o.handle("Bo"), "After the founder bought more.");
  o.emit("Bo", good("<synthetic>"));
  await settle();
  assert.deepEqual(await o.sweepAt(T0 + 4 * MIN), []);
  o.emit("Bo", good());
  await settle();
  o.limit.hold = false;
  o.limit.now = { error: () => spentError(RESET) };
  assert.deepEqual(await o.sweepAt(T0 + 5 * MIN), ["Ada"], "not Cy, whose limit is one model's");

  await until(() => o.record("Ada").usageStop?.tries === 1, "Ada refused after all", 3000);
  o.emit("Bo", state("idle"));
  await until(() => o.agent("Bo").status === "idle", "Bo's second turn to end", 3000);
  o.limit.hold = true;
  o.clock.at = T0 + 6 * MIN;
  await o.source.prompt(o.handle("Bo"), "Again.");
  o.emit("Bo", good());
  await settle();
  assert.deepEqual(await o.sweepAt(T0 + 30 * MIN), [], "refused once more, it waits for the reset");
});

test("the founder's own words go in at once: refused, the session waits for the same reset; taken, that was its start", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  await o.stop();
  o.world.messages.tell(o.agent().id, { text: "I bought more, carry on." });
  await o.sweepAt(T0 + 10 * MIN);
  await until(() => o.said().length === 2 && o.agent().status === "blocked", "the founder's words refused", 3000);
  assert.deepEqual([o.record().usageStop!.resetsAt, o.record().usageStop!.tries], [iso(RESET), 0], "still the same stop");

  o.limit.now = null;
  o.world.messages.tell(o.agent().id, { text: "Now it is there." });
  await o.sweepAt(T0 + 20 * MIN);
  await until(() => o.agent().status === "idle", "the turn to end", 3000);
  assert.equal(o.said().length, 3);
  assert.deepEqual(await o.sweepAt(RESET + MIN), [], "it was started already");
  assert.equal(o.said().length, 3);
});

test("a session the founder stopped stays stopped, whether before the limit or while it stood on it", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t, ["Ada", "Bo"]);
  await o.stop("Ada");
  await o.source.interrupt(o.handle("Ada"));
  assert.equal(o.agent("Ada").stoppedWhy, "usage limit reached", "no time is promised");

  o.limit.hold = true;
  await o.source.prompt(o.handle("Bo"), "Build the menu.");
  await o.source.interrupt(o.handle("Bo"));
  await until(() => o.agent("Bo").status === "blocked", "Bo's turn stopped as the limit came", 3000);
  o.limit.hold = false;
  o.limit.now = null;
  assert.deepEqual(await o.sweepAt(RESET + MIN), []);
  assert.deepEqual(await o.sweepAt(RESET + 300 * MIN), []);
  assert.deepEqual([o.said("Ada").length, o.said("Bo").length], [1, 1]);

  // A message after the reset reaches it, as any session that was stopped and stands free.
  o.world.messages.notice(o.agent("Ada").id, "Take the next one.");
  await o.sweepAt(RESET + 301 * MIN);
  assert.equal(o.said("Ada").length, 2);
});

test("only a session cut on its limit is carried on: not one that ended, was closed, finished its turn, or whose account needs seeing to", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t, ["Ada", "Bo", "Cy"]);
  await o.stop("Ada");
  await o.source.closePane(o.handle("Ada"));
  o.limit.now = { error: () => assistantError("billing_error") };
  await o.source.prompt(o.handle("Bo"), "Go.");
  await until(() => o.agent("Bo").status === "blocked", "Bo to stop", 3000);
  assert.equal(o.agent("Bo").stoppedWhy, "account needs attention: billing");
  o.limit.now = null;
  await o.source.prompt(o.handle("Cy"), "Go.");
  await until(() => o.agent("Cy").status === "idle", "Cy's turn to end", 3000);
  assert.deepEqual(o.source.usageStops(), []);
  assert.deepEqual(await o.sweepAt(RESET + 300 * MIN), []);
});

const signInFailed = () => ({ error: () => assistantError("authentication_failed") });

/** Ada, Bo and Cy stopped on a failed sign-in, a minute apart; Dee was not at work and nothing was refused to them. */
async function signedOut(t: TestContext) {
  const o = await office(t, ["Ada", "Bo", "Cy", "Dee"]);
  o.limit.now = signInFailed();
  for (const [i, name] of ["Ada", "Bo", "Cy"].entries()) { o.clock.at = T0 + i * MIN; await o.stop(name); }
  const turns = () => ["Ada", "Bo", "Cy", "Dee"].map((n) => o.said(n).length);
  return { ...o, turns, idle: (name: string) => until(() => o.agent(name).status === "idle", `${name}'s turn to end`, 3000) };
}

test("a failed sign-in: once another agent is answered, those it stopped carry on, two a sweep, and nobody else is woken", { timeout: PATIENT_MS }, async (t) => {
  const o = await signedOut(t);
  assert.equal(o.agent("Ada").stoppedWhy, "account needs attention: its sign-in failed, carries on by itself once it works again");
  assert.equal(o.agent("Ada").awaitsSignIn, "Claude");
  assert.equal(o.agent("Dee").awaitsSignIn, undefined);
  assert.deepEqual(await o.sweepAt(T0 + 4 * MIN), [], "nothing shows that it works again");

  o.limit.now = null;
  o.world.messages.tell(o.agent("Dee").id, { text: "I signed in again: go on." });
  await o.world.messages.deliver(o.world.state());
  await o.idle("Dee");
  // The scripted claude ends its turns without a reply; this is the reply.
  o.emit("Dee", { ...toolUse("t"), message: { role: "assistant", model: "claude-opus-5-6", content: [] } });
  await settle();
  assert.deepEqual(await o.sweepAt(T0 + 4 * MIN + 1), [], "a reply outside a turn shows nothing");
  o.limit.hold = true;
  await o.source.prompt(o.handle("Dee"), "And this.");
  o.emit("Dee", { ...toolUse("t2"), message: { role: "assistant", model: "claude-opus-5-6", content: [] } });
  await until(() => o.source.usageStops().every(({ stop }) => stop.resetsAt), "the answer to count", 3000);
  o.limit.hold = false;
  assert.deepEqual(await o.sweepAt(T0 + 4 * MIN + 2), ["Ada", "Bo"]);
  await o.idle("Ada");
  assert.deepEqual(await o.sweepAt(T0 + 4 * MIN + 30_000), ["Cy"]);
  await o.idle("Cy");
  assert.ok(o.said("Ada")[1]!.includes(SIGN_IN_TEXT));
  assert.deepEqual(o.turns(), [2, 2, 2, 2], "one turn each, and none for Dee but the founder's two");
  assert.deepEqual([o.record("Ada").usageStop, o.agent("Ada").awaitsSignIn], [null, undefined]);
  assert.deepEqual(await o.sweepAt(T0 + 300 * MIN), []);
});

test("with no answer to show it, one of those refused tries the sign-in, always the same one and slower each time; a lead first", { timeout: PATIENT_MS }, async (t) => {
  const o = await signedOut(t);
  const later = o.world.messages.notice(o.agent("Cy").id, "The branch moved.");
  assert.equal(o.source.limited(o.handle("Cy")), true, "what others say waits instead of being refused");
  let at = T0;
  for (const wait of [5, 10, 20, 30, 60, 60]) {
    assert.deepEqual(await o.sweepAt(at + wait * MIN - 1000), []);
    at += wait * MIN;
    assert.deepEqual(await o.sweepAt(at), ["Ada"], `after ${wait} minutes`);
    await until(() => o.source.usageStops().some((s) => s.handle === o.handle("Ada") && s.stop.at === iso(at)), "Ada to be refused again", 3000);
  }
  assert.deepEqual(o.turns(), [7, 1, 1, 0], "only the one that tries is refused");
  assert.equal(o.world.messages.message(later.id).deliveries[0]!.state, "queued");
  const stops = o.source.usageStops().map((s) => ({ ...s, stop: { ...s.stop, tries: 0, at: iso(T0) }, lead: s.handle === o.handle("Cy") }));
  const tried: string[] = [];
  const again = new LimitResume({ stopped: () => stops, agent: (h) => h, spentUntil: () => null, startsTurn: () => false, tell: (a) => void tried.push(a), keep: () => {}, now: () => new Date(T0 + 5 * MIN), log: () => {} });
  await again.sweep();
  assert.deepEqual(tried, [o.handle("Cy")]);
});

test("a failed sign-in never wakes one the founder stopped, and a usage limit that holds still goes first", { timeout: PATIENT_MS }, async (t) => {
  await t.test("stopped by the founder", async (t) => {
    const o = await office(t);
    o.limit.now = signInFailed();
    o.limit.hold = true;
    await o.source.prompt(o.handle(), "Build it.");
    await o.source.interrupt(o.handle());
    await until(() => o.source.usageStops().length === 1, "Ada to stop", 3000);
    assert.equal(o.agent().awaitsSignIn, undefined, "no line says that Ada goes on");
    assert.deepEqual(await o.sweepAt(T0 + 300 * MIN), []);
  });
  await t.test("a known reset stays the session's", async (t) => {
    const o = await office(t);
    await o.stop();
    o.limit.now = signInFailed();
    await o.source.prompt(o.handle(), "Go on.");
    await until(() => o.said().length === 2 && o.agent().status === "blocked", "the second refusal", 3000);
    assert.equal(o.record().usageStop!.resetsAt, iso(RESET));
    assert.equal(o.agent().awaitsSignIn, undefined);
    assert.deepEqual(await o.sweepAt(T0 + 10 * MIN), [], "nobody tries a sign-in before the reset");
  });
  await t.test("the account's allowance is spent by the meters", async (t) => {
    const o = await office(t);
    o.limit.now = signInFailed();
    await o.stop();
    o.meters.until = RESET;
    assert.deepEqual(await o.sweepAt(T0 + 30 * MIN), []);
    assert.deepEqual(await o.sweepAt(RESET + MIN), ["Ada"]);
  });
});

test("refused again after others were answered: those not let on yet wait for a new answer", { timeout: PATIENT_MS }, async (t) => {
  const o = await signedOut(t);
  for (const name of ["Ada", "Bo", "Cy"]) o.source.usageStop(o.handle(name), { resetsAt: iso(T0 + 3 * MIN) });
  assert.deepEqual(await o.sweepAt(T0 + 3 * MIN), ["Ada", "Bo"]);
  await until(() => o.record("Ada").usageStop?.tries === 1 && o.record("Bo").usageStop?.tries === 1, "both refused", 3000);
  assert.equal(o.record("Cy").usageStop!.resetsAt, null);
  assert.deepEqual(await o.sweepAt(T0 + 4 * MIN), []);
  assert.equal(o.said("Cy").length, 1);
});

test("a failed sign-in is one line for the founder, and holds no team up", () => {
  const agent = (name: string, more: Partial<WorldAgent> = {}) => ({ id: name, name, role: "member", status: "blocked", waitingOnYou: false, ...more }) as WorldAgent;
  const waits = { awaitsSignIn: "Claude", stoppedWhy: "account needs attention: its sign-in failed" };
  const three = [agent("Ada", { ...waits, role: "lead" }), agent("Bo", waits), agent("Cy", waits), agent("Dee", { status: "idle" })];
  assert.deepEqual(teamStatus(three), { status: "idle", blockedBy: [] });
  assert.deepEqual(signInLine(three), { what: "The sign-in to Claude has failed. Sign in again.", then: "Ada, Bo and Cy then go on without you writing to them." });
  assert.equal(signInLine([agent("Ada", waits)])!.then, "Ada then goes on without you writing to them.");
  assert.equal(signInLine([...three, agent("Eli", waits), agent("Flo", waits)])!.then, "Ada, Bo, Cy and 2 more then go on without you writing to them.");
  assert.equal(signInLine([agent("Bo", { stoppedWhy: "usage limit reached" })]), null);
  assert.equal(agentLabel(three[0]!), "waits for the sign-in");
  assert.deepEqual(teamStatus([agent("Bo", { waitingOnYou: true, ...waits })]).status, "blocked", "a question to the founder still counts");
});

test("refused again after the reset: it waits for the new reset, one turn per stop", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  await o.stop();
  const next = RESET + 5 * 60 * MIN;
  o.limit.now = { error: () => spentError(next) };
  assert.deepEqual(await o.sweepAt(RESET + MIN), ["Ada"]);
  await until(() => o.record().usageStop?.resetsAt === iso(next), "the new stop", 3000);
  assert.equal(o.record().usageStop!.tries, 1);
  for (let at = RESET + 2 * MIN; at < next; at += 30 * MIN) assert.deepEqual(await o.sweepAt(at), []);
  assert.equal(o.said().length, 2);
  o.limit.now = null;
  assert.deepEqual(await o.sweepAt(next + MIN), ["Ada"]);
  await until(() => o.record().usageStop === null, "the turn to end", 3000);
});

test("a brief limit is tried again within minutes, slower each time; no allowance is said to be spent", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t);
  o.limit.now = { error: briefError };
  o.meters.until = RESET;
  await o.stop();
  assert.equal(o.record().usageStop!.spent, false);
  const starts: number[] = [];
  for (let m = 0; m <= 45; m++) if ((await o.sweepAt(T0 + m * MIN)).length) {
    starts.push(m);
    await until(() => o.record().usageStop?.releasedAt === null, "the next refusal", 3000);
  }
  assert.deepEqual(starts, [2, 6, 14, 30]);
  assert.equal(o.record().usageStop!.resetsAt, null, "the meters are not asked about a brief limit");
});

test("with no reset from the harness, the office's meter says it; with neither, a slow pace", { timeout: PATIENT_MS }, async (t) => {
  const o = await office(t, ["Ada", "Bo"]);
  o.limit.now = { error: () => assistantError("rate_limit") };
  await o.stop("Ada");
  assert.equal(o.agent("Ada").stoppedWhy, "usage limit reached", "no time is made up");
  assert.deepEqual(await o.sweepAt(T0 + 14 * MIN), []);
  assert.deepEqual(await o.sweepAt(T0 + 15 * MIN), ["Ada"]);
  await until(() => o.record("Ada").usageStop?.tries === 1, "refused again", 3000);
  assert.deepEqual(await o.sweepAt(T0 + 44 * MIN), []);
  o.meters.until = RESET;
  await o.sweepAt(T0 + 44 * MIN);
  assert.equal(o.agent("Ada").stoppedWhy, `usage limit reached, carries on at ${clockTime(RESET)}`);
  assert.deepEqual(await o.sweepAt(RESET - MIN), [], "never before the reset, once one is known");
  assert.deepEqual(await o.sweepAt(RESET + MIN), ["Ada"]);
});

test("leads go first, then the longest stopped, a few in each sweep; messages that waited are let go at the same pace", { timeout: PATIENT_MS }, async (t) => {
  const names = ["Ada", "Bo", "Cy", "Di", "Ed"];
  const o = await office(t, names);
  for (const [i, name] of names.entries()) { o.clock.at = T0 + i * 1000; await o.stop(name); }
  o.db.prepare("UPDATE sdk_sessions SET seat = 'lead' WHERE name IN ('Di', 'Ed')").run();
  // The seat is read from the record a session was started with.
  const stops = o.source.usageStops().map((s) => ({ ...s, lead: ["Di", "Ed"].includes(names.find((n) => o.handle(n) === s.handle)!) }));
  const order: string[] = [];
  const kept = new Map(stops.map((s) => [s.handle, s]));
  const limits = new LimitResume({
    stopped: () => [...kept.values()], agent: (h) => h, spentUntil: () => null, startsTurn: () => false, tell: () => {},
    keep: (h) => { kept.delete(h); order.push(names.find((n) => o.handle(n) === h)!); }, now: () => new Date(RESET + MIN), log: () => {},
  });
  assert.equal((await limits.sweep()).length, PER_SWEEP);
  assert.deepEqual(order, ["Di", "Ed"]);
  await limits.sweep();
  await limits.sweep();
  assert.deepEqual(order, ["Di", "Ed", "Ada", "Bo", "Cy"]);

  for (const name of names) o.world.messages.notice(o.agent(name).id, "Next.");
  o.limit.now = null;
  assert.deepEqual(await o.sweepAt(RESET + MIN), ["Ada", "Bo"]);
  assert.deepEqual(names.map((n) => o.said(n).length), [2, 2, 1, 1, 1], "the others' messages wait for their turn");
  assert.deepEqual(await o.sweepAt(RESET + 2 * MIN), ["Cy", "Di"]);
  assert.deepEqual(await o.sweepAt(RESET + 3 * MIN), ["Ed"]);
  assert.deepEqual(names.map((n) => o.said(n).length), [2, 2, 2, 2, 2]);
});

test("one let on whose notice was taken back is let on again after ten minutes, not before, and not while something waits for it", async () => {
  const stop: UsageStop = { at: iso(T0), resetsAt: iso(RESET), spent: true, tries: 0, releasedAt: iso(RESET + MIN), held: false };
  let waits = true;
  let at = RESET + 20 * MIN;
  const told: string[] = [];
  const one: StoppedOnUsage = { handle: "sdk:1", lead: false, harness: "claude", stop };
  const limits = new LimitResume({ stopped: () => [one], agent: () => "a1", spentUntil: () => null, startsTurn: () => waits, tell: (a) => void told.push(a), keep: () => {}, now: () => new Date(at), log: () => {} });
  assert.deepEqual(await limits.sweep(), []);
  waits = false;
  at = RESET + 5 * MIN;
  assert.deepEqual(await limits.sweep(), []);
  at = RESET + 11 * MIN;
  assert.deepEqual(await limits.sweep(), ["sdk:1"]);
  assert.deepEqual(told, ["a1"]);
});

test("the Mac stays awake for a reset that is known and at most 5 hours away, not for one the founder stopped, one let on, or one long past", () => {
  const stop = (over: Partial<UsageStop> = {}): UsageStop => ({ at: iso(T0), resetsAt: iso(RESET), spent: true, tries: 0, releasedAt: null, held: false, ...over });
  assert.equal(resetsSoon(stop(), RESET - 300 * MIN), true);
  assert.equal(resetsSoon(stop(), RESET - 301 * MIN), false, "a weekly one far off");
  assert.equal(resetsSoon(stop(), RESET + 5 * MIN), true, "until it is let on, a few sweeps later");
  assert.equal(resetsSoon(stop(), RESET + 30 * MIN), false);
  for (const over of [{ held: true }, { resetsAt: null }, { releasedAt: iso(RESET) }]) assert.equal(resetsSoon(stop(over), RESET - MIN), false, JSON.stringify(over));
});

test("a harness that keeps giving a reset just ahead makes no loop: each refusal waits longer", () => {
  const stop = (tries: number): UsageStop => ({ at: iso(T0), resetsAt: iso(T0 + 1000), spent: true, tries, releasedAt: null, held: false });
  assert.deepEqual([1, 2, 3, 9].map((n) => (dueAt(stop(n)) - T0) / MIN), [4, 8, 16, 60]);
});

test("the whole office, as main.ts builds it, carries a stopped session on in its sweep, by its own meters", { timeout: PATIENT_MS }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "uo-")));
  const claude = scriptedClaude({ onInput: (m, at) => {
    at.emit(state("running"));
    at.emit(replay(m));
    if (refuses) at.emit(assistantError("rate_limit"));
    at.emit(refuses ? failed() : result());
    at.emit(state("idle"));
  } });
  let refuses = true;
  let awake = false;
  const locks: string[] = [];
  const dirs = { claude: join(root, "c"), codex: join(root, "x"), pi: join(root, "p") };
  const person = async (): Promise<Person> => ({ executable: "/nonexistent/claude", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules: RULES });
  const o = createOffice({
    dir: join(root, "d"), startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
    herdr: { bin: "/nonexistent", socketPath: "/nonexistent" }, piStore: join(root, "no-pi.json"), claudeProjects: dirs.claude,
    usageRoots: { ...dirs, claudeJson: join(root, "none.json") }, stallWatch: false, log: () => {},
    launchAgent: { port: 1, startedByAgent: true },
    mac: { awake: async () => awake, lock: { idleMs: 1, power: async () => "mains", start: (flags) => { locks.push(flags.join(" ")); return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: () => true }) as never; } } },
    sdkRuntime: { person, connect: async () => ({ detach: () => {} }), query: claude.query },
  });
  t.after(() => { o.stop(); rmSync(root, { recursive: true, force: true }); });
  const cwd = join(root, "w");
  mkdirSync(cwd);
  const handle = o.sdk.open(cwd);
  await o.sdk.startAgent(handle, "Ada", "claude", []);
  await o.sdk.prompt(handle, "Go.");
  await until(() => o.sdk.usageStops().length === 1, "Ada to stop", 3000);
  o.world.state();
  const sweep = () => o.sweeps.jobs.find((j) => j.name === "usage limits")!.run();
  const inputs = () => claude.latest().inputs;

  await settle();
  locks.length = 0; // The one its own turn took, let go with it.
  o.sdk.usageStop(handle, { resetsAt: iso(Date.now() + 300 * MIN + 1000) });
  await settle();
  assert.deepEqual(locks, [], "more than 5 hours away");
  await new Promise((resolve) => setTimeout(resolve, 1100));
  sweep();
  await settle();
  assert.deepEqual(locks, ["-i -s"], "the sweep sees it come near, though nothing else happened");
  o.sdk.usageStop(handle, { resetsAt: null });

  const reset = Math.floor(Date.now() / 1000) * 1000 + 60 * MIN;
  claude.latest().emit({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", resetsAt: reset / 1000, rateLimitType: "five_hour", utilization: 0.99, surpassedThreshold: 0.9 }, uuid: randomUUID(), session_id: "s" });
  await until(() => o.usage.claudePause() !== null, "the session's own reading on the meter", 3000);
  assert.deepEqual(o.usage.claudePause(), { percent: 99, resetsAt: iso(reset) }, "so the crew guide pauses near the limit again");
  sweep();
  assert.equal(o.world.state().agents.find((a) => a.paneId === handle)!.stoppedWhy, `usage limit reached, carries on at ${clockTime(reset)}`, "by the meter");
  assert.equal(inputs().length, 1);

  refuses = false;
  o.sdk.usageStop(handle, { resetsAt: iso(Date.now() - MIN) });
  sweep();
  await settle();
  assert.equal(o.sdk.usageStops()[0]!.stop.releasedAt, null, "nobody in a short background wake");
  awake = true;
  sweep();
  await until(() => o.sdk.usageStops()[0]?.stop.releasedAt !== null, "Ada let on", 3000);
  await o.world.messages.deliver(o.world.state());
  await until(() => o.sdk.live()[0]?.status === "idle", "the turn to end", 3000);
  assert.equal(inputs().length, 2);
  assert.ok(text(inputs()[1]!).includes(LIMIT_RESET_TEXT));
});

// ── the office goes and comes back ──────────────────────────────────────────────────────────────────────────────────

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null;
  } catch { return null; }
}

test("the stop outlives an office restart and a reattach, and a login after a reboot", { timeout: PATIENT_MS }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ur-")));
  const home = join(root, "h");
  const cwd = join(root, "w");
  mkdirSync(home);
  mkdirSync(cwd);
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  const handles: string[] = [];
  t.after(() => {
    for (const h of handles) {
      const k = readKeeperRecord(sessions.folder(h.slice(4)));
      if (k?.harness && alive(k.harness.pid) && k.harness.start === startOf(k.harness.pid)) process.kill(-k.harness.pgid, "SIGKILL");
      if (k && alive(k.pid) && k.start === startOf(k.pid)) process.kill(k.pid, "SIGKILL");
    }
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const person = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, home, rules: RULES });
  const office = () => new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
  const reset = Math.floor(Date.now() / 1000) * 1000 + 3 * 60 * MIN;
  const why = `usage limit reached, carries on at ${clockTime(reset)}`;

  const first = office();
  const handle = first.open(cwd, { agentId: "a1", teamId: "t1" });
  handles.push(handle);
  await first.startAgent(handle, "Ada", "claude", ["--model", "claude-haiku-5-5"]);
  await first.prompt(handle, `limit ${reset / 1000}`, { by: "founder" });
  await until(() => first.live()[0]?.stoppedWhy === why, "Ada to stop", 10_000);
  first.stop();

  const second = office();
  await second.start();
  assert.deepEqual(second.live().map((l) => [l.paneId, l.status, l.stoppedWhy]), [[handle, "blocked", why]], "the next office knows it stopped, and until when");
  assert.equal(sessions.get(handle.slice(4))!.state, "error");
  assert.equal(second.limited(handle), true, "messages still wait");
  await second.prompt(handle, "hello", { by: "founder" });
  await until(() => second.live()[0]?.status === "idle", "a turn that ends well", 10_000);
  assert.equal(sessions.get(handle.slice(4))!.usageStop, null, "and that ends the stop");

  // Claude is woken by its own background work while no office runs: a turn ran, so the stop is over.
  await second.prompt(handle, `background 1500`, { by: "founder" });
  await until(() => second.live()[0]?.status === "idle", "the turn to end", 10_000);
  await second.prompt(handle, `limit ${reset / 1000}`, { by: "founder" });
  await until(() => second.live()[0]?.stoppedWhy === why, "Ada to stop again", 10_000);
  second.stop();
  await new Promise((r) => setTimeout(r, 2000));
  const third = office();
  await third.start();
  await until(() => third.live()[0]?.status === "idle" && sessions.get(handle.slice(4))!.usageStop === null, "the turn of its own to end the stop", 10_000);

  // A reboot takes the keeper and claude; the login starts the conversation again, still stopped.
  await third.prompt(handle, `limit ${reset / 1000}`, { by: "founder" });
  await until(() => third.live()[0]?.stoppedWhy === why, "Ada to stop once more", 10_000);
  const k = readKeeperRecord(sessions.folder(handle.slice(4)))!;
  third.stop();
  process.kill(-k.harness!.pgid, "SIGKILL");
  process.kill(k.pid, "SIGKILL");
  await until(() => !alive(k.pid) && !alive(k.harness!.pid), "the keeper and claude to be gone", 10_000);
  const fourth = office();
  const away = await fourth.start();
  assert.deepEqual(away.map((a) => a.was), ["error"]);
  const told: string[] = [];
  const o: LoginResumeOptions = {
    resume: async (r) => {
      const h = fourth.open(cwd, { agentId: "a1", teamId: "t1", sessionId: r.sessionId! });
      handles.push(h);
      await fourth.startAgent(h, "Ada", "claude", ["--model", "claude-haiku-5-5"]);
      return h;
    },
    carriedOn: () => {}, tell: (_a, words) => void told.push(words), founder: () => {}, log: () => {},
    stopped: (h, stop) => fourth.stoppedBefore(h, stop),
  };
  await resumeAtLogin(away, o);
  assert.deepEqual(fourth.live().map((l) => [l.status, l.stoppedWhy]), [["blocked", why]]);
  assert.equal(fourth.usageStops()[0]!.stop.resetsAt, iso(reset));
  assert.deepEqual(told, [], "told nothing yet: its limit still holds");
  await fourth.closePane(handles.at(-1)!);
  fourth.stop();
});

test("a stop on the record survives being read by another office, and nonsense there is no stop", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "us-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, root);
  const { id } = sessions.open({ harness: "claude", sessionId: randomUUID(), cwd: "/w" });
  const stop: UsageStop = { at: iso(T0), resetsAt: iso(RESET), spent: true, tries: 2, releasedAt: null, held: true };
  sessions.usageStopped(id, stop);
  assert.deepEqual(new SdkSessions(db, root).get(id)!.usageStop, stop);
  for (const bad of ["{", "null", '{"at":"soon"}']) {
    db.prepare("UPDATE sdk_sessions SET usage_stop = ? WHERE id = ?").run(bad, id);
    assert.equal(sessions.get(id)!.usageStop, null, bad);
  }
});

// ── what each harness says ──────────────────────────────────────────────────────────────────────────────────────────

const spec: ClaudeSessionSpec = {
  shape: { seat: "crew", systemPrompt: { preset: "claude_code", append: "You are crew." } }, cwd: "/w", executable: "/person/bin/claude",
  env: { HOME: "/person", PATH: "/usr/bin", CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" }, rules: RULES, instructions: null, session: { id: "11111111-2222-3333-4444-555555555555" },
};
const say = (d: { deliver: ClaudeDriver["deliver"] }) => d.deliver({ uuid: randomUUID(), text: "Go.", said: { by: "agent", agentId: "a1" } });

test("claude's reset is read from the refused reply or the event before it, and a brief limit is told from a spent allowance", { timeout: PATIENT_MS }, async () => {
  const event = (status: string) => ({ type: "rate_limit_event", rate_limit_info: { status, resetsAt: RESET / 1000, rateLimitType: "five_hour" }, uuid: randomUUID(), session_id: "s" });
  const cases: Array<[string, unknown[], string, unknown]> = [
    ["the reply", [spentError(RESET)], "error", { spent: true, resetsAt: RESET, accountWide: true }],
    ["the event", [event("rejected"), assistantError("rate_limit")], "error", { spent: true, resetsAt: RESET, accountWide: true }],
    ["an event that refused nothing", [event("allowed_warning"), briefError()], "error", { spent: false, resetsAt: null }],
    ["brief", [briefError()], "error", { spent: false, resetsAt: null }],
    ["no detail", [assistantError("rate_limit")], "error", { spent: true, resetsAt: null }],
    ["another account error", [assistantError("billing_error")], "error", null],
    ["a subagent's, whose caller went on", [{ ...spentError(RESET), parent_tool_use_id: "toolu_1" }], "idle", null],
    ["one the turn went on after", [briefError(), toolUse("t1")], "idle", null],
  ];
  for (const [what, messages, end, limit] of cases) {
    const claude = scriptedClaude({ onInput: (m, at) => { at.emit(state("running")); at.emit(replay(m)); for (const x of messages) at.emit(x); at.emit(state("idle")); } });
    let turns = 0;
    const d = new ClaudeDriver(spec, (e) => { if (e.type === "state" && (e.state === "error" || e.state === "idle")) turns++; }, { query: claude.query, wedgeMs: 200, settleMs: 20, graceMs: 200 });
    await d.open();
    const before = turns;
    say(d);
    await until(() => turns > before, "the turn to end", 3000);
    assert.deepEqual([d.state, d.limit], [end, limit], what);
    await d.end();
  }
});

test("Codex's spent allowance and brief limit, and Pi's with the time it gives, are told the same way", { timeout: PATIENT_MS }, async () => {
  for (const [kind, limit] of [["usageLimitExceeded", { spent: true, resetsAt: null }], ["rateLimitExceeded", { spent: false, resetsAt: null }], ["unauthorized", null]] as const) {
    const server = new ScriptedAppServer({ turn: "held" });
    const d = new CodexDriver({ cwd: "/w", executable: "/person/bin/codex", env: { HOME: "/person" }, spawn: server.spawn }, () => {}, { wedgeMs: 200, settleMs: 20, graceMs: 200, openMs: 300 });
    await d.open();
    say(d);
    await until(() => server.turnId !== null, "the turn", 3000);
    server.completeTurn("failed", { message: "Codex's own words", codexErrorInfo: kind, additionalDetails: null });
    await until(() => d.state === "error", "the stop", 3000);
    assert.deepEqual(d.limit, limit, kind);
    await d.end();
  }
  for (const [refusal, spent, inMs] of [
    ["429 You have hit your ChatGPT usage limit. Try again in ~42 min.", true, 42 * MIN],
    ["429 You have hit your ChatGPT usage limit. Try again in 3 hours.", true, 180 * MIN],
    ["You exceeded your current quota.", true, null],
    ['Authentication failed for "openai-codex". Credentials may have expired.', false, null],
  ] as const) {
    const pi = new ScriptedPi({ refusePrompt: refusal });
    const d = new PiDriver({ cwd: "/w", executable: "/person/bin/pi", env: { HOME: "/person" }, spawn: pi.spawn }, () => {}, { wedgeMs: 200, settleMs: 20, graceMs: 200, openMs: 300 });
    await d.open();
    const from = Date.now();
    say(d);
    await until(() => d.state === "error", "the stop", 3000);
    if (!spent) assert.equal(d.limit, null, refusal);
    else if (inMs === null) assert.deepEqual(d.limit, { spent: true, resetsAt: null }, refusal);
    else assert.ok(d.limit!.resetsAt! >= from + inMs && d.limit!.resetsAt! <= Date.now() + inMs, refusal);
    await d.end();
  }
});

test("claude's limit events feed the meters: a share used, or all of it when refused; never a reset alone, a window over, less than is known, or one model's", (t) => {
  const s = RESET / 1000;
  assert.deepEqual(limitReading({ status: "allowed_warning", rateLimitType: "five_hour", resetsAt: s, utilization: 0.91 }), { window: "five_hour", usedPercent: 91, resetsAt: RESET });
  assert.deepEqual(limitReading({ status: "rejected", rateLimitType: "seven_day", resetsAt: s }), { window: "week", usedPercent: 100, resetsAt: RESET });
  assert.equal(limitReading({ status: "allowed", rateLimitType: "five_hour", resetsAt: s }), null);
  assert.equal(limitReading({ status: "rejected", rateLimitType: "seven_day_opus", resetsAt: s }), null);

  const db = openDatabase(":memory:");
  t.after(() => db.close());
  let at = T0;
  const usage = new Usage(db, () => new Date(at));
  const five = () => { const m = usage.meters().find((x) => x.id === "claude.five_hour")!; return [m.usedPercent, m.resetsAt]; };
  assert.equal(usage.fromSession({ window: "five_hour", usedPercent: 95, resetsAt: RESET }), true);
  at += MIN;
  assert.equal(usage.fromSession({ window: "five_hour", usedPercent: 91, resetsAt: RESET }), false, "read again after a restart");
  assert.equal(usage.fromSession({ window: "five_hour", usedPercent: 100, resetsAt: T0 - MIN }), false, "a window that is over");
  assert.deepEqual(five(), [95, iso(RESET)]);
  at = RESET + MIN;
  assert.equal(usage.fromSession({ window: "five_hour", usedPercent: 90, resetsAt: RESET + 300 * MIN }), true, "the next window starts lower");
  assert.deepEqual(five(), [90, iso(RESET + 300 * MIN)]);
});

test("the meters say a reset only for an allowance they show as all but full, the first of them", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const usage = new Usage(db, () => new Date(T0));
  const read = (five: number, week: number) => usage.record("claude", [{ window: "five_hour", usedPercent: five, resetsAt: iso(RESET) }, { window: "week", usedPercent: week, resetsAt: iso(T0 + 3 * 24 * 60 * MIN) }], "statusline");
  assert.equal(usage.spentUntil("claude"), null, "no reading");
  read(20, 96);
  assert.equal(usage.spentUntil("claude"), null);
  read(20, 100);
  assert.equal(usage.spentUntil("claude"), T0 + 3 * 24 * 60 * MIN);
  read(99, 100);
  assert.equal(usage.spentUntil("claude"), RESET);
  assert.equal(usage.spentUntil("codex"), null);
});
