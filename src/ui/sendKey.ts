import type { KeyboardEvent } from "react";

/** The hint every writing box shows, so the same keys mean the same thing everywhere. */
export const SEND_HINT = "Enter to send · Shift+Enter for a new line";

/**
 * Enter sends and Shift+Enter is a new line; ⌘/Ctrl+Enter sends too. Nothing is sent while an
 * input method is composing (Enter then confirms the candidate), and Alt+Enter is left alone.
 * Enter is always taken, so a send that has nothing to send does nothing rather than adding a
 * line: `send` decides whether it can.
 *
 * Use as `onKeyDown={sendOnEnter(send)}`; a box that handles other keys calls the handler
 * from its own `onKeyDown`.
 */
export function sendOnEnter(send: () => void) {
  return (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.altKey) return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.shiftKey && !e.metaKey && !e.ctrlKey) return;
    e.preventDefault();
    send();
  };
}

/**
 * What Enter does in a card's one writing field. Enter sends the words to the agent as a message on the item
 * (Discuss), which keeps the item with you; a choice, Accept or Needs changes is always a click, so Enter never
 * approves or chooses by accident. An open question (a decision with no options) is answered in words, so there
 * Enter answers. With nothing written, Enter does nothing.
 */
export function enterPlan({ openQuestion, text, said }: { openQuestion: boolean; text: string; said: boolean }): { action: "answer" | "discuss" | null } {
  if (openQuestion) return { action: text.trim() ? "answer" : null };
  return { action: said ? "discuss" : null };
}
