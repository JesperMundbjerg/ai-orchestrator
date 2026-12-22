// The browser warning over the office, clicked away. What was hidden is remembered for an hour in
// localStorage, so it holds over reloads and in every open tab; where storage fails, for this page.
// The warning comes and goes with the browsers, so its ending clears nothing. It comes back sooner
// only for news: a kind of reason that was not hidden, or another forgotten browser. New numbers are not.
import type { MachineState } from "../shared/types.ts";

export const HIDE_MS = 60 * 60_000;
export const HIDE_KEY = "review-inbox.machine-warning-hidden";
/** The same browser's start, worked out from two looks, differs by a second or two; a process id used again, by far more. */
const SAME_START_MS = 10_000;

type Why = NonNullable<MachineState["warning"]>["why"][number];
interface HiddenBrowser { pid: number; startedAt: number; at: number }
/** When each reason, and each forgotten browser, was last clicked away. */
export interface Hidden { why: Partial<Record<Why, number>>; browsers: HiddenBrowser[] }

const NOTHING: Hidden = { why: {}, browsers: [] };

const forgotten = (m: MachineState) =>
  m.browsers.filter((b) => b.reasons.includes("forgotten")).map((b) => ({ pid: b.pid, startedAt: Date.parse(m.checkedAt) - b.ageSeconds * 1000 }));
const same = (a: { pid: number; startedAt: number }, b: { pid: number; startedAt: number }) => a.pid === b.pid && Math.abs(a.startedAt - b.startedAt) <= SAME_START_MS;

/** Until when this warning stays hidden, or null when it is to be shown. */
export function hiddenUntil(hidden: Hidden, machine: MachineState, now: number): number | null {
  const why = machine.warning?.why ?? [];
  const times = why.map((w) => hidden.why[w]);
  if (why.includes("forgotten")) times.push(...forgotten(machine).map((b) => hidden.browsers.find((h) => same(h, b))?.at));
  let until = Infinity;
  for (const at of times) {
    // A time ahead of now is a clock that was set back: never a reason to hide for longer.
    if (at === undefined || at > now || now - at >= HIDE_MS) return null;
    until = Math.min(until, at + HIDE_MS);
  }
  return times.length ? until : null;
}

/** Clicking this warning away: what it shows now is hidden from now, and what was hidden before keeps its own hour. */
export function hide(hidden: Hidden, machine: MachineState, now: number): Hidden {
  const shown = forgotten(machine);
  return {
    why: { ...hidden.why, ...Object.fromEntries((machine.warning?.why ?? []).map((w) => [w, now])) },
    browsers: [
      ...hidden.browsers.filter((h) => now - h.at < HIDE_MS && !shown.some((b) => same(h, b))),
      ...shown.map((b) => ({ ...b, at: now })),
    ],
  };
}

/** What was stored, or nothing hidden when it cannot be read as that. */
export function parseHidden(text: string | null): Hidden {
  try {
    const v = JSON.parse(text ?? "null") as Hidden | null;
    if (!v || typeof v.why !== "object" || !v.why || !Array.isArray(v.browsers)) return NOTHING;
    return {
      why: Object.fromEntries(Object.entries(v.why).filter(([, at]) => typeof at === "number")),
      browsers: v.browsers.filter((b) => b && [b.pid, b.startedAt, b.at].every((n) => typeof n === "number")),
    };
  } catch {
    return NOTHING;
  }
}

/** Where it is kept: the page's storage, and the page itself once storage has failed. */
export function hiddenStore(storage: () => Pick<Storage, "getItem" | "setItem">) {
  let page: Hidden | null = null;
  return {
    read(): Hidden {
      if (page) return page;
      try { return parseHidden(storage().getItem(HIDE_KEY)); } catch { return NOTHING; }
    },
    write(hidden: Hidden): void {
      try { storage().setItem(HIDE_KEY, JSON.stringify(hidden)); page = null; } catch { page = hidden; }
    },
  };
}
