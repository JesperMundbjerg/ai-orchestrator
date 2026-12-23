// How long a command stood in line for our test queue, told by the suite that waits (scripts/lib/test-slot.ts) to whoever
// timed the command (src/cli/pipeline-check.ts), so a wait is neither a check's duration nor a reason to stop it. A file
// of lines named in the environment: the two are seldom parent and child, and either may be absent.
import { appendFileSync, readFileSync } from "node:fs";

export const WAITS_FILE = "INBOX_RUN_WAITS";

/** Says that this process waits from now; answers how to say that it no longer does. Never throws. */
export function sayWaiting(file = process.env[WAITS_FILE]): () => void {
  if (!file) return () => {};
  const id = `${process.pid}-${Date.now()}`;
  const line = (what: "from" | "to") => { try { appendFileSync(file, `${what} ${id} ${process.pid} ${Date.now()}\n`); } catch { /* nobody times it any more */ } };
  line("from");
  let over = false;
  return () => { if (!over) { over = true; line("to"); } };
}

const lives = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; } };

/** Milliseconds waited so far, two waits at once counted once. A wait whose process is gone without a word counts for nothing. */
export function waitedMs(file: string, now = Date.now()): number {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { return 0; }
  const waits = new Map<string, { from: number; to: number }>();
  for (const line of text.split("\n")) {
    const [what, id, pid, at] = line.split(" ");
    if (what === "from") waits.set(id!, { from: Number(at), to: lives(Number(pid)) ? now : Number(at) });
    else if (what === "to" && waits.has(id!)) waits.get(id!)!.to = Number(at);
  }
  let total = 0, until = 0;
  for (const w of [...waits.values()].sort((a, b) => a.from - b.from)) { total += Math.max(0, w.to - Math.max(w.from, until)); until = Math.max(until, w.to); }
  return total;
}
