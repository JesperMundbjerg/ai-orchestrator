// The part of `codex app-server`'s protocol the office's Codex driver uses, written from the schema Codex generates
// (`codex app-server generate-ts`, codex-cli 0.156.1). Only the fields the driver reads or sends; everything else a
// message carries is ignored. Types only.

export const CODEX_SCHEMA = "0.156.1";

export interface CodexUserText {
  type: "text";
  text: string;
  text_elements: never[];
}

export interface CodexUserImage {
  type: "image";
  url: string;
}

export type CodexUserInput = CodexUserText | CodexUserImage;

export type CodexThreadStatus =
  | { type: "notLoaded" }
  | { type: "idle" }
  | { type: "systemError" }
  | { type: "active"; activeFlags: ("waitingOnApproval" | "waitingOnUserInput")[] };

export type CodexTurnStatus = "completed" | "interrupted" | "failed" | "inProgress";

export interface CodexTurnError {
  message: string;
  codexErrorInfo: unknown;
  additionalDetails: string | null;
}

export interface CodexTurn {
  id: string;
  status: CodexTurnStatus;
  error: CodexTurnError | null;
}

export interface CodexFileChange {
  path: string;
  kind: { type: "add" } | { type: "delete" } | { type: "update"; move_path: string | null };
  diff: string;
}

/** The thread items the driver reads; any other type is only something the session did. */
export type CodexItem =
  | { type: "userMessage"; id: string; clientId: string | null }
  | { type: "commandExecution"; id: string; command: string; cwd: string }
  | { type: "fileChange"; id: string; changes: CodexFileChange[] }
  | { type: "mcpToolCall"; id: string; server: string; tool: string }
  | { type: string; id: string };

export interface CodexThread {
  id: string;
  path: string | null;
  status: CodexThreadStatus;
  turns: CodexTurn[];
}

/** `thread/start` and `thread/resume` answer with the thread and what it runs on. */
export interface CodexThreadOpened {
  thread: CodexThread;
  model: string;
  approvalPolicy: unknown;
}

export interface CodexThreadParams {
  cwd?: string;
  model?: string;
  developerInstructions?: string;
  config?: Record<string, unknown>;
}

export interface CodexApprovalAsk {
  threadId: string;
  turnId: string;
  itemId: string;
  /** A command's second ask (a network approval) has an id of its own. */
  approvalId?: string | null;
  reason?: string | null;
  command?: string | null;
  cwd?: string | null;
  grantRoot?: string | null;
}

/** What the founder's answer becomes: `decline` lets the turn go on without the call; `cancel` also stops the turn. */
export type CodexDecision = "accept" | "acceptForSession" | "decline" | "cancel";

/** Codex's errors that only the person can fix: the session is blocked on them, not cut. */
export const CODEX_ACCOUNT_ERRORS: ReadonlySet<string> = new Set(["usageLimitExceeded", "unauthorized", "sessionBudgetExceeded", "rateLimitExceeded"]);
