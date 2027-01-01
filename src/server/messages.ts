// What is said in the office: your instructions to a team, agents' messages to each other and
// their answers to you, finished work handed to another team, and that team's verdict. Every message is stored with
// one delivery row per agent it is meant for. A delivery is typed into the agent's terminal
// only once herdr reports the agent free, one prompt at a time per agent: what queued up while it
// was busy goes in that one prompt, oldest first, each with its sender and age. The
// founder's answer to a review item goes the same way to a session nothing else would hand it to
// while it is idle (no live integration): typed in the words the hook uses. A session outside herdr (a desktop
// session) has no pane to type into: it collects its deliveries over HTTP and acknowledges each (`pending`, `acknowledge`).

import type { DatabaseSync } from "node:sqlite";
import { afterCommit, atomic } from "./store/atomic.ts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { AllLeadsResult, CrewReport, Delivery, DeliveryState, Message, MessageAck, MessageKind, OfficeNotice, PendingMessage, PendingReply, Team, Work, WorkState, WorldAgent, WorldState } from "../shared/types.ts";
import { MARKERS_SETTLED_ABOUT, formatReply, imageLines, replyTurn } from "../shared/agent-client.ts";
import { ACK_GRACE_MS, imageIds, type Inbox } from "./inbox.ts";
import { InboxError } from "./errors.ts";
import type { Uploads } from "./uploads.ts";
import { laneRecipient, type LaneRegistration } from "./queue.ts";
import { WaitingMessages } from "./waiting.ts";
import { offlineRecipient, withOffline } from "../shared/waiting.ts";
import { MessageLoops } from "./loops.ts";
import { OfficeNotices } from "./notices.ts";
import { CrewWrites, checkSummary } from "./crewwrites.ts";
import { CommentHolds, commentTurn, storedFacts, type CommentFacts, type Given, type Held } from "./commentturns.ts";
import { Undelivered, type GoneDeliveries } from "./undelivered.ts";
import { mayRunUnseen } from "./whereabouts.ts";
import { leftBeforeArrival } from "../shared/delivery.ts";
import type { AgentSource } from "./agent-source.ts";
import type { Said as EnvelopeSaid } from "../shared/envelope.ts";
import { AgentStartingError, UnconfirmedError } from "./agent-starting.ts";
import { requestFingerprint } from "./fingerprint.ts";
import { withInboxPath } from "./inboxtext.ts";
import { mintThread } from "./thread-ids.ts";
import { inboxCommand } from "../shared/pipeline-cli.ts";
import type { PipelineGateInput, PipelineRun } from "../shared/pipeline.ts";
import type { Pipelines } from "./pipelines/store.ts";
import { Nudges } from "./nudges.ts";
import { envelopeFor, render, saidOf, type Envelope, type EnvelopeKind, type Said as Origin } from "../shared/envelope.ts";

type Replay = { clientId?: string; scope: string; fingerprint: string };
const replayRequest = (operation: string, caller: string | null, target: string | null, input: unknown, clientId?: string): Replay =>
  ({ clientId, scope: JSON.stringify([operation, caller ?? "founder", target]), fingerprint: requestFingerprint(input) });
const normalizedImages = (images?: string[]) => [...new Set(images ?? [])].sort();

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));
const opt = (v: unknown): string | null => (v == null ? null : String(v));

const MESSAGES_SHOWN = 60;
/** Your conversation with the agents is kept apart from the rest, so it outlasts the office's own talk. */
const WITH_FOUNDER_SHOWN = 200;
/** How agents address you: `inbox say founder "…"`. No agent can be named this. */
export const FOUNDER = "founder";
const REVIEWED_SHOWN = 30;
export const MAX_TEXT = 8000;
/**
 * A message that carries one page comment (the comment itself, a follow-up on it, or its move to another team) holds all
 * of it, every part of which is bounded already (pagecomments.ts); a group too long for MAX_TEXT goes as several messages.
 */
const ONE_COMMENT_MAX = 3 * MAX_TEXT;
/** An agent is free for a new prompt when it has finished its turn and is not asking anything. */
const FREE: ReadonlySet<WorldAgent["status"]> = new Set(["idle", "done"]);
/**
 * Free, or blocked only because its session stopped on its own (stoppedWhy: a usage limit, an account to see to), which
 * asks nothing and takes the next message as its harness does. While a usage limit is known to hold, only the founder's
 * own words go in (`limited`); the office carries it on after the reset (sdk/limit-resume.ts).
 */
const takesPrompt = (agent: WorldAgent): boolean => FREE.has(agent.status) || Boolean(agent.stoppedWhy);
/** What queued up while an agent was busy is typed as one prompt; this many at most, the rest in the next. */
const MAX_BATCHED = 50;
/** Startup refusals are safe to retry, but a pane with nobody behind it must not wait forever. */
const STARTUP_WAIT_MS = 3 * 60_000;
/**
 * One prompt holds about this many characters of messages, each of them whole; the rest wait, whole, for the next one.
 * It is what one message may hold, so a pane is given no more at once than a single long message always gave it.
 */
const BATCH_CHARS = MAX_TEXT;
/**
 * How long a message that needs no action waits for the agent's next turn before it starts one itself: under the 10
 * minutes after which the founder is told that messages wait undelivered (undelivered.ts).
 */
const QUIET_MS = 9 * 60_000;
/**
 * An agent whose last turn ended longer ago than this is started by no message that needs no action: its next turn reads
 * its whole conversation afresh, which such a message is not worth. They wait for a turn that something else starts.
 */
const LONG_QUIET_MS = 60 * 60_000;
/** What an entry's own heading or tag line adds to its text, about. */
const ENTRY_HEAD_CHARS = 150;

/** Why `fyi` is refused on words for the founder. */
export const FYI_TO_FOUNDER = "fyi is for agents: words for the founder are only shown, and start no turn";

/** Why `urgent` is refused from anyone but a lead, and to anyone but its own crew. */
export const URGENT_TO_CREW = "urgent is a lead's word to its own crew: say it without urgent, and it comes when they are free";

/** Whether a message goes into a running turn whatever else waits: the founder's own words, and what a lead marked urgent. A lead's answers go too (`intoTurn`). */
const goesIn = (row: Row): boolean => byFounder(row) || Number(row.urgent) === 1;
const byFounder = (row: Row): boolean => !row.from_agent_id && !row.from_office;

/**
 * Whether a message needs no action, so it starts no turn of its own: one its sender (the office too) marked `fyi`, or a crew
 * member's progress report that asks nothing and needs nothing. Only what the sender marked counts, never the wording; all else, and always the founder's, does.
 */
export function needsNoAction(row: Row): boolean {
  if (!row.from_agent_id && !row.from_office) return false;
  if (Number(row.fyi) === 1) return true;
  if (!row.report) return false;
  const report = JSON.parse(str(row.report)) as CrewReport;
  return report.status === "progress" && !report.questions && !report.needsOutside;
}

/**
 * Which of an agent's waiting messages go in its next prompt, oldest first; none while all that waits needs no action
 * and has not waited QUIET_MS since it was said, however long it has waited when `hold`. Nothing is ever shortened: an agent that got a message's first line
 * only did not know there was more, nor did its sender. The founder's own always go now, however many characters; then
 * what needs action, then the rest, each while there is room, up to the first that does not fit, so within its kind none
 * overtakes an older one.
 */
function nextBatch(rows: Row[], at: number, hold = false): Row[] {
  const quiet = new Set(rows.filter((row) => needsNoAction(row) && (hold || at - Date.parse(str(row.created_at)) < QUIET_MS)));
  if (quiet.size === rows.length) return [];
  const size = (row: Row): number => str(row.text).length + ENTRY_HEAD_CHARS;
  const now = new Set(rows.filter(byFounder).slice(0, MAX_BATCHED));
  let room = BATCH_CHARS - [...now].reduce((sum, row) => sum + size(row), 0);
  for (const row of [...rows.filter((r) => !quiet.has(r)), ...quiet]) {
    if (byFounder(row)) continue;
    if (now.size >= MAX_BATCHED || (now.size && size(row) > room)) break;
    now.add(row);
    room -= size(row);
  }
  return rows.filter((row) => now.has(row));
}

/** Said in a prompt that leaves messages waiting, or has more parts after it, so its reader knows a later word may be among them. */
const moreNote = (waiting: number, following = 0): string => [
  ...(following ? [`${following} more ${following === 1 ? "follows" : "follow"} this`] : []),
  ...(waiting ? [`${waiting} more ${waiting === 1 ? "waits" : "wait"} for your next turn`] : []),
].join(" · ");

/** Messages cut into prompts that go one right after another, in plain age order: each whole, and a new part when one holds no more. */
function parts(rows: Row[]): Row[][] {
  const out: Row[][] = [];
  let room = 0;
  for (const row of rows) {
    const size = str(row.text).length + ENTRY_HEAD_CHARS;
    if (!out.length || size > room || out.at(-1)!.length >= MAX_BATCHED) { out.push([]); room = BATCH_CHARS; }
    out.at(-1)!.push(row);
    room -= size;
  }
  return out;
}

/** What Messages is given by whoever builds it (World, from the office's composition root); each is optional for a test of messages alone. */
export interface MessagesWiring {
  /** The office's reminder ledger (nudges.ts), for acknowledgment loops and undelivered episodes; one over `db` without it. */
  nudges?: Nudges;
  replies?: Pick<Inbox, "typeable" | "claimTyping" | "typed">;
  uploads?: Uploads;
  laneRegistration?: LaneRegistration;
  /** Read when used: World builds its Pipelines after its Messages. */
  pipelines?: () => Pipelines | null;
  goneAfterMs?: number | null;
  /** Agents being switched (switch.ts): what waits for them is held. */
  held?: () => ReadonlySet<string>;
  /** Who may run while herdr is silent (whereabouts.ts); without it everyone not last seen in the office. */
  unseen?: () => ReadonlySet<string>;
  /** Where a Claude session's transcript is (models.ts), so a page comment's follow-up knows of a compaction; none without it. */
  transcript?: (sessionId: string) => string | null;
}

export class Messages {
  private db: DatabaseSync;
  private source: AgentSource | null;
  private world: () => WorldState;
  private now: () => Date;
  private changed: (redrawOnly?: boolean) => void;
  /** The inbox's replies waiting for a pane; without them (a test of messages alone) none is typed. */
  private readonly replies: MessagesWiring["replies"] | null;
  /** Where images you attach are stored; without it a message carries none. */
  private readonly uploads: Uploads | null;
  /** A lane's verified registered session: `inbox say mission-control` reaches it without a herdr rename. */
  readonly laneRegistration: LaneRegistration;
  /** Domain gate, World's: checks and delivery ledger share this store's transaction. */
  private readonly wiredPipelines: () => Pipelines | null;
  private get pipelines(): Pipelines | null { return this.wiredPipelines(); }
  /** How long an agent not running (nor holding a task) may be unseen before what waits for it fails as gone; null: only removed agents. */
  private readonly goneAfterMs: number | null;
  /** Agents being switched to another harness or restarted on another talk version: what waits for them is held until the new session has its brief. */
  readonly held: () => ReadonlySet<string>;
  private readonly unseen: () => ReadonlySet<string>;
  /** Agents a reply is being typed into; like a message being sent, it keeps them busy. */
  private typingTo = new Set<string>();
  /**
   * What this office wrote into a running turn and is not read yet, by its hand-over: more may go in after it. Anything else
   * on its way is a prompt the session may not have taken up, which nothing may overtake; so, as nothing stored tells the
   * two apart, is all that an office before this one wrote.
   */
  private steered = new Set<string>();
  /** Messages in running turns this office follows to their end, by their hand-over (`handed`). */
  private following = new Set<string>();
  private waiting = new WaitingMessages();
  private loops: MessageLoops;
  readonly founderNotices: OfficeNotices;
  private crewWrites: CrewWrites;
  private commentHolds: CommentHolds;
  private undelivered: Undelivered;
  /** One announcement per transaction, however many of this module's calls nest in it. */
  private readonly announce = () => this.changed();

  /** The regular reaction observes waits and publishes committed office-to-founder notices. */
  watch(state: WorldState): boolean {
    const gone = this.failGone(state);
    return this.undelivered.tick(state, this.now().getTime(), this.founderNotices) || gone;
  }

  /**
   * Deliveries to someone the office knows is gone for good fail with that reason, and each sender
   * hears once, batched per recipient, in the same commit. The first run after a start sweeps old rows.
   * While herdr is unreadable never for someone who may run unseen (whereabouts.ts).
   */
  private failGone(state: WorldState): boolean {
    const unseen = this.unseen();
    const gone = this.undelivered.gone(state, this.now().getTime(), this.held(), this.goneAfterMs).filter((g) => !unseen.has(g.agentId));
    if (!gone.length) return false;
    this.atomic(() => this.giveUp(gone, state, true));
    return true;
  }

  /** The founder is removing `agentId`, whose waiting deliveries the caller then drops: their senders are told first. */
  removing(agentId: string, state: WorldState): void {
    const gone = this.undelivered.gone(state, this.now().getTime(), this.held(), this.goneAfterMs, new Set([agentId]));
    if (gone.length) this.atomic(() => this.giveUp(gone, state, false));
  }

