// What the small always-on-top window says (MiniOffice.tsx). Pure, so it is tested without a browser. It counts nothing
// itself: cards are what Needs you lists (needsYou, and the permission requests shown above them), page comments what the
// comments queue lists as waiting on the founder (queueSections).

import type { InboxState, ItemSummary, PermissionItem, Task } from "../../shared/types.ts";
import type { PageComment } from "../../shared/pagecomments.ts";
import { HARNESS_INFO } from "../../shared/harnesses.ts";
import { queueSections } from "../components/queueOrder.ts";
import { TYPE_LABEL } from "../format.ts";
import { asker, permissionTitle, waitingPermissions } from "../permissions.ts";
import { needsYou, waitingSince } from "../queue.ts";

export interface MiniEntry {
  /** Tells it from every other card and comment. */
  key: string;
  kind: "item" | "permission" | "comment";
  id: string;
  label: string;
  title: string;
  from: string;
  /** Since when it waits: what the queue it is from orders by. */
  since: string;
  /** Sent to the back of the queue: it comes after everything that was not. */
  back: boolean;
}

export interface Waiting {
  cards: number;
  comments: number;
  /** All of them, the one that has waited longest first. */
  entries: MiniEntry[];
}

const itemFrom = (task: Task, project: string) =>
  `${task.agent?.name ?? task.presence?.name ?? HARNESS_INFO[task.binding.harness].label} · ${project}`;
const item = (i: ItemSummary, task: Task, project: string): MiniEntry =>
  ({ key: `item:${i.id}`, kind: "item", id: i.id, label: i.toRead ? "Reply" : TYPE_LABEL[i.type], title: i.title, from: itemFrom(task, project), since: waitingSince(i), back: i.backedAt !== null });
const permission = (p: PermissionItem): MiniEntry =>
  ({ key: `permission:${p.id}`, kind: "permission", id: p.id, label: "Permission", title: permissionTitle(p), from: asker(p), since: p.createdAt, back: false });
const comment = (c: PageComment): MiniEntry =>
  ({ key: `comment:${c.id}`, kind: "comment", id: c.id, label: "Comment", title: c.text.trim() || "A comment without words", from: [c.by, c.teamName || "No team"].filter(Boolean).join(" · "), since: c.lastEntryAt ?? c.createdAt, back: false });

/** What waits on the founder in every project; null until both lists have been read, so a part is never shown as the whole. */
export function waitingOnFounder(state: InboxState | null, permissions: readonly PermissionItem[], comments: readonly PageComment[] | null): Waiting | null {
  if (!state || !comments) return null;
  const cards = [
    ...waitingPermissions(permissions).map(permission),
    ...needsYou(state, "all", null).map((e) => item(e.item, e.task, e.project.name)),
  ];
  const marked = queueSections(comments).waiting.map(comment);
  return {
    cards: cards.length,
    comments: marked.length,
    entries: [...cards, ...marked].sort((a, b) => Number(a.back) - Number(b.back) || a.since.localeCompare(b.since)),
  };
}

/** Which entries came while the window was open and have not been looked at (`fresh`, in the order they came). */
export interface Arrivals { known: readonly string[] | null; fresh: readonly string[] }
export const NO_ARRIVALS: Arrivals = { known: null, fresh: [] };

/** What waits when the window opens is not new; one that leaves and comes back is. */
export function noteArrivals(was: Arrivals, waiting: Waiting | null): Arrivals {
  if (!waiting) return was;
  const now = waiting.entries.map((e) => e.key);
  if (was.known && was.known.length === now.length && now.every((k, i) => k === was.known![i])) return was;
  const known = was.known;
  const come = known ? now.filter((k) => !known.includes(k)) : [];
  return { known: now, fresh: [...was.fresh.filter((k) => now.includes(k)), ...come] };
}

export const lookedAt = (was: Arrivals): Arrivals => (was.fresh.length ? { ...was, fresh: [] } : was);

export interface MiniView {
  counts: { cards: string | null; comments: string | null };
  /** The one that has waited longest; null when nothing waits, or when it is the new one. */
  first: MiniEntry | null;
  /** The newest arrival not looked at yet, and how many there are. */
  fresh: MiniEntry | null;
  freshCount: number;
}

const many = (n: number, one: string) => (n === 0 ? null : `${n} ${one}${n === 1 ? "" : "s"}`);

export function miniView(waiting: Waiting, fresh: readonly string[]): MiniView {
  const come = fresh.flatMap((key) => waiting.entries.find((e) => e.key === key) ?? []);
  const newest = come.at(-1) ?? null;
  const longest = waiting.entries[0] ?? null;
  return {
    counts: { cards: many(waiting.cards, "card"), comments: many(waiting.comments, "page comment") },
    first: longest && longest.key === newest?.key ? null : longest,
    fresh: newest,
    freshCount: come.length,
  };
}
