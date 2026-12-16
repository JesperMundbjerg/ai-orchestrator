// The keeper: one per SDK session, detached from the office, holding one harness process's stdio so the session outlives an
// office restart. It knows nothing of Claude, Codex or Pi. It spawns the harness once, numbers every line the harness writes,
// keeps the lines the office has not acknowledged (in memory and in out.jsonl), forwards the office's lines to the harness's
// stdin, never closes that stdin because the office went away, and exits after the harness does, saying how it ended.
//
//   node src/keeper/keeper.ts --dir <session folder> [--max-bytes N] [--start-within MS] [--kill-after MS]
//
// The office starts it detached (its own process group) with stdout/stderr to a log. In the folder (made 0700) it writes
// keeper.sock, keeper.json (0600: its token, pids, process groups and OS start times, so clean-up can verify identity before
// it signals anything; and the exit report) and out.jsonl. The wire is protocol.ts.

import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { KEEPER_FILES, KEEPER_PROTOCOL, LineSplitter, frame, type ExitReport, type KeeperFrame, type KeeperRecord, type StartSpec } from "./protocol.ts";

const KEEPER_VERSION = "1";
const MiB = 1024 * 1024;

const argv = process.argv.slice(2);
const flag = (name: string): string | null => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] ?? null : null; };
const number = (name: string, fallback: number): number => { const raw = flag(name); const v = raw === null ? NaN : Number(raw); return Number.isFinite(v) && v >= 0 ? v : fallback; };
const dirFlag = flag("dir");
if (!dirFlag) { process.stderr.write("keeper: --dir is required\n"); process.exit(2); }
const dir = resolve(dirFlag);
/** Unacknowledged lines kept for a returning office; past this the oldest go, and the office is told. */
const maxBytes = number("max-bytes", 16 * MiB);
/** A keeper whose harness was never started (the office died right after spawning it) ends itself. */
const startWithin = number("start-within", 60_000);
/** After SIGTERM to the harness's process group, how long before SIGKILL. */
const killAfter = number("kill-after", 2_000);

const paths = { socket: join(dir, KEEPER_FILES.socket), record: join(dir, KEEPER_FILES.record), out: join(dir, KEEPER_FILES.out) };
const log = (ev: string, extra: Record<string, unknown> = {}) => { try { process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ev, ...extra })}\n`); } catch { /* no log */ } };
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});

/** One `ps` field for a process, or null when it cannot be read. */
function ps(pid: number, field: "lstart" | "pgid"): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", `${field}=`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { LC_ALL: "C", PATH: "/bin:/usr/bin" }, timeout: 2000 }).trim() || null;
  } catch { return null; }
}
/** The OS's start time for a process, or null when it cannot be read (then nothing that relies on it may signal). */
const processStart = (pid: number) => ps(pid, "lstart");

process.umask(0o077);
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);
if (Buffer.byteLength(paths.socket) > 103) { log("keeper.refused", { why: "socket path too long" }); process.exit(2); }
// Another keeper still holding this folder (its recorded pid alive with its recorded start time) keeps it.
if (existsSync(paths.record)) {
  try {
    const old = JSON.parse(readFileSync(paths.record, "utf8")) as KeeperRecord;
    if (!old.exit && old.pid !== process.pid && old.start && processStart(old.pid) === old.start) { log("keeper.refused", { why: "another keeper holds this folder", pid: old.pid }); process.exit(3); }
  } catch { /* unreadable: ours to replace */ }
}

const token = randomBytes(32).toString("base64url");
const record: KeeperRecord = {
  v: KEEPER_PROTOCOL, keeper: KEEPER_VERSION, token, pid: process.pid, pgid: Number(ps(process.pid, "pgid")) || process.pid, start: processStart(process.pid),
  socket: paths.socket, harness: null, exit: null,
};
function writeRecord(): void {
  const tmp = `${paths.record}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, paths.record);
}

// ---- The ring: unacknowledged lines, in memory and mirrored to out.jsonl ----------------------------------------------------

interface Line { seq: number; text: string; bytes: number; disk: number }
const ring: Line[] = [];
let head = 0;
let ringBytes = 0;
let nextSeq = 1;
let evictedThrough = 0;
/** The office has handled every line through this seq: a gap before it is no loss. */
let ackedThrough = 0;
let outFd = openSync(paths.out, "w", 0o600);
/** Bytes in out.jsonl, and those of them still in the ring (the rest is acknowledged or evicted, dropped at the next compaction). */
let fileBytes = 0;
let liveDisk = 0;

const firstSeq = () => ring[head]?.seq ?? nextSeq;
const at = (seq: number) => ring[head + seq - firstSeq()];

function dropOldest(): Line {
  const line = ring[head++]!;
  ringBytes -= line.bytes;
  liveDisk -= line.disk;
  if (head > 1024 && head * 2 > ring.length) { ring.splice(0, head); head = 0; }
  return line;
}

