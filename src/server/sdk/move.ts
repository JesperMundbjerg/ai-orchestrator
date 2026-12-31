// Moving an agent's session between its terminal (a herdr pane) and the office (an SDK session), the same conversation going
// on: claude resumes it by its session id, in the same checkout, under the same name, so the office knows it as the same
// agent (identity.ts) and nothing is handed over. Two processes must never share a session id, so the old one ends first.
// If the new one does not start, the session is resumed where it was (`claude --resume` in a pane, or the office again), so a
// failed move leaves the agent running as it was. A move goes ahead only while the agent is free, and into the office only
// with the preview on (sdk/preview.ts). A lead moves only on talk v2: in the office it runs in its seat (seats.ts), which
// talks only through the office's tools and takes its prompt from the lead's brief, so its brief goes with it both ways.
// Before its first move a lead on today's talk is restarted on v2 in its terminal (`restart`), which gives it the office's
// tools and changes nothing else; the same call takes it back. What is said to it meanwhile waits until its new session
// reads the version it was started on.
// A new session that asks something in its terminal instead of getting ready is left there, unanswered (`Waiting`): the
// office starts nothing beside it, says what stands there, and finishes the restart once a person has answered.
// A restart the office itself was stopped in is picked up by the next office from a mark on disk (`unfinished`).
// A session in the office is also started again there, on the same conversation, so that it reads its folder's rules as they
// are now (`again`): the founder's press, never the office's own doing.
// The same composition starts again in the office a session a reboot cut (`resumeCut`, for login-resume.ts).

import { basename } from "node:path";
import type { AgentStartedAgain } from "../../shared/agentgiven.ts";
import type { AgentMoved, AgentRestarted, Harness, SessionInput, TerminalAsks, WorldAgent } from "../../shared/types.ts";
import type { LiveAgent, SessionPlace } from "../agent-source.ts";
import { briefFlags, hookSettings, resumeFlags } from "../briefs.ts";
import { carriedEffort } from "../crewtree.ts";
import { InboxError } from "../errors.ts";
import { within } from "../teamstore.ts";
import { talkFlags } from "../talkflags.ts";
import type { RestartMark, RestartMarks } from "./restart-mark.ts";
import type { StartedOn } from "./sdk-source.ts";
import type { CutTry, SdkSessionRecord } from "./sessions.ts";

const FREE: ReadonlySet<string> = new Set(["idle", "done"]);
const EFFORTS: ReadonlySet<string> = new Set(["low", "medium", "high", "xhigh", "max"]);

/** What a move needs of herdr. */
export interface MoveTerminal {
  available(): boolean;
  live(): LiveAgent[];
  refresh?(): Promise<void>;
  openPane(cwd: string, beside: string | null, label: string): Promise<string>;
  startAgent(paneId: string, name: string, harness: Harness, args: string[]): Promise<void>;
  closePane(paneId: string): Promise<void>;
  /** Whether the agent there is free, asked of herdr now. */
  canPrompt?(paneId: string): Promise<boolean>;
  /** What its claude still runs in the background, or null when that cannot be told. */
  workIn?(paneId: string): Promise<string[] | null>;
  /** The last lines that stand in the pane. */
  screen?(paneId: string): Promise<string[]>;
}

/** What a move needs of the office's SDK sessions (sdk-source.ts). */
export interface MoveOffice {
  open(cwd: string, place: SessionPlace): string;
  recorded(cwd: string, sessionId: string): Promise<boolean>;
  startAgent(handle: string, name: string, harness: Harness, args: string[]): Promise<void>;
  closePane(handle: string): Promise<void>;
  /** Whether nothing of the session runs any more, waiting a while for it to go. */
  released(handle: string): Promise<boolean>;
  /** A running session, for the office's own use. */
  session(handle: string): { name: string | null; cwd: string; sessionId: string | null; model: string | null; effort: string | null } | null;
  /** Why a cut session must not start again, by the office's own records and its transcript, or null (sdk-source.ts). */
  heldBack?(record: SdkSessionRecord): Promise<string | null>;
  /** The record of a session that is cut, by its handle. */
  cutRecord?(handle: string): SdkSessionRecord | null;
  /** A cut session's start failed: its new record is the cut one now. */
  leftCut?(handle: string, why: string, was: SdkSessionRecord): void;
  /** For `again` (sdk-source.ts says what each does). */
  canPrompt?(handle: string): Promise<boolean>;
  record?(handle: string): SdkSessionRecord | null;
  beforeAgain?(handle: string): Promise<{ work: string[] | null; on: StartedOn }>;
  startOn?(handle: string, on: StartedOn): void;
  joined?(): Promise<void>;
  endedAsCut?(handle: string, why: string): boolean;
}

/** The mark of a session's restart in the office: the session that ends, and the one that was to take its place. */
interface OfficeMark extends RestartMark {
  handle: string;
  to?: string;
}
const inOffice = (mark: RestartMark): mark is OfficeMark => typeof (mark as Partial<OfficeMark>).handle === "string";

/** The agent of a session, as starting it again needs it: a member who is offline is known by its record only. */
export type KnownAgent = Pick<WorldAgent, "id" | "name" | "role" | "teamId" | "paneId">;

