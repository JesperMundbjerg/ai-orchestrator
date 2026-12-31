// The office world: what the snapshot of the floor shows and when it is built. An agent is whatever herdr sees running plus every
// inbox task not bound to a running agent; a team is a project's worktree or a standing team. This is the façade the HTTP layer, the
// office's composition root and the tests use, and it keeps what is shared by everything under it: the memoised snapshot, the projection
// of agents and teams into it, what agents report (activity, model, effort) and the reaction that follows a change. The rest lives in
// the module that owns it:
//
//   roster.ts        who is in the office: identity, registration, placement, seats, leads, names, who a caller is
//   teamstore.ts     the team records and the roles and merge instructions kept with them
//   teams.ts         what a team does: create, standing start, worktrees, merge, finish
//   briefs.ts        what a lead and its crew are told, and the lead announcement
//   desktop.ts       sessions outside herdr that said hello
//   repositories.ts  what git says about folders, and the repositories a project can be made in
//   identity.ts      the identity strings; agent-source.ts the terminal multiplexer's interface
//
// What is said between agents is kept and delivered by messages.ts, and a team becoming blocked is announced once (react).

import type { DatabaseSync, StatementSync } from "node:sqlite";
import { statSync } from "node:fs";
import { join } from "node:path";
import type {
  ActivityEvent, AgentConversation, AgentModel, AgentRole, EffortReport, Harness, Repository, SessionInput, SwitchesView, TeamStatus, TerminalAsks, WorldAgent, WorldState, PendingMessage, PendingReply, MessageAck,
} from "../shared/types.ts";
import { replyTurn } from "../shared/agent-client.ts";
import { modelLabel } from "../shared/models.ts";
import { Activity } from "./activity.ts";
import { ReviewFallback } from "./review-fallback.ts";
import { CLAUDE_MODELS, type CrewTreeStore } from "./crewtree.ts";
import { effortAllowed, effortRefusal } from "../shared/crewtree.ts";
import { ADAPTER_FILE } from "./adapter.ts";
import type { Inbox as InboxService, OfficeInputs } from "./inbox.ts";
import type { LaneRegistration } from "./queue.ts";
import type { LeadWatchInbox } from "./leadwatch.ts";
import type { WaiverInbox } from "./pipelines/waiver.ts";
import { InboxError } from "./errors.ts";
import { liveIdentity } from "./identity.ts";
import { sessionKey } from "./db.ts";
import { Messages } from "./messages.ts";
import { Pipelines } from "./pipelines/store.ts";
import { Waivers } from "./pipelines/waiver.ts";
import { sameModel, SessionFiles } from "./models.ts";
import { PaneNames } from "./panenames.ts";
import type { Usage } from "./usage.ts";
import { EFFORT_TIMEOUT_MS, Efforts } from "./effort.ts";
import { whyStuck } from "../shared/stuck.ts";
import { Unpresented } from "./unpresented.ts";
import { LeadWatch } from "./leadwatch.ts";
import { mergeInstructionBody } from "./unlanded-merge.ts";
import { Unlanded } from "./unlanded.ts";
import { withOffline } from "../shared/waiting.ts";
import type { AgentSource } from "./agent-source.ts";
import { mayRunUnseen } from "./whereabouts.ts";
import { Briefs } from "./briefs.ts";
import { Desktops } from "./desktop.ts";
import { FinishedRecords } from "./records/finished.ts";
import type { Transcripts } from "./records/transcripts.ts";
import type { RunRecords } from "./metrics/runs.ts";
import { Repositories } from "./repositories.ts";
import { NONE, PANE_RECORD_LIFE_MS, Roster } from "./roster.ts";
import { Teams } from "./teams.ts";
import { TeamStore } from "./teamstore.ts";
import { Nudges } from "./nudges.ts";

export type { AgentSource, LiveAgent } from "./agent-source.ts";
export { hookSettings } from "./briefs.ts";
export { agentId, liveIdentity } from "./identity.ts";

type Inbox = () => OfficeInputs;

/**
 * What the office's composition root (office.ts) gives World as it is built. Each is optional so a test can
 * build the office's floor alone; none is set afterwards.
 */
export interface WorldWiring {
  /** The founder's crew tree. Leads read it, so an edit reaches them without a restart. */
  crew?: CrewTreeStore;
  /** The founder's subscription use. */
  usage?: Usage;
  /** The inbox's replies waiting for a pane, typed by the office. */
  replies?: Pick<InboxService, "typeable" | "claimTyping" | "typed">;
  /** Where images attached to a message are stored. */
  uploads?: InboxService["uploads"];
  /** Where the founder is asked: a team with no lead online that others wait on (lead watch), and exact-SHA repair waivers. */
  decisions?: LeadWatchInbox & WaiverInbox;
  /** A lane's verified registered session (standing.ts). */
  laneRegistration?: LaneRegistration;
  /** The standing lanes ("project/lane") an agent is the registered running session of (standing.ts). */
  standingHolds?: (agent: WorldAgent) => string[];
  /** Panes the office does not see yet or any more: those of agents being switched to another harness (switch.ts). */
  hiddenPanes?: () => ReadonlySet<string>;
  /** Agents being switched: what waits for them is held until the new session has its brief (switch.ts). */
  held?: () => ReadonlySet<string>;
  /** The switches, for the view of each (switch.ts; built after World, so read when drawn). */
  switches?: () => { view(agents: WorldAgent[]): SwitchesView } | null;
  /** The office's reminder ledger (nudges.ts), one instance for every reminder the floor runs; one over `db` without it. */
  nudges?: Nudges;
  /** The office's transcript copies (records/transcripts.ts): finishing a project brings its agents' copies up to date. */
  transcripts?: Transcripts;
  /** Where what git ignores in a removed worktree is kept (leftovers.ts). */
  leftovers?: string;
  /** Who may run while herdr is silent (whereabouts.ts `Whereabouts`); without it everyone not last seen in the office. */
  unseen?: () => ReadonlySet<string>;
  /** Whether a process on this Mac has a Claude conversation (sdk/restart-mark.ts), for a revive while herdr is silent. */
  conversationRuns?: (sessionId: string, cwd: string) => Promise<"runs" | "no" | { unsure: string }>;
  /** The office's run records (metrics/runs.ts): a session is filed under the agent and team it is first seen running as. */
  runs?: Pick<RunRecords, "seen">;
  /** Where the founder can move an agent's session, its terminal or the office (sdk/move.ts; built after World, so read when drawn). */
  moves?: () => { offer(agent: Pick<WorldAgent, "harness" | "role" | "paneId" | "id">): "office" | "terminal" | null; bringBack?(handle: string): Promise<string>; offerRestart?(agent: Pick<WorldAgent, "harness" | "role" | "paneId" | "id">): 1 | 2 | null; restarting?(session: SessionInput): string | null; holding?(): ReadonlySet<string>; asking?(agentId: string): TerminalAsks | null; startedWith?(paneId: string, sessionId: string): { model: string; effort: string; at: number } | null } | null;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));

