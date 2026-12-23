import "./mini.css";
import { ago } from "../format.ts";
import { miniView, type MiniEntry, type Waiting } from "./model.ts";

export interface MiniActions {
  onEntry: (entry: MiniEntry) => void;
  onCards: () => void;
  onComments: () => void;
  /** The founder has had the pointer on the window and moved on: what was new has been looked at. */
  onLooked: () => void;
}

/**
 * All the small window shows, in whatever size it was made (mini.css drops lines as it gets lower). `waiting` is null
 * until the lists are read; `failed`: the last read did not work, so it says these may be old.
 */
export function MiniContent({ waiting, fresh, failed, now, onEntry, onCards, onComments, onLooked }: MiniActions & {
  waiting: Waiting | null; fresh: readonly string[]; failed: boolean; now: number;
}) {
  const view = waiting ? miniView(waiting, fresh) : null;
  const empty = !!view && !view.first && !view.fresh;
  return (
    <main className={`mini${view?.fresh ? " has-new" : ""}${empty ? " is-empty" : ""}`} onPointerLeave={onLooked}>
      <div className="mini-body">
        {!view ? <p className="mini-calm">{failed ? "The office does not answer" : "Loading…"}</p>
          : empty ? <p className="mini-calm" role="status">{failed ? "The office does not answer" : "Nothing waits for you"}</p>
          : <>
            <div className="mini-counts" role="status">
              {view.counts.cards ? <button type="button" onClick={onCards}>{view.counts.cards}</button> : null}
              {view.counts.comments ? <button type="button" onClick={onComments}>{view.counts.comments}</button> : null}
              {failed ? <span className="mini-old">may be old</span> : null}
            </div>
            {view.fresh ? <Row key={view.fresh.key} entry={view.fresh} now={now} onEntry={onEntry} isNew={view.freshCount} /> : null}
            {view.first ? <Row key={view.first.key} entry={view.first} now={now} onEntry={onEntry} /> : null}
          </>}
      </div>
    </main>
  );
}

function Row({ entry, now, onEntry, isNew = 0 }: { entry: MiniEntry; now: number; onEntry: (entry: MiniEntry) => void; isNew?: number }) {
  return (
    <button type="button" className={`mini-row${isNew ? " new" : ""}`} onClick={() => onEntry(entry)} title={`${entry.title}\n${entry.from}`}>
      <span className="mini-title">{isNew ? <span className="mini-new">{isNew > 1 ? `${isNew} new` : "New"}</span> : null}{entry.title}</span>
      <span className="mini-from">{entry.label} · {entry.from} · {ago(entry.since, now)}</span>
    </button>
  );
}
