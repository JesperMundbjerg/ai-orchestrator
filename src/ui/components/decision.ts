import type { ItemDetail } from "../../shared/types.ts";
export { recommendedOption } from "../../shared/recommended-option.ts";

/**
 * What answered a decision, for its receipt; old revisions must never look answered. A message alone does not
 * answer it (the item stays in Needs you), unless the agent said your words settled it: then those words are the
 * answer. A message after an answer keeps the original answer. Old data, from when a message took a decision out
 * of Needs you, reads its first message.
 */
export function decisionAnswer({ item, replies, messages = [] }: Pick<ItemDetail, "item" | "replies"> & { messages?: ItemDetail["messages"] }): string | null {
  if (item.state !== "answer_queued" && item.state !== "delivered") return null;
  const current = replies.filter((r) => r.revision === item.revision && r.state !== "stale" && r.state !== "failed");
  const settled = messages.find((m) => m.settles && m.revision === item.revision);
  const words = settled ? current.filter((r) => r.action === "discuss" && r.createdAt <= settled.createdAt).at(-1) : undefined;
  const reply = current.findLast((r) => r.action === "choose" || r.action === "answer") ?? words ?? current.find((r) => r.action === "discuss");
  if (!reply) return null;
  return reply.action === "choose" ? item.options.find((o) => o.id === reply.choice)?.label ?? reply.choice : reply.text || "Message with images";
}
