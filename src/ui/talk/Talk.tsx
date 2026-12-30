// What people in the office say to each other and the work they hand over, as rows the team
// panel and the board both show.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Delivery, ItemTalk, Message, MessageKind, WorkState, Work, WorldAgent, WorldState, WorldTeam } from "../../shared/types.ts";
import { api } from "../api.ts";
import { leftBeforeArrival } from "../../shared/delivery.ts";
import { ago } from "../format.ts";
import { AttachedImages, Images, useAttachments } from "../components/Attach.tsx";
import { sendOnEnter } from "../sendKey.ts";
import { useWritingBox } from "../writingBox.ts";
import { WaitingMessage } from "../components/WaitingMessage.tsx";
import { atBottom, chatSide } from "./chat.ts";
import { Turn } from "../components/ItemThread.tsx";
import { replyDid } from "../itemThread.ts";
import { agentTurn } from "../turn.ts";

const DELIVERY_LABEL = { queued: "waiting until free", sending: "typing…", delivered: "took it up", failed: "not delivered" } as const;
/** A message its session has been given waits to be read until the session says so. */
const deliveryStep = (d: Delivery | undefined) => (d?.onItsWay ? "on-its-way" : d?.state ?? null);
const deliveryLabel = (d: Delivery): string => (d.onItsWay ? "waiting to be read" : DELIVERY_LABEL[d.state]);

/** Between the sender and the people it went to: "Karl hands over to Agnes". */
const VERB: Record<MessageKind, string> = { instruction: "to", message: "to", handoff: "hands over to", review: "reviewed the work of" };

export const WORK_LABEL: Record<WorkState, string> = { in_review: "in review", accepted: "accepted", changes_requested: "changes requested" };

/** The messages a team took part in: addressed to it, said by a member, or heard by one. */
export function teamMessages(world: WorldState, teamId: string): Message[] {
  const members = new Set(world.agents.filter((a) => a.teamId === teamId).map((a) => a.id));
  return talkMessages(world).filter((m) => m.teamId === teamId || (m.fromAgentId && members.has(m.fromAgentId)) || m.deliveries.some((d) => members.has(d.agentId)) || m.aboutAgentIds?.some((id) => members.has(id)));
}

/** The messages an agent sent or was sent, newest first. */
export function agentMessages(world: WorldState, agentId: string): Message[] {
  return talkMessages(world).filter((m) => m.fromAgentId === agentId || m.deliveries.some((d) => d.agentId === agentId) || m.aboutAgentIds?.includes(agentId));
}

