// What Settings' transcript copies section says (components/TranscriptCopies.tsx). A session's copy comes with its helpers'
// (subagent) transcripts, copied beside it, and the size shown and a purge take them together, so every label and confirm
// that gives a size or deletes says so.

import type { TranscriptHolding, TranscriptHoldings } from "../shared/types.ts";

/** Bytes as people read them: 812 B, 4.2 MB, 1.3 GB. */
export function size(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let u = 0;
  while (n >= 1000 && u < units.length - 1) (n /= 1000, u++);
  return `${u ? n.toFixed(n < 10 ? 1 : 0) : n} ${units[u]}`;
}

const DELETED = "They are deleted and never copied again; Claude's own files are left alone.";

/** The size line above the list: how many sessions, with their helpers, and what they take. */
export function heldLine(held: Pick<TranscriptHoldings, "count" | "bytes">): string {
  return `${held.count} ${held.count === 1 ? "session" : "sessions"} with ${held.count === 1 ? "its" : "their"} helpers · ${size(held.bytes)}`;
}

/** The title on a session's size. */
export const SESSION_SIZE_TITLE = "This session's transcript and its helpers' (subagent) transcripts";

/** The confirm before purging one session's copy. */
export function purgeOneQuestion(h: Pick<TranscriptHolding, "agent" | "folder" | "bytes">): string {
  return `Purge the office's copy of ${h.agent ?? "this session"}'s transcript and its helpers' (subagent) transcripts${h.folder ? ` (${h.folder})` : ""}: ${size(h.bytes)}?\n\n${DELETED}`;
}

/** The confirm before purging every copy. */
export function purgeAllQuestion(held: Pick<TranscriptHoldings, "count" | "bytes">): string {
  return held.count === 1
    ? `Purge the one transcript copy the office keeps, with its helpers' (subagent) transcripts: ${size(held.bytes)} in all?\n\n${DELETED}`
    : `Purge all ${held.count} transcript copies the office keeps, with their helpers' (subagent) transcripts: ${size(held.bytes)} in all?\n\n${DELETED}`;
}
