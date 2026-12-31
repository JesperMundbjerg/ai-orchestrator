// Time on page comments, in quiet lines: how long one took and what its captures cost (under its conversation), and
// whether fixes come faster (above the queue's list). The words are shared/pagecomments.ts's.

import { useEffect, useState } from "react";
import { paceText, tryText, type CommentTry, type FixPace } from "../../shared/pagecomments.ts";

/** The latest try the records know something of; the earlier ones on hover. */
export function CommentTimeLine({ tries }: { tries: CommentTry[] }) {
  const lines = tries.map(tryText).filter(Boolean);
  if (!lines.length) return null;
  return <p className="comment-time muted" title={lines.length > 1 ? lines.slice(0, -1).join("\n") : undefined}>{lines.at(-1)}</p>;
}

/** Read once when the queue opens: a week's median does not move while it is open. */
export function FixPaceLine() {
  const [pace, setPace] = useState<FixPace | null>(null);
  useEffect(() => {
    let alive = true;
    void fetch("/api/page-comments/pace").then((r) => (r.ok ? r.json() : null)).then((p: FixPace | null) => { if (alive) setPace(p); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const text = pace && paceText(pace);
  return text ? <p className="cq-pace muted" title={text.note}>{text.line}</p> : null;
}