/** A model as `--model` takes it: claude's alias or an id, never a flag. Whether it exists is claude's to say. */
const MODEL_ID = /^[A-Za-z0-9][\w.:@/[\]-]*$/;

/** Passes one reaction may run for changes it made itself before it stops and waits for the next change. */
const MAX_REACTION_PASSES = 20;
/** How long a snapshot is reused while nothing it reads changes: what is derived from the clock (a tool line, a listener gone quiet) is never older. */
const SNAPSHOT_MS = 1000;

/**
 * Freezes what a reader of a shared snapshot walks and might change: the state, its lists and their entries (an agent,
 * a team, a message). Deeper values can be a collaborator's own cached objects (an adapter, a stall) and are left alone.
 */
function freezeSnapshot(state: WorldState): WorldState {
  for (const value of Object.values(state)) {
    if (!Array.isArray(value)) continue;
    for (const entry of value) if (entry && typeof entry === "object") Object.freeze(entry);
    Object.freeze(value);
  }
  return Object.freeze(state);
}

export class World {
  private db: DatabaseSync;
  private source: AgentSource | null;
  private inbox: Inbox;
  private now: () => Date;
  private unseen: () => ReadonlySet<string>;
  private repos: Repositories;
  private desktops: Desktops;
  private teamStore: TeamStore;
  private roster: Roster;
  private briefs: Briefs;
  /** What a team does: create, finish, merge (teams.ts). */
  private lifecycle: Teams;
  /**
   * Whether a reaction has run since the service started: the first only takes note of the teams already blocked
   * (`blocked:<team>` in the ledger, said to nobody), so a start never announces how things stood.
   */
  private reacted = false;
  /** Idle agents with work that never reached the team's landing branch (unlanded.ts). */
  readonly unlanded: Unlanded;
  /** Desktop sessions listening live at the last look, so the board redraws when one starts or stops. */
  private liveDesktops = "";
  /** The model and effort each agent ran on at the last reaction; null before the first. */
  private runsOn: string | null = null;
  readonly messages: Messages;
  readonly pipelines: Pipelines;
  /** Founder-only exact-SHA repair waivers; the service wires in the inbox. */
  readonly waivers: Waivers;
  /** The founder's crew tree (WorldWiring); none in a test of the floor alone. */
  readonly crew: CrewTreeStore | null;
  private activity = new Activity();
  private reviewFallback = new ReviewFallback(undefined, () => this.onChange("activity"));
  private efforts = new Efforts();
  /** Session files, for the model of an agent whose harness does not report it. */
  private files: SessionFiles;
  private activityTimer: NodeJS.Timeout | null = null;
  private unpresented: Unpresented;
  /** Teams with no lead online while others wait on them; the founder is asked to make someone lead. */
  readonly leadWatch: LeadWatch;
  /** Standing lanes lend their names, and herdr's panes show office names. */
  private paneNames: PaneNames;
  private listener: (reason: string) => void = () => {};
  /** Whatever changed in the office; the service wires it. Every call also makes the next snapshot build afresh. */
  get onChange(): (reason: string) => void {
    return this.changed;
  }
  set onChange(fn: (reason: string) => void) {
    this.listener = fn;
  }
  private changed = (reason: string): void => {
    this.revision++;
    this.listener(reason);
  };
  /** Panes the office does not see yet or any more: an agent being switched to another harness (switch.ts) sets them. */
  private readonly hiddenPanes: () => ReadonlySet<string>;
  /** Agents being switched to another harness, and what each can be switched to; switch.ts sets it. */
  private readonly switches: () => { view(agents: WorldAgent[]): SwitchesView } | null;
  private readonly moves: NonNullable<WorldWiring["moves"]>;
  /** The founder's subscription use (WorldWiring). */
  readonly usage: Usage | null;
  /** What the office has reminded whom of (WorldWiring). */
  readonly nudges: Nudges;
  /** What finishing a project keeps so it can be revived (records/finished.ts). */
  readonly finished: FinishedRecords;
  private runs: Pick<RunRecords, "seen"> | null;

