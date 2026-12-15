// What a host page may do to one of its own comments through an embedded office view: edit, withdraw, answer, verify,
// reply and choose (marker cards). Shared by the composer (comment.ts) and the thread view (thread.ts), so
// both check the same thing first: the comment was made on the host's origin. The requests are same-origin to the office.

import { THEME_TOKENS, cleanTheme, type AcceptedEmbedMessage, type PageComment, type ThemeToken } from "../../shared/pagecomments.ts";

export async function api<T>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  const res = await fetch(path, init ? { method: init.method, headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) } : undefined);
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((out as { error?: string }).error ?? `request failed (${res.status})`);
  return out as T;
}

export type CommentAction = Extract<AcceptedEmbedMessage, { type: "edit" | "withdraw" | "answer" | "verify" | "reply" | "choose" }>;

/**
 * Acts on one comment for the host; refuses one made on another origin. Returns the comments the action touched. `images`
 * are upload ids the founder attached in the view (pasted, dropped or a 📷 screenshot): they go with a reply, an answer, a
 * choice or a verdict, never with an edit or a withdrawal.
 */
export async function actOn(accepted: CommentAction, host: string | null, images: readonly string[] = []): Promise<PageComment[]> {
  const current = await api<PageComment>(`/api/page-comments/${accepted.id}`);
  if (!host || current.origin !== host) throw new Error(`comment ${accepted.id} was not made on this page's origin`);
  const at = (verb: string) => `/api/page-comments/${accepted.id}/${verb}`;
  const attached = images.length ? { images: [...images] } : {};
  switch (accepted.type) {
    case "verify": {
      const out = await api<{ comment: PageComment; followUp: PageComment | null }>(at("verify"), { method: "POST", body: { verdict: accepted.verdict, ...(accepted.note ? { note: accepted.note } : {}), ...attached } });
      return [out.comment, ...(out.followUp ? [out.followUp] : [])];
    }
    case "choose":
      // A choice is the answer to the open question: the option, with the founder's note if they wrote one.
      return [await api<PageComment>(at("answer"), { method: "POST", body: { choice: accepted.option, ...(accepted.note ? { text: accepted.note } : {}), ...(accepted.question ? { question: accepted.question } : {}), ...attached } })];
    case "reply":
      return [await api<PageComment>(at("reply"), { method: "POST", body: { text: accepted.text, clientId: crypto.randomUUID(), ...attached } })];
    case "edit":
      return [await api<PageComment>(at("edit"), { method: "POST", body: accepted.edit })];
    case "answer":
      return [await api<PageComment>(at("answer"), { method: "POST", body: { text: accepted.text, ...attached } })];
    case "withdraw":
      return [await api<PageComment>(at("withdraw"), { method: "POST", body: accepted.note ? { note: accepted.note } : {} })];
  }
}

/** The host's theme tokens as this view's CSS custom properties; unknown tokens and unsafe values never get here (cleanTheme). */
export function applyTheme(tokens: Partial<Record<ThemeToken, string>>): void {
  const clean = cleanTheme(tokens);
  // A new theme replaces the last one: an empty one is the office's own look again.
  for (const property of Object.values(THEME_TOKENS)) document.documentElement.style.removeProperty(property);
  for (const [token, value] of Object.entries(clean) as Array<[ThemeToken, string]>) document.documentElement.style.setProperty(THEME_TOKENS[token], value);
  document.documentElement.dataset.themed = Object.keys(clean).length ? "host" : "";
}