  /** In the caller's transaction: optionally fail the rows, and tell each agent sender once with a line per gone recipient, the founder by an office notice. */
  private giveUp(gone: GoneDeliveries[], state: WorldState, fail: boolean): void {
    const at = this.now();
    const failRow = this.db.prepare("UPDATE message_deliveries SET state = 'failed', error = ?, updated_at = ? WHERE message_id = ? AND agent_id = ? AND state = 'queued'");
    const told = new Map<string | null, string[]>();
    for (const g of gone) {
      const error = g.removed ? `${g.name} is gone: removed from the office, so this can no longer be typed to them.` : `${g.name} is gone: not running in the office for a day or more, so this can no longer be typed to them.`;
      if (fail) for (const id of g.messageIds) failRow.run(error, at.toISOString(), id, g.agentId);
      for (const s of g.senders) {
        if (s.office) continue;
        const lines = told.get(s.sender) ?? [];
        lines.push(`${s.count} message${s.count === 1 ? "" : "s"} to ${g.name} ${s.count === 1 ? "was" : "were"} not delivered: ${g.name} is gone; re-send to whoever took over.`);
        told.set(s.sender, lines);
      }
    }
    for (const [sender, lines] of told) {
      const body = lines.join("\n");
      if (sender === null) this.founderNotices.record("Messages not delivered", body, gone.map((g) => g.agentId), at.getTime());
      else if (state.agents.some((a) => a.id === sender && !gone.some((g) => g.agentId === a.id))) this.notice(sender, body, { about: "undelivered", text: lines.join(" ") });
    }
  }

  /** Messages given to `agentId` that it has not taken up yet (queued, or being typed). */
  waitingFor(agentId: string): number {
    return (this.db.prepare("SELECT count(*) AS n FROM message_deliveries WHERE agent_id = ? AND state IN ('queued', 'sending')").get(agentId) as { n: number }).n;
  }

  /** Whether something waits for the agent that starts a turn of its own: a message that needs action, or the founder's answer. */
  startsTurn(agentId: string, paneId: string): boolean {
    const rows = this.db.prepare(`SELECT m.* FROM message_deliveries d JOIN messages m ON m.id = d.message_id
      WHERE d.agent_id = ? AND d.state IN ('queued', 'sending') AND d.claim_transport IS NOT 'integration'`).all(agentId) as Row[];
    return rows.some((row) => !needsNoAction(row)) || (this.replies?.typeable() ?? []).some((r) => r.paneId === paneId);
  }

  /** The message, saying which of its recipients are offline; never of one that may run unseen while herdr does not answer. */
  private saysOffline(message: Message, state: Pick<WorldState, "agents" | "teams">): Message {
    const unseen = this.unseen();
    return withOffline([message], unseen.size ? state.agents.filter((a) => !unseen.has(a.id)) : state.agents, state.teams)[0]!;
  }

  /**
   * Keeps when each agent's last turn ended, on its record, so it survives a restart: empty while a turn runs, and now when
   * it is next seen free, or stopped by its harness. One not seen running keeps what is known of it.
   */
  private sawTurns(state: WorldState): void {
    const known = new Map((this.db.prepare("SELECT id, turn_ended_at FROM world_agents").all() as Row[]).map((r) => [str(r.id), opt(r.turn_ended_at)]));
    for (const agent of state.agents) {
      if (!agent.paneId || !known.has(agent.id)) continue;
      const ended = known.get(agent.id)!;
      if (takesPrompt(agent)) {
        if (!ended) this.turnEnded(agent.id, this.now().toISOString());
      } else if (ended && (agent.status === "working" || agent.status === "blocked")) this.turnEnded(agent.id, null);
    }
  }

  private turnEnded(agentId: string, at: string | null): void {
    this.db.prepare("UPDATE world_agents SET turn_ended_at = ? WHERE id = ?").run(at, agentId);
  }

  /** The agents whose last turn ended over LONG_QUIET_MS ago, as far as the office knows. */
  private longQuiet(): Set<string> {
    const before = new Date(this.now().getTime() - LONG_QUIET_MS).toISOString();
    return new Set((this.db.prepare("SELECT id FROM world_agents WHERE turn_ended_at < ?").all(before) as Row[]).map((r) => str(r.id)));
  }

  /** Only queued recipients need immediate screen sampling; never scan unrelated panes. */
  queuedPanes(state: WorldState): Set<string> {
    const rows = this.db.prepare("SELECT m.*, d.agent_id, d.updated_at AS queued_at FROM message_deliveries d JOIN messages m ON m.id = d.message_id WHERE d.state = 'queued'").all() as Row[];
    const agents = new Map(state.agents.map((a) => [a.id, a]));
    const unseen = this.unseen();
    this.waiting.check(rows.map((r) => {
      const offline = unseen.has(str(r.agent_id)) ? null : offlineRecipient(agents.get(str(r.agent_id)), state.teams);
      return toMessage(r, [{ agentId: str(r.agent_id), state: "queued", updatedAt: str(r.queued_at), error: null, ...(offline ? { offline } : {}) }]);
    }), this.now().getTime());
    const quiet = this.longQuiet();
    const ids = new Set(rows.filter((r) => !quiet.has(str(r.agent_id)) || !needsNoAction(r)).map((r) => str(r.agent_id)));
    return new Set([
      ...state.agents.filter((a) => ids.has(a.id) && a.paneId).map((a) => a.paneId!),
      ...(this.replies?.typeable() ?? []).map((r) => r.paneId),
    ]);
  }

  constructor(db: DatabaseSync, source: AgentSource | null, world: () => WorldState, now: () => Date, changed: (redrawOnly?: boolean) => void, wiring: MessagesWiring = {}) {
    this.db = db;
    this.replies = wiring.replies ?? null;
    this.uploads = wiring.uploads ?? null;
    this.laneRegistration = wiring.laneRegistration ?? (() => null);
    this.wiredPipelines = wiring.pipelines ?? (() => null);
    this.goneAfterMs = wiring.goneAfterMs ?? null;
    this.held = wiring.held ?? (() => new Set());
    this.unseen = wiring.unseen ?? (() => mayRunUnseen(db, source));
    this.source = source;
    this.world = world;
    this.now = now;
    // Announced only once what changed is committed: inside a transaction, after its outermost commit; never after a rollback.
    this.changed = (redrawOnly) => afterCommit(db, () => changed(redrawOnly));
    const nudges = wiring.nudges ?? new Nudges(db);
    this.loops = new MessageLoops(db, nudges);
    this.founderNotices = new OfficeNotices(db);
    this.crewWrites = new CrewWrites(db, now);
    this.commentHolds = new CommentHolds(db, wiring.transcript ?? (() => null), now);
    this.undelivered = new Undelivered(db, FREE, nudges, () => {
      const quiet = this.longQuiet();
      return (row) => quiet.has(str(row.agent_id)) && needsNoAction(row);
    });
    // This service owns all sends. On startup, a persisted claim has no sender left to
    // settle it and must not reserve its agent forever. It may already have been typed:
    // fail visibly, never acknowledge it or requeue it automatically. One in a running turn is followed on (`follow`).
    this.db.prepare(`UPDATE message_deliveries SET state = 'failed', error = ?, handed = NULL, updated_at = ? WHERE state = 'sending'${source?.taken ? " AND handed IS NULL" : ""}`)
      .run("The office restarted: delivery was not confirmed; it may have arrived. Retry may send it twice.", this.now().toISOString());
  }

  /** The latest messages, newest first. */
  list(): Message[] {
    const rows = this.db.prepare(`SELECT *, rowid AS seq FROM messages ORDER BY rowid DESC LIMIT ${MESSAGES_SHOWN}`).all() as Row[];
    return this.withDeliveries(rows);
  }

