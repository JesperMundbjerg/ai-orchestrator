// The office's side of a keeper (src/keeper/): starting one for a session folder, and one connection to it that the Agent
// SDK uses as its client process (its `spawnClaudeCodeProcess` hook). Through it a session outlives the office: the SDK
// writes claude's stdin and reads its stdout over the keeper's socket, and a later office attaches to the same claude.
// The process-object shape the SDK takes is adapted from infinitary src/core/claude/claudeClientProcess.ts
// (claudeClientSpawn): see THIRD_PARTY_NOTICES.md.

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { type ExitReport, frame, type Hello, KEEPER_FILES, KEEPER_PROTOCOL, type KeeperFrame, type KeeperRecord, LineSplitter, type StartSpec } from "../../keeper/protocol.ts";
import { PI_SETTLED } from "./pi-driver.ts";

export const KEEPER_SCRIPT = fileURLToPath(new URL("../../keeper/keeper.ts", import.meta.url));

export function readKeeperRecord(folder: string): KeeperRecord | null {
  try {
    return JSON.parse(readFileSync(join(folder, KEEPER_FILES.record), "utf8")) as KeeperRecord;
  } catch {
    return null;
  }
}

/** How long a new keeper has to listen. A Mac under heavy load takes many seconds to start a process. */
const LISTEN_MS = 20_000;
/** Between two looks at most this much counts as waiting: any more, and the office itself stood still. */
const LOOK_COUNTS_MS = 500;

/**
 * Starts a keeper for a session folder, detached from the office (its own process group, its output to `keeper.log`), and
 * resolves with its record once it listens. It waits for a start frame; one that never comes ends it on its own.
 * Time in which the office stood still is not the keeper's, and the last thing before giving up is always a look: a
 * keeper that listens is never stopped for being late. One that does not listen in time is stopped, and that is said.
 */
export async function launchKeeper(folder: string, opts: { args?: readonly string[]; waitMs?: number; script?: string } = {}): Promise<KeeperRecord> {
  const log = openSync(join(folder, "keeper.log"), "a", 0o600);
  const child = spawn(process.execPath, [opts.script ?? KEEPER_SCRIPT, "--dir", folder, ...(opts.args ?? [])], {
    detached: true,
    stdio: ["ignore", log, log],
    // The keeper passes the harness exactly the environment it is given; for itself it needs only a path to `ps`.
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
  });
  closeSync(log);
  child.unref();
  let exited: number | null | undefined;
  child.once("exit", (code) => (exited = code));
  const waitMs = opts.waitMs ?? LISTEN_MS;
  let waited = 0;
  for (;;) {
    const record = readKeeperRecord(folder);
    if (record && record.pid === child.pid && existsSync(record.socket)) return record;
    if (exited !== undefined || waited >= waitMs) break;
    const slept = performance.now();
    await new Promise((resolve) => setTimeout(resolve, 10));
    waited += Math.min(performance.now() - slept, LOOK_COUNTS_MS);
  }
  if (exited === undefined && child.pid) process.kill(child.pid, "SIGTERM");
  let tail = "";
  try {
    tail = readFileSync(join(folder, "keeper.log"), "utf8").slice(-400);
  } catch {
    // No log: nothing to add.
  }
  throw new Error(`the keeper did not start${exited !== undefined ? ` (exit ${exited})` : ""}${tail ? `: ${tail.trim()}` : ""}`);
}

export interface LinkEvents {
  hello?: (hello: Hello) => void;
  /** Lines the keeper dropped unacknowledged: what they said is in claude's transcript, not here. */
  gap?: (through: number) => void;
  err?: (text: string) => void;
  exit?: (report: ExitReport) => void;
}

/**
 * One connection to a keeper, made when the SDK spawns its client: `start` has the keeper start claude with the SDK's
 * command, arguments and environment; `attach` joins the claude it already runs, from the first line not acknowledged.
 */
