// What a permission request is about, for its Needs-you card: the command and where it runs, the change an edit would make
// as a diff the office computes from the tool's input against the file as it is on disk now, an MCP call's server, tool and
// arguments, or else the input itself. Pure apart from reading the one file an edit names; never written to, never run.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { PermissionAction } from "../../shared/types.ts";

/** Past this the card says the file is too large to diff, rather than the office reading it. */
const FILE_LIMIT = 2 * 1024 * 1024;
const DIFF_LIMIT = 200_000;
const INPUT_LIMIT = 20_000;
const CONTEXT = 3;
/** Past this many edits the middle of a change is shown as removed then added, rather than searched for longer. */
const MAX_EDITS = 2000;

export function renderAction(toolName: string, input: Record<string, unknown>, cwd: string, mcpServer: { name: string } | null = null): PermissionAction {
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  if (toolName === "Bash" && str(input.command) !== null) return { kind: "command", command: str(input.command)!, description: str(input.description), cwd };
  if ((toolName === "Edit" || toolName === "Write" || toolName === "MultiEdit") && str(input.file_path)) return editAction(toolName, input, cwd);
  if (toolName.startsWith("mcp__")) {
    const server = mcpServer?.name ?? toolName.split("__")[1] ?? "";
    const prefix = `mcp__${server}__`;
    return { kind: "mcp", server, tool: toolName.startsWith(prefix) ? toolName.slice(prefix.length) : toolName, input: shown(input) };
  }
  return { kind: "input", input: shown(input) };
}

function shown(input: unknown): string {
  const text = JSON.stringify(input, null, 2) ?? "";
  return text.length > INPUT_LIMIT ? `${text.slice(0, INPUT_LIMIT)}\n… (cut at ${INPUT_LIMIT} characters)` : text;
}

interface Replacement {
  old: string;
  new: string;
  all: boolean;
}

function editAction(toolName: string, input: Record<string, unknown>, cwd: string): PermissionAction {
  const path = resolve(cwd, String(input.file_path));
  // Inside the session's folder, the path from there; anywhere else, in full, so it is never mistaken for one inside.
  // Compared as the disk resolves both (claude may name /private/var/… for a folder the office knows as /var/…).
  const inside = relative(real(cwd), real(path));
  const label = inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside : path;
  const read = readText(path);
  if (read !== null && typeof read === "object") return { kind: "edit", path: label, diff: "", truncated: false, note: read.note };
  const before = read;

  if (toolName === "Write") {
    const content = typeof input.content === "string" ? input.content : "";
    return { kind: "edit", path: label, ...unifiedDiff(label, before ?? "", content), note: before === null ? "a new file" : null };
  }
  const edits: Replacement[] = toolName === "MultiEdit"
    ? (Array.isArray(input.edits) ? input.edits : []).map((e: Record<string, unknown>) => ({ old: String(e?.old_string ?? ""), new: String(e?.new_string ?? ""), all: e?.replace_all === true }))
    : [{ old: String(input.old_string ?? ""), new: String(input.new_string ?? ""), all: input.replace_all === true }];
  let after = before ?? "";
  for (const edit of edits) {
    const next = edit.old === "" && after === "" ? edit.new : replace(after, edit);
    if (next === null) {
      // The text to replace is not in the file as it is now (the edit would fail): show the change the tool was given.
      const given = edits.map((e) => unifiedDiff(label, e.old, e.new).diff).join("\n");
      return { kind: "edit", path: label, diff: given, truncated: false, note: "the text to replace is not in the file as it is now; this is the change as asked" };
    }
    after = next;
  }
  return { kind: "edit", path: label, ...unifiedDiff(label, before ?? "", after), note: before === null ? "a new file" : null };
}

/** `path` with its symlinks resolved: the deepest existing folder's real path, and the rest as given. */
function real(path: string): string {
  const rest: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync(at), ...rest.reverse());
    } catch {
      if (dirname(at) === at) return path;
      rest.push(basename(at));
    }
  }
}