/** Include the longer-lived founder thread without duplicating rows from recent office talk. */
function talkMessages(world: WorldState): Message[] {
  return [...new Map([...world.messages, ...world.withFounder].map((m) => [m.id, m])).values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** A line of your conversation with an agent; `onItem` marks a reply or answer on one of its inbox items. */
export type TalkLine = Message & { onItem?: ItemTalk };

/**
 * You and an agent talking, oldest first: what you said, its answers and office notices concerning it, and, in the
 * same timeline, your replies and choices on its inbox items and its answers there, each linked to its item.
 */
export function conversation(world: WorldState, agentId: string): TalkLine[] {
  const said: TalkLine[] = world.withFounder.filter((m) => (m.toFounder ? m.fromAgentId === agentId || m.aboutAgentIds?.includes(agentId) : m.deliveries.some((d) => d.agentId === agentId))).reverse();
  const tasks = new Set(world.agents.find((a) => a.id === agentId)?.taskIds ?? []);
  const onItems = (world.itemTalk ?? []).filter((t) => tasks.has(t.taskId)).map((t): TalkLine => ({
    id: `item:${t.id}`, kind: "message", fromAgentId: t.message ? agentId : null, teamId: null, text: t.reply?.text ?? t.message?.text ?? "",
    images: t.reply?.images ?? [], workId: null, createdAt: t.createdAt, deliveries: [], toFounder: Boolean(t.message), onItem: t,
  }));
  return [...said, ...onItems].map((m, i) => [m, i] as const).sort(([a, i], [b, j]) => a.createdAt.localeCompare(b.createdAt) || i - j).map(([m]) => m);
}

/** Whether a message is part of your own thread: something you said, or an answer addressed to you. */
export const withMe = (m: Message) => Boolean(m.toFounder) || (!m.fromAgentId && !m.fromOffice);

/** "With me" shows only your own thread; "Everything" adds what agents said to each other. */
export type ThreadView = "me" | "all";
const VIEW_KEY = "review-inbox.thread-view";
const viewListeners = new Set<() => void>();
let view: ThreadView | null = null;

const currentView = (): ThreadView => {
  if (view === null) {
    try {
      view = localStorage.getItem(VIEW_KEY) === "all" ? "all" : "me";
    } catch {
      view = "me";
    }
  }
  return view;
};

/** The choice is one for the browser, so every thread (panels and board) follows the same toggle. */
export function useThreadView(): [ThreadView, (next: ThreadView) => void] {
  const now = useSyncExternalStore((cb) => (viewListeners.add(cb), () => void viewListeners.delete(cb)), currentView);
  const set = (next: ThreadView) => {
    view = next;
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Private windows and blocked storage: the choice still holds until the page is closed.
    }
    viewListeners.forEach((cb) => cb());
  };
  return [now, set];
}

/** The small switch at the top of a thread. */
export function ThreadToggle() {
  const [now, set] = useThreadView();
  return (
    <span className="thread-toggle" role="group" aria-label="Which messages to show">
      <button type="button" aria-pressed={now === "me"} onClick={() => set("me")}>With me</button>
      <button type="button" aria-pressed={now === "all"} onClick={() => set("all")}>Everything</button>
    </span>
  );
}

/** The quiet line where agent-to-agent talk was left out, with a way to show it. */
export function HiddenLine({ count }: { count: number }) {
  const [now, set] = useThreadView();
  if (now !== "me" || !count) return null;
  return (
    <div className="muted small-note hidden-line">
      {count} {count === 1 ? "message" : "messages"} between agents hidden · <button type="button" className="link" onClick={() => set("all")}>Show</button>
    </div>
  );
}

/** Work a team handed over or has to review, open work first. */
export function teamWork(world: WorldState, teamId: string): Work[] {
  return world.work.filter((w) => w.toTeamId === teamId || w.fromTeamId === teamId);
}

/** Long text folded to a few lines with a fade and a toggle; text that fits shows no toggle. */
function Clamp({ text, className }: { text: string; className: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // Folded is the resting state, so measure against it; open keeps whatever was found.
    const measure = () => !open && setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [text, open]);
  return (
    <>
      <div ref={box} className={`${className} clamp${open ? "" : " folded"}${long && !open ? " faded" : ""}`}>{text}</div>
      {long ? <button type="button" className="ghost small clamp-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Show more"}</button> : null}
    </>
  );
}

export function MessageRow({ message, agents }: { message: Message; agents: Map<string, WorldAgent> }) {
  const [error, setError] = useState<string | null>(null);
  const from = message.fromAgentId ? (agents.get(message.fromAgentId)?.name ?? "someone who left") : message.fromOffice ? "The office" : "You";
  const mine = !message.fromAgentId && !message.fromOffice;
  const to = message.toFounder ? "you" : message.deliveries.map((d) => agents.get(d.agentId)?.name ?? "someone").join(", ");
  const failure = message.deliveries.find((d) => d.error && !leftBeforeArrival(d, agents.get(d.agentId)))?.error;
  return (
    <li className={`order ${message.kind}${message.toFounder ? " to-you" : mine ? " from-you" : ""}`}>
      <div className="order-head">
        {message.toFounder ? <span className="for-you">{message.fromOffice ? "notice to you" : "answer to you"}</span> : mine ? <span className="for-you mine">you said</span> : null}
        {message.allLeads ? <span className="for-you mine">All-leads broadcast</span> : null}
        <strong>{from}</strong>
        <span className="muted"> {VERB[message.kind]} {to}</span>
        <span className="muted"> · {ago(message.createdAt)}</span>
      </div>
      {/* Anything said to or by you is shown whole; only agents' talk to each other folds. */}
      {message.toFounder || !message.fromAgentId ? (message.text ? <div className="order-text">{message.text}</div> : null) : <Clamp text={message.text} className="order-text" />}
      <Images ids={message.images} />
      <WaitingMessage message={message} />
      <Deliveries message={message} agents={agents} onError={setError} />
      {failure ? <div className="warn small-note">{failure}</div> : null}
      {error ? <div className="warn small-note">{error}</div> : null}
    </li>
  );
}

