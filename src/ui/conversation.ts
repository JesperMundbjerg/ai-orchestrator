// The conversation view's rows: what reached the agent, what it said, and each call it made with what came back under it.
// Pure, so the pairing is tested without a browser.

import type { ConversationEntry, WorldAgent } from "../shared/types.ts";

export type CallRow = { kind: "call"; key: string; call: ConversationEntry | null; result: ConversationEntry | null };
export type ConversationRow = { kind: "prompt" | "say"; key: string; entry: ConversationEntry } | CallRow;

/**
 * Entries in order, each result under the earliest call of its tool still without one (calls made together come back in
 * order); a result whose call is not shown (it was before the part served) stands alone.
 */
export function conversationRows(entries: readonly ConversationEntry[]): ConversationRow[] {
  const rows: ConversationRow[] = [];
  const open: CallRow[] = [];
  for (const entry of entries) {
    if (entry.kind === "tool") {
      const row: CallRow = { kind: "call", key: entry.key, call: entry, result: null };
      rows.push(row);
      open.push(row);
    } else if (entry.kind === "result") {
      const at = open.findIndex((row) => row.call?.tool === entry.tool);
      if (at >= 0) {
        open[at]!.result = entry;
        open.splice(at, 1);
      } else rows.push({ kind: "call", key: entry.key, call: null, result: entry });
    } else rows.push({ kind: entry.kind, key: entry.key, entry });
  }
  return rows;
}

/** Stop is offered while the agent has a turn to stop: working, or waiting on what it asked. */
export function canStop(agent: Pick<WorldAgent, "status" | "capabilities">): boolean {
  return Boolean(agent.capabilities?.interrupt) && (agent.status === "working" || agent.status === "blocked");
}
