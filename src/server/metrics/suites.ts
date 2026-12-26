// The office's own full test suites, for two metrics (registry.ts `suites-per-landing`, `suite-overlap-h-per-day`): how many
// run per landed commit, and how long two or more run at once. Found while runs.ts reads a session on, so nothing is read
// twice. Of each suite only its start, end, checkout (the folder's name) and how the end is known are kept, never the
// command, and only for sessions of this repository, whose suites share one queue (scripts/lib/test-slot.ts). The suite
// `npm run land` runs on its clean copy is no session's call: it is taken from the queue's log alone.
//
// What counts is a call of `npm test` with no test file named, outside quotes and heredocs, in the background or longer
// than 20 seconds. Its times are the queue's own (its log, runs.jsonl) when a line of it falls inside the call, since a
// call that waits in line is not a suite running. Without one they are the call's, less the typecheck before it and the
// build after it at their average length, so suites from before the queue and after it are measured alike.
// Another suite typed in a terminal outside an agent's session is not seen.

import type { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { RunEvent } from "./measure.ts";

/** The project whose suites are kept: the one whose `npm test` takes the queue. */
export const SUITE_PROJECT = "ai-orchestrator";

/** How a suite's end is known: the queue's log, the call's result, its background notice, or not (a usual length assumed). */
export type SuiteEnd = "queue" | "result" | "notice" | "assumed";

export interface Suite { startedAt: number; endedAt: number; checkout: string; known: SuiteEnd }

/** A call that may be a full suite, from its start until its end is known; carried between passes, no command in it. */
export interface SuiteCall {
  at: number;
  checkout: string;
  background?: boolean;
  /** A typecheck runs before the suite in the same command, or a build or typecheck after it. */
  before?: boolean;
  after?: boolean;
  /** `test:changed`, a full suite only when it fell back to `npm test`: counted when the queue's log says it ran. */
  maybe?: boolean;
}

/** A call as it stands: `end` null while it runs. `none` when it turned out to be no suite. */
export interface SuiteStep { call: SuiteCall; end: number | null; known: SuiteEnd; none?: boolean }

const SUITE = /npm (?:run )?test\b(?!:)(?! *(?:-- )?test\/)/;
const CHANGED = /npm run test:changed\b(?!.*--list)/;
const LEAST_MS = 20_000;
/** A whole call whose end nothing tells (Sujin's review, 2026-12-21). */
const USUAL_MS = 260_000;
/** The checks beside a suite, average per call 2026-12-15..2026-12-21 (check-min-per-call: typecheck 0.84, build 1.77). */
const TYPECHECK_MS = 50_000;
const BUILD_MS = 106_000;
const FORGET_MS = 86_400_000;
/** How the name of a landing's clean copy begins (scripts/lib/land/checks.ts). */
const LANDING_COPY = "review-inbox-land-";
const landingCopy = (folder: string) => basename(folder).startsWith(LANDING_COPY);

/** A command without its heredocs and quoted text: a message that names `npm test` runs nothing. */
const bare = (command: string) => command.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\s*\2\b/g, "").replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'[^']*'/g, "''");