export interface MoveOptions {
  terminal: MoveTerminal | null;
  office: MoveOffice;
  agents: () => WorldAgent[];
  /** An agent by its record, listed in the office or not: a project's crew are not while offline. Null for one removed. */
  known?: (agentId: string) => Omit<KnownAgent, "paneId"> | null;
  /** Whether `path` is still a crew worktree of the team's, its folder there. */
  crewWorktree?: (teamId: string, path: string) => boolean;
  preview: () => boolean;
  /** Agents being switched to another harness (switch.ts): not moved meanwhile. */
  held?: () => ReadonlySet<string>;
  /** After a move, the office redraws. */
  changed?: () => void;
  /** The talk protocol the agent reads (messages.ts talkOf): a session on v2 keeps the office's tools wherever it moves. */
  talk?: (agentId: string) => 1 | 2;
  /** A lead's brief as the office composes it now for its checkout (briefs.ts leadStartFor), or null when it leads no team. */
  brief?: (agentId: string, cwd: string, talk: 1 | 2) => string | null;
  /** Keeps the talk version the agent's session reads (messages.ts setTalk). */
  setTalk?: (agentId: string, talk: 1 | 2) => void;
  /** Whether the agent holds a lease (capture, land) or waits in line for one (leases.ts). */
  leased?: (agentId: string) => boolean;
  /** Whether a finish (teams.ts) is closing the agent's folder or team now. */
  finishing?: (agent: { cwd: string | null; teamId: string | null }) => boolean;
  /** Whether the office is typing something into the agent now. */
  typing?: (agentId: string) => boolean;
  /** How long a restarted session's tools may take to answer the office. */
  readsMs?: number;
  /** How long a started session must stay free before it counts as ready: a question may come a moment after its prompt. */
  steadyMs?: number;
  /** How often a session that asks something in its terminal is looked at. */
  askedMs?: number;
  /** How a restart that waited at such a question ended, for the founder. */
  tell?: (said: { agentId: string; title: string; body: string }) => void;
  /** The mark of a restart under way, on disk (restart-mark.ts). */
  marks?: RestartMarks;
  /** Whether any process on this Mac has the conversation (restart-mark.ts conversationRuns). */
  runs?: (sessionId: string, cwd: string) => Promise<"runs" | "no" | { unsure: string }>;
  /** When this Mac started (ms since the epoch). */
  booted?: () => number;
  /** How long nothing may be seen of a conversation before the office takes it that nothing runs it. */
  quietMs?: number;
  /** A session started again at a lower effort than it ran at, since its model may not run at that one: said once (`how`: "at high effort, …"). */
  lowered?: (agent: KnownAgent, how: string) => void;
  /** How long a closed pane may take to be gone from herdr. */
  goneMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Where a session is, as a move reads it: the herdr pane's own record, or the office's. */
interface Place {
  agent: KnownAgent;
  name: string;
  cwd: string;
  sessionId: string;
  model: string | null;
  /** The level it starts again at: the one it ran at, or its model's highest when that was above it (`lowered` says so). */
  effort: string | null;
  lowered: string | null;
}

/** The place with its level as its model may run at it now. */
function placed(at: Omit<Place, "lowered">): Place {
  const { effort, said } = carriedEffort(at.model, at.effort);
  return { ...at, effort, lowered: said };
}

/** What the office started a terminal's session with, and when: its model and effort until its transcript says them. */
export interface StartedWith { model: string; effort: string; at: number }

const SDK = "sdk:";
const BY_HAND = "Claude keeps its conversation: once nothing runs it, `claude --resume` in its checkout picks it up";
/** A pane a stopped office opened longer ago than this may be the founder's by now: it is not closed. */
const PANE_OURS_MS = 10 * 60_000;

/** A restarted session is there and not ready: it asks something in its terminal, or herdr cannot tell what it does. */
class Waiting extends Error {}

/** A start that failed and left something running: nothing else may start on its conversation. */
class Lingers extends Error {}

/** A session's pane now: free, asking (herdr: blocked), there but neither, gone, or not to be told. */
type PaneState = "free" | "asks" | "busy" | "gone" | "unknown";

export class Moves {
  private o: Required<Omit<MoveOptions, "terminal">> & { terminal: MoveTerminal | null };
  private moving = new Set<string>();
  /** The one restart under way: whose it is, its conversation, and its new pane once there is one. */
  private underway: { agentId: string; sessionId: string | null; pane: string | null; mark: RestartMark | null; asks?: TerminalAsks } | null = null;
  /** By conversation: the pane the office last resumed it in, and what with. Gone with this office; the next reply says it anyway. */
  private started = new Map<string, StartedWith & { pane: string }>();
  /** The office is stopping: a restart goes no further, and its mark stays for the next office. */
  private stopped = false;

  constructor(options: MoveOptions) {
    this.o = { changed: () => {}, held: () => new Set(), lowered: () => {}, talk: () => 1, brief: () => null, known: () => null, crewWorktree: () => true, setTalk: () => {}, marks: { read: () => null, write: () => {}, clear: () => {} }, runs: async () => ({ unsure: "this office cannot tell" }), booted: () => 0, quietMs: 10_000, leased: () => false, finishing: () => false, typing: () => false, readsMs: 60_000, steadyMs: 2_000, askedMs: 1_000, tell: () => {}, goneMs: 15_000, pollMs: 250, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), ...options };
  }

  /** Where the founder can move `agent` (its capability): what can be read without the disk. Whether it is free is the move's check. */
  offer(agent: Pick<WorldAgent, "harness" | "role" | "paneId"> & { id?: string }): "office" | "terminal" | null {
    if (agent.harness !== "claude" || !agent.paneId || !this.o.terminal?.available()) return null;
    if (agent.role === "lead" && (!agent.id || this.o.talk(agent.id) !== 2)) return null;
    if (agent.paneId.startsWith(SDK)) return this.o.office.session(agent.paneId)?.sessionId ? "terminal" : null;
    if (!this.o.preview()) return null;
    const live = this.o.terminal.live().find((l) => l.paneId === agent.paneId);
    return live?.name && live.sessionId && live.cwd ? "office" : null;
  }

  async move(agentId: string, to: "office" | "terminal"): Promise<AgentMoved> {
    const agent = this.o.agents().find((a) => a.id === agentId);
    if (!agent) throw new InboxError(404, "no such agent");
    if (this.moving.has(agentId)) throw new InboxError(409, `${agent.name} is being moved already`);
    this.moving.add(agentId);
    try {
      return to === "office" ? await this.toOffice(agent) : await this.toTerminal(agent);
    } finally {
      this.moving.delete(agentId);
      this.o.changed();
    }
  }

  /** The talk version the founder can restart this lead on in its terminal, or null: v2 only with sessions in the office turned on, the way back always. */
  offerRestart(agent: Pick<WorldAgent, "harness" | "role" | "paneId" | "id">): 1 | 2 | null {
    if (agent.harness !== "claude" || agent.role !== "lead" || !agent.paneId || agent.paneId.startsWith(SDK) || !this.o.terminal?.available()) return null;
    const live = this.o.terminal.live().find((l) => l.paneId === agent.paneId);
    if (!live?.name || !live.sessionId || !live.cwd) return null;
    if (this.asking(agent.id)) return null;
    if (this.o.talk(agent.id) === 2) return 1;
    return this.o.preview() ? 2 : null;
  }

  /** The agent being restarted, when `session` is its session, by its conversation or its new pane. */
  restarting(session: SessionInput): string | null {
    const r = this.underway;
    if (!r) return null;
    return (r.sessionId && session.sessionId === r.sessionId) || (r.pane && session.paneId === r.pane) ? r.agentId : null;
  }

  /** What the agent's session stands at in its terminal, while its restart waits for a person to answer there. */
  asking(agentId: string): TerminalAsks | null {
    return this.underway?.agentId === agentId ? this.underway.asks ?? null : null;
  }

  /** What this office resumed the conversation with in that pane, or null when it did not. */
  startedWith(paneId: string, sessionId: string): StartedWith | null {
    const s = this.started.get(sessionId);
    return s?.pane === paneId ? s : null;
  }

  /** Noted as its claude is started there: claude writes that the one before it ended, so the transcript says no effort until its next reply. */
  private startsIn(pane: string, at: Place): void {
    if (at.model && at.effort) this.started.set(at.sessionId, { pane, model: at.model, effort: at.effort, at: Date.now() });
    else this.started.delete(at.sessionId);
  }

  /** Agents whose messages wait: the one being restarted. */
  holding(): ReadonlySet<string> {
    return new Set(this.underway ? [this.underway.agentId] : []);
  }