  /** What you said to agents and they answered you, newest first. */
  withFounder(): Message[] {
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE to_founder = 1 OR (from_agent_id IS NULL AND from_office = 0 AND kind IN ('instruction', 'message')) ORDER BY rowid DESC LIMIT ${WITH_FOUNDER_SHOWN}`)
      .all() as Row[];
    return this.withDeliveries(rows);
  }

  /** Everything under review, then the latest reviewed. */
  work(): Work[] {
    const rows = this.db
      .prepare(`SELECT * FROM work WHERE state = 'in_review' UNION ALL SELECT * FROM (SELECT * FROM work WHERE state != 'in_review' ORDER BY updated_at DESC LIMIT ${REVIEWED_SHOWN}) ORDER BY updated_at DESC`)
      .all() as Row[];
    return rows.map(toWork);
  }

  /** Your instruction to a team, heard by its lead. Retrying with the same client id returns the first message. */
  instruct(teamId: string, input: { text?: string; images?: string[]; clientId?: string; comments?: CarriedFacts[] }): Message {
    const replay = replayRequest("instruct", null, teamId, { text: input.text?.trim() ?? "", images: normalizedImages(input.images) }, input.clientId);
    const repeat = this.byClientId(replay);
    if (repeat) return repeat;
    const state = this.world();
    const team = teamOf(state, teamId);
    const images = this.images(input.images);
    // A page comment's facts ride with its message: a session on v2 is typed from them (commentturns.ts), v1 the text.
    const max = input.comments?.length === 1 ? ONE_COMMENT_MAX : MAX_TEXT;
    return this.store("instruction", null, team.id, text(input.text, images.length > 0, max), null, recipients(state, team, null), replay, false, images,
      false, false, undefined, undefined, undefined, input.comments?.length ? input.comments : undefined);
  }

  /** One founder instruction, atomically queued for the selected leads through the usual delivery path. */
  tellAllLeads(input: { text?: string; images?: string[]; clientId?: string; leadIds?: string[] }): AllLeadsResult {
    if (typeof input.clientId !== "string" || !input.clientId.trim()) throw new InboxError(400, "a broadcast needs a client id");
    const replay = replayRequest("tellAllLeads", null, null, { text: input.text?.trim() ?? "", images: normalizedImages(input.images), leadIds: input.leadIds === undefined ? null : [...new Set(input.leadIds)].sort() }, input.clientId);
    const repeat = this.byClientId(replay);
    const state = this.world();
    const leads = state.agents.filter((a) => a.role === "lead" && state.teams.some((t) => t.id === a.teamId));
    let message = repeat;
    if (!message) {
      if (input.leadIds !== undefined && (!Array.isArray(input.leadIds) || input.leadIds.some((id) => typeof id !== "string"))) {
        throw new InboxError(400, "leadIds must be a list of lead ids");
      }
      const selected = input.leadIds === undefined ? leads.map((a) => a.id) : [...new Set(input.leadIds)];
      if (!selected.length) throw new InboxError(400, "select at least one lead");
      if (selected.some((id) => !leads.some((a) => a.id === id))) throw new InboxError(409, "the leads have changed; reopen Tell all leads and check the recipients");
      // Resolve teams just as instruct does, but store once so no partial fan-out or duplicate prompt is possible.
      const to = [...new Set(selected.flatMap((id) => {
        const lead = leads.find((a) => a.id === id)!;
        return recipients(state, teamOf(state, lead.teamId!), null);
      }))];
      const images = this.images(input.images);
      message = this.store("instruction", null, null, text(input.text, images.length > 0), null, to, replay, false, images, false, true);
    }
    return {
      message,
      queuedOffline: message.deliveries.filter((d) => d.state === "queued" && (state.agents.find((a) => a.id === d.agentId)?.status ?? "offline") === "offline").map((d) => d.agentId),
      skippedTeams: state.teams.filter((t) => !leads.some((a) => a.teamId === t.id)).map((t) => t.id),
    };
  }

  /** Your message to one agent, typed into its terminal once it is free. */
  tell(agentId: string, input: { text?: string; images?: string[]; clientId?: string }): Message {
    const replay = replayRequest("tell", null, agentId, { text: input.text?.trim() ?? "", images: normalizedImages(input.images) }, input.clientId);
    const repeat = this.byClientId(replay);
    if (repeat) return repeat;
    const agent = this.world().agents.find((a) => a.id === agentId);
    if (!agent) throw new InboxError(404, `no agent ${agentId}`);
    const images = this.images(input.images);
    return this.store("message", null, null, text(input.text, images.length > 0), null, [agent.id], replay, false, images);
  }

  /**
   * The founder made someone else lead of a team whose lead was offline: what was said to the team
   * and never taken up by the old lead goes to the new one, keeping its age. Messages to the old lead
   * by name stay theirs. A message the new lead already has is left where it is.
   */
  handOverQueued(teamId: string, fromAgentId: string, toAgentId: string): number {
    const moved = this.db.prepare(`UPDATE OR IGNORE message_deliveries SET agent_id = ? WHERE agent_id = ? AND state = 'queued' AND claim_transport IS NULL
      AND message_id IN (SELECT id FROM messages WHERE team_id = ?)`).run(toAgentId, fromAgentId, teamId).changes;
    if (moved) this.changed();
    return Number(moved);
  }

  /**
   * The office itself telling an agent what it saw, such as a browser left running: typed like any message, never shown as yours.
   * `mark` "fyi": nobody needs to act on it, so it starts no turn (needsNoAction). Never for what the office waits on, or a refusal.
   */
  notice(agentId: string, body: string, v2?: OfficeNotice, mark: "fyi" | null = null): Message {
    return this.store("message", null, null, text(body), null, [agentId], undefined, false, [], true, false, undefined, undefined, v2, undefined, mark);
  }

  /** Takes back an office notice nobody was given yet, as if it was never written: what it said is no longer so. One being typed, or arrived, stays. */
  withdraw(messageId: string): boolean {
    return this.atomic(() => {
      const waits = this.db.prepare(`SELECT 1 FROM messages m WHERE m.id = ? AND m.from_office = 1 AND m.to_founder = 0
        AND EXISTS (SELECT 1 FROM message_deliveries d WHERE d.message_id = m.id)
        AND NOT EXISTS (SELECT 1 FROM message_deliveries d WHERE d.message_id = m.id AND (d.state != 'queued' OR d.claim_transport IS NOT NULL))`).get(messageId);
      if (!waits) return false;
      this.db.prepare("DELETE FROM message_deliveries WHERE message_id = ?").run(messageId);
      this.db.prepare("DELETE FROM messages WHERE id = ?").run(messageId);
      return true;
    });
  }

  /** The images you attached, each a stored upload. */
  private images(ids: unknown): string[] {
    if (ids === undefined || ids === null || (Array.isArray(ids) && !ids.length)) return [];
    if (!this.uploads) throw new InboxError(400, "this office takes no images");
    return this.uploads.check(ids);
  }

  /**
   * One agent to another agent or a team, named as the office shows it, or its answer to you; or, with `thread`, an
   * answer on a thread, which goes only to those the sender has talked with on it.
   */
  say(from: WorldAgent, input: { to?: string; thread?: string; text?: string; fyi?: boolean; urgent?: boolean; clientId?: string }): Message {
    const name = input.to?.trim().toLowerCase();
    const thread = input.thread?.trim();
    const replay = replayRequest("say", from.id, thread ? `thread:${thread}` : name ?? null, { text: input.text?.trim() ?? "", ...(input.fyi ? { fyi: true } : {}), ...(input.urgent ? { urgent: true } : {}) }, input.clientId);
    const repeat = this.byClientId(replay);
    if (repeat) return repeat;
    const body = text(input.text);
    if (thread && name) throw new InboxError(400, "say it to a name or on a thread, not both");
    if (input.urgent && input.fyi) throw new InboxError(400, "a message is urgent or needs no action, not both");
    const mark = input.urgent ? "urgent" : input.fyi ? "fyi" : null;
    if (thread) return this.onThread(from, thread, body, replay, mark);
    if (!name) throw new InboxError(400, "say who the message is for: an agent's name or a team's");
    // Shown to you in the office; it is not a question for the inbox and nobody's terminal gets it.
    if (name === FOUNDER) {
      if (input.fyi) throw new InboxError(400, FYI_TO_FOUNDER);
      if (input.urgent) throw new InboxError(400, URGENT_TO_CREW);
      return this.store("message", from.id, null, body, null, [], replay, true);
    }
    const state = this.world();
    const send = (teamId: string | null, ids: string[]) => {
      if (input.urgent) ownCrew(state, from, ids);
      return told(this.store("message", from.id, teamId, body, null, ids, replay, false, [], false, false, undefined, undefined, undefined, undefined, mark));
    };
    const agent = state.agents.find((a) => a.name.toLowerCase() === name);
    // The sender is told at once when whoever it is for is offline, rather than reading "busy" later.
    const told = (message: Message) => this.waits(this.saysOffline(message, state), state);
    if (agent) {
      if (agent.id === from.id) throw new InboxError(400, "that is you");
      return send(null, [agent.id]);
    }
    const team = state.teams.find((t) => t.name.toLowerCase() === name);
    if (team) return send(team.id, recipients(state, team, from.id, this.talkOf(from.id)));
    // A project's lane by the name its own tools use: `inbox say einstein`.
    const lane = laneRecipient(state, from, name, this.laneRegistration);
    // Last, a running agent by the name herdr started it with (`herdr agent start kepler …`), when only one has it.
    const herdr = lane ? null : this.byHerdrName(state, name);
    const to = lane ?? herdr;
    if (!to) throw new InboxError(404, `nobody called ${input.to} in the office: see who is there with ${this.talkOf(from.id) === 2 ? "team" : "`inbox team`"}`);
    if (to.id === from.id) throw new InboxError(400, "that is you");
    return send(null, [to.id]);
  }

  /**
   * `POST /api/agent/report`: a crew member reports to its team's lead, and only to it, on the latest thread the two
   * share (a new one for its first), so a lead reads a member's reports and its own messages to it as one conversation.
   * The fields are kept as they were given; the text the lead reads is the six parts, the empty ones left out.
   */
  report(from: WorldAgent, input: CrewReport & { clientId?: string }): Message {
    const report: CrewReport = {
      status: input.status, changed: input.changed.map((f) => f.trim()).filter(Boolean), why: input.why.trim(), verified: input.verified.map((v) => v.trim()).filter(Boolean),
      ...(["leftUndone", "needsOutside", "questions", "commit"] as const).reduce((parts, k) => (input[k]?.trim() ? { ...parts, [k]: input[k]!.trim() } : parts), {}),
    };
    const replay = replayRequest("report", from.id, null, report, input.clientId);
    const repeat = this.byClientId(replay);
    if (repeat) return repeat;
    if (!report.why) throw new InboxError(400, "why: say why you changed what you changed, or why you are blocked");
    if (report.status === "done" && !report.verified.length) throw new InboxError(400, "verified: a done report says what you ran and what it showed, each as \"command: result\"");
    const loose = report.verified.findIndex((v) => !/\S:\s*\S/.test(v));
    if (loose >= 0) throw new InboxError(400, `verified.${loose}: write it as "command: result"`);
    if (report.commit && !/^[0-9a-f]{7,40}$/i.test(report.commit)) throw new InboxError(400, "commit: a commit sha, 7 to 40 hex characters");
    const state = this.world();
    const lead = from.teamId && from.role !== "lead" ? state.agents.find((a) => a.teamId === from.teamId && a.role === "lead" && a.id !== from.id) : undefined;
    if (!lead) throw new InboxError(409, "a report goes to your team's lead, and you have none: say it to whoever gave you the task");
    const shared = this.db.prepare(`SELECT m.thread_id FROM messages m JOIN message_deliveries d ON d.message_id = m.id
      WHERE m.thread_id IS NOT NULL AND ((m.from_agent_id = ? AND d.agent_id = ?) OR (m.from_agent_id = ? AND d.agent_id = ?))
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`).get(from.id, lead.id, lead.id, from.id) as Row | undefined;
    // The office's own check of a done report's commit against the member's files (crewwrites.ts), stored with it.
    const check = this.crewWrites.check(from, lead, report);
    const stored: CrewReport = check ? { ...report, check } : report;
    const message = this.store("message", from.id, null, reportText(stored), null, [lead.id], replay, false, [], false, false, shared ? str(shared.thread_id) : undefined, stored);
    return this.waits(this.saysOffline(message, state), state);
  }

  /**
   * An answer on a thread reaches only those the sender has talked with on it: whoever sent it a message there, and
   * whoever it addressed there (the founder included). So answers on a broadcast go back to its sender, never to the
   * others it reached. The answer's standing is still the sender's own, from membership, whatever the thread holds.
   */
  private onThread(from: WorldAgent, thread: string, body: string, replay: Replay, mark: Mark): Message {
    const rows = this.db.prepare("SELECT id, from_agent_id, to_founder, from_office FROM messages WHERE thread_id = ?").all(thread) as Row[];
    if (!rows.length) throw new InboxError(404, `no thread ${thread}: answer on the thread of a message you received, or say to a name`);
    const ids = rows.map((r) => str(r.id));
    const addressees = new Map<string, Set<string>>();
    for (const d of this.db.prepare(`SELECT message_id, agent_id FROM message_deliveries WHERE message_id IN (${ids.map(() => "?").join(",")})`).all(...ids) as Row[]) {
      const set = addressees.get(str(d.message_id)) ?? new Set<string>();
      set.add(str(d.agent_id));
      addressees.set(str(d.message_id), set);
    }
    const FOUNDER_SIDE = "\u0000founder";
    const others = new Set<string>();
    let onIt = false;
    for (const r of rows) {
      const sender = r.from_agent_id ? str(r.from_agent_id) : Number(r.from_office) === 1 ? null : FOUNDER_SIDE;
      const to = addressees.get(str(r.id)) ?? new Set<string>();
      if (sender === from.id) {
        onIt = true;
        for (const a of to) others.add(a);
        if (Number(r.to_founder) === 1) others.add(FOUNDER_SIDE);
      } else if (to.has(from.id)) {
        onIt = true;
        if (sender) others.add(sender);
      }
    }
    if (!onIt) throw new InboxError(403, `you are not on thread ${thread}: answer only threads you were part of, or say to a name`);
    const state = this.world();
    const agents = [...others].filter((id) => id !== from.id && state.agents.some((a) => a.id === id));
    const founder = others.has(FOUNDER_SIDE);
    if (!agents.length && !founder) throw new InboxError(409, `nobody you talked with on thread ${thread} is in the office now: say to a name`);
    if (mark === "fyi" && founder) throw new InboxError(400, FYI_TO_FOUNDER);
    if (mark === "urgent") {
      if (founder) throw new InboxError(400, URGENT_TO_CREW);
      ownCrew(state, from, agents);
    }
    const message = this.store("message", from.id, null, body, null, agents, replay, founder, [], false, false, thread, undefined, undefined, undefined, mark);
    return this.waits(this.saysOffline(message, state), state);
  }

  /**
   * What the sender hears at once of a message that waits: one to a session whose usage limit holds comes after the reset,
   * and when that is; an urgent one to someone who works in a terminal, at the end of the turn.
   */
  private waits(message: Message, state: WorldState): Message {
    return { ...message, deliveries: message.deliveries.map((d) => {
      const agent = state.agents.find((a) => a.id === d.agentId);
      if (d.state === "queued" && agent?.paneId && this.source?.limited?.(agent.paneId)) return { ...d, waits: `${agent.name} stopped (${agent.stoppedWhy}): this reaches them once they carry on, so nobody needs to write again` };
      if (!message.urgent || d.state !== "queued" || !agent?.paneId || takesPrompt(agent) || this.source?.inOffice?.(agent.paneId)) return d;
      return { ...d, waits: `${agent.name} works in a terminal: this waits for the end of the turn` };
    }) };
  }

  /** A new thread's id, never one a message or a founder item already uses. */
  private mintThread(): string {
    return mintThread(this.db);
  }

  /** The office agent running in the one pane herdr names `name`; null when none or several have it. */
  private byHerdrName(state: WorldState, name: string): WorldAgent | null {
    const panes = (this.source?.live() ?? []).filter((l) => l.name?.trim().toLowerCase() === name).map((l) => l.paneId);
    const agents = state.agents.filter((a) => a.paneId && panes.includes(a.paneId));
    return panes.length === 1 && agents.length === 1 ? agents[0]! : null;
  }

  /**
   * Finished work passed to a team to review: the team named, or the one the sender's team hands
   * its work to. Handing over the same work again after changes starts its next round.
   */
  handoff(from: WorldAgent, input: { title?: string; summary?: string; to?: string; work?: string; clientId?: string; pipeline?: PipelineGateInput }): { work: Work; message: Message } {
    const replay = replayRequest("handoff", from.id, input.work ?? input.to?.trim().toLowerCase() ?? "@handsTo", {
      title: input.title?.trim() ?? "", summary: input.summary?.trim() ?? "", to: input.to?.trim().toLowerCase() ?? null, work: input.work ?? null, ...(input.pipeline ? { pipeline: input.pipeline } : {}),
    }, input.clientId);
    const repeat = this.byClientId(replay);
    if (repeat) return { work: this.replayWork(repeat), message: repeat };
    const state = this.world();
    const summary = text(input.summary);
    const earlier = input.work ? this.workById(input.work) : null;
    let team: Team;
    if (earlier) {
      if (earlier.fromAgentId !== from.id && (!from.teamId || earlier.fromTeamId !== from.teamId)) throw new InboxError(403, "only the agent or team that handed this work over can hand it over again");
      if (earlier.state === "in_review") throw new InboxError(409, "this work is still under review");
      team = teamOf(state, earlier.toTeamId);
    } else {
      if (!input.title?.trim()) throw new InboxError(400, "a handoff needs a title");
      const own = state.teams.find((t) => t.id === from.teamId) ?? null;
      const target = input.to ? state.teams.find((t) => t.name.toLowerCase() === input.to!.trim().toLowerCase()) : own?.handsTo ? state.teams.find((t) => t.id === own.handsTo) : undefined;
      if (!target) throw new InboxError(input.to ? 404 : 409, input.to ? `no team called ${input.to}` : "your team does not hand its work to anyone yet: name the team with --to");
      if (target.id === from.teamId) throw new InboxError(400, "hand work to another team, not your own");
      team = target;
    }
    // Resolve every fixed recipient before writing any work, then commit the entire use case.
    const to = recipients(state, team, from.id);
    return this.atomic(() => {
      const pipelineRun = this.pipelines?.requireDelivery(from, "handoff", input.pipeline);
      const at = this.now().toISOString();
      const id = earlier?.id ?? randomUUID().slice(0, 8);
      if (earlier) {
        this.db.prepare("UPDATE work SET state = 'in_review', round = round + 1, summary = ?, reviewer_id = NULL, notes = '', updated_at = ? WHERE id = ?").run(summary, at, id);
      } else {
        this.db.prepare("INSERT INTO work (id, title, summary, from_agent_id, from_team_id, to_team_id, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'in_review', ?, ?)")
          .run(id, input.title!.trim(), summary, from.id, from.teamId, team.id, at, at);
      }
      const work = this.workById(id);
      const message = this.store("handoff", from.id, team.id, summary, id, to, replay);
      if (pipelineRun) this.pipelines!.delivered(pipelineRun, work.id, work.round, Boolean(input.pipeline?.nodeId));
      return { work, message };
    });
  }

  /** The reviewing team's verdict, sent back to whoever handed the work over. */
  review(by: WorldAgent, input: { work?: string; verdict?: string; notes?: string; clientId?: string; round?: number; pipeline?: PipelineGateInput }): { work: Work; message: Message } {
    const work = this.workById(input.work ?? "");
    const round = input.round ?? work.round;
    if (!Number.isSafeInteger(round) || round < 1) throw new InboxError(400, "review round must be a positive integer");
    const replay = replayRequest("review", by.id, work.id, { verdict: input.verdict ?? null, notes: input.notes?.trim() ?? "", round, ...(input.pipeline ? { pipeline: input.pipeline } : {}) }, input.clientId);
    const repeat = this.byClientId(replay);
    if (repeat) return { work: this.replayWork(repeat), message: repeat };
    if (by.teamId !== work.toTeamId) throw new InboxError(403, "only the team the work was handed to can review it");
    if (round !== work.round) throw new InboxError(409, `stale review round: expected ${round}, current round is ${work.round}`);
    const verdict: WorkState | null = input.verdict === "accept" ? "accepted" : input.verdict === "changes" ? "changes_requested" : null;
    if (!verdict) throw new InboxError(400, "the verdict is accept or changes");
    const notes = input.notes?.trim() ?? "";
    if (verdict === "changes_requested" && !notes) throw new InboxError(400, "say what needs to change");
    if (work.state !== "in_review") {
      // The office accepted it when its run landed (acceptLanded): the same accept is already done, not refused.
      const landed = verdict === "accepted" && work.state === "accepted" ? this.landingAcceptance(work.id) : null;
      if (landed) return { work, message: landed };
      // Legacy callers without a key may retry the same verdict in this round. Never
      // silently acknowledge another reviewer, verdict, or notes.
      const prior = this.db.prepare("SELECT * FROM messages WHERE kind = 'review' AND work_id = ? ORDER BY rowid DESC LIMIT 1").get(work.id) as Row | undefined;
      if (!input.clientId && prior?.replay_scope === replay.scope && prior.replay_fingerprint === replay.fingerprint) {
        const message = this.message(str(prior.id));
        return { work: this.replayWork(message), message };
      }
      const byLanding = work.state === "accepted" && this.landingAcceptance(work.id);
      throw new InboxError(409, `this work is already ${work.state === "accepted" ? (byLanding ? "accepted when it landed on dev" : "accepted") : "sent back"}`);
    }
    return this.atomic(() => {
      const gate = input.pipeline ? { ...input.pipeline, workId: work.id, workRound: round } : undefined;
      const pipelineRun = verdict === "accepted" ? this.pipelines?.requireDelivery(by, "review", gate) : null;
      this.db.prepare("UPDATE work SET state = ?, reviewer_id = ?, notes = ?, updated_at = ? WHERE id = ?").run(verdict, by.id, notes, this.now().toISOString(), work.id);
      const said = verdict === "accepted" ? "Accepted." : "Changes requested.";
      const message = this.store("review", by.id, null, notes ? `${said}\n\n${notes}` : said, work.id, [work.fromAgentId], replay);
      if (pipelineRun) this.pipelines!.delivered(pipelineRun, work.id, round);
      return { work: this.workById(work.id), message };
    });
  }

  /** The office's review message for work accepted because its run landed in this round, or null. */
  private landingAcceptance(workId: string): Message | null {
    const row = this.db.prepare("SELECT id, from_office FROM messages WHERE kind = 'review' AND work_id = ? ORDER BY rowid DESC LIMIT 1").get(workId) as Row | undefined;
    return row && Number(row.from_office) === 1 ? this.message(str(row.id)) : null;
  }

  /**
   * The office accepts the work a run was bound to (`pipeline start --work ID --work-round N`) when that run's exact
   * candidate lands on the integration branch: the landing is the proof a review would have asked for, and the receiving
   * team's pipeline may have no review boundary to give it. Called inside the transaction that closes the run, and again
   * by the startup reconcile for runs closed before this existed. Only the bound round counts, for work still in review,
   * handed to this run's team, whose handed-over bytes (a receipt, when the handing-over run left one) are the landed
   * ones; anything else, a repeat included, changes nothing. The office is the actor: it has no agent id to give
   * `reviewer_id` (which names an agent), so the work has no reviewer, and its notes and message say the office accepted it.
   */
  acceptLanded(run: PipelineRun): boolean {
    if (!this.pipelines || run.state !== "delivered" || !run.landed || !run.workId || !run.workRound) return false;
    const row = this.db.prepare("SELECT * FROM work WHERE id = ?").get(run.workId) as Row | undefined;
    if (!row || str(row.state) !== "in_review" || Number(row.round) !== run.workRound || str(row.to_team_id) !== run.teamId) return false;
    const receipt = this.db.prepare("SELECT fingerprint FROM pipeline_work_bindings WHERE work_id = ? AND round = ?").get(run.workId, run.workRound) as Row | undefined;
    if (receipt && receipt.fingerprint !== run.candidate.fingerprint) return false;
    const ref = run.landed.ref.replace(/^refs\/(remotes|heads)\//, "");
    const said = `Accepted by the office: run ${run.id} landed this work's exact candidate on ${ref} as ${run.landed.tip.slice(0, 10)}.`;
    return this.atomic(() => {
      this.db.prepare("UPDATE work SET state = 'accepted', reviewer_id = NULL, notes = ?, updated_at = ? WHERE id = ?").run(said, this.now().toISOString(), run.workId);
      this.store("review", null, null, said, str(row.id), [str(row.from_agent_id)], undefined, false, [], true);
      this.pipelines!.delivered(run, str(row.id), run.workRound!, true);
      return true;
    });
  }