  constructor(db: DatabaseSync, source: AgentSource | null, inbox: Inbox, now: () => Date = () => new Date(), files = new SessionFiles(), wiring: WorldWiring = {}) {
    this.db = db;
    this.crew = wiring.crew ?? null;
    this.usage = wiring.usage ?? null;
    const standingHolds = wiring.standingHolds ?? (() => []);
    this.hiddenPanes = wiring.hiddenPanes ?? (() => NONE);
    this.switches = wiring.switches ?? (() => null);
    this.moves = wiring.moves ?? (() => null);
    // Their ticks keep what the snapshot shows (unlanded work, unpresented commits, stalls) in memory: a tick that
    // changed it, from the reaction or anywhere else, says so and the next snapshot builds afresh.
    const ticked = () => { this.revision++; };
    this.nudges = wiring.nudges ?? new Nudges(db);
    this.unpresented = new Unpresented(db, ticked, this.nudges);
    this.source = source;
    this.inbox = inbox;
    this.now = now;
    this.unseen = wiring.unseen ?? (() => mayRunUnseen(db, source));
    this.files = files;
    this.repos = new Repositories(now);
    this.desktops = new Desktops(db, now);
    this.finished = new FinishedRecords(db, wiring.transcripts ?? null, now);
    this.runs = wiring.runs ?? null;
    this.teamStore = new TeamStore(db, now, { pipelines: () => this.pipelines, onChange: (reason) => this.onChange(reason) });
    // Sending names its recipients: who they are must be reconciled first.
    this.messages = new Messages(db, source, () => this.state(), now, (redrawOnly) => this.onChange(redrawOnly ? "activity" : "world"), {
      replies: wiring.replies,
      uploads: wiring.uploads,
      laneRegistration: wiring.laneRegistration,
      pipelines: () => this.pipelines,
      goneAfterMs: PANE_RECORD_LIFE_MS,
      held: () => new Set([...(wiring.held?.() ?? []), ...(this.moves()?.holding?.() ?? [])]),
      nudges: this.nudges,
      unseen: this.unseen,
      transcript: (sessionId) => this.files.transcript("claude", sessionId),
    });
    this.roster = new Roster(db, {
      source, inbox, now, repos: this.repos, desktops: this.desktops, teams: this.teamStore, messages: this.messages,
      hiddenPanes: this.hiddenPanes, standingHolds,
      state: () => this.state(), snapshot: () => this.snapshot(), onChange: (reason) => this.onChange(reason), invalidate: ticked,
      announceLead: (id) => this.briefs.announceLead(id),
      nudges: this.nudges,
      unseen: this.unseen,
      restarting: (session) => this.moves()?.restarting?.(session) ?? null,
    });
    this.paneNames = new PaneNames({ claimName: (id, name) => this.roster.claimName(id, name), renamePane: source?.renamePane?.bind(source), registered: () => this.messages.laneRegistration, now: () => this.now().getTime() });
    this.pipelines = new Pipelines(db, () => this.snapshot(), { now, changed: () => this.onChange("world"), landedWork: (run) => this.messages.acceptLanded(run), talkOf: (id) => this.messages.talkOf(id), notice: (id, text, mark) => this.messages.notice(id, text, { about: "pipeline" }, mark), withdraw: (messageId) => this.messages.withdraw(messageId) });
    this.waivers = new Waivers(db, () => this.state(), now, { inbox: wiring.decisions, changed: () => this.onChange("world") });
    this.unlanded = new Unlanded(db, {
      state: () => this.snapshot(),
      checkout: (cwd) => this.repos.checkout(cwd),
      landing: (checkout) => this.repos.landing(checkout),
      merge: (team, top) => team ? mergeInstructionBody(team.name, { text: team.mergeInstruction ?? "", path: team.mergeInstructionPath ?? "" }, [top, ...this.briefs.roleRoots(team, this.snapshot().agents.filter((a) => a.teamId === team.id))]) : null,
      runs: (teamId, top) => this.openRuns(teamId, top),
      waitsFor: (teamId, top, head) => this.pipelines.waitsFor(teamId, top, head),
      switching: (state) => new Set((state.switches?.recent ?? []).filter((x) => x.step !== "done" && x.step !== "failed").map((x) => x.agentId)),
      tell: (agentId, text, v2) => void this.messages.notice(agentId, text, { about: "unlanded", ...(v2 ? { text: v2 } : {}) }),
      tellFounder: (text, agentIds, at) => this.messages.founderNotices.record("Unlanded work", text, agentIds, at),
      changed: ticked,
    }, {}, this.nudges);
    this.leadWatch = new LeadWatch(db, now, {
      makeLead: (id) => { this.roster.updateAgent(id, { role: "lead" }); },
      desktopLead: (agent) => this.desktops.spokeAt(agent),
      handOver: (teamId, from, to) => this.messages.handOverQueued(teamId, from, to),
      // `state` is generated from the snapshot (migration 32): the partial index finds the open runs without reading the rest.
      openRuns: (teamId) => (this.db.prepare("SELECT id FROM pipeline_runs WHERE team_id = ? AND state = 'open' ORDER BY created_at").all(teamId) as Row[])
        .map((r) => this.pipelines.get(str(r.id))),
      changed: ticked,
    }, wiring.decisions ?? null);
    this.briefs = new Briefs({
      source, now, repos: this.repos, teams: this.teamStore, messages: this.messages, pipelines: this.pipelines, leadWatch: this.leadWatch,
      crew: this.crew, standingHolds, snapshot: () => this.snapshot(), resolve: (session) => this.roster.resolve(session),
    });
    this.lifecycle = new Teams(db, {
      source, now, repos: this.repos, teams: this.teamStore, roster: this.roster, briefs: this.briefs, pipelines: this.pipelines, messages: this.messages,
      crew: this.crew, state: () => this.state(), snapshot: () => this.snapshot(), onChange: (reason) => this.onChange(reason),
      finished: this.finished, desktops: () => this.desktops.list(), transcripts: wiring.transcripts ?? null,
      leftovers: wiring.leftovers ?? null, conversationRuns: wiring.conversationRuns,
      bringBack: (handle) => {
        const back = this.moves()?.bringBack?.(handle);
        if (!back) throw new InboxError(409, "this office runs no sessions itself, so it has none to start again");
        return back;
      },
    });
  }

  /**
   * The office as it stands, reconciled first: for a change that needs fresh identity (a caller just seen, a
   * placement about to be made). Reconciling is skipped while nothing it reads has changed, so this is cheap when
   * the office is settled. Reads that only show the office use `snapshot()`.
   */
  state(): WorldState {
    this.reconcile();
    return this.snapshot();
  }

  /**
   * Writes what the office learned from presence and tasks into its records: registration, last seen (at most once a
   * minute per agent), revival, adoption of new worktrees, seats in opened panes, folded leads and appointed leads. It
   * runs from the coalesced reaction (react), so after any presence, inbox or office change, and from `state()` before a
   * change that needs fresh identity. Its projection seeds the snapshot memo, so the reads after it build nothing.
   */
  reconcile(): void {
    if (this.memo?.reconciled && this.fresh(this.memo)) return;
    const built = this.build(true);
    this.remember(built, true);
  }

  /**
   * The office as the database, presence and activity show it now. Pure: it never writes, so a GET is a read. It
   * shows what the last `reconcile()` recorded; an agent seen since then is shown once the reaction reconciles it.
   * Memoised until anything it reads changes: a write on this connection (total_changes) or another one
   * (data_version), presence, an office change (onChange/invalidate), or a second passing. Frozen: callers share it.
   */
  snapshot(): WorldState {
    if (this.memo && this.fresh(this.memo)) return this.memo.state;
    return this.remember(this.build(false), false);
  }

