// The page comments one query lists, kept current: the comments queue, the badge on its button and the small window read them.

import { useCallback, useEffect, useRef, useState } from "react";
import type { PageComment } from "../../shared/pagecomments.ts";
import { reasonOf } from "../changes.ts";
import { sharedStream } from "../embed/sharedStream.ts";

/** All that is not done, as many as one read returns (the route's own limit). */
export const TODO = "done=false&limit=500";

export interface Comments { comments: PageComment[] | null; failed: boolean; reload: () => void }

/**
 * The page comments a query lists, read again after each change (null: not read at all). It listens on the office's own
 * change stream, which the page already holds, so it opens no other; one read at a time, and changes heard during one
 * read the list once more after it.
 */
export function useComments(query: string | null): Comments {
  const [comments, setComments] = useState<PageComment[] | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(() => {});
  useEffect(() => {
    // Not followed: what was read grows old, so it is not kept.
    if (query === null) { setComments(null); setFailed(false); return; }
    let alive = true;
    let reading = false;
    let again = false;
    const load = () => {
      if (reading) { again = true; return; }
      reading = true;
      void fetch(`/api/page-comments?${query}`)
        .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<{ comments: PageComment[] }>; })
        .then((out) => { if (alive) { setComments(out.comments); setFailed(false); } }, () => { if (alive) setFailed(true); })
        .finally(() => { reading = false; if (alive && again) { again = false; load(); } });
    };
    latest.current = load;
    load();
    const stop = sharedStream("/api/events", {
      type: "changed",
      // A reason that cannot be read may be anything.
      event: (data) => { const reason = reasonOf(data); if (reason === "page-comments" || reason === null) load(); },
      open: load,
    });
    return () => { alive = false; stop(); };
  }, [query]);
  const reload = useCallback(() => latest.current(), []);
  return { comments, failed, reload };
}
