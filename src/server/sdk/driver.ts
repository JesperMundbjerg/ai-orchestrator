// What the session source (sdk-source.ts) needs of one harness's driver, whichever harness it drives: Claude through the
// Agent SDK (claude-driver.ts), Codex through its app-server (codex-driver.ts), Pi through its RPC mode (pi-driver.ts). A driver opens its session, writes the
// office's deliveries into it (each acknowledged by the harness under the delivery's uuid: the receipt), keeps the
// session's state, turns what the harness asks into permission requests the founder answers, interrupts a turn within a
// bound, and ends safely. Nothing here calls a model.

import { spawn as spawnChild } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { PermissionResult, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { PermissionAction } from "../../shared/types.ts";
import type { UserInput } from "./claude-input.ts";
import type { SdkState } from "./sessions.ts";

/** What the office says of a session its account stopped (a driver's `stoppedWhy`): plain words, never a harness's own code. */
export const USAGE_LIMIT = "usage limit reached";
/** The usage limit a session stopped on, as its harness tells it. */
export interface AccountLimit {
  /** An allowance is used up until its window resets; false for a brief limit on how fast requests come. */
  spent: boolean;
  /** When the harness says it resets (ms since 1970); null when it does not say. */
  resetsAt: number | null;
  /** It is one of the whole account's windows, whatever the model: another session's turn that goes well shows it lifted. */
  accountWide?: boolean;
}
export const accountNeeds = (what: string): string => `account needs attention: ${what}`;

/** What a permission request shows the person. */
export interface PermissionRequest {
  requestId: string;
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
  /** Claude's own sentence for the ask ("Claude wants to read foo.txt"), when it gave one. */
  title: string | null;
  displayName: string | null;
  description: string | null;
  decisionReason: string | null;
  blockedPath: string | null;
  /** An MCP tool's server. Its name is untrusted text unless its source is `sdk` (one of the office's own). */
  mcpServer: { name: string; source: string } | null;
  /** A subagent's request names it. */
  subagent: string | null;
  /** "Allow for this session" is offered: claude suggested the rules for it, or the harness always offers it (Codex). */
  forSession: boolean;
  /** What the card shows, when the driver has it already (Codex sends the command or the change); else it is rendered from `toolName` and `input`. */
  action?: PermissionAction;
}

export type PermissionAnswer = { allow: true; forSession?: boolean } | { allow: false; note?: string };

export type DriverEvent =
  | { type: "state"; state: SdkState; reason: string | null }
  | { type: "init"; model: string; permissionMode: string }
  | { type: "receipt"; uuid: string }
  /** A delivery the harness did not take in, and will not: no receipt comes. `later`: it may once the session is free (the office keeps it). */
  | { type: "refused"; uuid: string; why: string; later: boolean }
  | { type: "permission"; request: PermissionRequest }
  /** `why` where it is not that the turn was stopped. */
  | { type: "withdrawn"; requestId: string; why?: string }
  | { type: "message"; message: SDKMessage }
  /** The session said or did something (a harness with no SDK messages): an open conversation view reads it again. */
  | { type: "conversation" }
  /** The conversation the session holds, once the harness names it (Codex's thread id and its rollout file). */
  | { type: "thread"; id: string; path: string | null }
  /** A command of the session's (a subagent's too) runs now, or none does any more. */
  | { type: "commands"; running: boolean }
  | { type: "note"; text: string }
  /** Lines the harness wrote while no office read them were dropped (the keeper's ring was full). */
  | { type: "gap"; through: number };

/** The person's answers by request id, kept where a later office finds them: a request asked again gets the same one. */
export interface AnswerStore<T = PermissionResult> {
  get(requestId: string): T | undefined;
  set(requestId: string, result: T): void;
}

/** One harness session as the session source drives it. */
export interface SessionDriver {
  readonly state: SdkState;
  /** Why the session is cut, ended or in error. */
  readonly why: string | null;
  /** Free for the next queued delivery. */
  readonly free: boolean;
  /** A turn runs that an urgent message can go into: nothing is asked of the person, stopped, ended or compacted. */
  readonly steerable: boolean;
  /**
   * Why the session stopped on its own and waits for no answer (state "error"), in plain words: its usage limit reached,
   * or its account needing attention. Null in any other state. It is free all the while: the next delivery is written and
   * clears it, so a message such as "the limit is back, carry on" reaches it.
   */
  readonly stoppedWhy: string | null;
  /** The usage limit the session is stopped on (state "error"), so the office can start it again; null for any other stop. */
  readonly limit: AccountLimit | null;
  /** The sign-in the session is stopped on because it failed (state "error"), as the founder knows it ("Claude"); absent or null for any other stop. */
  readonly signIn?: string | null;
  open(): Promise<void>;
  /** False: not written, still the office's to deliver. */
  deliver(input: UserInput): boolean;
  gap(through: number): void;
  interrupt(): Promise<void>;
  answer(requestId: string, answer: PermissionAnswer): "answered" | "unknown" | "refused";
  end(): Promise<void>;
}

/** The harness process as a driver needs it: a child process, or the keeper link's stand-in for one. */
export interface HarnessProcess {
  stdin: Writable;
  stdout: Readable;
  stderr?: Readable | null;
  kill(signal: NodeJS.Signals): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
}

export type HarnessSpawn = (options: { command: string; args: string[]; cwd?: string; env: Record<string, string | undefined>; signal: AbortSignal }) => HarnessProcess;

/** The harness as the office's own child, outside a keeper (tests, and a driver given no keeper's spawn). */
export const spawnDirect: HarnessSpawn = ({ command, args, cwd, env, signal }) => spawnChild(command, args, { cwd, env, signal, stdio: ["pipe", "pipe", "pipe"] });
