import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { KEEPER_FILES, type OpenFrame } from "../src/keeper/protocol.ts";
import { Conn, alive, gone, inLine, startKeeper, until } from "./keeper-helpers.ts";

// The keeper against a fake harness (keeper-helpers.ts). Every process a test starts is stopped by the pid it recorded.
// A test waits for what it needs, never a fixed time: a loaded machine is slow to start even the harness.

/** The keeper has kept line `seq`. It writes each line to out.jsonl in the step that also drops what no longer fits. */
const kept = (dir: string, seq: number) =>
  until(() => readFileSync(join(dir, KEEPER_FILES.out), "utf8").split("\n").some((l) => l.startsWith(`${seq} `)), `the keeper to keep line ${seq}`, 30_000);

/** The keeper has handled every frame sent on `c` so far: it takes them in order, and refuses this one without passing it on. */
async function handled(c: Conn): Promise<void> {
  c.send({ in: "\n" });
  await c.find((f) => f.error, "the refusal of a frame sent last", 30_000);
}

test("a new session: the keeper starts the harness with exactly the office's environment, numbers its lines and records who it is", async (t) => {
  const k = await startKeeper(t);
  const c = await Conn.open(k.socket, { v: 1, token: k.token, start: k.spec });
  const hello = (await c.find((f) => f.hello, "hello")).hello;
  assert.equal(hello.from, 1);
  assert.equal(hello.evicted, false);
  assert.equal(JSON.stringify(hello).includes(k.token), false, "the token is never sent back");

  c.send(inLine({ a: 1 }));
  assert.deepEqual(await c.find((f) => f.seq === 1, "line 1"), { seq: 1, out: JSON.stringify({ echo: { a: 1 } }) });
  c.send(inLine({ env: true }));
  // macOS itself gives every process __CF_USER_TEXT_ENCODING; the keeper adds nothing (no token, nothing of its own or the test's).
  assert.deepEqual((JSON.parse((await c.find((f) => f.seq === 2, "line 2")).out).env as string[]).filter((k) => k !== "__CF_USER_TEXT_ENCODING"), ["PATH"]);
  c.send(inLine({ err: "careful\n" }));
  assert.equal((await c.find((f) => f.err, "stderr")).err, "careful\n");

  const r = k.record();
  assert.ok(r.harness && alive(r.harness.pid));
  assert.equal(r.harness.pgid, r.harness.pid, "the harness leads a process group of its own");
  assert.ok(r.harness.start && r.start, "OS start times are recorded for identity checks");
  assert.equal(r.pid, k.child.pid);
  assert.equal(statSync(k.dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(k.dir, KEEPER_FILES.record)).mode & 0o777, 0o600);
  assert.equal(statSync(k.socket).mode & 0o777, 0o600);

  c.send({ in: "two\nlines" });
  assert.match((await c.find((f) => f.error, "refusal")).error, /newline/);
});

test("the session outlives the office's connection, and the next connection gets what it missed from `from`", async (t) => {
  const k = await startKeeper(t);
  const a = await Conn.open(k.socket, { v: 1, token: k.token, start: k.spec });
  a.send(inLine({ first: true }));
  await a.find((f) => f.seq === 1, "line 1");
  a.send({ ack: 1 });
  a.send(inLine({ later: 150, then: { while: "away" } }));
  await handled(a);
  a.close();
  await a.closed;
  await kept(k.dir, 2);
  const harnessPid = k.record().harness!.pid;
  assert.ok(alive(harnessPid), "the harness kept running without the office");

  const b = await Conn.open(k.socket, { v: 1, token: k.token, attach: { from: 1 } });
  const hello = (await b.find((f) => f.hello, "hello")).hello;
  assert.equal(hello.from, 2, "acknowledged lines are not sent again");
  assert.equal(hello.evicted, false);
  assert.equal(hello.harnessPid, harnessPid);
  assert.deepEqual(await b.find((f) => f.seq === 2, "the line written while away"), { seq: 2, out: JSON.stringify({ echo: { while: "away" } }) });

  // A newer connection replaces the older one: only it is sent new lines.
  const c = await Conn.open(k.socket, { v: 1, token: k.token, attach: { from: 3 } });
  await c.find((f) => f.hello, "hello");
  await b.closed;
  c.send(inLine({ third: true }));
  assert.equal((await c.find((f) => f.seq === 3, "line 3")).out, JSON.stringify({ echo: { third: true } }));
  assert.equal(b.outs().some((f) => f.seq === 3), false);
  assert.equal(c.outs().some((f) => f.seq === 2), false, "from: 3 starts at 3");
});

