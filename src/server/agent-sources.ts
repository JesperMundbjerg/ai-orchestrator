// The office's agent sources as one (agent-source.ts): herdr's panes and the office's own SDK sessions. A handle says
// whose it is (`sdk:<record id>` is an SDK session's, anything else a herdr pane), so each call goes to the backend that
// holds the agent; `live` is both. What only herdr has (panes, workspaces, worktrees, notifications) stays herdr's.
//
// `available` stays herdr's. It answers "can the office tell an agent that is gone from one it cannot see", and while herdr
// is not answering it cannot, for herdr's agents: nothing may be failed as gone or let go then, whatever the SDK sessions do.

import type { Said } from "../shared/envelope.ts";
import type { ConversationEntry, Harness, SessionInput } from "../shared/types.ts";
import type { AgentSource, CutSession, LiveAgent, SessionPlace } from "./agent-source.ts";
import type { PaneInfo, WorkspaceInfo } from "./finish-cleanup.ts";
import type { PresenceSource } from "./inbox.ts";
import { traceNone, type Program } from "./programs.ts";
import type { KnownProgram, LeftoverSession } from "./sdk/sdk-source.ts";
import type { Taken } from "./sdk/taken.ts";

/** What the composite needs of the SDK backend (sdk/sdk-source.ts SdkSource). */
export interface SessionSource {
  live(): LiveAgent[];
  canPrompt(handle: string): Promise<boolean>;
  prompt(handle: string, text: string, said?: Said, uuid?: string): Promise<void>;
  canSteer?(handle: string): boolean;
  limited?(handle: string): boolean;
  steer?(handle: string, text: string, said: Said, uuid: string): boolean;
  taken?(handle: string, uuid: string): Promise<Taken | null>;
  startAgent(handle: string, name: string, harness: Harness, args: string[]): Promise<void>;
  closePane(handle: string): Promise<void>;
  rename(handle: string, name: string): Promise<void>;
  inOffice(handle: string): boolean;
  conversation(handle: string): { entries: ConversationEntry[]; earlier: boolean };
  interrupt(handle: string): Promise<void>;
  open(cwd: string, place?: SessionPlace): string;
  claudeProjects(cwd: string): Promise<string>;
  harnessSession(handle: string): { sessionId: string; transcript: string | null } | null;
  handleOf(harness: string, sessionId: string): string | null;
  effort?(handle: string): { current: string | null; levels: string[] } | null;
  setEffort?(handle: string, level: string): Promise<void>;
  model?(handle: string): { current: string | null; runs: string | null } | null;
  setModel?(handle: string, model: string): Promise<void>;
  keepEffort?(handle: string, level: string): void;
  releaseIn?(folder: string, why: string): Promise<{ released: LeftoverSession[]; left: LeftoverSession[] }>;
  ownProcesses?(folder: string): number[];
  programsOf?(programs: Program[]): Promise<KnownProgram[]>;
  endedAsCut?(handle: string, why: string): boolean;
  knownAs?(handle: string, agentId: string): void;
  cutSessions?(): CutSession[];
  endCut?(handle: string, why: string): Promise<boolean>;
  pickingUp?(session: SessionInput): boolean;
}

const isSession = (handle: string): boolean => handle.startsWith("sdk:");

/**
 * Whose session a card comes from, for the inbox: herdr's panes and the office's own sessions as one. The office knows its
 * own first-hand, so it is asked first, and a handle of its own never goes to herdr. `available` stays herdr's, as below.
 * `sessions` is reached only when asked: the inbox is built before them (office.ts).
 */
export function cardSessions(herdr: PresenceSource, sessions: () => Pick<PresenceSource, "forSession" | "resolvePane">): PresenceSource {
  return {
    available: () => herdr.available(),
    forSession: (harness, sessionId) => sessions().forSession(harness, sessionId) ?? herdr.forSession(harness, sessionId),
    resolvePane: (handle) => (isSession(handle) ? sessions() : herdr).resolvePane(handle),
  };
}

export class AgentSources implements AgentSource {
  private readonly herdr: AgentSource;
  private readonly sessions: SessionSource;