  /** Messages on their way into a session that a refusal has announced to it, `message:agent`: announced once. */
  private saidComing = new Set<string>();

  /**
   * What waits unread for an agent about a page comment, given to it here and so delivered: never typed as well. Only the
   * founder's words and its lead's (`leads`) count, tied to the comment by what the office knows: the comment's id on the
   * message or whole in its text, or a thread that carries it. `all` takes everything of the lead's that waits. The text
   * is what the agent would have been typed, whole; null when nothing waits. One already on its way into the session
   * (`sending`) cannot be taken back: its row is left alone, and that it comes is said once instead of its text, which would
   * come twice. By the next call the session has it, however long the row stays as it is.
   */
  takeUnread(agent: WorldAgent, comment: string, leads: ReadonlySet<string>, all: boolean): string | null {
    const about = this.aboutComment(comment);
    const rows = (this.db.prepare("SELECT m.*, d.state FROM message_deliveries d JOIN messages m ON m.id = d.message_id WHERE d.agent_id = ? AND d.state IN ('queued', 'sending') ORDER BY m.rowid").all(agent.id) as Row[])
      .filter((row) => leads.has(str(row.from_agent_id)) ? all || about(row) : !row.from_agent_id && !row.from_office && about(row));
    const coming = rows.filter((row) => row.state === "sending" && !this.saidComing.has(`${str(row.id)}:${agent.id}`));
    for (const row of coming) this.saidComing.add(`${str(row.id)}:${agent.id}`);
    const onItsWay = coming.length ? `${coming.length === 1 ? "A newer word" : `${coming.length} newer words`} about it ${coming.length === 1 ? "is" : "are"} already on the way to you, and ${coming.length === 1 ? "reaches" : "reach"} you after this call.` : null;
    const waiting = rows.filter((row) => row.state === "queued");
    if (!waiting.length) return onItsWay;
    return this.atomic(() => {
      const take = this.db.prepare("UPDATE message_deliveries SET state = 'delivered', error = NULL, updated_at = ? WHERE message_id = ? AND agent_id = ? AND state = 'queued'");
      const at = this.now().toISOString();
      const taken = waiting.filter((row) => Number(take.run(at, str(row.id), agent.id).changes) > 0);
      return [taken.length ? this.combined(taken.map(toSaid), agent, this.world()) : null, onItsWay].filter(Boolean).join("\n\n") || null;
    });
  }

  /** When the newest message about the comment that the founder or its lead sent the agent, and that arrived, was said; null without one. */
  lastToldOf(agentId: string, comment: string, leads: ReadonlySet<string>): string | null {
    const about = this.aboutComment(comment);
    const rows = this.db.prepare("SELECT m.* FROM message_deliveries d JOIN messages m ON m.id = d.message_id WHERE d.agent_id = ? AND d.state = 'delivered' AND m.from_office = 0 ORDER BY m.rowid DESC").all(agentId) as Row[];
    return opt(rows.find((row) => (!row.from_agent_id || leads.has(str(row.from_agent_id))) && about(row))?.created_at);
  }

  /** Whether the founder or its lead sent the agent anything about the comment after `since`, read by now or not. */
  toldSince(agentId: string, comment: string, leads: ReadonlySet<string>, since: string): boolean {
    const about = this.aboutComment(comment);
    return (this.db.prepare("SELECT m.* FROM message_deliveries d JOIN messages m ON m.id = d.message_id WHERE d.agent_id = ? AND d.state <> 'failed' AND m.from_office = 0 AND m.created_at > ?").all(agentId, since) as Row[])
      .some((row) => (!row.from_agent_id || leads.has(str(row.from_agent_id))) && about(row));
  }

  /** Whether a stored message belongs to a page comment: its id is on it or whole in its text, or its thread has a message like that. */
  private aboutComment(comment: string): (row: Row) => boolean {
    const id = new RegExp(`${comment}(?![0-9a-f])`);
    const names = (row: Row): boolean => [row.text, row.comment, row.client_id].some((v) => typeof v === "string" && id.test(v));
    const like = `%${comment}%`;
    const threads = new Set((this.db.prepare("SELECT thread_id, text, comment, client_id FROM messages WHERE thread_id IS NOT NULL AND (text LIKE ? OR comment LIKE ? OR client_id LIKE ?)").all(like, like, like) as Row[])
      .filter(names).map((row) => str(row.thread_id)));
    return (row) => names(row) || threads.has(str(row.thread_id));
  }

  /** Whether something is being typed into the agent now: whether it arrived is not known yet. */
  typing(agentId: string): boolean {
    return this.typingTo.has(agentId) || !!this.db.prepare("SELECT 1 FROM message_deliveries WHERE agent_id = ? AND state = 'sending' LIMIT 1").get(agentId);
  }

  /** The talk protocol the agent's session reads: 2 once it said so (`POST /api/agent/talk`), else today's 1. */
  talkOf(agentId: string): 1 | 2 {
    const row = this.db.prepare("SELECT talk FROM world_agents WHERE id = ?").get(agentId) as { talk?: unknown } | undefined;
    return Number(row?.talk) === 2 ? 2 : 1;
  }

  /** `POST /api/agent/talk`: the session reads this protocol from now on; what waits for it is typed in it too. */
  setTalk(agent: Pick<WorldAgent, "id">, version: 1 | 2): { agentId: string; talk: 1 | 2 } {
    this.db.prepare("UPDATE world_agents SET talk = ? WHERE id = ?").run(version === 2 ? 2 : null, agent.id);
    return { agentId: agent.id, talk: this.talkOf(agent.id) };
  }

