// Claude's transcript of a session as the office's conversation view shows it: what reached the session, what it said, the
// calls it made and what came back. Read from the end of the file, so a long session shows its most recent part, and
// rendered here, so the view sees none of claude's own entries, ids or fields (the session's raw id least of all).
// A subagent's side conversation and claude's own bookkeeping (meta and summary entries) are left out.

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { ConversationEntry } from "../../shared/types.ts";

export interface ConversationOptions {
  /** How much of the file's end is read. */
  tailBytes?: number;
  /** How many entries are served, the most recent. */
  maxEntries?: number;
}

const TAIL_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 400;
const TEXT_CHARS = 20_000;
const RESULT_CHARS = 4_000;
const SUMMARY_CHARS = 300;

/** The conversation in a transcript file; `earlier` says the session said more before what is served. */
export function readConversation(path: string | null, options: ConversationOptions = {}): { entries: ConversationEntry[]; earlier: boolean } {
  const tail = readTail(path, options.tailBytes ?? TAIL_BYTES);
  if (!tail) return { entries: [], earlier: false };
  const entries: ConversationEntry[] = [];
  const tools = new Map<string, string>();
  let line = 0;
  for (const text of tail.text.split("\n")) {
    line++;
    if (!text.trim()) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      continue; // a line claude is still writing
    }
    if (isRecord(raw)) render(raw, `line-${line}`, tools, entries);
  }
  const max = options.maxEntries ?? MAX_ENTRIES;
  return { entries: entries.slice(-max), earlier: tail.cut || entries.length > max };
}

/** The end of a file, from a whole line: `cut` when the file holds more before it. */
export function readTail(path: string | null, bytes: number): { text: string; cut: boolean } | null {
  if (!path) return null;
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    let read = 0;
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, start + read);
      if (n === 0) break;
      read += n;
    }
    let text = buffer.subarray(0, read).toString("utf8");
    // Started inside a line: that line is not whole.
    if (start > 0) text = text.slice(text.indexOf("\n") + 1);
    return { text, cut: start > 0 };
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function render(raw: Record<string, unknown>, fallbackKey: string, tools: Map<string, string>, out: ConversationEntry[]): void {
  if (raw.isSidechain === true || raw.isMeta === true || raw.isCompactSummary === true) return;
  if (raw.type !== "user" && raw.type !== "assistant") return;
  const message = isRecord(raw.message) ? raw.message : null;
  if (!message) return;
  const key = typeof raw.uuid === "string" ? raw.uuid : fallbackKey;
  const at = typeof raw.timestamp === "string" ? raw.timestamp : null;
  const push = (i: number | string, entry: Omit<ConversationEntry, "key" | "at" | "from"> & { from?: string | null }) => out.push({ key: `${key}:${i}`, at, from: null, ...entry });
  const prompt = (i: number, text: string) => turns(text).forEach((turn, j) => push(j ? `${i}.${j}` : i, { kind: "prompt", text: cut(turn.text, TEXT_CHARS), tool: null, error: false, from: turn.from }));
  const content = message.content;
  if (raw.type === "user") {
    if (typeof content === "string") return prompt(0, content);
    if (!Array.isArray(content)) return;
    content.forEach((block, i) => {
      if (!isRecord(block)) return;
      if (block.type === "text" && typeof block.text === "string") prompt(i, block.text);
      else if (block.type === "image") push(i, { kind: "prompt", text: "[an image]", tool: null, error: false });
      else if (block.type === "tool_result") {
        const id = typeof block.tool_use_id === "string" ? block.tool_use_id : "";
        push(i, { kind: "result", text: cut(resultText(block.content), RESULT_CHARS), tool: tools.get(id) ?? null, error: block.is_error === true });
      }
    });
    return;
  }
  if (!Array.isArray(content)) return;
  content.forEach((block, i) => {
    if (!isRecord(block)) return;
    if (block.type === "text" && typeof block.text === "string" && block.text.trim()) push(i, { kind: "say", text: cut(block.text, TEXT_CHARS), tool: null, error: false });
    else if (block.type === "tool_use" && typeof block.name === "string") {
      if (typeof block.id === "string") tools.set(block.id, block.name);
      push(i, { kind: "tool", text: toolSummary(block.input), tool: block.name, error: false });
    }
  });
}

// How the office marks who a delivery is from. Today's sessions get the first line of messages.ts (`[office · founder ·
// reply: …]`, `[office · Samir, lead of Search · …]`, `[office notice]`, or a batch's `[office · 3 queued, … · from …]`),
// only ever as a prompt's first line. The typed envelope (shared/envelope.ts `tagLine`) puts `<office … from=…>` before
// each turn; a body cannot hold one (the office neutralizes any), so every such line is the office's own.
const HEADER = /^\[office( notice)?(?: · ([^\]]*))?\]$/;
const TAG_LINE = /^<office ([^\n]*)>$/;
const FROM = /(?:^|\s)from=("[^"]*"|\S+)/;

/** A delivered prompt's turns, each with who it is from as the office marked it (`founder`, `office`, or the sender). */
export function turns(text: string): { from: string | null; text: string }[] {
  const lines = text.split("\n");
  const header = HEADER.exec(lines[0] ?? "");
  if (header) {
    const first = header[2]?.split(" · ")[0]?.trim() ?? "";
    const from = header[1] ? "office" : /^\d+ queued\b/.test(first) ? null : first || null;
    const body = lines.slice(1).join("\n").trim();
    return body ? [{ from, text: body }] : [];
  }
  const out: { from: string | null; lines: string[] }[] = [];
  for (const line of lines) {
    const tag = TAG_LINE.exec(line);
    if (tag) out.push({ from: FROM.exec(tag[1]!)?.[1]?.replace(/^"|"$/g, "") ?? null, lines: [] });
    else if (out.length) out.at(-1)!.lines.push(line);
    else out.push({ from: null, lines: [line] });
  }
  return out.map((t) => ({ from: t.from, text: t.lines.join("\n").trim() })).filter((t) => t.text);
}

/** One line for a call: the command, the file, the pattern or the search, else its input. */
export function toolSummary(input: unknown): string {
  if (!isRecord(input)) return "";
  for (const field of ["command", "file_path", "notebook_path", "url", "query", "description"]) {
    const value = input[field];
    if (typeof value === "string" && value.trim()) return cut(value, SUMMARY_CHARS);
  }
  if (typeof input.pattern === "string") return cut(typeof input.path === "string" ? `${input.pattern} in ${input.path}` : input.pattern, SUMMARY_CHARS);
  if (typeof input.path === "string") return cut(input.path, SUMMARY_CHARS);
  const json = JSON.stringify(input);
  return json === "{}" ? "" : cut(json, SUMMARY_CHARS);
}

function resultText(content: unknown): string {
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
