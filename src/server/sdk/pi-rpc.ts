// Pi's RPC mode over a harness process's stdio (`pi --mode rpc`, 0.86.0, its docs/rpc.md and modes/rpc/rpc-types.d.ts):
// one JSON object per line, split on LF only (Pi's doc: Node's readline also splits on U+2028/U+2029, which are legal
// inside JSON strings). The office sends commands (`{ id, type, ... }`) and answers Pi's dialogs
// (`extension_ui_response`); Pi sends a `response` per command, its events, and `extension_ui_request`s. Written for the
// office. Command ids carry a prefix of their own, so a later office on the same process (a reattach) never mistakes a
// response to a former office's command for one of its own.

import { randomBytes } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { LineSplitter } from "../../keeper/protocol.ts";

/** Pi refused a command, or the line closed before it answered. */
export class PiCommandError extends Error {
  readonly command: string;
  /** Pi's own words, as it refused. */
  readonly why: string;

  constructor(command: string, why: string) {
    super(`${command}: ${why}`);
    this.command = command;
    this.why = why;
  }
}

export interface PiHandlers {
  /** Anything Pi says that is not a response or a dialog: its agent, turn, message, tool and queue events. */
  event(event: { type: string } & Record<string, unknown>): void;
  /** An extension asks the person (`select`, `confirm`, `input`, `editor`) or tells them something (`notify`, ...). */
  dialog(request: { id: string; method: string } & Record<string, unknown>): void;
  /** A line that is not a message, or a response to no command of ours (a parse error Pi reports without an id). */
  junk?(line: string): void;
}

interface Waiting {
  command: string;
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
}

export class PiPeer {
  private readonly stdin: Writable;
  private readonly handlers: PiHandlers;
  private readonly prefix = randomBytes(4).toString("hex");
  private next = 0;
  private readonly waiting = new Map<string, Waiting>();
  private closedWhy: string | null = null;

  constructor(stdin: Writable, stdout: Readable, handlers: PiHandlers) {
    this.stdin = stdin;
    this.handlers = handlers;
    const lines = new LineSplitter((line) => this.take(line));
    stdout.on("data", (chunk: Buffer | string) => lines.push(chunk));
    stdout.on("end", () => lines.flush());
    stdin.on("error", (err: Error) => this.close(`its input failed: ${err.message}`));
  }

  /** Sends a command; resolves with its response's data once Pi takes it. */
  send<T = unknown>(type: string, fields: Record<string, unknown> = {}): Promise<T> {
    if (this.closedWhy) return Promise.reject(new PiCommandError(type, this.closedWhy));
    const id = `${this.prefix}-${++this.next}`;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { command: type, resolve: resolve as (data: unknown) => void, reject });
      this.write({ ...fields, id, type });
    });
  }

  /** Answers a dialog: the chosen value, a confirmation, or a cancellation. */
  answer(id: string, answer: { value: string } | { confirmed: boolean } | { cancelled: true }): void {
    this.write({ type: "extension_ui_response", id, ...answer });
  }

  /** No more responses come: every command still waiting fails with `why`. */
  close(why: string): void {
    if (this.closedWhy) return;
    this.closedWhy = why;
    for (const [id, waiting] of this.waiting) {
      this.waiting.delete(id);
      waiting.reject(new PiCommandError(waiting.command, why));
    }
  }

  private write(message: object): void {
    if (this.closedWhy || !this.stdin.writable) return;
    this.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private take(line: string): void {
    if (!line.trim()) return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      this.handlers.junk?.(line);
      return;
    }
    if (!value || typeof value !== "object" || Array.isArray(value) || typeof (value as { type?: unknown }).type !== "string") {
      this.handlers.junk?.(line);
      return;
    }
    const m = value as { type: string; id?: unknown; method?: unknown; success?: unknown; error?: unknown; data?: unknown };
    if (m.type === "response") {
      // A response to an id this peer never sent (a former office's, replayed by the keeper) is nobody's here.
      const waiting = typeof m.id === "string" ? this.waiting.get(m.id) : undefined;
      if (!waiting) {
        if (m.success === false) this.handlers.junk?.(line);
        return;
      }
      this.waiting.delete(m.id as string);
      if (m.success === true) waiting.resolve(m.data);
      else waiting.reject(new PiCommandError(waiting.command, typeof m.error === "string" ? m.error : "refused"));
      return;
    }
    if (m.type === "extension_ui_request") {
      if (typeof m.id === "string" && typeof m.method === "string") this.handlers.dialog(m as { id: string; method: string });
      else this.handlers.junk?.(line);
      return;
    }
    this.handlers.event(m as { type: string } & Record<string, unknown>);
  }
}