test("a full ring drops the oldest unacknowledged lines and says so", async (t) => {
  const k = await startKeeper(t, ["--max-bytes", "2000"]);
  const a = await Conn.open(k.socket, { v: 1, token: k.token, start: k.spec });
  await a.find((f) => f.hello, "hello");
  a.send(inLine({ later: 150, then: { burst: 100, size: 40 } }));
  await handled(a);
  a.close();
  await kept(k.dir, 100);

  const b = await Conn.open(k.socket, { v: 1, token: k.token, attach: { from: 1 } });
  const hello = (await b.find((f) => f.hello, "hello")).hello;
  assert.equal(hello.evicted, true);
  assert.ok(hello.evictedThrough >= 1 && hello.from === hello.evictedThrough + 1);
  assert.equal(hello.next, 101);
  await b.find((f) => f.seq === 100, "the newest line");
  const seqs = b.outs().map((f) => f.seq);
  assert.deepEqual(seqs, Array.from({ length: 101 - hello.from }, (_, i) => hello.from + i), "what is kept arrives whole and in order");
  assert.ok(b.outs().reduce((n, f) => n + Buffer.byteLength(f.out), 0) <= 2000);

  // An office that has seen everything kept is told nothing was lost.
  const c = await Conn.open(k.socket, { v: 1, token: k.token, attach: { from: 101 } });
  assert.equal((await c.find((f) => f.hello, "hello")).hello.evicted, false);
});

test("lines dropped while an office read them are no gap once it acknowledges past them", async (t) => {
  const k = await startKeeper(t, ["--max-bytes", "2000"]);
  const a = await Conn.open(k.socket, { v: 1, token: k.token, start: k.spec });
  await a.find((f) => f.hello, "hello");
  a.send(inLine({ burst: 100, size: 40 }));
  await a.find((f) => f.seq === 100, "every line, read as it came");
  a.send({ ack: 100 });
  await handled(a);
  a.close();

  // The office that comes next asks from the start, as one does that knows nothing; it has lost nothing.
  const b = await Conn.open(k.socket, { v: 1, token: k.token, attach: { from: 1 } });
  const hello = (await b.find((f) => f.hello, "hello")).hello;
  assert.equal(hello.evicted, false);
  assert.equal(hello.from, 101);
});

test("a wrong token, a wrong version, garbage or a second start is refused and changes nothing", async (t) => {
  const k = await startKeeper(t);
  const a = await Conn.open(k.socket, { v: 1, token: k.token, start: k.spec });
  await a.find((f) => f.hello, "hello");
  const harnessPid = await until(() => k.record().harness?.pid, "the harness");

  const refusals: Array<[OpenFrame | string, RegExp]> = [
    [{ v: 1, token: "x".repeat(43), attach: { from: 1 } }, /wrong token/],
    [{ v: 1, token: "", attach: { from: 1 } }, /wrong token/],
    [{ v: 2, token: k.token, attach: { from: 1 } }, /protocol 1/],
    ["hello there\n", /not a frame/],
    ["{".repeat(70_000), /too long/],
    [{ v: 1, token: k.token, start: k.spec }, /already started/],
    [{ v: 1, token: k.token } as OpenFrame, /starts or attaches/],
  ];
  for (const [first, why] of refusals) {
    const bad = await Conn.open(k.socket, first);
    assert.match((await bad.find((f) => f.error, `refusal ${why}`)).error, why);
    await bad.closed;
    assert.equal(bad.frames.some((f) => f.hello || typeof f.seq === "number"), false);
  }
  a.send(inLine({ still: "here" }));
  assert.equal((await a.find((f) => f.seq === 1, "line 1")).out, JSON.stringify({ echo: { still: "here" } }));
  assert.equal(k.record().harness!.pid, harnessPid);
});

test("end closes the harness's stdin; it exits, and nothing of the session is left running", async (t) => {
  const k = await startKeeper(t);
  const a = await Conn.open(k.socket, { v: 1, token: k.token, start: k.spec });
  a.send(inLine({ child: true }));
  const grandchild = JSON.parse((await a.find((f) => f.seq === 1, "the child's pid")).out).child as number;
  assert.ok(alive(grandchild));
  const harnessPid = k.record().harness!.pid;

  a.send({ end: { graceMs: 2_000 } });
  const exit = (await a.find((f) => f.exit, "the exit report")).exit;
  assert.deepEqual([exit.code, exit.signal, exit.reason, exit.lastSeq], [0, null, "end", 1]);
  assert.equal(await k.exited, 0);
  await gone(harnessPid, "the harness");
  await gone(grandchild, "the harness's own child");
  assert.equal(existsSync(k.socket), false);
  assert.equal(k.record().exit?.reason, "end");
});

