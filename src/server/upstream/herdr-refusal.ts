// herdr's refusals, told apart by the office. herdr 0.9.1 sends a code beside each message
// (test/fixtures/upstream/herdr-0.9.1/errors.json); `Herdr.call()` keeps it on the error it throws
// (`HerdrCallError`). The code decides first; the message is the fallback for an error without one
// (an older herdr, a plain-text failure, a test stand-in), and tells apart the refusals that share a code.
//
// Starting: a definite refusal before typing, unlike a timeout or interrupted confirmation which may
// already have submitted the prompt. Only this failure is safe to queue automatically.
// Blocked during startup: `agent start` stopped at a question, such as whether to trust the folder.
// Pane missing: closing a pane that is already gone is already done.

export type HerdrRefusal = { kind: "agent-starting" } | { kind: "blocked-during-startup" } | { kind: "unknown" };

/** herdr's code for both startup refusals above, in 0.9.1: the message tells which. */
export const AGENT_NOT_READY = "agent_not_ready";
export const AGENT_NOT_FOUND = "agent_not_found";
export const PANE_NOT_FOUND = "pane_not_found";
export const SERVER_NOT_RUNNING = "server_not_running";

/** A failed herdr call: herdr's own message, and its error code when it gave one. */
export class HerdrCallError extends Error {
  readonly herdrCode: string | null;
  constructor(message: string, herdrCode: string | null) {
    super(message);
    this.herdrCode = herdrCode;
  }
}

/** The code herdr gave for an error the office threw or caught, or null. */
export function codeOf(err: unknown): string | null {
  return err instanceof HerdrCallError ? err.herdrCode : herdrErrorCode(err);
}

const STARTING = /^agent \S+ is not an active named agent[.!]?$/i;
const BLOCKED = /blocked during startup/;
const PANE_GONE = /pane.*(?:not found|does not exist)|no such pane/i;

export function classifyHerdrRefusal(message: string, code: string | null = null): HerdrRefusal {
  // Any other code is a different refusal, whatever its words.
  if (code !== null && code !== AGENT_NOT_READY) return { kind: "unknown" };
  if (STARTING.test(message.trim())) return { kind: "agent-starting" };
  if (BLOCKED.test(message)) return { kind: "blocked-during-startup" };
  return { kind: "unknown" };
}

/** Whether herdr refused because the pane is not there (already closed). */
export function paneMissing(message: string, code: string | null = null): boolean {
  if (code === PANE_NOT_FOUND) return true;
  // herdr's other codes (a missing agent, no server, ...) are not a missing pane, whatever their words.
  if (code !== null) return false;
  return PANE_GONE.test(message);
}

/** herdr's error code from a failed CLI call's JSON output, or null when it gave none. */
export function herdrErrorCode(err: unknown): string | null {
  const e = err as { stdout?: string; stderr?: string };
  for (const out of [e?.stdout, e?.stderr]) {
    try {
      const code = (JSON.parse(out ?? "") as { error?: { code?: unknown } }).error?.code;
      if (typeof code === "string") return code;
    } catch {
      // Not JSON.
    }
  }
  return null;
}