  /**
   * Restarts a lead in its terminal on another talk version, its conversation, name, checkout, model and effort kept: on 2
   * with the office's tools and v2's brief, on 1 as before. One at a time, on the founder's word. Its messages are held from
   * before the first check until the new session reads the version it was started on, so each is typed once and in that
   * version's form. Everything that can refuse is asked before the pane closes. A session that does not start, or whose
   * tools never answer, is ended and the conversation is resumed on the version it had. One that asks something in its
   * terminal, on either way, is left there: refused with what stands in the pane, and finished once it is answered.
   */
  async restart(agentId: string, talk: 1 | 2): Promise<AgentRestarted> {
    const agent = this.o.agents().find((a) => a.id === agentId);
    if (!agent) throw new InboxError(404, "no such agent");
    if (this.underway?.asks && this.underway.agentId === agentId) throw this.asksRefusal(agent.name, this.underway.asks);
    if (this.underway) throw new InboxError(409, `${this.o.agents().find((a) => a.id === this.underway!.agentId)?.name ?? "a lead"} is being restarted; one at a time`);
    if (this.moving.has(agentId)) throw new InboxError(409, `${agent.name} is being moved already`);
    this.moving.add(agentId);
    this.underway = { agentId, sessionId: null, pane: null, mark: null };
    try {
      return await this.restartOn(agent, talk);
    } finally {
      if (!this.underway?.asks) this.over(agentId);
    }
  }

  /**
   * Starts a session in the office again, on the same conversation, with its name, folder, model and effort kept: it reads its
   * folder's rules as they are now. On the founder's word only, one at a time, and one restart of any kind at a time. Its
   * messages are held from before the first check until it is over. Everything that can refuse, or keep a new session from
   * starting, is asked before the running one ends. One that does not start is started once more on what it had; when that
   * fails too its record is a cut one, so it can be brought back. An office stopped meanwhile leaves the mark for the next.
   */
  async again(agentId: string): Promise<AgentStartedAgain> {
    const agent = this.o.agents().find((a) => a.id === agentId);
    if (!agent) throw new InboxError(404, "no such agent");
    if (this.underway) throw new InboxError(409, `${this.o.agents().find((a) => a.id === this.underway!.agentId)?.name ?? "another agent"} is being restarted; one at a time`);
    if (this.moving.has(agentId)) throw new InboxError(409, `${agent.name} is being moved`);
    this.moving.add(agentId);
    this.underway = { agentId, sessionId: null, pane: null, mark: null };
    try {
      return await this.restartInOffice(agent);
    } finally {
      this.over(agentId);
    }
  }

  private async restartInOffice(agent: WorldAgent): Promise<AgentStartedAgain> {
    const office = this.o.office;
    const handle = agent.paneId;
    if (!handle?.startsWith(SDK)) throw new InboxError(409, `${agent.name} does not run in the office, so the office cannot restart it`);
    this.refuseCommon(agent);
    const held = office.session(handle);
    const record = office.record?.(handle);
    if (!held?.sessionId || !held.name || !record || !office.beforeAgain || !office.canPrompt) throw new InboxError(409, `the office has no conversation of ${agent.name}'s to start again`);
    const { sessionId } = held;
    /** As it runs at this moment, its arguments composed too: a lead whose brief cannot be composed is refused by it. */
    const compose = (who: WorldAgent): Place => {
      const runs = office.session(handle);
      if (runs?.sessionId !== sessionId || !runs.name) throw new InboxError(409, `${who.name}'s session changed while the office looked at it, so it was not restarted: try again`);
      const place = placed({ agent: who, name: runs.name, cwd: runs.cwd, sessionId, ...this.known(who, runs.model ?? who.model?.id, runs.effort, "choose it in its panel, then restart it") });
      this.args(place);
      return place;
    };
    compose(agent);
    if (!(await office.recorded(held.cwd, sessionId))) throw new InboxError(409, `claude has no record of ${agent.name}'s conversation yet, so it could not be resumed`);
    const { work, on } = await office.beforeAgain(handle).catch((err: Error) => { throw new InboxError(409, `${agent.name} was not restarted, since it could not start again now: ${err.message}`); });
    if (!work) throw new InboxError(409, `the office cannot see yet what ${agent.name}'s session runs in the background, which a restart would stop, so it was not restarted. After an office restart that is so until its Claude has listed it: try again in a while`);
    if (work.length) throw new InboxError(409, `${agent.name} still runs something in the background (${work.join(", ")}), which would stop: let it finish first`);
    // Last, and nothing is awaited between these and the session's end.
    const free = await office.canPrompt(handle);
    const now = this.o.agents().find((a) => a.id === agent.id);
    if (!free || !now || now.paneId !== handle || !FREE.has(now.status) || this.o.typing(agent.id)) throw new InboxError(409, `${agent.name} is working; restart it once it is idle`);
    if (this.o.held().has(agent.id)) throw new InboxError(409, `${agent.name} is being switched to another harness`);
    if (this.o.leased(agent.id)) throw new InboxError(409, `${agent.name} holds a capture or landing slot, or waits in line for one; restart it after that`);
    this.refuseFinishing(now);
    // Its model, effort or name may have been changed since the press.
    const at = compose(now);
    this.goOn();
    const talk = this.o.talk(agent.id);
    this.underway!.sessionId = at.sessionId;
    try {
      this.mark({ agentId: agent.id, name: at.name, cwd: at.cwd, sessionId: at.sessionId, model: at.model, effort: at.effort, was: talk, talk, pane: null, at: Date.now(), handle });
    } catch (err) {
      throw new InboxError(502, `${agent.name} was not restarted, since the office could not write down that it was going to (${(err as Error).message}): it runs as before`);
    }
    try {
      await office.closePane(handle);
    } catch (err) {
      this.goOn();
      if (office.session(handle)) throw new InboxError(502, `${agent.name} was not restarted (${(err as Error).message}), so it runs as before`);
    }
    this.goOn();
    if (!(await office.released(handle))) {
      this.goOn();
      office.endedAsCut?.(handle, "its restart ended it, and its claude had not exited");
      throw this.down(agent, "was ended for its restart, but its claude has not exited yet, so nothing was started beside it");
    }
    try {
      await this.startAgain(at, record);
      return { agentId: agent.id };
    } catch (err) {
      this.goOn();
      const why = (err as Error).message;
      if (err instanceof Lingers) throw this.down(agent, `did not start again (${why})`);
      const back = await this.startAgain(at, record, on).then(() => null, (e: Error) => e.message);
      this.goOn();
      // Its record is a cut one whichever start failed, so it can be brought back.
      if (back !== null) office.endedAsCut?.(handle, `did not start again: ${back}`);
      if (back !== null) throw this.down(agent, `did not start again (${why}), nor on what it had (${back})`);
      throw new InboxError(502, `${agent.name} did not start with the rules in its folder (${why}), so it runs again ${on.instructions === undefined ? "as its folder is now" : "with the rules it had"}, in the same conversation`);
    }
  }

