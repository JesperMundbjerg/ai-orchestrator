// Carries on the sessions the office runs that stopped on their usage limit, once it has reset, with nobody asked to
// (founder, 23 December 2026). The stop is kept on the session's record (sessions.ts UsageStop), written as its driver says
// so (sdk-source.ts noteLimit) and cleared when a turn of its ends well, so it outlives the office, a reattach and a login.
// Every sweep compares clock times, so a Mac asleep over the reset carries on when it wakes; there is no timer per session.
//
// When: never before a known reset, the harness's own or else the office's meters'. With neither, or for a brief limit, at
// a slow pace that slackens each time it is refused again. Leads go first and a few per sweep, so the Mac and the new
// window are not hit by all at once. One turn per stop: a message that waited is its start, else one office notice is.
// Nobody is let on in a short background wake of the Mac, which would sleep again within the minute and cut the turn.
// Not a session the founder stopped, and never one whose account needs seeing to, which has no UsageStop, but for this:
//
// A sign-in that failed (founder's agents, 30 December 2026: seven stopped at once, each told by hand to go on) is kept as
// the same kind of stop. That it works again is known by another session's answer in a turn begun since (sdk-source.ts
// `lifted`), never by reading a sign-in file or asking a model; then those it stopped carry on at the pace above. With no
// such answer one of them tries, after 5, 10, 20, 30, then every 60 minutes, and only that one is refused.

import type { StoppedOnUsage } from "./sdk-source.ts";
import type { SdkHarness, UsageStop } from "./sessions.ts";

export const LIMIT_RESET_ABOUT = "usage-limit-reset";
export const LIMIT_RESET_TEXT = "Your usage limit stopped you mid-work and has reset. Carry on where you stopped: check what is already finished and do not repeat it. If anything was said to you while the limit held, it is above, unanswered.";

/** After a sign-in that failed. Also the word of the one that tries it, so it claims no more than that its reader reads it. */
export const SIGN_IN_ABOUT = "sign-in-works";
export const SIGN_IN_TEXT = "Your sign-in had failed and stopped you. You can read this, so it works again. Carry on where you stopped: check what is already finished and do not repeat it. If anything was said to you while it failed, it is above, unanswered.";
/** With no sign that it works again, one session tries it, this long after it was last refused. */
const SIGN_IN_WAITS = [5, 10, 20, 30, 60];

/** Sessions let on per sweep (one sweep is 30 seconds). */
export const PER_SWEEP = 2;
const MINUTE = 60_000;
/** The provider's clock and this Mac's may differ a little. */
export const RESET_MARGIN_MS = 20_000;
/** How long a session waits after its nth refusal in a row, with no reset known: a spent allowance, and a brief limit. */
const SPENT_WAITS = [15, 30, 60];
const BRIEF_WAITS = [2, 4, 8, 16, 32, 60];
/** Let on, yet still standing with nothing on its way to it (its notice was withdrawn, or failed): let on again after this. */
const AGAIN_MS = 10 * MINUTE;

const waitMs = (stop: UsageStop): number => {
  const waits = stop.spent ? SPENT_WAITS : BRIEF_WAITS;
  return waits[Math.min(stop.tries, waits.length - 1)]! * MINUTE;
};

/** When a stopped session may carry on (ms). One refused again after its reset also waits a while, whatever reset it gives. */
export function dueAt(stop: UsageStop): number {
  const at = Date.parse(stop.at);
  if (stop.signIn) return stop.resetsAt ? Date.parse(stop.resetsAt) : at + SIGN_IN_WAITS[Math.min(stop.tries, SIGN_IN_WAITS.length - 1)]! * MINUTE;
  if (!stop.resetsAt) return at + waitMs(stop);
  const reset = Date.parse(stop.resetsAt) + RESET_MARGIN_MS;
  return stop.tries ? Math.max(reset, at + waitMs({ ...stop, spent: false })) : reset;
}

/** The Mac is kept awake for a reset at most this far away: one whole 5-hour window, never the wait for a weekly one. */
export const SOON_MS = 5 * 60 * MINUTE;
/** Past its reset a session is let on within a few sweeps; one still standing after this holds the Mac awake no longer. */
const OVERDUE_MS = 30 * MINUTE;

/** Whether a stopped session is one to stay awake for: its reset known and near, not let on yet, and not one the founder stopped. */
export function resetsSoon(stop: UsageStop, now: number): boolean {
  if (stop.held || stop.releasedAt || !stop.resetsAt) return false;
  const left = Date.parse(stop.resetsAt) - now;
  return left <= SOON_MS && left > -OVERDUE_MS;
}

