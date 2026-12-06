// How the team and agent panels lay a thread out as a chat: pure, so it can be tested without a browser.

import type { Message } from "../../shared/types.ts";

/** Your messages on the right, an agent's on the left, the office's centred between as a quiet line. */
export type ChatSide = "you" | "them" | "office";

/** Which side of the chat a message sits on. An agent's name wins over the office flag, as the sender line does. */
export function chatSide(m: Pick<Message, "fromAgentId" | "fromOffice">): ChatSide {
  return m.fromAgentId ? "them" : m.fromOffice ? "office" : "you";
}

/** Newest-first messages as a chat reads them: the latest `limit`, oldest at the top, newest at the bottom. */
export function chatOrder<T>(newestFirst: readonly T[], limit: number): T[] {
  return newestFirst.slice(0, Math.max(0, limit)).reverse();
}

/**
 * Whether a scrolled box rests at its bottom (within `slack` pixels), so a new message or a
 * picture loading should keep it there. Scrolled up to read, it is left where it is.
 */
export function atBottom(box: { scrollTop: number; scrollHeight: number; clientHeight: number }, slack = 32): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= slack;
}
