// What herdr types into a Claude pane for an office prompt. herdr 0.9.1 surrounds `agent prompt` text
// with a bracketed paste when the pane enables it; this framing depends on that.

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

export function claudeOfficeInput(text: string): string {
  const tag = OFFICE_TAG.exec(text)?.[0] ?? "";
  const body = text.slice(tag.length).replace(/^[ \n]/, "");
  // herdr 0.9.1 surrounds text with a paste when the pane enables it. Close that
  // paste, type only the office's tag, then paste the body with its own closing boundary.
  // The extra outer closing boundary is an empty paste, also safe when mode is off.
  return `\x1b[201~${pasteSafe(tag || UNTAGGED)} \x1b[200~${pasteSafe(body)}\x1b[201~`;
}
