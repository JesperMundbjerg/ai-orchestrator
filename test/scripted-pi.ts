// A scripted stand-in for `pi --mode rpc`, for the Pi driver's contract suite: JSON lines in the shapes Pi 0.86.0's RPC
// mode gives (its docs/rpc.md and modes/rpc/rpc-types.d.ts), no process and no model. Pi outlives a connection, as the
// real one does behind its keeper: a later office attaches to it, and the lines no office handled are replayed to it
// first. Everything the driver writes is kept, in order.

import { randomUUID } from "node:crypto";
import type { HarnessSpawn } from "../src/server/sdk/driver.ts";
import { FakeProcess } from "./scripted-codex.ts";

export interface PiScript {
  /** How get_state goes: answered (default), refused, or never answered. */
  state?: "ok" | "fail" | "hang";
  /** Session files Pi has: `--session` with any other makes it exit, as Pi does with no such session. */
  sessions?: string[];
  /** A run, once a prompt starts it: by default it ends at once with one answer. `held` leaves it going for the test. */
  run?: "done" | "held";
  /** Pi's abort never answers and the run never stops. */
  abortHangs?: boolean;
  /** Pi keeps running after its input ends. */
  ignoresEndOfInput?: boolean;
  /** Pi refuses a prompt with these words before it takes it in (its own check of the sign-in, say), as its RPC answers one. */
  refusePrompt?: string;
  /**
   * An extension's `input` handler takes the prompt (`handled`): Pi answers the prompt, starts no run and records nothing,
   * and the extension writes these lines (its notify, say). Null leaves the prompt to Pi.
   */
  handles?: (message: string) => object[] | null;
}

export interface Sent {
  id?: string;
  type: string;
  [field: string]: unknown;
}

export class ScriptedPi {
  readonly script: PiScript;
  /** Every message the driver wrote, in order, across attachments. */
  readonly sent: Sent[] = [];
  /** Every line Pi wrote, in order. */
  readonly written: string[] = [];
  readonly spawns: { command: string; args: string[]; cwd?: string; env: Record<string, string | undefined> }[] = [];
  readonly sessionId = randomUUID();
  sessionFile = `/person/.pi/agent/sessions/--w--/${this.sessionId}.jsonl`;
  streaming = false;
  /** Steers Pi holds until the run's next turn boundary. */
  readonly steers: string[] = [];
  private proc: FakeProcess | null = null;
  private readonly dialogs = new Map<string, (answer: Sent) => void>();

  constructor(script: PiScript = {}) {
    this.script = script;
  }

  /** A fresh start: Pi is spawned with the driver's args. */
  readonly spawn: HarnessSpawn = (options) => {
    const at = options.args.indexOf("--session");
    if (at >= 0) {
      const file = options.args[at + 1]!;
      const known = (this.script.sessions ?? []).includes(file);
      const proc = this.attach(options, [], !known);
      if (!known) setImmediate(() => proc.exit(1));
      else this.sessionFile = file;
      return proc;
    }
    return this.attach(options, []);
  };

  /** A later office's attach (through the keeper): `replay` is written first, as the lines no office handled. */
  reattach(replay: readonly object[] | "unhandled"): HarnessSpawn {
    return (options) => this.attach(options, replay === "unhandled" ? this.written.map((l) => JSON.parse(l) as object) : replay);
  }

  get process(): FakeProcess {
    if (!this.proc) throw new Error("not spawned");
    return this.proc;
  }

  /** The commands the driver sent, by type. */
  commands(type: string): Sent[] {
    return this.sent.filter((m) => m.type === type);
  }

  /** Pi says something: an event, as it streams them. */
  emit(event: object): void {
    this.write(event);
  }

  /** An extension asks; resolves with the driver's answer. */
  dialog(method: string, fields: object, id: string = randomUUID()): Promise<Sent> {
    return new Promise((resolve) => {
      this.dialogs.set(id, resolve);
      this.write({ type: "extension_ui_request", id, method, ...fields });
    });
  }

  /** The run reaches a turn boundary: the steers Pi holds are taken in, each as a user message. */
  boundary(): void {
    for (const message of this.steers.splice(0)) this.userMessage(message);
  }

