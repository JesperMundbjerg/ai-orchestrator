import { useEffect, useRef, useState } from "react";
import { isDoneComment, type CommentState, type PageComment, type PageCommentThread } from "../../shared/pagecomments.ts";
import { ago } from "../format.ts";
import { sendOnEnter } from "../sendKey.ts";
import { useWritingBox } from "../writingBox.ts";
import { commentMetaView, imageCaptions } from "../commentMeta.ts";
import { AttachedImages, Images, useAttachments } from "./Attach.tsx";
import { canCaptureScreen, captureScreen } from "../embed/images.ts";
import { chosenOption, markerLines, markerMoves, markerTurn, verdictTaken } from "../markerThread.ts";
import { sharedStream } from "../embed/sharedStream.ts";
import { MarkerCard, MarkerTurn } from "./MarkerCard.tsx";

const LABEL: Record<PageComment["status"], string> = {
  held: "held in a group", queued: "queued", delivered: "delivered", working: "working", asked: "asked",
  fixed: "fixed", declined: "declined", answered: "answered", withdrawn: "withdrawn", failed: "not delivered",
};
const DELIVERY_CLASS: Record<PageComment["status"], string> = {
  held: "queued", queued: "queued", delivered: "delivered", working: "sending", asked: "sending",
  fixed: "delivered", declined: "failed", answered: "answered", withdrawn: "failed", failed: "failed",
};
// Done comments are collapsed, so fetch deep enough that they cannot push open ones out of view (the route allows 500).
const FETCH = 500;

/** Where on which page, briefly: its title, else the url without its scheme. */
function pageLine(c: PageComment): string {
  return c.page.title ?? c.page.url?.replace(/^https?:\/\//, "") ?? c.openUrl?.replace(/^https?:\/\//, "") ?? "a page";
}

const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `request failed (${res.status})`);
};

/** Whether an element is wholly inside what its nearest scrolling ancestor (else the window) shows. */
function wholeInView(el: HTMLElement): boolean {
  let area = { top: 0, bottom: innerHeight };
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) { area = p.getBoundingClientRect(); break; }
  }
  const box = el.getBoundingClientRect();
  return box.top >= area.top && box.bottom <= area.bottom;
}

/**
 * The comment's conversation and its one field. The lines are fetched when it opens and again whenever it grows: the
 * founder's on the right, the team's on the left, cards in the office's card look. Under them, whose move it is, then
 * what the founder can do, all with the same field (markerMoves, the page's thread view offers the same): Enter or the
 * send button answers an open question in words, else replies; an option takes the words as its note; Looks right or OK,
 * and Still wrong, Still unclear or Fix it after all, which sends it back with the words as what is wrong. Its section
 * keeps at most one conversation open (one field), and the field is brought into view when it opens and after each move.
 * The field takes pasted and dropped images, and 📷 a still of a screen, window or tab the founder picks (the office has no
 * page of the comment's to shoot, so the browser asks which one: the page being checked, in its own window, say); each
 * move sends them along with its words.
 */
