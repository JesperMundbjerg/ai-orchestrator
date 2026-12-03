// herdr's refusals, told apart by the office. herdr 0.9.1 sends a code beside each message
// (test/fixtures/upstream/herdr-0.9.1/errors.json), but `herdrError` keeps only the message, so the
// message decides; the code only tells a reworded refusal from a different one.
//
// Starting: a definite refusal before typing, unlike a timeout or interrupted confirmation which may
// already have submitted the prompt. Only this failure is safe to queue automatically.
// Blocked during startup: `agent start` stopped at a question, such as whether to trust the folder.

export type HerdrRefusal = { kind: "agent-starting" } | { kind: "blocked-during-startup" } | { kind: "unknown" };

/** herdr's code for both refusals above, in 0.9.1. */
export const AGENT_NOT_READY = "agent_not_ready";

export function classifyHerdrRefusal(message: string): HerdrRefusal {
  if (/^agent \S+ is not an active named agent[.!]?$/i.test(message.trim())) return { kind: "agent-starting" };
  if (/blocked during startup/.test(message)) return { kind: "blocked-during-startup" };
  return { kind: "unknown" };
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