test("a harness that ignores its stdin closing and SIGTERM is killed after the grace", async (t) => {
  const k = await startKeeper(t, ["--kill-after", "300"]);
  const a = await Conn.open(k.socket, { v: 1, token: k.token, start: { ...k.spec, env: { ...k.spec.env, FAKE_STUBBORN: "1" } } });
  a.send(inLine({ child: true }));
  const grandchild = JSON.parse((await a.find((f) => f.seq === 1, "the child's pid")).out).child as number;
  const harnessPid = k.record().harness!.pid;
  a.send({ end: { graceMs: 200 } });
  const exit = (await a.find((f) => f.exit, "the exit report")).exit;
  assert.deepEqual([exit.signal, exit.reason], ["SIGKILL", "end"]);
  await k.exited;
  await gone(harnessPid, "the harness");
  await gone(grandchild, "the harness's own child");
});

test("lines split on \\n only: U+2028 and U+2029 stay inside a line, and a character cut across writes arrives whole", async (t) => {
  const k = await startKeeper(t);
  const a = await Conn.open(k.socket, { v: 1, token: k.token, start: k.spec });
  const separators = JSON.stringify({ t: "a b c" });
  a.send(inLine({ raw: `${separators}\n` }));
  assert.equal((await a.find((f) => f.seq === 1, "line 1")).out, separators);

  const whole = Buffer.from(`${JSON.stringify({ t: "é€" })}\n`);
  const cut = whole.indexOf(Buffer.from("€")) + 1; // inside the euro sign's three bytes
  a.send(inLine({ rawHex: whole.subarray(0, cut).toString("hex") }));
  // Written after the first half, so once it is here the halves reach the keeper apart.
  a.send(inLine({ err: "half\n" }));
  await a.find((f) => f.err, "the harness to have written the first half", 30_000);
  a.send(inLine({ rawHex: whole.subarray(cut).toString("hex") }));
  assert.equal((await a.find((f) => f.seq === 2, "line 2")).out, JSON.stringify({ t: "é€" }));

  a.send({ in: JSON.stringify({ to: "x y" }) });
  assert.equal(JSON.parse((await a.find((f) => f.seq === 3, "line 3")).out).echo.to, "x y", "the office's lines reach the harness whole too");
  assert.equal(a.outs().length, 3);
});

test("a harness exiting by itself ends the keeper, which leaves its exit and the unacknowledged lines on disk", async (t) => {
  const k = await startKeeper(t);
  const a = await Conn.open(k.socket, { v: 1, token: k.token, start: k.spec });
  a.send(inLine({ one: 1 }));
  await a.find((f) => f.seq === 1, "line 1");
  a.send({ ack: 1 });
  a.send(inLine({ err: "going\n" }));
  a.send(inLine({ exit: 3 }));
  const exit = (await a.find((f) => f.exit, "the exit report")).exit;
  assert.deepEqual([exit.code, exit.reason, exit.lastSeq], [3, null, 2]);
  assert.equal(await k.exited, 0);
  assert.equal(k.record().exit?.code, 3);
  assert.match(k.record().exit!.stderrTail, /going/);
  assert.deepEqual(readFileSync(join(k.dir, KEEPER_FILES.out), "utf8").split("\n").filter(Boolean), [`2 ${JSON.stringify({ bye: true })}`]);
});

test("a keeper nobody starts ends itself, and one that cannot start its harness says why", async (t) => {
  const idle = await startKeeper(t, ["--start-within", "300"]);
  assert.equal(await idle.exited, 0);
  assert.equal(idle.record().exit?.reason, "never-started");
  assert.equal(existsSync(idle.socket), false);

  const k = await startKeeper(t);
  const a = await Conn.open(k.socket, { v: 1, token: k.token, start: { ...k.spec, command: join(k.dir, "no-such-harness") } });
  const exit = (await a.find((f) => f.exit, "the exit report")).exit;
  assert.equal(exit.reason, "spawn-failed");
  assert.match(exit.stderrTail, /ENOENT/);
  assert.equal(await k.exited, 0);
});