function Conversation({ comment, open, onToggle }: { comment: PageComment; open: boolean; onToggle: (open: boolean) => void }) {
  const [thread, setThread] = useState<PageCommentThread | null>(null);
  const composer = useRef<HTMLDivElement>(null);
  // Set when it opens and after the founder's own move; taken once the lines it waits for are drawn.
  const reveal = useRef(false);
  useEffect(() => { if (open) reveal.current = true; }, [open]);
  useEffect(() => {
    if (!open || !thread || !reveal.current) return;
    reveal.current = false;
    // Only when it is not wholly in view, and then at the bottom of what scrolls, so the lines above it stay in view. A few
    // frames, so a panel that keeps itself at its newest message while the lines lay out does not win.
    let frames = 3;
    let raf = 0;
    const show = () => {
      const el = composer.current;
      if (el && !wholeInView(el)) el.scrollIntoView({ block: "end" });
      if (--frames > 0) raf = requestAnimationFrame(show);
    };
    raf = requestAnimationFrame(show);
    return () => cancelAnimationFrame(raf);
  }, [open, thread]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void fetch(`/api/page-comments/${comment.id}`).then((r) => (r.ok ? r.json() : null)).then((t: PageCommentThread | null) => { if (alive && t) setThread(t); }).catch(() => {});
    return () => { alive = false; };
  }, [open, comment.id, comment.entryCount]);

  const moves = markerMoves(comment);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useWritingBox(text, setText);
  const attachments = useAttachments();
  const [shooting, setShooting] = useState(false);
  const words = text.trim();
  // Words, or for a reply images alone; an answer needs words.
  const sendable = !attachments.uploading && (!!words || (moves.send === "reply" && attachments.items.length > 0));
  /** Every move of the founder's sends the field's images with it; the field and the images clear once it went through. */
  const act = async (verb: string, body: Record<string, unknown>) => {
    if (busy) return;
    if (attachments.uploading) { setError("Wait for the images to finish uploading."); return; }
    setBusy(true); setError(null);
    try {
      await post(`/api/page-comments/${comment.id}/${verb}`, { ...body, ...(attachments.ids.length ? { images: attachments.ids } : {}) });
      setText(""); attachments.clear(); reveal.current = true;
    }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const send = () => {
    if (!sendable) {
      if (!words && attachments.items.length && moves.send === "answer") setError("Say the answer in words too.");
      return;
    }
    void act(moves.send, moves.send === "answer" ? { text } : { text, clientId: crypto.randomUUID() });
  };
  const choose = (option: string) => void act("answer", { choice: option, ...(comment.choices ? { question: comment.choices.n } : {}), ...(words ? { text } : {}) });
  const sendBack = () => {
    if (!moves.back) return;
    if (!words) { setError(moves.back.needs); box.ref.current?.focus(); return; }
    void act("verify", { verdict: "still-wrong", note: text });
  };
  const shoot = () => {
    setShooting(true); setError(null);
    captureScreen().then((file) => attachments.add([file]), (err: Error) => {
      // Cancelling the browser's prompt is no error worth showing.
      if (err.name !== "NotAllowedError" && err.name !== "AbortError") setError(err.message);
    }).finally(() => { setShooting(false); box.ref.current?.focus(); });
  };

  return (
    <details className="comment-thread" open={open} onToggle={(e) => onToggle((e.target as HTMLDetailsElement).open)}>
      <summary className="muted">Conversation · {comment.entryCount} · last {comment.lastEntryFrom === "founder" ? "yours" : "the team's"} {ago(comment.lastEntryAt)}</summary>
      {thread ? (
        <div className="comment-thread-lines">
          {markerLines(thread.entries, comment.choices?.n ?? null).map((line) => (
            <div key={line.n} className={`say ${line.side}`}>
              <div className="say-head"><span className="say-from">{line.head}</span>{line.facts.length ? ` · ${line.facts.join(" · ")}` : ""} · {ago(line.at)}</div>
              {line.card && line.card.type !== "choice" ? (
                <MarkerCard line={line} chosen={chosenOption(thread.entries, line.n)} busy={busy} withNote={!!words} onChoose={moves.choose ? choose : undefined} />
              ) : <>
                {line.text ? <div className="say-text">{line.text}</div> : null}
                {line.explain ? <div className="say-text comment-thread-explain">{line.explain}</div> : null}
              </>}
              {line.images.length ? <Images ids={line.images} /> : null}
              {line.url ? <a className="muted" href={line.url} target="_blank" rel="noreferrer">open</a> : null}
            </div>
          ))}
        </div>
      ) : <div className="muted">Loading…</div>}
      <MarkerTurn comment={comment} />
      {open && moves.open ? (
        <div className={`comment-composer${attachments.dragging ? " dropping" : ""}`} ref={composer} {...attachments.drop}>
          <textarea aria-label={`Reply on ${comment.id}`} {...box} placeholder={moves.placeholder} rows={2} onKeyDown={sendOnEnter(send)} onPaste={attachments.onPaste} />
          <AttachedImages attachments={attachments} />
          <div className="order-meta comment-moves">
            {/* The OK takes the field too: a note, and the images, of what was looked at. */}
            {moves.ok ? <button type="button" className="primary" disabled={busy} onClick={() => void act("verify", { verdict: "verified", ...(words ? { note: text } : {}) })}>{moves.ok}</button> : null}
            {moves.back ? <button type="button" disabled={busy} onClick={sendBack}>{moves.back.label}</button> : null}
            {canCaptureScreen() ? <button type="button" className="comment-shoot" disabled={busy || shooting} onClick={shoot} aria-label="Add a screenshot" title="Add a screenshot of a screen, window or tab">📷</button> : null}
            <button type="button" className={moves.ok ? undefined : "primary"} disabled={busy || !sendable} onClick={send}>{moves.sendLabel}</button>
            {error ? <span className="delivery failed" role="alert">{error}</span> : null}
          </div>
        </div>
      ) : null}
    </details>
  );
}

