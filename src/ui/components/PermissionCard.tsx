// A permission request as a card: who asks, what it would do (the command, the diff the office computed against the file on
// disk, the MCP call) and the founder's answer: Allow, Allow for this session (only where the session suggested the rules),
// or Deny with a note the session is told. Shown in Needs you, the office's agent panel and the conversation view.

import { useEffect, useRef, useState } from "react";
import type { PermissionAction, PermissionItem } from "../../shared/types.ts";
import { api } from "../api.ts";
import { ago } from "../format.ts";
import { actionLine, answerChoices, asker, diffRows, permissionTitle, settledText, type PermissionAnswer } from "../permissions.ts";

/** A list entry for Needs you: the badge, the heading and the action in one line. */
export function PermissionQueueCard({ item, selected, onSelect }: { item: PermissionItem; selected: boolean; onSelect: () => void }) {
  return (
    <button className={`card permission-card-short ${selected ? "selected" : ""}`} onClick={onSelect} aria-current={selected}>
      <div className="card-top">
        <span className="type permission card-badge">Permission</span>
        <span className="card-where">{asker(item)}</span>
        <span className="card-age">{ago(item.createdAt)}</span>
      </div>
      <div className="card-body">
        <div className="card-text">
          <div className="card-title">{permissionTitle(item)}</div>
          <code className="card-context permission-line">{actionLine(item.action)}</code>
        </div>
      </div>
      <div className="card-foot"><span className="blocking">Agent waiting on this</span></div>
    </button>
  );
}

/** The whole request with its answers. `compact` fits a side panel: the action scrolls within a shorter box. */
export function PermissionCard({ item, onAnswered, compact = false }: { item: PermissionItem; onAnswered?: (item: PermissionItem) => void; compact?: boolean }) {
  const [note, setNote] = useState("");
  const [denying, setDenying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = item.state === "waiting";
  const answers = useRef<HTMLDivElement>(null);
  // The note opens above the buttons: keep them in sight wherever the card sits in a scrolling list.
  useEffect(() => { if (denying) answers.current?.scrollIntoView?.({ block: "nearest" }); }, [denying]);

  const answer = (choice: PermissionAnswer) => {
    if (choice === "deny" && !denying) return setDenying(true);
    setBusy(true);
    api.answerPermission(item.id, choice, choice === "deny" ? note : undefined).then(
      (settled) => (setError(null), setBusy(false), onAnswered?.(settled)),
      (e: Error) => (setError(e.message), setBusy(false)),
    );
  };

  return (
    <article className={`permission-card${compact ? " compact" : ""}`} aria-label={permissionTitle(item)} data-permission-id={item.id}>
      <header className="permission-head">
        <span className="type permission card-badge">Permission</span>
        <h2>{permissionTitle(item)}</h2>
      </header>
      <p className="muted permission-who">
        {asker(item)} asked {ago(item.createdAt)} and waits for your answer before it goes on.
      </p>
      {item.description ? <p>{item.description}</p> : null}
      <Action action={item.action} />
      {item.decisionReason ? <p className="small-note muted">Why it asks: {item.decisionReason}</p> : null}
      {item.blockedPath ? <p className="small-note muted">Outside what it may touch: <code>{item.blockedPath}</code></p> : null}

      {waiting ? (
        <div className="permission-answer" ref={answers}>
          {denying ? (
            <label className="permission-note">
              <span>What it should do instead (optional; the agent is told)</span>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} autoFocus placeholder="Run the tests only, don't push." />
            </label>
          ) : null}
          <div className="permission-buttons">
            {answerChoices(item).map((c) => (
              <button
                key={c.answer}
                className={c.answer === "allow" ? "primary" : c.answer === "deny" ? "ghost danger" : "ghost"}
                disabled={busy}
                onClick={() => answer(c.answer)}
              >
                {c.answer === "deny" && denying ? "Deny" : c.label}
              </button>
            ))}
            {denying ? <button className="ghost" disabled={busy} onClick={() => setDenying(false)}>Cancel</button> : null}
          </div>
          {item.forSession ? <p className="small-note muted">For this session: the agent may do this again without asking until its session ends.</p> : null}
        </div>
      ) : (
        <p className={`permission-settled ${item.state}`}>{settledText(item)}</p>
      )}
      {error ? <p className="warn" role="alert">{error}</p> : null}
    </article>
  );
}

function Action({ action }: { action: PermissionAction }) {
  if (action.kind === "command") {
    return (
      <div className="permission-action">
        {action.description ? <div className="section-label">{action.description}</div> : null}
        <pre className="permission-command"><code>{action.command}</code></pre>
        {action.cwd ? <div className="small-note muted">in <code>{action.cwd}</code></div> : null}
      </div>
    );
  }
  if (action.kind === "edit") {
    const rows = diffRows(action.diff);
    return (
      <div className="permission-action">
        <div className="section-label"><code>{action.path}</code></div>
        {action.note ? <p className="small-note muted">{action.note}</p> : null}
        {rows.length ? (
          <pre className="permission-diff" aria-label={`Changes to ${action.path}`}>
            {rows.map((r, i) => <span key={i} className={`diff-${r.kind}`}>{r.text || " "}</span>)}
          </pre>
        ) : <p className="small-note muted">No line changes.</p>}
        {action.truncated ? <p className="small-note muted">The change is longer than shown here.</p> : null}
      </div>
    );
  }
  if (action.kind === "mcp") {
    return (
      <div className="permission-action">
        <div className="section-label">{action.server}: {action.tool}</div>
        <pre className="permission-command"><code>{action.input}</code></pre>
      </div>
    );
  }
  return <pre className="permission-action permission-command"><code>{action.input}</code></pre>;
}
