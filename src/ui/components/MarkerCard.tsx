// PROPOSED (marker cards): one card in a page comment's conversation, in the office's own look. The page's embedded
// thread view draws the same entry with the page's theme (embed/thread.ts); both read the line from commentThread.ts.

import { useState } from "react";
import "./MarkerCard.css";
import { mediaUrl, type PageComment } from "../../shared/pagecomments.ts";
import { CARD_BADGE, markerTurn, type MarkerLine } from "../markerThread.ts";

async function post(path: string, body: unknown): Promise<void> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `request failed (${res.status})`);
}

/** The card of a thread line: badge, title, its words, images and videos, and the options (choosable while the question is open). */
export function MarkerCard({ line, commentId, chosen }: { line: MarkerLine; commentId: string; chosen: string | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const card = line.card;
  if (!card || card.type === "choice") return null;
  const choose = async (option: string) => {
    setBusy(true); setError(null);
    try { await post(`/api/page-comments/${commentId}/answer`, { choice: option }); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className={`marker-card card-${card.type}`}>
      {card.type !== "question" || card.options.length || card.title ? <div className="marker-card-badge">{CARD_BADGE[card.type]}</div> : null}
      {card.title ? <h4 className="marker-card-title">{card.title}</h4> : null}
      {line.text ? <div className="say-text">{line.text}</div> : null}
      {line.explain ? <div className="say-text comment-thread-explain">{line.explain}</div> : null}
      {card.media.length ? (
        <div className="marker-card-media">
          {card.media.map((m) => (
            <figure key={m.id}>
              {m.type === "video"
                ? <video src={mediaUrl(m)} controls muted playsInline loop preload="metadata" aria-label={m.caption ?? "Attached video"} />
                : <a href={mediaUrl(m)} target="_blank" rel="noreferrer"><img src={mediaUrl(m)} alt={m.caption ?? "Attached image"} loading="lazy" /></a>}
              {m.caption ? <figcaption>{m.caption}</figcaption> : null}
            </figure>
          ))}
        </div>
      ) : null}
      {card.options.length ? (
        <ol className="marker-card-options">
          {card.options.map((o) => (
            <li key={o.id} className={`marker-card-option${card.recommend === o.id ? " recommended" : ""}${chosen === o.id ? " chosen" : ""}`}>
              <span><strong>{o.label}</strong>{card.recommend === o.id ? <span className="rec">recommended</span> : null}{o.consequence ? <span className="consequence">{o.consequence}</span> : null}</span>
              {line.choosable ? <button type="button" className={card.recommend === o.id ? "primary" : undefined} disabled={busy} onClick={() => void choose(o.id)}>Choose</button>
                : chosen === o.id ? <span className="muted">chosen</span> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {error ? <span className="delivery failed">{error}</span> : null}
    </div>
  );
}

/** Whose move the marker waits on, the same line the page shows. */
export function MarkerTurn({ comment }: { comment: PageComment }) {
  const turn = markerTurn(comment);
  return <div className={`marker-turn ${turn.who}`}>{turn.text}</div>;
}
