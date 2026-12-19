// A scripted stand-in for `codex app-server`, for the Codex driver's contract suite: JSON-RPC lines in the shapes Codex's
// generated schema gives (codex-cli 0.156.1), no "jsonrpc" field, no process and no model. The server outlives a
// connection, as the real one does behind its keeper: a later office attaches to it, and the lines no office handled are
// replayed to it first. Everything the driver writes is kept, in order. FakeProcess serves scripted-pi.ts too.

import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { HarnessProcess, HarnessSpawn } from "../src/server/sdk/driver.ts";
import { LineSplitter } from "../src/keeper/protocol.ts";

export interface CodexScript {
  /** How initialize goes: answered (default), refused, or never answered. */
  init?: "ok" | "fail" | "hang";
  /** Threads the server has a rollout for: a resume of any other is refused, as Codex refuses one with no rollout. */
  threads?: string[];
  /** A turn, once started: by default it ends at once with one agent message. `held` leaves it running for the test. */
  turn?: "done" | "held";
  /** The server's interrupt request is never answered and the turn never ends. */
  interruptHangs?: boolean;
  /** The server keeps running after its input ends. */
  ignoresEndOfInput?: boolean;
  /** turn/steer is refused, as Codex refuses one whose expected turn already ended. */
  refusesSteer?: boolean;
}

export interface Sent {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

export class FakeProcess extends EventEmitter implements HarnessProcess {
  readonly stdout = new PassThrough();
  readonly stdin: Writable;
  killed: string | null = null;
  private exitedFlag = false;

  constructor(onLine: (line: string) => void, onEnd: () => void) {
    super();
    const lines = new LineSplitter(onLine);
    this.stdin = new Writable({
      write(chunk: Buffer | string, _encoding, done) {
        lines.push(chunk);
        done();
      },
      final(done) {
        lines.flush();
        onEnd();
        done();
      },
    });
  }

  kill(signal: NodeJS.Signals): boolean {
    this.killed = signal;
    this.exit(null, signal);
    return true;
  }

  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.exitedFlag) return;
    this.exitedFlag = true;
    this.stdout.end();
    setImmediate(() => this.emit("exit", code, signal));
  }

  get exited(): boolean {
    return this.exitedFlag;
  }
}

export class ScriptedAppServer {
  readonly script: CodexScript;
  /** Every message the driver wrote, in order, across attachments. */
  readonly sent: Sent[] = [];
  /** Every line the server wrote, in order. */
  readonly written: string[] = [];
  readonly spawns: { command: string; args: string[]; cwd?: string; env: Record<string, string | undefined> }[] = [];
  threadId: string | null = null;
  turnId: string | null = null;
  private proc: FakeProcess | null = null;
  private nextAsk = 0;
  private readonly asks = new Map<string | number, (answer: Sent) => void>();
  private turns = 0;

  constructor(script: CodexScript = {}) {
    this.script = script;
  }

  /** A fresh start: the app-server is spawned. */
  readonly spawn: HarnessSpawn = (options) => this.attach(options, []);

  /** A later office's attach (through the keeper): `replay` is written first, as the lines no office handled. */
  reattach(replay: readonly object[] | "unhandled"): HarnessSpawn {
    return (options) => this.attach(options, replay === "unhandled" ? this.written.map((l) => JSON.parse(l) as object) : replay);
  }

  get process(): FakeProcess {
    if (!this.proc) throw new Error("not spawned");
    return this.proc;
  }

  /** The requests the driver made, by method. */
  requests(method: string): Sent[] {
    return this.sent.filter((m) => m.method === method && m.id !== undefined);
  }

  /** The driver's answers to the server's own asks. */
  answers(): Sent[] {
    return this.sent.filter((m) => m.method === undefined);
  }

  notify(method: string, params: object): void {
    this.write({ method, params });
  }

  /** The server asks the driver; resolves with the driver's answer (result or error). */
  ask(method: string, params: object, id: string | number = this.nextAsk++): Promise<Sent> {
    return new Promise((resolve) => {
      this.asks.set(id, resolve);
      this.write({ id, method, params });
    });
  }

  /** Ends the running turn the way Codex does. */
  completeTurn(status: "completed" | "interrupted" | "failed" = "completed", error: object | null = null, turnId = this.turnId): void {
    if (!turnId) throw new Error("no turn runs");
    this.notify("item/completed", { threadId: this.threadId, turnId, item: { type: "agentMessage", id: `msg-${turnId}`, text: "done" } });
    this.notify("turn/completed", { threadId: this.threadId, turn: { id: turnId, status, error, items: [] } });
    this.notify("thread/status/changed", { threadId: this.threadId, status: { type: "idle" } });
    if (this.turnId === turnId) this.turnId = null;
  }

