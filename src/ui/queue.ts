// Which items need the user, in what order. The order is deliberately simple and stated in
// the UI: pinned projects first, then items an agent is blocked on, then longest waiting.
// Items you put at the back of the queue come after all of those, in the order you backed them.

import type { InboxState, ItemSummary, ItemType, Project, Task } from "../shared/types.ts";

export type Filter = "all" | ItemType;

export interface Entry {
  item: ItemSummary;
  task: Task;
  project: Project;
}

export const SORT_EXPLANATION = "Pinned projects first, then items an agent is waiting on, then the longest waiting. Items you sent to the back come last.";

/** An item an agent is stopped on: one you have yet to answer. A reply to read stops nobody. */
const holds = (item: ItemSummary) => item.blocking && !item.toRead;
/** Since when it has waited on you: a reply to read since the reply came. */
export const waitingSince = (item: ItemSummary) => item.toRead?.message.createdAt ?? item.updatedAt;

/** What needs you: the items waiting for your answer, and the answered ones with a reply to read (`toRead`). */
export function needsYou(state: InboxState, filter: Filter, projectId: string | null): Entry[] {
  return entries(state)
    .filter(({ item }) => item.state === "needs_attention" || item.toRead !== undefined)
    .filter(({ item, project }) => (filter === "all" || item.type === filter) && (!projectId || project.id === projectId))
    .sort((a, b) =>
      Number(a.item.backedAt !== null) - Number(b.item.backedAt !== null) ||
      (a.item.backedAt ?? "").localeCompare(b.item.backedAt ?? "") ||
      Number(b.project.pinned) - Number(a.project.pinned) ||
      Number(holds(b.item)) - Number(holds(a.item)) ||
      waitingSince(a.item).localeCompare(waitingSince(b.item)));
}

/**
 * Whether a task is out of the way. Parking hides a task's quiet items, never one the founder must answer:
 * a parked task that still has something waiting counts as working until that is answered.
 */
export function isParked(state: InboxState, task: Task): boolean {
  return task.parked && !state.items.some((i) => i.taskId === task.id && i.state === "needs_attention");
}

/** Counts per filter chip, over what needs the user. */
export function filterCounts(state: InboxState, projectId: string | null): Record<Filter, number> {
  const list = needsYou(state, "all", projectId);
  return {
    all: list.length,
    decide: list.filter((e) => e.item.type === "decide").length,
    try: list.filter((e) => e.item.type === "try").length,
    milestone: list.filter((e) => e.item.type === "milestone").length,
  };
}

/**
 * Items the founder has just put away (answered, snoozed, sent to the back), each with how it looked then. Change
 * events reach the page in short windows, so for a moment the queue can still list such an item as it was; while it
 * does, "next" passes it by. Once the state shows the item changed (or gone), it counts again as the queue says.
 */
export type PutAway = Map<string, string>;
const NONE: ReadonlyMap<string, string> = new Map();
/** What changes when an item is answered, snoozed or sent back. */
const stamp = (item: ItemSummary) => `${item.state}|${item.updatedAt}|${item.backedAt ?? ""}`;
const stale = (e: Entry, putAway: ReadonlyMap<string, string>) => putAway.get(e.item.id) === stamp(e.item);

/** Notes that the founder put this item away, as the queue they acted on showed it. */
export function notePutAway(putAway: PutAway, list: Entry[], id: string | null): void {
  const entry = list.find((e) => e.item.id === id);
  if (entry) putAway.set(entry.item.id, stamp(entry.item));
}

/** Forgets the items the state has caught up with: changed since they were put away, or no longer there. */
export function forgetCaughtUp(putAway: PutAway, state: InboxState): void {
  const items = new Map(state.items.map((i) => [i.id, i]));
  for (const [id, was] of putAway) if (items.get(id) === undefined || stamp(items.get(id)!) !== was) putAway.delete(id);
}

/** The next item needing the user after the one open now, wrapping around, passing by what was just put away. */
export function nextNeeding(list: Entry[], currentId: string | null, putAway: ReadonlyMap<string, string> = NONE): string | null {
  const at = list.findIndex((e) => e.item.id === currentId);
  for (let k = 1; k <= list.length; k++) {
    const entry = list[(at + k + list.length) % list.length]!;
    if (entry.item.id === currentId || !stale(entry, putAway)) return entry.item.id;
  }
  return null;
}

/** Where to go once the open item has been answered: the item "Next" would open, or nothing when no other item needs the user. */
export function nextAfterResponse(list: Entry[], currentId: string | null, putAway: ReadonlyMap<string, string> = NONE): string | null {
  const id = nextNeeding(list, currentId, putAway);
  return id === currentId ? null : id;
}

export function entries(state: InboxState): Entry[] {
  const tasks = new Map(state.tasks.map((t) => [t.id, t]));
  const projects = new Map(state.projects.map((p) => [p.id, p]));
  return state.items.flatMap((item) => {
    const task = tasks.get(item.taskId);
    const project = task && projects.get(task.projectId);
    return task && project ? [{ item, task, project }] : [];
  });
}

/** Open items per task that are not waiting on the user: answered, awaiting pickup, or snoozed. */
export function openItemsOf(state: InboxState, taskId: string): ItemSummary[] {
  return state.items.filter((i) => i.taskId === taskId && !["resolved", "withdrawn"].includes(i.state));
}
