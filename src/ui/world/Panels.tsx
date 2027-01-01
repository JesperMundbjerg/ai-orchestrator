import { useEffect, useState } from "react";
import { HARNESS_INFO } from "../../shared/harnesses.ts";
import type { InboxState, ItemDetail, PermissionItem, WorldAgent, WorldState, WorldTeam } from "../../shared/types.ts";
import { api } from "../api.ts";
import { Effort } from "../components/Effort.tsx";
import { SwitchHarness } from "../components/SwitchHarness.tsx";
import { TellAllLeads } from "../components/TellAllLeads.tsx";
import { ItemDetailView } from "../components/ItemDetail.tsx";
import { finishAnyway, FinishHeld, finishTeam, FinishRefused, leadRoleWarning, leadTitle, mergeInstructionWarning, TeamForm } from "../components/TeamForm.tsx";
import { FinishHeldDialog } from "../components/FinishHeldDialog.tsx";
import { UnlandedList } from "../components/UnlandedList.tsx";
import { CardBadge } from "../components/Card.tsx";
import { PermissionCard } from "../components/PermissionCard.tsx";
import { ago, TYPE_LABEL } from "../format.ts";
import { usageLine } from "../usageLine.ts";
import type { BuildingPlan } from "./building.ts";
import type { Vec2 } from "./spatial.ts";
import { agentMessages, ChatMessage, Conversation, conversation, BetweenAgents, HiddenLine, teamMessages, teamWork, TellAgent, TellTeam, ThreadToggle, useStickToBottom, useThreadView, withMe, WorkRow } from "../talk/Talk.tsx";
import { chatOrder } from "../talk/chat.ts";
import { agentLabel, confirmRemove, LAMP, removable, TEAM_LAMP, teamLine } from "../talk/status.ts";
import type { Waiting } from "./WorldView.tsx";
import { answerHeading } from "./chat.ts";
import { agentName } from "../turn.ts";
import { PipelineButton } from "../pipelines/PipelineButton.tsx";
import { stallLine } from "../components/StalledTeams.tsx";
import { PageCommentsSection } from "../components/PageComments.tsx";
import { MoveAgent } from "../components/MoveAgent.tsx";
import { AgentGiven, RestartRules, RulesMarkNote, useRulesMarks } from "../components/AgentGiven.tsx";
import { talkMark } from "../talkMark.ts";
import { runsOn, runsOnTitle } from "./panelModel.ts";
import { leaseLine, type LeaseView } from "../../shared/leases.ts";

