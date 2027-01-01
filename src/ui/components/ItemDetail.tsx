import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { DELIVERY_LABEL } from "../../shared/harnesses.ts";
import type { Evidence, HistoryEvent, ItemDetail } from "../../shared/types.ts";
import { api } from "../api.ts";
import { actionLabel, ago, clock, deliveryLabel, TYPE_LABEL } from "../format.ts";
import { Images } from "./Attach.tsx";
import { CardBadge, CardMedia, type CardMediaItem } from "./Card.tsx";
import { ItemConversation, ReplyExcerpt } from "./ItemThread.tsx";
import { Owner } from "./Owner.tsx";
import { PageWalk } from "./PageWalk.tsx";
import { Respond } from "./Respond.tsx";
import { VideoEvidence } from "./VideoEvidence.tsx";
import { decisionAnswer, replyCard } from "./decision.ts";
import { agentName } from "../turn.ts";
import "./ItemDetail.css";

type Tab = "context" | "screenshots" | "pages" | "history";

/** The current revision's images and videos: shown on the card itself, as a marker card shows its media. */
const onCard = (e: Evidence, revision: number) => e.revision === revision && (e.kind === "image" || e.kind === "video");

/**
 * An item as a card, in the same card parts as a page comment's cards (Card.tsx): its badge, title and request, the
 * current images and videos inline, the options with the recommended one marked (Respond), the conversation with its
 * whose-turn line, and the one field that is always open. Older evidence and documents stay in the Evidence tab.
 * onDone moves on once any response to the item has been accepted; without it, onNext does. replyBar is where a try's
 * or review's reply bar goes: left out, it stays at the card's foot (sticky, as in the inbox); an office dialog passes
 * its footer, below what scrolls, so the bar is always in view and covers nothing of the card (null while that footer
 * is not there yet). A decision's options and field are part of its card and stay in it. listed: drawn as one of a list,
 * not opened, so an answered card back for its reply stays shut: its thread on screen would count as read.
 */
