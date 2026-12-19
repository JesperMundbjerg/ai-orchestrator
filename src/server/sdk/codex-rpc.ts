// JSON-RPC over a harness process's stdio, one JSON object per line, as `codex app-server` speaks it: requests and
// notifications both ways, and no "jsonrpc" field on any message (Codex's generated schema, 0.156.1). Written for the
// office. Our request ids carry a prefix of their own, so a later office on the same process (a reattach) never mistakes
// an answer to a former office's request for one of its own.

import { randomBytes } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { LineSplitter } from "../../keeper/protocol.ts";

export type RequestId = string | number;

export interface RpcErrorBody {
  code: number;
  message: string;
  data?: unknown;
}

/** The other side refused a request, or the line closed before it answered. */
export class RpcError extends Error {
  readonly code: number | null;
  readonly data: unknown;

  constructor(method: string, body: RpcErrorBody | null, why?: string) {
    super(body ? `${method}: ${body.message}` : `${method}: ${why ?? "no answer"}`);
    this.code = body?.code ?? null;
    this.data = body?.data;
  }
}

export interface RpcHandlers {
  notification(method: string, params: unknown): void;
  /** The other side asks: answer with `respond` or `refuse`, or it waits. */
  request(id: RequestId, method: string, params: unknown): void;
  /** A line that is not a message: kept out of everything else. */
  junk?(line: string): void;
}

/** Method not found: what the office answers to an ask it does not take. */
export const NOT_TAKEN = -32601;

interface Waiting {
  method: string;
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

export class RpcPeer {
  private readonly stdin: Writable;
  private readonly handlers: RpcHandlers;
  private readonly prefix = randomBytes(4).toString("hex");
  private next = 0;
  private readonly waiting = new Map<string, Waiting>();
  private closedWhy: string | null = null;

  constructor(stdin: Writable, stdout: Readable, handlers: RpcHandlers) {
    this.stdin = stdin;
    this.handlers = handlers;
    const lines = new LineSplitter((line) => this.take(line));
    stdout.on("data", (chunk: Buffer | string) => lines.push(chunk));
    stdout.on("end", () => lines.flush());
    // A write after the process went fails here rather than throwing where nobody catches it.
    stdin.on("error", (err: Error) => this.close(`its input failed: ${err.message}`));
  }

  request<T>(method: string, params: unknown): Promise<T> {
    if (this.closedWhy) return Promise.reject(new RpcError(method, null, this.closedWhy));
    const id = `${this.prefix}-${++this.next}`;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { method, resolve: resolve as (result: unknown) => void, reject });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  respond(id: RequestId, result: unknown): void {
    this.write({ id, result });
  }

  refuse(id: RequestId, error: RpcErrorBody): void {
    this.write({ id, error });
  }

  /** No more answers come: every request still waiting fails with `why`. */
  close(why: string): void {
    if (this.closedWhy) return;
    this.closedWhy = why;
    for (const [id, waiting] of this.waiting) {
      this.waiting.delete(id);
      waiting.reject(new RpcError(waiting.method, null, why));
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
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      this.handlers.junk?.(line);
      return;
    }
    const m = value as { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
    const id = typeof m.id === "string" || typeof m.id === "number" ? m.id : null;
    if (typeof m.method === "string") {
      if (id === null) this.handlers.notification(m.method, m.params);
      else this.handlers.request(id, m.method, m.params);
      return;
    }
    if (id === null) {
      this.handlers.junk?.(line);
      return;
    }
    // An answer to an id this peer never sent (a former office's, replayed by the keeper) is nobody's here.
    const waiting = this.waiting.get(String(id));
    if (!waiting) return;
    this.waiting.delete(String(id));
    if (m.error && typeof m.error === "object") waiting.reject(new RpcError(waiting.method, m.error as RpcErrorBody));
    else waiting.resolve(m.result);
  }
}
