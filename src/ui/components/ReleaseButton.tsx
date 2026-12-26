import { useCallback, useEffect, useRef, useState } from "react";
import type { ReleasePr, ReleaseView } from "../../shared/release.ts";
import { api } from "../api.ts";

const POLL_MS = 30_000;
/** A change in the office may free or hold a release: read again, this often at most. */
const AFTER_CHANGE_MS = 5_000;
const CONFIRM_MS = 5_000;
const NOTE_MS = 10_000;

const changes = (n: number) => `${n} change${n === 1 ? "" : "s"}`;

/** The pull request's checks in a few words: what the founder waits on before merging it. */
function checksLabel({ checks, running, failing }: ReleasePr): string {
  if (checks === "failing") return `${failing} failing`;
  if (checks === "running") return `${running} running`;
  return checks === "green" ? "all green" : "no checks yet";
}

/** The view, read only while this page is visible: when it opens or comes back, every 30 s, and soon after a change. */
function useRelease(tick: number) {
  const [view, setView] = useState<ReleaseView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const last = useRef(0);
  const asked = useRef(0);
  const refresh = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    last.current = Date.now();
    const n = ++asked.current;
    api.release().then(
      (v) => { if (n === asked.current) { setView(v); setFailed(null); } },
      (e: Error) => { if (n === asked.current) setFailed(e.message); },
    );
  }, []);
  useEffect(() => {
    const timer = setInterval(refresh, POLL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [refresh]);
  useEffect(() => {
    const timer = setTimeout(refresh, Math.max(0, last.current + AFTER_CHANGE_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [tick, refresh]);
  return { view, failed, refresh };
}

/**
 * Release, in the inbox's header and the office's top bar: two presses start (or re-task) the project that releases
 * the office's own dev branch (server/release.ts). Beside it, the open pull request and its checks; merging is done there.
 */
export function ReleaseButton({ tick }: { tick: number }) {
  const { view, failed, refresh } = useRelease(tick);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);
  useEffect(() => {
    if (!note || note.error) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note]);

  const press = async () => {
    setNote(null);
    if (!confirming) { setConfirming(true); return; }
    setConfirming(false);
    setSending(true);
    try {
      const { note } = await api.pressRelease(crypto.randomUUID());
      setNote({ text: note, error: false });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setSending(false);
      refresh();
    }
  };

  // A service without releases (404) or one that does not answer shows no half-known button.
  if (!view) return failed ? <span className="release-chip unknown" title={failed}>Release unavailable</span> : null;

  const waiting = view.waiting ?? 0;
  const blocked = view.blocked;
  // Where the office's bar is narrow the words shorten, and why it waits sits on a second line (styles.css).
  const label = sending ? "Starting release…"
    : blocked ? <>Release<span className="release-why"><span className="release-long"> · </span>{blocked.label}</span></>
    : confirming ? <>Release<span className="release-long"> {changes(waiting)}</span>? Press again</>
    : <>Release · {waiting}<span className="release-long"> change{waiting === 1 ? "" : "s"}</span></>;
  const title = [
    blocked ? blocked.detail
      : confirming ? "Press again to release the current dev into a pull request to main"
      : "Open or update the pull request from dev to main; a project's lead watches its checks. Merging is done on the pull request.",
    view.unplaced ? `${view.unplaced} waiting page comment${view.unplaced === 1 ? "" : "s"} could not be placed in a repository, so ${view.unplaced === 1 ? "it holds" : "they hold"} nothing back` : null,
  ].filter(Boolean).join("\n");

  return (
    <div className="release-control">
      <button type="button" className={`ghost small${confirming ? " confirming" : ""}`} disabled={!!blocked || sending} title={title} onClick={() => void press()}>
        {/* One child, so the button's own flex gap never splits the words. */}
        <span>{label}</span>
      </button>
      {view.pr ? (
        <a className={`release-chip ${view.pr.checks}`} href={view.pr.url} target="_blank" rel="noreferrer" title="Open the pull request">
          <span className="release-long">PR </span>#{view.pr.number} · {checksLabel(view.pr)}
        </a>
      ) : view.prProblem ? (
        <span className="release-chip unknown" title={`The pull request cannot be read: ${view.prProblem}`}><span className="release-long">PR unknown · </span>{view.prProblem}</span>
      ) : null}
      {note ? <span role={note.error ? "alert" : "status"} className={`release-note ${note.error ? "error" : "muted"}`}>{note.text}</span> : null}
    </div>
  );
}