  /** Opens and starts the conversation in the office once more, `on` what an earlier session had, else as its folder is. A start that fails leaves its record cut. */
  private async startAgain(at: Place, record: SdkSessionRecord, on?: StartedOn): Promise<void> {
    const office = this.o.office;
    this.goOn();
    const handle = office.open(at.cwd, { ...this.placeOf(at), ...(record.worktree ? { worktree: record.worktree } : {}) });
    try {
      this.mark({ to: handle });
      if (on) office.startOn?.(handle, on);
      await office.startAgent(handle, at.name, "claude", this.args(at));
    } catch (err) {
      this.goOn();
      // One that never came to its start is still `starting` on its record: that ends here.
      await office.closePane(handle).catch(() => {});
      this.goOn();
      const gone = await office.released(handle);
      this.goOn();
      office.leftCut?.(handle, `did not start again: ${(err as Error).message}`, record);
      throw gone ? err : new Lingers(`${(err as Error).message}, and what it started has not exited yet`);
    }
    this.sayLowered(at);
  }

  /** It does not run now, and nothing of it is lost: how it comes back. */
  private down(agent: KnownAgent, what: string): InboxError {
    return new InboxError(502, `${agent.name} ${what}. It does not run now, and what is said to it waits. ${this.wayBack(agent)}`);
  }

  /** How an agent that is down comes back: a crew member by its lead; a lead, or one on no team, by hand. */
  private wayBack(agent: KnownAgent): string {
    return agent.role !== "lead" && agent.teamId ? `Its conversation is kept: its lead brings it back with \`inbox crew revive ${agent.name}\`` : BY_HAND;
  }

  /**
   * At the office's start: a restart in the office the last one was stopped in. The session that was ending may still run, or
   * the new one may; then nothing is started. When the office is sure that neither does, it resumes the conversation, once.
   */
  private async unfinishedInOffice(mark: OfficeMark): Promise<{ agentId: string; title: string; body: string } | null> {
    const office = this.o.office;
    await office.joined?.();
    const running = () => this.o.agents().find((a) => a.id === mark.agentId)?.paneId ?? null;
    if (running() === mark.handle) {
      // It may have been told to end just before the office stopped.
      await this.o.sleep(this.o.quietMs);
      this.goOn();
    }
    const listed = this.o.agents().find((a) => a.id === mark.agentId);
    const kept = listed ? null : this.o.known(mark.agentId);
    const agent: KnownAgent | null = listed ?? (kept ? { ...kept, paneId: null } : null);
    const name = agent?.name ?? mark.name;
    const said = (how: string, body: string) => ({ agentId: mark.agentId, title: `${name} ${how}`, body });
    const cut = `The office stopped while ${name} was being restarted`;
    const now = running();
    if (now === mark.handle) return said("was not restarted", `${cut}. It runs as before: restart it again when it suits.`);
    // Its new session runs: the restart is done.
    if (now) return null;
    const last = mark.to ?? mark.handle;
    const record = office.record?.(last);
    const notRunning = (why: string) => {
      office.endedAsCut?.(last, why);
      return said("is not running", `${cut}, and the office did not start it again: ${why}. ${agent ? this.wayBack(agent) : BY_HAND}.`);
    };
    if (!agent || !record) return notRunning("the office no longer knows it");
    if (mark.tried) return notRunning("the office stopped again while it was starting it");
    // What may still be exiting of either is waited for, and ended by its record.
    for (const handle of new Set([mark.handle, last])) if (!(await office.released(handle))) return notRunning("something of its session still runs");
    this.goOn();
    const heldBack = await office.heldBack?.(record);
    if (heldBack) return notRunning(heldBack);
    if (this.o.terminal?.live().some((l) => l.sessionId === mark.sessionId)) return notRunning("its conversation runs in a terminal");
    const runs = await this.o.runs(mark.sessionId, mark.cwd);
    this.goOn();
    if (runs !== "no") return notRunning(runs === "runs" ? "its conversation runs in a terminal" : `it cannot tell whether a terminal runs its conversation (${runs.unsure})`);
    if (this.o.finishing({ cwd: mark.cwd, teamId: agent.teamId })) return notRunning("its folder or team is being finished");
    try {
      this.mark({ tried: true });
      await this.startAgain(this.placeOfMark(agent, mark), record);
    } catch (err) {
      this.goOn();
      return notRunning((err as Error).message);
    }
    return said("was restarted", `${cut}. The next office finished it: the same conversation, with the rules in its folder.`);
  }

  /** The office stops: from now on nothing more is closed or started for a restart under way. */
  stop(): void {
    this.stopped = true;
  }

  private goOn(): void {
    if (this.stopped) throw new Error("the office is stopping");
  }

  /** A restart is over, however it ended; one the office's own stop cut keeps its mark. */
  private over(agentId: string): void {
    if (this.stopped) return;
    if (this.underway?.mark) this.o.marks.clear();
    this.moving.delete(agentId);
    this.underway = null;
    this.o.changed();
  }

  private mark(more: Partial<OfficeMark>): void {
    const underway = this.underway!;
    underway.mark = { ...underway.mark!, ...more };
    this.o.marks.write(underway.mark);
  }

  /**
   * At the office's start: a restart the last office was stopped in. Its lead's messages wait from this call on. When the
   * office is sure nothing runs the conversation, it resumes the lead as it was before the restart, once; otherwise it
   * starts nothing. Resolves with what the founder is told, or null when there was no such restart.
   */
  async unfinished(): Promise<{ agentId: string; title: string; body: string } | null> {
    const mark = this.o.marks.read();
    if (!mark) return null;
    this.underway = { agentId: mark.agentId, sessionId: mark.sessionId, pane: mark.pane, mark };
    this.moving.add(mark.agentId);
    try {
      if (inOffice(mark)) return await this.unfinishedInOffice(mark);
      const listed = this.o.agents().find((a) => a.id === mark.agentId);
      const kept = listed ? null : this.o.known(mark.agentId);
      const agent: KnownAgent | null = listed ?? (kept ? { ...kept, paneId: null } : null);
      const name = agent?.name ?? mark.name;
      const said = (how: string, body: string) => ({ agentId: mark.agentId, title: `${name} ${how}`, body });
      const byHand = "The office started nothing. Claude keeps the conversation: once nothing runs it, `claude --resume` in its checkout picks it up.";
      const cut = `The office stopped while ${name} was being restarted`;
      const state = agent ? await this.whereNow(mark) : { unsure: "the office no longer knows it" };
      if (state === "runs" && mark.pane && mark.on) {
        const at = this.placeOfMark(agent!, mark);
        try {
          await this.ready(at, mark.pane, mark.on, null);
        } catch (err) {
          if (err instanceof Waiting) {
            const asks = await this.waitsAt(at, mark.on);
            return said("waits in its terminal", `${cut}, and since then its session is not ready. ${this.standsThere(asks)}`);
          }
          // It is free, but its tools say nothing: left as it is, as below.
        }
      }
      if (state === "runs") return said("runs after a cut restart", `${cut}. Its conversation runs, so nothing was started. Its panel shows which talk version it reads now.`);
      if (state !== "no") return said("may not be running", `${cut}, and the office is not sure that nothing runs its conversation: ${state.unsure}. ${byHand}`);
      if (mark.tried) return said("is not running", `${cut}, and again while it was being resumed. ${byHand}`);
      const at = this.placeOfMark(agent!, mark);
      try {
        this.goOn();
        this.mark({ tried: true });
        await this.endRestarted(name);
        await this.startOn(at, mark.was);
      } catch (err) {
        if (err instanceof Waiting) {
          const asks = await this.waitsAt(at, mark.was);
          return said("waits in its terminal", `${cut}. The office resumed it as it was before, and its session is not ready. ${this.standsThere(asks)}`);
        }
        return said("is not running", `${cut}, and it could not be resumed (${(err as Error).message}). Claude keeps the conversation: once nothing runs it, \`claude --resume\` in its checkout picks it up.`);
      }
      this.sayLowered(at);
      return said("runs again as before", `${cut}. The office resumed it in its terminal, in the same conversation and as it was before, so it was not restarted: ask again when it suits.`);
    } finally {
      if (!this.underway?.asks) this.over(mark.agentId);
    }
  }