export interface LimitResumeOptions {
  stopped: () => StoppedOnUsage[];
  /** The agent a session is, once the office knows. */
  agent: (handle: string) => string | null;
  /** When the harness's spent allowance resets by the office's meters (ms), or null. */
  spentUntil: (harness: SdkHarness) => number | null;
  /** Whether what waits for the agent starts a turn by itself (Messages.startsTurn). */
  startsTurn: (agentId: string, handle: string) => boolean;
  /** The office's notice to an agent (Messages.notice). */
  tell: (agentId: string, text: string, about: string) => void;
  /** Whether one let on to try a failed sign-in is at work on it still (SdkSource.tryingSignIn). */
  trying?: () => boolean;
  /** Keeps a change of the stop (SdkSource.usageStop). */
  keep: (handle: string, change: Partial<UsageStop>) => void;
  /** Whether the Mac is awake to stay; null when it cannot tell, which holds nobody back. Asked only when someone is due. */
  awake?: () => Promise<boolean | null>;
  now?: () => Date;
  log: (line: string) => void;
}

type Due = StoppedOnUsage & { agentId: string; starts: boolean };

export class LimitResume {
  private readonly o: LimitResumeOptions;
  private asking = false;
  constructor(options: LimitResumeOptions) {
    this.o = options;
  }

  /** Lets on the sessions whose limit has reset, leads first, longest stopped first; returns their handles. */
  async sweep(): Promise<string[]> {
    if (this.asking || !this.due().length) return [];
    if (this.o.awake) {
      this.asking = true;
      const awake = await this.o.awake().catch(() => null).finally(() => { this.asking = false; });
      if (awake === false) return [];
    }
    // Looked at again: meanwhile one may have been started, stopped or closed.
    return this.letOn(this.due());
  }

  private due(): Due[] {
    const now = this.o.now?.() ?? new Date();
    const due: Due[] = [];
    const all = this.o.stopped();
    const scout = this.scout(all);
    for (const session of all) {
      const { handle } = session;
      let { stop } = session;
      if (stop.held) continue;
      if (stop.signIn) {
        // Not known to work again: only the one that tries it goes on. A spent allowance goes first, whoever it is.
        if (!stop.resetsAt && !stop.releasedAt && handle !== scout) continue;
        if ((this.o.spentUntil(session.harness) ?? 0) > now.getTime()) continue;
      }
      const agentId = this.o.agent(handle);
      if (!agentId) continue;
      if (!stop.resetsAt && !stop.releasedAt && stop.spent) {
        const until = this.o.spentUntil(session.harness);
        if (until !== null && until > now.getTime()) {
          stop = { ...stop, resetsAt: new Date(until).toISOString() };
          this.o.keep(handle, { resetsAt: stop.resetsAt });
        }
      }
      const starts = this.o.startsTurn(agentId, handle);
      if (stop.releasedAt ? starts || now.getTime() < Date.parse(stop.releasedAt) + AGAIN_MS : now.getTime() < dueAt(stop)) continue;
      due.push({ ...session, stop, agentId, starts });
    }
    return due.sort((a, b) => Number(b.lead) - Number(a.lead) || Date.parse(a.stop.at) - Date.parse(b.stop.at));
  }

  /**
   * Who tries a failed sign-in while nothing shows that it works again: always the same one, so that one agent is refused and
   * not all; a lead first, then the longest stopped. Nobody while one is trying, or while some are being let on.
   */
  private scout(all: StoppedOnUsage[]): string | null {
    const waiting = all.filter(({ stop }) => stop.signIn && !stop.held);
    if (this.o.trying?.() || waiting.some(({ stop }) => stop.resetsAt || stop.releasedAt)) return null;
    return waiting.sort((a, b) => b.stop.tries - a.stop.tries || Number(b.lead) - Number(a.lead) || Date.parse(a.stop.at) - Date.parse(b.stop.at))[0]?.handle ?? null;
  }

  private letOn(due: Due[]): string[] {
    const now = this.o.now?.() ?? new Date();
    const next = due.slice(0, PER_SWEEP);
    for (const { handle, agentId, starts, stop } of next) {
      // The notice first: should the office stop between the two, the next one finds it waiting and sends no second.
      if (!starts) this.o.tell(agentId, stop.signIn ? SIGN_IN_TEXT : LIMIT_RESET_TEXT, stop.signIn ? SIGN_IN_ABOUT : LIMIT_RESET_ABOUT);
      this.o.keep(handle, { releasedAt: now.toISOString() });
      this.o.log(`sdk: ${handle} ${stop.signIn && !stop.resetsAt ? "tries its sign-in" : `carries on after its ${stop.signIn ? "failed sign-in" : "usage limit"}`}${starts ? ", with what waited for it" : ""}`);
    }
    return next.map((d) => d.handle);
  }
}
