// The office's one queue of page comments, across every team and page that has the comment box: what waits on the founder
// first, what teams still work on below, done ones folded away, and beside them the page the chosen comment is on. It
// reads the same comments as the pages do (/api/page-comments) and hears of each change on the office's change stream, so
// a verdict given here or on the page shows in both.

import "./CommentsQueue.css";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { commentAddress, type PageComment } from "../../shared/pagecomments.ts";
import { reasonOf } from "../changes.ts";
import { useDraft } from "../draft.ts";
import { sharedStream } from "../embed/sharedStream.ts";
import { ago } from "../format.ts";
import { markerTurn, waitsOnFounder } from "../markerThread.ts";
import { CardMedia } from "./Card.tsx";
import { CommentPage } from "./CommentPage.tsx";
import { CommentFacts, ConversationBody, MetaBlock, pageLine } from "./CommentThread.tsx";
import { leftFounder, nextWaiting, queueSections } from "./queueOrder.ts";

/** The most of those to do one read returns (the route's own limit), and how many of the newest done ones unfold. */
const TODO_MAX = 500;
const DONE_MAX = 100;
/** Below this width the comment and its page take turns (CommentsQueue.css says the same). */
const NARROW = "(max-width: 900px)";

interface Comments { comments: PageComment[] | null; failed: boolean; reload: () => void }

/**
 * The page comments a query lists, read again after each change (null: not read at all). It listens on the office's own
 * change stream, which the page already holds, so it opens no other; one read at a time, and changes heard during one
 * read the list once more after it.
 */
function useComments(query: string | null): Comments {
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

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const on = () => setMatches(media.matches);
    on();
    media.addEventListener("change", on);
    return () => media.removeEventListener("change", on);
  }, [query]);
  return matches;
}

/** The office page's one read of the comments to do, and its one queue dialog, whichever part of the page opens it. */
export interface CommentsDesk {
  todo: Comments;
  /** Opens the queue, at this comment when one is named. */
  open: (id?: string) => void;
  dialog: ReactNode;
}
const Desk = createContext<CommentsDesk | null>(null);
export const CommentsDeskContext = Desk.Provider;

/** `live`: something on the page shows the comments, so they are read and followed; the open queue does too. */
export function useCommentsDesk(live: boolean): CommentsDesk {
  const [at, setAt] = useState<{ id: string | null } | null>(null);
  const todo = useComments(live || at ? `done=false&limit=${TODO_MAX}` : null);
  return {
    todo,
    open: (id) => setAt({ id: id ?? null }),
    dialog: at ? <CommentsQueue todo={todo} at={at} onClose={() => setAt(null)} /> : null,
  };
}

/** The office's way into the queue, with how many comments wait on the founder; live while the queue is closed too. */
export function CommentsQueueButton() {
  const desk = useContext(Desk);
  const waiting = desk?.todo.comments?.filter(waitsOnFounder).length ?? 0;
  return (
    <button className="ghost small" type="button" aria-haspopup="dialog" onClick={() => desk?.open()}
      aria-label={waiting ? `Page comments, ${waiting} waiting on you` : "Page comments"} title="Every team's page comments, beside the page they are on">
      Page comments{waiting ? <span className="cq-count">{waiting}</span> : null}
    </button>
  );
}

/**
 * The queue over the whole office, which is not drawn while a modal dialog covers it (world/Pace.tsx). One comment is
 * open at a time, in its place in the list, and its page fills the rest. The one asked for (`at`), else the one waiting longest, opens first. When the
 * founder's move takes the open one off their list (leftFounder), here or on the page, the next one waiting opens; its
 * field gets the keyboard unless the founder is in the page.
 */