  private placeOfMark(agent: KnownAgent, mark: RestartMark): Place {
    return placed({ agent, name: mark.name, cwd: mark.cwd, sessionId: mark.sessionId, model: mark.model, effort: mark.effort });
  }

  /** Whether a marked conversation runs somewhere now: sure only once nothing has been seen of it for a while. */
  private async whereNow(mark: RestartMark): Promise<"runs" | "no" | { unsure: string }> {
    // After a restart of the Mac, herdr brings its own sessions back, in its own time.
    if (this.o.booted() > mark.at) return { unsure: "the Mac has restarted since, and herdr may bring it back itself" };
    const terminal = this.o.terminal;
    for (const end = Date.now() + this.o.goneMs; !terminal?.available(); await this.o.sleep(this.o.pollMs)) {
      if (!terminal || Date.now() > end) return { unsure: "herdr is not answering" };
    }
    const look = async (): Promise<"runs" | "no" | { unsure: string }> => {
      try { await terminal!.refresh?.(); } catch { return { unsure: "herdr is not answering" }; }
      if (!terminal!.available()) return { unsure: "herdr is not answering" };
      if (terminal!.live().some((l) => l.sessionId === mark.sessionId)) return "runs";
      return this.o.runs(mark.sessionId, mark.cwd);
    };
    // Twice: herdr may still be closing the old pane, or starting claude in the new one.
    const first = await look();
    await this.o.sleep(this.o.quietMs);
    const then = await look();
    if (then !== "no") return then;
    if (first !== "no") {
      await this.o.sleep(this.o.quietMs);
      const last = await look();
      if (last !== "no") return last;
    }
    if (mark.pane && Date.now() - mark.at > PANE_OURS_MS) return { unsure: "the terminal it was to run in has been open for a while, and someone may be using it" };
    return "no";
  }

  private async restartOn(agent: WorldAgent, talk: 1 | 2): Promise<AgentRestarted> {
    const was = this.o.talk(agent.id);
    const terminal = this.o.terminal;
    if (agent.harness !== "claude" || agent.role !== "lead") throw new InboxError(409, `${agent.name} is not a lead on Claude; only such a lead is restarted on another talk version`);
    if (agent.paneId?.startsWith(SDK)) throw new InboxError(409, `${agent.name} runs in the office, where a lead talks only through the office's tools: move it to its terminal first`);
    if (was === talk) throw new InboxError(409, `${agent.name} ${talk === 2 ? "has the office's tools already" : "runs without the office's tools already"}`);
    if (talk === 2 && !this.o.preview()) throw new InboxError(409, "Claude sessions in the office are off: turn them on in Settings first");
    if (!agent.paneId) throw new InboxError(409, `${agent.name} is not running`);
    this.refuseBusy(agent);
    if (!terminal?.available() || !terminal.canPrompt || !terminal.workIn) throw new InboxError(409, "herdr is not running, so the office cannot reach its terminal");
    const pane = agent.paneId;
    const live = terminal.live().find((l) => l.paneId === pane);
    if (!live?.name || !live.sessionId || !live.cwd) throw new InboxError(409, `${agent.name} was not started by name in herdr, so the office cannot carry its session over`);
    if (!agent.model?.id || !agent.effort?.current) throw new InboxError(409, `the office does not know which ${agent.model?.id ? "effort" : "model"} ${agent.name} runs at, so it could not start it again the same`);
    const at = placed({ agent, name: live.name, cwd: live.cwd, sessionId: live.sessionId, model: agent.model.id, effort: agent.effort.current });
    this.underway!.sessionId = at.sessionId;
    // Both briefs: the one it goes to, and the one it comes back on when that fails.
    this.args(at, talk);
    this.args(at, was);
    if (!(await this.o.office.recorded(at.cwd, at.sessionId))) throw new InboxError(409, `claude has no record of ${agent.name}'s conversation yet, so it could not be resumed`);
    const work = await terminal.workIn(pane).catch(() => null);
    if (!work) throw new InboxError(409, `the office cannot see what ${agent.name}'s session runs in the background, so it was not restarted`);
    if (work.length) throw new InboxError(409, `${agent.name}'s session still runs ${work.join(", ")}, which would stop with its pane: let it finish or stop it first`);
    // Last, and nothing is awaited between these and the pane's close: a message typed a moment ago shows here.
    const free = await terminal.canPrompt(pane);
    if (!free || this.o.typing(agent.id)) throw new InboxError(409, `${agent.name} is working; restart it once it is idle`);
    if (this.o.held().has(agent.id)) throw new InboxError(409, `${agent.name} is being switched to another harness`);
    this.goOn();
    this.mark({ agentId: agent.id, name: at.name, cwd: at.cwd, sessionId: at.sessionId, model: at.model, effort: at.effort, was, talk, pane: null, at: Date.now() });
    await this.closeTerminal(pane, agent.name);
    try {
      await this.startOn(at, talk);
    } catch (err) {
      if (err instanceof Waiting) throw this.asksRefusal(agent.name, await this.waitsAt(at, talk));
      const why = (err as Error).message;
      const failed = await this.endRestarted(agent.name).then(() => this.startOn(at, was)).then(() => null, (e: Error) => e);
      if (failed instanceof Waiting) throw this.asksRefusal(agent.name, await this.waitsAt(at, was), `was not restarted (${why}), and the office resumed it as it was before. It `);
      const back = failed?.message ?? null;
      if (back === null) throw new InboxError(502, `${agent.name} was not restarted (${why}), so it runs in its terminal as before, in the same conversation`);
      throw this.stranded(agent, `was not restarted (${why}), nor as it was (${back})`);
    }
    this.sayLowered(at);
    return { agentId: agent.id, talk };
  }

  /**
   * Starts the conversation in a new pane on `talk`. The record says v1 until the session says otherwise, which its tools do
   * when claude first lists them: until then it is not known to have any.
   */
  private async startOn(at: Place, talk: 1 | 2): Promise<void> {
    const terminal = this.o.terminal!;
    this.goOn();
    this.o.setTalk(at.agent.id, 1);
    const pane = await terminal.openPane(at.cwd, null, at.agent.name);
    this.underway!.pane = pane;
    this.mark({ pane, on: talk });
    this.goOn();
    this.startsIn(pane, at);
    const failed = await terminal.startAgent(pane, at.name, "claude", [...this.args(at, talk), ...resumeFlags(at.sessionId)]).then(() => null, (err: Error) => err);
    await this.ready(at, pane, talk, failed);
  }

