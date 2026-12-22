// Moving an agent's session between its terminal (a herdr pane) and the office (an SDK session), the same conversation going
// on: claude resumes it by its session id, in the same checkout, under the same name, so the office knows it as the same
// agent (identity.ts) and nothing is handed over. Two processes must never share a session id, so the old one ends first.
// If the new one does not start, the session is resumed where it was (`claude --resume` in a pane, or the office again), so a
// failed move leaves the agent running as it was. A move goes ahead only while the agent is free, and into the office only
// with the preview on (sdk/preview.ts). A lead moves only on talk v2: in the office it runs in its seat (seats.ts), which
// talks only through the office's tools and takes its prompt from the lead's brief, so its brief goes with it both ways.
// The same composition starts again in the office a session a reboot cut (`resumeCut`, for login-resume.ts).

import { basename } from "node:path";
import type { AgentMoved, Harness, WorldAgent } from "../../shared/types.ts";
import type { LiveAgent, SessionPlace } from "../agent-source.ts";
import { briefFlags, hookSettings, resumeFlags } from "../briefs.ts";
import { carriedEffort } from "../crewtree.ts";
import { InboxError } from "../errors.ts";
import { within } from "../teamstore.ts";
import { talkFlags } from "../talkflags.ts";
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
}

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
  brief?: (agentId: string, cwd: string) => string | null;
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

const SDK = "sdk:";

export class Moves {
  private o: Required<Omit<MoveOptions, "terminal">> & { terminal: MoveTerminal | null };
  private moving = new Set<string>();

  constructor(options: MoveOptions) {
    this.o = { changed: () => {}, held: () => new Set(), lowered: () => {}, talk: () => 1, brief: () => null, known: () => null, crewWorktree: () => true, goneMs: 15_000, pollMs: 250, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), ...options };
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

  private refuseCommon(agent: WorldAgent): void {
    if (agent.harness !== "claude") throw new InboxError(409, `${agent.name} runs ${agent.harness}; only a Claude session moves between its terminal and the office, for now`);
    if (agent.role === "lead" && this.o.talk(agent.id) !== 2) throw new InboxError(409, `${agent.name} is a lead on today's talk; a lead moves only on talk v2, since in the office it talks only through the office's tools`);
    if (!agent.paneId) throw new InboxError(409, `${agent.name} is not running`);
    if (this.o.held().has(agent.id)) throw new InboxError(409, `${agent.name} is being switched to another harness; move it once that is done`);
    if (!FREE.has(agent.status)) throw new InboxError(409, `${agent.name} is ${agent.status === "blocked" ? "waiting on you" : "working"}; move it once it is idle`);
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
    const at = placed({ agent, name: live.name, cwd: live.cwd, sessionId: live.sessionId, model: agent.model?.id ?? null, effort: agent.effort?.current ?? null });
    if (!(await this.o.office.recorded(at.cwd, at.sessionId))) throw new InboxError(409, `claude has no record of ${agent.name}'s conversation yet, so the office cannot resume it`);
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
    const at = placed({ agent, name: held.name, cwd: held.cwd, sessionId: held.sessionId, model: held.model, effort: held.effort });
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
   * asks (`crew revive`), maybe long after the cut, so herdr must answer whether a terminal has the conversation; at login
   * herdr may not be up yet, and nothing has had the time. A start that fails leaves its record cut, for its lead. Returns
   * the new session's handle.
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
    if (how.byHand && !this.o.terminal?.available()) throw new InboxError(409, "herdr is not answering, so the office cannot tell whether a terminal runs its conversation: nothing was started");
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
    return new InboxError(502, `${agent.name} ${what}. Claude keeps its conversation: once nothing runs it, \`claude --resume\` in its checkout picks it up`);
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
   * rules (talkflags.ts), whose instructions say v2's rules, in the office and in a terminal alike. A lead (only on v2) gets
   * its brief as composed now, as a lead's start does (briefFlags): its seat's prompt in the office, its rule in a terminal.
   * A lead whose brief the office cannot compose is not moved.
   */
  private args(at: Place): string[] {
    const talk = this.o.talk(at.agent.id);
    const model = [...(at.model ? ["--model", at.model] : []), ...(at.effort && EFFORTS.has(at.effort) ? ["--effort", at.effort] : [])];
    if (at.agent.role === "lead") {
      const brief = this.o.brief(at.agent.id, at.cwd);
      if (!brief) throw new InboxError(409, `the office cannot compose ${at.agent.name}'s lead brief (it leads no team it knows), so it was not moved`);
      return [...model, ...briefFlags("claude", at.cwd, brief, 2)];
    }
    return [...model, ...hookSettings(at.cwd, talk === 2 ? "" : undefined), ...talkFlags("claude", talk)];
  }
}
