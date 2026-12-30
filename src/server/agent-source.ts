// What the office needs of a backend that runs agents: the agents it reports running and the ways to start, prompt and close
// them. herdr (a terminal multiplexer) is one; the office's own SDK sessions are the other. The optional methods about panes,
// workspaces and labels are herdr's alone: a backend without panes leaves them out, and its callers already do without.
// Types only; world.ts re-exports them, so the modules that name an agent source import it from here without importing the world.

import type { Said } from "../shared/envelope.ts";
import type { ConversationEntry, Harness, Presence, SessionInput } from "../shared/types.ts";
import type { PaneInfo, WorkspaceInfo } from "./finish-cleanup.ts";
import type { KnownProgram, LeftoverSession } from "./sdk/sdk-source.ts";
import type { Program } from "./programs.ts";
import type { Taken } from "./sdk/taken.ts";

/**
 * Where a session the office runs itself is opened (`openSession`): its agent, team and worktree, its seat, and the harness's
 * session id of a conversation to resume. A given id is resumed when claude has recorded it, and refused when it has not.
 */
export interface SessionPlace {
  agentId?: string | null;
  teamId?: string | null;
  worktree?: string | null;
  seat?: "crew" | "lead";
  /** The harness it runs (claude when left out); `startAgent` must name the same. */
  harness?: Harness;
  sessionId?: string;
  /** It starts a cut session again, and whether that is its automatic try (`open`) or its lead's asking (`done`): sessions.ts CutTry. */
  cutTry?: "open" | "done";
}

/** A session of the office's own that a restart or a lost keeper cut, and nothing has started again. */
export interface CutSession {
  handle: string;
  name: string | null;
  agentId: string | null;
  cwd: string;
  worktree: string | null;
}

/** An agent a backend reports as running. */
export interface LiveAgent {
  /** The backend's handle for it: a herdr pane id, or `sdk:<record id>` for an SDK session (never its raw session id). */
  paneId: string;
  harness: Harness;
  sessionId: string | null;
  cwd: string | null;
  status: Presence["status"];
  title: string | null;
  /** The name its backend knows it by, when it was started with one. */
  name: string | null;
  /** Why a blocked session the office runs stopped on its own and asks nothing (a usage limit, an account to see to): WorldAgent.stoppedWhy. */
  stoppedWhy?: string;
  /** It stopped because this sign-in failed, and the office carries it on: WorldAgent.awaitsSignIn. */
  awaitsSignIn?: string;
}

