// One card look for everything the founder is shown to look at or decide: the office's items (decide, try it, review)
// and a page comment's cards (finding, plan, question, fixed please check). A card is a badge, a title, its words, its
// images and videos inline, options with the recommended one marked, and the whose-turn line (Turn, ItemThread.tsx).
// ItemDetail.tsx, Respond.tsx and MarkerCard.tsx draw with these parts; the page's embedded thread view (embed/thread.ts)
// draws the same parts in plain DOM with the page's theme.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./Card.css";
import type { CardType } from "../../shared/pagecomments.ts";
import type { ItemType } from "../../shared/types.ts";
import { VideoEvidence } from "./VideoEvidence.tsx";

/** An item's type or a page comment card's type: the badge's colour. */
export type BadgeKind = ItemType | CardType;

/** The small coloured label a card starts with: the office's type pill, for items and marker cards alike. */
export function CardBadge({ kind, children }: { kind: BadgeKind; children: ReactNode }) {
  return <span className={`type ${kind} card-badge`}>{children}</span>;
}

export interface CardMediaItem {
  id: string;
  kind: "image" | "video";
  src: string;
  caption?: string | null;
  /** A quieter second line under the caption, such as when it was captured. */
  note?: string | null;
}

/** A card's images and videos, inline: an image enlarges in a dialog, a video plays muted in place or enlarged. */
export function CardMedia({ items, label = "Attached images and videos" }: { items: readonly CardMediaItem[]; label?: string }) {
  const [zoom, setZoom] = useState<CardMediaItem | null>(null);
  if (!items.length) return null;
  return (
    <div className={`card-media${items.length === 1 ? " one" : ""}`} role="group" aria-label={label}>
      {items.map((m) => (
        <figure key={m.id}>
          {m.kind === "video" ? <VideoEvidence evidence={{ href: m.src, caption: m.caption ?? "" }} /> : (
            <button type="button" className="shot" onClick={() => setZoom(m)} aria-label={`Enlarge ${m.caption || "image"}`}>
              <img src={m.src} alt={m.caption || "Attached image"} loading="lazy" />
            </button>
          )}
          {m.caption || m.note ? <figcaption>{m.caption}{m.note ? <span className="muted">{m.note}</span> : null}</figcaption> : null}
        </figure>
      ))}
      {zoom ? <ImageZoom item={zoom} onClose={() => setZoom(null)} /> : null}
    </div>
  );
}

/** An enlarged image in the top layer, above the office's panels and dialogs; Escape, a click or Close puts it away. */
function ImageZoom({ item, onClose }: { item: CardMediaItem; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} className="image-dialog" aria-label={`Enlarged ${item.caption || "image"}`} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onKeyDown={(e) => e.stopPropagation()} onClick={onClose}>
      <button className="ghost small" autoFocus onClick={onClose}>Close image</button>
      <img src={item.src} alt={item.caption || "Attached image"} />
    </dialog>, document.body,
  );
}

export interface CardOption { id: string; label: string; consequence?: string | null }

/**
 * A card's options, the recommended one marked. With onChoose they are buttons: each name starts with its label, and
 * once the founder has written something, each says it goes with their note. Without it they are a settled list, the
 * chosen one marked.
 */
export function CardOptions({ options, recommended, reason, chosen = null, onChoose, disabled = false, withNote = false, noteLabel = "with your note", label = "Choose an answer" }: {
  options: readonly CardOption[]; recommended: string | null; reason?: string | null; chosen?: string | null;
  onChoose?: (id: string) => void; disabled?: boolean; withNote?: boolean; noteLabel?: string; label?: string;
}) {
  if (!onChoose) {
    return (
      <ol className="options settled card-options" aria-label="The options">
        {options.map((o) => (
          <li key={o.id} className={`option${recommended === o.id ? " recommended" : ""}${chosen === o.id ? " chosen" : ""}`}>
            <span className="option-label">{o.label}{recommended === o.id ? <span className="recommend-badge">Recommended</span> : null}{chosen === o.id ? <span className="chosen-badge">Chosen</span> : null}</span>
            {o.consequence ? <span className="option-consequence">{o.consequence}</span> : null}
          </li>
        ))}
      </ol>
    );
  }
  return (
    <div className="options card-options" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" disabled={disabled} className={`option${recommended === o.id ? " recommended" : ""}`} onClick={() => onChoose(o.id)}>
          <span className="option-label">{o.label}{recommended === o.id ? <span className="recommend-badge">Recommended</span> : null}</span>
          {o.consequence ? <span className="option-consequence">{o.consequence}</span> : null}
          {recommended === o.id && reason ? <span className="option-reason">{reason}</span> : null}
          {withNote ? <span className="option-note">{noteLabel}</span> : null}
        </button>
      ))}
    </div>
  );
}