/** The project list: where each stands, open one, start a project, change or finish one. */
export function TeamsPanel({ world, plan, agents, onOpen, onCrewGuide }: {
  world: WorldState;
  plan: BuildingPlan;
  agents: Map<string, WorldAgent>;
  onOpen: (teamId: string) => void;
  onCrewGuide: () => void;
}) {
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem("review-inbox.projects-panel-hidden") === "true"; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem("review-inbox.projects-panel-hidden", String(hidden)); } catch { /* Storage can be unavailable. */ }
  }, [hidden]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // A finish refused because work has not landed: the lead was told, and unlanded commits can be left on the branch.
  const [refused, setRefused] = useState<FinishRefused | null>(null);
  const [held, setHeld] = useState<FinishHeld | null>(null);
  const lounge = world.agents.filter((a) => !a.teamId).length;
  // Project members idle a while are out in the garden too.
  const onBreak = world.agents.filter((a) => a.teamId && plan.spots.get(a.id)?.zone === "garden").length;
  const run = (p: Promise<unknown>) => p.then(() => setError(null), (e: Error) => setError(e.message));
  const finish = (p: Promise<string | null>) => {
    setRefused(null);
    return p.then(
      (said) => { setError(null); if (said) (setNote(said), setEditing(null)); },
      (e: Error) => (e instanceof FinishHeld ? (setError(null), setHeld(e)) : e instanceof FinishRefused ? (setError(null), setRefused(e)) : setError(e.message)),
    );
  };

  return hidden ? (
    <button className="projects-panel-pill" onClick={() => setHidden(false)} aria-label="Show Projects panel">Projects</button>
  ) : (
    <aside className="world-panel teams">
      <div className="panel-head">
        <strong>Projects</strong>
        <button className="ghost small projects-panel-hide" onClick={() => setHidden(true)} aria-label="Hide Projects panel" title="Hide Projects">−</button>
        <span className="spacer" />
        <button className="ghost small" onClick={onCrewGuide} title="Which model each crew member runs on">Crew guide</button>
        <button className="ghost small" onClick={() => (setError(null), setAdding(!adding))}>{adding ? "Cancel" : "+ New project"}</button>
      </div>
      <TellAllLeads world={world} />
      {adding ? (
        <div style={{ display: "contents" }} onChange={() => setError(null)}>
          <TeamForm
            submit="Start"
            teams={world.teams}
            repositories={world.repositories}
            onSubmit={(fields) => run(api.createTeam(fields).then(() => setAdding(false)))}
          />
        </div>
      ) : null}
      {note ? <div className="board-note small-note">{note}<button className="ghost small" onClick={() => setNote(null)}>OK</button></div> : null}
      {refused ? (
        // Stacked rather than a note's row: the refusal is a few sentences with a path in it.
        <div className="board-note small-note finish-refused" role="alert" style={{ display: "block" }}>
          <div style={{ overflowWrap: "anywhere" }}>{refused.message}</div>
          <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", marginTop: 6 }}>
            {refused.canForce ? (() => {
              const team = world.teams.find((t) => t.id === refused.teamId);
              return team ? <button className="ghost small danger" onClick={() => void finish(finishAnyway(team))} title="Close its agents and remove the worktree; the branch stays with the commits">Finish anyway: keep the branch</button> : null;
            })() : null}
            <button className="ghost small" onClick={() => setRefused(null)}>OK</button>
          </div>
        </div>
      ) : null}
      {held ? <FinishHeldDialog held={held} onClose={() => setHeld(null)} onFinish={(p) => void finish(p)} /> : null}
      <ul className="team-list">
        {plan.corners.map(({ team }) => {
          const live = world.teams.find((t) => t.id === team.id)!;
          const line = teamLine(live, agents);
          return (
            <li key={team.id}>
              {editing === team.id ? (
                <div style={{ display: "contents" }} onChange={() => setError(null)}>
                  <TeamForm
                    initial={team}
                    teams={world.teams}
                    repositories={world.repositories}
                    submit="Save"
                    onSubmit={(fields) => run(api.updateTeam(team.id, fields).then(() => setEditing(null)))}
                    manage={{ run, onMerged: (said) => (setNote(said), setEditing(null)) }}
                    extra={
                      <>
                        <button type="button" className="ghost small" onClick={() => (setError(null), setEditing(null))}>Cancel</button>
                        <button type="button" className="ghost small danger" onClick={() => void finish(finishTeam(live))}>
                          {team.standing ? "Disband" : "Finish project"}
                        </button>
                      </>
                    }
                  />
                </div>
              ) : (
                <div className="team-row">
                  <button className={`team-go ${live.status}`} onClick={() => onOpen(team.id)} title="Open the team">
                    <span className="team-name">
                      <span className="lamp" style={{ background: TEAM_LAMP[live.status].color }} /> {team.name}
                    </span>
                    <span className={live.status === "blocked" ? "team-blocked" : "muted"}>{line.text}</span>
                    <span className="muted small-note">{team.standing ? "Always on" : team.branch}</span>
                    {leadRoleWarning(live) ? <span className="warn small-note" style={{ overflowWrap: "anywhere" }}>{leadRoleWarning(live)}</span> : null}
                    {mergeInstructionWarning(live) ? <span className="warn small-note" style={{ overflowWrap: "anywhere" }}>{mergeInstructionWarning(live)}</span> : null}
                  </button>
                  <button className="ghost small" onClick={() => (setError(null), setEditing(team.id))} aria-label={`Edit ${team.name}`}>Edit</button>
                </div>
              )}
            </li>
          );
        })}
        {!plan.corners.length ? <li className="muted">No projects yet. Start one, or start an agent in a worktree.</li> : null}
      </ul>
      <div className="muted small-note">{lounge} in the garden, not working in a project's worktree{onBreak ? `; ${onBreak} from projects on a break there` : ""}. Click someone to move them.</div>
      {error ? <div className="warn warn-dismiss">{error}<button className="ghost small" onClick={() => setError(null)}>OK</button></div> : null}
    </aside>
  );
}