export interface AgentSource {
  available(): boolean;
  live(): LiveAgent[];
  /** Reconciles fresh status before claiming a delivery; false leaves it queued. */
  canPrompt?(paneId: string): Promise<boolean>;
  /**
   * Types a prompt into the agent and resolves once it has started on it. `said`: who it is from, which an SDK session passes
   * on to the harness (the founder's words as the human's, an agent's as a peer's); herdr types text and has no use for it.
   * `uuid` names it for `taken`, which follows one that rejects with an UnconfirmedError.
   */
  prompt(paneId: string, text: string, said?: Said, uuid?: string): Promise<void>;
  /** Whether `taken` can say how a message given to this one ended: the office's own sessions only. */
  follows?(paneId: string): boolean;
  /** A turn runs there that an urgent message can go into now. The office's own sessions only: a terminal's agent hears at its turn's end. */
  canSteer?(paneId: string): boolean;
  /** Its usage limit is known to hold still, so only the founder's own words are given to it now. herdr's agents never say. */
  limited?(paneId: string): boolean;
  /** Writes a message into the running turn, interrupting nothing; false: not written. `uuid` names it for `taken`. */
  steer?(paneId: string, text: string, said: Said, uuid: string): boolean;
  /** How a message `steer` or `prompt` wrote ended, also before a restart of the office; null when the office stops first. */
  taken?(paneId: string, uuid: string): Promise<Taken | null>;
  /** Tells you something, wherever you are working. */
  notify(title: string, body: string): Promise<void>;
  /** Brings the agent's conversation to the front: herdr focuses its pane. */
  openConversation?(paneId: string): Promise<void>;
  /**
   * The session runs in the office, with no terminal: its conversation is read here and its turn stopped from here. Left out
   * (herdr), a person does both in the agent's pane.
   */
  inOffice?(paneId: string): boolean;
  /** The session's conversation, its most recent part, for the office's conversation view. */
  conversation?(paneId: string): { entries: ConversationEntry[]; earlier: boolean };
  /** Stops the running turn; the session stays, idle. */
  interrupt?(paneId: string): Promise<void>;
  /**
   * Ends what still runs of the office's own sessions in `folder` that it no longer runs (one cut when a reattach failed, its
   * keeper and claude left running), by their records, before a finished worktree is removed; their records end with `why`.
   * Returns those ended and those still running. The office's own sessions only: herdr has none.
   */
  releaseIn?(folder: string, why: string): Promise<{ released: LeftoverSession[]; left: LeftoverSession[] }>;
  /**
   * The processes of the office's own sessions in `folder`, those it no longer runs included, each verified by its record:
   * what is neither one of them nor started by one is not the office's to stop. herdr's are not the office's.
   */
  ownProcesses?(folder: string): number[];
  /**
   * Whose each program is, as far as the office can prove it: the own session that started it, by its pid and start time on
   * record or by the session's mark (programs.ts). One that is over is left out; throws when the Mac cannot say. herdr's
   * agents' are not on record.
   */
  programsOf?(programs: Program[]): Promise<KnownProgram[]>;
  /** The shell of a herdr pane and what runs in front in it; rejects when herdr cannot say. */
  paneProcesses?(paneId: string): Promise<number[]>;
  /**
   * An office session a finish ended, though its worktree then stayed: its record is a cut one, which only its lead brings
   * back (`crew revive`) or finishes. False when it is not over, or its conversation has another session. herdr has none.
   */
  endedAsCut?(handle: string, why: string): boolean;
  /** Tells the office's own session which agent it is, once known; one already told keeps its agent. herdr has no such record. */
  knownAs?(paneId: string, agentId: string): void;
  /** The office's own sessions that are cut, newest first. herdr has none. */
  cutSessions?(): CutSession[];
  /** Ends a cut session's record, so nothing starts it again; false while its keeper or harness still runs and could not be ended. */
  endCut?(handle: string, why: string): Promise<boolean>;
  /**
   * A session the office runs itself, opened and not started: its `sdk:` handle, which `startAgent` starts. The office's own
   * sessions only; herdr has none.
   */
  openSession?(cwd: string, place?: SessionPlace): string;
  /** The projects folder the office's sessions' claude reads its transcripts from, for a session in `cwd`. */
  claudeProjects?(cwd: string): Promise<string>;
  /**
   * The conversation a session the office runs holds: the harness's own session id and its transcript file (null until
   * written). Read inside the office only: never served, never on `LiveAgent` or an envelope. Null for a herdr pane, whose
   * `LiveAgent.sessionId` already says it, and for a handle nothing runs behind.
   */
  harnessSession?(paneId: string): { sessionId: string; transcript: string | null } | null;
  /**
   * The handle of a running session the office runs, by its harness's own session id: how a call from inside it (the CLI
   * sends `CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID`) finds its agent, whose `LiveAgent.sessionId` is null. Inside the
   * office only. Null when no session the office runs holds it (a herdr pane's is on its `LiveAgent`).
   */
  handleOf?(harness: string, sessionId: string): string | null;
  /**
   * The effort a session the office runs is at and the levels it can change to, when the office itself is the one to say:
   * a Claude session, which no integration reports for. Null for a herdr pane, for a session not running, and for one whose
   * own integration reports it (Pi's office extension, as in a terminal). Inside the office only.
   */
  effort?(paneId: string): { current: string | null; levels: string[] } | null;
  /** Changes that session's effort from its next model request on, and keeps it for its next start; rejects with why not. */
  setEffort?(paneId: string, level: string): Promise<void>;
  /**
   * The model a running session the office runs is on, when the office can change it (a Claude session): `current` as its
   * record names it, an alias maybe (null: its harness's default), and `runs`, the id its harness says it runs (null until
   * it does). Null for a herdr pane, for a session not running and for any other harness.
   */
  model?(paneId: string): { current: string | null; runs: string | null } | null;
  /** Changes that session's model from its next model request on, and keeps it for its next start; rejects with why not. */
  setModel?(paneId: string, model: string): Promise<void>;
  /** The effort a session the office runs reported for itself (its own integration): kept for its next start. */
  keepEffort?(paneId: string, level: string): void;
  /** Gives a running agent the name it is addressed by: herdr's agent name. */
  rename?(paneId: string, name: string): Promise<void>;
  /** Makes a worktree with a workspace of its own and resolves with the pane a lead can start in. */
  createWorktree(repoRoot: string, place: { path: string; branch: string; base: string | null; label: string }): Promise<{ paneId: string; alsoOpened?: string[] }>;
  /**
   * A shell pane in `cwd`: beside `beside` in its tab, or in a workspace of its own when null. A standing team's lead starts
   * in one, and so does a crew member in its own worktree, given `env` (its dev server's port) besides the working PATH.
   */
  openPane?(cwd: string, beside: string | null, label: string, env?: Record<string, string>): Promise<string>;
  /** Starts an agent in a pane. One stopped at a question while starting still counts: it is there, waiting on you. */
  startAgent(paneId: string, name: string, harness: Harness, args: string[]): Promise<void>;
  /**
   * The office has just started and does not yet know whether this caller's session runs: it is still reattaching to it, or
   * herdr has not given its first answer. Until then nobody may take the caller for someone else, or for nobody.
   */
  pickingUp?(session: SessionInput): boolean;
  /** Reads the agent list again now, rather than waiting for the next change or poll. */
  refresh?(): Promise<void>;
  closePane(paneId: string): Promise<void>;
  // herdr's own, which a backend without panes leaves out: finishing a worktree then has no shells or workspaces to close
  // (finish-cleanup.ts), and there is no pane label to set (panenames.ts).
  /** Every pane herdr has, plain shells included (`live` has only the agents); finishing a project looks for shells with it. */
  panes?(): Promise<PaneInfo[]>;
  workspaces?(): Promise<WorkspaceInfo[]>;
  /** Closes one workspace, never its repository's whole group. */
  closeWorkspace?(workspaceId: string): Promise<void>;
  /** Sets the label herdr shows for a pane: its office name (panenames.ts). */
  renamePane?(paneId: string, label: string): Promise<void>;
  /** Removes a worktree and closes its workspace. It refuses a worktree with uncommitted changes. */
  removeWorktree(repoRoot: string, path: string): Promise<void>;
}
