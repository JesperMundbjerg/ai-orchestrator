// Reattach, through a real keeper (src/keeper/keeper.ts) and the real Agent SDK, against a fake claude CLI
// (fake-claude.mjs: no model, no network): the host design's restart cases. The office gone mid-turn, gone with a
// permission waiting, gone after answering it, gone while the keeper's ring overflowed; the keeper itself killed; claude
// exiting with an error. "The office gone" is its connection to the keeper closing, which is all a keeper sees of an
// office that dies. Every process a test starts is stopped by the pid and start time it recorded, never by name.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import { canResume, entriesAfter, locateTranscript, recordedUuids } from "../src/server/sdk/claude-transcript.ts";
import { launchKeeper, readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { alive, until } from "./keeper-helpers.ts";
import { hold, SESSION, say } from "./sdk-hold.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null;
  } catch {
    return null;
  }
}

/** A person's home and project, and session folders, in one temporary place that the test removes with what it started. */
function place(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kr-")));
  const home = join(root, "h");
  const cwd = join(root, "w");
  mkdirSync(home);
  mkdirSync(cwd);
  const log = join(root, "claude.log");
  const folders: string[] = [];
  t.after(() => {
    for (const folder of folders) {
      const record = readKeeperRecord(folder);
      const h = record?.harness;
      if (h && alive(h.pid) && h.start === startOf(h.pid)) process.kill(-h.pgid, "SIGKILL");
      if (record && alive(record.pid) && record.start === startOf(record.pid)) process.kill(record.pid, "SIGKILL");
    }
    rmSync(root, { recursive: true, force: true });
  });
  return {
    home,
    cwd,
    log,
    folder(name: string): string {
      const folder = join(root, name);
      mkdirSync(folder, { mode: 0o700 });
      folders.push(folder);
      return folder;
    },
    /** What the fake claude logged: every process it ran, each line it read. */
    lines(): Record<string, unknown>[] {
      return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>) : [];
    },
  };
}
type Place = ReturnType<typeof place>;


test("the office gone mid-turn: a new office reattaches to the same claude and loses nothing of the turn", async (t) => {
  const p = place(t);
  const record = await launchKeeper(p.folder("s"));
  const a = await hold(p, record, "start");
  const hi = say("hi");
  assert.ok(a.driver.deliver(hi));
  await until(() => a.texts().includes("echo: hi") && a.driver.state === "idle", "the first turn");
  const slow = say("slow 1200");
  assert.ok(a.driver.deliver(slow));
  await until(() => a.receipts().includes(slow.uuid), "the slow turn's receipt");
  a.link.detach();

  const b = await hold(p, record, "attach");
  await until(() => b.texts().includes("slow done") && b.driver.state === "idle", "the slow turn to finish in the new office");
  assert.ok(b.receipts().includes(slow.uuid), "the running turn's prompt is replayed: its receipt comes again");
  assert.ok(!b.receipts().includes(hi.uuid), "the turn that ended before was acknowledged at its idle and is not replayed");
  assert.ok(b.events.some((e) => e.type === "state" && e.state === "working"), "the replayed turn shows as working");

  const after = say("after");
  assert.ok(b.driver.deliver(after));
  await until(() => b.texts().includes("echo: after"), "a new turn after the reattach");
  const lines = p.lines();
  assert.equal(lines.filter((l) => l.started).length, 1, "one claude process throughout");
  for (const d of [hi, slow, after]) assert.equal(lines.filter((l) => l.user === d.uuid).length, 1, "each message reached claude once");
  assert.ok(lines.filter((l) => l.request === "initialize").length >= 2, "the new office initialized again (reinitialize)");

  await b.driver.end();
  assert.equal(b.driver.state, "ended");
  assert.equal(b.link.report?.code, 0, "claude exited by itself once its input ended");
  await until(() => !alive(record.pid), "the keeper to exit after claude");
});