/**
 * One team up close: where it stands and who holds it up, what each member is doing, the
 * work it handed over or has to review, and what was said in it with how far each got.
 */
/** The project's leases, one line each while held or waited on ("Capture: Ada · 2 waiting", "Land: Nga"), read again whenever the office changes. */
function useLeaseLines(teamId: string, world: WorldState): string[] {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    fetch(`/api/world/teams/${teamId}/lease`)
      .then((res) => (res.ok ? (res.json() as Promise<{ leases?: LeaseView[] }>) : { leases: [] }))
      .then((body) => live && setLines((body.leases ?? []).map(leaseLine).filter((l): l is string => l !== null)), () => live && setLines([]));
    return () => { live = false; };
  }, [teamId, world]);
  return lines;
}

export function TeamPanel({ team, world, agents, state, waiting, onAgent, onAnswer, onGo, onClose }: {
  team: WorldTeam;
  world: WorldState;
  agents: Map<string, WorldAgent>;
  state: InboxState;
  waiting: Map<string, Waiting>;
  onAgent: (agentId: string) => void;
  onAnswer: (itemId: string) => void;
  onGo: () => void;
  onClose: () => void;
}) {
  const members = [...agents.values()].filter((a) => a.teamId === team.id).sort((a, b) => Number(b.role === "lead") - Number(a.role === "lead"));
  const line = teamLine(team, agents);
  const doing = (a: WorldAgent) => a.doing ?? state.tasks.find((t) => a.taskIds.includes(t.id) && t.activity)?.activity ?? a.title ?? "";
  const work = teamWork(world, team.id);
  const [view] = useThreadView();
  const said = teamMessages(world, team.id);
  // A chat: the newest 30, oldest at the top and newest just above the message box.
  const talk = chatOrder(view === "me" ? said.filter(withMe) : said, 30);
  const between = said.filter((m) => !withMe(m)).length;
  const leases = useLeaseLines(team.id, world);
  const rules = useRulesMarks(world);
  // The page comment whose conversation is open: while it has a field that field is the panel's one field, so the
  // message box gives way.
  const [talking, setTalking] = useState<{ team: string; id: string } | null>(null);
  const onComment = talking?.team === team.id ? talking.id : null;
  const [commentField, setCommentField] = useState(false);
  const toComment = !!onComment && commentField;
  const scroll = useStickToBottom(team.id, talk.at(-1));

  return (
    <aside className="world-panel agent chat-panel">
      <div className="panel-head">
        <strong className="team-title">{team.name}</strong>
        <PipelineButton teamId={team.id} teamName={team.name} />
        <button className="ghost small" onClick={onGo} title="Fly to this team's bay in the hall">Go there</button>
        <button className="ghost small" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <div className="agent-status">
        <span className="lamp" style={{ background: TEAM_LAMP[team.status].color }} />
        <span className={team.status === "blocked" ? "team-blocked" : ""}>{line.text}</span>
        <span className="muted" title={team.path ?? undefined}> · {team.standing ? "always on" : `worktree on ${team.branch ?? "an unknown branch"}`}</span>
      </div>
      {team.blockedBy.length ? (
        <div className="agent-waiting">
          {team.blockedBy.map((id) => {
            const a = agents.get(id);
            const w = waiting.get(id);
            if (!a) return null;
            return w ? (
              <button key={id} className="waiting-item" onClick={() => onAnswer(w.itemIds[0]!)}>
                <CardBadge kind={w.type}>{TYPE_LABEL[w.type]}</CardBadge> {a.name} is waiting for your answer
              </button>
            ) : (
              <button key={id} className="waiting-item" onClick={() => onAgent(id)}>{a.stoppedWhy ? `${a.name} stopped: ${a.stoppedWhy}. Open them` : `${a.name} is stuck at a question: open them`}</button>
            );
          })}
        </div>
      ) : null}

      {/* Two scroll areas: the team's own (members, page comments, handed-over work) stays in reach however long the
          chat under it is, and the chat rests at its newest message. */}
      <div key={team.id} className="panel-info" role="group" aria-label={`About ${team.name}`}>
      {leases.map((line) => <p key={line} className="muted small-note">{line}</p>)}
      {team.stalled ? <p className="warn small-note">{stallLine(team.stalled)}.</p> : null}
      {!!team.unpresentedCommits && <p className="muted small-note">{team.unpresentedCommits} {team.unpresentedCommits === 1 ? "commit" : "commits"} not shown to you yet</p>}
      <UnlandedList items={(world.unlanded ?? []).filter((u) => u.teamId === team.id)} />
      {team.purpose ? <p className="team-purpose">{team.purpose}</p> : null}
      {team.handsTo ? <div className="muted small-note">Hands its finished work to {world.teams.find((t) => t.id === team.handsTo)?.name ?? "another team"}.</div> : null}

      <div>
        <div className="section-label">Members</div>
        <ul className="member-list">
          {members.map((m) => (
            <li key={m.id}>
              <button className="member" onClick={() => onAgent(m.id)}>
                <span className="lamp" style={{ background: LAMP[m.status].color }} title={agentLabel(m)} />
                <span className="member-name">{m.name}{m.role === "lead" ? <span className="muted"> · {leadTitle(team).toLowerCase()}</span> : null}</span>
                <span className="muted member-doing">{m.stoppedWhy || m.terminalAsks ? agentLabel(m) : doing(m) || agentLabel(m)}{m.helpers.length ? ` · ${m.helpers.length} ${m.helpers.length === 1 ? "helper" : "helpers"}` : ""}</span>
                <span className="muted member-model" title={runsOnTitle(m)}>{runsOn(m).model}<RulesMarkNote mark={rules.get(m.id)} /></span>
              </button>
            </li>
          ))}
          {!members.length ? <li className="muted small-note">Nobody yet. Start an agent in its worktree, or click an agent and pick this project.</li> : null}
        </ul>
      </div>

      <PageCommentsSection key={team.id} teamId={team.id} open={onComment} onOpen={(id) => setTalking(id ? { team: team.id, id } : null)} onField={setCommentField} />

      {work.length ? (
        <div>
          <div className="section-label">Work handed over</div>
          <ul className="order-list">
            {work.map((w) => <WorkRow key={w.id} work={w} world={world} agents={agents} />)}
          </ul>
        </div>
      ) : null}

      </div>
      <div className="chat-scroll" ref={scroll.box}>
      <div className="chat-scroll-body" ref={scroll.body}>
      {said.length ? (
        <>
          <div className="thread-head">
            <div className="section-label">Said in and to {team.name}</div>
            <ThreadToggle />
          </div>
          <HiddenLine count={between} />
          <ol className="chat" aria-label={`Said in and to ${team.name}`}>
            {talk.map((m) => <ChatMessage key={m.id} message={m} agents={agents} />)}
          </ol>
        </>
      ) : null}
      </div>
      </div>

      {toComment ? (
        <div className="instruct comment-talking">
          <span className="muted small-note">Your words go to the page comment above.</span>
          <button type="button" className="ghost small" onClick={() => setTalking(null)}>Write to {team.name}</button>
        </div>
      ) : <TellTeam team={team} members={members} autoFocus heading={false} />}
    </aside>
  );
}

