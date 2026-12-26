// Words the founder is writing that would be lost if this page changed to another view: a click in the small window then
// opens a tab of its own instead (DESIGN "The small window"). A field whose draft is kept (draft.ts) says `data-kept`.

import type { MiniKind } from "../../shared/miniwindow.ts";

type Field = HTMLTextAreaElement | HTMLInputElement;
/** Each field the founder was in, with what it held before they wrote. */
const before = new Map<Field, string>();

const isField = (el: unknown): el is Field =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === "text");

export function watchUnsent(): () => void {
  const on = (e: Event) => {
    const el = e.target;
    if (isField(el) && !el.closest("[data-kept]") && !written(el)) before.set(el, el.value);
  };
  document.addEventListener("focusin", on);
  return () => { document.removeEventListener("focusin", on); before.clear(); };
}

function written(el: Field): boolean {
  const was = before.get(el);
  return was !== undefined && el.value.trim() !== "" && el.value !== was;
}

function unsentWords(): boolean {
  for (const el of before.keys()) if (!el.isConnected) before.delete(el);
  return [...before.keys()].some(written);
}

/** Pasted images are never kept, wherever they are. */
const unsentImages = () => document.querySelector(".attached li") !== null;

/** What this page can open now without losing anything. In the office a card or a comment opens over what is being written. */
export function takesNow(inOffice: boolean): MiniKind[] {
  return takes(inOffice, unsentWords(), unsentImages());
}

export function takes(inOffice: boolean, words: boolean, images: boolean): MiniKind[] {
  if (!inOffice) return words || images ? [] : ["office", "item", "permission", "comment"];
  return ["office", ...(images ? [] : ["item", "comment"] as const), ...(words || images ? [] : ["permission"] as const)];
}