  /** Whether any session in the office reads talk v2: until one does, nothing is typed any other way than today's. */
  anyOnV2(): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM world_agents WHERE talk = 2 LIMIT 1").get());
  }

  /** Puts a failed delivery back in line. */
  retry(messageId: string, agentId: string): Message {
    const delivery = this.message(messageId).deliveries.find((d) => d.agentId === agentId);
    const agent = this.world().agents.find((a) => a.id === agentId);
    if (!agent?.paneId || (delivery && leftBeforeArrival(delivery, agent))) throw new InboxError(409, "the agent left before it arrived; this delivery cannot be retried");
    if (!requeueDelivery(this.db, messageId, agentId, this.now().toISOString())) throw new InboxError(409, "only a failed delivery can be retried");
    this.changed();
    return this.message(messageId);
  }

  /**
   * `POST /api/agent/messages`: what waits for a session outside herdr, oldest first, claimed for it. A claimed
   * delivery stays queued and is handed out again on every poll until the session acknowledges it (dedupe by
   * deliveryId); the typist never types it. An agent herdr runs gets nothing here: its pane is typed into, never both.
   */
  pending(agent: WorldAgent, state: WorldState, sessionId: string | null = null): PendingMessage[] {
    if (agent.paneId || this.held().has(agent.id)) return [];
    const rows = this.db.prepare(`SELECT d.agent_id, m.* FROM message_deliveries d JOIN messages m ON m.id = d.message_id
      WHERE d.agent_id = ? AND d.state = 'queued' AND (d.claim_transport IS NULL OR d.claim_transport = 'integration') ORDER BY m.rowid`).all(agent.id) as Row[];
    if (!rows.length) return [];
    const at = this.now().toISOString();
    const claim = this.db.prepare(`UPDATE message_deliveries SET claim_transport = 'integration', claimed_at = coalesce(claimed_at, ?)
      WHERE message_id = ? AND agent_id = ? AND state = 'queued' AND (claim_transport IS NULL OR claim_transport = 'integration')`);
    const claimed = this.atomic(() => rows.filter((r) => claim.run(at, str(r.id), agent.id).changes > 0));
    const talk = this.talkOf(agent.id);
    return claimed.map((r) => {
      const message = toSaid(r);
      const images = message.images.map((id) => join(this.uploads?.dir ?? "", id));
      const work = message.workId ? this.workById(message.workId) : null;
      const fromName = message.fromAgentId ? state.agents.find((a) => a.id === message.fromAgentId)?.name ?? "someone" : message.fromOffice ? "office" : FOUNDER;
      return {
        deliveryId: `${message.id}:${agent.id}`, messageId: message.id, kind: message.kind, fromAgentId: message.fromAgentId, fromName,
        teamId: message.teamId, text: message.text, images, createdAt: message.createdAt,
        prompt: talk === 2 ? this.typedV2([message], agent, state, this.now().getTime(), sessionId) : prompt(message, agent, state, work, images),
      };
    });
  }

  /**
   * `POST /api/agent/messages/ack`: the session took up a delivery it collected (or could not: `error` fails it, and its
   * sender sees why). `ref` is the deliveryId, or the message id. Acknowledging a delivered one again is a no-op.
   */
  acknowledge(agent: WorldAgent, ref: string, error?: string): MessageAck {
    const messageId = ref.endsWith(`:${agent.id}`) ? ref.slice(0, -agent.id.length - 1) : ref;
    const row = this.db.prepare("SELECT * FROM message_deliveries WHERE message_id = ? AND agent_id = ?").get(messageId, agent.id) as Row | undefined;
    if (!row) throw new InboxError(404, `no message ${ref} for this session`);
    const out = (): MessageAck => {
      const d = this.db.prepare("SELECT state, error FROM message_deliveries WHERE message_id = ? AND agent_id = ?").get(messageId, agent.id) as Row;
      return { deliveryId: `${messageId}:${agent.id}`, messageId, state: str(d.state) as DeliveryState, error: opt(d.error) };
    };
    if (str(row.state) === "delivered") return out();
    if (str(row.state) !== "queued") throw new InboxError(409, `message ${messageId} is ${str(row.state)}, not queued`);
    if (row.claim_transport !== "integration") throw new InboxError(409, "this message was not handed to this session: collect it first (inbox messages)");
    const failure = error?.trim();
    this.atomic(() => this.db.prepare("UPDATE message_deliveries SET state = ?, error = ?, updated_at = ? WHERE message_id = ? AND agent_id = ? AND state = 'queued'")
      .run(failure ? "failed" : "delivered", failure || null, this.now().toISOString(), messageId, agent.id));
    if (failure) this.tellSenders([this.db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId) as Row], agent.id, failure);
    this.undelivered.drained();
    return out();
  }

  /**
   * Types what waits for every agent that has become free, one prompt per agent: the founder's
   * answer to something it asked first, on its own, then the messages that queued up, together,
   * oldest first.
   */
  async deliver(state: WorldState): Promise<void> {
    this.sawTurns(state);
    const quiet = this.longQuiet();
    const agents = new Map(state.agents.map((a) => [a.id, a]));
    const pending = this.db
      .prepare("SELECT d.agent_id, d.state, d.claim_transport, d.handed, d.updated_at AS queued_at, m.* FROM message_deliveries d JOIN messages m ON m.id = d.message_id WHERE d.state IN ('queued', 'sending') ORDER BY m.rowid")
      .all() as Row[];
    const busy = new Set<string>([...this.typingTo, ...this.held()]);
    /** Busy only with what a running turn has still to read: no prompt is typed to them, but more may go into that turn. */
    const reading = new Set<string>();
    const queued = new Map<string, Row[]>();
    for (const row of pending) {
      const agentId = str(row.agent_id);
      if (row.state === "sending" && row.handed) void this.follow(str(row.handed));
      if (row.state === "sending") (this.steered.has(str(row.handed)) ? reading : busy).add(agentId);
      // Handed to a session's integration: it is that session's to acknowledge, never typed as well.
      else if (row.claim_transport === "integration") continue;
      else queued.set(agentId, [...(queued.get(agentId) ?? []), row]);
    }
    const sends: Array<Promise<void>> = [];
    for (const { paneId, reply } of this.replies?.typeable() ?? []) {
      const agent = state.agents.find((a) => a.paneId === paneId);
      if (!agent || busy.has(agent.id) || reading.has(agent.id)) continue;
      // The office's own word on a card waits out a usage limit, as its messages do.
      if (reply.action === "settled" && this.source?.limited?.(paneId)) continue;
      // It waits for the turn's end, and keeps nothing out of that turn meanwhile.
      if (!takesPrompt(agent)) continue;
      busy.add(agent.id);
      sends.push(this.whenFree(agent, () => this.typeReply(reply, agent)));
    }
    for (const [agentId, rows] of queued) {
      if (busy.has(agentId)) continue;
      busy.add(agentId);
      const agent = agents.get(agentId);
      // A new project's (or standing team's) lead can have a desk before herdr has registered its session.
      // Do not apply a startup deadline to established offline leads: they still wait to return.
      const starting = this.db.prepare(`SELECT t.lead_pane FROM teams t JOIN world_agents a ON a.team_id = t.id
        WHERE a.id = ? AND a.role = 'lead' AND a.ran_at IS NULL AND t.lead_pane IS NOT NULL`).get(agentId) as Row | undefined;
      if (starting && !state.agents.some((a) => a.paneId === starting.lead_pane)) {
        const fail = this.db.prepare("UPDATE message_deliveries SET state = 'failed', error = ?, updated_at = ? WHERE message_id = ? AND agent_id = ? AND state = 'queued'");
        const why = "The agent did not start within 3 minutes of queuing this delivery.";
        const failed = rows.filter((row) => this.startupExpired(row) && fail.run(why, this.now().toISOString(), str(row.id), agentId).changes > 0);
        if (failed.length) {
          this.tellSenders(failed, agentId, why);
          this.changed();
        }
        continue;
      }
      if (agent?.paneId && takesPrompt(agent)) {
        if (reading.has(agentId)) continue;
        // Its harness would refuse them and they would be used up: they wait for the reset, the founder's own do not.
        // One its harness stopped is started by what needs action, or the office's own word after the reset, never by a note.
        const hold = quiet.has(agentId) || Boolean(agent.stoppedWhy);
        const batch = nextBatch(this.source?.limited?.(agent.paneId) ? rows.filter(byFounder) : rows, this.now().getTime(), hold);
        if (batch.length) sends.push(this.whenFree(agent, () => this.send(batch, agent, state, rows.length - batch.length)));
      } else if (agent?.paneId && this.source?.canSteer?.(agent.paneId)) {
        // All of it now, in as many parts as its length needs: nothing that goes in waits behind what went in before it.
        const going = this.intoTurn(rows, agent, state);
        let following = going.length;
        for (const part of parts(going)) {
          following -= part.length;
          if (!this.handOver(part, agent, state, moreNote(rows.length - going.length, following))) break;
        }
      }
    }
    await Promise.all(sends);
    // Observe a drain immediately, even if new messages arrive before the next poll.
    this.undelivered.drained();
  }

  /** Recheck presence BEFORE claiming: a stale free snapshot must leave messages queued.
   * The guard may await I/O, so recheck per-agent reservations and switch holds afterwards. */
  private async whenFree(agent: WorldAgent, send: () => Promise<void>): Promise<void> {
    if (this.source?.canPrompt && !await this.source.canPrompt(agent.paneId!)) return;
    if (this.held().has(agent.id) || this.typing(agent.id)) return;
    await send();
  }

  /**
   * The founder's answer, typed as the hook would hand it over (in the talk version the agent's session reads), and
   * acknowledged only once herdr sees the agent take it up.
   */
  private async typeReply(reply: PendingReply, agent: WorldAgent): Promise<void> {
    if (!this.source || !this.replies!.claimTyping(reply.deliveryId)) return;
    this.typingTo.add(agent.id);
    let error: string | undefined;
    const uuid = randomUUID();
    try {
      // A milestone the office settled from his marker verdicts is the office's word, not an answer of the founder's.
      const said: Origin = reply.action === "settled" ? { by: "office", about: MARKERS_SETTLED_ABOUT } : { by: "founder" };
      await this.source.prompt(agent.paneId!, this.talkOf(agent.id) === 2 ? replyTurn(reply) : formatReply(reply), said, uuid);
    } catch (err) {
      // Claude has it and may read it yet: the answer stays claimed until that is known, so it is not shown as lost.
      if (err instanceof UnconfirmedError && this.source.follows?.(agent.paneId!)) return void this.followReply(reply.deliveryId, agent.paneId!, uuid);
      error = err instanceof Error ? err.message : String(err);
    } finally {
      this.typingTo.delete(agent.id);
    }
    if (!error) this.turnEnded(agent.id, null);
    this.replies!.typed(reply.deliveryId, error);
  }

  private async followReply(deliveryId: string, handle: string, uuid: string): Promise<void> {
    try {
      const end = await this.source!.taken!(handle, uuid);
      if (end) this.replies!.typed(deliveryId, end.taken ? undefined : `Not confirmed: ${end.why}`);
    } catch (err) {
      console.error(`an answer given to a session could not be followed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Which of an agent's waiting messages go into its running turn, oldest first: the founder's words, what its lead marked
   * urgent, and its lead's answers to the last thing it said to them on a thread. What else that lead said before such an
   * answer goes with it, so a later word is never read before an earlier one. Not what needs no action, nor anyone else's.
   */
  private intoTurn(rows: Row[], agent: WorldAgent, state: WorldState): Row[] {
    const lead = agent.teamId && agent.role !== "lead" ? state.agents.find((a) => a.teamId === agent.teamId && a.role === "lead")?.id : undefined;
    const leads = (row: Row): boolean => lead !== undefined && row.from_agent_id === lead && !needsNoAction(row);
    const last = rows.findLastIndex((row) => leads(row) && this.answers(row, agent.id));
    return rows.filter((row, i) => goesIn(row) || (i <= last && leads(row)));
  }

  /** Whether a message answers `agentId`: on its thread, the last word between the two before it was the agent's. (metrics/answers.ts counts by the same rule.) */
  private answers(row: Row, agentId: string): boolean {
    const before = this.db.prepare(`SELECT m.from_agent_id FROM messages m JOIN message_deliveries d ON d.message_id = m.id
      WHERE m.thread_id = ? AND m.rowid < (SELECT rowid FROM messages WHERE id = ?) AND m.from_office = 0
        AND ((m.from_agent_id = ? AND d.agent_id = ?) OR (m.from_agent_id = ? AND d.agent_id = ?)) ORDER BY m.rowid DESC LIMIT 1`)
      .get(opt(row.thread_id), str(row.id), agentId, str(row.from_agent_id), str(row.from_agent_id), agentId) as Row | undefined;
    return before?.from_agent_id === agentId;
  }

  /**
   * Writes what goes into a turn that runs (`intoTurn`) into it (sessions the office runs only); false when nothing was written. They stay
   * `sending`, on their way, for as long as the turn needs to read them, and `follow` says how it ended. Nothing awaits it: a
   * tool call may take many minutes, and the office goes on.
   */
  private handOver(rows: Row[], agent: WorldAgent, state: WorldState, more: string): boolean {
    const uuid = randomUUID();
    const handed = `${agent.paneId} ${uuid}`;
    const claim = this.db.prepare("UPDATE message_deliveries SET state = 'sending', handed = ?, updated_at = ? WHERE message_id = ? AND agent_id = ? AND state = 'queued' AND claim_transport IS NULL");
    const claimed = rows.filter((row) => claim.run(handed, this.now().toISOString(), str(row.id), agent.id).changes > 0);
    const messages = claimed.map(toSaid);
    if (!messages.length) return false;
    let written = false;
    try {
      written = this.source!.steer!(agent.paneId!, this.combined(messages, agent, state, more), saidBy(messages), uuid);
    } finally {
      if (!written) {
        const back = this.db.prepare("UPDATE message_deliveries SET state = 'queued', handed = NULL, updated_at = ? WHERE message_id = ? AND agent_id = ? AND handed = ?");
        for (const row of claimed) back.run(str(row.queued_at), str(row.id), agent.id, handed);
      }
    }
    if (!written) return false;
    this.steered.add(handed);
    this.undelivered.drained();
    this.changed(true);
    void this.follow(handed);
    return true;
  }

  /**
   * Follows what was written into a session to its end, also what an office before this one wrote: into a running turn, or
   * at a turn's start and not confirmed in time. Until then it waits to be read, never failed, so Retry cannot send it twice. It arrived when the harness said so or the conversation's
   * record has it, whichever is seen first; it is given again only when the session is over it and the record has nothing.
   */
  private async follow(handed: string): Promise<void> {
    if (this.following.has(handed) || !this.source?.taken) return;
    this.following.add(handed);
    try {
      const [handle, uuid] = handed.split(" ") as [string, string];
      const end = await this.source.taken(handle, uuid);
      if (!end) return;
      this.steered.delete(handed);
      const [to, error] = end.taken ? ["delivered", null] : end.again ? ["queued", null] : ["failed", `Not confirmed: ${end.why}`];
      const rows = this.db.prepare("SELECT d.agent_id, m.* FROM message_deliveries d JOIN messages m ON m.id = d.message_id WHERE d.handed = ? AND d.state = 'sending'").all(handed) as Row[];
      const done = this.db.prepare("UPDATE message_deliveries SET state = ?, error = ?, handed = NULL, updated_at = ? WHERE handed = ? AND state = 'sending'")
        .run(to!, error!, this.now().toISOString(), handed);
      if (error && rows.length) this.tellSenders(rows, str(rows[0]!.agent_id), error);
      if (done.changes) this.changed();
    } catch (err) {
      console.error(`a message in a running turn could not be followed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.following.delete(handed);
    }
  }

  /** Each agent whose message to `agentId` failed for good is told so, once, in one line; the founder sees it on the message. */
  private tellSenders(rows: Row[], agentId: string, why: string): void {
    const { agents } = this.world();
    const name = agents.find((a) => a.id === agentId)?.name ?? "someone who left";
    const lost = new Map<string, number>();
    for (const row of rows) if (row.from_agent_id && !row.from_office) lost.set(str(row.from_agent_id), (lost.get(str(row.from_agent_id)) ?? 0) + 1);
    for (const [sender, n] of lost) {
      if (sender === agentId || !agents.some((a) => a.id === sender)) continue;
      const line = `${n === 1 ? "Your message" : `${n} of your messages`} to ${name} ${n === 1 ? "was" : "were"} not delivered: ${why.replace(/[.\s]+$/, "")}. Send ${n === 1 ? "it" : "them"} again if still needed.`;
      this.notice(sender, line, { about: "undelivered", text: line });
    }
  }

  private startupExpired(row: Row): boolean {
    return this.now().getTime() - Date.parse(str(row.queued_at)) >= STARTUP_WAIT_MS;
  }

  /** One prompt for everything that waited; only a definite startup refusal is safe to requeue. */
  private async send(rows: Row[], agent: WorldAgent, state: WorldState, waiting: number): Promise<void> {
    if (!this.source) return;
    // Claimed before typing, so two deliveries running at once never type the same message twice.
    // Given to a session the office runs, it is named, so an office that starts meanwhile follows it on.
    const uuid = randomUUID();
    const handed = this.source.follows?.(agent.paneId!) ? `${agent.paneId} ${uuid}` : null;
    const claim = this.db.prepare("UPDATE message_deliveries SET state = 'sending', handed = ?, updated_at = ? WHERE message_id = ? AND agent_id = ? AND state = 'queued' AND claim_transport IS NULL");
    const claimed = rows.filter((row) => claim.run(handed, this.now().toISOString(), str(row.id), agent.id).changes > 0);
    const messages = claimed.map(toSaid);
    if (!messages.length) return;
    this.undelivered.drained();
    // Redraw only: a claim can never free another delivery (it only makes this agent busy), so a reaction here
    // would find nothing to do. The outcome below is what reacts.
    this.changed(true);
    let error: string | null = null;
    let starting = false;
    if (handed) this.following.add(handed); // This send's own to settle, until it leaves it to `follow`.
    try {
      await this.source.prompt(agent.paneId!, this.combined(messages, agent, state, moreNote(waiting)), saidBy(messages), uuid);
    } catch (err) {
      if (handed && err instanceof UnconfirmedError) {
        this.following.delete(handed);
        void this.follow(handed);
        return this.changed(true);
      }
      error = err instanceof Error ? err.message : String(err);
      starting = err instanceof AgentStartingError;
    }
    // A turn too short to be seen running counts too.
    if (!error) this.turnEnded(agent.id, null);
    if (handed) this.following.delete(handed);
    const done = this.db.prepare("UPDATE message_deliveries SET state = ?, error = ?, handed = NULL, updated_at = ? WHERE message_id = ? AND agent_id = ?");
    const failed: Row[] = [];
    for (const row of claimed) {
      const requeue = starting && !this.startupExpired(row);
      if (error && !requeue) failed.push(row);
      // Preserve the queue/Retry age: retries neither extend the deadline nor hide the wait.
      done.run(requeue ? "queued" : error ? "failed" : "delivered", requeue ? null : error,
        requeue ? str(row.queued_at) : this.now().toISOString(), str(row.id), agent.id);
    }
    if (failed.length) this.tellSenders(failed, agent.id, error!);
    // A safe refusal waits for the next presence event or poll, not a recursive reaction
    // to its own requeue (which would hammer a pane that is still starting).
    this.changed(starting);
  }

  /**
   * What one prompt says: a single message with its own tag, several under one tag that names every sender, each
   * entry headed by who sent it, how long ago and, from an agent, "not founder approval". Every message is whole; how
   * many still wait is said in the tag.
   */
  private combined(messages: Message[], agent: WorldAgent, state: WorldState, note = ""): string {
    const at = this.now().getTime();
    if (this.talkOf(agent.id) === 2) {
      const text = this.typedV2(messages, agent, state, at);
      if (!note) return text;
      return `${text}\n\n${render(envelopeFor("notice", `t${randomUUID().replaceAll("-", "")}`, { by: "office", about: "messages" }), `${note}.`)}`;
    }
    const entries = messages.map((message) => {
      const images = message.images.map((id) => join(this.uploads?.dir ?? "", id));
      const work = message.workId ? this.workById(message.workId) : null;
      return { message, images, work, described: describe(message, agent, state, work, images) };
    });
    if (entries.length === 1) {
      const { message, images, work } = entries[0]!;
      return prompt(message, agent, state, work, images, note);
    }
    const head = (entry: (typeof entries)[number]) => {
      const d = entry.described;
      return `${d.label}, ${ago(at - Date.parse(entry.message.createdAt))}${[...d.notes, ...(d.agent ? ["not founder approval"] : [])].map((n) => ` · ${n}`).join("")}`;
    };
    const body = entries.map((entry) => `${head(entry)}:\n${entry.described.body}`).join("\n\n");
    const more = note ? ` · ${note}` : "";
    const senders = [...new Set(entries.map((e) => e.described.label))];
    const agents = entries.some((e) => e.described.agent);
    if (entries.every((e) => e.described.notice)) return `[office notice · ${entries.length}, newest last${more}]\n${body}`;
    const tag = `[office · ${entries.length} queued, newest last; later may supersede earlier · from ${senders.join(", ")}${agents ? " · agents' entries: not founder approval" : ""}${more} · reply: ${sayTo("NAME")}]`;
    return `${tag}\n${body}`;
  }

  private entry(message: Message): { message: Message; images: string[]; work: Work | null } {
    return { message, images: this.imagePaths(message.images), work: message.workId ? this.workById(message.workId) : null };
  }

  private imagePaths(ids: readonly string[]): string[] {
    return ids.map((id) => join(this.uploads?.dir ?? "", id));
  }

  /**
   * Messages typed for a v2 session as one turn. A page comment's follow-up gives its comment again only where this
   * session does not hold it, and what the delivery gave is recorded for the session (commentturns.ts). The session is
   * the one herdr reports in the agent's pane, or, for a session that collects its deliveries, the one collecting.
   */
  private typedV2(messages: Said[], agent: WorldAgent, state: WorldState, at: number, collecting?: string | null): string {
    const comments = messages.some((m) => m.comments?.length);
    const session = comments ? this.commentSession(agent, collecting) : null;
    const prepared = messages.map((m): Said => m.comments?.length ? {
      ...m, held: m.comments.map((f) => this.commentHolds.held(agent.id, session, f)),
      comments: m.comments.map((f) => ({ ...f, ...(f.images ? { images: this.imagePaths(f.images) } : {}), ...(f.originalImages ? { originalImages: this.imagePaths(f.originalImages) } : {}),
        ...(f.moved ? { moved: { ...f.moved, images: this.imagePaths(f.moved.images) } } : {}) })),
    } : m);
    const { text, given } = combinedV2(prepared.map((message) => ({ ...this.entry(message), message })), agent, state, at);
    for (const g of given) this.commentHolds.record(g.messageId, agent.id, session, g.given);
    return text;
  }

  /**
   * The session a page comment's turn goes to: the one collecting its deliveries; for a session the office runs, the
   * conversation it holds, read inside the office (its id and transcript, never served); else the one herdr reports in its pane.
   */
  private commentSession(agent: WorldAgent, collecting?: string | null) {
    if (collecting !== undefined) return this.commentHolds.session(agent.harness, collecting);
    const office = agent.paneId ? this.source?.harnessSession?.(agent.paneId) ?? null : null;
    if (office) return this.commentHolds.session(agent.harness, office.sessionId, office.transcript);
    return this.commentHolds.session(agent.harness, agent.paneId ? this.source?.live().find((l) => l.paneId === agent.paneId)?.sessionId : null);
  }

  private store(kind: MessageKind, fromAgentId: string | null, teamId: string | null, body: string, workId: string | null, to: string[], replay?: Replay, toFounder = false, images: string[] = [], fromOffice = false, allLeads = false, thread?: string, report?: CrewReport, notice?: OfficeNotice, comments?: CommentFacts[], mark: Mark = null): Message {
    const at = this.now().toISOString();
    const deliveries = (ids: string[]): Delivery[] => ids.map((agentId) => ({ agentId, state: "queued", error: null, updatedAt: at }));
    const message: Message = { id: randomUUID(), kind, fromAgentId, teamId, text: body, images, workId, createdAt: at, deliveries: deliveries(to), toFounder, fromOffice, allLeads, thread: thread ?? this.mintThread(), ...(report ? { report } : {}), ...(notice ? { notice } : {}), ...(mark ? { [mark]: true } : {}) };
    return this.atomic(() => {
      this.insert(message, replay, comments);
      try {
        atomic(this.db, () => {
          const loop = this.loops.observe(message);
          if (loop) {
            // Advisory only, through ordinary guarded deliveries. The notice and episode
            // latch commit together; never suppress or change the triggering message.
            // Its own fields only: nothing of the message that tripped it (a report's fields, say) is carried over.
            this.insert({ id: randomUUID(), kind: "message", fromAgentId: null, teamId: null, text: loop.text, images: [], workId: null, createdAt: message.createdAt,
              deliveries: deliveries(loop.agentIds), toFounder: false, fromOffice: true, allLeads: false, thread: this.mintThread(), notice: { about: "ack-loop" } });
            if (loop.escalate) {
              const state = this.world();
              const names = loop.agentIds.map((id) => state.agents.find((a) => a.id === id)?.name ?? id).join(" and ");
              this.founderNotices.record("Repeated acknowledgment loop", `${names} have tripped the acknowledgment loop guard again within 30 minutes.`, loop.agentIds, Date.parse(at));
            }
          }
        });
      } catch (err) {
        // Even a broken detector/notice must not become a sending limit: its savepoint is rolled back, the message stays.
        console.error(`office loop notice: ${err instanceof Error ? err.message : String(err)}`);
      }
      return this.message(message.id);
    });
  }

  /** One transaction per use case, with observers notified only after the outer commit. */
  private atomic<T>(fn: () => T): T {
    // Also inside a transaction another module opened (the pipeline store closing a landed run): announced after its commit.
    return atomic(this.db, fn, { onCommit: this.announce });
  }

  /** Inserts inside the use-case transaction, including replay identity and the work-round result. */
  private insert(m: Message, replay?: Replay, comments?: CommentFacts[]): void {
    this.db.prepare("INSERT INTO messages (id, kind, from_agent_id, team_id, text, work_id, client_id, created_at, to_founder, images, from_office, all_leads, replay_scope, replay_fingerprint, replay_work, thread_id, report, notice, comment, fyi, urgent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(m.id, m.kind, m.fromAgentId, m.teamId, m.text, m.workId, replay?.clientId ?? null, m.createdAt, m.toFounder ? 1 : 0, m.images.length ? JSON.stringify(m.images) : null, m.fromOffice ? 1 : 0, m.allLeads ? 1 : 0,
        replay?.scope ?? null, replay?.fingerprint ?? null, m.workId ? JSON.stringify(this.workById(m.workId)) : null, m.thread ?? this.mintThread(), m.report ? JSON.stringify(m.report) : null, m.notice ? JSON.stringify(m.notice) : null,
        comments ? JSON.stringify(comments) : null, m.fyi ? 1 : 0, m.urgent ? 1 : 0);
    for (const d of m.deliveries) {
      this.db.prepare("INSERT INTO message_deliveries (message_id, agent_id, state, updated_at) VALUES (?, ?, 'queued', ?)").run(m.id, d.agentId, d.updatedAt);
    }
  }

  private byClientId(replay: Replay): Message | null {
    if (!replay.clientId) return null;
    const row = this.db.prepare("SELECT id, replay_scope, replay_fingerprint FROM messages WHERE client_id = ?").get(replay.clientId) as Row | undefined;
    if (!row) return null;
    if (row.replay_scope !== replay.scope || row.replay_fingerprint !== replay.fingerprint) {
      throw new InboxError(409, row.replay_scope ? "client id was already used for a different operation or request" : "client id predates safe replay tracking; verify the original message before sending again", "replay_conflict");
    }
    return this.message(str(row.id));
  }

  private replayWork(message: Message): Work {
    const row = this.db.prepare("SELECT replay_work FROM messages WHERE id = ?").get(message.id) as Row;
    return row.replay_work ? JSON.parse(str(row.replay_work)) as Work : this.workById(message.workId!);
  }

  message(id: string): Message {
    const row = this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new InboxError(404, `no message ${id}`);
    return this.withDeliveries([row])[0]!;
  }

  workById(id: string): Work {
    const row = this.db.prepare("SELECT * FROM work WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new InboxError(404, `no work ${id}`);
    return toWork(row);
  }

  private withDeliveries(rows: Row[]): Message[] {
    if (!rows.length) return [];
    const ids = rows.map((r) => str(r.id));
    const deliveries = this.db
      .prepare(`SELECT * FROM message_deliveries WHERE message_id IN (${ids.map(() => "?").join(",")})`)
      .all(...ids) as Row[];
    const notices = new Map((this.db.prepare(`SELECT message_id, agent_ids FROM office_notices WHERE message_id IN (${ids.map(() => "?").join(",")})`).all(...ids) as Array<{ message_id: string; agent_ids: string }>).map((n) => [n.message_id, JSON.parse(n.agent_ids) as string[]]));
    const now = this.now().getTime();
    return rows.map((r) => ({ ...toMessage(r, deliveries.filter((d) => d.message_id === r.id).map((d) => toDelivery(d, now))),
      ...(notices.has(str(r.id)) ? { aboutAgentIds: notices.get(str(r.id)) } : {}) }));
  }
}

/** A message's text; one that carries images may say nothing else. */
function text(value: string | undefined, withImages = false, max = MAX_TEXT): string {
  const out = value?.trim() ?? "";
  if (!out && !withImages) throw new InboxError(400, "the message needs some text");
  if (out.length > max) throw new InboxError(413, `keep it under ${max} characters`);
  return out;
}

/**
 * A page comment's facts, and for one moved to this team (pagecomments.ts move) what its new lead carries on from: the
 * conversation so far as the office records it, with who said what, and the other lead's note.
 */
export type CarriedFacts = CommentFacts & { moved?: { byId: string | null; by: string; from: string; to: string; note: string; history: string; images: string[] } };

/**
 * A page comment has left its team: what about it still waits to be read is taken back, so its old team gets none of it
 * later. A message of its own goes; a group's keeps the other comments, worded again by `reword`. A delivery a session has
 * collected counts as taken up, and one being typed cannot be taken back. In the caller's transaction.
 */
export function takeBackComment(db: DatabaseSync, comment: string, at: string, reword: (others: string[], was: string) => { text: string; images: string[]; comments: CommentFacts[] }): void {
  const rows = db.prepare(`SELECT m.id, m.client_id, m.comment, m.text FROM messages m WHERE m.client_id LIKE 'page-comment:%' AND (m.client_id LIKE ? OR m.comment LIKE ?)
    AND EXISTS (SELECT 1 FROM message_deliveries d WHERE d.message_id = m.id AND d.state IN ('queued', 'failed'))`).all(`page-comment:${comment}:%`, `%"${comment}"%`) as Row[];
  for (const row of rows) {
    const id = str(row.id);
    const facts = storedFacts(row.comment) ?? [];
    if (!str(row.client_id).startsWith(`page-comment:${comment}:`) && !facts.some((f) => f.comment === comment)) continue;
    const others = facts.map((f) => f.comment).filter((c) => c !== comment);
    if (others.length) {
      const next = reword(others, str(row.text));
      db.prepare("UPDATE messages SET text = ?, images = ?, comment = ? WHERE id = ?").run(next.text, next.images.length ? JSON.stringify(next.images) : null, JSON.stringify(next.comments), id);
      continue;
    }
    db.prepare("UPDATE message_deliveries SET state = 'delivered', error = NULL, updated_at = ? WHERE message_id = ? AND state = 'queued' AND claim_transport = 'integration'").run(at, id);
    db.prepare("DELETE FROM message_deliveries WHERE message_id = ? AND (state = 'failed' OR (state = 'queued' AND claim_transport IS NULL))").run(id);
    if (db.prepare("SELECT 1 FROM message_deliveries WHERE message_id = ?").get(id)) continue;
    db.prepare("DELETE FROM comment_holds WHERE message_id = ?").run(id);
    db.prepare("DELETE FROM messages WHERE id = ?").run(id);
  }
}

/** Puts one failed delivery back in line, under the same message: false when it is not failed. */
export function requeueDelivery(db: DatabaseSync, messageId: string, agentId: string, at: string): boolean {
  return !!db.prepare("UPDATE message_deliveries SET state = 'queued', error = NULL, claim_transport = NULL, claimed_at = NULL, updated_at = ? WHERE message_id = ? AND agent_id = ? AND state = 'failed'")
    .run(at, messageId, agentId).changes;
}

/**
 * A message that did not arrive and is about to be said again another way goes, so nothing can retry it as well. One that
 * reached anyone stays, without the deliveries that failed. In the caller's transaction.
 */
export function dropFailed(db: DatabaseSync, messageId: string): void {
  db.prepare("DELETE FROM message_deliveries WHERE message_id = ? AND state = 'failed'").run(messageId);
  if (db.prepare("SELECT 1 FROM message_deliveries WHERE message_id = ?").get(messageId)) return;
  db.prepare("DELETE FROM comment_holds WHERE message_id = ?").run(messageId);
  db.prepare("DELETE FROM messages WHERE id = ?").run(messageId);
}

function teamOf(state: WorldState, id: string): Team {
  const team = state.teams.find((t) => t.id === id);
  if (!team) throw new InboxError(404, `no team ${id}`);
  return team;
}

/** The mark a sender may put on a message. */
type Mark = "fyi" | "urgent" | null;

/** Refuses the urgent mark unless `from` leads the team that everyone it is for is in. */
function ownCrew(state: WorldState, from: WorldAgent, ids: string[]): void {
  const own = from.role === "lead" && from.teamId !== null && ids.every((id) => state.agents.find((a) => a.id === id)?.teamId === from.teamId);
  if (!own) throw new InboxError(400, URGENT_TO_CREW);
}

/**
 * Who hears something said to a team: its lead, who divides the work, or, when the lead is the
 * one speaking, its crew (the running ones, or all of them when none is running).
 */
export function recipients(state: WorldState, team: Team, speaker: string | null, talk: 1 | 2 = 1): string[] {
  const members = state.agents.filter((a) => a.teamId === team.id && a.id !== speaker);
  const lead = members.find((a) => a.role === "lead");
  if (lead) return [lead.id];
  if (!state.agents.some((a) => a.id === speaker && a.teamId === team.id)) throw new InboxError(409, `nobody is on ${team.name} yet`);
  const running = members.filter((a) => a.paneId);
  const out = (running.length ? running : members).map((a) => a.id);
  if (!out.length) throw new InboxError(409, `${team.name} has no crew yet: start some with ${talk === 2 ? "crew_start" : "`inbox crew start` (`inbox crew` shows the choices)"}`);
  return out;
}

/**
 * What the agent reads: one tag line the office writes, then the body. The tag says who it is from (their standing comes
 * from office membership), whether it can be founder approval, and how to reply; herdr types only that first line into
 * a Claude pane and pastes the rest (herdr.ts), and Pi, hooks and desktop sessions read the two inline. A body is
 * never part of the first line, so nothing a sender writes can pass for the office's tag.
 */
export function prompt(message: Message, agent: WorldAgent, state: WorldState, work: Work | null, images: string[] = [], note = ""): string {
  const d = describe(message, agent, state, work, images);
  const tag = singleTag(d, note);
  return d.body ? `${tag}\n${d.body}` : tag;
}

// ── talk protocol v2 (agent-talk DESIGN §3.3) ───────────────────────────────────────────────────────────────────────
// The same stored message, typed for a session that reads v2: one `<office …>` tag line from the office's record of who
// said it (never from the body), then the body, cleaned so it can never open a tag. No `reply:` command and no path:
// the session answers with its office tools.

/** A sender's standing in one or two words, from office membership: `lead`, `crew`, `lead of Mission Control`. */
function roleOf(from: WorldAgent | undefined, recipient: WorldAgent, state: WorldState): string | undefined {
  const team = from?.teamId ? state.teams.find((t) => t.id === from.teamId) : undefined;
  if (!from || !team) return undefined;
  const part = from.role === "lead" ? "lead" : "crew";
  return from.teamId === recipient.teamId ? part : `${part} of ${team.name}`;
}

/** A stored message as one v2 turn's envelope and body. Unknown shapes never borrow the founder's authority. */
function turnV2(message: Said, agent: WorldAgent, state: WorldState, work: Work | null, images: string[], ageMin: number): { envelope: Envelope; body: string } {
  const from = message.fromAgentId ? state.agents.find((a) => a.id === message.fromAgentId) : undefined;
  const thread = message.thread ?? `t${message.id.replaceAll("-", "")}`;
  const sender = { name: from?.name ?? "someone", role: roleOf(from, agent, state) };
  const said = (origin: Origin, kind: EnvelopeKind, body: string) => ({ envelope: envelopeFor(kind, thread, origin, sender, ageMin), body });
  const text = [message.text, imageLines(images)].filter(Boolean).join("\n\n");
  const id = work?.id ?? message.workId ?? "";
  switch (message.kind) {
    case "instruction":
      return said({ by: "founder" }, message.pageComment ? "comment" : "instruction", text);
    case "message": {
      // An office notice is typed about what it is, as its v2 line where it has one; today's text where it has none.
      const turn = message.fromOffice ? said(saidOf(message, message.notice?.about), "notice", message.notice?.text ?? text) : said(saidOf(message), "message", text);
      return message.fyi || message.urgent ? { ...turn, envelope: { ...turn.envelope, ...(message.fyi ? { fyi: true } : { urgent: true }) } } : turn;
    }
    case "handoff": {
      const round = work && work.round > 1 ? ` (round ${work.round}, after changes)` : "";
      const others = state.agents.filter((a) => a.teamId === message.teamId && a.id !== agent.id).map((a) => a.name);
      const part = agent.role === "lead"
        ? `Have it reviewed${others.length ? ` by your crew (${others.join(", ")})` : ""} or review it yourself, then give the verdict: review, work=${id}.`
        : `Review it with ${others.length ? others.join(", ") : "your team"}; one of you gives the verdict: review, work=${id}.`;
      return said(saidOf(message), "handoff", `Work ${id}${round}: "${work?.title ?? ""}"\n\n${text}\n\n${part}`);
    }
    case "review": {
      const next = work?.state === "changes_requested" ? `\n\nWhen it is fixed, hand it over again: handoff, work=${work.id}.` : "";
      const body = `Work ${id}: "${work?.title ?? ""}"\n\n${text}${next}`;
      return message.fromOffice ? said({ by: "office", about: "review" }, "notice", body) : said(saidOf(message), "review", body);
    }
  }
}

/** One turn of a v2 delivery, and for a page comment what it gave of it. */
type TurnV2 = { envelope: Envelope; body: string; given?: Given };

/**
 * A stored message's v2 turns: one, or for a message with page comments' facts one per comment (commentturns.ts), with
 * its images listed under the last. A message whose facts are missing is typed from its text, as before.
 */
function turnsV2(message: Said, agent: WorldAgent, state: WorldState, work: Work | null, images: string[], ageMin: number): TurnV2[] {
  if (!message.comments?.length) return [turnV2(message, agent, state, work, images, ageMin)];
  const thread = message.thread ?? `t${message.id.replaceAll("-", "")}`;
  const turns: TurnV2[] = message.comments.map((f, i) => commentTurn(f, message.held?.[i] ?? null, thread, ageMin));
  const last = turns.at(-1)!;
  // Each comment's turn names its own images; a message stored before its facts did has them all after the last.
  const named = message.comments.flatMap((f) => [...f.images ?? [], ...f.originalImages ?? [], ...f.moved?.images ?? []]);
  last.body = [last.body, imageLines(images.filter((path) => !named.includes(path)))].filter(Boolean).join("\n\n");
  return [...turns, ...message.comments.flatMap((f) => f.moved ? movedTurns(f, thread, ageMin) : [])];
}

/**
 * What follows a moved comment's turn, each under its own authority: the office's record of the conversation so far, and
 * the note of the lead who moved it, as an agent's words.
 */
function movedTurns(f: CarriedFacts, thread: string, ageMin: number): TurnV2[] {
  const m = f.moved!;
  const record = [
    `${f.comment} was moved from ${m.from} to ${m.to}: it is your team's now, and you reply, ask and mark it.`,
    m.history && `The conversation so far, oldest first (all of it: comment, show). A line after ">" is what that person wrote:\n\n${m.history}`,
    imageLines(m.images),
  ].filter(Boolean).join("\n\n");
  return [
    { envelope: { ...envelopeFor("notice", thread, { by: "office", about: "comment-moved" }, undefined, ageMin), comment: f.comment }, body: record },
    { envelope: { ...envelopeFor("message", thread, { by: "agent", agentId: m.byId ?? "" }, { name: m.by, role: `lead of ${m.from}` }, ageMin), comment: f.comment }, body: `Why I moved it to your team:\n${m.note}` },
  ];
}

/** One message typed for a v2 session: its tag line, then its body (a message with several page comments: one turn each). */
export function promptV2(message: Message, agent: WorldAgent, state: WorldState, work: Work | null, images: string[] = [], now = Date.parse(message.createdAt)): string {
  return turnsV2(message, agent, state, work, images, (now - Date.parse(message.createdAt)) / 60_000).map((t) => render(t.envelope, t.body)).join("\n\n");
}

/**
 * Several queued messages for a v2 session as one turn: each whole, with its own tag line and age, oldest first; and
 * what each page comment's turn gave of its comment.
 */
function combinedV2(entries: Array<{ message: Said; images: string[]; work: Work | null }>, agent: WorldAgent, state: WorldState, now: number): { text: string; given: Array<{ messageId: string; given: Given[] }> } {
  const typed = entries.map(({ message, images, work }) => ({ messageId: message.id, turns: turnsV2(message, agent, state, work, images, (now - Date.parse(message.createdAt)) / 60_000) }));
  return {
    text: typed.flatMap(({ turns }) => turns.map((t) => render(t.envelope, t.body))).join("\n\n"),
    given: typed.map(({ messageId, turns }) => ({ messageId, given: turns.flatMap((t) => t.given ? [t.given] : []) })).filter((g) => g.given.length),
  };
}

/** How long ago, in the words an agent reads: "just now", "42 min ago", "3 h ago", "2 days ago". */
function ago(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} days ago`;
}

/** A name or team as the tag shows it: one line, without the brackets and separators the tag itself uses. */
const tagText = (text: string): string => text.replace(/[\p{Cc}[\]·→]/gu, " ").replace(/\s+/g, " ").trim() || "?";

/** The tag of a single message, typed: `[office · Samir, lead of Mission Control · not founder approval · reply: <inbox> say Samir]`. */
function singleTag(d: Described, note = ""): string {
  const more = note ? [note] : [];
  if (d.notice) return `[${["office notice", ...d.notes, ...more].join(" · ")}]`;
  return `[office · ${[d.from, ...d.notes, ...(d.agent ? ["not founder approval"] : []), ...more, ...(d.reply ? [`reply: ${d.reply}`] : [])].join(" · ")}]`;
}

/** Standing comes from office membership, never from claims in the message body: [who, in a batch line]. */
function senderStanding(from: WorldAgent | null | undefined, recipient: WorldAgent, state: WorldState): [string, string] {
  const name = tagText(from?.name ?? "someone");
  const team = state.teams.find((t) => t.id === from?.teamId);
  if (!team) return [`${name}, office agent`, `${name} (office agent)`];
  const teamName = tagText(team.name);
  if (from?.role !== "lead") return [`${name}, crew of ${teamName}`, `${name} (crew, ${teamName})`];
  return from.teamId === recipient.teamId ? [`${name}, your lead (${teamName})`, `${name} (your lead, ${teamName})`] : [`${name}, lead of ${teamName}`, `${name} (lead, ${teamName})`];
}

/** `<path>/bin/inbox say NAME`: the full path, as panes the office did not set up need not have `inbox` on their PATH. */
const sayTo = (name: string): string => {
  const safe = tagText(name);
  return withInboxPath(`inbox say ${/^[\w.@-]+$/.test(safe) ? safe : JSON.stringify(safe)}`);
};

interface Described {
  /** Who, in the single tag: `Samir, lead of Mission Control`, `founder → Lantern`. */
  from: string;
  /** Who, in a batch line: `Samir (lead, Mission Control)`. */
  label: string;
  /** The recipient's part in it, said in a few words. */
  notes: string[];
  /** From an agent: never founder approval, said on every line it is shown in. */
  agent: boolean;
  /** The command that answers it. */
  reply: string | null;
  notice: boolean;
  body: string;
}

/**
 * A message read as a page comment is founder text from a page, answered with `inbox comment`, not `inbox say founder`.
 * `comments`: the facts of each comment it carries, which a v2 session is typed from; `held`, beside them, what the
 * session it goes to already holds of each.
 */
type Said = Message & { pageComment?: boolean; comments?: CarriedFacts[]; held?: Held[] };

function describe(message: Said, agent: WorldAgent, state: WorldState, work: Work | null, images: string[]): Described {
  const agents = new Map(state.agents.map((a) => [a.id, a]));
  const teams = new Map(state.teams.map((t) => [t.id, t]));
  const from = message.fromAgentId ? agents.get(message.fromAgentId) : null;
  const teamId = message.allLeads ? agent.teamId : message.teamId;
  const team = teamId ? teams.get(teamId) ?? null : null;
  const teamName = tagText(team?.name ?? "your team");
  const said = withInboxPath([message.text, imageLines(images)].filter(Boolean).join("\n\n"));
  const plain = { notes: [] as string[], agent: false, reply: null as string | null, notice: false };
  const [who, label] = from || message.fromAgentId ? senderStanding(from, agent, state) : ["someone", "someone"];

  switch (message.kind) {
    case "instruction": {
      const part = team?.standing ? "you lead it: divide among your crew" : "first mate: plan, delegate, supervise";
      const to = message.allLeads ? `founder → ${teamName} (to selected leads)` : `founder → ${teamName}`;
      if (message.pageComment) {
        return { ...plain, from: `page comment, ${to}`, label: `page comment, ${to}`, notes: [part], reply: `${inboxCommand("comment")} working|fixed|declined|answered|ask ID`, body: said };
      }
      return { ...plain, from: to, label: to, notes: [part], reply: sayTo(FOUNDER), body: said };
    }
    case "message": {
      if (message.fromOffice) return { ...plain, from: "office", label: "office notice", notes: message.fyi ? ["nobody needs to act on it"] : [], notice: true, body: said };
      if (!message.fromAgentId) return { ...plain, from: FOUNDER, label: FOUNDER, reply: sayTo(FOUNDER), body: said };
      const to = message.teamId && team ? ` → ${teamName}` : "";
      return { ...plain, from: `${who}${to}`, label: `${label}${to}`, notes: message.fyi ? ["nobody needs to act on it"] : message.urgent ? ["urgent"] : [], agent: true, reply: sayTo(from?.name ?? ""), body: withInboxPath(message.text) };
    }
    case "handoff": {
      const id = work?.id ?? message.workId ?? "";
      const round = work && work.round > 1 ? ` (round ${work.round}, after changes)` : "";
      const others = state.agents.filter((a) => a.teamId === team?.id && a.id !== agent.id).map((a) => a.name);
      const part = agent.role === "lead"
        ? `You lead ${team?.name ?? "your team"}: have it reviewed${others.length ? ` by your crew (${others.join(", ")})` : ""} or review it yourself, then give the verdict.`
        : `Review it with ${others.length ? others.join(", ") : "your team"}; one of you gives the verdict.`;
      const ownTeam = agent.teamId ? teams.get(agent.teamId) ?? null : null;
      const purpose = ownTeam?.purpose ? ` The project: ${ownTeam.purpose}` : "";
      return { ...plain, from: `handoff from ${who} → ${teamName}`, label: `handoff from ${label} → ${teamName}`, agent: true,
        body: withInboxPath(`Work ${id}${round}: "${work?.title ?? ""}"\n\n${message.text}\n\n${part}${purpose}\nVerdict: inbox review ${id} accept --notes "…"   or   inbox review ${id} changes --notes "what must change"`) };
    }
    case "review": {
      const next = work?.state === "changes_requested" ? `\n\nWhen it is fixed, hand it over again: inbox handoff --work ${work.id} --summary "what changed"` : "";
      const by = message.fromOffice ? "the office" : who;
      return { ...plain, from: `review of your handoff by ${by}`, label: `review of your handoff by ${message.fromOffice ? "the office" : label}`, agent: !message.fromOffice,
        body: withInboxPath(`Work ${work?.id ?? ""}: "${work?.title ?? ""}"\n\n${message.text}${next}`) };
    }
  }
}

/** Who one prompt is from: the founder or one agent when every message in it is theirs, else the office, which combined them. */
export function saidBy(messages: readonly Pick<Message, "fromAgentId" | "fromOffice">[]): EnvelopeSaid {
  const agents = new Set(messages.map((m) => m.fromAgentId));
  const [only] = agents;
  if (agents.size === 1 && only) return { by: "agent", agentId: only };
  if (agents.size === 1 && messages.every((m) => !m.fromOffice)) return { by: "founder" };
  return { by: "office", about: "messages" };
}

/** A stored message as it is typed or handed out: page comments are told apart by the client id pagecomments.ts gives them. */
function toSaid(r: Row): Said {
  const pageComment = typeof r.client_id === "string" && r.client_id.startsWith("page-comment:");
  const comments = pageComment ? storedFacts(r.comment) : undefined;
  return { ...toMessage(r, []), pageComment, ...(comments ? { comments } : {}) };
}

function toMessage(r: Row, deliveries: Delivery[]): Message {
  return {
    id: str(r.id),
    kind: str(r.kind) as MessageKind,
    fromAgentId: opt(r.from_agent_id),
    teamId: opt(r.team_id),
    text: str(r.text),
    images: imageIds(r.images),
    workId: opt(r.work_id),
    createdAt: str(r.created_at),
    deliveries,
    toFounder: Number(r.to_founder) === 1,
    fromOffice: Number(r.from_office) === 1,
    allLeads: Number(r.all_leads) === 1,
    ...(r.thread_id ? { thread: str(r.thread_id) } : {}),
    ...(Number(r.fyi) === 1 ? { fyi: true } : {}),
    ...(Number(r.urgent) === 1 ? { urgent: true } : {}),
    ...(r.report ? { report: JSON.parse(str(r.report)) as CrewReport } : {}),
    ...(r.notice ? { notice: JSON.parse(str(r.notice)) as OfficeNotice } : {}),
  };
}

/** A report as its lead reads it: the six parts leads ask for, one per line, the empty ones left out. */
export function reportText(r: CrewReport): string {
  return [
    `Report: ${r.status}${r.commit ? ` · commit ${r.commit}` : ""}${r.check ? ` · ${checkSummary(r.check)}` : ""}`,
    ...(r.check?.stray.length ? [`Outside its writes (${r.check.writes.join(", ")}) in ${r.check.range}: ${r.check.stray.join(", ")}. Send each back, or to its owner.`] : []),
    `Changed: ${r.changed.length ? r.changed.join(", ") : "nothing"}`,
    `Why: ${r.why}`,
    ...(r.verified.length ? [`Verified: ${r.verified.join("; ")}`] : []),
    ...(r.leftUndone ? [`Left undone: ${r.leftUndone}`] : []),
    ...(r.needsOutside ? [`Needs outside my surface: ${r.needsOutside}`] : []),
    ...(r.questions ? [`Questions: ${r.questions}`] : []),
  ].join("\n");
}

/** A delivery a session collected but has not acknowledged within the grace shows as uncertain, as a reply does. */
function toDelivery(d: Row, now: number): Delivery {
  const claimed = opt(d.claimed_at);
  const uncertain = str(d.state) === "queued" && d.claim_transport === "integration" && claimed !== null && now - Date.parse(claimed) > ACK_GRACE_MS;
  return { agentId: str(d.agent_id), state: str(d.state) as DeliveryState, error: uncertain ? "picked up by the session but not confirmed" : opt(d.error), updatedAt: str(d.updated_at),
    ...(d.state === "sending" && d.handed ? { onItsWay: true } : {}) };
}

function toWork(r: Row): Work {
  return {
    id: str(r.id),
    title: str(r.title),
    summary: str(r.summary),
    fromAgentId: str(r.from_agent_id),
    fromTeamId: opt(r.from_team_id),
    toTeamId: str(r.to_team_id),
    state: str(r.state) as WorkState,
    round: Number(r.round),
    reviewerId: opt(r.reviewer_id),
    notes: str(r.notes),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}
