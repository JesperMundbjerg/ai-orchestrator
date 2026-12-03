// herdr's event socket: newline-delimited JSON (test/fixtures/upstream/herdr-0.9.1/events.jsonl).
// A socket chunk can end mid-line or mid-character; the framer keeps the rest for the next chunk.
import { StringDecoder } from "node:string_decoder";

/**
 * `error`: herdr refused (or sent something unreadable), so the subscription is dropped and polling
 * takes over. `started`: the subscription is live. `event`: a pane or status change. `unknown`: a
 * readable line of no known shape; it is still taken as a reason to re-read the agent list.
 */
export type HerdrEventLine = { kind: "error" } | { kind: "started" } | { kind: "event"; event: string } | { kind: "unknown" };

export class HerdrEventFrames {
  private decoder = new StringDecoder("utf8");
  private buffer = "";

  /** The complete lines this chunk finishes, in order. */
  push(chunk: Buffer | string): string[] {
    this.buffer += typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    const lines: string[] = [];
    for (let end = this.buffer.indexOf("\n"); end >= 0; end = this.buffer.indexOf("\n")) {
      lines.push(this.buffer.slice(0, end));
      this.buffer = this.buffer.slice(end + 1);
    }
    return lines;
  }
}

export function readHerdrEvent(line: string): HerdrEventLine {
  let message: { result?: { type?: unknown }; error?: unknown; event?: unknown };
  try {
    message = JSON.parse(line);
  } catch {
    return { kind: "error" };
  }
  if (!message || typeof message !== "object") return { kind: "unknown" };
  if (message.error) return { kind: "error" };
  if (message.result?.type === "subscription_started") return { kind: "started" };
  return typeof message.event === "string" ? { kind: "event", event: message.event } : { kind: "unknown" };
}