test("an office process that exits mid-turn leaves claude running: the SDK's exit clean-up does not end it through the keeper", async (t) => {
  const p = place(t);
  const folder = p.folder("s");
  const record = await launchKeeper(folder);
  const office = spawn(process.execPath, [join(import.meta.dirname, "sdk-office.ts"), JSON.stringify({ record, where: p, text: "slow 1500" })], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (office.exitCode === null && office.signalCode === null && office.pid) process.kill(office.pid, "SIGKILL");
  });
  let out = "";
  let err = "";
  office.stdout.on("data", (chunk: Buffer) => (out += chunk));
  office.stderr.on("data", (chunk: Buffer) => (err += chunk));
  const code = await new Promise<number | null>((resolve) => office.on("exit", (c) => resolve(c)));
  assert.equal(code, 0, err);
  const uuid = /^ready (\S+)$/m.exec(out)?.[1];
  assert.ok(uuid, out);
  await sleep(100);
  const harness = readKeeperRecord(folder)!.harness!;
  assert.ok(alive(harness.pid) && alive(record.pid), "claude and its keeper outlive the office");
  assert.ok(!p.lines().some((l) => l.eof), "claude's input never ended");

  const b = await hold(p, record, "attach");
  await until(() => b.texts().includes("slow done") && b.driver.state === "idle", "the turn to finish in the next office");
  assert.ok(b.receipts().includes(uuid));
  assert.equal(p.lines().filter((l) => l.started).length, 1, "the same claude");
  await b.driver.end();
});

test("the office gone with a permission waiting: the new office gets the same request once, and one answer finishes it", async (t) => {
  const p = place(t);
  const record = await launchKeeper(p.folder("s"));
  const answers = new Map<string, PermissionResult>();
  const a = await hold(p, record, "start", { answers });
  assert.ok(a.driver.deliver(say("ask Bash")));
  await until(() => a.permissions().length === 1, "the permission request");
  const asked = a.permissions()[0]!;
  a.link.detach();

  const b = await hold(p, record, "attach", { answers });
  await until(() => b.permissions().length === 1, "the request redelivered");
  const again = b.permissions()[0]!;
  assert.equal(again.requestId, asked.requestId);
  assert.equal(again.toolUseId, asked.toolUseId);
  assert.equal(b.driver.state, "needs-you");
  await sleep(150);
  assert.equal(b.permissions().length, 1, "the replay and reinitialize() make one item, not two");

  assert.equal(b.driver.answer(asked.requestId, { allow: true }), "answered");
  assert.equal(b.driver.answer(asked.requestId, { allow: false }), "unknown", "a second answer changes nothing");
  await until(() => b.texts().includes("answer: allow") && b.driver.state === "idle", "the turn to finish");
  const matched = p.lines().filter((l) => l.answered === asked.requestId && l.matched);
  assert.equal(matched.length, 1, "claude got one answer");
  await b.driver.end();
});

test("hooks asked before a new office joined are not run again: not for a call that ran, nor for one still open; the next call's are", async (t) => {
  const p = place(t);
  const folder = p.folder("s");
  const record = await launchKeeper(folder);
  const first: (string | undefined)[] = [];
  const a = await hold(p, record, "start", { guard: async (_input, id) => (first.push(id), {}) });
  assert.ok(a.driver.deliver(say("calls 3 700")));
  await until(() => a.texts().includes("call_1: ran"), "the first call to run");
  a.link.detach();
  const kept = () => readFileSync(join(folder, "out.jsonl"), "utf8");
  await until(() => kept().includes('"tool_use_id":"call_2"'), "the second call to be asked with no office");
  assert.ok(kept().includes('"tool_use_id":"call_1"'), "the first call's question is still kept, and replayed");
  assert.ok(!kept().includes("call_2:"), "nobody has answered the second");

  const second: (string | undefined)[] = [];
  const b = await hold(p, record, "attach", {
    guard: async (_input, id) => (second.push(id), { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "not here" } }),
  });
  await until(() => b.texts().some((text) => text.startsWith("call_3")) && b.driver.state === "idle", "the turn to end in the new office");
  assert.deepEqual(first, ["call_1"]);
  assert.deepEqual(second, ["call_3"], "only what claude asked after the new office joined");
  assert.deepEqual(b.texts().filter((text) => text.startsWith("call_")), ["call_1: ran", "call_2: the host reconnected; retry", "call_3: not here"], "the open call was refused, never run");
  assert.ok(p.lines().filter((l) => "answered" in l).every((l) => l.matched), "claude was sent no answer it did not wait for");
  await b.driver.end();
});

