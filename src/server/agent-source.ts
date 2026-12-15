// What the office needs of a terminal multiplexer (herdr): the agents it reports running and the ways to start, prompt and close them.
// Types only; world.ts re-exports them, so the modules that name an agent source import it from here without importing the world.

import type { Harness, Presence } from "../shared/types.ts";
import type { PaneInfo, WorkspaceInfo } from "./finish-cleanup.ts";

/** An agent a terminal multiplexer reports as running. */
export interface LiveAgent {
  paneId: string;
  harness: Harness;
  sessionId: string | null;
  cwd: string | null;
  status: Presence["status"];
  title: string | null;
  /** The name herdr knows it by, when it was started with one. */
  name: string | null;
}

export interface AgentSource {
  available(): boolean;
  live(): LiveAgent[];
  /** Reconciles fresh status before claiming a delivery; false leaves it queued. */
  canPrompt?(paneId: string): Promise<boolean>;
  /** Types a prompt into the agent and resolves once it has started on it. */
  prompt(paneId: string, text: string): Promise<void>;
  /** Tells you something, wherever you are working. */
  notify(title: string, body: string): Promise<void>;
  /** Makes a worktree with a workspace of its own and resolves with the pane a lead can start in. */
  createWorktree(repoRoot: string, place: { path: string; branch: string; base: string | null; label: string }): Promise<{ paneId: string; alsoOpened?: string[] }>;
  /**
   * A shell pane in `cwd`: beside `beside` in its tab, or in a workspace of its own when null. A standing team's lead starts
   * in one, and so does a crew member in its own worktree, given `env` (its dev server's port) besides the working PATH.
   */
  openPane?(cwd: string, beside: string | null, label: string, env?: Record<string, string>): Promise<string>;
  /** Starts an agent in a pane. One stopped at a question while starting still counts: it is there, waiting on you. */
  startAgent(paneId: string, name: string, harness: Harness, args: string[]): Promise<void>;
  /** Reads the agent list again now, rather than waiting for the next change or poll. */
  refresh?(): Promise<void>;
  closePane(paneId: string): Promise<void>;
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