/** The file's text; null when there is no such file; a note when it cannot be shown. */
function readText(path: string): string | null | { note: string } {
  try {
    const size = statSync(path).size;
    if (size > FILE_LIMIT) return { note: `the file is ${Math.round(size / 1024)} KiB, too large to show a diff` };
    const bytes = readFileSync(path);
    if (bytes.includes(0)) return { note: "a binary file: no diff shown" };
    return bytes.toString("utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    return { note: `the file cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"})` };
  }
}

/** Replaces literally (no `$` patterns): the first occurrence, or every one. Null when the text is not there. */
function replace(text: string, edit: Replacement): string | null {
  if (edit.old === "") return null;
  const at = text.indexOf(edit.old);
  if (at < 0) return null;
  if (edit.all) return text.split(edit.old).join(edit.new);
  return text.slice(0, at) + edit.new + text.slice(at + edit.old.length);
}

type Op = [kind: " " | "-" | "+", line: string];

/** A unified diff of two texts, with three lines of context; cut (and said so) past 200,000 characters. */
export function unifiedDiff(label: string, before: string, after: string): { diff: string; truncated: boolean } {
  if (before === after) return { diff: "", truncated: false };
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const middleA = a.slice(start, endA);
  const middleB = b.slice(start, endB);
  const middle = myers(middleA, middleB) ?? [...middleA.map((l): Op => ["-", l]), ...middleB.map((l): Op => ["+", l])];
  const ops: Op[] = [...a.slice(0, start).map((l): Op => [" ", l]), ...middle, ...a.slice(endA).map((l): Op => [" ", l])];

  // git's a/ and b/ go before a path from the session's folder; a full path stands as it is.
  const [from, to] = isAbsolute(label) ? [label, label] : [`a/${label}`, `b/${label}`];
  const out: string[] = [`--- ${from}`, `+++ ${to}`];
  let i = 0;
  let oldLine = 1;
  let newLine = 1;
  const advance = (op: Op) => {
    if (op[0] !== "+") oldLine++;
    if (op[0] !== "-") newLine++;
  };
  while (i < ops.length) {
    if (ops[i]![0] === " ") {
      advance(ops[i]!);
      i++;
      continue;
    }
    // A hunk: up to CONTEXT lines before the change, then changes and runs of context no longer than 2 × CONTEXT.
    let from = i;
    let back = 0;
    while (from > 0 && back < CONTEXT && ops[from - 1]![0] === " ") {
      from--;
      back++;
    }
    let to = i;
    for (;;) {
      while (to < ops.length && ops[to]![0] !== " ") to++;
      let run = 0;
      while (to + run < ops.length && ops[to + run]![0] === " ") run++;
      if (to + run < ops.length && run <= 2 * CONTEXT) to += run;
      else {
        to += Math.min(run, CONTEXT);
        break;
      }
    }
    const hunk = ops.slice(from, to);
    const oldStart = oldLine - back;
    const newStart = newLine - back;
    const oldCount = hunk.filter((op) => op[0] !== "+").length;
    const newCount = hunk.filter((op) => op[0] !== "-").length;
    out.push(`@@ -${oldCount ? oldStart : oldStart - 1},${oldCount} +${newCount ? newStart : newStart - 1},${newCount} @@`);
    for (const op of hunk) out.push(`${op[0]}${op[1]}`);
    for (let j = i; j < to; j++) advance(ops[j]!);
    i = to;
  }
  // Texts that differ only in a final newline have no line to show.
  const diff = out.length > 2 ? out.join("\n") : "";
  return diff.length > DIFF_LIMIT ? { diff: `${diff.slice(0, DIFF_LIMIT)}\n… (cut)`, truncated: true } : { diff, truncated: false };
}

/** A text's lines; a final newline ends the last line rather than starting an empty one. */
function lines(text: string): string[] {
  if (text === "") return [];
  const out = text.split("\n");
  if (out[out.length - 1] === "") out.pop();
  return out;
}

/** Myers' shortest edit script between two line lists; null past MAX_EDITS. */
function myers(a: string[], b: string[]): Op[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_EDITS);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b, off);
    }
  }
  return null;
}

function backtrack(trace: Int32Array[], a: string[], b: string[], off: number): Op[] {
  const ops: Op[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? k + 1 : k - 1;
    const prevX = v[off + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push([" ", a[x - 1]!]);
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) ops.push(["+", b[prevY]!]);
      else ops.push(["-", a[prevX]!]);
    }
    x = prevX;
    y = prevY;
  }
  return ops.reverse();
}
