// The office-run leases' contract, shared by the service, the CLI and the office UI.

/**
 * The lease resources. Each is its own lease per repository, with its own holders, queue, limit and capacity:
 * holding one never affects another.
 * - `capture`: the project's one headless checker (probe/take captures, npm run check, browser tests).
 * - `land`: the project's turn on its integration branch: hold it while you rebase onto it, re-run the checks and
 *   land; small no-run landings acquire it too, briefly, so nobody moves the branch under a holder. The office does
 *   not enforce it on pushes or the gate: the repository's land script opts into it.
 */
export const LEASE_RESOURCES = ["capture", "land"] as const;
export type LeaseResource = typeof LEASE_RESOURCES[number];

/** What every notice, help line and panel says about one resource. */
export interface LeaseKind {
  /** "Capture", "Land": the panel line's label and a notice's first word. */
  label: string;
  /** What a hold is: "headless checker", "landing slot". */
  thing: string;
  /** What a holder does with it, in parentheses after `thing`. */
  does: string;
  /** Said to a holder who lost it (revoke, expiry). */
  stop: string;
  /** Said to a waiter. */
  wait: string;
  /** A hold lasts this long unless the project's lead set another limit. */
  holdMinutes: number;
}
export const LEASE_KINDS: Record<LeaseResource, LeaseKind> = {
  capture: {
    label: "Capture", thing: "headless checker", does: "captures, npm run check, browser tests",
    stop: "Stop capturing now", wait: "do not capture or run checks yet", holdMinutes: 30,
  },
  land: {
    label: "Land", thing: "landing slot", does: "rebase onto the integration branch, re-run the checks, land",
    stop: "Do not move the integration branch now", wait: "do not rebase onto or land on the integration branch yet", holdMinutes: 45,
  },
};
export const MAX_HOLD_MINUTES = 240;
/** A hold on every place of the capture lease (`--alone`) lasts this long, and is renewed only while nobody waits. */
export const ALONE_MINUTES = 10;
/** One that is first in line gives way when the places have not emptied after this long, so they never stand empty for longer. */
export const DRAIN_MINUTES = 30;
/** `inbox lease acquire --wait` waits at most this long (2 hours); asking for more is capped, and said so. */
export const MAX_WAIT_SECONDS = 7200;
/** How many agents hold a lease at once unless its lead set another capacity. */
export const DEFAULT_CAPACITY = 1;
export const MAX_CAPACITY = 10;

/** What a report or the release of a capture hold may say was made under it, added up over the hold; what none says is unknown. */
export interface CaptureMade {
  pictures?: number;
  frames?: number;
  /** Seconds of rendering alone, without starting, loading and waiting. */
  renderSeconds?: number;
}

/** What is usable of what was said, and the fields that were not: a wrong value is dropped, never a reason to refuse a release. */
export function captureMade(said: unknown): { made: CaptureMade; dropped: string[] } {
  if (said === undefined || said === null) return { made: {}, dropped: [] };
  if (typeof said !== "object" || Array.isArray(said)) return { made: {}, dropped: ["made"] };
  const from = said as Record<string, unknown>;
  const made: CaptureMade = {};
  const dropped: string[] = [];
  for (const key of ["pictures", "frames", "renderSeconds"] as const) {
    const v = from[key];
    if (v === undefined) continue;
    if (typeof v === "number" && v >= 0 && v <= 10_000_000 && (key === "renderSeconds" || Number.isInteger(v))) made[key] = v;
    else dropped.push(key);
  }
  return { made, dropped };
}

export interface LeaseHolder {
  agentId: string;
  name: string;
  leaseId: string;
  since: string;
  expiresAt: string;
  runId: string | null;
  reason: string | null;
  /** It has every place: nobody else is let in beside it. */
  alone?: true;
}
export interface LeaseWaiter {
  agentId: string;
  name: string;
  leaseId: string;
  /** 1 is next. */
  position: number;
  since: string;
  runId: string | null;
  reason: string | null;
  /** It waits for every place to be empty. */
  alone?: true;
}
export interface LeaseView {
  resource: LeaseResource;
  /** The repository's Git common dir: every checkout, lane and team of it shares this lease. */
  repo: string;
  /** Its main checkout. */
  root: string;
  project: string;
  /** The longest-standing holder, or null while nobody holds it; the same as holders[0]. */
  holder: LeaseHolder | null;
  /** Everyone holding it now, in grant order; at most `capacity`, fewer after a lowering. */
  holders: LeaseHolder[];
  /** How many may hold it at once (1 unless the lead set more). */
  capacity: number;
  queue: LeaseWaiter[];
  /** The first in line waits to have it alone: nobody else is let in until it does, or gives way at `until`. */
  draining?: { name: string; until: string };
  holdMinutes: number;
  /** The lead of the standing team for this repository: the only one who may revoke or set the limit. */
  lead: { agentId: string; name: string } | null;
}
/** What every lease request answers: the lease, where the caller stands, and a line to print. */
export interface LeaseResult extends LeaseView {
  you: { state: "held" | "queued" | "none"; position: number | null; leaseId: string | null };
  text: string;
}

/** The line a project's team panel shows for one lease (every holder, and the slots when it holds several); null while nobody holds or waits. */
export function leaseLine(view: Pick<LeaseView, "resource" | "holders" | "capacity" | "queue" | "draining"> | null): string | null {
  if (!view || (!view.holders.length && !view.queue.length)) return null;
  const slots = view.holders[0]?.alone ? " · alone" : view.capacity > 1 ? ` · ${view.holders.length} of ${view.capacity} slots` : "";
  const waiting = `${view.draining ? ` · emptying for ${view.draining.name}, alone` : ""}${view.queue.length ? ` · ${view.queue.length} waiting` : ""}`;
  return `${LEASE_KINDS[view.resource].label}: ${view.holders.map((h) => h.name).join(", ") || "free"}${slots}${waiting}`;
}