  constructor(herdr: AgentSource, sessions: SessionSource) {
    this.herdr = herdr;
    this.sessions = sessions;
    // herdr's optional pane methods exist here exactly when herdr has them, so callers that test for one behave as with herdr.
    if (herdr.openPane) this.openPane = (cwd, beside, label, env) => herdr.openPane!(cwd, beside, label, env);
    if (herdr.refresh) this.refresh = () => herdr.refresh!();
    if (herdr.paneProcesses) this.paneProcesses = (id) => herdr.paneProcesses!(id);
    if (herdr.panes) this.panes = () => herdr.panes!();
    if (herdr.workspaces) this.workspaces = () => herdr.workspaces!();
    if (herdr.closeWorkspace) this.closeWorkspace = (id) => herdr.closeWorkspace!(id);
    if (herdr.openConversation) this.openConversation = (handle) => this.open(handle);
    if (herdr.renamePane) this.renamePane = (handle, label) => this.label(handle, label);
  }

  openPane?: (cwd: string, beside: string | null, label: string, env?: Record<string, string>) => Promise<string>;
  refresh?: () => Promise<void>;
  paneProcesses?: (paneId: string) => Promise<number[]>;
  panes?: () => Promise<PaneInfo[]>;
  workspaces?: () => Promise<WorkspaceInfo[]>;
  closeWorkspace?: (workspaceId: string) => Promise<void>;
  openConversation?: (handle: string) => Promise<void>;
  renamePane?: (handle: string, label: string) => Promise<void>;

  available(): boolean {
    return this.herdr.available();
  }
  // Only the office's own sessions are left behind by a record; herdr's panes are closed by folder (finish-cleanup.ts).
  async releaseIn(folder: string, why: string): Promise<{ released: LeftoverSession[]; left: LeftoverSession[] }> {
    return this.sessions.releaseIn ? this.sessions.releaseIn(folder, why) : { released: [], left: [] };
  }

  ownProcesses(folder: string): number[] {
    return this.sessions.ownProcesses?.(folder) ?? [];
  }

  programsOf(programs: Program[]): Promise<KnownProgram[]> {
    return this.sessions.programsOf?.(programs) ?? traceNone(programs).then((all) => all.map((p) => ({ ...p, owner: null })));
  }

  endedAsCut(handle: string, why: string): boolean {
    return isSession(handle) && (this.sessions.endedAsCut?.(handle, why) ?? false);
  }

  knownAs(handle: string, agentId: string): void {
    if (isSession(handle)) this.sessions.knownAs?.(handle, agentId);
  }

  cutSessions(): CutSession[] {
    return this.sessions.cutSessions?.() ?? [];
  }

  async endCut(handle: string, why: string): Promise<boolean> {
    return isSession(handle) && !!this.sessions.endCut && this.sessions.endCut(handle, why);
  }

  live(): LiveAgent[] {
    return [...this.herdr.live(), ...this.sessions.live()];
  }

  async canPrompt(handle: string): Promise<boolean> {
    if (isSession(handle)) return this.sessions.canPrompt(handle);
    return this.herdr.canPrompt ? this.herdr.canPrompt(handle) : true;
  }

  prompt(handle: string, text: string, said?: Said, uuid?: string): Promise<void> {
    return isSession(handle) ? this.sessions.prompt(handle, text, said, uuid) : this.herdr.prompt(handle, text, said);
  }

  follows(handle: string): boolean {
    return isSession(handle) && !!this.sessions.taken;
  }

  limited(handle: string): boolean {
    return isSession(handle) && (this.sessions.limited?.(handle) ?? false);
  }

  canSteer(handle: string): boolean {
    return isSession(handle) && (this.sessions.canSteer?.(handle) ?? false);
  }

  steer(handle: string, text: string, said: Said, uuid: string): boolean {
    return isSession(handle) && (this.sessions.steer?.(handle, text, said, uuid) ?? false);
  }

  async taken(handle: string, uuid: string): Promise<Taken | null> {
    return isSession(handle) && this.sessions.taken ? this.sessions.taken(handle, uuid) : null;
  }