function compact(force = false): void {
  const dead = fileBytes - liveDisk;
  if (!force && (dead < MiB || dead * 2 < fileBytes)) return;
  const tmp = `${paths.out}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  for (let i = head; i < ring.length; i++) writeSync(fd, `${ring[i]!.seq} ${ring[i]!.text}\n`);
  closeSync(fd);
  renameSync(tmp, paths.out);
  closeSync(outFd);
  outFd = openSync(paths.out, "a", 0o600);
  fileBytes = liveDisk;
}

function keep(text: string): void {
  const seq = nextSeq++;
  const entry = `${seq} ${text}\n`;
  const line: Line = { seq, text, bytes: Buffer.byteLength(text), disk: Buffer.byteLength(entry) };
  writeSync(outFd, entry);
  fileBytes += line.disk;
  ring.push(line);
  ringBytes += line.bytes;
  liveDisk += line.disk;
  let evicted = false;
  while (ringBytes > maxBytes && ring.length - head > 1) { evictedThrough = dropOldest().seq; evicted = true; }
  if (evicted) {
    compact();
    if (client && client.sent < evictedThrough) { send(client.sock, { evicted: { through: evictedThrough } }); client.sent = evictedThrough; }
  }
  deliver();
}

function ack(seq: number): void {
  const through = Math.min(seq, nextSeq - 1);
  ackedThrough = Math.max(ackedThrough, through);
  while (ring.length > head && ring[head]!.seq <= through) dropOldest();
  compact();
}

// ---- The office's connection: one at a time; a newer one replaces it ------------------------------------------------------

interface Client { sock: Socket; sent: number; blocked: boolean }
let client: Client | null = null;

function send(sock: Socket, value: KeeperFrame): boolean {
  return sock.destroyed ? false : sock.write(frame(value));
}

function deliver(): void {
  if (!client || client.blocked) return;
  for (let seq = Math.max(client.sent + 1, firstSeq()); seq < nextSeq; seq++) {
    const line = at(seq)!;
    client.sent = seq;
    if (!send(client.sock, { seq, out: line.text })) { client.blocked = true; return; }
  }
}

function refuse(sock: Socket, error: string): void {
  log("keeper.refused", { why: error });
  if (!sock.destroyed) sock.end(frame({ error }));
  setTimeout(() => sock.destroy(), 200).unref();
}

function sameToken(given: unknown): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function validSpec(s: unknown): s is StartSpec {
  const o = s as StartSpec;
  return !!o && typeof o.command === "string" && !!o.command && Array.isArray(o.args) && o.args.every((a) => typeof a === "string")
    && typeof o.cwd === "string" && !!o.env && typeof o.env === "object" && Object.values(o.env).every((v) => typeof v === "string");
}

function take(sock: Socket, from: number): void {
  if (client && client.sock !== sock) client.sock.destroy();
  const asked = Math.max(1, Math.floor(from));
  const start = Math.min(Math.max(asked, firstSeq()), nextSeq);
  client = { sock, sent: start - 1, blocked: false };
  const evicted = evictedThrough >= Math.max(asked, ackedThrough + 1);
  log("keeper.attached", { from: start, evicted, next: nextSeq });
  send(sock, { hello: { keeper: KEEPER_VERSION, pid: process.pid, harnessPid: harness?.pid ?? null, from: start, evicted, evictedThrough, next: nextSeq } });
  deliver();
}

function onConnection(sock: Socket): void {
  let open = false;
  const opening = setTimeout(() => refuse(sock, "no opening frame"), 5_000);
  const lines = new LineSplitter((text) => {
    let value: Record<string, unknown>;
    try { value = JSON.parse(text) as Record<string, unknown>; } catch { return open ? undefined : refuse(sock, "not a frame"); }
    if (!value || typeof value !== "object") return open ? undefined : refuse(sock, "not a frame");
    if (!open) {
      clearTimeout(opening);
      if (value.v !== KEEPER_PROTOCOL) return refuse(sock, `protocol ${KEEPER_PROTOCOL} only`);
      if (!sameToken(value.token)) return refuse(sock, "wrong token");
      if (finished) return refuse(sock, "ended");
      if (value.start !== undefined) {
        if (harness || starting) return refuse(sock, "already started");
        if (!validSpec(value.start)) return refuse(sock, "a start needs command, args, cwd and env");
        open = true;
        lines.max = 64 * MiB;
        take(sock, 1);
        startHarness(value.start);
      } else if (value.attach && typeof value.attach === "object") {
        open = true;
        lines.max = 64 * MiB;
        take(sock, Number((value.attach as { from?: unknown }).from) || 1);
      } else refuse(sock, "the first frame starts or attaches");
      return;
    }
    if (client?.sock !== sock) return;
    if (typeof value.in === "string") {
      if (value.in.includes("\n")) return void send(sock, { error: "an `in` line cannot hold a newline" });
      if (!harness || stdinClosed) return void send(sock, { error: "no harness to write to" });
      if (!harness.stdin.write(`${value.in}\n`) && !sock.isPaused()) { sock.pause(); harness.stdin.once("drain", () => sock.resume()); }
    } else if (typeof value.ack === "number") ack(value.ack);
    else if (value.end && typeof value.end === "object") end(Number((value.end as { graceMs?: unknown }).graceMs), "end");
  }, { max: 64 * 1024, onTooLong: () => (open ? undefined : refuse(sock, "opening frame too long")) });
  sock.on("data", (chunk: Buffer) => lines.push(chunk));
  sock.on("drain", () => { if (client?.sock === sock) { client.blocked = false; deliver(); } });
  sock.on("close", () => { clearTimeout(opening); if (client?.sock === sock) { client = null; log("keeper.detached"); } });
  sock.on("error", () => {});
}

// ---- The harness ---------------------------------------------------------------------------------------------------------

let harness: ChildProcessWithoutNullStreams | null = null;
let starting = false;
let stdinClosed = false;
let stderrTail = "";
let finished = false;
let reason: ExitReport["reason"] = null;
const timers: NodeJS.Timeout[] = [];

function signalGroup(sig: NodeJS.Signals): void {
  const pgid = record.harness?.pgid;
  if (!pgid) return;
  try { process.kill(-pgid, sig); } catch { /* the group is gone */ }
}

function startHarness(spec: StartSpec): void {
  starting = true;
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  } catch (err) {
    return finish({ code: null, signal: null }, "spawn-failed", err instanceof Error ? err.message : String(err));
  }
  child.on("error", (err) => { if (!child.pid) finish({ code: null, signal: null }, "spawn-failed", err.message); });
  if (!child.pid) return;
  harness = child;
  record.harness = { pid: child.pid, pgid: child.pid, start: processStart(child.pid), command: spec.command };
  writeRecord();
  log("keeper.harness.started", { pid: child.pid });
  const out = new LineSplitter(keep, { max: 256 * MiB, onTooLong: () => log("keeper.line.dropped", { why: "longer than 256 MiB" }) });
  let outClosed = false;
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  child.stdout.on("close", () => { outClosed = true; });
  child.stderr.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    stderrTail = (stderrTail + text).slice(-8192);
    if (client) send(client.sock, { err: text });
  });
  child.stdin.on("error", () => { stdinClosed = true; });
  child.on("exit", (code, signal) => {
    log("keeper.harness.exited", { code, signal });
    // What the harness started and left behind goes with it.
    signalGroup("SIGTERM");
    let done = false;
    const close = () => { if (done) return; done = true; out.flush(); finish({ code, signal }, reason); };
    if (outClosed) return close();
    child.stdout.once("close", close);
    timers.push(setTimeout(() => { signalGroup("SIGKILL"); close(); }, Math.max(killAfter, 200)));
  });
}

function end(graceMs: number, why: "end" | "signal"): void {
  if (finished) return;
  if (!harness) return finish({ code: null, signal: null }, why);
  if (reason) return;
  reason = why;
  const grace = Number.isFinite(graceMs) ? Math.min(Math.max(graceMs, 0), 60_000) : 5_000;
  log("keeper.ending", { grace });
  stdinClosed = true;
  harness.stdin.end();
  timers.push(setTimeout(() => {
    signalGroup("SIGTERM");
    timers.push(setTimeout(() => signalGroup("SIGKILL"), killAfter));
  }, grace));
}

function finish(status: { code: number | null; signal: string | null }, why: ExitReport["reason"], note?: string): void {
  if (finished) return;
  finished = true;
  for (const t of timers) clearTimeout(t);
  const report: ExitReport = { ...status, at: new Date().toISOString(), reason: why, lastSeq: nextSeq - 1, stderrTail: (note ? `${stderrTail}${note}\n` : stderrTail).slice(-8192) };
  record.exit = report;
  // out.jsonl is left holding exactly the unacknowledged lines, for an office that reads it after the keeper is gone.
  try { compact(true); closeSync(outFd); } catch { /* closed */ }
  writeRecord();
  log("keeper.exit", { code: report.code, signal: report.signal, reason: why });
  server.close();
  rmSync(paths.socket, { force: true });
  const bye = client?.sock;
  client = null;
  if (bye && !bye.destroyed) bye.end(frame({ exit: report }), () => process.exit(0));
  setTimeout(() => process.exit(0), 1_000).unref();
  if (!bye || bye.destroyed) process.exit(0);
}

// ---- Start ---------------------------------------------------------------------------------------------------------------

rmSync(paths.socket, { force: true });
const server = createServer(onConnection);
server.on("error", (err) => { log("keeper.socket.failed", { error: err.message }); process.exit(2); });
server.listen(paths.socket, () => {
  chmodSync(paths.socket, 0o600);
  writeRecord();
  log("keeper.listening", { pid: process.pid });
});
timers.push(setTimeout(() => { if (!harness && !starting) finish({ code: null, signal: null }, "never-started"); }, startWithin));
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => end(5_000, "signal"));
process.on("SIGHUP", () => {});
