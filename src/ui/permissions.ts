// What a permission request says on its card, in Needs you, the office and the conversation view: a session the office
// runs asks before a tool call, and only the founder answers (DESIGN: an SDK session's permission request is the founder's
// own to answer). Pure, so the words and the diff's rows are tested without a browser.

import type { PermissionAction, PermissionAnswerGiven, PermissionItem } from "../shared/types.ts";

export type PermissionAnswer = PermissionAnswerGiven["answer"];

/** The requests still waiting on an answer, in the order the service lists them (oldest first). */
export function waitingPermissions(items: readonly PermissionItem[]): PermissionItem[] {
  return items.filter((p) => p.state === "waiting");
}

/** The requests of one agent still waiting. */
export function waitingFor(items: readonly PermissionItem[], agentId: string): PermissionItem[] {
  return waitingPermissions(items).filter((p) => p.agent?.id === agentId);
}

/** Who asks: the agent's office name, or its subagent's. */
export function asker(item: PermissionItem): string {
  const name = item.agent?.name ?? "An agent";
  return item.subagent ? `${name} (its ${item.subagent})` : name;
}

/** The heading: the session's own sentence for the ask when it gave one, else what it wants to use. */
export function permissionTitle(item: PermissionItem): string {
  return item.title?.trim() || `${asker(item)} wants to use ${item.displayName?.trim() || item.toolName}`;
}

/** One line for a queue card: the command, the file, the call. */
export function actionLine(action: PermissionAction): string {
  if (action.kind === "command") return firstLine(action.command);
  if (action.kind === "edit") return action.path;
  if (action.kind === "mcp") return `${action.server}: ${action.tool}`;
  return firstLine(action.input);
}

/** The answers the card offers: "for this session" only where the session suggested the rules for it. */
export function answerChoices(item: PermissionItem): { answer: PermissionAnswer; label: string }[] {
  return [
    { answer: "allow", label: "Allow" },
    ...(item.forSession ? [{ answer: "allow-session" as const, label: "Allow for this session" }] : []),
    { answer: "deny", label: "Deny" },
  ];
}

/** What came of a request that no longer waits. */
export function settledText(item: PermissionItem): string {
  if (item.state === "withdrawn") return `Withdrawn: ${item.withdrawnWhy ?? "no longer needed"}`;
  const given = item.answer;
  if (!given) return "Waiting for your answer";
  if (given.answer === "allow") return "Allowed";
  if (given.answer === "allow-session") return "Allowed for this session";
  return given.note ? `Denied: ${given.note}` : "Denied";
}

export interface DiffRow {
  kind: "file" | "hunk" | "add" | "remove" | "context";
  text: string;
}

/** A unified diff's lines, each with its kind; the file header is only what comes before the first hunk. */
export function diffRows(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let inHunk = false;
  for (const text of diff.replace(/\n$/, "").split("\n")) {
    if (text.startsWith("@@")) {
      inHunk = true;
      rows.push({ kind: "hunk", text });
    } else if (!inHunk) rows.push({ kind: "file", text });
    else if (text.startsWith("+")) rows.push({ kind: "add", text });
    else if (text.startsWith("-")) rows.push({ kind: "remove", text });
    else rows.push({ kind: "context", text });
  }
  return diff ? rows : [];
}

function firstLine(text: string): string {
  const line = text.trimStart().split("\n")[0] ?? "";
  const more = text.trim().includes("\n");
  const short = line.length > 140 ? `${line.slice(0, 140)}…` : line;
  return more && !short.endsWith("…") ? `${short} …` : short;
}