export class KeeperLink {
  private sock: Socket | null = null;
  private readonly record: KeeperRecord;
  private readonly open: "start" | "attach";
  private readonly events: LinkEvents;
  private readonly graceMs: number;
  /** The seq of each line that can end a turn (a state change, a result), by its uuid, until it is acknowledged. */
  private readonly seqOf = new Map<string, number>();
  /** Pi's `agent_settled` lines not yet handled, oldest first: they carry no id, and the driver reads them in this order. */
  private readonly settled: number[] = [];
  private lastSeq = 0;
  private acked = 0;
  private detached = false;
  private ended = false;
  /** Writes waiting for the socket to drain (or close). */
  private drains: (() => void)[] = [];
  /** How the keeper reported the end, once it has. */
  report: ExitReport | null = null;
  hello: Hello | null = null;

  constructor(record: KeeperRecord, open: "start" | "attach", events: LinkEvents = {}, opts: { graceMs?: number } = {}) {
    this.record = record;
    this.open = open;
    this.events = events;
    this.graceMs = opts.graceMs ?? 5000;
  }

  /** The SDK's spawn hook. */
  readonly spawn = (options: SpawnOptions): SpawnedProcess => {
    if (this.sock) throw new Error("this keeper link already has a client");
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(options.env)) if (typeof value === "string") env[key] = value;
    const start: StartSpec = { command: options.command, args: [...options.args], cwd: options.cwd ?? process.cwd(), env };
    const process_ = new KeeperProcess(this);
    const sock = connect(this.record.socket);
    this.sock = sock;
    // An attach asks from the first line: the keeper starts at the first one no office acknowledged, and says if it dropped some.
    const opening = this.open === "start" ? { v: KEEPER_PROTOCOL, token: this.record.token, start } : { v: KEEPER_PROTOCOL, token: this.record.token, attach: { from: 1 } };
    sock.write(frame(opening));
    const lines = new LineSplitter((text) => this.onFrame(text, process_));
    sock.on("data", (chunk: Buffer) => lines.push(chunk));
    sock.on("error", (err) => process_.fail(err));
    sock.on("drain", () => this.drained());
    sock.on("close", () => {
      this.drained();
      process_.closed(this.report, this.detached);
    });
    options.signal.addEventListener("abort", () => this.end(0), { once: true });
    return process_;
  };

  /** Every line through the one that carried this message is handled: the keeper may drop them. Pi's settled runs, in order. */
  ackFor(uuid: string): void {
    const seq = uuid === PI_SETTLED ? this.settled.shift() : this.seqOf.get(uuid);
    if (seq !== undefined) this.ack(seq);
  }

  ack(seq: number): void {
    if (seq <= this.acked || !this.sock || this.sock.destroyed) return;
    this.acked = seq;
    for (const [uuid, s] of this.seqOf) if (s <= seq) this.seqOf.delete(uuid);
    this.sock.write(frame({ ack: seq }));
  }

  /** Claude's input ends; the keeper ends its process group after the grace if it has not exited, then exits itself. */
  end(graceMs = this.graceMs): void {
    if (this.ended || this.detached || !this.sock || this.sock.destroyed) return;
    this.ended = true;
    this.sock.write(frame({ end: { graceMs } }));
  }

  /** The office goes away and claude stays: the connection closes, nothing is sent to the keeper. */
  detach(): void {
    if (this.detached) return;
    this.detached = true;
    this.sock?.destroy();
  }

  /** One line for claude's stdin. False: wait for `whenDrained` before writing more. */
  write(line: string): boolean {
    if (!this.sock || this.sock.destroyed || this.ended) return true;
    return this.sock.write(frame({ in: line }));
  }

  whenDrained(done: () => void): void {
    if (!this.sock || this.sock.destroyed) return done();
    this.drains.push(done);
  }

  private drained(): void {
    const drains = this.drains;
    this.drains = [];
    for (const done of drains) done();
  }

  private onFrame(text: string, process_: KeeperProcess): void {
    let value: KeeperFrame;
    try {
      value = JSON.parse(text) as KeeperFrame;
    } catch {
      return;
    }
    if ("seq" in value) {
      this.lastSeq = value.seq;
      if (this.open === "attach" && value.seq < (this.hello?.next ?? 0) && hookQuestion(value.out)) return;
      const uuid = turnEnd(value.out);
      if (uuid === PI_SETTLED) this.settled.push(value.seq);
      else if (uuid) this.seqOf.set(uuid, value.seq);
      process_.out(value.out);
    } else if ("hello" in value) {
      this.hello = value.hello;
      this.events.hello?.(value.hello);
      if (value.hello.evicted) this.events.gap?.(value.hello.evictedThrough);
    } else if ("evicted" in value) this.events.gap?.(value.evicted.through);
    else if ("err" in value) this.events.err?.(value.err);
    else if ("exit" in value) {
      this.report = value.exit;
      this.events.exit?.(value.exit);
    } else if ("error" in value) process_.fail(new Error(`keeper: ${value.error}`));
  }

  get seq(): number {
    return this.lastSeq;
  }
}