test("claude woken by a background command while no office is there: the next office gets that turn once, and is free after it", async (t) => {
  const p = place(t);
  const folder = p.folder("s");
  const record = await launchKeeper(folder);
  const a = await hold(p, record, "start");
  assert.ok(a.driver.deliver(say("background 500")));
  await until(() => a.texts().includes("echo: background 500") && a.driver.state === "idle", "the turn that leaves a command behind");
  a.link.detach();
  // The keeper has the woken turn whole before any office comes.
  await until(() => /"woken"[\s\S]*"state":"idle"/.test(readFileSync(join(folder, "out.jsonl"), "utf8")), "the woken turn, with no office");
  assert.ok(!a.texts().includes("woken"));

  const b = await hold(p, record, "attach");
  await until(() => b.texts().includes("woken") && b.driver.state === "idle", "the woken turn in the new office");
  // It ended before this office came, so the session is idle from the start: only what it said is new.
  const after = say("after");
  assert.ok(b.driver.deliver(after), "the session takes the next message");
  await until(() => b.texts().includes("echo: after") && b.driver.state === "idle", "the next turn");
  assert.deepEqual(b.texts(), ["woken", "echo: after"], "once, and in order");
  b.link.detach();

  const c = await hold(p, record, "attach");
  await sleep(150);
  assert.deepEqual(c.texts(), [], "a third office does not get it again");
  assert.equal(p.lines().filter((l) => l.started).length, 1, "one claude process throughout");
  await c.driver.end();
});

test("the turn claude woke to asks for permission while no office is there: the next office gets the request once, and its answer finishes it", async (t) => {
  const p = place(t);
  const folder = p.folder("s");
  const record = await launchKeeper(folder);
  const a = await hold(p, record, "start");
  assert.ok(a.driver.deliver(say("background 500 ask")));
  await until(() => a.texts().length === 1 && a.driver.state === "idle", "the turn that leaves a command behind");
  a.link.detach();
  await until(() => readFileSync(join(folder, "out.jsonl"), "utf8").includes("can_use_tool"), "the request, with no office");

  const b = await hold(p, record, "attach");
  await until(() => b.permissions().length > 0 && b.driver.state === "needs-you", "the request in the new office");
  assert.equal(b.driver.answer(b.permissions()[0]!.requestId, { allow: true }), "answered");
  await until(() => b.texts().includes("woken: allow") && b.driver.state === "idle", "the woken turn to finish");
  assert.equal(b.permissions().length, 1);
  await b.driver.end();
});

test("an answer lost with the office is given again from the answer store: no second item", async (t) => {
  const p = place(t);
  const record = await launchKeeper(p.folder("s"));
  const answers = new Map<string, PermissionResult>();
  const a = await hold(p, record, "start", { answers });
  assert.ok(a.driver.deliver(say("ask Bash")));
  await until(() => a.permissions().length === 1, "the permission request");
  const asked = a.permissions()[0]!;
  // Answered, and the office goes before its answer reaches claude.
  assert.equal(a.driver.answer(asked.requestId, { allow: false, note: "not now" }), "answered");
  a.link.detach();

  const b = await hold(p, record, "attach", { answers });
  await until(() => b.texts().includes("answer: deny (not now)") && b.driver.state === "idle", "claude to get the kept answer");
  assert.equal(b.permissions().length, 0, "the person is not asked again");
  assert.equal(p.lines().filter((l) => l.answered === asked.requestId && l.matched).length, 1);
  await b.driver.end();
});

test("the ring overflowed while no office read it: the gap is reported, the transcript fills it, reinitialize() brings the request back", async (t) => {
  const p = place(t);
  const record = await launchKeeper(p.folder("s"), { args: ["--max-bytes", "20000"] });
  const a = await hold(p, record, "start");
  assert.ok(a.driver.deliver(say("hi")));
  await until(() => a.driver.state === "idle" && a.texts().includes("echo: hi"), "the first turn");
  const burst = say("askburst 40 1000");
  assert.ok(a.driver.deliver(burst));
  await until(() => a.receipts().includes(burst.uuid), "the burst turn's receipt");
  a.link.detach();
  await until(() => p.lines().some((l) => l.burst === 40), "claude to write the burst with no office reading");

  const b = await hold(p, record, "attach");
  const gaps = b.events.filter((e) => e.type === "gap");
  assert.equal(gaps.length, 1, "the keeper said lines were dropped");
  await until(() => b.permissions().length === 1, "the request, whose line was dropped, to come back through reinitialize()");
  assert.equal(b.driver.state, "needs-you");
  const replayed = b.texts().filter((text) => / x+$/.test(text)).length;
  assert.ok(replayed > 0 && replayed < 40, `the ring kept only the newest lines (${replayed})`);

  const fill = entriesAfter(locateTranscript(p.home, p.cwd, SESSION), burst.uuid);
  assert.ok(fill, "the transcript has the turn");
  assert.equal(fill.filter((e) => e.type === "assistant").length, 40, "the transcript has every line the gap dropped");

  assert.equal(b.driver.answer(b.permissions()[0]!.requestId, { allow: true }), "answered");
  await until(() => b.texts().includes("answer: allow") && b.driver.state === "idle", "the turn to finish");
  await b.driver.end();
});