function CommentsQueue({ todo, at, onClose }: { todo: Comments; at: { id: string | null }; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [unfolded, setUnfolded] = useState(false);
  const done = useComments(unfolded ? `done=true&limit=${DONE_MAX}` : null);
  const [origins, setOrigins] = useState<string[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(at.id);
  const narrow = useMedia(NARROW);
  const [view, setView] = useState<"comment" | "page">("comment");
  // On a narrow window the page loads once it is first looked at, and then stays as the founder left it.
  const [pageSeen, setPageSeen] = useState(false);
  const { waiting, teams, drafts } = useMemo(() => queueSections(todo.comments ?? []), [todo.comments]);
  const comment = [...(todo.comments ?? []), ...(done.comments ?? [])].find((c) => c.id === chosen) ?? null;
  // A comment that just left the list keeps its page up until the next one is chosen, so the frame goes over to that one
  // instead of closing in between.
  const last = useRef<PageComment | null>(null);
  if (comment || !chosen) last.current = comment;
  const shown = last.current;

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let alive = true;
    void fetch("/api/page-comments/origins").then((r) => (r.ok ? r.json() : { origins: [] }), () => ({ origins: [] }))
      .then((out: { origins: string[] }) => { if (alive) setOrigins(out.origins); });
    return () => { alive = false; };
  }, []);

  // Asked for by name, also while the queue is already open.
  useEffect(() => { if (at.id) { setChosen(at.id); setView("comment"); } }, [at]);

  // The open comment as last seen: whether it waited on the founder, and where in that list.
  const seen = useRef<{ id: string; waited: boolean; index: number } | null>(null);
  const known = useRef(new Set<string>());
  /** Where the queue itself is moving on to, rather than the founder's click. */
  const movingTo = useRef<{ id: string | null } | null>(null);
  useEffect(() => {
    if (!todo.comments) return;
    const fresh = waiting.some((c) => !known.current.has(c.id));
    known.current = new Set(waiting.map((c) => c.id));
    const was = seen.current?.id === chosen ? seen.current : null;
    const over = !chosen ? fresh : was?.waited ? leftFounder(todo.comments.find((c) => c.id === chosen)) : !comment;
    const next = over ? nextWaiting(waiting, was?.index ?? 0) : chosen;
    const index = waiting.findIndex((c) => c.id === next);
    seen.current = next ? { id: next, waited: index >= 0, index } : null;
    if (next !== chosen) { movingTo.current = { id: next }; setChosen(next); }
  }, [todo.comments, done.comments, chosen]);
  useEffect(() => {
    const moved = !!movingTo.current && movingTo.current.id === chosen;
    if (moved) movingTo.current = null;
    const row = chosen ? document.getElementById(`cq-${chosen}`) : null;
    row?.scrollIntoView({ block: "nearest" });
    // The founder is in the page when the verdict was given there: the keyboard stays theirs.
    if (!moved || document.activeElement instanceof HTMLIFrameElement) return;
    // On a touch screen the field would bring up the keyboard over the list.
    const field = matchMedia("(pointer: fine)").matches ? row?.querySelector<HTMLElement>("textarea") : null;
    (field ?? row?.querySelector<HTMLElement>("button") ?? heading.current)?.focus({ preventScroll: true });
  }, [chosen]);

  const row = (c: PageComment) => (
    <QueueRow key={c.id} comment={c} open={c.id === chosen} onToggle={() => setChosen(c.id === chosen ? null : c.id)} onActed={todo.reload} />
  );
  const section = (key: string, title: string, comments: PageComment[]): ReactNode[] =>
    comments.length ? [<h3 key={key} className="section-label">{title} · {comments.length}</h3>, ...comments.map(row)] : [];
  // With no comment open there is no page to turn to: the list shows, whatever was last picked.
  const onPage = narrow && view === "page" && !!shown;
  const showPage = !narrow || onPage;

  // React passes on the cancel of a dialog opened from inside this one (an enlarged image): that closes only itself.
  const cancel = (e: SyntheticEvent) => { if (e.target === e.currentTarget) { e.preventDefault(); onClose(); } };

  return createPortal(
    <dialog ref={dialog} className="comments-queue" aria-labelledby="cq-title" onCancel={cancel} onKeyDown={(e) => e.stopPropagation()}>
      <header className="cq-head">
        <h2 id="cq-title" ref={heading} tabIndex={-1}>Page comments</h2>
        <span className="muted" role="status">{!todo.comments ? "" : waiting.length ? `${waiting.length} waiting on you` : "Nothing is waiting on you"}</span>
        <span className="spacer" />
        {narrow ? (
          <div className="cq-switch" role="group" aria-label="Show">
            <button type="button" className="ghost small" aria-pressed={!onPage} onClick={() => setView("comment")}>Comment</button>
            <button type="button" className="ghost small" aria-pressed={onPage} disabled={!shown} onClick={() => { setView("page"); setPageSeen(true); }}>Page</button>
          </div>
        ) : null}
        <button type="button" className="ghost small" onClick={onClose}>Close</button>
      </header>
      <div className="cq-body">
        <div className="cq-list" hidden={onPage}>
          {todo.failed ? <p className="walk-fallback" role="alert">The comments could not be read{todo.comments ? "; this is how they last were" : ""}. <button type="button" className="ghost small" onClick={todo.reload}>Try again</button></p> : null}
          {!todo.comments ? (todo.failed ? null : <p className="muted">Loading…</p>) : (
            // One flat list, so a comment that moves from one part to another keeps its field and what is written in it.
            [
              ...section("waiting", "Waiting on you", waiting),
              ...section("teams", "With the teams", teams),
              ...section("drafts", "Not sent yet", drafts),
            ]
          )}
          {todo.comments && !todo.comments.length ? <p className="muted">No comment is open. A comment written on a page shows here.</p> : null}
          <details className="cq-done" onToggle={(e) => { if (e.currentTarget.open) setUnfolded(true); }}>
            <summary className="muted">Done</summary>
            {done.failed && !done.comments ? <p className="muted" role="alert">The done ones could not be read.</p>
              : !done.comments ? <p className="muted">Loading…</p>
              : !done.comments.length ? <p className="muted">None yet.</p>
              : <>
                {done.comments.length === DONE_MAX ? <p className="muted small-note">The newest {DONE_MAX}.</p> : null}
                {done.comments.map(row)}
              </>}
          </details>
        </div>
        {shown ? (
          showPage || pageSeen ? <CommentPage id={shown.id} done={shown.state === "done"} url={commentAddress(shown)} name={pageLine(shown)} origins={origins} hidden={!showPage} /> : null
        ) : <p className="cq-none muted" hidden={narrow}>Choose a comment to see its page here.</p>}
      </div>
    </dialog>,
    document.body,
  );
}

