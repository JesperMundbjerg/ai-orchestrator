// Marker cards: one card in a page comment's conversation, drawn with the office's own card parts (Card.tsx), the same
// ones its items use. The page's embedded thread view draws the same entry with the page's theme (embed/thread.ts); both
// read the line from markerThread.ts.

import "./MarkerCard.css";
import { mediaUrl, type PageComment } from "../../shared/pagecomments.ts";
import { CARD_BADGE, markerTurn, showsBadge, type MarkerLine } from "../markerThread.ts";
import { CardBadge, CardMedia, CardOptions } from "./Card.tsx";
import { Turn } from "./ItemThread.tsx";

/**
 * The card of a thread line: badge, title, its words, images and videos, and the options. While its question is open the
 * options are buttons (onChoose); a choice takes whatever the founder has written in the conversation's field as its note.
 */
export function MarkerCard({ line, chosen, onChoose, busy = false, withNote = false }: {
  line: MarkerLine; chosen: string | null; onChoose?: (option: string) => void; busy?: boolean; withNote?: boolean;
}) {
  const card = line.card;
  if (!card || card.type === "choice") return null;
  return (
    <div className={`marker-card card-${card.type}`}>
      {showsBadge(card) ? <CardBadge kind={card.type}>{CARD_BADGE[card.type]}</CardBadge> : null}
      {card.title ? <h4 className="marker-card-title">{card.title}</h4> : null}
      {line.text ? <div className="say-text">{line.text}</div> : null}
      {line.explain ? <div className="say-text comment-thread-explain">{line.explain}</div> : null}
      <CardMedia items={card.media.map((m) => ({ id: m.id, kind: m.type, src: mediaUrl(m), caption: m.caption }))} />
      {card.options.length ? (
        <CardOptions options={card.options} recommended={card.recommend} chosen={chosen} disabled={busy} withNote={withNote}
          onChoose={line.choosable ? onChoose : undefined} label={card.title ? `Choose: ${card.title}` : "Choose an option"} />
      ) : null}
    </div>
  );
}

const TONE = { founder: "you", team: "them", nobody: "done" } as const;

/** Whose move the marker waits on: the same line the page shows, in the office's whose-turn look. */
export function MarkerTurn({ comment }: { comment: PageComment }) {
  const turn = markerTurn(comment);
  return <Turn line={{ text: turn.text, tone: TONE[turn.who] }} />;
}