  /** The pane as herdr shows it now. Told by its state, never by the words that stand there: those change with claude. */
  private async paneState(pane: string): Promise<PaneState> {
    const terminal = this.o.terminal!;
    try { await terminal.refresh?.(); } catch { return "unknown"; }
    if (!terminal.available()) return "unknown";
    const live = terminal.live().find((l) => l.paneId === pane);
    if (live) return FREE.has(live.status) ? "free" : live.status === "blocked" ? "asks" : "busy";
    // Not shown as an agent, but its claude may be in front there all the same.
    return (await terminal.workIn?.(pane).catch(() => null)) ? "busy" : "gone";
  }

  /**
   * Waits until a started session is ready: free for a while, and on 2 with its tools joined. Throws `Waiting` when it asks
   * something, or is still there and not free at the end; any other failure means that it may be ended.
   */
  private async ready(at: Place, pane: string, talk: 1 | 2, failed: Error | null): Promise<void> {
    let free: number | null = null;
    let asked = 0;
    for (const end = Date.now() + this.o.readsMs; ; await this.o.sleep(this.o.pollMs)) {
      this.goOn();
      const state = await this.paneState(pane);
      this.goOn();
      const joined = talk === 1 || this.o.talk(at.agent.id) === 2;
      free = state === "free" ? free ?? Date.now() : null;
      // Twice in a row, so a passing look at a screen being drawn is not taken for a question.
      asked = state === "asks" ? asked + 1 : 0;
      if (asked > 1) throw new Waiting();
      if (free !== null && joined && Date.now() - free >= this.o.steadyMs) return;
      if (state === "gone" && failed) throw failed;
      if (Date.now() <= end || (free !== null && joined)) continue;
      if (state === "free") throw new Error(`the office's tools did not answer within ${Math.round(this.o.readsMs / 1000)} s`);
      if (state === "gone") throw new Error("herdr does not show it running");
      throw new Waiting();
    }
  }

  /** From here the restart waits for a person: says what stands in the pane, and looks on until it is over. */
  private async waitsAt(at: Place, talk: 1 | 2): Promise<TerminalAsks> {
    const asks = await this.standing(this.underway!.pane!);
    this.underway!.asks = asks;
    this.o.changed();
    void this.follow(at, talk).catch((err: Error) => this.ended(at, "may not be running", `Its restart waited at a question in its terminal, and then failed: ${err.message}. Look at its terminal.`));
    return asks;
  }

  private async standing(pane: string): Promise<TerminalAsks> {
    return { pane, lines: (await this.o.terminal!.screen?.(pane).catch(() => [])) ?? [] };
  }

  private standsThere(asks: TerminalAsks): string {
    return [
      `It seems to ask something in its terminal (herdr pane ${asks.pane}), which the office never answers for you.`,
      asks.lines.length ? `There it says:\n${asks.lines.join("\n")}\nThat` : "What it says could not be read. It",
      "has to be answered there, and then the restart finishes by itself. What is said to it waits until then, and nothing else was started on its conversation.",
    ].join(" ");
  }

  private asksRefusal(name: string, asks: TerminalAsks, before = ""): InboxError {
    return new InboxError(409, `${name} ${before}is not ready yet. ${this.standsThere(asks)}`, "terminal_asks");
  }

  /** A restart that waited is over: the mark goes, what waited is typed, and the founder is told how it ended. */
  private ended(at: Place, how: string, body: string): void {
    if (this.stopped) return;
    this.over(at.agent.id);
    this.o.tell({ agentId: at.agent.id, title: `${at.agent.name} ${how}`, body });
  }

  /**
   * Looks on while a restarted session waits at a question, for as long as that takes. Once it is free it is taken as any
   * started session is; one whose tools then stay silent goes back to the version it had, unless someone uses it or it is on
   * that version already. One that is gone was closed there by a person, so it is not started again.
   */
  private async follow(at: Place, talk: 1 | 2): Promise<void> {
    const terminal = this.o.terminal!;
    let gone = 0;
    for (;;) {
      await this.o.sleep(this.o.askedMs);
      if (this.stopped) return;
      const underway = this.underway!;
      const pane = underway.pane!;
      const state = await this.paneState(pane);
      if (this.stopped) return;
      gone = state === "gone" ? gone + 1 : 0;
      if (gone > 2) return this.ended(at, "is not running", "Its session was closed at the question in its terminal, so its restart ended there. The office started nothing. Claude keeps the conversation: `claude --resume` in its checkout picks it up.");
      if (state === "asks" || state === "busy") {
        const asks = await this.standing(pane);
        if (JSON.stringify(asks) !== JSON.stringify(underway.asks)) { underway.asks = asks; this.o.changed(); }
      }
      if (state !== "free") continue;
      try {
        await this.ready(at, pane, talk, null);
      } catch (err) {
        if (this.stopped) return;
        if (err instanceof Waiting) continue;
        const was = underway.mark!.was;
        // Its own pane, but someone may be typing there now, or it may work: then it is looked at again.
        const work = await terminal.workIn?.(pane).catch(() => null);
        if (!work || work.length || !(await terminal.canPrompt?.(pane))) continue;
        if (talk === was) return this.ended(at, "runs, but its tools are silent", `The question was answered and it runs in its terminal, but ${(err as Error).message}. Restart it without them if it stays so.`);
        const back = await this.endRestarted(at.agent.name).then(() => this.startOn(at, was)).then(() => null, (e: Error) => e);
        if (this.stopped) return;
        if (back instanceof Waiting) { talk = was; underway.asks = await this.standing(underway.pane!); this.o.changed(); continue; }
        if (back) return this.ended(at, "is not running", `The question was answered, but ${(err as Error).message}, and it could not be resumed as it was (${back.message}). Claude keeps the conversation: once nothing runs it, \`claude --resume\` in its checkout picks it up.`);
        return this.ended(at, "runs again as before", `The question was answered, but ${(err as Error).message}. So the office resumed it in its terminal as it was before, in the same conversation.`);
      }
      this.sayLowered(at);
      return this.ended(at, talk === 2 ? "runs with the office's tools" : "runs without the office's tools", "The question in its terminal was answered, and its restart is done: the same conversation, and what was said to it meanwhile is on its way.");
    }
  }

  /** Ends what a failed restart started, so nothing holds the conversation when it is resumed. */
  private async endRestarted(name: string): Promise<void> {
    const pane = this.underway!.pane;
    this.goOn();
    this.underway!.pane = null;
    if (pane) await this.closeTerminal(pane, name);
  }

  private refuseFinishing(agent: WorldAgent): void {
    if (this.o.finishing(agent)) throw new InboxError(409, `${agent.name}'s folder or team is being finished, which ends its session`);
  }