export function ItemDetailView({ detail, onNext, onDone, onAnswered, othersWaiting, replyBar, listed = false }: { detail: ItemDetail; onNext: (() => void) | null; onDone?: () => void; onAnswered?: () => void; othersWaiting?: boolean; replyBar?: HTMLElement | null; listed?: boolean }) {
  const { item, task, project, evidence, replies } = detail;
  const media: CardMediaItem[] = evidence.filter((e) => onCard(e, item.revision)).map((e) => ({
    id: e.id, kind: e.kind as "image" | "video", src: e.href, caption: e.caption, note: `captured ${clock(e.capturedAt)}${e.sourceRevision ? ` · ${e.sourceRevision}` : ""}`,
  }));
  const elsewhere = evidence.filter((e) => !onCard(e, item.revision));
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "context", label: "Context" },
    ...(elsewhere.length ? [{ id: "screenshots" as const, label: `${media.length ? "Earlier evidence" : "Evidence"} (${elsewhere.length})` }] : []),
    ...(item.pages.length ? [{ id: "pages" as const, label: item.pages.length > 1 ? `Pages (${item.pages.length})` : "Live preview" }] : []),
    ...(replies.length || detail.messages.length || item.revision > 1 ? [{ id: "history" as const, label: "History" }] : []),
  ];
  // A walkthrough is what the agent wants you to see first; the current images and videos are on the card already.
  const [tab, setTab] = useState<Tab>(item.pages.length > 1 ? "pages" : "context");
  const [openError, setOpenError] = useState<string | null>(null);
  const [expandedAnswer, setExpandedAnswer] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const activeTab = tabs.some((t) => t.id === tab) ? tab : "context";

  const name = agentName(task);
  const reply = replyCard({ ...item, toRead: detail.toRead });
  // Opened to read a reply: it stays open, and says so, after the read takes it out of Needs you.
  const [opened, setOpened] = useState<typeof reply>(null);
  useEffect(() => {
    if (!reply || listed) return;
    setOpened(reply);
    setExpandedAnswer(true);
  }, [reply?.theirs, listed]);
  const shown = reply ?? opened;
  const replyLine = shown ? <p className="reply-to-read"><span className="unread-pill">{shown.heading}</span> <span className="muted">{shown.note}: you answered this, and {name} has replied.</span></p> : null;

  const openConversation = () =>
    api.openConversation(task.id).then(() => setOpenError(null), (e: Error) => setOpenError(e.message));

  // A marker for agent messages you have not seen yet, on the card itself.
  const unread = detail.thread.unread ? <span className="unread-pill" title={`${agentName(task)} wrote on this; you have not seen it yet`}>{detail.thread.unread === 1 ? "1 new" : `${detail.thread.unread} new`} from {agentName(task)}</span> : null;

  // A resolved or withdrawn item takes no answer (the service refuses each, even a message): no buttons that would fail.
  const closed = item.state === "resolved" || item.state === "withdrawn";

  if (item.type === "decide") {
    const answer = decisionAnswer(detail);
    // A card back for its reply is shut only while listed, also one the agent has since closed, which has no receipt.
    const collapsed = !expandedAnswer && (reply ? listed : answer !== null);
    return (
      <article data-decision-id={item.id} className={`item item-card decision-card${collapsed ? " collapsed" : ""}`} aria-label={collapsed ? item.title : undefined} aria-labelledby={collapsed ? undefined : `question-${item.id}`}>
        {collapsed && reply ? (
          <button className="card" onClick={() => (setOpened(reply), setExpandedAnswer(true))}>
            <div className="card-top"><span className="unread-pill">{reply.heading}</span><span className="card-where">{reply.note} · {project.name}</span></div>
            <div className="card-title">{item.title}</div>
            <ReplyExcerpt reply={reply} name={name} />
          </button>
        ) : collapsed ? (
          <button className="decision-receipt" onClick={() => setExpandedAnswer(true)} title={item.title}>
            <span className="receipt-question">{item.title}</span><span className="receipt-answer">Answered: {answer}</span>{unread}<span aria-hidden>⌄</span>
          </button>
        ) : (
          <>
            <header className="decision-head">
              <p className="decision-asker"><CardBadge kind="decide">{TYPE_LABEL.decide}</CardBadge> {project.name} · {task.agent?.name ?? task.presence?.name ?? task.presence?.title ?? task.title}{unread}</p>
              <h2 id={`question-${item.id}`} tabIndex={-1}>{item.title}</h2>
              {replyLine}
              {item.request ? <Prose text={item.request} className="decision-request" /> : null}
            </header>
            <DecisionContext context={item.context} />
            <CardMedia items={media} label={`What ${agentName(task)} shows with this question`} />
            <CardDocuments evidence={evidence.filter((e) => e.revision === item.revision && (e.kind === "document" || e.kind === "url"))} />
            <ItemConversation detail={detail}>
              {(sending) => closed ? <ClosedNote detail={detail} onNext={onNext} /> : <Respond key={item.revision} detail={detail} {...sending} onNext={onNext} onDone={onDone ?? onNext ?? undefined} othersWaiting={othersWaiting} onOpenPreview={() => (setDetailsOpen(true), setTab("pages"))} onAnswered={() => { setDetailsOpen(false); setExpandedAnswer(false); setOpened(null); onAnswered?.(); }} />}
            </ItemConversation>
            {answer !== null ? <button className="link small" onClick={() => setExpandedAnswer(false)}>Collapse answer</button> : null}
          </>
        )}
        <details className="decision-details" open={detailsOpen} onToggle={(e) => setDetailsOpen(e.currentTarget.open)}>
          <summary>Details</summary>
          {detailsOpen ? <>
            <div className="item-where"><span>{task.title} · {project.name}</span><Owner task={task} />
              {task.capabilities.openConversation ? <button className="ghost small" onClick={openConversation}>Open conversation</button> : null}
            </div>
            {openError ? <p className="warn">{openError}</p> : null}
            <p className="muted small-note">Revision {item.revision} · {ago(item.updatedAt)} · {item.blocking ? "The agent is waiting on this" : "The agent carries on meanwhile"}</p>
            <p className="route-note">{DELIVERY_LABEL[task.capabilities.reply]}.</p>
            <div className="tabs" role="tablist">
              {tabs.map((t) => <button key={t.id} role="tab" aria-selected={activeTab === t.id} className={activeTab === t.id ? "tab on" : "tab"} onClick={() => setTab(t.id)}>{t.label}</button>)}
            </div>
            <div className="tab-body">
              {activeTab === "context" ? <ContextTab detail={detail} contextShown /> : null}
              {activeTab === "screenshots" ? <EvidenceTab evidence={elsewhere} revision={item.revision} /> : null}
              {activeTab === "pages" ? <PageWalk itemId={item.id} pages={item.pages} viewport={item.preview?.viewport ?? null} setup={item.preview?.setup ?? ""} /> : null}
              {activeTab === "history" ? <HistoryTab detail={detail} /> : null}
            </div>
          </> : null}
        </details>
      </article>
    );
  }

  return (
    <article className={`item item-card item-${item.type}`}>
      <header className="item-head">
        <div className="item-where">
          <span>{task.title} · {project.name}</span>
          <Owner task={task} />
          {task.capabilities.openConversation ? (
            <button className="ghost small" onClick={openConversation} title="Bring this agent's terminal to the front in herdr">
              Open conversation
            </button>
          ) : null}
        </div>
        {openError ? <div className="warn">{openError}</div> : null}
        <div className="item-kind">
          <CardBadge kind={item.type}>{TYPE_LABEL[item.type]}</CardBadge>
          {item.state === "needs_attention" ? (
            <span className={item.blocking ? "blocking" : "muted"}>{item.blocking ? "The agent is waiting on this" : "The agent carries on meanwhile"}</span>
          ) : null}
          <span className="muted">revision {item.revision} · {ago(item.updatedAt)}</span>
        </div>
        <h2>{item.title}{unread}</h2>
        {replyLine}
        {item.request ? <p className="request">{item.request}</p> : null}
      </header>

      <MilestoneSummary item={item} />
      <CardMedia items={media} label={`What ${agentName(task)} shows with this ${item.type === "try" ? "to try" : "milestone"}`} />

      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={activeTab === t.id} className={activeTab === t.id ? "tab on" : "tab"} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      <div className="tab-body">
        {activeTab === "context" ? <ContextTab detail={detail} /> : null}
        {activeTab === "screenshots" ? <EvidenceTab evidence={elsewhere} revision={item.revision} /> : null}
        {activeTab === "pages" ? <PageWalk itemId={item.id} pages={item.pages} viewport={item.preview?.viewport ?? null} setup={item.preview?.setup ?? ""} /> : null}
        {activeTab === "history" ? <HistoryTab detail={detail} /> : null}
      </div>

      <ItemConversation detail={detail}>
        {(sending) => {
          const bar = closed ? <ClosedNote detail={detail} onNext={onNext} /> : <Respond key={item.revision} detail={detail} {...sending} onNext={onNext} onDone={onDone ?? onNext ?? undefined} othersWaiting={othersWaiting} onOpenPreview={() => setTab("pages")} />;
          return replyBar === undefined ? bar : replyBar ? createPortal(bar, replyBar) : null;
        }}
      </ItemConversation>
      <p className="route-note">{DELIVERY_LABEL[task.capabilities.reply]}.</p>
    </article>
  );
}