/** One comment in the queue: whose it is, where, what it says and whose turn it is; open, its conversation in place. */
function QueueRow({ comment: c, open, onToggle, onActed }: { comment: PageComment; open: boolean; onToggle: () => void; onActed: () => void }) {
  // Once opened it stays, out of sight when another is open, so images waiting to be sent are not lost by looking elsewhere.
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  const turn = markerTurn(c);
  return (
    <article id={`cq-${c.id}`} className={`cq-row${open ? " open" : ""}`}>
      <button type="button" className="cq-pick" aria-expanded={open} onClick={onToggle}>
        <span className="cq-where"><span className="cq-team">{c.teamName || "No team"}</span><span className="cq-name">{pageLine(c)}</span><span className="muted">{ago(c.lastEntryAt ?? c.createdAt)}</span></span>
        <span className="cq-text">{c.text}</span>
        {open ? null : <span className={`cq-turn ${turn.who}`}>{turn.text}</span>}
      </button>
      {opened ? <QueueTalk comment={c} open={open} onActed={onActed} /> : null}
    </article>
  );
}

/** What is written stays in this browser until it is sent, as on an item (draft.ts): closing the queue does not lose it. */
function QueueTalk({ comment, open, onActed }: { comment: PageComment; open: boolean; onActed: () => void }) {
  const words = useDraft(`comment.${comment.id}`);
  return (
    <div className="comment-thread cq-talk" hidden={!open}>
      <MetaBlock meta={comment.meta} />
      <ConversationBody comment={comment} open={open} words={words} onActed={onActed} Pictures={Pictures} />
      <CommentFacts comment={comment} />
    </div>
  );
}

/** A line's images, enlarged in a dialog of their own: the thread's plain lightbox would open under this one. */
function Pictures({ ids }: { ids: string[] }) {
  return <CardMedia items={ids.map((id) => ({ id, kind: "image", src: `/uploads/${id}` }))} />;
}
