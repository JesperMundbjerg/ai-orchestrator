// The keeper's wire: JSON frames, one per line, between the office and the keeper that holds one harness process's stdio
// (keeper.ts). Lines split on "\n" only: Node's readline also splits on U+2028/U+2029, which are legal inside JSON strings.
// Only node: imports here and in keeper.ts, so a running keeper never depends on the office's other modules.

export const KEEPER_PROTOCOL = 1;

/** The files a keeper keeps in its session folder (mode 0700). */
export const KEEPER_FILES = {
  socket: "keeper.sock",
  /** Who the keeper and its harness are (pids, process groups, OS start times), its token, and how it ended. Mode 0600. */
  record: "keeper.json",
  /** Every harness stdout line not yet acknowledged, as `<seq> <line>`: the ring on disk, still there after the keeper exits. */
  out: "out.jsonl",
} as const;

/** How the harness is started: the office builds the whole environment, and the keeper adds nothing to it. */
export interface StartSpec {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

/** The first frame of every connection. A wrong token or version is refused and closed; the session is untouched. */
export type OpenFrame =
  | { v: number; token: string; start: StartSpec }
  | { v: number; token: string; attach: { from: number } };

export type OfficeFrame =
  | { in: string } // one line for the harness's stdin, without its "\n"
  | { ack: number } // every line through this seq is handled: the keeper may drop them
  | { end: { graceMs: number } }; // close stdin; after the grace, end the harness's process group; then exit

export interface Hello {
  keeper: string;
  pid: number;
  harnessPid: number | null;
  /** The first seq this connection is sent. */
  from: number;
  /**
   * Lines this connection asked for were dropped because the ring was full: some in [asked from, evictedThrough] that no
   * office acknowledged. Lines an office read and then acknowledged are no gap, even if the ring dropped them first.
   */
  evicted: boolean;
  evictedThrough: number;
  /** The seq the next new line gets. */
  next: number;
}

export interface ExitReport {
  code: number | null;
  signal: string | null;
  at: string;
  /** Why the keeper ended it: asked to (`end`), signalled, or the harness never started. Null when the harness exited by itself. */
  reason: "end" | "signal" | "never-started" | "spawn-failed" | null;
  lastSeq: number;
  stderrTail: string;
}

export type KeeperFrame =
  | { hello: Hello }
  | { seq: number; out: string }
  | { evicted: { through: number } }
  | { err: string } // the harness's stderr, unnumbered
  | { exit: ExitReport }
  | { error: string }; // a refused frame or connection

/** What `keeper.json` holds. */
export interface KeeperRecord {
  v: number;
  keeper: string;
  token: string;
  pid: number;
  pgid: number;
  /** The OS's start time for the process (`ps -o lstart`), so clean-up can tell it from a later process with the same pid. */
  start: string | null;
  socket: string;
  harness: { pid: number; pgid: number; start: string | null; command: string } | null;
  exit: ExitReport | null;
}

/** Splits a byte stream into lines on "\n" (0x0A) only, decoding each whole line as UTF-8, so a character split across chunks survives. */
export class LineSplitter {
  private parts: Buffer[] = [];
  private size = 0;
  private onLine: (line: string) => void;
  /** The longest unfinished line kept before it is dropped (and `onTooLong` called). */
  max: number;
  private onTooLong: () => void;

  constructor(onLine: (line: string) => void, opts: { max?: number; onTooLong?: () => void } = {}) {
    this.onLine = onLine;
    this.max = opts.max ?? Infinity;
    this.onTooLong = opts.onTooLong ?? (() => {});
  }

  push(chunk: Buffer | string): void {
    let buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    for (let i = buf.indexOf(0x0a); i >= 0; i = buf.indexOf(0x0a)) {
      this.parts.push(buf.subarray(0, i));
      const line = Buffer.concat(this.parts).toString("utf8");
      this.parts = [];
      this.size = 0;
      buf = buf.subarray(i + 1);
      this.onLine(line);
    }
    if (!buf.length) return;
    this.parts.push(buf);
    this.size += buf.length;
    if (this.size > this.max) { this.parts = []; this.size = 0; this.onTooLong(); }
  }

  /** What is left without a final "\n", as a last line (the harness exited mid-line). */
  flush(): void {
    if (!this.size) return;
    const line = Buffer.concat(this.parts).toString("utf8");
    this.parts = [];
    this.size = 0;
    this.onLine(line);
  }
}

export function frame(value: KeeperFrame | OpenFrame | OfficeFrame): string {
  return `${JSON.stringify(value)}\n`;
}