  private refuseBusy(agent: WorldAgent): void {
    this.refuseFinishing(agent);
    if (this.o.held().has(agent.id)) throw new InboxError(409, `${agent.name} is being switched to another harness; move it once that is done`);
    if (!FREE.has(agent.status)) throw new InboxError(409, `${agent.name} is ${agent.status === "blocked" ? "waiting on you" : "working"}; move it once it is idle`);
  }

  private refuseCommon(agent: WorldAgent): void {
    if (agent.harness !== "claude") throw new InboxError(409, `${agent.name} runs ${agent.harness}; only a Claude session moves between its terminal and the office, for now`);
    if (agent.role === "lead" && this.o.talk(agent.id) !== 2) throw new InboxError(409, `${agent.name} is a lead on today's talk; a lead moves only on talk v2, since in the office it talks only through the office's tools`);
    if (!agent.paneId) throw new InboxError(409, `${agent.name} is not running`);
    this.refuseBusy(agent);
  }

  /** Never started on a guess: without `--effort` claude takes the person's own default, which may be above what the founder allows. */
  private known(agent: WorldAgent, model: string | null | undefined, effort: string | null | undefined, how: string): { model: string; effort: string } {
    if (model && effort && EFFORTS.has(effort)) return { model, effort };
    throw new InboxError(409, `the office does not know which ${model ? "effort" : "model"} ${agent.name} runs at, so it could not start it again the same: ${how}`);
  }

  private async toOffice(agent: WorldAgent): Promise<AgentMoved> {
    if (!this.o.preview()) throw new InboxError(409, "Claude sessions in the office are off: turn them on in Settings first");
    this.refuseCommon(agent);
    const terminal = this.o.terminal;
    const pane = agent.paneId!;
    if (pane.startsWith(SDK)) throw new InboxError(409, `${agent.name} runs in the office already`);
    if (!terminal?.available()) throw new InboxError(409, "herdr is not running, so the office cannot reach its terminal");
    const live = terminal.live().find((l) => l.paneId === pane);
    if (!live?.name || !live.sessionId || !live.cwd) throw new InboxError(409, `${agent.name} was not started by name in herdr, so the office cannot carry its session over`);
    if (!(await this.o.office.recorded(live.cwd, live.sessionId))) throw new InboxError(409, `claude has no record of ${agent.name}'s conversation yet, so the office cannot resume it`);
    const at = placed({ agent, name: live.name, cwd: live.cwd, sessionId: live.sessionId, ...this.known(agent, agent.model?.id, agent.effort?.current, "its next reply says it, unless its model has no effort levels") });
    const args = this.args(at);

    // The office's record of the conversation is written before its terminal lets it go.
    const handle = this.o.office.open(at.cwd, this.placeOf(at));
    try {
      await this.closeTerminal(pane, agent.name);
    } catch (err) {
      await this.o.office.closePane(handle).catch(() => {});
      throw err;
    }
    try {
      await this.o.office.startAgent(handle, at.name, "claude", args);
      this.sayLowered(at);
      return { agentId: agent.id, runs: "office" };
    } catch (err) {
      const why = (err as Error).message;
      if (!(await this.o.office.released(handle))) throw this.stranded(agent, `did not start in the office (${why}), and what it started there has not exited yet`);
      const back = await this.startTerminal(at).then(() => null, (e: Error) => e.message);
      if (back === null) throw new InboxError(502, `${agent.name} did not start in the office (${why}), so it runs in its terminal again, in the same conversation`);
      throw this.stranded(agent, `did not start in the office (${why}), nor again in a terminal (${back})`);
    }
  }

  private async toTerminal(agent: WorldAgent): Promise<AgentMoved> {
    this.refuseCommon(agent);
    const terminal = this.o.terminal;
    const handle = agent.paneId!;
    if (!handle.startsWith(SDK)) throw new InboxError(409, `${agent.name} runs in its terminal already`);
    if (!terminal?.available()) throw new InboxError(409, "herdr is not running, so there is no terminal to move to");
    const held = this.o.office.session(handle);
    if (!held?.sessionId || !held.name) throw new InboxError(409, `the office has no conversation of ${agent.name}'s to carry over`);
    const at = placed({ agent, name: held.name, cwd: held.cwd, sessionId: held.sessionId, ...this.known(agent, held.model ?? agent.model?.id, held.effort, "choose it in its panel, then move it") });
    this.args(at); // a lead whose brief cannot be composed is refused here, before its session ends
    // Its running calls finish and its claude exits; only then may a terminal resume the conversation.
    await this.o.office.closePane(handle);
    if (!(await this.o.office.released(handle))) throw this.stranded(agent, "was ended in the office, but its claude there has not exited yet");
    try {
      await this.startTerminal(at);
      return { agentId: agent.id, runs: "terminal" };
    } catch (err) {
      const why = (err as Error).message;
      const back = await this.startOffice(at).then(() => null, (e: Error) => e.message);
      if (back === null) throw new InboxError(502, `${agent.name} did not start in a terminal (${why}), so it runs in the office again, in the same conversation`);
      throw this.stranded(agent, `did not start in a terminal (${why}), nor again in the office (${back})`);
    }
  }