/** How far a message got with each recipient, with Retry where it was not delivered. */
function Deliveries({ message, agents, onError }: { message: Message; agents: Map<string, WorldAgent>; onError: (error: string) => void }) {
  if (!message.deliveries.length) return null;
  return (
    <div className="order-meta">
      {message.deliveries.map((d) => (
        <span key={d.agentId} className={`delivery ${d.state}`} title={d.error ?? undefined}>
          {agents.get(d.agentId)?.name ?? "someone"}: {leftBeforeArrival(d, agents.get(d.agentId)) ? "left before it arrived" : deliveryLabel(d)}
          {d.state === "failed" && !leftBeforeArrival(d, agents.get(d.agentId)) ? (
            <button className="ghost small" onClick={() => void api.retryDelivery(message.id, d.agentId).catch((e: Error) => onError(e.message))}>Retry</button>
          ) : null}
        </span>
      ))}
    </div>
  );
}

/**
 * One message in a team's chat: yours a tinted bubble on the right, an agent's a plain one on the
 * left under its sender's name, the office's a quiet centred line. It carries what MessageRow
 * does: who to, when, the whole text (agents' talk to each other folds), pictures, how far it
 * got with each recipient and Retry.
 */
export function ChatMessage({ message, agents }: { message: Message; agents: Map<string, WorldAgent> }) {
  const [error, setError] = useState<string | null>(null);
  const side = chatSide(message);
  const from = message.fromAgentId ? (agents.get(message.fromAgentId)?.name ?? "someone who left") : side === "office" ? "The office" : "You";
  const to = message.toFounder ? "you" : message.deliveries.map((d) => agents.get(d.agentId)?.name ?? "someone").join(", ");
  const failure = message.deliveries.find((d) => d.error && !leftBeforeArrival(d, agents.get(d.agentId)))?.error;
  // Between agents: not addressed to you, so a plainer bubble than an answer to you.
  const among = side === "them" && !message.toFounder;
  return (
    <li className={`say ${side} ${message.kind}${among ? " among" : ""}`}>
      <div className="say-head">
        {message.toFounder ? <span className="for-you">{side === "office" ? "notice to you" : "answer to you"}</span> : null}
        {message.allLeads ? <span className="for-you mine">All-leads broadcast</span> : null}
        <strong className="say-from">{from}</strong>
        {message.toFounder ? "" : ` ${VERB[message.kind]} ${to || "nobody"}`}
        {" · "}{ago(message.createdAt)}
      </div>
      {side === "them" && !message.toFounder ? <Clamp text={message.text} className="say-text" /> : message.text ? <div className="say-text">{message.text}</div> : null}
      <Images ids={message.images} />
      <WaitingMessage message={message} />
      <Deliveries message={message} agents={agents} onError={setError} />
      {failure ? <div className="warn small-note">{failure}</div> : null}
      {error ? <div className="warn small-note">{error}</div> : null}
    </li>
  );
}

/**
 * A scrolled chat that rests at its newest line: it opens at the bottom, follows new messages and
 * pictures loading while it is there, and stays put when scrolled up to read. Sending your own
 * message brings it back down. A scroll that comes with a size change (the window narrowed, a phone turned) is
 * the browser's, not yours, and does not count as scrolling up. `reset` (the agent or team shown) starts again at the bottom.
 */
