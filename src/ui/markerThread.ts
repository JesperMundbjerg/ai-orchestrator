// Marker cards: a page comment's conversation as lines that may be cards, whose move it waits on, and what the founder
// can do with its one field, for the office (PageComments.tsx, MarkerCard.tsx) and the page's embedded thread view
// (embed/thread.ts) alike, so both say the same thing about the same entry, each in its own look. Pure, so it is tested
// without a browser. It builds on the office's plain thread lines (commentThread.ts).

import type { CardType, CommentState, EntryCard, PageComment, ThreadEntry } from "../shared/pagecomments.ts";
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
    // A move reads as one line: which teams and who, then the note.
    if (e.move) return { ...line, head: `Moved from ${e.move.from} to ${e.move.to} by ${who}`, card, choosable: false };
    return { ...line, head: verb ? `${who} ${verb}` : line.head, card, choosable: e.kind === "question" && e.n === openQuestion && !!card?.options.length };
  });
}

/** Whether a card shows its badge: a question with neither options nor a title reads as a plain question; a choice is a line. */
export function showsBadge(card: EntryCard): boolean {
  return card.type !== "choice" && (card.type !== "question" || card.options.length > 0 || !!card.title);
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
export function markerTurn(c: Pick<PageComment, "state" | "by" | "teamName" | "choices" | "lastEntryFrom" | "landing" | "note">): { who: "founder" | "team" | "nobody"; text: string } {
  const team = c.by ?? (c.teamName || "the team");
  switch (c.state) {
    case "draft": return { who: "founder", text: "Draft: not sent yet" };
    case "open": return { who: "team", text: `Waiting for ${c.teamName || "the team"} to pick it up` };
    case "failed": return { who: "founder", text: `Not delivered to ${c.teamName || "the team"}${c.note ? ` (${c.note})` : ""}. Try again` };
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

/** What the founder can do on a marker's conversation, all with its one field: the same moves on the page and in the office. */
export interface MarkerMoves {
  /** False while nothing can be written: a draft not sent yet, or a withdrawn comment. */
  open: boolean;
  /** What the field's words do sent on their own (Enter, or the send button): answer an open question in words, else reply. */
  send: "answer" | "reply";
  sendLabel: "Answer" | "Reply";
  placeholder: string;
  /** While the open question offers options: choosing one sends the field's words as its note. */
  choose: boolean;
  /** Gives a comment that was not delivered to its team again (POST /api/page-comments/:id/retry); null otherwise. */
  retry: string | null;
  /** The founder's OK (verdict verified): on a fix, or on an answer or decline that waits for their look. */
  ok: string | null;
  /** Sending it back (verdict still-wrong) with the field's words, which it needs: `needs` says so. */
  back: { label: string; needs: string } | null;
}

export function markerMoves(c: Pick<PageComment, "status" | "editable" | "choices" | "verification" | "awaitsAck" | "by" | "teamName">): MarkerMoves {
  const who = c.by ?? (c.teamName || "the team");
  const open = !c.editable && c.status !== "withdrawn";
  const answering = c.status === "asked" && !c.choices;
  const fix = c.status === "fixed" && !c.verification;
  // An answer can be sent back as unclear even once seen; a decline only while it waits for the founder's look.
  const checks = fix || c.status === "answered" || (c.status === "declined" && !!c.awaitsAck);
  const back = !open || !checks ? null
    : c.status === "answered" ? { label: "Still unclear", needs: "Say what is still unclear in the field first.", why: "say what is still unclear" }
    : c.status === "declined" ? { label: "Fix it after all", needs: "Say why it should be fixed after all in the field first.", why: "say why it should be fixed after all" }
    : { label: "Still wrong", needs: "Say what is still wrong in the field first.", why: "say what is still wrong" };
  return {
    open,
    send: answering ? "answer" : "reply",
    sendLabel: answering ? "Answer" : "Reply",
    placeholder: !open ? (c.editable ? "Not with the team yet" : "Withdrawn")
      : answering ? `Answer ${who}…`
      : c.status === "asked" && c.choices ? "A note with your choice, or a reply…"
      : back ? `Reply to ${who}, or ${back.why} and send it back…`
      : `Reply to ${who}…`,
    choose: open && c.status === "asked" && !!c.choices,
    retry: c.status === "failed" ? "Try again" : null,
    ok: open && checks && (fix || !!c.awaitsAck) ? (fix ? "Looks right" : "OK") : null,
    back: back ? { label: back.label, needs: back.needs } : null,
  };
}

/**
 * Whether a comment waits on the founder: it is their turn, and they can act on it here. A draft is theirs too, but it has
 * not been sent, so nothing about it waits. The team panel opens these by itself and the queue counts them. The awaiting
 * list (shared/awaiting.ts) answers another question, what holds back a release, and leaves out a first question.
 */
export function waitsOnFounder(c: PageComment): boolean {
  return markerMoves(c).open && markerTurn(c).who === "founder";
}

/**
 * Whether the founder's verdict took a comment out of his hands, from the state it had to the one it has now: done (his
 * OK, Looks right, or withdrawn), or sent back to the team from a fix, decline or answer he was to check (Still wrong,
 * Still unclear, Fix it after all). Wherever he gave it, the page or the office, the conversation that waited on him
 * there is over for now: the office's team panel moves on to the next comment that waits on him. His answer or reply on a
 * comment the team reworks is no verdict: it stays.
 */
export function verdictTaken(before: CommentState | null, now: CommentState): boolean {
  return now === "done" || (now === "still-wrong" && (before === "fixed" || before === "declined" || before === "answered"));
}
