// One page comment as the office shows it: its conversation with everything the founder can do on it, and the facts
// around it. The team panel's rows (PageComments.tsx) and the queue across teams (CommentsQueue.tsx) draw the same parts,
// so a comment reads and answers the same in both.

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PageComment, PageCommentThread } from "../../shared/pagecomments.ts";
import { CommentTimeLine } from "./CommentTime.tsx";
import { ago } from "../format.ts";
import { sendOnEnter } from "../sendKey.ts";
import { useWritingBox } from "../writingBox.ts";
import { commentMetaView } from "../commentMeta.ts";
import { AttachedImages, Images, useAttachments } from "./Attach.tsx";
import { canCaptureScreen, captureScreen } from "../embed/images.ts";
import { chosenOption, markerLines, markerMoves } from "../markerThread.ts";
import { MarkerCard, MarkerTurn } from "./MarkerCard.tsx";

const LABEL: Record<PageComment["status"], string> = {
  held: "held in a group", queued: "queued", delivered: "delivered", working: "working", asked: "asked",
  fixed: "fixed", declined: "declined", answered: "answered", withdrawn: "withdrawn", failed: "not delivered",
};
const DELIVERY_CLASS: Record<PageComment["status"], string> = {
  held: "queued", queued: "queued", delivered: "delivered", working: "sending", asked: "sending",
  fixed: "delivered", declined: "failed", answered: "answered", withdrawn: "failed", failed: "failed",
};

/** Where on which page, briefly: its title, else the url without its scheme. */
export function pageLine(c: PageComment): string {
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
 * and Still wrong, Still unclear or Fix it after all, which sends it back with the words as what is wrong. Its list
 * keeps at most one conversation open (one field), and the field is brought into view when it opens and after each move.
 * The field takes pasted and dropped images, and 📷 a still of a screen, window or tab the founder picks (the office has no
 * page of the comment's to shoot, so the browser asks which one: the page being checked, in its own window, say); each
 * move sends them along with its words.
 *
 * What is written in it lives here, or with the caller when it passes `words`. `onActed` hears each of the founder's moves
 * that went through; `Pictures` draws the images of a line (the queue's enlarge above its own dialog).
 */
export function ConversationBody({ comment, open, words: held, onActed, Pictures = Images }: {
  comment: PageComment; open: boolean; words?: [string, (text: string) => void]; onActed?: () => void; Pictures?: (props: { ids: string[] }) => ReactNode;
}) {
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
    // A mark adds no line but changes when the comment last changed, and with it its times.
  }, [open, comment.id, comment.entryCount, comment.updatedAt]);

  const moves = markerMoves(comment);
  const own = useState("");
  const [text, setText] = held ?? own;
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
      onActed?.();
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
  /** A comment that was not delivered goes to its team again; what is in the field stays there. */
  const retry = async () => {
    if (busy) return;
    setBusy(true); setError(null);
    try { await post(`/api/page-comments/${comment.id}/retry`, {}); onActed?.(); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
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
    <>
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
              {line.images.length ? <Pictures ids={line.images} /> : null}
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
            {moves.retry ? <button type="button" className="primary" disabled={busy} onClick={() => void retry()}>{moves.retry}</button> : null}
            {/* The OK takes the field too: a note, and the images, of what was looked at. */}
            {moves.ok ? <button type="button" className="primary" disabled={busy} onClick={() => void act("verify", { verdict: "verified", ...(words ? { note: text } : {}) })}>{moves.ok}</button> : null}
            {moves.back ? <button type="button" disabled={busy} onClick={sendBack}>{moves.back.label}</button> : null}
            {canCaptureScreen() ? <button type="button" className="comment-shoot" disabled={busy || shooting} onClick={shoot} aria-label="Add a screenshot" title="Add a screenshot of a screen, window or tab">📷</button> : null}
            <button type="button" className={moves.ok || moves.retry ? undefined : "primary"} disabled={busy || !sendable} onClick={send}>{moves.sendLabel}</button>
            {error ? <span className="delivery failed" role="alert">{error}</span> : null}
          </div>
        </div>
      ) : null}
      {thread ? <CommentTimeLine tries={thread.tries} /> : null}
    </>
  );
}

/** The conversation behind its one-line summary, as a row of the team panel holds it. */
export function Conversation({ comment, open, onToggle }: { comment: PageComment; open: boolean; onToggle: (open: boolean) => void }) {
  return (
    <details className="comment-thread" open={open} onToggle={(e) => onToggle((e.target as HTMLDetailsElement).open)}>
      <summary className="muted">Conversation · {comment.entryCount} · last {comment.lastEntryFrom === "founder" ? "yours" : "the team's"} {ago(comment.lastEntryAt)}</summary>
      <ConversationBody comment={comment} open={open} />
    </details>
  );
}

/** What the page sent along in `meta`: where it was, the viewport, the owning records, and the picked record's values behind a disclosure. */
export function MetaBlock({ meta }: { meta: unknown }) {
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

/** Where a comment stands, in one line of small facts: its status and who set it, what it waits for, its page and its id. */
export function CommentFacts({ comment: c }: { comment: PageComment }) {
  return (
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
  );
}
