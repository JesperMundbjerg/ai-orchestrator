// Contract tests: the office's upstream parsers against real, version-labelled output (test/fixtures/upstream).
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Herdr } from "../src/server/herdr.ts";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import { herdrError } from "../src/shared/herdr-error.ts";
import { classifyHerdrRefusal, herdrErrorCode } from "../src/server/upstream/herdr-refusal.ts";
import { HerdrEventFrames, readHerdrEvent } from "../src/server/upstream/herdr-events.ts";
import { readPiScreen } from "../src/server/upstream/pi-screen.ts";
import { reportUnknownShape } from "../src/server/upstream/unknown.ts";

const FIXTURES = join(import.meta.dirname, "fixtures/upstream");
const fixture = (path: string) => readFileSync(join(FIXTURES, path), "utf8");
type ErrorCase = { name: string; argv: string[]; exitCode: number; stdout: string; stderr: string; refusal: string };
const errors = (JSON.parse(fixture("herdr-0.9.1/errors.json")) as { cases: ErrorCase[] }).cases;
const said = (c: ErrorCase) => (JSON.parse(c.stderr || c.stdout) as { error: { code: string; message: string } }).error;

/** A herdr stand-in that answers every call with one captured output and exit code. */
function fakeHerdr(t: { after(fn: () => void): void }, out: { stdout?: string; stderr?: string; exitCode?: number }) {
  const dir = mkdtempSync(join(tmpdir(), "upstream-contract-"));
  const bin = join(dir, "herdr");
  writeFileSync(join(dir, "out.json"), JSON.stringify(out));
  writeFileSync(bin, `#!${process.execPath}\nconst o = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(join(dir, "out.json"))}, 'utf8'));
process.stdout.write(o.stdout ?? ''); process.stderr.write(o.stderr ?? ''); process.exitCode = o.exitCode ?? 0;\n`);
  chmodSync(bin, 0o755);
  const herdr = new Herdr(bin, join(dir, "missing.sock"));
  t.after(() => { herdr.stop(); rmSync(dir, { recursive: true, force: true }); });
  return herdr;
}

test("herdr 0.9.1 errors: the message herdr gave is told, its code read, and only the two refusals are recognised", () => {
  for (const c of errors) {
    const err = Object.assign(new Error("Command failed"), { stdout: c.stdout, stderr: c.stderr, code: c.exitCode });
    assert.equal(herdrError(err, c.argv.slice(0, 2).join(" "), 20_000), said(c).message, c.name);
    assert.equal(herdrErrorCode(err), said(c).code, c.name);
    assert.equal(classifyHerdrRefusal(said(c).message).kind, c.refusal, c.name);
  }
  assert.equal(herdrErrorCode(Object.assign(new Error("x"), { stderr: "error: plain text" })), null);
});

test("herdr 0.9.1 prompt refusals: only the starting refusal can be queued again", async (t) => {
  for (const c of errors) {
    const herdr = fakeHerdr(t, c);
    await assert.rejects(herdr.prompt("w1:p1", "[office notice] hi"), (err: Error) => {
      assert.equal(err.message, said(c).message, c.name);
      assert.equal(err instanceof AgentStartingError, c.refusal === "agent-starting", c.name);
      return true;
    });
  }
});

test("herdr 0.9.1 agent start: blocked during startup counts as started, every other refusal fails", async (t) => {
  for (const c of errors) {
    const herdr = fakeHerdr(t, c);
    const started = herdr.startAgent("w1:p1", "fx", "claude", []);
    if (c.refusal === "blocked-during-startup") await started;
    else await assert.rejects(started, { message: said(c).message }, c.name);
  }
});

