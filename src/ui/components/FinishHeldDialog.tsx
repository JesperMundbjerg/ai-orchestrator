import { useEffect, useRef, useState } from "react";
import type { HeldProgram } from "../../shared/types.ts";
import { FinishHeld, stopAndFinish } from "./TeamForm.tsx";
import "./FinishHeldDialog.css";

/** "Monday 28 December, 04:55", or "today, 04:55". */
export function sinceText(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const day = at.toDateString() === now.toDateString() ? "today" : at.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }).replace(",", "");
  return `${day}, ${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

const folder = (path: string) => path.split("/").pop() || path;

/**
 * What still runs in a project being finished that the office did not start: each program by what it is and since when, and
 * one press that stops exactly those and finishes. When something else runs by then nothing is stopped, and the new list is shown.
 */
export function FinishHeldDialog({ held: first, onClose, onFinish }: { held: FinishHeld; onClose: () => void; onFinish: (done: Promise<string>) => void }) {
  const [held, setHeld] = useState(first);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  // The press that stops things is never the one a stray Enter gives.
  useEffect(() => { dialog.current?.showModal(); cancel.current?.focus(); }, []);
  const { programs, untouched } = held.held;
  const kept = programs.some((p) => p.kept);
  const them = programs.length === 1 ? "it" : "them";
  const press = () => {
    if (busy) return;
    setBusy(true);
    stopAndFinish(held).then((note) => { onClose(); onFinish(Promise.resolve(note)); }, (e: Error) => {
      if (e instanceof FinishHeld) return void (setHeld(e), setChanged(true), setBusy(false));
      onClose();
      onFinish(Promise.reject(e));
    });
  };
  return (
    <dialog ref={dialog} className="all-leads-dialog held-dialog" aria-labelledby="held-title" onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }} onKeyDown={(e) => e.stopPropagation()}>
      <h2 id="held-title">{programs.length === 1 ? "Something still runs" : `${programs.length} programs still run`} in {held.team.name}</h2>
      {changed ? <p className="warn" role="alert">{untouched ? "This list has changed since you pressed, so nothing was stopped." : "Its agents are closed, and this still runs there."}</p> : null}
      <p>{kept ? "The office can't stop what is marked here, so the project can't be finished yet." : `The office can't tell who started ${them}.`} {untouched ? "Nothing has been closed or removed yet." : "The project's folder is still there."}</p>
      <ul className="held-list">{programs.map((p) => <HeldRow key={`${p.pid} ${p.start}`} program={p} />)}</ul>
      <details>
        <summary>Details</summary>
        <ul className="held-details">{programs.map((p) => <li key={`${p.pid} ${p.start}`}><code>{p.name}</code>, process {p.pid}, in <code>{p.folder}</code></li>)}</ul>
      </details>
      {kept ? null : <p className="muted">Anything unsaved in {them} is lost.</p>}
      <div className="held-buttons">
        <button ref={cancel} className="ghost" disabled={busy} onClick={onClose}>{kept ? "Close" : "Cancel"}</button>
        {kept ? null : <button className="ghost danger" disabled={busy} onClick={press}>{busy ? "Finishing…" : `Stop ${them} and finish`}</button>}
      </div>
    </dialog>
  );
}

function HeldRow({ program: p }: { program: HeldProgram }) {
  return (
    <li>
      <div className="held-name"><strong>{p.what}</strong> <span title={p.name}>{p.name}</span></div>
      <div className="muted small-note">Since {sinceText(p.since)}{p.port === null ? "" : p.ownPort ? `, on this worktree's own port ${p.port}` : `, on port ${p.port}`}, in {folder(p.folder)}</div>
      {p.kept ? <div className="warn small-note">Not stopped: {p.kept}.</div> : null}
    </li>
  );
}
