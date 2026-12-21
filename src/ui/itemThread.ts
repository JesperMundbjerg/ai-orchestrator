// An item's conversation as the card shows it: your replies and choices, the agent's answers, and each revision
// between them, oldest first. Pure, so it can be tested without a browser.

import type { ItemDetail, ItemMessage, Reply, ReplyAction } from "../shared/types.ts";

/** What you just sent, shown at once while the service takes it: its id is the reply's, so the real one replaces it. */
export interface PendingSend {
  id: string;
  action: ReplyAction;
  text: string;
  choiceLabel: string | null;
  images: number;
  at: string;
}

export type ThreadEntry =
  | { kind: "reply"; id: string; at: string; reply: Reply; auto: boolean }
  | { kind: "message"; id: string; at: string; message: ItemMessage }
  | { kind: "revised"; id: string; at: string; revision: number }
  | { kind: "pending"; id: string; at: string; pending: PendingSend };

/**
 * Both sides of the conversation and the revisions between them, oldest first; what is still being sent comes last
 * until the reply it became is there. An answer Approve all gave is marked, never shown as yours.
 */
export function threadEntries(detail: Pick<ItemDetail, "replies" | "messages" | "history">, pending: readonly PendingSend[] = []): ThreadEntry[] {
  const auto = new Set(detail.history.filter((h) => h.kind === "reply.queued" && (h.detail.autoApproved || h.actor === "system")).map((h) => String(h.detail.deliveryId)));
  const sent = new Set(detail.replies.map((r) => r.id));
  const entries: ThreadEntry[] = [
    ...detail.replies.map((reply): ThreadEntry => ({ kind: "reply", id: reply.id, at: reply.createdAt, reply, auto: auto.has(reply.id) })),
    ...detail.messages.map((message): ThreadEntry => ({ kind: "message", id: message.id, at: message.createdAt, message })),
    ...detail.history.filter((h) => h.kind === "item.revised").map((h): ThreadEntry => ({ kind: "revised", id: `rev-${h.id}`, at: h.at, revision: Number(h.detail.revision) })),
  ];
  // Stable: equal times keep the order above (yours, then the agent's, then the revision).
  const order = entries.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => a.at.localeCompare(b.at) || i - j).map(([e]) => e);
  // A revision before anything was said is not part of a conversation.
  const first = order.findIndex((e) => e.kind !== "revised");
  const said = first < 0 ? [] : order.slice(first);
  return [...said, ...pending.filter((p) => !sent.has(p.id)).map((p): ThreadEntry => ({ kind: "pending", id: p.id, at: p.at, pending: p }))];
}

/** "Chose Docked", "Approved", "Needs changes": what a reply did, or nothing for a plain message. */
export function replyDid(reply: Pick<Reply, "action" | "choice">, type: ItemDetail["item"]["type"], choiceLabel: string | null): string | null {
  switch (reply.action) {
    case "choose": return `Chose ${choiceLabel ?? reply.choice}`;
    case "answer": return "Answered";
    case "accept": return type === "try" ? "Approved" : "Accepted";
    case "request_changes": return type === "try" ? "Needs changes" : "Requested changes";
    case "tried": return "Tried it";
    case "discuss": return null;
    case "settled": return "Settled by your marker verdicts";
  }
}
