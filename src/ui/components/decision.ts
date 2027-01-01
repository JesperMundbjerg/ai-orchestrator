import type { ItemDetail, ItemSummary } from "../../shared/types.ts";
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

export interface ReplyCard { heading: string; note: string; did: string; yours: string; theirs: string }

/**
 * What a card that is back for its reply says (`toRead`): that there is a reply to read and nothing to decide, what
 * you answered and wrote, and what the agent said since. Null for every other card.
 */
export function replyCard({ type, options, toRead }: Pick<ItemSummary, "type" | "options" | "toRead">): ReplyCard | null {
  if (!toRead) return null;
  const { answer, message } = toRead;
  const did = answer.action === "choose" ? `You chose ${options.find((o) => o.id === answer.choice)?.label ?? answer.choice}`
    : answer.action === "accept" ? (type === "try" ? "You approved" : "You accepted") : "You asked for changes";
  return { heading: "Reply to read", note: "Nothing new to decide", did, yours: answer.text, theirs: message.text };
}

/** What the answer area says, by what the card is and whether words are written. */
export interface AnswerWords {
  /** The field's visible label (a decision's) or its accessible name only (`labelShown` false). */
  label: string;
  labelShown: boolean;
  placeholder: string;
  /** Under the field: what Enter does, or with words written on a decision, where they go. */
  hint: string;
  /** The button that sends the words as a message on the item (Discuss), and what it does. */
  ask: string;
  askTitle: string;
  /** On each option once words are written: they go with the choice. */
  optionNote: string;
}

/**
 * The answer area's words. On a decision with options the field is labelled as the place to ask a question or add a
 * comment, and its button says Ask question: a question leaves the card waiting on you, while choosing sends the words
 * as the comment on your choice, which each option and the line under the field say once words are written. Before,
 * this was a placeholder and a muted "Send message", and a founder found only the options (2026-12-19). An open
 * question's words are its answer; after an answer, words are a message; a try's or milestone's go with the verdict.
 */
export function answerWords({ type, open, answered, said, name, acceptLabel, changesLabel }: {
  type: ItemDetail["item"]["type"]; open: boolean; answered: boolean; said: boolean; name: string; acceptLabel: string; changesLabel: string;
}): AnswerWords {
  const keys = "Shift+Enter for a new line";
  if (open) {
    return { label: "Your answer", labelShown: false, placeholder: "Write your answer. Paste or drop images to show it.", hint: `Enter to answer · ${keys}`,
      ask: "Ask a question instead", askTitle: `Sends this to ${name} as a question, not your answer. The question stays with you.`, optionNote: "" };
  }
  if (answered) {
    return { label: `Write to ${name}`, labelShown: false, placeholder: `Write to ${name}…`, hint: `Enter sends it to ${name} · ${keys}`,
      ask: "Send message", askTitle: `Sends this to ${name} on this card.`, optionNote: "" };
  }
  if (type === "decide") {
    return {
      label: "Ask a question, or add a comment to your choice", labelShown: true,
      placeholder: `Ask ${name} something before you choose, or write a comment to go with your choice…`,
      hint: said ? `Choose an option to send this as your comment with it, or Ask question to send it to ${name} now without choosing.` : `Enter asks ${name} · ${keys}`,
      ask: "Ask question", askTitle: `Sends this to ${name} as a question without choosing. The card stays with you until you choose.`,
      optionNote: "sends your comment",
    };
  }
  return { label: `Write to ${name}`, labelShown: false, placeholder: `Write to ${name}, or a note for your verdict…`,
    hint: `Enter sends it to ${name} as a message · or ${acceptLabel} / ${changesLabel} with it as your note`,
    ask: "Send message", askTitle: `Sends this to ${name} on this card; it stays with you.`, optionNote: "with your note" };
}
