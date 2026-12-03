// Advisory only: deterministic observations of stored messages, never a gate on sending.
// Pair state is durable so restarting the office neither forgets a streak nor repeats a notice: the streak in
// message_loops, what was said in the nudge ledger (`loop:<pair>`: stage 1 told the pair, stage 2 also the founder).
import type { DatabaseSync } from "node:sqlite";
import type { Message } from "../shared/types.ts";
import { Nudges } from "./nudges.ts";

// Four round trips in ten minutes, all under 300 characters, is enough to nudge a likely
// acknowledgment loop without treating a one-way burst or substantive work as a loop.
const TRIP = 8;
const WINDOW_MS = 10 * 60_000;
const SHORT_CHARS = 300;
type Episode = { sender_id: string; last_at: number; recent: string };
export type LoopNotice = { agentIds: [string, string]; text: string; escalate?: true };
const ESCALATION_MS = 30 * 60_000;

export class MessageLoops {
  private db: DatabaseSync;
  private nudges: Nudges;

  constructor(db: DatabaseSync, nudges = new Nudges(db)) {
    this.db = db;
    this.nudges = nudges;
  }

  /** Ends the pairs' episodes: their streak goes, and the notice may be said again (its last trip is kept for recurrence). */
  private end(pairs: string[], at: number): void {
    for (const pair of pairs) {
      this.db.prepare("DELETE FROM message_loops WHERE pair = ?").run(pair);
      this.nudges.resolve(`loop:${pair}`, at);
    }
  }

  /** Called inside the message's transaction, once per new message (not per delivery or Retry). */
  observe(message: Message): LoopNotice | null {
    const from = message.fromAgentId;
    // Founder/office messages, including our own notice, cannot feed back into the detector.
    if (!from || message.fromOffice || message.toFounder) return null;
    const at = Date.parse(message.createdAt);
    const cutoff = at - WINDOW_MS;
    this.end((this.db.prepare("SELECT pair FROM message_loops WHERE last_at < ?").all(cutoff) as Array<{ pair: string }>).map((r) => r.pair), at);
    const to = [...new Set(message.deliveries.map((d) => d.agentId))].filter((id) => id !== from);
    const pair = (recipient: string) => JSON.stringify([from, recipient].sort());
    const short = message.kind === "message" && message.text.length < SHORT_CHARS && !message.images.length && to.length === 1;
    if (!short) {
      // Work, longer text, images and group exchanges end the affected pair's episode.
      this.end(to.map(pair), at);
      return null;
    }
    const key = pair(to[0]!);
    const previous = this.db.prepare("SELECT * FROM message_loops WHERE pair = ?").get(key) as Episode | undefined;
    const said = this.nudges.get(`loop:${key}`);
    const warned = !!previous && !!said && said.resolvedAt == null;
    // A repeated sender breaks the alternating streak, but does not rearm a warned episode.
    // Only ten minutes of pair silence or substantive work rearms it, not a sliding window.
    const recent: number[] = previous && previous.sender_id !== from
      ? (JSON.parse(previous.recent) as number[]).filter((t) => t >= cutoff)
      : [];
    recent.push(at);
    const streak = recent.slice(-TRIP);
    const trip = !warned && streak.length >= TRIP;
    this.db.prepare(`INSERT INTO message_loops (pair, sender_id, last_at, recent, warned) VALUES (?, ?, ?, ?, 0)
      ON CONFLICT(pair) DO UPDATE SET sender_id = excluded.sender_id, last_at = excluded.last_at, recent = excluded.recent`)
      .run(key, from, at, JSON.stringify(streak));
    if (!trip) return null;
    const minutes = Math.max(1, Math.ceil((at - streak[0]!) / 60_000));
    // An episode that ended keeps its last trip (resolved, not forgotten): a trip within 30 minutes of it is a
    // recurrence, which the founder hears of once (stage 2) until more than 30 minutes pass between trips.
    const last = Nudges.saidAt(said);
    const recurring = last != null && at - last <= ESCALATION_MS;
    const escalate = recurring && said!.stage < 2;
    this.nudges.say(`loop:${key}`, { target: key, stage: recurring ? 2 : 1, at, cooldownMs: ESCALATION_MS });
    return {
      ...(escalate ? { escalate: true as const } : {}),
      agentIds: JSON.parse(key) as [string, string],
      text: `You two have traded ${streak.length} short messages in ${minutes} ${minutes === 1 ? "minute" : "minutes"}; stop replying to acknowledgments, continue the work.`,
    };
  }
}
