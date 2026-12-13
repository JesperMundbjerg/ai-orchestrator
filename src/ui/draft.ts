// What you were writing on an item, kept in this browser until it is sent: moving to another item, the office or a
// reload and back finds the words where you left them.

import { useCallback, useState } from "react";

const KEY = "review-inbox.draft.";

function read(itemId: string): string {
  try {
    return localStorage.getItem(KEY + itemId) ?? "";
  } catch {
    return "";
  }
}

function write(itemId: string, text: string): void {
  try {
    if (text) localStorage.setItem(KEY + itemId, text);
    else localStorage.removeItem(KEY + itemId);
  } catch {
    // Private windows and blocked storage: the draft still holds while the card is open.
  }
}

/** The draft for one item: state that also lives in localStorage, cleared by setting "". */
export function useDraft(itemId: string): [string, (text: string) => void] {
  const [text, setText] = useState(() => read(itemId));
  const set = useCallback((next: string) => {
    setText(next);
    write(itemId, next);
  }, [itemId]);
  return [text, set];
}