  /**
   * A session a reboot or a logout cut, started again in the office on its conversation, as it ran: the same agent, name,
   * checkout, seat, model and effort, its start composed now as a move's is (a Claude lead's brief, a Claude crew member's
   * talk; Pi's model and level with its talk). Refused, saying why, when the office no longer knows its agent, its agent
   * runs somewhere already or is being switched, its harness has no record of the conversation, its crew worktree is gone or
   * no longer its team's, someone else works in it, or the conversation runs or went on anywhere else. `byHand`: its lead
   * asks (`crew revive`), maybe long after the cut, so whether a terminal has the
   * conversation must be known, from herdr or else from the Mac's processes (`runs`); at login herdr may not be up yet, and
   * nothing has had the time. A start that fails leaves its record cut, for its lead. Returns the new session's handle.
   */
  async resumeCut(record: SdkSessionRecord, how: { byHand?: boolean } = {}): Promise<string> {
    const listed = record.agentId ? this.o.agents().find((a) => a.id === record.agentId) : undefined;
    const kept = record.agentId && !listed ? this.o.known(record.agentId) : null;
    const agent: KnownAgent | undefined = listed ?? (kept ? { ...kept, paneId: null } : undefined);
    const name = record.name ?? agent?.name ?? "it";
    if (!agent) throw new InboxError(409, `the office no longer knows ${name} as an agent`);
    if (!record.sessionId || !record.name) throw new InboxError(409, `the office kept no conversation of ${agent.name}'s to start again`);
    if (record.harness !== "claude" && record.harness !== "pi") throw new InboxError(409, `${agent.name} runs ${record.harness}, which the office does not run`);
    if (this.moving.has(agent.id)) throw new InboxError(409, `${agent.name} is being moved`);
    if (this.o.held().has(agent.id)) throw new InboxError(409, `${agent.name} is being switched to another harness`);
    if (agent.paneId) throw new InboxError(409, `${agent.name} runs already (${agent.paneId.startsWith(SDK) ? "in the office" : "in a terminal"})`);
    if (kept && !kept.teamId) throw new InboxError(409, `${agent.name} is on no team any more`);
    if (record.worktree) {
      if (!agent.teamId || !this.o.crewWorktree(agent.teamId, record.worktree)) throw new InboxError(409, `its worktree ${basename(record.worktree)} is gone or no longer its team's`);
      const other = this.o.agents().find((a) => a.id !== agent.id && a.status !== "offline" && within(a.cwd, record.worktree!));
      if (other) throw new InboxError(409, `${other.name} works in its worktree ${basename(record.worktree)} now`);
    }
    if (how.byHand && !this.o.terminal?.available()) {
      // herdr cannot say, so the Mac's own processes are asked. That tells a Claude conversation only.
      const runs = record.harness === "claude" ? await this.o.runs(record.sessionId, record.cwd) : { unsure: "only Claude's conversations can be found among the Mac's processes" };
      if (runs === "runs") throw new InboxError(409, `${agent.name}'s conversation runs in a terminal`);
      if (runs !== "no") throw new InboxError(409, `herdr is not answering, and the office cannot tell whether a terminal runs ${agent.name}'s conversation (${runs.unsure}): nothing was started`);
    }
    if (this.o.terminal?.live().some((l) => l.sessionId === record.sessionId)) throw new InboxError(409, `${agent.name}'s conversation runs in a terminal`);
    const at = placed({ agent, name: record.name, cwd: record.cwd, sessionId: record.sessionId, model: record.model, effort: record.effort });
    const args = record.harness === "pi"
      ? [...(at.model ? ["--model", at.effort ? `${at.model}:${at.effort}` : at.model] : []), ...talkFlags("pi", this.o.talk(agent.id))]
      : this.args(at);
    this.moving.add(agent.id);
    try {
      if (record.harness === "claude" && !(await this.o.office.recorded(record.cwd, record.sessionId))) throw new InboxError(409, `claude has no record of ${agent.name}'s conversation`);
      const heldBack = await this.o.office.heldBack?.(record);
      if (heldBack) throw new InboxError(409, heldBack);
      const cutTry: CutTry = how.byHand ? "done" : "open";
      const handle = this.o.office.open(at.cwd, {
        ...this.placeOf(at), ...(record.worktree ? { worktree: record.worktree } : {}), ...(record.harness === "pi" ? { harness: "pi" as const } : {}),
        ...(this.o.office.leftCut ? { cutTry } : {}),
      });
      try {
        await this.o.office.startAgent(handle, at.name, record.harness, args);
      } catch (err) {
        await this.o.office.closePane(handle).catch(() => {});
        this.o.office.leftCut?.(handle, `did not start again: ${(err as Error).message}`, record);
        throw err;
      }
      this.sayLowered(at);
      return handle;
    } finally {
      this.moving.delete(agent.id);
      this.o.changed();
    }
  }

  /** A cut session by its handle, started again because its agent's lead asked (teams.ts reviveCrew). */
  async bringBack(handle: string): Promise<string> {
    const record = this.o.office.cutRecord?.(handle);
    if (!record) throw new InboxError(409, "its session is no longer cut");
    return this.resumeCut(record, { byHand: true });
  }

  /** Neither place runs it now; claude keeps the conversation, so it can be picked up by hand. */
  private stranded(agent: WorldAgent, what: string): InboxError {
    return new InboxError(502, `${agent.name} ${what}. ${BY_HAND}`);
  }

  /** Closes the pane and waits until herdr no longer shows it, so its claude has exited before the conversation is resumed. */
  private async closeTerminal(pane: string, name: string): Promise<void> {
    const terminal = this.o.terminal!;
    const shown = () => terminal.live().some((l) => l.paneId === pane);
    try {
      await terminal.closePane(pane);
    } catch (err) {
      await terminal.refresh?.().catch(() => {});
      if (shown()) throw new InboxError(502, `herdr would not close ${name}'s pane (${(err as Error).message}); it stays in its terminal`);
    }
    for (const end = Date.now() + this.o.goneMs; ; await this.o.sleep(this.o.pollMs)) {
      await terminal.refresh?.().catch(() => {});
      if (!shown()) return;
      if (Date.now() > end) throw new InboxError(502, `${name}'s pane was still there ${Math.round(this.o.goneMs / 1000)} s after herdr closed it, so it was not moved`);
    }
  }

  /**
   * `claude --resume <id>` in a pane of its own in the checkout, under its name: herdr knows it as the same agent again. Its
   * prompt is the one composed now (`resumeFlags`: claude would otherwise replay the one the conversation first ran with).
   */
  private async startTerminal(at: Place): Promise<void> {
    const terminal = this.o.terminal!;
    const pane = await terminal.openPane(at.cwd, null, at.agent.name);
    this.startsIn(pane, at);
    await terminal.startAgent(pane, at.name, "claude", [...this.args(at), ...resumeFlags(at.sessionId)]);
    this.sayLowered(at);
  }

  /** Where the office's session of it opens: on its conversation, as its agent, in its seat. */
  private placeOf(at: Place): SessionPlace {
    return { sessionId: at.sessionId, agentId: at.agent.id, teamId: at.agent.teamId, ...(at.agent.role === "lead" ? { seat: "lead" as const } : {}) };
  }

  private async startOffice(at: Place): Promise<void> {
    const handle = this.o.office.open(at.cwd, this.placeOf(at));
    await this.o.office.startAgent(handle, at.name, "claude", this.args(at));
    this.sayLowered(at);
  }

  private sayLowered(at: Place): void {
    if (at.lowered) this.o.lowered(at.agent, at.lowered);
  }

  /**
   * Model and effort as it last ran (no higher than the model may run at now), then the settings a session started without a brief gets (briefs.ts hookSettings: the
   * office's hook and status line, and the office-tag rules as its appended prompt). The office takes the prompt and leaves
   * the settings, which only a terminal's claude reads. A session on talk v2 gets the office's tools instead of the tag
   * rules (talkflags.ts), whose instructions say v2's rules, in the office and in a terminal alike. A lead gets
   * its brief as composed now, as a lead's start does (briefFlags): its seat's prompt in the office, its rule in a terminal.
   * A lead whose brief the office cannot compose is not moved.
   */
  private args(at: Place, talk = this.o.talk(at.agent.id)): string[] {
    const model = [...(at.model ? ["--model", at.model] : []), ...(at.effort && EFFORTS.has(at.effort) ? ["--effort", at.effort] : [])];
    if (at.agent.role === "lead") {
      const brief = this.o.brief(at.agent.id, at.cwd, talk);
      if (!brief) throw new InboxError(409, `the office cannot compose ${at.agent.name}'s lead brief (it leads no team it knows), so it was not moved`);
      return [...model, ...briefFlags("claude", at.cwd, brief, talk)];
    }
    return [...model, ...hookSettings(at.cwd, talk === 2 ? "" : undefined), ...talkFlags("claude", talk)];
  }
}
