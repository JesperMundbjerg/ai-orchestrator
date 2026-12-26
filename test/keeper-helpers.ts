import { WAIT_MS } from "./patient.ts";
import type { TestContext } from "node:test";
import { spawn, execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { KEEPER_FILES, LineSplitter, frame, type KeeperRecord, type OfficeFrame, type OpenFrame } from "../src/keeper/protocol.ts";

// The keeper against a fake harness: a node script in a temporary folder that answers the lines it is given. Every process a
// test starts is stopped by the pid it recorded, never by name.

export const KEEPER = join(import.meta.dirname, "..", "src", "keeper", "keeper.ts");

export const FAKE = `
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

export type Frame = Record<string, any>;

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; }
  try { return !execFileSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" }).trim().startsWith("Z"); } catch { return false; }
}

export async function until<T>(check: () => T | null | undefined | false, what: string, ms = WAIT_MS): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = check();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await delay(20);
  }
}

export async function gone(pid: number, what: string): Promise<void> {
  await until(() => !alive(pid), `${what} (${pid}) to end`, 5_000);
}

/** A keeper in a fresh folder (or `folder`, which the test made and removes), started detached as the office starts it. */
export async function startKeeper(t: TestContext, args: string[] = [], folder?: string) {
  const dir = folder ?? realpathSync(mkdtempSync(join(tmpdir(), "kp-")));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "fake.mjs"), FAKE);
  const log = openSync(join(dir, "keeper.log"), "a");
  const child = spawn(process.execPath, [KEEPER, "--dir", dir, ...args], { detached: true, stdio: ["ignore", log, log] });
  closeSync(log);
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  const recordPath = join(dir, KEEPER_FILES.record);
  const record = () => JSON.parse(readFileSync(recordPath, "utf8")) as KeeperRecord;
  t.after(async () => {
    // Only what this test started: the keeper by its child pid, the harness's group by the pid and start time it recorded.
    let harness: number | null = null;
    try {
      const h = record().harness;
      if (h && alive(h.pid) && h.start === execFileSync("ps", ["-p", String(h.pid), "-o", "lstart="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim()) {
        process.kill(-h.pgid, "SIGKILL");
        harness = h.pid;
      }
    } catch { /* nothing left */ }
    if (child.pid && alive(child.pid)) process.kill(child.pid, "SIGKILL");
    // A keeper or harness still writing into the folder makes its removal fail (ENOTEMPTY): wait until both are gone,
    // a bounded wait, and let rm retry what lands in between.
    await Promise.race([exited, delay(5_000)]);
    if (harness !== null) await gone(harness, "the harness").catch(() => {});
    if (!folder) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await until(() => existsSync(recordPath) && existsSync(join(dir, KEEPER_FILES.socket)), "the keeper to listen").catch((err: Error) => {
    throw new Error(`${err.message}: ${readFileSync(join(dir, "keeper.log"), "utf8")} ${JSON.stringify(readdirSync(dir))}`);
  });
  const spec = { command: process.execPath, args: [join(dir, "fake.mjs")], cwd: dir, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } };
  return { dir, child, exited, record, token: record().token, socket: join(dir, KEEPER_FILES.socket), spec };
}

/** One connection to a keeper, as the office makes it: every frame it gets is kept, in order. */
export class Conn {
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
  async find(match: (f: Frame) => boolean, what: string, ms = WAIT_MS): Promise<Frame> {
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

export const inLine = (v: unknown): OfficeFrame => ({ in: JSON.stringify(v) });