export function useStickToBottom(reset: string, newest: Message | undefined) {
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const size = useRef("");
  /** Whether the box or what is in it changed size since last asked. */
  const resized = (el: HTMLElement) => {
    const before = size.current;
    size.current = `${el.clientWidth} ${el.clientHeight} ${el.scrollHeight}`;
    return size.current !== before;
  };
  const pin = () => {
    const el = box.current;
    if (!el) return;
    resized(el);
    if (stuck.current) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(() => {
    stuck.current = true;
    pin();
  }, [reset]);
  useLayoutEffect(() => {
    if (newest && chatSide(newest) === "you") stuck.current = true;
    pin();
  }, [newest?.id]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onScroll = () => {
      if (!resized(el)) stuck.current = atBottom(el);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    // Content growing (a message, a picture, page comments loading above) or the box shrinking (a longer draft).
    const watch = new ResizeObserver(pin);
    watch.observe(el);
    if (body.current) watch.observe(body.current);
    return () => (el.removeEventListener("scroll", onScroll), watch.disconnect());
  }, []);
  return { box, body };
}

export function WorkRow({ work, world, agents }: { work: Work; world: WorldState; agents: Map<string, WorldAgent> }) {
  const from = agents.get(work.fromAgentId)?.name ?? "someone who left";
  const to = world.teams.find((t) => t.id === work.toTeamId)?.name ?? "a disbanded team";
  const reviewer = work.reviewerId ? agents.get(work.reviewerId)?.name : null;
  return (
    <li className={`work ${work.state}`}>
      <div className="order-head">
        <span className={`work-state ${work.state}`}>{WORK_LABEL[work.state]}</span>
        <strong> {work.title}</strong>
        <span className="muted"> · {from} → {to}{work.round > 1 ? ` · round ${work.round}` : ""} · {ago(work.updatedAt)}</span>
      </div>
      <Clamp text={work.summary} className="order-text" />
      {work.notes ? <div className="work-notes"><span className="muted">{reviewer ?? "Reviewer"}:</span> {work.notes}</div> : null}
    </li>
  );
}

/** Your instruction to a team: typed into its first mate's (or lead's) terminal once free. */
export function TellTeam({ team, members, autoFocus = false, heading = true }: { team: WorldTeam; members: WorldAgent[]; autoFocus?: boolean; heading?: boolean }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lead = members.find((m) => m.role === "lead") ?? null;
  const box = useWritingBox(text, setText);
  const attachments = useAttachments();
  const ready = Boolean((text.trim() || attachments.ids.length) && !attachments.uploading);
  const canSend = ready && !sending && Boolean(lead);
  const send = () => {
    if (!canSend) return;
    setSending(true);
    api.instructTeam(team.id, text, attachments.ids).then(
      () => (setText(""), attachments.clear(), setError(null)),
      (e: Error) => setError(e.message),
    ).finally(() => setSending(false));
  };
  return (
    <form
      className={`instruct${attachments.dragging ? " dropping" : ""}`}
      {...attachments.drop}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {heading ? <div className="section-label">Tell {team.name}</div> : null}
      <textarea
        {...box}
        rows={heading ? 3 : 2}
        autoFocus={autoFocus}
        aria-label={heading ? undefined : `Message ${team.name}`}
        placeholder={`Write to ${team.name}…`}
        onPaste={attachments.onPaste}
        onKeyDown={(e) => {
          sendOnEnter(send)(e);
          if (e.key === "Escape") e.currentTarget.blur();
        }}
      />
      <AttachedImages attachments={attachments} />
      <div className="row">
        <button className="primary small" type="submit" disabled={!canSend}>Send to {team.name}</button>
        {!lead ? <span className="muted small-note">Nobody on it yet.</span> : null}
      </div>
      {error ? <div className="warn">{error}</div> : null}
    </form>
  );
}

/**
 * The thread between you and an agent, oldest first, newest at the bottom next to the message box.
 * The panel around it keeps the newest line in view (useStickToBottom).
 */
export function Conversation({ agent, messages, between, onOpenItem }: { agent: WorldAgent; messages: TalkLine[]; between: number; onOpenItem?: (itemId: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  // Whose move: your newest line (and how far it got), or the agent's newest answer. Office notices are neither.
  const newest = messages.findLast((m) => !m.fromOffice || m.fromAgentId);
  const mine = Boolean(newest && !newest.fromAgentId);
  const delivery = !newest || !mine ? null
    : newest.onItem?.reply ? (newest.onItem.reply.state === "delivered" ? "item-delivered" : newest.onItem.reply.state === "failed" ? "item-failed" : newest.onItem.reply.state === "stale" ? null : "item-queued")
    : deliveryStep(newest.deliveries.find((d) => d.agentId === agent.id));
  const turn = newest && !(mine && newest.onItem?.reply?.state === "stale") ? agentTurn(agent.name, { name: agent.name, status: agent.status, doing: agent.doing }, { mine, delivery, at: newest.createdAt }) : null;
  return (
    <>
      <div className="thread-head">
        <div className="section-label thread-title">You and {agent.name}</div>
        <ThreadToggle />
      </div>
      <HiddenLine count={between} />
      {messages.length ? (
    <ol className="chat" aria-label={`You and ${agent.name}`}>
      {messages.map((m) => {
        if (m.onItem) return <ItemLine key={m.id} talk={m.onItem} agent={agent} onOpenItem={onOpenItem} onError={setError} />;
        const side = chatSide(m);
        const mine = side === "you";
        const delivery = mine ? m.deliveries.find((d) => d.agentId === agent.id) : undefined;
        return (
          <li key={m.id} className={`say ${side}`}>
            <div className="say-head">
              {mine ? "You" : <>{side === "office" ? "The office" : agent.name} <span className="for-you">{side === "office" ? "notice to you" : "to you"}</span></>}
              {m.allLeads ? " · All-leads broadcast" : m.kind === "instruction" ? " to the project" : ""} · {ago(m.createdAt)}
              {delivery && delivery.state !== "delivered" ? ` · ${leftBeforeArrival(delivery, agent) ? "left before it arrived" : deliveryLabel(delivery)}` : ""}
              {delivery?.state === "failed" && !leftBeforeArrival(delivery, agent) ? <button className="ghost small" onClick={() => void api.retryDelivery(m.id, agent.id).catch((e: Error) => setError(e.message))}>Retry</button> : null}
            </div>
            {m.text ? <div className="say-text">{m.text}</div> : null}
            <Images ids={m.images} />
            <WaitingMessage message={m} agentId={agent.id} />
          </li>
        );
      })}
    </ol>
      ) : null}
      <Turn line={turn} />
      {error ? <div className="warn small-note">{error}</div> : null}
    </>
  );
}

/** A reply or an answer on one of the agent's inbox items, in its timeline: what was done, on which item (a link). */
function ItemLine({ talk, agent, onOpenItem, onError }: { talk: ItemTalk; agent: WorldAgent; onOpenItem?: (itemId: string) => void; onError: (error: string) => void }) {
  const { item, reply, message } = talk;
  const link = (
    <a className="on-item" href={`#/needs?item=${encodeURIComponent(item.id)}`} onClick={onOpenItem ? (e) => (e.preventDefault(), onOpenItem(item.id)) : undefined}>“{item.title}”</a>
  );
  if (message) {
    return (
      <li className={`say them on-item-line${message.kind === "interim" ? " interim" : ""}`}>
        <div className="say-head">
          <strong className="say-from">{agent.name}</strong> · <span className="say-did">{message.settles ? "Settled" : message.kind === "interim" ? "Progress on" : "Answered on"}</span> {link} · {ago(message.createdAt)}
        </div>
        <div className="say-text">{message.text}</div>
      </li>
    );
  }
  if (!reply) return null;
  const did = replyDid(reply, item.type, talk.choiceLabel) ?? "Discussed";
  return (
    <li className="say you on-item-line">
      <div className="say-head">
        <strong className="say-from">You</strong> · <span className="say-did">{did}</span> {link} · {ago(reply.createdAt)}
        {reply.state === "delivered" ? "" : reply.state === "failed" ? " · not delivered" : reply.state === "stale" ? " · not sent: the item changed" : ` · ${reply.error ? "not confirmed" : "not with them yet"}`}
        {reply.state === "failed" ? <button className="ghost small" onClick={() => void api.retry(reply.id).catch((e: Error) => onError(e.message))}>Retry</button> : null}
      </div>
      {reply.text ? <div className="say-text">{reply.text}</div> : null}
      <Images ids={reply.images} />
    </li>
  );
}

/** What agents said to each other about one agent: quieter than your thread, folded away when long. */
export function BetweenAgents({ messages, agents }: { messages: Message[]; agents: Map<string, WorldAgent> }) {
  const [view] = useThreadView();
  const long = messages.length > 3;
  const [open, setOpen] = useState(!long);
  if (!messages.length || view === "me") return null;
  return (
    <section className="between">
      <button type="button" className="section-label between-title" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden>{open ? "▾" : "▸"}</span> Between agents · {messages.length}
      </button>
      {open ? (
        <ul className="order-list">
          {messages.slice(0, 30).map((m) => <MessageRow key={m.id} message={m} agents={agents} />)}
        </ul>
      ) : null}
    </section>
  );
}

/** Your message to one agent: typed into its terminal once it is free. */
export function TellAgent({ agent }: { agent: WorldAgent }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useWritingBox(text, setText);
  const attachments = useAttachments();
  const ready = Boolean((text.trim() || attachments.ids.length) && !attachments.uploading);
  const canSend = ready && !sending;
  const send = () => {
    if (!canSend) return;
    setSending(true);
    api.tellAgent(agent.id, text, attachments.ids).then(
      () => (setText(""), attachments.clear(), setError(null)),
      (e: Error) => setError(e.message),
    ).finally(() => setSending(false));
  };
  return (
    <form
      className={`instruct${attachments.dragging ? " dropping" : ""}`}
      {...attachments.drop}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <textarea
        {...box}
        rows={2}
        autoFocus
        aria-label={`Message ${agent.name}`}
        placeholder={`Write to ${agent.name}…`}
        onPaste={attachments.onPaste}
        onKeyDown={(e) => {
          sendOnEnter(send)(e);
          if (e.key === "Escape") e.currentTarget.blur();
        }}
      />
      <AttachedImages attachments={attachments} />
      <div className="row">
        <button className="primary small" type="submit" disabled={!canSend}>Send</button>
        {!agent.paneId ? <span className="muted small-note">{agent.name} is not running; it waits until they are.</span> : null}
      </div>
      {error ? <div className="warn">{error}</div> : null}
    </form>
  );
}