  /** The run ends: as Pi ends one, or on an error its provider returned. */
  finish(error: string | null = null): void {
    this.boundary();
    const answer = error
      ? { role: "assistant", content: [], stopReason: "error", errorMessage: error }
      : { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" };
    this.write({ type: "message_end", message: answer });
    this.write({ type: "turn_end", message: answer, toolResults: [] });
    this.write({ type: "agent_end", messages: [answer], willRetry: false });
    this.streaming = false;
    this.write({ type: "agent_settled" });
  }

  toolStart(toolCallId: string): void {
    this.write({ type: "tool_execution_start", toolCallId, toolName: "bash", args: { command: "sleep 1" } });
  }

  toolEnd(toolCallId: string): void {
    this.write({ type: "tool_execution_end", toolCallId, toolName: "bash", result: { content: [] }, isError: false });
  }

  /** Pi's process ends on its own. */
  crash(code = 1): void {
    this.process.exit(code);
  }

  /** `doomed`: Pi exits before it reads anything (no such session). */
  private attach(options: Parameters<HarnessSpawn>[0], replay: readonly object[], doomed = false): FakeProcess {
    this.spawns.push({ command: options.command, args: [...options.args], cwd: options.cwd, env: options.env });
    const proc = new FakeProcess((line) => (doomed ? undefined : this.received(line)), () => {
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

  private respond(m: Sent, data?: unknown): void {
    this.write({ id: m.id, type: "response", command: m.type, success: true, ...(data === undefined ? {} : { data }) });
  }

  private refuse(m: Sent, error: string): void {
    this.write({ id: m.id, type: "response", command: m.type, success: false, error });
  }

  private userMessage(text: string): void {
    const message = { role: "user", content: [{ type: "text", text }], timestamp: 0 };
    this.write({ type: "message_start", message });
    this.write({ type: "message_end", message });
  }

  private received(line: string): void {
    const m = JSON.parse(line) as Sent;
    this.sent.push(m);
    if (m.type === "extension_ui_response") {
      const answer = this.dialogs.get(String(m.id));
      this.dialogs.delete(String(m.id));
      answer?.(m);
      return;
    }
    switch (m.type) {
      case "get_state":
        if (this.script.state === "fail") return this.refuse(m, "not now");
        if (this.script.state === "hang") return;
        return this.respond(m, {
          model: { id: "gpt-6-luna", provider: "openai-codex" }, thinkingLevel: "high", isStreaming: this.streaming, isCompacting: false,
          steeringMode: "one-at-a-time", followUpMode: "one-at-a-time", sessionFile: this.sessionFile, sessionId: this.sessionId,
          autoCompactionEnabled: true, messageCount: 0, pendingMessageCount: this.steers.length,
        });
      case "prompt": {
        const message = String(m.message);
        if (this.script.refusePrompt) return this.refuse(m, this.script.refusePrompt);
        const handled = this.script.handles?.(message);
        if (handled) {
          for (const line of handled) this.write(line);
          return this.respond(m);
        }
        if (this.streaming) {
          if (m.streamingBehavior !== "steer" && m.streamingBehavior !== "followUp") return this.refuse(m, "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.");
          this.steers.push(message);
          return this.respond(m);
        }
        this.respond(m);
        this.streaming = true;
        this.write({ type: "agent_start" });
        this.write({ type: "turn_start" });
        this.userMessage(message);
        if (this.script.run !== "held") this.finish();
        return;
      }
      case "clear_queue":
        // Pi's queue, emptied: steers and follow-ups alike (this stand-in keeps one queue).
        return this.respond(m, { steering: this.steers.splice(0), followUp: [] });
      case "abort":
        // An abort leaves the queue as it is: Pi serves it only with the next prompt.
        if (this.script.abortHangs) return;
        if (this.streaming) {
          const answer = { role: "assistant", content: [], stopReason: "aborted" };
          this.write({ type: "message_end", message: answer });
          this.write({ type: "agent_end", messages: [answer], willRetry: false });
          this.streaming = false;
          this.write({ type: "agent_settled" });
        }
        return this.respond(m);
      default:
        return this.refuse(m, `Unknown command: ${m.type}`);
    }
  }
}