/**
 * Claude asking the office to run a hook. One asked before this office joined is never handed to it: an office before it
 * answered, or it is still open and claude settles it itself at the `initialize` the attach opens with (a call refused with
 * a retry notice, a prompt not submitted), whatever is answered. Handed on, the project's hooks ran again for each such call.
 * Nothing is written to claude for it, so leaving it out allows nothing; what claude asks after the attach comes as ever.
 */
function hookQuestion(line: string): boolean {
  if (!line.includes('"hook_callback"')) return false;
  try {
    const m = JSON.parse(line) as { type?: unknown; request?: { subtype?: unknown } };
    return m.type === "control_request" && m.request?.subtype === "hook_callback";
  } catch {
    return false;
  }
}

/**
 * The key of a line that can end a turn: claude's session state change or result, by its uuid; Pi's settled run, which has
 * no id (`PI_SETTLED`, taken in order).
 */
function turnEnd(line: string): string | null {
  if (line.includes('"agent_settled"')) {
    try {
      return (JSON.parse(line) as { type?: unknown }).type === "agent_settled" ? PI_SETTLED : null;
    } catch {
      return null;
    }
  }
  if (!line.includes('"session_state_changed"') && !line.includes('"result"')) return null;
  try {
    const message = JSON.parse(line) as { type?: unknown; subtype?: unknown; uuid?: unknown };
    const ends = message.type === "result" || (message.type === "system" && message.subtype === "session_state_changed");
    return ends && typeof message.uuid === "string" ? message.uuid : null;
  } catch {
    return null;
  }
}

/** What the SDK sees as its client process: stdin and stdout over the keeper's socket, exit when the keeper reports it. */
class KeeperProcess extends EventEmitter implements SpawnedProcess {
  readonly stdout = new PassThrough();
  readonly stdin: Writable;
  private exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  private killedFlag = false;
  private readonly link: KeeperLink;

  constructor(link: KeeperLink) {
    super();
    this.link = link;
    let flowing = true;
    const lines = new LineSplitter((line) => {
      flowing = link.write(line) && flowing;
    });
    this.stdin = new Writable({
      write(chunk: Buffer | string, _encoding, done) {
        flowing = true;
        lines.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        if (flowing) done();
        else link.whenDrained(() => done());
      },
      final(done) {
        lines.flush();
        link.end();
        done();
      },
    });
  }

  get killed(): boolean {
    return this.killedFlag;
  }

  get exitCode(): number | null {
    return this.exit?.code ?? null;
  }

  get signalCode(): NodeJS.Signals | null {
    return this.exit?.signal ?? null;
  }

  /**
   * The SDK stops its client: through the keeper, which ends claude's process group. A tick later, because the SDK also
   * kills every client it tracks as the office's process exits, and a session must outlive that: no later tick runs
   * then, so only a deliberate close (a wedged turn, an end past its grace) ends claude.
   */
  kill(_signal: NodeJS.Signals): boolean {
    this.killedFlag = true;
    setImmediate(() => this.link.end(0));
    return true;
  }

  out(line: string): void {
    this.stdout.write(`${line}\n`);
  }

  fail(err: Error): void {
    if (this.listenerCount("error") > 0) this.emit("error", err);
  }

  /** The socket closed: claude exited (the keeper said how), the office detached, or the keeper itself went. */
  closed(report: ExitReport | null, detached: boolean): void {
    if (this.exit) return;
    const signal = (report?.signal ?? (report || detached ? null : "SIGKILL")) as NodeJS.Signals | null;
    this.exit = { code: report ? report.code : detached ? 0 : null, signal };
    this.stdout.end();
    this.emit("exit", this.exit.code, this.exit.signal);
  }
}