  /** Something the snapshot reads outside the database changed (usage, a switch, a redraw): the next read builds afresh. */
  invalidate(): void {
    this.revision++;
  }

  private memo: { key: string; at: number; state: WorldState; reconciled: boolean } | null = null;
  private revision = 0;
  private changesQuery: StatementSync | null = null;
  private versionQuery: StatementSync | null = null;

  /**
   * What the snapshot depends on, read cheaply: the change counters of the database, presence (with the model each session
   * the office runs is on), office changes, and the adapter files of the repositories it showed (edited by hand, with
   * nothing else changing).
   */
  private memoKey(repositories: readonly Repository[]): string {
    this.changesQuery ??= this.db.prepare("SELECT total_changes() AS n");
    this.versionQuery ??= this.db.prepare("PRAGMA data_version");
    const changes = (this.changesQuery.get() as Row).n;
    const version = (this.versionQuery.get() as Row).data_version;
    const live = this.source?.live() ?? [];
    const presence = live.map((a) => `${a.paneId}\0${a.harness}\0${a.sessionId}\0${a.cwd}\0${a.status}\0${a.name}\0${a.title}\0${this.source?.model?.(a.paneId)?.runs ?? ""}`).join("\n");
    const hidden = [...this.hiddenPanes()].join(",");
    const adapters = repositories.map((r) => {
      const stat = statSync(join(r.root, ADAPTER_FILE), { throwIfNoEntry: false });
      return stat ? `${stat.mtimeMs}:${stat.size}` : "";
    }).join(",");
    return `${changes}|${version}|${this.revision}|${this.source?.available() ?? false}|${hidden}|${adapters}|${presence}`;
  }

  private fresh(memo: { key: string; at: number; state: WorldState }): boolean {
    // Inside a transaction the snapshot sees writes that may still roll back, and total_changes does not go back.
    if (this.db.isTransaction) return false;
    const now = this.now().getTime();
    return now >= memo.at && now - memo.at < SNAPSHOT_MS && memo.key === this.memoKey(memo.state.repositories);
  }

  private remember(state: WorldState, reconciled: boolean): WorldState {
    freezeSnapshot(state);
    this.memo = this.db.isTransaction ? null : { key: this.memoKey(state.repositories), at: this.now().getTime(), state, reconciled };
    return state;
  }

