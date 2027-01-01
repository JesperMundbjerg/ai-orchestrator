import { firstSentence } from "../../shared/decision.ts";
import type { InboxState, PermissionItem } from "../../shared/types.ts";
import { CardBadge } from "./Card.tsx";
import { ago, TYPE_LABEL } from "../format.ts";
import { filterCounts, SORT_EXPLANATION, type Entry, type Filter } from "../queue.ts";
import { Owner } from "./Owner.tsx";
import { PermissionQueueCard } from "./PermissionCard.tsx";
import { agentName } from "../turn.ts";
import { replyCard } from "./decision.ts";
import { ReplyExcerpt } from "./ItemThread.tsx";

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "All" },
  { id: "decide", label: "Decisions" },
  { id: "try", label: "Try it" },
  { id: "milestone", label: "Reviews" },
];

interface Props {
  state: InboxState;
  entries: Entry[];
  /** Permission requests waiting on you: under All, before the items, and in its count. */
  asking: readonly PermissionItem[];
  filter: Filter;
  onFilter: (f: Filter) => void;
  selectedId: string | null;
  projectId: string | null;
  onSelect: (itemId: string) => void;
  onSelectPermission: (permissionId: string) => void;
  onNext: () => void;
}

export function Queue({ state, entries, asking, filter, onFilter, selectedId, projectId, onSelect, onSelectPermission, onNext }: Props) {
  const items = filterCounts(state, projectId);
  const counts = { ...items, all: items.all + asking.length };
  const listed = filter === "all" ? asking : [];
  return (
    <section className="queue">
      <header className="queue-head">
        <h1>Needs you</h1>
        <button className="primary small" onClick={onNext} disabled={!entries.length}>
          Next <kbd>n</kbd>
        </button>
      </header>
      <div className="chips" role="tablist">
        {FILTERS.map((f) => (
          <button key={f.id} role="tab" aria-selected={filter === f.id} className={filter === f.id ? "chip on" : "chip"} onClick={() => onFilter(f.id)}>
            {f.label} <span className="chip-count">{counts[f.id]}</span>
          </button>
        ))}
      </div>
      <p className="sort-note">{SORT_EXPLANATION}</p>
      <ol className="cards">
        {listed.map((p) => (
          <li key={p.id}>
            <PermissionQueueCard item={p} selected={p.id === selectedId} onSelect={() => onSelectPermission(p.id)} />
          </li>
        ))}
        {entries.map((e) => (
          <li key={e.item.id}>
            <ItemCard entry={e} selected={e.item.id === selectedId} onSelect={() => onSelect(e.item.id)} />
          </li>
        ))}
      </ol>
      {!entries.length && !listed.length ? <p className="muted pad">Nothing here{filter !== "all" ? " for this filter" : ""}.</p> : null}
    </section>
  );
}

function ItemCard({ entry: { item, task, project }, selected, onSelect }: { entry: Entry; selected: boolean; onSelect: () => void }) {
  const failed = item.lastReply?.state === "failed";
  const name = agentName(task);
  // You wrote on it: the agent owes the answer, though the item stays here with you.
  const theirs = item.thread.turn === "agent";
  // Back for the agent's reply to your answer: both are shown, and there is nothing to choose.
  const reply = replyCard(item);
  return (
    <button className={`card ${selected ? "selected" : ""}`} onClick={onSelect} aria-current={selected}>
      <div className="card-top">
        <CardBadge kind={item.type}>{TYPE_LABEL[item.type]}</CardBadge>
        <span className="card-where">{task.title} · {project.name}</span>
        <span className="card-age">{ago(item.updatedAt)}</span>
      </div>
      <div className="card-body">
        <div className="card-text">
          <div className="card-title">{item.title}</div>
          {/* A decision is read whole: its request in full, unclamped, so the list never cuts off what the choice is about. */}
          {reply ? <ReplyExcerpt reply={reply} name={name} />
            : item.type === "decide" ? <div className="card-context decide-context">{item.request || item.context || task.lastDecision}</div>
            : <div className="card-context">{item.request ? firstSentence(item.request) : item.fixed ? `Fixed: ${item.fixed}` : item.context || task.lastDecision}</div>}
        </div>
        {item.thumbnail ? <img className="thumb" src={item.thumbnail} alt="" loading="lazy" /> : null}
      </div>
      <div className="card-foot">
        <Owner task={task} compact />
        {reply ? <><span className="unread-pill">{reply.heading}</span><span className="muted">{reply.note}</span></>
          : theirs ? <span className="turn-chip them">Waiting for {name}'s answer</span>
          : <span className={item.blocking ? "blocking" : "muted"}>{item.blocking ? "Agent waiting on this" : "Agent continuing"}</span>}
        {item.thread.unread && !reply ? <span className="unread-pill">{item.thread.unread === 1 ? "1 new" : `${item.thread.unread} new`} from {name}</span> : null}
        {item.videoCount ? <span className="video-badge">▶ {item.videoCount === 1 ? "Video" : `${item.videoCount} videos`}</span> : null}
        {item.revision > 1 ? <span className="muted">rev {item.revision}</span> : null}
        {item.backedAt ? <span className="muted">sent to the back</span> : null}
        {failed ? <span className="warn">Delivery failed</span> : null}
      </div>
    </button>
  );
}