/** What the page sent along in `meta`: where it was, the viewport, the owning records, and the picked record's values behind a disclosure. */
function MetaBlock({ meta }: { meta: unknown }) {
  const view = commentMetaView(meta);
  if (!view || (!view.where && !view.viewport && !view.owners.length && !view.values)) return null;
  return (
    <dl className="comment-meta">
      {view.where ? <><dt>Where</dt><dd>{view.where}</dd></> : null}
      {view.viewport ? <><dt>Viewport</dt><dd>{view.viewport}</dd></> : null}
      {view.owners.length ? <><dt>Owners</dt><dd>{view.owners.map((o, i) => <code key={i} className="comment-meta-owner">{o}</code>)}</dd></> : null}
      {view.values ? <><dt>Values</dt><dd><details><summary>Show values</summary><pre className="comment-meta-values">{view.values}</pre></details></dd></> : null}
    </dl>
  );
}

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
      <div className="order-meta">
        <span className={`delivery ${DELIVERY_CLASS[c.status]}`} title={c.note ?? undefined}>
          {c.landing ? `fixing — waiting for ${c.landing.branch}` : LABEL[c.status]}{c.by ? ` by ${c.by}` : ""}{c.note && c.status !== "answered" && !c.awaitsAck ? `: ${c.note}` : ""}
        </span>
        {c.awaitsAck ? <span className="muted"> · waiting for your OK</span> : null}
        {c.landing ? <span className="muted" title={`Fixed in ${c.landing.commit}; it turns fixed once that commit is on origin/${c.landing.branch}`}> · {c.landing.commit.slice(0, 10)} not on {c.landing.branch} yet</span> : null}
        {c.verification ? <span className={`delivery ${c.verification === "verified" ? "delivered" : "failed"}`}>{c.verification !== "verified" ? "still wrong" : c.status === "fixed" ? "verified" : "seen"}</span> : null}
        {c.releasedWithout ? <span className="muted" title={c.releasedWithout.note ?? undefined}> · released without {ago(c.releasedWithout.at)}</span> : null}
        {c.openUrl ? <a className="muted" href={c.openUrl} target="_blank" rel="noreferrer"> open</a> : null}
        <span className="muted"> {c.id}{c.groupId ? ` · group ${c.groupId}` : ""}{c.revision ? ` · edited ${c.revision}×` : ""}{c.followsUp ? ` · follows up ${c.followsUp}` : ""}{c.followUps.length ? ` · followed up by ${c.followUps.join(", ")}` : ""}</span>
      </div>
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
  const yours = comments.filter((c) => markerMoves(c).open && markerTurn(c).who === "founder")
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
