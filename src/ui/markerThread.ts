// PROPOSED (marker cards): a page comment's conversation as lines that may be cards, for the office (MarkerCard.tsx) and
// the page's embedded thread view (embed/thread.ts) alike, so both say the same thing about the same entry, each in its
// own look. Pure, so it is tested without a browser. It builds on the office's plain thread lines (commentThread.ts).

import type { CardType, EntryCard, PageComment, ThreadEntry } from "../shared/pagecomments.ts";
import { threadView, type ThreadLine } from "./commentThread.ts";

export interface MarkerLine extends ThreadLine {
  /** The card the entry is presented as, or null. */
  card: EntryCard | null;
  /** True for the open question whose options the founder can choose now. */
  choosable: boolean;
}

/** What a card says its entry did, in place of the plain verb. */
const CARD_VERB: Record<CardType, string> = {
  finding: "posted a finding", plan: "proposes a plan", question: "asks you to choose", check: "fixed it, please check", choice: "chose",
};
/** The card's own badge, the same words on the page and in the office. */
export const CARD_BADGE: Record<CardType, string> = {
  finding: "Finding", plan: "Plan", question: "Choose", check: "Fixed: please check", choice: "Your choice",
};

/** Each entry as a line, oldest first. `openQuestion` is the n of the question still waiting (comment.choices?.n). */
export function markerLines(entries: readonly ThreadEntry[], openQuestion: number | null = null): MarkerLine[] {
  const plain = threadView(entries);
  return entries.map((e, i) => {
    const line = plain[i]!;
    const card = e.card ?? null;
    // A question card without options is a plain question; a plan with options still asks to choose.
    const verb = !card || (card.type === "question" && !card.options.length) ? null
      : card.type === "plan" && card.options.length ? "proposes a plan to choose"
      : card.type === "choice" && card.choice ? `chose ${card.choice.label}`
      : CARD_VERB[card.type];
    const who = e.from === "founder" ? "You" : e.by ?? "The team";
    return { ...line, head: verb ? `${who} ${verb}` : line.head, card, choosable: e.kind === "question" && e.n === openQuestion && !!card?.options.length };
  });
}

/** Which option the founder chose on question entry `n`: the choice card of the answer that followed it. */
export function chosenOption(entries: readonly ThreadEntry[], n: number): string | null {
  let question: number | null = null;
  for (const e of entries) {
    if (e.kind === "question") question = e.n;
    else if (question === n && e.card?.type === "choice" && e.card.choice) return e.card.choice.id;
  }
  return null;
}

/**
 * Whose move a marker's conversation waits on, in one line from what the office stores (no model writes it):
 * the derived state, who set it, the open question's options and which side spoke last.
 */
export function markerTurn(c: Pick<PageComment, "state" | "status" | "by" | "teamName" | "choices" | "lastEntryFrom" | "landing">): { who: "founder" | "team" | "nobody"; text: string } {
  const team = c.by ?? (c.teamName || "the team");
  switch (c.state) {
    case "draft": return { who: "founder", text: "Draft: not sent yet" };
    case "open": return { who: "team", text: c.status === "failed" ? "Not delivered: retry from the office" : `Waiting for ${c.teamName || "the team"} to pick it up` };
    case "asked": return { who: "founder", text: c.choices ? `Your turn: ${team} asks you to choose` : `Your turn: ${team} asks you a question` };
    case "fixed": return { who: "founder", text: `Your turn: ${team} fixed it, check it` };
    case "declined": return { who: "founder", text: `Your turn: ${team} declined it, read why` };
    case "answered": return { who: "founder", text: `Your turn: ${team} answered, read it` };
    case "still-wrong": return { who: "team", text: `Sent back: ${team} is on it again` };
    case "done": return { who: "nobody", text: "Done" };
    default:
      if (c.landing) return { who: "team", text: `Fixed, waiting for ${c.landing.branch}` };
      return c.lastEntryFrom === "founder" ? { who: "team", text: `Waiting for ${team}'s answer` } : { who: "team", text: `${team} is on it` };
  }
}
