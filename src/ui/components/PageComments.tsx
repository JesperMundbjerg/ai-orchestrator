import { useEffect, useState } from "react";
import { isDoneComment, type PageComment, type PageCommentThread } from "../../shared/pagecomments.ts";
import { ago } from "../format.ts";
import { sendOnEnter } from "../sendKey.ts";
import { useWritingBox } from "../writingBox.ts";
import { commentMetaView, imageCaptions } from "../commentMeta.ts";
import { Images } from "./Attach.tsx";
import { chosenOption, markerLines, markerMoves, markerTurn } from "../markerThread.ts";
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

/**
 * The comment's conversation and its one field. The lines are fetched when it opens and again whenever it grows: the
 * founder's on the right, the team's on the left, cards in the office's card look. Under them, whose move it is, then
 * what the founder can do, all with the same field (markerMoves, the page's thread view offers the same): Enter or the
 * send button answers an open question in words, else replies; an option takes the words as its note; Looks right or OK,
 * and Still wrong, Still unclear or Fix it after all, which sends it back with the words as what is wrong. It opens by
 * itself on the founder's turn.
 */
function Conversation({ comment }: { comment: PageComment }) {
  const yours = markerTurn(comment).who === "founder";
  const [open, setOpen] = useState(yours);
  useEffect(() => { if (yours) setOpen(true); }, [yours]);
  const [thread, setThread] = useState<PageCommentThread | null>(null);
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
  const words = text.trim();
  const act = async (verb: string, body: unknown, clear = true) => {
    if (busy) return;
    setBusy(true); setError(null);
    try { await post(`/api/page-comments/${comment.id}/${verb}`, body); if (clear) setText(""); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const send = () => {
    if (!words) return;
    void act(moves.send, moves.send === "answer" ? { text } : { text, clientId: crypto.randomUUID() });
  };
  const choose = (option: string) => void act("answer", { choice: option, ...(comment.choices ? { question: comment.choices.n } : {}), ...(words ? { text } : {}) });
  const sendBack = () => {
    if (!moves.back) return;
    if (!words) { setError(moves.back.needs); box.ref.current?.focus(); return; }
    void act("verify", { verdict: "still-wrong", note: text });
  };

  return (
    <details className="comment-thread" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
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
      {moves.open ? (
        <div className="comment-composer">
          <textarea aria-label={`Reply on ${comment.id}`} {...box} placeholder={moves.placeholder} rows={2} onKeyDown={sendOnEnter(send)} />
          <div className="order-meta comment-moves">
            {moves.ok ? <button type="button" className="primary" disabled={busy} onClick={() => void act("verify", { verdict: "verified" }, false)}>{moves.ok}</button> : null}
            {moves.back ? <button type="button" disabled={busy} onClick={sendBack}>{moves.back.label}</button> : null}
            <button type="button" className={moves.ok ? undefined : "primary"} disabled={busy || !words} onClick={send}>{moves.sendLabel}</button>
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
function renderComment(c: PageComment) {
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
      <Conversation comment={c} />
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

/** A team's page comments, newest first: the office's own queue, live from its status stream. */
export function PageCommentsSection({ teamId }: { teamId: string }) {
  const [comments, setComments] = useState<PageComment[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => void fetch(`/api/page-comments?team=${encodeURIComponent(teamId)}&limit=${FETCH}`)
      .then((r) => (r.ok ? r.json() : { comments: [] }))
      .then((out: { comments: PageComment[] }) => { if (alive) setComments(out.comments); })
      .catch(() => {});
    load();
    const source = new EventSource(`/api/page-comments/events?team=${encodeURIComponent(teamId)}&limit=1`);
    source.addEventListener("comment", load);
    return () => { alive = false; source.close(); };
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
      {todo.length ? <ul className="order-list">{todo.map(renderComment)}</ul> : null}
      {done.length ? (
        <details className="muted">
          <summary>{done.length} done</summary>
          <ul className="order-list">{done.map(renderComment)}</ul>
        </details>
      ) : null}
    </div>
  );
}
