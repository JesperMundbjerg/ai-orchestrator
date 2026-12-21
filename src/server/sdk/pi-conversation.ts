// Pi's session file as the office's conversation view shows it: what reached the session, what it said, the calls it made
// and what came back (Pi 0.86.0's docs/session-format.md: one JSON entry per line, its messages in `message` entries).
// Read from the end of the file, so a long session shows its most recent part, and rendered here, so the view sees none of
// Pi's own entries, ids or fields. A delivery's mark (`[Review inbox delivery: <id>]`) is the office's own bookkeeping and
// is left out; Pi's system, custom and summary entries are too. A branch Pi left (its /tree) shows where it was written.

import { closeSync, openSync, readSync } from "node:fs";
import type { ConversationEntry } from "../../shared/types.ts";
import { type ConversationOptions, readTail, toolSummary, turns } from "./claude-conversation.ts";

const TAIL_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 400;
const TEXT_CHARS = 20_000;
const RESULT_CHARS = 4_000;
const MARK = /^\[Review inbox delivery: [^\]\s]+\]\n/;
/** Enough of a session file for its header line. */
const HEADER_BYTES = 64 * 1024;

/** The conversation in a Pi session file; `earlier` says the session said more before what is served. */
export function readPiConversation(path: string | null, options: ConversationOptions = {}): { entries: ConversationEntry[]; earlier: boolean } {
  const tail = readTail(path, options.tailBytes ?? TAIL_BYTES);
  if (!tail) return { entries: [], earlier: false };
  const entries: ConversationEntry[] = [];
  let line = 0;
  for (const text of tail.text.split("\n")) {
    line++;
    if (!text.trim()) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      continue; // a line Pi is still writing
    }
    if (isRecord(raw) && raw.type === "message" && isRecord(raw.message)) render(raw, raw.message, `line-${line}`, entries);
  }
  const max = options.maxEntries ?? MAX_ENTRIES;
  return { entries: entries.slice(-max), earlier: tail.cut || entries.length > max };
}

/** Pi's own id for the session in the file at `path` (its first line, the `session` header), or null if there is none. */
export function piSessionId(path: string | null): string | null {
  if (!path) return null;
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(HEADER_BYTES);
    const read = readSync(fd, buf, 0, HEADER_BYTES, 0);
    const first = buf.subarray(0, read).toString("utf8").split("\n", 1)[0] ?? "";
    const raw = JSON.parse(first) as { type?: unknown; id?: unknown };
    return raw.type === "session" && typeof raw.id === "string" && raw.id ? raw.id : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Whether Pi recorded the delivery `uuid` as a user message: a receipt lost with a cut does not make a delivery fail. */
export function piRecorded(path: string | null, uuid: string): boolean {
  const tail = readTail(path, TAIL_BYTES);
  if (!tail) return false;
  const mark = `[Review inbox delivery: ${uuid}]`;
  for (const text of tail.text.split("\n")) {
    if (!text.includes(uuid)) continue;
    try {
      const raw = JSON.parse(text) as { type?: unknown; message?: { role?: unknown; content?: unknown } };
      if (raw.type === "message" && raw.message?.role === "user" && contentText(raw.message.content).startsWith(mark)) return true;
    } catch {
      // a line Pi is still writing
    }
  }
  return false;
}

function render(raw: Record<string, unknown>, message: Record<string, unknown>, fallbackKey: string, out: ConversationEntry[]): void {
  const key = typeof raw.id === "string" ? raw.id : fallbackKey;
  const at = typeof raw.timestamp === "string" ? raw.timestamp : null;
  const push = (i: number | string, entry: Omit<ConversationEntry, "key" | "at" | "from"> & { from?: string | null }) => out.push({ key: `${key}:${i}`, at, from: null, ...entry });
  const content = message.content;
  if (message.role === "user") {
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    blocks.forEach((block: unknown, i: number) => {
      if (!isRecord(block)) return;
      if (block.type === "image") return push(i, { kind: "prompt", text: "[an image]", tool: null, error: false });
      if (block.type !== "text" || typeof block.text !== "string") return;
      turns(block.text.replace(MARK, "")).forEach((turn, j) => push(j ? `${i}.${j}` : i, { kind: "prompt", text: cut(turn.text, TEXT_CHARS), tool: null, error: false, from: turn.from }));
    });
    return;
  }
  if (message.role === "assistant" && Array.isArray(content)) {
    content.forEach((block: unknown, i: number) => {
      if (!isRecord(block)) return;
      if (block.type === "text" && typeof block.text === "string" && block.text.trim()) push(i, { kind: "say", text: cut(block.text, TEXT_CHARS), tool: null, error: false });
      else if (block.type === "toolCall" && typeof block.name === "string") push(i, { kind: "tool", text: toolSummary(block.arguments), tool: block.name, error: false });
    });
    if (message.stopReason === "error" && typeof message.errorMessage === "string") push("error", { kind: "say", text: cut(message.errorMessage, TEXT_CHARS), tool: null, error: true });
    return;
  }
  if (message.role === "toolResult") {
    push(0, { kind: "result", text: cut(contentText(content), RESULT_CHARS), tool: typeof message.toolName === "string" ? message.toolName : null, error: message.isError === true });
  }
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (isRecord(block) && block.type === "text" && typeof block.text === "string" ? block.text : isRecord(block) && block.type === "image" ? "[an image]" : ""))
    .filter(Boolean)
    .join("\n");
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