/** In place of the answer bar on an item that takes no more answers: why, and the way on. */
function ClosedNote({ detail: { item, replies, history }, onNext }: { detail: ItemDetail; onNext: (() => void) | null }) {
  const settled = replies.some((r) => r.action === "settled" && r.revision === item.revision);
  const why = item.state === "withdrawn" ? "The agent withdrew this, so it takes no answer."
    : history.some((h) => h.kind === "item.shown_by_comments" && h.detail.revision === item.revision) ? "Its page comments show this; judge it there."
    : settled ? "Settled by your verdicts on the page comments it presents; nothing here needs you."
    : "This is handled; nothing here needs you.";
  return (
    <footer className="respond answered closed-note">
      <p className="muted small-note">{why}</p>
      {onNext ? <div className="row"><button className="primary small" onClick={onNext}>Next needing you <kbd>n</kbd></button></div> : null}
    </footer>
  );
}

/** A milestone with a `fixed` shows its short context and what was fixed as two labelled lines above the evidence; older milestones keep their context in the Context tab. */
function MilestoneSummary({ item }: { item: ItemDetail["item"] }) {
  if (item.type !== "milestone" || !item.fixed) return null;
  return (
    <dl className="brief milestone-summary" aria-label="What this milestone is">
      {item.context ? <div className="brief-row"><dt>Context</dt><dd>{item.context}</dd></div> : null}
      <div className="brief-row"><dt>Fixed</dt><dd>{item.fixed}</dd></div>
    </dl>
  );
}

