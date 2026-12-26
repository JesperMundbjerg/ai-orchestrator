/**
 * The service says why something changed (`event: changed`, `data: {"reason": …}`). Views listen on
 * a channel: a counter that moves only when a reason it shows data for arrives, so a usage meter
 * moving does not refetch the inbox and a browser warning does not refetch the office.
 * A reason not named here moves every channel but `machine`, `conversation` and `mini`, so a new reason is never missed.
 */
export interface Ticks {
  /** The inbox state, item details, auto-approve, lanes, crew tree and pipelines. */
  inbox: number;
  /** The office (`/api/world`), which also carries the usage meters. */
  world: number;
  /** The headless-browser warning (`/api/machine`). */
  machine: number;
  /** An open conversation view: a session the office runs said or did something. */
  conversation: number;
  /** The office's own small window: turned on or off, or clicked. */
  mini: number;
}

export type Channel = keyof Ticks;

const ONLY: Record<string, Channel[]> = { machine: ["machine"], usage: ["world"], conversation: ["conversation"], "mini-window": ["mini"] };
const OTHERS: Channel[] = ["inbox", "world"];

/** Reasons that arrived together, or null for everything (the first connect and every reconnect). */
export function advance(ticks: Ticks, reasons: ReadonlySet<string> | null): Ticks {
  const moved = new Set<Channel>(reasons ? [...reasons].flatMap((r) => ONLY[r] ?? OTHERS) : ["inbox", "world", "machine", "conversation", "mini"]);
  if (!moved.size) return ticks;
  const next = { ...ticks };
  for (const c of moved) next[c]++;
  return next;
}

/** The reason in one `changed` event's data; null when it cannot be read, which counts as everything. */
export function reasonOf(data: unknown): string | null {
  if (typeof data !== "string") return null;
  try {
    const reason = (JSON.parse(data) as { reason?: unknown }).reason;
    return typeof reason === "string" ? reason : null;
  } catch {
    return null;
  }
}

/**
 * Gathers the reasons of a burst and hands them on at most once per window: the first event opens
 * the window, and what arrives inside it goes out together when it closes. `flush(null)` means
 * everything, and a pending window carries it.
 */
export class Coalescer {
  private pending: Set<string> | null | undefined;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly flush: (reasons: ReadonlySet<string> | null) => void;
  private readonly windowMs: number;

  constructor(flush: (reasons: ReadonlySet<string> | null) => void, windowMs = 100) {
    this.flush = flush;
    this.windowMs = windowMs;
  }

  add(reason: string | null): void {
    if (reason === null) this.pending = null;
    else if (this.pending !== null) (this.pending ??= new Set()).add(reason);
    this.timer ??= setTimeout(() => this.now(), this.windowMs);
  }

  /** Hands on what is pending at once. */
  now(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const reasons = this.pending;
    this.pending = undefined;
    if (reasons !== undefined) this.flush(reasons);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = undefined;
  }
}