  // An SDK session is held by the office; herdr's agents are held by their panes, unless herdr says otherwise.
  inOffice(handle: string): boolean {
    return isSession(handle) ? this.sessions.inOffice(handle) : (this.herdr.inOffice?.(handle) ?? false);
  }

  conversation(handle: string): { entries: ConversationEntry[]; earlier: boolean } {
    if (isSession(handle)) return this.sessions.conversation(handle);
    if (!this.herdr.conversation) throw new Error("this agent's conversation is in its terminal");
    return this.herdr.conversation(handle);
  }

  async interrupt(handle: string): Promise<void> {
    if (isSession(handle)) return this.sessions.interrupt(handle);
    if (!this.herdr.interrupt) throw new Error("this agent is stopped in its terminal");
    await this.herdr.interrupt(handle);
  }

  openSession(cwd: string, place?: SessionPlace): string {
    return this.sessions.open(cwd, place);
  }

  claudeProjects(cwd: string): Promise<string> {
    return this.sessions.claudeProjects(cwd);
  }

  // A herdr pane's session id is on its LiveAgent already; only the office's own sessions keep theirs off it.
  harnessSession(handle: string): { sessionId: string; transcript: string | null } | null {
    return isSession(handle) ? this.sessions.harnessSession(handle) : null;
  }

  handleOf(harness: string, sessionId: string): string | null {
    return this.sessions.handleOf(harness, sessionId);
  }

  pickingUp(session: SessionInput): boolean {
    return !!this.sessions.pickingUp?.(session) || !!this.herdr.pickingUp?.(session);
  }

  // A herdr pane's effort is its integration's to report and change (effort.ts), never the source's.
  effort(handle: string): { current: string | null; levels: string[] } | null {
    return isSession(handle) ? (this.sessions.effort?.(handle) ?? null) : null;
  }

  async setEffort(handle: string, level: string): Promise<void> {
    if (!isSession(handle) || !this.sessions.setEffort) throw new Error("its effort is changed by its own integration, not the office");
    await this.sessions.setEffort(handle, level);
  }

  // A herdr pane's model is changed in its terminal, never by the source.
  model(handle: string): { current: string | null; runs: string | null } | null {
    return isSession(handle) ? (this.sessions.model?.(handle) ?? null) : null;
  }

  async setModel(handle: string, model: string): Promise<void> {
    if (!isSession(handle) || !this.sessions.setModel) throw new Error("its model is changed in its terminal, not the office");
    await this.sessions.setModel(handle, model);
  }

  keepEffort(handle: string, level: string): void {
    if (isSession(handle)) this.sessions.keepEffort?.(handle, level);
  }

  notify(title: string, body: string): Promise<void> {
    return this.herdr.notify(title, body);
  }

  private async open(handle: string): Promise<void> {
    // An SDK session has no terminal to bring forward; the office's own view shows its conversation.
    if (isSession(handle)) throw new Error("an SDK session has no pane to open: its conversation is in the office");
    await this.herdr.openConversation!(handle);
  }

  async rename(handle: string, name: string): Promise<void> {
    if (isSession(handle)) return this.sessions.rename(handle, name);
    await this.herdr.rename?.(handle, name);
  }

  createWorktree(repoRoot: string, place: { path: string; branch: string; base: string | null; label: string }): Promise<{ paneId: string; alsoOpened?: string[] }> {
    return this.herdr.createWorktree(repoRoot, place);
  }

  startAgent(handle: string, name: string, harness: Harness, args: string[]): Promise<void> {
    return isSession(handle) ? this.sessions.startAgent(handle, name, harness, args) : this.herdr.startAgent(handle, name, harness, args);
  }

  closePane(handle: string): Promise<void> {
    return isSession(handle) ? this.sessions.closePane(handle) : this.herdr.closePane(handle);
  }

  private async label(handle: string, label: string): Promise<void> {
    // A pane label is herdr's; an SDK session is known by its name, which rename keeps.
    if (isSession(handle)) return;
    await this.herdr.renamePane!(handle, label);
  }

  removeWorktree(repoRoot: string, path: string): Promise<void> {
    return this.herdr.removeWorktree(repoRoot, path);
  }
}