/**
 * A decision's context, open above its options: what the founder needs to know to answer, never behind a disclosure.
 * Each paragraph is kept as written, line by line; a line that starts with a short label ("Why:") shows the label bold.
 */
export function DecisionContext({ context }: { context: string }) {
  if (!context.trim()) return null;
  return (
    <section className="decision-context" aria-label="What you need to know">
      {context.trim().split(/\n{2,}/).map((paragraph, i) => (
        <p key={i}>
          {paragraph.split("\n").map((line, j) => {
            const label = /^([A-Z][\w ]{0,23}):\s+(.*)$/s.exec(line);
            return <span key={j} className="decision-context-line">{label ? <><strong>{label[1]}:</strong> {label[2]}</> : line}</span>;
          })}
        </p>
      ))}
    </section>
  );
}

/** A decision's attached documents and links, each with its caption, on the card itself (images and videos are CardMedia). */
function CardDocuments({ evidence }: { evidence: Evidence[] }) {
  if (!evidence.length) return null;
  return (
    <ul className="card-documents" aria-label="Attached documents">
      {evidence.map((e) => (
        <li key={e.id}>
          <a href={e.href} target="_blank" rel="noreferrer">{e.caption || (e.kind === "url" ? e.href : "Open the attached document")}</a>
          {e.caption && e.kind === "url" ? <span className="muted">{e.href}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function ContextTab({ detail: { item, task }, contextShown = false }: { detail: ItemDetail; contextShown?: boolean }) {
  return (
    <div className="context">
      {item.context && !item.fixed && !contextShown ? <Prose text={item.context} /> : null}
      {item.check ? (
        <div className="callout">
          <div className="callout-label">What to try</div>
          <Prose text={item.check} />
        </div>
      ) : null}
      {item.recommendation ? (
        <div className="callout recommend">
          <div className="callout-label">Agent's recommendation</div>
          <Prose text={item.recommendation} />
        </div>
      ) : null}
      <Brief task={task} />
    </div>
  );
}

/** The task's compact brief: the user's own decisions stay visible and editable. */
export function Brief({ task }: { task: ItemDetail["task"] }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task);
  const rows: Array<[keyof typeof task, string]> = [
    ["objective", "Objective"],
    ["lastDecision", "Latest decision"],
    ["lastAcceptedMilestone", "Last accepted milestone"],
    ["activity", "Doing now"],
    ["nextMilestone", "Next milestone"],
  ];
  if (editing) {
    return (
      <form
        className="brief editing"
        onSubmit={(e) => {
          e.preventDefault();
          const patch = Object.fromEntries(rows.map(([k]) => [k, draft[k]]));
          void api.updateTask(task.id, patch).then(() => setEditing(false));
        }}
      >
        <div className="brief-head">Task brief</div>
        {rows.map(([key, label]) => (
          <label key={key}>
            <span>{label}</span>
            <input value={String(draft[key] ?? "")} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
          </label>
        ))}
        <div className="row">
          <button className="primary small" type="submit">Save brief</button>
          <button className="ghost small" type="button" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      </form>
    );
  }
  return (
    <dl className="brief">
      <div className="brief-head">
        Task brief
        <button className="ghost small" onClick={() => (setDraft(task), setEditing(true))}>Edit</button>
      </div>
      {rows.map(([key, label]) =>
        task[key] ? (
          <div key={key} className="brief-row">
            <dt>{label}</dt>
            <dd>{String(task[key])}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

function EvidenceTab({ evidence, revision }: { evidence: Evidence[]; revision: number }) {
  const [zoom, setZoom] = useState<Evidence | null>(null);
  return (
    <div className="evidence">
      {evidence.map((e) => (
        <figure key={e.id} className={e.revision === revision ? "" : "older"}>
          {e.kind === "video" ? <VideoEvidence evidence={e} /> : e.kind === "image" ? (
            <button className="shot" onClick={() => setZoom(e)} aria-label={`Enlarge ${e.caption || "screenshot"}`}>
              <img src={e.href} alt={e.caption} loading="lazy" />
            </button>
          ) : (
            <a className="doc" href={e.href} target="_blank" rel="noreferrer">{e.kind === "url" ? e.href : "Open document"}</a>
          )}
          <figcaption>
            {e.caption}
            <span className="muted">
              {e.revision === revision ? "" : `revision ${e.revision} · `}captured {clock(e.capturedAt)}{e.sourceRevision ? ` · ${e.sourceRevision}` : ""}
            </span>
          </figcaption>
        </figure>
      ))}
      {zoom ? (
        <div className="lightbox" role="dialog" onClick={() => setZoom(null)}>
          <img src={zoom.href} alt={zoom.caption} />
        </div>
      ) : null}
    </div>
  );
}

/** Never "You" for an answer the service made for you: Approve all, or an older automatic answer (a system event). */
function answeredBy(h: HistoryEvent): string {
  if (h.detail.autoApproved) return "Approve all";
  return h.actor === "system" ? "Answered automatically" : "You";
}

/** Everything that happened to the item, in order: the conversation reads above the answer field; this is the log. */
function HistoryTab({ detail: { item, history, replies } }: { detail: ItemDetail }) {
  const byId = new Map(replies.map((r) => [r.id, r]));
  return (
    <ol className="thread">
      {history.map((h) => {
        const reply = typeof h.detail.deliveryId === "string" ? byId.get(h.detail.deliveryId) : undefined;
        if (h.kind === "reply.queued" && reply) {
          return (
            <li key={h.id} className="msg user">
              <div className="msg-head">{answeredBy(h)} · {actionLabel(reply.action, item.type)} · {clock(h.at)} · revision {reply.revision}</div>
              {reply.choice ? <div className="msg-choice">Option {reply.choice.toUpperCase()}</div> : null}
              {reply.text ? <Prose text={reply.text} /> : null}
              <Images ids={reply.images} />
              <div className={`delivery ${reply.state}`}>{deliveryLabel(reply)}</div>
              {reply.state === "failed" ? <button className="ghost small" onClick={() => void api.retry(reply.id)}>Retry delivery</button> : null}
            </li>
          );
        }
        const text = EVENT_TEXT[h.kind];
        return text ? (
          <li key={h.id} className="msg system">
            {text(h.detail)} · {clock(h.at)}
          </li>
        ) : null;
      })}
    </ol>
  );
}

const EVENT_TEXT: Record<string, (d: Record<string, unknown>) => string> = {
  "item.submitted": () => "The agent asked",
  "item.revised": (d) => `The agent revised this to revision ${d.revision}${d.staleReplies ? "; your earlier unsent answer was held back" : ""}`,
  "reply.delivered": () => "The agent received your answer",
  "reply.failed": (d) => `Delivery failed: ${d.error}`,
  "item.snoozed": (d) => `Snoozed until ${clock(String(d.until))}`,
  "item.woke": () => "Back from snooze",
  "item.backqueued": () => "Put at the back of the queue; still waiting on you",
  "item.resolved": () => "Marked handled",
  "item.withdrawn": () => "The agent withdrew this request",
  "item.answered": () => "The agent answered on the item",
  "item.progress": () => "The agent wrote a progress line",
  "item.settled": () => "The agent settled it by your words; the options were retired",
  "item.shown_by_comments": (d) => `No card: its page comments show it (${Array.isArray(d.markers) ? d.markers.join(", ") : ""})`,
  "item.settled_by_markers": (d) => `Settled by your verdicts: you verified every marker it presents (${Array.isArray(d.markers) ? d.markers.join(", ") : ""}); not an Accept`,
};

function Prose({ text, className }: { text: string; className?: string }) {
  return (
    <div className={className ? `prose ${className}` : "prose"}>
      {text.split(/\n{2,}/).map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  );
}
