// An item's conversation: whose move it waits on, from the facts the inbox stores and nothing else. The service
// summarises every item with it (state() and detail()); the UI words it (ui/talk/turn.ts). No model is involved.

import type { Item, ItemMessage, ItemThread, Reply } from "./types.ts";

type ReplyFacts = Pick<Reply, "id" | "revision" | "action" | "state" | "createdAt">;

/**
 * Whose move an item's conversation waits on.
 *
 * Only the current revision's replies count: a new revision is the agent's answer to whatever came before it.
 * The founder's newest live reply decides: a Discuss the agent has not answered since (an `answer` message, not an
 * `interim` one) is the agent's turn; a choice, Accept or Needs changes is answered. A failed delivery hands the move
 * back to the founder (Retry). With no live reply, an item that needs the founder is theirs.
 */
export function threadOf(item: Pick<Item, "state" | "revision">, replies: readonly ReplyFacts[], messages: readonly ItemMessage[]): ItemThread {
  const live = replies.filter((r) => r.revision === item.revision && r.state !== "stale");
  const newest = live.reduce<ReplyFacts | null>((a, r) => (!a || r.createdAt >= a.createdAt ? r : a), null);
  const failed = newest?.state === "failed" ? newest.id : null;
  const base = {
    failed,
    unread: messages.filter((m) => !m.seenAt).length,
    messages: replies.length + messages.length,
    lastAgentAt: messages.reduce<string | null>((a, m) => (!a || m.createdAt > a ? m.createdAt : a), null),
  };
  if (item.state === "resolved" || item.state === "withdrawn") return { ...base, turn: "closed", waitingOn: null, interim: null };
  const open = item.state === "needs_attention" || item.state === "snoozed";
  if (!newest || failed) return { ...base, turn: open || failed ? "founder" : "answered", waitingOn: null, interim: null };
  if (newest.action !== "discuss") return { ...base, turn: "answered", waitingOn: null, interim: null };
  const since = messages.filter((m) => m.createdAt >= newest.createdAt);
  const answered = since.some((m) => m.kind === "answer");
  if (answered) return { ...base, turn: since.some((m) => m.settles) || !open ? "answered" : "founder", waitingOn: null, interim: null };
  const interim = since.filter((m) => m.kind === "interim").at(-1) ?? null;
  return { ...base, turn: "agent", waitingOn: newest.id, interim };
}
