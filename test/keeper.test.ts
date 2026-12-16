import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { KEEPER_FILES, LineSplitter, frame, type KeeperRecord, type OfficeFrame, type OpenFrame } from "../src/keeper/protocol.ts";

// The keeper against a fake harness: a node script in a temporary folder that answers the lines it is given. Every process a
// test starts is stopped by the pid it recorded, never by name.

const KEEPER = join(import.meta.dirname, "..", "src", "keeper", "keeper.ts");

const FAKE = `
import { spawn } from "node:child_process";
const write = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { buf += c; for (let i; (i = buf.indexOf("\\n")) >= 0;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); handle(line); } });
if (process.env.FAKE_STUBBORN) { process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); }
else process.stdin.on("end", () => process.exit(0));
function handle(line) {
  let m;
  try { m = JSON.parse(line); } catch { return write({ echo: line }); }
  if (m.later) return void setTimeout(() => handle(JSON.stringify(m.then)), m.later);
  if (m.burst) { for (let i = 0; i < m.burst; i++) write({ n: i, pad: "x".repeat(m.size ?? 10) }); return; }
  if (m.raw !== undefined) return void process.stdout.write(m.raw);
  if (m.rawHex !== undefined) return void process.stdout.write(Buffer.from(m.rawHex, "hex"));
  if (m.child) { const c = spawn("sleep", ["300"], { stdio: "ignore" }); return write({ child: c.pid }); }
  if (m.env) return write({ env: Object.keys(process.env).sort() });
  if (m.err) return void process.stderr.write(m.err);
  if (m.exit !== undefined) { write({ bye: true }); process.exit(m.exit); }
  write({ echo: m });
}
`;

type Frame = Record<string, any>;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; }
  try { return !execFileSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" }).trim().startsWith("Z"); } catch { return false; }
}

async function until<T>(check: () => T | null | undefined | false, what: string, ms = 5_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = check();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await delay(20);
  }
}

async function gone(pid: number, what: string): Promise<void> {
  await until(() => !alive(pid), `${what} (${pid}) to end`, 5_000);
}

/** A keeper in a fresh folder, started detached as the office starts it. */
async function startKeeper(t: TestContext, args: string[] = []) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kp-")));
  writeFileSync(join(dir, "fake.mjs"), FAKE);
  const log = openSync(join(dir, "keeper.log"), "a");
  const child = spawn(process.execPath, [KEEPER, "--dir", dir, ...args], { detached: true, stdio: ["ignore", log, log] });
  closeSync(log);
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  const recordPath = join(dir, KEEPER_FILES.record);
  const record = () => JSON.parse(readFileSync(recordPath, "utf8")) as KeeperRecord;
  t.after(() => {
    // Only what this test started: the keeper by its child pid, the harness's group by the pid and start time it recorded.
    try {
      const h = record().harness;
      if (h && alive(h.pid) && h.start === execFileSync("ps", ["-p", String(h.pid), "-o", "lstart="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim()) process.kill(-h.pgid, "SIGKILL");
    } catch { /* nothing left */ }
    if (child.pid && alive(child.pid)) process.kill(child.pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  await until(() => existsSync(recordPath) && existsSync(join(dir, KEEPER_FILES.socket)), "the keeper to listen").catch((err: Error) => {
    throw new Error(`${err.message}: ${readFileSync(join(dir, "keeper.log"), "utf8")} ${JSON.stringify(readdirSync(dir))}`);
  });
  const spec = { command: process.execPath, args: [join(dir, "fake.mjs")], cwd: dir, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } };
  return { dir, child, exited, record, token: record().token, socket: join(dir, KEEPER_FILES.socket), spec };
}

/** One connection to a keeper, as the office makes it: every frame it gets is kept, in order. */
class Conn {
  readonly frames: Frame[] = [];
  readonly closed: Promise<void>;
  private sock: Socket;
  private wake: Array<() => void> = [];
  private constructor(sock: Socket) {
    this.sock = sock;
    const lines = new LineSplitter((l) => { this.frames.push(JSON.parse(l) as Frame); this.wake.splice(0).forEach((w) => w()); });
    sock.on("data", (c: Buffer) => lines.push(c));
    sock.on("error", () => {});
    this.closed = new Promise((resolve) => sock.on("close", () => { this.wake.splice(0).forEach((w) => w()); resolve(); }));
  }
  static async open(path: string, first: OpenFrame | string): Promise<Conn> {
    const sock = connect(path);
    await new Promise<void>((resolve, reject) => { sock.once("connect", resolve); sock.once("error", reject); });
    const conn = new Conn(sock);
    sock.write(typeof first === "string" ? first : frame(first));
    return conn;
  }
  send(f: OfficeFrame): void { this.sock.write(frame(f)); }
  raw(text: string): void { this.sock.write(text); }
  close(): void { this.sock.destroy(); }
  /** The first frame (from the start) that matches. */
  async find(match: (f: Frame) => boolean, what: string, ms = 5_000): Promise<Frame> {
    const deadline = Date.now() + ms;
    for (;;) {
      const f = this.frames.find(match);
      if (f) return f;
      if (Date.now() > deadline || this.sock.destroyed && !this.wake.length && this.frames.length && this.sock.readableEnded) throw new Error(`no ${what}; got ${JSON.stringify(this.frames).slice(0, 400)}`);
      await Promise.race([new Promise<void>((r) => this.wake.push(r)), delay(100)]);
    }
  }
  outs(): Array<{ seq: number; out: string }> { return this.frames.filter((f) => typeof f.seq === "number") as Array<{ seq: number; out: string }>; }
}

const inLine = (v: unknown): OfficeFrame => ({ in: JSON.stringify(v) });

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
  await delay(30);
  a.close();
  await a.closed;
  await delay(300);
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
  await delay(30);
  a.close();
  await delay(500);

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
  await delay(100);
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