/** One agent up close: who they are, what they are doing, a box to message them, and their seat. */
export function AgentPanel({ agent, world, state, waiting, asking, onConversation, onAnswer, onGo, onClose, onTeam }: {
  agent: WorldAgent;
  world: WorldState;
  state: InboxState;
  waiting: Waiting | null;
  /** What its session asks before a tool call, waiting on you: answered right here. */
  asking: readonly PermissionItem[];
  /** Opens its conversation in the office's own view, when the office runs its session. */
  onConversation: (() => void) | null;
  onAnswer: (itemId: string) => void;
  onGo: () => void;
  onClose: () => void;
  /** Back to the team panel this agent was opened from. */
  onTeam: (() => void) | null;
}) {
  const [name, setName] = useState(agent.name);
  // A name changed elsewhere, such as by taking over a lead's, shows here too.
  useEffect(() => setName(agent.name), [agent.name]);
  const [error, setError] = useState<string | null>(null);
  // An error belongs to the agent it came from.
  useEffect(() => setError(null), [agent.id]);
  const tasks = state.tasks.filter((t) => agent.taskIds.includes(t.id));
  const team = world.teams.find((t) => t.id === agent.teamId) ?? null;
  const agents = new Map(world.agents.map((a) => [a.id, a]));
  const thread = conversation(world, agent.id).slice(-20);
  const scroll = useStickToBottom(agent.id, thread.at(-1));
  // What you and the agent said is in the thread; the rest is the office talking.
  const said = agentMessages(world, agent.id).filter((m) => !withMe(m));
  const items = waiting ? waiting.itemIds.map((id) => state.items.find((i) => i.id === id)!).filter(Boolean) : [];
  const agentUse = usageLine(world.usage?.agents[agent.id], world.usage?.meters ?? []);
  const run = (p: Promise<unknown>) => p.then(() => setError(null), (e: Error) => setError(e.message));
  // A lead record nothing ever ran behind, whose place and name this running agent can take.
  const lead = team ? world.agents.find((a) => a.teamId === team.id && a.role === "lead") : undefined;
  const talk = talkMark(agent);
  const runs = runsOn(agent);
  const rules = useRulesMarks(world);
  const stranded = lead && lead.id !== agent.id && lead.status === "offline" && !lead.ran && agent.status !== "offline" ? lead : null;
  const rename = () => {
    if (name.trim() && name.trim() !== agent.name) void run(api.updateAgent(agent.id, { name: name.trim() }));
    else setName(agent.name);
  };

  return (
    <aside className="world-panel agent chat-panel">
      {onTeam && team ? <button className="ghost small back" onClick={onTeam}>← {team.name}</button> : null}
      <div className="panel-head">
        <input
          className="agent-name"
          value={name}
          aria-label="Name"
          onChange={(e) => (setError(null), setName(e.target.value))}
          onBlur={rename}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        <button className="ghost small" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <div className="agent-status">
        <span className="lamp" style={{ background: LAMP[agent.status].color }} />
        {agentLabel(agent)}
        <span className="muted">
          {" · "}{HARNESS_INFO[agent.harness].label}
          <span title={agent.model?.id}> · {runs.model}</span>
          <span> · {runs.effort}</span>
          {talk ? <span className="talk-mark" title={talk.title}> · {talk.label}</span> : null}
          <RulesMarkNote mark={rules.get(agent.id)} />
          {agent.project ? ` · ${agent.project}` : ""}
        </span>
      </div>

      {items.length || asking.length ? (
        <div className="agent-waiting">
          <div className="section-label">{!asking.length && items.every((i) => i.toRead) ? "Replies to read" : "Waiting for you"}</div>
          {asking.map((p) => <PermissionCard key={p.id} item={p} compact />)}
          {items.map((i) => (
            <button key={i.id} className="waiting-item" onClick={() => onAnswer(i.id)}>
              <CardBadge kind={i.type}>{TYPE_LABEL[i.type]}</CardBadge> {i.title}{i.toRead ? <span className="muted"> · reply to read</span> : null}
            </button>
          ))}
        </div>
      ) : null}

      {/* As in the team panel: the details and the chat scroll on their own, the chat resting above the message box. */}
      <div key={agent.id} className="panel-info" role="group" aria-label={`About ${agent.name}`}>
      {agentUse ? <div className="muted small-note usage-line">{agentUse}</div> : null}
      <Effort key={agent.id} agent={agent} />
      <SwitchHarness key={`switch-${agent.id}`} agent={agent} switches={world.switches} />
      {agent.cwd ? <code className="agent-cwd" title={agent.cwd}>{agent.cwd}</code> : null}
      <RestartRules key={`rules-${agent.id}`} agent={agent} mark={rules.get(agent.id)} onError={setError} />
      <AgentGiven key={`given-${agent.id}`} agent={agent} />
      {agent.helpers.length ? (
        <div className="agent-helpers">
          <span className="muted">Helpers running:</span> {agent.helpers.map((h) => `${h.type}, started ${ago(h.startedAt)}`).join(", ")}
        </div>
      ) : null}

      {tasks.map((t) => (
        <div key={t.id} className="agent-task">
          <div className="section-label">{t.title}</div>
          {t.activity ? <div>Doing now: {t.activity}</div> : null}
          {t.nextMilestone ? <div className="muted">Next: {t.nextMilestone}</div> : null}
        </div>
      ))}

      <div className="agent-seat">
        <label>
          <span>Project</span>
          <select value={agent.teamId ?? ""} onChange={(e) => void run(api.updateAgent(agent.id, { teamId: e.target.value || null }))}>
            <option value="">Its own worktree's project, or the lounge</option>
            {world.teams.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </label>
        {team && agent.role !== "lead" ? (
          <button className="ghost small" onClick={() => void run(api.updateAgent(agent.id, { role: "lead" }))}>Make {agent.name} the {leadTitle(team).toLowerCase()}</button>
        ) : team ? <span className="muted small-note">{leadTitle(team)} of {team.name}</span> : null}
        {stranded && team ? (
          <button
            className="ghost small"
            title={`${stranded.name} never ran in herdr: ${agent.name} takes over the name and what was said to ${stranded.name}, and that record goes`}
            onClick={() => void run(api.updateAgent(agent.id, { role: "lead", takeName: true }))}
          >
            Make {agent.name} the {leadTitle(team).toLowerCase()} and take {stranded.name}’s name
          </button>
        ) : null}
      </div>

      <div className="row">
        <button className="ghost small" onClick={onGo}>Walk over</button>
        {onConversation ? <button className="ghost small" onClick={onConversation}>Open conversation</button> : null}
        <MoveAgent agent={agent} onError={setError} />
        {removable(agent) ? <button className="ghost small danger" onClick={() => confirmRemove(agent) && void run(api.removeAgent(agent.id).then(onClose))}>Remove from the office</button> : null}
      </div>
      </div>
      {error ? <div className="warn warn-dismiss">{error}<button className="ghost small" onClick={() => setError(null)}>OK</button></div> : null}

      <div className="chat-scroll" ref={scroll.box}>
      <div className="chat-scroll-body" ref={scroll.body}>
      <BetweenAgents messages={said} agents={agents} />
      {agent.doing ? <div className="agent-doing">{agent.doing}</div> : null}
      <Conversation agent={agent} messages={thread} between={said.length} onOpenItem={onAnswer} />
      </div>
      </div>

      <TellAgent agent={agent} />
    </aside>
  );
}

/** Answering in the office: the same review view as the inbox, over the office. */
export function AnswerModal({ detail, agent, agents, inLine = true, position, of, onNext, onDone, onClose }: {
  detail: ItemDetail | null;
  agent: string | null;
  /** Whether the item is one waiting on you; one opened from a timeline link may be answered already. */
  inLine?: boolean;
  agents: Map<string, WorldAgent>;
  /** Which question this is of how many, for a chat that goes on through several. */
  position: number;
  of: number;
  onNext: (() => void) | null;
  /** Once a question has been answered or put aside: on to the next, or close when none are left. */
  onDone: () => void;
  onClose: () => void;
}) {
  const who = agent ? agents.get(agent) : null;
  const heading = answerHeading({ inLine, asker: who?.name ?? null, item: detail?.item ?? null, owner: detail ? agentName(detail.task) : null, position, of, reply: !!detail?.toRead });
  // The reply bar of a try or review sits below what scrolls, so it never covers the card (ItemDetailView replyBar).
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  return (
    <div className="world-modal" role="dialog" aria-label="Answer" onClick={onClose}>
      <div className="world-modal-card answer-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <span>
            <strong>{heading.title}</strong>
            {heading.note ? <span className="muted"> · {heading.note}</span> : null}
          </span>
          <button className="ghost small" onClick={onClose} aria-label="Close">✕ <kbd>Esc</kbd></button>
        </div>
        <div className="answer-body">
          {detail ? <ItemDetailView key={detail.item.id} detail={detail} onNext={onNext} onDone={onDone} onAnswered={onDone} replyBar={foot} /> : <p className="muted">Loading question…</p>}
        </div>
        <div className="answer-foot" ref={setFoot} />
      </div>
    </div>
  );
}

export function Legend() {
  const shown: Array<WorldAgent["status"]> = ["working", "blocked", "done", "idle", "offline"];
  return (
    <div className="world-legend">
      {shown.map((s) => (
        <span key={s}>
          <span className="lamp" style={{ background: LAMP[s].color }} />
          {LAMP[s].label}
        </span>
      ))}
    </div>
  );
}