  /** The app-server's process ends on its own. */
  crash(code = 1): void {
    this.process.exit(code);
  }

  private attach(options: Parameters<HarnessSpawn>[0], replay: readonly object[]): HarnessProcess {
    this.spawns.push({ command: options.command, args: [...options.args], cwd: options.cwd, env: options.env });
    const proc = new FakeProcess((line) => this.received(line), () => {
      if (!this.script.ignoresEndOfInput) proc.exit(0);
    });
    this.proc = proc;
    for (const message of replay) proc.stdout.write(`${JSON.stringify(message)}\n`);
    return proc;
  }

  private write(message: object): void {
    const line = JSON.stringify(message);
    this.written.push(line);
    if (this.proc && !this.proc.exited) this.proc.stdout.write(`${line}\n`);
  }

  private reply(id: string | number | undefined, result: unknown): void {
    if (id !== undefined) this.write({ id, result });
  }

  private refuse(id: string | number | undefined, message: string): void {
    if (id !== undefined) this.write({ id, error: { code: -32600, message } });
  }

  private thread(id: string, active = false) {
    return {
      thread: { id, path: `/codex-home/sessions/rollout-${id}.jsonl`, status: active ? { type: "active", activeFlags: [] } : { type: "idle" }, turns: active && this.turnId ? [{ id: this.turnId, status: "inProgress", error: null, items: [] }] : [] },
      model: "gpt-5.5-codex", approvalPolicy: "on-request",
    };
  }

  private received(line: string): void {
    const m = JSON.parse(line) as Sent;
    this.sent.push(m);
    if (m.method === undefined) {
      const answer = m.id !== undefined ? this.asks.get(m.id) : undefined;
      if (m.id !== undefined) this.asks.delete(m.id);
      answer?.(m);
      return;
    }
    const p = m.params ?? {};
    switch (m.method) {
      case "initialize":
        if (this.script.init === "fail") return this.refuse(m.id, "not this client");
        if (this.script.init === "hang") return;
        return this.reply(m.id, { userAgent: "codex/0.156.1", codexHome: "/codex-home", platformFamily: "unix", platformOs: "macos" });
      case "thread/start":
        this.threadId = randomUUID();
        return this.reply(m.id, this.thread(this.threadId));
      case "thread/resume": {
        const id = String(p.threadId);
        const running = id === this.threadId;
        if (!running && !(this.script.threads ?? []).includes(id)) return this.refuse(m.id, `no rollout found for thread id ${id}`);
        this.threadId = id;
        return this.reply(m.id, this.thread(id, running && this.turnId !== null));
      }
      case "turn/start": {
        const turnId = `turn-${++this.turns}`;
        this.turnId = turnId;
        this.reply(m.id, { turn: { id: turnId, status: "inProgress", error: null, items: [] } });
        this.notify("thread/status/changed", { threadId: this.threadId, status: { type: "active", activeFlags: [] } });
        this.notify("turn/started", { threadId: this.threadId, turn: { id: turnId, status: "inProgress", error: null, items: [] } });
        this.notify("item/started", { threadId: this.threadId, turnId, item: { type: "userMessage", id: `u-${turnId}`, clientId: p.clientUserMessageId ?? null, content: p.input } });
        if (this.script.turn !== "held") this.completeTurn();
        return;
      }
      case "turn/steer":
        if (this.script.refusesSteer || p.expectedTurnId !== this.turnId) return this.refuse(m.id, "expected turn is not active");
        this.reply(m.id, { turnId: this.turnId });
        this.notify("item/started", { threadId: this.threadId, turnId: this.turnId, item: { type: "userMessage", id: `u-${randomUUID()}`, clientId: p.clientUserMessageId ?? null, content: p.input } });
        return;
      case "turn/interrupt":
        if (this.script.interruptHangs) return;
        this.reply(m.id, {});
        if (this.turnId === p.turnId) this.completeTurn("interrupted");
        return;
      default:
        if (m.id !== undefined) this.refuse(m.id, `unknown method ${m.method}`);
    }
  }
}

/** An approval request's params, as Codex sends them for a command. */
export const commandAsk = (s: ScriptedAppServer, itemId: string, command: string, extra: object = {}) => ({
  threadId: s.threadId, turnId: s.turnId, itemId, startedAtMs: 0, environmentId: null, reason: "needs the network", command, cwd: "/w", ...extra,
});
