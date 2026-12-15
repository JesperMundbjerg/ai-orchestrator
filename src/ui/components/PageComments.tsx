import { useEffect, useState } from "react";
import { isDoneComment, type PageComment, type PageCommentThread } from "../../shared/pagecomments.ts";
import { ago } from "../format.ts";
import { useWritingBox } from "../writingBox.ts";
import { commentMetaView, imageCaptions } from "../commentMeta.ts";
import { Images } from "./Attach.tsx";
import { chosenOption, markerLines } from "../markerThread.ts";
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
 * The founder's check of a fix: verified, or still wrong with what is wrong (that sends the same comment back to the team).
 * A decline or an answer he has not seen yet (`awaitsAck`) gets his OK the same way (verified), or goes back: "Still
 * unclear…" for an answer, "Fix it after all…" for a decline. An answer he has seen can still be sent back as unclear.
 */
function VerifyFix({ comment }: { comment: PageComment }) {
  const answered = comment.status === "answered";
  const declined = comment.status === "declined";
  const ok = comment.status === "fixed" || comment.awaitsAck !== null;
  const back = answered ? "Still unclear…" : declined ? "Fix it after all…" : "Still wrong…";
  const what = answered ? "unclear" : declined ? "wrong with leaving it" : "wrong";
  const [wrong, setWrong] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const verify = async (verdict: "verified" | "still-wrong") => {
    setBusy(true); setError(null);
    try { await post(`/api/page-comments/${comment.id}/verify`, { verdict, ...(verdict === "still-wrong" && wrong?.trim() ? { note: wrong } : {}) }); setWrong(null); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="order-verify" style={{ display: "flex", flexDirection: "column", gap: 6, margin: "6px 0" }}>
      {wrong === null ? (
        <div className="order-meta">
          {ok ? <button type="button" disabled={busy} onClick={() => void verify("verified")}>{comment.status === "fixed" ? "Verified" : "OK"}</button> : null}
          <button type="button" disabled={busy} onClick={() => setWrong("")}>{back}</button>
        </div>
      ) : (
        <>
          <textarea aria-label={`What is still ${what} with ${comment.id}`} value={wrong} onChange={(e) => setWrong(e.target.value)} placeholder={answered ? "What is still unclear?" : declined ? "Why should it be fixed after all?" : "What is still wrong?"} rows={2} style={{ width: "100%", font: "inherit" }} />
          <div className="order-meta">
            <button type="button" className="primary" disabled={busy} onClick={() => void verify("still-wrong")}>Send back</button>
            <button type="button" disabled={busy} onClick={() => setWrong(null)}>Cancel</button>
          </div>
        </>
      )}
      {error ? <span className="delivery failed">{error}</span> : null}
    </div>
  );
}

/** The lead's open question, answered here by the founder just as the page would. */
function AnswerQuestion({ comment }: { comment: PageComment }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useWritingBox(text, setText);
  const send = async () => {
    if (!text.trim()) return;
    setBusy(true); setError(null);
    try {
      await post(`/api/page-comments/${comment.id}/answer`, { text });
      setText("");
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="order-question" style={{ display: "flex", flexDirection: "column", gap: 6, margin: "6px 0" }}>
      <div><strong>{comment.by ?? "The lead"} asks:</strong> {comment.question}</div>
      {comment.choices ? <div className="muted">It offers {comment.choices.options.length} options: choose one in the conversation below, or answer in words.</div> : null}
      <textarea aria-label={`Answer the question on ${comment.id}`} {...box} placeholder="Answer for the page" rows={2} style={{ width: "100%", font: "inherit" }} />
      <div className="order-meta">
        <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => void send()}>Answer</button>
        {error ? <span className="delivery failed"> {error}</span> : null}
      </div>
    </div>
  );
}

/** The founder's free note on a comment's conversation: it reaches the lead as a message on the comment. */
function ReplyBox({ comment }: { comment: PageComment }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useWritingBox(text, setText);
  const send = async () => {
    if (!text.trim()) return;
    setBusy(true); setError(null);
    try { await post(`/api/page-comments/${comment.id}/reply`, { text }); setText(""); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
      <textarea aria-label={`Reply on ${comment.id}`} {...box} placeholder="Reply to the team on this comment" rows={2} style={{ width: "100%", font: "inherit" }} />
      <div className="order-meta">
        <button type="button" disabled={busy || !text.trim()} onClick={() => void send()}>Reply</button>
        {error ? <span className="delivery failed"> {error}</span> : null}
      </div>
    </div>
  );
}

/** The comment's whole conversation, fetched when opened and again whenever it grows: the founder's on the right, the team's on the left. */
function Conversation({ comment }: { comment: PageComment }) {
  // Open by itself while it offers options to choose (marker cards): the choice is made on its card.
  const [open, setOpen] = useState(!!comment.choices);
  const [thread, setThread] = useState<PageCommentThread | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void fetch(`/api/page-comments/${comment.id}`).then((r) => (r.ok ? r.json() : null)).then((t: PageCommentThread | null) => { if (alive && t) setThread(t); }).catch(() => {});
    return () => { alive = false; };
  }, [open, comment.id, comment.entryCount]);
  const canReply = !comment.editable && comment.status !== "withdrawn";
  return (
    <details className="comment-thread" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="muted">Conversation · {comment.entryCount} · last {comment.lastEntryFrom === "founder" ? "yours" : "the team's"} {ago(comment.lastEntryAt)}</summary>
      {thread ? (
        <div className="comment-thread-lines" style={{ display: "flex", flexDirection: "column", gap: 6, margin: "6px 0" }}>
          {markerLines(thread.entries, comment.choices?.n ?? null).map((line) => (
            <div key={line.n} className={`say ${line.side}`}>
              <div className="say-head"><span className="say-from">{line.head}</span>{line.facts.length ? ` · ${line.facts.join(" · ")}` : ""} · {ago(line.at)}</div>
              {line.card && line.card.type !== "choice" ? <MarkerCard line={line} commentId={comment.id} chosen={chosenOption(thread.entries, line.n)} /> : <>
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
      {canReply ? <ReplyBox comment={comment} /> : null}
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
      {c.status === "asked" && c.question ? <AnswerQuestion comment={c} /> : null}
      {c.status === "answered" && c.note ? <div className="order-text order-answer"><strong>{c.by ? `${c.by} answered:` : "Answered:"}</strong> {c.note}</div> : null}
      {c.status === "declined" && c.note && c.awaitsAck ? <div className="order-text order-answer"><strong>{c.by ? `${c.by} declined:` : "Declined:"}</strong> {c.note}</div> : null}
      {(c.status === "fixed" && !c.verification) || c.status === "answered" || (c.status === "declined" && c.awaitsAck) ? <VerifyFix comment={c} /> : null}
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
