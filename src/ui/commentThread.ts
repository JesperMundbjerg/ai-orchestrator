// How the office shows a page comment's conversation: pure, so it is tested without a browser.
// The founder's entries sit on the right and the team's on the left, as in a team's chat (talk/chat.ts).

import type { ThreadEntry } from "../shared/pagecomments.ts";
import type { ChatSide } from "./talk/chat.ts";

export interface ThreadLine {
  n: number;
  side: Extract<ChatSide, "you" | "them">;
  /** Who did what: "You followed up", "Lead fixed", … */
  head: string;
  text: string;
  /** The fuller explanation of a fix, decline or answer, shown under its short note. */
  explain: string | null;
  images: string[];
  /** Short facts beside the head: the commit, the verdict, the comment a follow-up became. */
  facts: string[];
  url: string | null;
  at: string;
}

const VERB: Record<ThreadEntry["kind"], string> = {
  comment: "commented", "follow-up": "followed up", question: "asks", answer: "answered", reply: "replied",
  fix: "fixed it", decline: "declined", verdict: "checked the fix", withdraw: "withdrew it", move: "moved it",
};

/** Each entry as a chat line, oldest first. */
export function threadView(entries: readonly ThreadEntry[]): ThreadLine[] {
  // A verdict judges the team's last close: a fix is verified; a decline or an answer gets the founder's OK.
  let closed: ThreadEntry["kind"] | null = null;
  return entries.map((e) => {
    const founder = e.from === "founder";
    if (e.kind === "fix" || e.kind === "decline" || (e.kind === "answer" && !founder)) closed = e.kind;
    const verb = e.kind === "verdict" ? (e.verdict === "verified" ? (closed === "fix" || closed === null ? "verified it" : "said OK") : "sent it back") : VERB[e.kind] ?? "wrote";
    const facts = [
      e.kind === "fix" && e.commit ? e.commit.slice(0, 10) : null,
      e.kind === "verdict" && e.verdict === "still-wrong" && e.commit ? `judged ${e.commit.slice(0, 10)}` : null,
      e.ref ? `as ${e.ref}` : null,
    ].filter((f): f is string => !!f);
    return {
      n: e.n, side: founder ? "you" : "them", head: `${founder ? "You" : e.by ?? "The team"} ${verb}`,
      text: e.text, explain: e.explain, images: e.images, facts, url: e.url, at: e.at,
    };
  });
}