test("a reworded agent_not_ready refusal keeps failing safely, and is logged once", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const reworded = { exitCode: 1, stderr: JSON.stringify({ error: { code: "agent_not_ready", message: "agent fx has not finished starting" }, id: "cli:agent:prompt" }) };
  for (let i = 0; i < 2; i++) {
    await assert.rejects(fakeHerdr(t, reworded).prompt("w1:p1", "hi"), (err: Error) => !(err instanceof AgentStartingError));
  }
  const lines = warn.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.includes("agent prompt refusal"));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /has not finished starting/);
  const logged: string[] = [];
  reportUnknownShape("test parser", "a", (line) => logged.push(line));
  reportUnknownShape("test parser", "b", (line) => logged.push(line));
  assert.equal(logged.length, 1);
});

test("herdr 0.9.1 agent list: the captured Pi agent is seen with its pane, session-less name and status", async (t) => {
  const herdr = fakeHerdr(t, { stdout: fixture("herdr-0.9.1/agent-list.json") });
  await herdr.refresh();
  assert.equal(herdr.available(), true);
  assert.deepEqual(herdr.live(), [{ paneId: "w1:p1", harness: "pi", sessionId: null, cwd: "/tmp/fixture/work", status: "idle", title: "π - work", name: "fxpi" }]);
});

const EVENT_KINDS = ["started", "event", "event", "error"];

test("herdr 0.9.1 event stream: every captured line is read the same however the socket splits it", () => {
  const bytes = Buffer.from(fixture("herdr-0.9.1/events.jsonl"));
  const whole = new HerdrEventFrames().push(bytes);
  assert.deepEqual(whole.map((line) => readHerdrEvent(line).kind), EVENT_KINDS);
  assert.deepEqual(whole.slice(1, 3).map((line) => readHerdrEvent(line)), [{ kind: "event", event: "pane_created" }, { kind: "event", event: "pane_closed" }]);
  for (let cut = 1; cut < bytes.length; cut++) {
    const frames = new HerdrEventFrames();
    assert.deepEqual([...frames.push(bytes.subarray(0, cut)), ...frames.push(bytes.subarray(cut))], whole, `split at byte ${cut}`);
  }
  const frames = new HerdrEventFrames();
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i++) lines.push(...frames.push(bytes.subarray(i, i + 1)));
  assert.deepEqual(lines, whole, "one byte at a time");
  assert.deepEqual(frames.push(Buffer.from('{"event":"pane_cl')), [], "an unfinished line waits for the rest");
});

test("herdr event stream: a character split across chunks arrives whole", () => {
  const line = Buffer.from(`${JSON.stringify({ event: "pane_created", data: { pane: { cwd: "/Users/a/Skrivebord/æblegrød" } } })}\n`);
  const at = line.indexOf(Buffer.from("æ")) + 1;
  const frames = new HerdrEventFrames();
  const [read] = [...frames.push(line.subarray(0, at)), ...frames.push(line.subarray(at))];
  assert.equal(JSON.parse(read!).data.pane.cwd, "/Users/a/Skrivebord/æblegrød");
});

test("herdr event stream: lines of no known shape are unknown, unreadable ones and refusals are errors", () => {
  assert.deepEqual(readHerdrEvent(JSON.stringify({ type: "pane_agent_status_changed", pane_id: "w1:p1" })), { kind: "unknown" });
  assert.deepEqual(readHerdrEvent("null"), { kind: "unknown" });
  assert.deepEqual(readHerdrEvent("not json"), { kind: "error" });
  assert.deepEqual(readHerdrEvent(""), { kind: "error" });
});

test("Pi 0.86.0 screens: the empty editor is idle, a running bash command is working, a draft is unknown", () => {
  const idle = fixture("pi-0.86.0/idle-no-model.txt");
  assert.equal(readPiScreen(idle).kind, "idle");
  assert.equal(readPiScreen(fixture("pi-0.86.0/bash-running.txt")).kind, "working");
  // The same screen with text typed into the editor: not proof the turn ended.
  const editor = /\r\n\x1b\[0m\x1b\[7m \x1b\[0m( +)\r\n/;
  assert.match(idle, editor);
  assert.equal(readPiScreen(idle.replace(editor, "\r\n\x1b[0mdraft reply\x1b[7m \x1b[0m$1\r\n")).kind, "unknown");
  assert.equal(readPiScreen("").kind, "unknown");
});
