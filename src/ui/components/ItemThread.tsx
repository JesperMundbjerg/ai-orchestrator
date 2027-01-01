import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ItemDetail } from "../../shared/types.ts";
import { api } from "../api.ts";
import { replyDid, threadEntries, type PendingSend, type ThreadEntry } from "../itemThread.ts";
import { atBottom } from "../talk/chat.ts";
import { agentName, itemTurn, type TurnLine } from "../turn.ts";
import { Images } from "./Attach.tsx";
import type { ReplyCard } from "./decision.ts";

/** "10:42" today, "12 Dec 10:42" before; the full date and time on hover. */
export function stamp(iso: string): { text: string; title: string } {
  const at = new Date(iso);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const today = at.toDateString() === new Date().toDateString();
  return { text: today ? time : `${at.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`, title: at.toLocaleString() };
}

function Time({ at }: { at: string }) {
  const { text, title } = stamp(at);
  return <time dateTime={at} title={title}>{text}</time>;
}

/**
 * The card's conversation and its answer area together: what you send shows in the thread at once (PendingSend),
 * until the reply it became arrives with the item's next refresh.
 */
export function ItemConversation({ detail, children }: { detail: ItemDetail; children: (send: { onSending: (p: PendingSend) => void; onSendFailed: (id: string) => void }) => ReactNode }) {
  const [pending, setPending] = useState<PendingSend[]>([]);
  const live = pending.filter((p) => !detail.replies.some((r) => r.id === p.id));
  return (
    <>
      <ItemThread detail={detail} pending={live} />
      {children({ onSending: (p) => setPending((all) => [...all, p]), onSendFailed: (id) => setPending((all) => all.filter((p) => p.id !== id)) })}
    </>
  );
}

/** On a listed card that is back for a reply: what you answered and wrote, and what the agent said, as the thread's bubbles. */
export function ReplyExcerpt({ reply, name }: { reply: ReplyCard; name: string }) {
  return (
    <div className="chat">
      <div className="say you"><div className="say-head">{reply.did}</div><div className="say-text">{reply.yours}</div></div>
      <div className="say them"><div className="say-head"><strong className="say-from">{name}</strong></div><div className="say-text">{reply.theirs}</div></div>
    </div>
  );
}

const ASKS: Record<ItemDetail["item"]["type"], string> = { decide: "asks you to decide", try: "asks you to try it", milestone: "asks you to review it" };

/**
 * Your replies and choices on the right, the agent's answers on the left, each revision a quiet line between, with
 * times; the newest stays in view. It ends in the whose-turn line. Agent messages you had not seen are marked New,
 * and seen once the thread has been on screen for a moment.
 */
export function ItemThread({ detail, pending = [] }: { detail: ItemDetail; pending?: PendingSend[] }) {
  const { item, task, thread } = detail;
  const entries = threadEntries(detail, pending);
  const name = agentName(task);
  const box = useRef<HTMLOListElement>(null);
  const stuck = useRef(true);
  const [error, setError] = useState<string | null>(null);
  // What was unread when it first showed stays marked New while the card is open, though it is now seen.
  const fresh = useRef(new Set<string>());
  for (const m of detail.messages) if (!m.seenAt) fresh.current.add(m.id);
  const newest = entries.at(-1)?.id;

  useLayoutEffect(() => {
    const el = box.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [newest, entries.length]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onScroll = () => void (stuck.current = atBottom(el));
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [entries.length > 0]);

  // Seen: the thread was on screen, in a visible tab, for a moment.
  useEffect(() => {
    const el = box.current;
    if (!el || !thread.unread) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (entry?.isIntersecting && document.visibilityState === "visible") timer = setTimeout(() => void api.seen(item.id).catch(() => {}), 900);
    }, { threshold: 0.4 });
    watch.observe(el);
    return () => (clearTimeout(timer), watch.disconnect());
  }, [item.id, thread.unread]);

  // Before anything is said, the card still says whose move it is, as a marker card does.
  if (!entries.length) return item.state === "needs_attention" ? <section className="item-thread empty"><Turn line={{ text: `Your turn: ${name} ${ASKS[item.type]}`, tone: "you" }} /></section> : null;
  const turn = itemTurn(detail);
  const retry = (id: string) => void api.retry(id).then(() => setError(null), (e: Error) => setError(e.message));
  return (
    <section className="item-thread" aria-label={`Conversation with ${name}`}>
      <ol className="chat item-chat" ref={box} aria-live="polite" aria-relevant="additions">
        {entries.map((e) => <Bubble key={e.id} entry={e} detail={detail} name={name} fresh={fresh.current} onRetry={retry} />)}
      </ol>
      <Turn line={turn} onRetry={retry} />
      {error ? <div className="warn small-note" role="alert">{error}</div> : null}
    </section>
  );
}

