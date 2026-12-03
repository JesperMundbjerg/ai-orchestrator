// What herdr types into a Claude pane for an office prompt. herdr 0.9.1 surrounds `agent prompt` text
// with a bracketed paste (`ESC[200~` … `ESC[201~`) when the pane enables it; this framing depends on that.
//
// NEVER let the pane receive an EMPTY paste, `ESC[200~ESC[201~`: Claude Code reads it as "paste the clipboard
// image" (its own Cmd+V of an image arrives that way), so every delivery would attach whatever image the
// person has on their clipboard. That is why the input below starts and ends inside a paste of its own.

/**
 * The office's tag: the first line of every prompt it composes (messages.ts), `[office · …]`, `[office notice]` or
 * `[Review inbox]`. Only it is typed; everything after it, the sender's text included, is pasted.
 */
const OFFICE_TAG = /^(?:\[office\b[^[\]\n]*\]|\[Review inbox\])/;
/** What is typed before a prompt the office wrote without a tag of its own, such as a first task or a switch brief. */
const UNTAGGED = "[office notice]";

/** Every terminal control except tab, newline and carriage return, which a paste carries as text. */
const TERMINAL_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

/**
 * A body can never close its own paste or inject keystrokes, yet still arrives: ESC becomes a
 * visible '␛' (a quoted "ESC[201~" stays readable) and any other control U+FFFD.
 */
export function pasteSafe(text: string): string {
  return text.replace(TERMINAL_CONTROL, (c) => (c === "\x1b" ? "␛" : "�"));
}

/**
 * Pasted around the typed tag and as the body when there is none. One space is not an empty paste, so Claude
 * Code inserts it as text. (Its check is on the raw length: 0, or exactly the focus reports `[I` and `[O`.)
 */
const FILLER = " ";

/** A body Claude Code would read as an empty paste (nothing, or only a focus report) gets a space after it. */
function pasted(body: string): string {
  return body === "" || body === "[I" || body === "[O" ? body + FILLER : body;
}

/**
 * The text for `herdr agent prompt`, which sends `ESC[200~` + this + `ESC[201~` + Enter. Seen by the pane:
 * a one-space paste (the wrapper's), the typed tag, then the body as a paste whose closing boundary is the
 * wrapper's own. Every paste has content, and no closing boundary is left without its opening one.
 * When the pane has not enabled bracketed paste, herdr sends the text bare and Enter would land inside the
 * body's unclosed paste. Claude Code enables the mode as it starts; a delivery to an agent still starting is queued.
 */
export function claudeOfficeInput(text: string): string {
  const tag = OFFICE_TAG.exec(text)?.[0] ?? "";
  const body = text.slice(tag.length).replace(/^[ \n]/, "");
  return `${FILLER}\x1b[201~${pasteSafe(tag || UNTAGGED)} \x1b[200~${pasteSafe(pasted(body))}`;
}
