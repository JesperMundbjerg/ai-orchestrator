// Which office tabs there are, whether the founder is in one now, and which one opens what was clicked in the small window
// (DESIGN "The small window"). Pure but for the time it is given.

import type { MiniTab, MiniTarget } from "../../shared/miniwindow.ts";

/** A tab the founder is in says so again well within this; one that stopped saying it died. */
export const VIEWING_MS = 12_000;
/** A hidden tab reports only that it is hidden, and may be asleep for hours. */
const KNOWN_MS = 12 * 60 * 60_000;
/** A second press on the same line this soon after is the same click. */
export const SAME_CLICK_MS = 1_500;

const same = (a: MiniTarget, b: MiniTarget) => a.kind === b.kind && a.id === b.id;

export class MiniTabs {
  private tabs = new Map<string, MiniTab & { at: number }>();
  private pending: MiniTarget | null = null;
  private last: { target: MiniTarget; at: number } | null = null;

  /** What the tab says; the answer is what it opens now, handed to one tab only. */
  report(tab: MiniTab, now: number): MiniTarget | null {
    if (tab.gone) { this.tabs.delete(tab.tab); return null; }
    this.tabs.set(tab.tab, { ...tab, at: now });
    for (const [id, t] of this.tabs) if (now - t.at > KNOWN_MS) this.tabs.delete(id);
    if (!tab.visible || !this.pending || !tab.takes.includes(this.pending.kind)) return null;
    return this.take();
  }

  viewing(now: number): boolean {
    return [...this.tabs.values()].some((t) => t.viewing && t.visible && now - t.at < VIEWING_MS);
  }

  /** When the founder stops counting as in a tab unless one reports again; null when they are in none. */
  viewingUntil(now: number): number | null {
    const ends = [...this.tabs.values()].filter((t) => t.viewing && t.visible && now - t.at < VIEWING_MS).map((t) => t.at + VIEWING_MS);
    return ends.length ? Math.max(...ends) : null;
  }

  any(): boolean { return this.tabs.size > 0; }

  /** A click: false when it is the same one again. A new one takes the place of one no tab has opened yet. */
  ask(target: MiniTarget, now: number): boolean {
    if (this.last && same(this.last.target, target) && now - this.last.at < SAME_CLICK_MS) return false;
    this.last = { target, at: now };
    this.pending = target;
    return true;
  }

  /** What no tab has opened, taken from them all: it goes to a new tab. */
  take(): MiniTarget | null {
    const target = this.pending;
    this.pending = null;
    return target;
  }
}