function Bubble({ entry, detail, name, fresh, onRetry }: { entry: ThreadEntry; detail: ItemDetail; name: string; fresh: Set<string>; onRetry: (id: string) => void }) {
  const { item } = detail;
  const label = (choice: string | null) => (choice ? item.options.find((o) => o.id === choice)?.label ?? choice : null);
  if (entry.kind === "revised") {
    return <li className="say office revised"><span>{name} revised this to revision {entry.revision}</span> · <Time at={entry.at} /></li>;
  }
  if (entry.kind === "message") {
    const m = entry.message;
    return (
      <li className={`say them${m.kind === "interim" ? " interim" : ""}`}>
        <div className="say-head">
          <strong className="say-from">{name}</strong>
          {m.kind === "interim" ? <span className="say-tag">progress</span> : null}
          {m.settles ? <span className="say-tag settled">settled it</span> : null}
          {fresh.has(m.id) ? <span className="unread-pill">New</span> : null}
          {" · "}<Time at={m.createdAt} />
          {m.revision !== item.revision ? <span className="muted"> · revision {m.revision}</span> : null}
        </div>
        <div className="say-text">{m.text}</div>
      </li>
    );
  }
  if (entry.kind === "pending") {
    const p = entry.pending;
    const did = replyDid({ action: p.action, choice: null }, item.type, p.choiceLabel);
    return (
      <li className="say you pending" aria-busy="true">
        <div className="say-head"><strong className="say-from">You</strong>{did ? <span className="say-did"> · {did}</span> : null} · sending…</div>
        {p.text ? <div className="say-text">{p.text}</div> : null}
        {p.images ? <div className="muted small-note">{p.images === 1 ? "1 image" : `${p.images} images`}</div> : null}
      </li>
    );
  }
  const r = entry.reply;
  const did = replyDid(r, item.type, label(r.choice));
  return (
    <li className={`say you${r.state === "failed" ? " failed" : ""}${r.state === "stale" ? " stale" : ""}`}>
      <div className="say-head">
        <strong className="say-from">{entry.auto ? "Approve all" : "You"}</strong>
        {did ? <span className="say-did"> · {did}</span> : null}
        {" · "}<Time at={r.createdAt} />
        {r.revision !== item.revision ? <span className="muted"> · revision {r.revision}</span> : null}
      </div>
      {r.text ? <div className="say-text">{r.text}</div> : null}
      <Images ids={r.images} />
      <div className={`say-state ${r.state}`}>
        {r.state === "delivered" ? <>Delivered <Time at={r.deliveredAt ?? r.createdAt} /></>
          : r.state === "failed" ? <>Not delivered{r.error ? `: ${r.error}` : ""} <button className="ghost small" onClick={() => onRetry(r.id)}>Retry</button></>
          : r.state === "stale" ? "Not sent: the item changed first"
          : r.error ? `Sent · ${r.error}` : `Sent · not with ${name} yet`}
      </div>
    </li>
  );
}

/** The whose-turn line, at the foot of a conversation. */
export function Turn({ line, onRetry }: { line: TurnLine | null; onRetry?: (id: string) => void }) {
  if (!line) return null;
  return (
    <p className={`turn ${line.tone}`} role="status">
      <span className="turn-dot" aria-hidden />
      <span>{line.text}</span>
      {line.retry && onRetry ? <button className="ghost small" onClick={() => onRetry(line.retry!)}>Retry</button> : null}
    </p>
  );
}
