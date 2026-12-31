import { useEffect, useState, type ReactNode } from "react";
import { type AgentGiven as Given, type GivenNames, roughTokens, restartPrice, restartReads, rulesMark, type RulesMark, rulesText } from "../../shared/agentgiven.ts";
import type { WorldAgent } from "../../shared/types.ts";
import { api } from "../api.ts";
import "./AgentGiven.css";

/** The running agents whose session has other rules than the current ones, by agent; read again when the office changes. */
export function useRulesMarks(tick: unknown): ReadonlyMap<string, RulesMark> {
  const [marks, setMarks] = useState<ReadonlyMap<string, RulesMark>>(new Map());
  useEffect(() => {
    let live = true;
    api.rulesMarks().then((all) => live && setMarks(new Map(all.map((m) => [m.agentId, m]))), () => {});
    return () => void (live = false);
  }, [tick]);
  return marks;
}

/** The small mark on an agent's row; nothing for one on the current rules, or whose rules are not known. */
export function RulesMarkNote({ mark }: { mark: RulesMark | undefined }) {
  if (!mark) return null;
  const { label, title } = rulesMark(mark);
  return <span className="rules-mark" title={title}> · {label}</span>;
}

/** What an agent's session was given at its start, closed until asked for: read only then. */
export function AgentGiven({ agent }: { agent: Pick<WorldAgent, "id" | "paneId"> }) {
  const [open, setOpen] = useState(false);
  const [given, setGiven] = useState<Given | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Its session is another one after a restart or a move.
  useEffect(() => {
    setGiven(null);
    setError(null);
    if (!open) return;
    let live = true;
    api.agentGiven(agent.id).then((g) => live && setGiven(g), (e: Error) => live && setError(e.message));
    return () => void (live = false);
  }, [open, agent.id, agent.paneId]);
  return (
    <details className="decision-details agent-given" open={open} onToggle={(e) => e.target === e.currentTarget && setOpen(e.currentTarget.open)}>
      <summary>What it was given</summary>
      {error ? <span className="warn small-note">{error}</span> : given ? <GivenView given={given} /> : <span className="muted small-note">Reading…</span>}
    </details>
  );
}

/**
 * For an agent on other rules than the current ones: the restart that gives it those, with what that costs, offered while it
 * is idle; or, when its own folder does not have them either, why a restart would not help.
 */
export function RestartRules({ agent, mark, onError }: { agent: Pick<WorldAgent, "id" | "name" | "status">; mark: RulesMark | undefined; onError: (message: string | null) => void }) {
  const idle = agent.status === "idle" || agent.status === "done";
  const offered = !!mark?.canRestart && mark.restart === "current" && idle;
  const [running, setRunning] = useState(false);
  /** Read before the button is there, so the price is seen before it is pressed. */
  const [price, setPrice] = useState<string | null>(null);
  useEffect(() => {
    setPrice(null);
    if (!offered) return;
    let live = true;
    api.agentGiven(agent.id).then((g) => live && setPrice(restartPrice(g.conversationTokens, g.wakesAt)), () => live && setPrice(restartPrice(null)));
    return () => void (live = false);
  }, [offered, agent.id]);
  if (!mark) return null;
  if (mark.restart !== "current") return <p className="muted small-note">Old rules. {restartReads(mark.restart)}</p>;
  if (running) return <p className="muted small-note">Restarting {agent.name}…</p>;
  if (!offered || !price) return null;
  const restart = () => {
    setRunning(true);
    api.restartAgent(agent.id).then(() => onError(null), (e: Error) => onError(e.message)).finally(() => setRunning(false));
  };
  return (
    <div className="restart-rules">
      <button className="ghost small" onClick={restart}>Restart with the current rules</button>
      <span className="muted small-note">{price}</span>
    </div>
  );
}

export function GivenView({ given }: { given: Given }) {
  const { rules } = given;
  return (
    <dl>
      <Part label="Started">{given.startedAt ? new Date(given.startedAt).toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "not known"}</Part>
      <Part label="Folder"><code>{given.folder ?? "not known"}</code></Part>
      <Part label="Branch">
        {given.branchThen ?? given.branchNow ?? "not known"}
        {given.branchThen && given.branchNow && given.branchThen !== given.branchNow ? ` at the start, now ${given.branchNow}` : ""}
      </Part>
      <Part label={rules.file ?? "AGENTS.md"}>
        {rulesText(rules)}
        {rules.text !== null ? <Text label={`Show the text, ${roughTokens(rules.text.length)}`} text={rules.text} /> : null}
      </Part>
      <Part label="Skills"><Names given={given.skills} /></Part>
      <Part label="Helpers"><Names given={given.helpers} /></Part>
      <Part label="Tools">
        <Names given={given.tools} />
        {given.toolsLater.length ? <details><summary>{given.toolsLater.length} more by name only, loaded when needed</summary>{given.toolsLater.join(", ")}</details> : null}
      </Part>
      <Part label="Start text">
        {given.start ? <Text label={`${given.start.from === "claude" ? "Show it" : "Show the office's part; the rest is not known"}, ${roughTokens(given.start.text.length)}`} text={given.start.text} /> : "not known"}
      </Part>
      {given.first !== null ? <Part label="First message"><Text label={`Show it, ${roughTokens(given.first.length)}`} text={given.first} /></Part> : null}
    </dl>
  );
}

function Part({ label, children }: { label: string; children: ReactNode }) {
  return <><dt>{label}</dt><dd>{children}</dd></>;
}

function Text({ label, text }: { label: string; text: string }) {
  return <details><summary>{label}</summary><pre className="comment-meta-values" style={{ maxHeight: 320 }}>{text}</pre></details>;
}

function Names({ given }: { given: GivenNames | null }) {
  if (!given) return <>not known</>;
  if (!given.names.length) return <>none</>;
  return (
    <details>
      <summary>{given.names.length}{given.chars ? `, ${roughTokens(given.chars)} in all` : ""}</summary>
      {given.names.map(({ name, chars }, i) => <span key={name} title={chars ? roughTokens(chars) : undefined}>{i ? ", " : ""}{name}</span>)}
    </details>
  );
}
