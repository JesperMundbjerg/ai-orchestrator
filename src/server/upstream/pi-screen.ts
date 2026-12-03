// Pi's visible screen, read through herdr, as evidence of whether its turn is running. Captured screens
// with Pi's version are in test/fixtures/upstream/pi-*. Anything else is `unknown`: the office then keeps
// herdr's lifecycle status rather than guessing.
import { stripVTControlCharacters } from "node:util";

export type PiScreen = { kind: "working" } | { kind: "idle" } | { kind: "unknown" };

/** Pi's editor border is live turn UI, not output progress. A frozen spinner is still busy.
 * Include custom working labels, retry/compaction and narrow spinner-only borders. Only
 * inspect the bottom of the viewport, never an old quoted spinner in scrollback. */
function piWorking(text: string): boolean {
  const bottom = stripVTControlCharacters(text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-12);
  return bottom.some((line) => /^─{1,3}\s*[^─\s].*─+$/.test(line)
    || /^─{0,3}\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏](?:\s|─|$)/.test(line)
    || /^Working\.\.\./.test(line));
}

/** Pi presence can be stale, but arbitrary quiet output cannot disprove it.
 * Recognize the standard empty editor (two complete plain borders) and context footer;
 * custom, cropped, draft-filled or otherwise ambiguous screens keep the lifecycle status. */
function piIdle(text: string): boolean {
  const lines = stripVTControlCharacters(text).split(/\r?\n/).map((line) => line.trim()).slice(-16);
  const bottom = lines.findLastIndex((line) => /^─{5,}$/.test(line));
  if (bottom < 2 || !lines.slice(bottom + 1).some((line) => /\bctx\s+[\d.]+%|(?:[\d.]+%|\?)\/\d+[kKmM]?/.test(line))) return false;
  let top = bottom - 1;
  while (top >= 0 && !lines[top]) top--;
  return top < bottom - 1 && lines[top] === lines[bottom];
}

export function readPiScreen(text: string): PiScreen {
  if (piWorking(text)) return { kind: "working" };
  return piIdle(text) ? { kind: "idle" } : { kind: "unknown" };
}
