// The comments queue's rules (CommentsQueue.tsx, CommentPage.tsx): what goes in which part of the list, when the open
// comment has left the founder's hands and which one opens next, and how the one page frame gets from one comment's
// address to the next. Pure, so it is tested without a browser.

import type { PageComment } from "../../shared/pagecomments.ts";
import { waitsOnFounder } from "../markerThread.ts";

export interface QueueSections {
  /** The founder's turn: what was not delivered first, then the one waiting longest. */
  waiting: PageComment[];
  /** Sent and with a team, the last touched first. */
  teams: PageComment[];
  /** Written on a page but not sent to a team yet. */
  drafts: PageComment[];
}

const lastTouched = (c: PageComment) => c.lastEntryAt ?? c.createdAt;

/** The comments that are not done, in the parts the queue lists them in. */
export function queueSections(todo: readonly PageComment[]): QueueSections {
  // Nobody has a comment that was not delivered, so it goes above everything that can wait.
  const lost = (c: PageComment) => Number(c.state === "failed");
  const waiting = todo.filter(waitsOnFounder).sort((a, b) => lost(b) - lost(a) || lastTouched(a).localeCompare(lastTouched(b)));
  const rest = todo.filter((c) => !waitsOnFounder(c)).sort((a, b) => lastTouched(b).localeCompare(lastTouched(a)));
  return { waiting, teams: rest.filter((c) => c.state !== "draft"), drafts: rest.filter((c) => c.state === "draft") };
}

/**
 * Whether the founder's own move, here or on the page, took a comment that waited on them off the list: it is done (no
 * longer among those to do), or it is with the team and the newest entry is the founder's. A team that takes its own
 * question back does not count, so the words the founder is writing keep their place.
 */
export function leftFounder(now: PageComment | undefined): boolean {
  return !now || (!waitsOnFounder(now) && now.lastEntryFrom === "founder");
}

/** What opens after the comment at `index` of the waiting list left it: the one that took its place, else the last. */
export function nextWaiting(waiting: readonly PageComment[], index: number): string | null {
  return waiting[Math.min(Math.max(index, 0), waiting.length - 1)]?.id ?? null;
}

/**
 * How the frame gets from the address it was last sent to, to the next:
 * `stay`: the same address, so the page is left as it is;
 * `part`: the same page at another #part, which moves within the page without loading it again;
 * `page`: another page of the same origin, loaded in the same frame;
 * `frame`: another origin (or no frame yet), in a frame of its own, since what a frame may do is granted per origin.
 * Leaving a #part for none goes to "#", which stays on the page; the bare address would load it again.
 */
export function pageMove(from: string | null, to: string): { kind: "stay" | "part" | "page" | "frame"; url: string } {
  if (from === to) return { kind: "stay", url: to };
  const b = new URL(to);
  const a = from === null ? null : new URL(from);
  if (!a || a.origin !== b.origin) return { kind: "frame", url: to };
  if (a.pathname !== b.pathname || a.search !== b.search) return { kind: "page", url: to };
  return { kind: "part", url: b.hash ? to : `${b.href.replace(/#$/, "")}#` };
}
