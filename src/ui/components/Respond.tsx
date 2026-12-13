import { useRef, useState } from "react";
import type { ItemDetail, ReplyAction } from "../../shared/types.ts";
import { api } from "../api.ts";
import { useDraft } from "../draft.ts";
import { snoozeChoices } from "../format.ts";
import type { PendingSend } from "../itemThread.ts";
import { enterPlan, sendOnEnter } from "../sendKey.ts";
import { agentName } from "../turn.ts";
import { useWritingBox } from "../writingBox.ts";
import { AttachedImages, useAttachments } from "./Attach.tsx";
import { recommendedOption } from "./decision.ts";

/**
 * The answer area: one writing field, always open. Enter sends what it holds to the agent as a message on the item
 * (Discuss), which keeps the item with you; an option, Accept/Approve or Needs changes sends that choice with the
 * field's words as its note. An open question's words are its answer, so there Enter answers. Each send carries a
 * fresh delivery id, so a retried request cannot become a second answer, and shows in the thread at once (onSending).
 * The draft stays in this browser until it is sent.
 */
export function Respond({ detail, onNext, onDone, onOpenPreview, onAnswered, othersWaiting = onNext !== null, onSending, onSendFailed }: {
  detail: ItemDetail; onNext: (() => void) | null; onDone?: () => void; onOpenPreview: () => void; onAnswered?: () => void; othersWaiting?: boolean;
  onSending?: (p: PendingSend) => void; onSendFailed?: (id: string) => void;
}) {
  const { item, task } = detail;
  const [text, setText] = useDraft(item.id);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showLater, setShowLater] = useState(false);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const recommended = recommendedOption(item.options, item.recommendation);
  const box = useWritingBox(text, setText);
  const attachments = useAttachments();
  const name = agentName(task);
  // Something to say: words, or images you pasted or dropped. Nothing is sent while an image is still uploading.
  const said = Boolean(text.trim() || attachments.ids.length);
  const waiting = busy || attachments.uploading;
  const answered = item.state === "answer_queued" || item.state === "delivered";

  const send = async (action: ReplyAction, extra: { choice?: string } = {}) => {
    if (waiting) return;
    const id = crypto.randomUUID();
    const words = text;
    const images = attachments.ids;
    const choiceLabel = extra.choice ? item.options.find((o) => o.id === extra.choice)?.label ?? extra.choice : null;
    setBusy(true);
    setError(null);
    onSending?.({ id, action, text: words.trim(), choiceLabel, images: images.length, at: new Date().toISOString() });
    // A message leaves the field at once, ready for the next; it comes back if the service refuses it.
    if (action === "discuss") setText("");
    try {
      await api.answer(item.id, { id, revision: item.revision, action, text: words, images, ...extra });
      // A message's words left the field when it was sent; whatever was typed since stays.
      if (action !== "discuss") setText("");
      attachments.clear();
      if (action === "discuss") field.current?.focus();
      else if (item.type === "decide") onAnswered?.();
      else onDone?.();
    } catch (e) {
      onSendFailed?.(id);
      setText(words);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Snoozing or marking handled also moves on, but only once the service has said yes.
  const putAside = async (request: Promise<unknown>) => {
    setError(null);
    try {
      await request;
      onDone?.();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // A pipeline's "Founder approves" step counts only your own Accept of this revision. A message never withdraws it;
  // only an explicit change of decision does. Approve-all leaves these items for you.
  const approval = detail.pipelineApproval && (item.type === "milestone" || item.type === "try") ? detail.pipelineApproval : null;
  const acceptLabel = item.type === "milestone" ? "Accept milestone" : "Approve";
  const changesLabel = item.type === "milestone" ? "Request changes" : "Needs changes";
  // A decision with no options is an open question: the words are the answer.
  const open = !answered && item.type === "decide" && !item.options.length;
  const enter = () => {
    const { action } = enterPlan({ openQuestion: open, text, said });
    if (action) void send(action);
  };
  const hint = open ? "Enter to answer · Shift+Enter for a new line"
    : answered ? `Enter sends it to ${name} · Shift+Enter for a new line`
    : item.type === "decide" ? `Enter sends it to ${name} as a message · or choose an option to send it as your note`
    : `Enter sends it to ${name} as a message · or ${acceptLabel} / ${changesLabel} with it as your note`;

  const writing = (
    <div className="write">
      <textarea
        className="note"
        aria-label={open ? "Your answer" : `Write to ${name}`}
        placeholder={open ? "Write your answer. Paste or drop images to show it." : answered ? `Write to ${name}…` : item.type === "decide" ? `Write to ${name}, or a note for your choice…` : `Write to ${name}, or a note for your verdict…`}
        {...box}
        ref={(el) => { box.ref.current = el; field.current = el; }}
        onPaste={attachments.onPaste}
        onKeyDown={(e) => {
          sendOnEnter(enter)(e);
          if (e.key === "Escape") e.currentTarget.blur();
        }}
        rows={open ? 3 : 2}
      />
      <div className="muted small-note write-hint">{hint}</div>
      <AttachedImages attachments={attachments} />
    </div>
  );
  const message = <button className={open ? "ghost" : "ghost send-message"} disabled={waiting || !said} onClick={() => void send("discuss")}>{open ? "Send as a message" : "Send message"}</button>;

  const secondary = (
    <span className="secondary">
      {othersWaiting && !answered ? <button className="ghost" onClick={() => void putAside(api.backOfQueue(item.id))} title="Keep waiting on you, but show the others first. Nothing is sent to the agent.">Back of queue <kbd>b</kbd></button> : null}
      {!answered ? <span className="later">
        <button className="ghost" onClick={() => setShowLater(!showLater)} aria-expanded={showLater}>Later ▾</button>
        {showLater ? (
          <span className="menu">
            {snoozeChoices().map((c) => (
              <button key={c.label} onClick={() => void putAside(api.snooze(item.id, c.until))}>Snooze {c.label}</button>
            ))}
            <button onClick={() => void putAside(api.resolve(item.id))} title="Hide this item; the task itself is not marked finished">Mark handled</button>
          </span>
        ) : null}
      </span> : null}
    </span>
  );

  if (answered) {
    return (
      <footer className={`respond answered${attachments.dragging ? " dropping" : ""}`} {...attachments.drop}>
        {approval ? <p className="muted small-note pipeline-approval">{approval.accepted
          ? "A pipeline counts your acceptance of this revision. Messages do not change it; withdraw it only if you no longer approve."
          : "A pipeline's “Founder approves” step needs your own acceptance of this revision; approve-all does not count."}</p> : null}
        {writing}
        <div className="row">
          {message}
          {approval && !approval.accepted ? <button className="primary small" disabled={waiting} onClick={() => void send("accept")}>{acceptLabel}</button> : null}
          {approval?.accepted ? <button className="ghost small" disabled={waiting || !said} title="Write what needs to change first" onClick={() => void send("request_changes")}>Withdraw approval</button> : null}
          {onNext ? <button className="primary small" onClick={onNext}>Next needing you <kbd>n</kbd></button> : null}
        </div>
        {error ? <div className="warn" role="alert">{error}</div> : null}
      </footer>
    );
  }

  return (
    <footer className={`respond${attachments.dragging ? " dropping" : ""}`} {...attachments.drop}>
      {approval ? <p className="muted small-note pipeline-approval">A pipeline's “Founder approves” step waits for your own acceptance; approve-all leaves this for you.</p> : null}
      {item.type === "decide" ? (
        <>
          {item.recommendation && !recommended ? <p className="recommendation">Recommended: {item.recommendation}</p> : null}
          {open ? null : <div className="options" aria-label="Choose an answer">
            {item.options.map((o) => (
              <button key={o.id} disabled={waiting} className={`option ${recommended === o.id ? "recommended" : ""}`} onClick={() => void send("choose", { choice: o.id })}>
                <span className="option-label">{o.label}{recommended === o.id ? <span className="recommend-badge">Recommended</span> : null}</span>
                {o.consequence ? <span className="option-consequence">{o.consequence}</span> : null}
                {recommended === o.id ? <span className="option-reason">{item.recommendation}</span> : null}
                {said ? <span className="option-note">with your note</span> : null}
              </button>
            ))}
          </div>}
          {writing}
          <div className="row decision-secondary">
            {open ? <button className="primary" disabled={!text.trim() || waiting} onClick={() => void send("answer")}>Answer</button> : null}
            {message}
            {secondary}
          </div>
        </>
      ) : (
        <>
          {writing}
          <div className="row">
            {item.type === "try" ? <button className="ghost" onClick={onOpenPreview}>Try it</button> : null}
            <button className="primary" disabled={waiting} onClick={() => void send("accept")}>{acceptLabel}</button>
            <button className="ghost" disabled={waiting || !said} title="Write what needs changing first" onClick={() => void send("request_changes")}>{changesLabel}</button>
            {message}
            {secondary}
          </div>
        </>
      )}
      {error ? <div className="warn" role="alert">{error}</div> : null}
    </footer>
  );
}