  /** The projection of `snapshot()`; with `write`, the reconciliation of `reconcile()` too, applied as it goes. */
  private build(write: boolean): WorldState {
    const inbox = this.inbox();
    const projectOfTask = new Map(inbox.tasks.map((t) => [t.id, inbox.projects.find((p) => p.id === t.projectId)?.name ?? null]));
    // An item the founder wrote on waits on the agent's answer, not on the founder.
    const waitedOn = new Set(inbox.items.filter((i) => i.state === "needs_attention" && i.blocking && !i.awaitingAgent).map((i) => i.taskId));
    const { agents, rows, teams } = this.roster.identify(inbox.tasks, new Set(inbox.items.filter((i) => i.state === "needs_attention").map((i) => i.taskId)), write);

    const sessions = new Map<string, string | null>();
    const unseen = this.unseen();
    const world = agents.map(({ sessionId, ...a }): WorldAgent => {
      const row = rows.get(a.identity)!;
      sessions.set(str(row.id), sessionId);
      const running = this.running(str(row.id), a.harness, sessionId, a.cwd, a.paneId);
      if (write && a.paneId && sessionId) {
        this.roster.recordSession(str(row.id), sessionKey(a.harness, sessionId));
        if (a.harness !== "manual") this.runs?.seen(a.harness, sessionId, { agentId: str(row.id), agentName: str(row.name), teamId: row.team_id ? str(row.team_id) : null, role: str(row.role), backend: a.paneId.startsWith("sdk:") ? "sdk" : "herdr" });
      }
      // A restart that waits at a question in the terminal: nothing but an answer there takes it on, whatever herdr shows.
      const terminalAsks = this.moves()?.asking?.(str(row.id)) ?? null;
      return {
        ...a,
        ...(terminalAsks ? { status: "blocked" as const, terminalAsks } : {}),
        id: str(row.id),
        name: str(row.name),
        project: (a.cwd ? this.repos.checkout(a.cwd)?.repoName : null) ?? projectOfTask.get(a.taskIds[0] ?? "") ?? null,
        branch: (a.cwd ? this.repos.checkout(a.cwd)?.branch : null) ?? null,
        teamId: row.team_id ? str(row.team_id) : null,
        role: str(row.role) as AgentRole,
        waitingOnYou: a.taskIds.some((t) => waitedOn.has(t)),
        ...this.activityOf(str(row.id), a.status),
        model: running.model,
        sessionName: this.activity.sessionNameOf(str(row.id), sessionId),
        ...this.controls(a.harness, sessionId, a.paneId, str(row.role) as AgentRole, str(row.id), running.model?.id ?? null, running.effort),
        ran: Boolean(row.ran_at),
        ...(a.status === "offline" && row.ran_in === "terminal" && unseen.has(str(row.id)) ? { statusUnknown: true as const } : {}),
        ...(Number(row.talk) === 2 ? { talk: 2 as const } : {}),
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
    if (write) this.roster.appointLeads(world, teams, rows);
    const work = this.messages.work();
    const now = this.now().getTime();
    for (const agent of world) agent.reviewExcerpt = this.reviewFallback.forAgent(agent, world, work, teams, now);
    const switches = this.switches();

    return {
      agents: world,
      teams: teams.map((team) => ({ ...team, unpresentedCommits: team.standing ? 0 : this.unpresented.count(team.path), ...teamStatus(world.filter((a) => a.teamId === team.id)), stalled: this.leadWatch.stall(team.id), leadRoleProblem: this.briefs.leadRoleProblem(team, world), mergeInstructionProblem: this.briefs.mergeProblem(team, world) })),
      unlanded: [...this.unlanded.list()],
      messages: withOffline(this.messages.list(), world, teams),
      withFounder: withOffline(this.messages.withFounder(), world, teams),
      itemTalk: inbox.talk ?? [],
      work,
      repositories: this.repos.list(world, teams),
      herdr: this.source?.available() ? "connected" : "unavailable",
      ...(switches ? { switches: switches.view(world) } : {}),
      ...(this.usage ? { usage: this.usage.view(world.map((a) => ({ ...a, sessionId: sessions.get(a.id) ?? null })), teams) } : {}),
    };
  }

  /** Open pipeline runs of a team whose candidate is in a checkout, with the next step each still needs. */
  private openRuns(teamId: string, top: string): Array<{ id: string; head: string; next: string | null }> {
    return this.pipelines.teamView(teamId).runs
      .filter((r) => r.state === "open" && !r.archived && (r.candidate.checkout === top || r.candidate.checkout.startsWith(`${top}/`)))
      .map((r) => {
        const step = r.steps.find((x) => x.state !== "inactive" && x.state !== "done");
        return { id: r.id, head: r.candidate.head, next: step ? `${step.nodeId} (${step.state})` : null };
      });
  }

  /**
   * What an agent's harness reports it doing, the model it runs and its session's name. An unknown session is
   * ignored rather than an error, since a hook must never get in an agent's way. `modelFor` is
   * asked for the model when the caller has to read it from somewhere, given the one known now, and says when it was written.
   */
  report(session: SessionInput, events: ActivityEvent[], helperId: string | null = null, modelFor?: (known: AgentModel | null) => { model: AgentModel; at: number | null } | null): { ok: boolean } {
    if (!events.length && !helperId && !modelFor) return { ok: true };
    let agent: Pick<WorldAgent, "id" | "cwd">;
    try {
      agent = this.roster.activityAgent(session);
    } catch {
      return { ok: false };
    }
    const now = this.now().getTime();
    if (helperId) this.activity.touchHelper(agent.id, helperId, now);
    let changed = false;
    for (const e of events) changed = this.activity.record(agent.id, e, now, agent.cwd) || changed;
    const sessionId = session.sessionId ?? null;
    const said = events.findLast((e) => e.kind === "model")?.model;
    const { model, at } = (said ? { model: said, at: now } : modelFor?.(this.activity.told(agent.id, sessionId)?.model ?? null)) ?? { model: null, at: null };
    if (model?.id && model.label) changed = this.activity.setModel(agent.id, sessionId, model, at ?? now) || changed;
    const named = events.findLast((e) => e.kind === "session_name");
    if (named) changed = this.activity.setSessionName(agent.id, sessionId, typeof named.sessionName === "string" ? named.sessionName : null) || changed;
    if (sessionId && session.harness) for (const e of events) {
      if (e.kind !== "effort" || !e.effort) continue;
      changed = this.efforts.report(session.harness, sessionId, e.effort, now) || changed;
      // A session the office runs (Pi's office extension reports its own) starts again at the level it last said.
      const held = this.source?.handleOf?.(session.harness, sessionId);
      if (held && typeof e.effort.current === "string") this.source!.keepEffort?.(held, e.effort.current);
    }
    // Seen at once by the next read; tool calls come several a second, and the office redraws at most a few times a second.
    if (changed) this.revision++;
    if (changed && !this.activityTimer) {
      this.activityTimer = setTimeout(() => {
        this.activityTimer = null;
        this.onChange("activity");
      }, 400);
      this.activityTimer.unref?.();
    }
    return { ok: true };
  }

  /**
   * The model an agent's session runs, and for a Claude session the effort its transcript says (null when it does not;
   * absent for another harness, whose own integration reports it). What the harness reported wins over its session file,
   * except where a Claude transcript is newer: a hook says the model as a session starts, a /model switch only shows there.
   * A Claude session the office runs itself says its own (sdk/running-model.ts), which wins over both, unknown yet or not.
   */
  private running(id: string, harness: Harness, sessionId: string | null, cwd: string | null, paneId: string | null): { model: AgentModel | null; effort?: string | null } {
    const own = paneId ? this.source?.model?.(paneId) : null;
    if (own) return { model: own.runs ? { id: own.runs, label: modelLabel(own.runs) } : null };
    const told = this.activity.told(id, sessionId);
    if (told && harness !== "claude") return { model: told.model };
    const read = this.files.reading(harness, sessionId, this.now().getTime(), cwd);
    const same = !!told && !!read.model && sameModel(told.model, read.model);
    const model = told && (same || read.at === null || read.at <= told.at) ? told.model : read.model;
    if (harness !== "claude" || !sessionId) return { model };
    // The level is the one its reply ran at, on the model it ran on: another model has its own.
    const effort = model && read.model && sameModel(model, read.model) ? read.effort : null;
    // One the office started here, nothing said since (a reply, a /model switch): it runs as it was started.
    const started = effort === null && paneId ? this.moves()?.startedWith?.(paneId, sessionId) : null;
    if (started && (read.at === null || read.at <= started.at)) return { model: model ?? { id: started.model, label: modelLabel(started.model) }, effort: started.effort };
    return { model, effort };
  }

  setEffort(agentId: string, level: unknown) {
    const agent = this.snapshot().agents.find((a) => a.id === agentId);
    const now = this.now().getTime();
    const office = !!agent?.paneId && !!this.source?.inOffice?.(agent.paneId);
    const sessionId = !agent ? null : office ? this.officeEffort(agent.harness, agent.paneId!, now) : (this.roster.join(this.inbox().tasks).find((a) => a.identity === agent.identity)?.sessionId ?? null);
    if (!agent?.paneId || !sessionId || !agent.capabilities?.changeEffort) throw new InboxError(409, "this agent has no session-only effort control");
    const above = typeof level === "string" ? effortRefusal(CLAUDE_MODELS, agent.model?.id ?? agent.capabilities.changeModel?.current, level) : null;
    if (above) throw new InboxError(400, above);
    const result = this.efforts.request(agent.harness, sessionId, level, now);
    // The office holds this session's effort: it changes it itself, and the session's answer settles the request.
    if (office && this.source?.effort?.(agent.paneId) && this.source.setEffort) {
      const { id, level: wanted } = result.request!;
      this.source.setEffort(agent.paneId, wanted).then(() => null, (err: unknown) => (err instanceof Error ? err.message : String(err))).then((error) => {
        this.efforts.settle(agent.harness, sessionId, id, error);
        this.invalidate();
        this.onChange("activity");
      });
    }
    // Even if the integration disappears, a quiet office must redraw the unconfirmed failure.
    setTimeout(() => this.onChange("activity"), EFFORT_TIMEOUT_MS).unref();
    this.invalidate();
    this.onChange("activity");
    return result;
  }

  /**
   * What an agent the office runs keeps its effort under: its harness's own conversation, which its `LiveAgent` leaves off
   * and its own integration reports under (Pi's office extension). When the office holds the session's effort itself (a
   * Claude session in the office), it is said again now, so it is fresh while the session runs.
   */
  private officeEffort(harness: Harness, paneId: string, now: number): string | null {
    const session = this.source?.harnessSession?.(paneId)?.sessionId ?? null;
    const held = session ? (this.source?.effort?.(paneId) ?? null) : null;
    if (session && held) this.efforts.held(harness, session, held.current, held.levels, now);
    return session;
  }

  /**
   * Changes the model a running session the office runs is on, from its next model request on (a running turn's included),
   * and keeps it for its next start. `ref` is the agent's id, its office name, or the name its session was started under when
   * one session has it (as `inbox say` finds one). A session above the model's highest effort is brought down to it, and
   * `effort` says to what. Resolves once claude took it; rejects with why not.
   */
  async setModel(ref: string, wanted: string): Promise<{ ok: true; agentName: string; model: string; was: string | null; effort?: string }> {
    const model = wanted.trim();
    if (!MODEL_ID.test(model)) throw new InboxError(400, `${JSON.stringify(wanted)} is not a model id: name one such as claude-opus-5-6, or opus`);
    const name = ref.trim().toLowerCase();
    const agents = this.snapshot().agents;
    const started = (this.source?.live() ?? []).filter((l) => l.name?.trim().toLowerCase() === name);
    const agent = agents.find((a) => a.id === ref) ?? agents.find((a) => a.name.toLowerCase() === name)
      ?? (started.length === 1 ? agents.find((a) => a.paneId === started[0]!.paneId) : undefined);
    if (!agent) throw new InboxError(404, `nobody called ${ref} in the office`);
    const control = agent.capabilities?.changeModel;
    if (!agent.paneId || !control || !this.source?.setModel) {
      throw new InboxError(409, agent.paneId && this.source?.inOffice?.(agent.paneId)
        ? `${agent.name}'s session has no model the office changes: only a running Claude session has`
        : `${agent.name} does not run in the office: change its model in its own terminal (/model)`, "model_unavailable");
    }
    const before = this.source.effort?.(agent.paneId)?.current ?? null;
    await this.source.setModel(agent.paneId, model);
    const after = this.source.effort?.(agent.paneId)?.current ?? null;
    this.invalidate();
    this.onChange("activity");
    return { ok: true, agentName: agent.name, model, was: agent.model?.id ?? control.current, ...(after && after !== before ? { effort: after } : {}) };
  }

  /** Effort control, and for a session the office runs itself, its conversation view, Stop and its model. */
  private controls(harness: Harness, sessionId: string | null, paneId: string | null, role: AgentRole, id: string, model: string | null, observed?: string | null): Pick<WorldAgent, "capabilities" | "effort"> {
    const now = this.now().getTime();
    const office = !!paneId && !!this.source?.inOffice?.(paneId);
    const found = office ? this.efforts.view(harness, this.officeEffort(harness, paneId!, now), now) : this.efforts.view(harness, sessionId, now, observed);
    // An office session with nothing to say yet (still starting) has no control, not a terminal command's reason for none.
    const view = office && !found.effort ? { capabilities: {} } : found;
    const move = this.moves()?.offer({ harness, role, paneId, id }) ?? null;
    const restartTalk = this.moves()?.offerRestart?.({ harness, role, paneId, id }) ?? null;
    const running = office ? (this.source?.model?.(paneId!) ?? null) : null;
    // Only the levels its model may run at are offered (crewtree.ts CLAUDE_MODELS).
    const levels = view.capabilities.changeEffort?.levels.filter((e) => effortAllowed(CLAUDE_MODELS, model ?? running?.current, e));
    const capabilities = { ...view.capabilities, ...(levels ? { changeEffort: { levels } } : {}), ...(move ? { move } : {}), ...(restartTalk ? { restartTalk } : {}) };
    if (!office) return { ...view, capabilities };
    return { ...view, capabilities: { ...capabilities, interrupt: true, conversation: true, ...(running ? { changeModel: { current: running.current, models: CLAUDE_MODELS.map(({ id, label }) => ({ id, label })) } } : {}) } };
  }

  /** The most recent part of the agent's conversation, for the office's conversation view. */
  conversation(agentId: string): AgentConversation {
    const handle = this.heldHandle(agentId, "conversation");
    return { agentId, ...this.source!.conversation!(handle) };
  }

  /** Stops the agent's running turn (Stop); it stays, idle, and what it asked is withdrawn. */
  async interrupt(agentId: string): Promise<{ ok: true }> {
    await this.source!.interrupt!(this.heldHandle(agentId, "interrupt"));
    return { ok: true };
  }

  private heldHandle(agentId: string, what: "conversation" | "interrupt"): string {
    const agent = this.snapshot().agents.find((a) => a.id === agentId);
    if (!agent) throw new InboxError(404, "no such agent");
    if (!agent.paneId || !agent.capabilities?.[what] || !this.source?.[what]) {
      throw new InboxError(409, what === "conversation" ? "this agent's conversation is in its terminal, not the office" : "this agent is stopped in its terminal, not from the office");
    }
    return agent.paneId;
  }

  /** The integration reports actual state and fetches only its own pending request. */
  pollEffort(session: SessionInput, report: EffortReport) {
    this.roster.activityAgent(session);
    if (!session.harness || !session.sessionId) throw new InboxError(400, "effort control needs a session id and harness");
    this.report(session, [{ kind: "effort", effort: report }]);
    return { request: this.efforts.pending(session.harness, session.sessionId, this.now().getTime()) };
  }

  private activityOf(agentId: string, status: WorldAgent["status"]): Pick<WorldAgent, "doing" | "helpers"> {
    const { doing, helpers } = this.activity.of(agentId, this.now().getTime());
    // A tool line is only true while the agent works; herdr knows when it stopped.
    return { doing: status === "working" || status === "unknown" ? doing : null, helpers };
  }

  /**
   * `POST /api/agent/messages`: the office messages waiting for a calling session outside herdr, claimed for it
   * (messages.ts `pending`). Collecting them live keeps a desktop session running in the office; a session herdr runs
   * gets nothing here, as its messages are typed into its pane.
   */
  collectMessages(session: SessionInput, mode: "live" | "boundary" | "pull"): PendingMessage[] {
    const agent = this.roster.resolve(session);
    if (agent.paneId) return [];
    const desktop = mode === "live" ? this.desktops.find(session) : null;
    if (desktop) {
      this.desktops.listened(desktop);
      if (!desktop.listening) this.onChange("world");
    }
    const state = this.snapshot();
    return this.messages.pending(state.agents.find((a) => a.id === agent.id) ?? agent, state, session.sessionId ?? null);
  }

  /**
   * `POST /api/agent/replies`: the founder's replies a calling session collected, each with its `turn` when the session
   * reads talk v2. The session is looked up only when there are replies and someone in the office reads v2, so an
   * office without v2 hands replies over exactly as before.
   */
  withTurns(session: SessionInput, replies: PendingReply[]): PendingReply[] {
    if (!replies.length || !this.messages.anyOnV2()) return replies;
    let agent: WorldAgent;
    try {
      agent = this.roster.resolve(session);
    } catch {
      return replies; // not an agent of the office: today's replies
    }
    return this.messages.talkOf(agent.id) === 2 ? replies.map((r) => ({ ...r, turn: replyTurn(r) })) : replies;
  }

  /** `POST /api/agent/messages/ack`: the calling session settles a message it collected. */
  acknowledgeMessage(session: SessionInput, ref: string, error?: string): MessageAck {
    return this.messages.acknowledge(this.roster.resolve(session), ref, error);
  }

  /**
   * The office telling a project's lead something it saw, such as a headless browser left running.
   * False when the project has no lead to tell. `about` is what a session on talk v2 sees it is about.
   */
  tellLead(teamId: string, text: string, about = "notice"): boolean {
    const lead = this.snapshot().agents.find((a) => a.teamId === teamId && a.role === "lead");
    if (!lead) return false;
    this.messages.notice(lead.id, text, { about });
    return true;
  }

  /** An agent by its record, whether the office lists it or not (a project's crew are not listed while offline); null for one removed. */
  agentRecord(id: string): { id: string; name: string; role: WorldAgent["role"]; teamId: string | null } | null {
    const row = this.db.prepare("SELECT id, name, role, team_id FROM world_agents WHERE id = ? AND removed = 0").get(id) as Row | undefined;
    return row ? { id: str(row.id), name: str(row.name), role: row.role === "lead" ? "lead" : "member", teamId: row.team_id ? str(row.team_id) : null } : null;
  }

  /** The agent a session of the office's own is, by its exact identity: its harness, folder and name, never its name alone. */
  agentOfSession(session: { harness: Harness; cwd: string; name: string | null }): string | null {
    if (!session.name) return null;
    const row = this.db.prepare("SELECT id FROM world_agents WHERE identity = ?").get(liveIdentity({ ...session, sessionId: null, paneId: "" })) as Row | undefined;
    return row ? str(row.id) : null;
  }

  crewTree(): CrewTreeStore {
    if (!this.crew) throw new InboxError(404, "this service has no crew tree");
    return this.crew;
  }

  /**
   * Runs after anything changed: hands queued instructions to agents that have become free,
   * and announces a team that has just become blocked. The first run only takes note of how
   * things stand, so a restart does not re-announce every team that was already stuck.
   */
  react(): Promise<void> {
    // One reaction decides at a time: a change it makes while deciding (a notice, a claim) asks for one more pass
    // after this one, never a nested one. What it then awaits (typing into panes) runs on alongside later reactions,
    // each recipient guarded by its claim, so a pane that never answers holds up nobody else.
    if (this.deciding) {
      this.reactAgain = true;
      return Promise.resolve();
    }
    this.deciding = true;
    const passes: Promise<void>[] = [];
    try {
      for (let pass = 0; pass === 0 || this.reactAgain; pass++) {
        if (pass === MAX_REACTION_PASSES) {
          console.error(`office: still changing after ${MAX_REACTION_PASSES} reactions in a row; the next change reacts again`);
          break;
        }
        this.reactAgain = false;
        passes.push(this.reactOnce());
      }
    } finally {
      this.deciding = false;
      this.reactAgain = false;
    }
    return Promise.all(passes).then(() => {});
  }

  private deciding = false;
  private reactAgain = false;

  private async reactOnce(): Promise<void> {
    const state = this.state();
    // Leads the office made itself are told now; each is latched before its notice, so a reaction that notice sets off repeats nothing.
    this.roster.announceOwed();
    this.paneNames.sync(state);
    // A session's record is written before its agent exists: it is told whose it is as soon as the office knows.
    for (const a of state.agents) if (a.paneId) this.source?.knownAs?.(a.paneId, a.id);
    const changed = this.unpresented.tick(state, this.now().getTime(), (lead, text, v2) => { this.messages.notice(lead, text, v2); });
    const stalled = this.leadWatch.tick(state);
    // A desktop session that stopped collecting live goes offline without any call: redraw when that set changes.
    const liveDesktops = this.desktops.listeningKey();
    const presence = liveDesktops !== this.liveDesktops;
    this.liveDesktops = liveDesktops;
    // An idle agent's /model switch is only in its transcript, and calls nothing: redraw when what the agents run on changed.
    const runsOn = state.agents.map((a) => `${a.id} ${a.model?.id} ${a.effort?.current}`).join("\n");
    const switched = this.runsOn !== null && runsOn !== this.runsOn;
    this.runsOn = runsOn;
    let unlanded = false;
    try { unlanded = this.unlanded.tick(state, this.now().getTime()); } catch (err) { console.error(`unlanded work: ${(err as Error).message}`); }
    if (changed || stalled || unlanded || presence || switched) this.onChange("activity"); // redraw only; do not recursively react
    const notices = this.becameBlocked(state, this.now().getTime());
    const agents = new Map(state.agents.map((a) => [a.id, a]));
    await Promise.all([
      ...notices.map((t) => this.source?.notify(`${t.name} is blocked`, `${whyStuck(t.blockedBy.flatMap((id) => agents.get(id) ?? []))}.`).catch(() => {})),
      this.messages.deliver(state),
    ]);
    // A long busy wait is not a stuck sender: let the first free reaction deliver before
    // observing what is STILL queued, using presence reconciled by the delivery guard.
    if (this.messages.watch(this.snapshot())) this.onChange("activity");
    await this.messages.founderNotices.dispatch(this.source ? (title, body) => this.source!.notify(title, body) : null);
  }


  /**
   * The teams to announce as blocked: once per blocked stretch, the latch (`blocked:<team>`) set before the notice and
   * resolved when the team is no longer blocked, so neither a re-entrant reaction nor a restart repeats one.
   */
  private becameBlocked(state: WorldState, now: number): WorldState["teams"] {
    const first = !this.reacted;
    this.reacted = true;
    const out: WorldState["teams"] = [];
    for (const team of state.teams) {
      const key = `blocked:${team.id}`;
      if (team.status !== "blocked") {
        if (this.nudges.open(key)) this.nudges.resolve(key, now);
        continue;
      }
      if (!this.nudges.due(key, now)) continue;
      this.nudges.say(key, { target: first ? "" : "founder", stage: 1, at: now, cooldownMs: null });
      if (!first) out.push(team);
    }
    return out;
  }

  /** What the façade hands on: each is the module's own, named in the header. */
  paneOpened(...args: Parameters<Roster["paneOpened"]>) { return this.roster.paneOpened(...args); }
  resolve(...args: Parameters<Roster["resolve"]>) { return this.roster.resolve(...args); }
  hello(...args: Parameters<Roster["hello"]>) { return this.roster.hello(...args); }
  agent(...args: Parameters<Roster["agent"]>) { return this.roster.agent(...args); }
  /**
   * The founder's change to an agent. A crew member put on another team goes with its crew worktree (`Teams.foundersMove`),
   * so a worktree and whoever works in it are never on two teams; the rest of the change is the roster's as before.
   */
  updateAgent(id: string, patch: Parameters<Roster["updateAgent"]>[1]): WorldAgent {
    if (typeof patch.teamId !== "string" || patch.takeName || !this.lifecycle.foundersMove(id, patch.teamId)) return this.roster.updateAgent(id, patch);
    const { teamId: _moved, ...rest } = patch;
    return Object.keys(rest).length ? this.roster.updateAgent(id, rest) : this.roster.agent(id);
  }
  claimName(...args: Parameters<Roster["claimName"]>) { return this.roster.claimName(...args); }
  removeAgent(...args: Parameters<Roster["removeAgent"]>) { return this.roster.removeAgent(...args); }
  standingGuard(...args: Parameters<Roster["standingGuard"]>) { return this.roster.standingGuard(...args); }
  /** When a desktop session last called the office (desktop.ts). */
  desktopSpoke(...args: Parameters<Desktops["spokeAt"]>) { return this.desktops.spokeAt(...args); }
  leadStart(...args: Parameters<Briefs["leadStart"]>) { return this.briefs.leadStart(...args); }
  leadStartFor(...args: Parameters<Briefs["leadStartFor"]>) { return this.briefs.leadStartFor(...args); }
  brief(...args: Parameters<Briefs["brief"]>) { return this.briefs.brief(...args); }
  teams(...args: Parameters<TeamStore["teams"]>) { return this.teamStore.teams(...args); }
  createTeam(...args: Parameters<Teams["createTeam"]>) { return this.lifecycle.createTeam(...args); }
  createDesktopTeam(...args: Parameters<Teams["createDesktopTeam"]>) { return this.lifecycle.createDesktopTeam(...args); }
  openWorktree(...args: Parameters<Teams["openWorktree"]>) { return this.lifecycle.openWorktree(...args); }
  finishWorktree(...args: Parameters<Teams["finishWorktree"]>) { return this.lifecycle.finishWorktree(...args); }
  startCrew(...args: Parameters<Teams["startCrew"]>) { return this.lifecycle.startCrew(...args); }
  finishing(...args: Parameters<Teams["finishing"]>) { return this.lifecycle.finishing(...args); }
  finishCrew(...args: Parameters<Teams["finishCrew"]>) { return this.lifecycle.finishCrew(...args); }
  moveCrew(...args: Parameters<Teams["moveCrew"]>) { return this.lifecycle.moveCrew(...args); }
  devEnv(cwd: string): Record<string, string> { return this.lifecycle.devEnv(cwd); }
  updateTeam(...args: Parameters<Teams["updateTeam"]>) { return this.lifecycle.updateTeam(...args); }
  worktrees(...args: Parameters<Teams["worktrees"]>) { return this.lifecycle.worktrees(...args); }
  addWorktree(...args: Parameters<Teams["addWorktree"]>) { return this.lifecycle.addWorktree(...args); }
  removeWorktree(...args: Parameters<Teams["removeWorktree"]>) { return this.lifecycle.removeWorktree(...args); }
  mergeTeam(...args: Parameters<Teams["mergeTeam"]>) { return this.lifecycle.mergeTeam(...args); }
  deleteTeam(...args: Parameters<Teams["deleteTeam"]>) { return this.lifecycle.deleteTeam(...args); }
  finishedProjects() { return this.lifecycle.finishedProjects(); }
  revive(...args: Parameters<Teams["revive"]>) { return this.lifecycle.revive(...args); }
  reviveCrew(...args: Parameters<Teams["reviveCrew"]>) { return this.lifecycle.reviveCrew(...args); }
}

/** Where a team stands: stuck when its lead is, or when someone is and nobody is still working. One that waits for a sign-in is not the team's to see to. */
export function teamStatus(members: WorldAgent[]): { status: TeamStatus; blockedBy: string[] } {
  const stuck = members.filter((m) => (m.status === "blocked" && !m.awaitsSignIn) || m.waitingOnYou);
  const working = members.some((m) => m.status === "working" && !m.waitingOnYou);
  const leadStuck = stuck.some((m) => m.role === "lead");
  if (stuck.length && (leadStuck || !working)) return { status: "blocked", blockedBy: stuck.map((m) => m.id) };
  if (working) return { status: "working", blockedBy: [] };
  if (members.some((m) => m.status !== "offline")) return { status: "idle", blockedBy: [] };
  return { status: "offline", blockedBy: [] };
}