test("the keeper killed: the session is cut, claude resumes in a new keeper, and only the message that never arrived is sent again", async (t) => {
  const p = place(t);
  const record = await launchKeeper(p.folder("s1"));
  const a = await hold(p, record, "start");
  const one = say("one");
  assert.ok(a.driver.deliver(one));
  await until(() => a.texts().includes("echo: one") && a.driver.state === "idle", "the first turn");
  const two = say("two"); // the office's next delivery, not yet written when the keeper goes
  const harness = readKeeperRecord(dirname(record.socket))!.harness!;
  process.kill(record.pid, "SIGKILL");
  await until(() => a.driver.state === "cut", "the session to be cut");
  await until(() => !alive(harness.pid), "claude to exit once its input is gone");

  assert.ok(canResume(p.home, p.cwd, SESSION), "claude recorded the session, so it can be resumed");
  const reached = recordedUuids(locateTranscript(p.home, p.cwd, SESSION), [one.uuid, two.uuid]);
  assert.deepEqual([...reached], [one.uuid]);

  const fresh = await launchKeeper(p.folder("s2"));
  const b = await hold(p, fresh, "start", { session: { resume: SESSION } });
  for (const d of [one, two]) if (!reached.has(d.uuid)) assert.ok(b.driver.deliver(d));
  await until(() => b.texts().includes("echo: two"), "the undelivered message in the resumed session");
  const lines = p.lines();
  const starts = lines.filter((l) => l.started);
  assert.equal(starts.length, 2);
  assert.equal(starts[1]!.resumed, true);
  assert.equal(starts[1]!.sessionId, SESSION);
  assert.equal(lines.filter((l) => l.user === one.uuid).length, 1, "the delivered message is not sent again");
  assert.equal(lines.filter((l) => l.user === two.uuid).length, 1, "the undelivered one is sent once");
  await b.driver.end();
});

test("claude exits with an error: the session is cut with the keeper's report, and the keeper exits", async (t) => {
  const p = place(t);
  const record = await launchKeeper(p.folder("s"));
  const a = await hold(p, record, "start");
  assert.ok(a.driver.deliver(say("crash 3")));
  await until(() => a.driver.state === "cut", "the session to be cut");
  assert.equal(a.link.report?.code, 3);
  assert.ok(a.driver.why, "the cut says why");
  await until(() => !alive(record.pid), "the keeper to exit");
  assert.equal(readKeeperRecord(dirname(record.socket))?.exit?.code, 3, "keeper.json keeps how claude ended");
});

test("a keeper that is gone: attaching to it fails as a start failure, and nothing is spawned", async (t) => {
  const p = place(t);
  const record = await launchKeeper(p.folder("s"));
  process.kill(record.pid, "SIGKILL");
  await until(() => !alive(record.pid), "the keeper to be gone");
  await assert.rejects(hold(p, record, "attach"), AgentStartingError);
  assert.equal(p.lines().length, 0, "no claude was started");
});

test("a session never resumes what claude has no transcript for", (t) => {
  const p = place(t);
  assert.equal(canResume(p.home, p.cwd, SESSION), false);
  assert.equal(locateTranscript(p.home, p.cwd, SESSION), null);
  assert.equal(entriesAfter(null, SESSION), null);
  assert.equal(recordedUuids(null, [SESSION]).size, 0);
  assert.equal(locateTranscript(p.home, p.cwd, "../../etc/passwd"), null, "an id is a file name, never a path");
});
