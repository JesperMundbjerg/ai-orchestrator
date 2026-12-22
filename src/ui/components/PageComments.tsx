import { useEffect, useRef, useState } from "react";
import { isDoneComment, type CommentState, type PageComment } from "../../shared/pagecomments.ts";
import { ago } from "../format.ts";
import { imageCaptions } from "../commentMeta.ts";
import { Images } from "./Attach.tsx";
import { verdictTaken, waitsOnFounder, markerMoves } from "../markerThread.ts";
import { sharedStream } from "../embed/sharedStream.ts";
import { CommentFacts, Conversation, MetaBlock, pageLine } from "./CommentThread.tsx";

// Done comments are collapsed, so fetch deep enough that they cannot push open ones out of view (the route allows 500).
const FETCH = 500;


/** One comment as a list row. */
function renderComment(c: PageComment, open: boolean, onToggle: (open: boolean) => void) {
  return (
    <li key={c.id} className="order instruction from-you">
      <div className="order-head">
        <strong>{pageLine(c)}</strong>
        {c.kind ? <span className="muted"> · {c.kind}</span> : null}
        <span className="muted"> · {ago(c.createdAt)}</span>
      </div>
      <div className="order-text">{c.text}</div>
      <MetaBlock meta={c.meta} />
      {c.images?.length ? <Images ids={c.images} captions={imageCaptions(c.images, c.meta)} /> : null}
      {c.status === "asked" && c.question ? <div className="order-text order-answer"><strong>{c.by ?? "The lead"} asks:</strong> {c.question}</div> : null}
      {c.status === "answered" && c.note ? <div className="order-text order-answer"><strong>{c.by ? `${c.by} answered:` : "Answered:"}</strong> {c.note}</div> : null}
      {c.status === "declined" && c.note && c.awaitsAck ? <div className="order-text order-answer"><strong>{c.by ? `${c.by} declined:` : "Declined:"}</strong> {c.note}</div> : null}
      <Conversation comment={c} open={open} onToggle={onToggle} />
      <CommentFacts comment={c} />
    </li>
  );
}

/**
 * A team's page comments, newest first: the office's own queue, live from its status stream. At most one comment's
 * conversation is open, so there is one field: `open`/`onOpen` let the panel around it know which (and close it), else
 * the section keeps it. A conversation opens by itself when its comment turns the founder's (the newest such turn when
 * several do at once), unless another one is open: it never takes the field from a conversation the founder is in. When
 * the founder's verdict takes the open one out of his hands (verdictTaken: done, or sent back to the team), given here or
 * on the page, the next comment waiting on the founder opens, else none does. It follows the team's comments on a stream
 * shared with the office's other tabs (sharedStream.ts) and reads the list again on each change, one read at a time.
 */
export function PageCommentsSection({ teamId, open: openProp, onOpen, onField }: {
  teamId: string;
  open?: string | null;
  onOpen?: (id: string | null) => void;
  /** Told whether the open conversation has a field, which is then the panel's one field. */
  onField?: (has: boolean) => void;
}) {
  const [comments, setComments] = useState<PageComment[]>([]);
  const [own, setOwn] = useState<string | null>(null);
  const openId = onOpen ? openProp ?? null : own;
  const setOpen = onOpen ?? setOwn;
  const current = useRef(openId);
  current.current = openId;
  const loaded = useRef(false);
  // The comments whose turn is the founder's, as last seen: one that joins them is a new turn.
  const turns = useRef(new Set<string>());
  const yours = comments.filter(waitsOnFounder)
    .sort((a, b) => (b.lastEntryAt ?? "").localeCompare(a.lastEntryAt ?? ""));
  const yoursKey = yours.map((c) => c.id).join(" ");
  const openComment = comments.find((c) => c.id === openId);
  const field = !!openComment && markerMoves(openComment).open;
  // The open comment's state as last seen, so a verdict (a change of state) is told from a comment opened as it was.
  const seen = useRef<{ id: string; state: CommentState } | null>(null);
  const before = openComment && seen.current?.id === openComment.id ? seen.current.state : null;
  const ended = !openComment || isDoneComment(openComment) || verdictTaken(before, openComment.state);
  // The open conversation while its comment is still to do: once the founder's verdict takes it out of his hands, the
  // next comment waiting on the founder opens in its place (a done one goes out of sight under "done").
  const openTodo = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded.current) return;
    const fresh = yours.filter((c) => !turns.current.has(c.id));
    turns.current = new Set(yours.map((c) => c.id));
    const id = current.current;
    if (id && openTodo.current === id && ended) setOpen(yours[0]?.id ?? null);
    else if (!id && fresh.length) setOpen(fresh[0]!.id);
    else if (id && !openComment) setOpen(null);
    openTodo.current = ended ? null : id;
  }, [yoursKey, comments.map((c) => c.id).join(" "), openId, ended]);
  useEffect(() => { seen.current = openComment ? { id: openComment.id, state: openComment.state } : null; });
  useEffect(() => { onField?.(field); }, [field]);
  const toggle = (id: string) => (isOpen: boolean) => {
    if (isOpen) { if (current.current !== id) setOpen(id); }
    else if (current.current === id) setOpen(null);
  };
  useEffect(() => {
    let alive = true;
    // One read at a time; changes heard during one read the list once more after it.
    let reading = false;
    let again = false;
    const load = () => {
      if (reading) { again = true; return; }
      reading = true;
      void fetch(`/api/page-comments?team=${encodeURIComponent(teamId)}&limit=${FETCH}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((out: { comments: PageComment[] } | null) => { if (alive && out) { loaded.current = true; setComments(out.comments); } })
        .catch(() => {})
        .finally(() => { reading = false; if (alive && again) { again = false; load(); } });
    };
    load();
    const stop = sharedStream(`/api/page-comments/events?team=${encodeURIComponent(teamId)}&limit=1`, { event: load, open: load });
    return () => { alive = false; stop(); };
  }, [teamId]);
  if (!comments.length) return null;
  const done = comments.filter(isDoneComment);
  const todo = comments.filter((c) => !isDoneComment(c));
  // Fixed, declined and answered ones left to do are the founder's to check; the rest are with the team.
  const check = todo.filter((c) => c.status === "fixed" || c.status === "declined" || c.status === "answered").length;
  const open = todo.length - check;
  const asked = todo.filter((c) => c.status === "asked").length;
  return (
    <div>
      <div className="section-label">Page comments{open ? ` · ${open} open` : ""}{asked ? ` · ${asked} asked` : ""}{check ? ` · ${check} to check` : ""}</div>
      {todo.length ? <ul className="order-list">{todo.map((c) => renderComment(c, openId === c.id, toggle(c.id)))}</ul> : null}
      {done.length ? (
        <details className="muted">
          <summary>{done.length} done</summary>
          <ul className="order-list">{done.map((c) => renderComment(c, openId === c.id, toggle(c.id)))}</ul>
        </details>
      ) : null}
    </div>
  );
}