/** The suite call a command is, or null. */
export function suiteCall(command: string, at: number, folder: string | null, background: boolean): SuiteCall | null {
  if (!command.includes("test")) return null;
  const said = bare(command);
  const found = SUITE.exec(said) ?? CHANGED.exec(said);
  if (!found) return null;
  const into = /^\s*cd\s+(["']?)(\/[^"'\s;&]+)\1/.exec(command)?.[2] ?? folder;
  const rest = said.slice(found.index + found[0].length);
  return { at, checkout: into ? basename(into) : "", ...(background ? { background } : {}), ...(/typecheck|\btsc\b/.test(said.slice(0, found.index)) ? { before: true } : {}),
    ...(/npm run build|typecheck|\btsc\b/.test(rest) ? { after: true } : {}), ...(SUITE.test(said) ? {} : { maybe: true }) };
}

/** Follows a session's events: each step a suite call takes, `open` the calls whose end is still to come. */
export function suiteSteps(open: Record<string, SuiteCall>, event: RunEvent, folder: string | null): SuiteStep[] {
  if (event.type === "tool_start") {
    const call = suiteCall(event.command, event.at, event.cwd ?? folder, event.background);
    if (!call || open[event.id]) return [];
    for (const [id, old] of Object.entries(open)) if (event.at - old.at > FORGET_MS) delete open[id];
    open[event.id] = call;
    return [{ call, end: null, known: "assumed" }];
  }
  if (event.type !== "tool_end" && event.type !== "background_done") return [];
  const call = open[event.id];
  if (!call) return [];
  if (event.type === "tool_end") {
    // A call sent to the background, at its start or at the client's limit, returns at once; its notice is its end.
    if (call.background || /moved to the background|running in (?:the )?background/i.test(event.output.slice(0, 4000))) { call.background = true; return []; }
    // It never got its turn in the queue.
    const cut = event.output.includes("waiting in line, not hanging") && !event.output.includes("its turn after");
    delete open[event.id];
    return [{ call, end: event.at, known: "result", none: cut || event.at - call.at <= LEAST_MS }];
  }
  delete open[event.id];
  return [{ call, end: event.at, known: "notice" }];
}

/** The suite's part of a call whose times the queue does not know. */
export function suitePart(call: SuiteCall, end: number | null): { startedAt: number; endedAt: number } {
  const whole = (end ?? call.at + USUAL_MS) - call.at;
  const before = call.before ? TYPECHECK_MS : 0, after = call.after ? BUILD_MS : 0;
  // A short call kept its proportions: the checks beside the suite never take more than half of it.
  const share = Math.min(1, whole / 2 / Math.max(1, before + after));
  return { startedAt: Math.round(call.at + before * share), endedAt: Math.round(call.at + whole - after * share) };
}

interface QueueLine { folder: string; queuedAt: number; startedAt: number; endedAt: number }

/** Writes the suites a session's steps tell. `log` is the queue's own log, runs.jsonl; none where there is no queue. */
export class Suites {
  private readonly db: DatabaseSync;
  private readonly log: string | null;
  constructor(db: DatabaseSync, log: string | null) { this.db = db; this.log = log; }

  write(steps: readonly SuiteStep[]): void {
    if (!steps.length) return;
    const lines = steps.some((s) => s.end !== null) ? this.lines() : [];
    const drop = this.db.prepare("DELETE FROM test_suites WHERE started_at = ? AND checkout = ? AND known = 'assumed'");
    const put = this.db.prepare("INSERT OR REPLACE INTO test_suites (started_at, ended_at, checkout, known) VALUES (?, ?, ?, ?)");
    for (const { call, end, known, none } of steps) {
      drop.run(suitePart(call, null).startedAt, call.checkout);
      const line = end === null ? undefined : this.lineOf(call, end, lines);
      if (line) put.run(line.startedAt, line.endedAt, basename(line.folder), "queue");
      else if (!none && !call.maybe) { const part = suitePart(call, end); put.run(part.startedAt, part.endedAt, call.checkout, known); }
    }
  }

  /**
   * The suites the landing command ran, from the queue's log, since counting began. Each is kept once however often the log
   * is read: its key is the one a session's call of the same line would have.
   */
  landings(): void {
    const since = (this.db.prepare("SELECT MIN(started_at) AS at FROM test_suites").get() as { at: number | null }).at;
    if (since === null) return;
    const put = this.db.prepare("INSERT OR IGNORE INTO test_suites (started_at, ended_at, checkout, known) VALUES (?, ?, ?, 'queue')");
    for (const l of this.lines()) if (landingCopy(l.folder) && l.startedAt >= Number(since)) put.run(l.startedAt, l.endedAt, basename(l.folder));
  }

  /** The queue's line for a call: inside it, of its checkout, else of a copy that is no checkout and no landing's; each line for one call. */
  private lineOf(call: SuiteCall, end: number, lines: readonly QueueLine[]): QueueLine | undefined {
    const taken = this.db.prepare("SELECT 1 FROM test_suites WHERE started_at = ? AND checkout = ? AND known = 'queue'");
    const inside = lines.filter((l) => l.queuedAt >= call.at - 1000 && l.endedAt <= end + 1000 && !taken.get(l.startedAt, basename(l.folder)));
    return inside.find((l) => basename(l.folder) === call.checkout) ?? inside.find((l) => !landingCopy(l.folder) && !existsSync(join(l.folder, ".git")));
  }

  private lines(): QueueLine[] {
    let text: string;
    try { text = this.log ? readFileSync(this.log, "utf8") : ""; } catch { return []; }
    return text.split("\n").flatMap((line) => {
      try {
        const l = JSON.parse(line) as Record<string, string>;
        const read = { folder: String(l.folder), queuedAt: Date.parse(l.queuedAt!), startedAt: Date.parse(l.startedAt!), endedAt: Date.parse(l.endedAt!) };
        return read.queuedAt <= read.startedAt && read.startedAt <= read.endedAt ? [read] : [];
      } catch { return []; }
    });
  }
}

/** The suites overlapping [from, to), and when counting began: null until the first one, so an earlier window is unmeasured. */
export function readSuites(db: DatabaseSync, from: number, to: number): { since: number; suites: Suite[] } | null {
  const since = (db.prepare("SELECT MIN(started_at) AS at FROM test_suites").get() as { at: number | null }).at;
  if (since === null) return null;
  const rows = db.prepare("SELECT started_at, ended_at, checkout, known FROM test_suites WHERE started_at < ? AND ended_at > ? ORDER BY started_at").all(to, from) as Record<string, unknown>[];
  return { since: Number(since), suites: rows.map((r) => ({ startedAt: Number(r.started_at), endedAt: Number(r.ended_at), checkout: String(r.checkout), known: String(r.known) as SuiteEnd })) };
}

/** Milliseconds of [from, to) with two or more suites running. */
export function overlapMs(suites: readonly Suite[], from: number, to: number): number {
  const edges = suites.flatMap((s) => { const a = Math.max(from, s.startedAt), b = Math.min(to, s.endedAt); return b > a ? [[a, 1], [b, -1]] as const : []; })
    .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let running = 0, last = 0, total = 0;
  for (const [at, step] of edges) { if (running >= 2) total += at - last; running += step; last = at; }
  return total;
}
