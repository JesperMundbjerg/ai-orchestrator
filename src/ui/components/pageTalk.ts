// What the comments queue and the page in its frame say to each other, so the page opens the chosen comment itself: a
// link when the page has to load anyway, a message when it is there already. It names no project: any page of an allowed
// origin may take part, and one that never says it is ready is shown as before. Pure, so it is tested without a browser.
//   page → office  {type: "office-queue:ready", version: 1}              once per load, when its comments are there
//   office → page  {type: "office-queue:open", version: 1, id}
//   page → office  {type: "office-queue:opened", version: 1, id, ok}     ok false: done, unknown, or a newer one came first;
//                                                                      if it is still the one wanted, its link is loaded

const VERSION = 1;

/** How long the page may take to answer an `open` before the office loads the comment's link instead (ms). */
export const OPEN_MS = 5_000;

export const openMessage = (id: string) => ({ type: "office-queue:open", version: VERSION, id });

export type PageSays = { says: "ready" } | { says: "opened"; id: string; ok: boolean };

/** A message from the page as the office takes it; null for anything else. Who sent it is the caller's to check. */
export function pageSays(data: unknown): PageSays | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (m.version !== VERSION) return null;
  if (m.type === "office-queue:ready") return { says: "ready" };
  if (m.type === "office-queue:opened" && typeof m.id === "string" && typeof m.ok === "boolean") return { says: "opened", id: m.id, ok: m.ok };
  return null;
}

/**
 * An address that also names the comment to open, `?comment=pc-…`; the rest of it stays letter for letter. One that names
 * another office comment names this one instead; a `comment` that is the page's own is left alone.
 */
export function withComment(url: string, id: string | null): string {
  if (id === null) return url;
  const cut = url.indexOf("#");
  const [address, part] = cut < 0 ? [url, ""] : [url.slice(0, cut), url.slice(cut)];
  const named = /([?&]comment=)([^&]*)/.exec(address);
  if (named) return /^pc-[0-9a-z]+$/.test(named[2]!) ? address.replace(named[0], `${named[1]}${id}`) + part : url;
  return `${address}${address.includes("?") ? (/[?&]$/.test(address) ? "" : "&") : "?"}comment=${id}${part}`;
}
