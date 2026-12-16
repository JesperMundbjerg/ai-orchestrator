import { useEffect, useState } from "react";
import type { TranscriptHolding, TranscriptHoldings } from "../../shared/types.ts";
import { api } from "../api.ts";
import { ago } from "../format.ts";

/** Bytes as people read them: 812 B, 4.2 MB, 1.3 GB. */
export function size(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let u = 0;
  while (n >= 1000 && u < units.length - 1) (n /= 1000, u++);
  return `${u ? n.toFixed(n < 10 ? 1 : 0) : n} ${units[u]}`;
}

const SHOWN = 50;

type Finished = TranscriptHolding["projects"];

/**
 * What a purge undoes, said in the confirm. The office refuses to purge a copy a finished project points at unless the
 * request names that project (`forgo`), so this sentence and that list are made from the same projects.
 */
function consequence(projects: Finished): string {
  if (!projects.length) return "";
  const names = projects.map((p) => p.name).join(", ");
  return `\n\n${names} can then no longer resume ${projects.length === 1 ? "its" : "their"} lead's conversation (only Claude's own file, while Claude keeps it, could bring it back): reviving starts a fresh lead with a handoff.`;
}

const unique = (projects: Finished): Finished => [...new Map(projects.map((p) => [p.teamId, p])).values()];

/**
 * The office's own copies of session transcripts (founder decision 8: "until you purge it"): how much they take, each
 * session by its agent and folder, and Purge, one or all, behind a confirm that says the size and what it undoes. A purged
 * session is never copied again; Claude's own files are never touched.
 */
export function TranscriptCopies({ tick }: { tick: number }) {
  const [held, setHeld] = useState<TranscriptHoldings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [read, setRead] = useState(0);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    api.transcripts().then((h) => live && (setHeld(h), setError(null)), (e: Error) => live && setError(e.message));
    return () => void (live = false);
  }, [tick, read]);

  const purge = (target: { keys: string[] } | { all: true }, projects: Finished, question: string) => {
    if (!window.confirm(question + consequence(projects))) return;
    setBusy(true);
    api.purgeTranscripts({ ...target, forgo: projects.map((p) => p.teamId) })
      .then((r) => (setNote(`Purged ${r.purged} ${r.purged === 1 ? "copy" : "copies"}, ${size(r.bytes)}.`), setError(null)), (e: Error) => setError(e.message))
      .finally(() => (setBusy(false), setRead((n) => n + 1)));
  };
  const one = (h: TranscriptHolding) => purge({ keys: [h.key] }, h.projects,
    `Purge the office's copy of ${h.agent ?? "this session"}'s transcript${h.folder ? ` (${h.folder})` : ""}: ${size(h.bytes)}?\n\nIt is deleted and never copied again; Claude's own file is left alone.`);
  const everything = (h: TranscriptHoldings) => purge({ all: true }, unique(h.sessions.flatMap((s) => s.projects)),
    h.count === 1
      ? `Purge the one transcript copy the office keeps: ${size(h.bytes)} in all?\n\nIt is deleted and never copied again; Claude's own file is left alone.`
      : `Purge all ${h.count} transcript copies the office keeps: ${size(h.bytes)} in all?\n\nThey are deleted and never copied again; Claude's own files are left alone.`);

  return (
    <section className="settings-section transcript-copies">
      <h2>Transcript copies</h2>
      <p className="muted">
        The office keeps its own copy of every Claude session's transcript, so a finished project can resume its lead's conversation after Claude has
        deleted its own. Copies stay until you purge them.
      </p>
      {error ? <p className="warn">{error}</p> : null}
      {note ? <p className="board-note">{note} <button className="ghost small" onClick={() => setNote(null)}>OK</button></p> : null}
      {!held ? <p className="muted small-note">Loading…</p> : !held.count ? <p className="muted small-note">No copies kept.</p> : (
        <>
          <div className="row">
            <strong>{held.count} {held.count === 1 ? "session" : "sessions"} · {size(held.bytes)}</strong>
            <span className="spacer" />
            <button type="button" className="ghost small danger" disabled={busy} onClick={() => everything(held)}>Purge all…</button>
          </div>
          <ul className="order-list">
            {(all ? held.sessions : held.sessions.slice(0, SHOWN)).map((h) => (
              <li key={h.key} className="row transcript-copy">
                <span>
                  <strong>{h.agent ?? "Unknown session"}</strong>{" "}
                  <span className="muted small-note">{[h.folder, h.generations > 1 ? `${h.generations} copies (rewritten)` : "", h.copiedAt ? `copied ${ago(h.copiedAt)}` : "not copied yet"].filter(Boolean).join(" · ")}</span>
                  {h.projects.length ? <><br /><span className="muted small-note">{h.projects.map((p) => p.name).join(", ")} would resume from this copy</span></> : null}
                </span>
                <span className="spacer" />
                <span className="small-note">{size(h.bytes)}</span>
                <button type="button" className="ghost small" disabled={busy} onClick={() => one(h)}>Purge…</button>
              </li>
            ))}
          </ul>
          {!all && held.sessions.length > SHOWN ? <button type="button" className="ghost small" onClick={() => setAll(true)}>Show all {held.sessions.length}</button> : null}
        </>
      )}
    </section>
  );
}
