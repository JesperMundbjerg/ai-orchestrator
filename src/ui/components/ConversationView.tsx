// The conversation of a session the office runs itself, with no terminal to look into: what reached it, what it said, the
// calls it made, what it asks you before a call, a message box, and Stop. Offered by the agent's capabilities only
// (`conversation`, `interrupt`), never by what runs it.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HARNESS_INFO } from "../../shared/harnesses.ts";
import type { AgentConversation, ConversationEntry, PermissionItem, WorldAgent, WorldState } from "../../shared/types.ts";
import { api } from "../api.ts";
import type { Ticks } from "../changes.ts";
import { canStop, conversationRows, type ConversationRow } from "../conversation.ts";
import { MoveAgent } from "./MoveAgent.tsx";
import { waitingFor } from "../permissions.ts";
import { TellAgent } from "../talk/Talk.tsx";
import { LAMP } from "../talk/status.ts";
import { PermissionCard } from "./PermissionCard.tsx";

export function ConversationView({ agentId, ticks, permissions, onBack }: { agentId: string; ticks: Ticks; permissions: readonly PermissionItem[]; onBack: () => void }) {
  const [world, setWorld] = useState<WorldState | null>(null);
  const [conversation, setConversation] = useState<AgentConversation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    let live = true;
    api.world().then((w) => live && setWorld(w), (e: Error) => live && setError(e.message));
    return () => void (live = false);
  }, [ticks.world]);

  const agent = world?.agents.find((a) => a.id === agentId) ?? null;
  const shown = Boolean(agent?.capabilities?.conversation);
  useEffect(() => {
    if (!shown) return setConversation(null);
    let live = true;
    api.conversation(agentId).then((c) => live && (setConversation(c), setError(null)), (e: Error) => live && setError(e.message));
    return () => void (live = false);
  }, [agentId, shown, ticks.conversation, ticks.world]);

  const rows = conversation ? conversationRows(conversation.entries) : [];
  const scroll = useStickToEnd(agentId, rows.at(-1)?.key ?? "");
  const asking = waitingFor(permissions, agentId);

  if (!world) return <main className="conversation-page"><p className="muted pad">{error ? `The office is not answering (${error}).` : "Loading…"}</p></main>;
  if (!agent) return <Away onBack={onBack} text="This agent is not in the office any more." />;
  if (!shown) return <Away onBack={onBack} text={`${agent.name}'s conversation is in its terminal: the office does not hold it.`} />;

  const stop = () => {
    setStopping(true);
    api.interruptAgent(agent.id).then(() => setError(null), (e: Error) => setError(e.message)).finally(() => setStopping(false));
  };

  return (
    <main className="conversation-page" aria-label={`Conversation with ${agent.name}`}>
      <header className="conversation-head">
        <button className="ghost small" onClick={onBack}>← Back</button>
        <div className="conversation-who">
          <h1>{agent.name}</h1>
          <div className="agent-status">
            <span className="lamp" style={{ background: LAMP[agent.status].color }} />
            {LAMP[agent.status].label}
            <span className="muted">
              {" · "}{HARNESS_INFO[agent.harness].label}
              {agent.model ? <span title={agent.model.id}> · {agent.model.label}</span> : null}
              {agent.project ? ` · ${agent.project}` : ""}
            </span>
          </div>
        </div>
        <MoveAgent agent={agent} onError={setError} className="ghost" />
        {agent.capabilities?.interrupt ? (
          <button className="ghost danger" onClick={stop} disabled={stopping || !canStop(agent)} title="Stop what it is doing now; it stays, ready for your next message">
            {stopping ? "Stopping…" : "Stop"}
          </button>
        ) : null}
      </header>

      <div className="conversation-scroll" ref={scroll}>
        {conversation?.earlier ? <p className="muted small-note conversation-earlier">Earlier parts of this conversation are not shown.</p> : null}
        {conversation && !rows.length ? <p className="muted pad">Nothing said yet. Write below to start.</p> : null}
        <ol className="conversation-rows">
          {rows.map((row) => <li key={row.key}><Row row={row} agent={agent} /></li>)}
        </ol>
        {agent.doing ? <p className="agent-doing">{agent.doing}</p> : null}
        {asking.map((p) => <PermissionCard key={p.id} item={p} compact />)}
      </div>

      {error ? <div className="warn warn-dismiss" role="alert">{error}<button className="ghost small" onClick={() => setError(null)}>OK</button></div> : null}
      <TellAgent agent={agent} />
    </main>
  );
}

function Away({ text, onBack }: { text: string; onBack: () => void }) {
  return (
    <main className="conversation-page">
      <header className="conversation-head"><button className="ghost small" onClick={onBack}>← Back</button></header>
      <p className="muted pad">{text}</p>
    </main>
  );
}

function Row({ row, agent }: { row: ConversationRow; agent: WorldAgent }) {
  if (row.kind !== "call") return row.kind === "prompt" ? <Said entry={row.entry} who={promptFrom(row.entry.from, agent.name)} className="conversation-prompt" /> : <Said entry={row.entry} who={agent.name} className="conversation-say" />;
  const { call, result } = row;
  const tool = call?.tool ?? result?.tool ?? "A call";
  return (
    <div className={`conversation-call${result?.error ? " failed" : ""}`}>
      <div className="conversation-call-line">
        <span className="conversation-tool">{tool}</span>
        {call?.text ? <code>{call.text}</code> : null}
      </div>
      {result ? (
        <details>
          <summary>{result.error ? "Failed" : "Result"}</summary>
          <pre>{result.text || "(nothing)"}</pre>
        </details>
      ) : null}
    </div>
  );
}

/** Who a prompt is from, by the office's tag on it. */
function promptFrom(from: string | null, agent: string): string {
  if (from === "founder") return `You to ${agent}`;
  if (from === "office") return `The office to ${agent}`;
  return from ? `${from} to ${agent}` : `To ${agent}`;
}

function Said({ entry, who, className }: { entry: ConversationEntry; who: string; className: string }) {
  return (
    <div className={className}>
      <div className="conversation-meta">{who}{entry.at ? <time dateTime={entry.at}> · {new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time> : null}</div>
      <div className="conversation-text">{entry.text}</div>
    </div>
  );
}

/** Opens at the newest row and follows new ones while it is there; scrolled up to read, it stays put. */
function useStickToEnd(reset: string, newest: string) {
  const box = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  useLayoutEffect(() => {
    stuck.current = true;
  }, [reset]);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [newest, reset]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onScroll = () => void (stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  });
  return box;
}
