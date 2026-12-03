// The office's reminders, in one durable ledger (`nudges`, migration 31): what was said about what, to whom, at which
// stage, and when the next may be said. Every "remind X when Y" asks the ledger instead of keeping its own latch, so
// all of them behave alike across a restart (the ledger is the database, read afresh by every instance) and the rules
// for reminders that overlap live here, in one place (OVERLAPS).
//
// A nudge is one episode about one subject: its `key`, `<kind>:<subject>` (`unlanded:/work/repo-atoms`). Each stage
// said is recorded BEFORE it is sent, inside the caller's transaction, so a failure cannot repeat one and a rollback
// cannot keep a latch whose message never went out.
//
//   stage        how many stages of this episode have been said (1 the first; escalations count on)
//   next_at      when the next may be said; NULL: not again until the episode is resolved (a latch)
//   cooldown_ms  the wait next_at was set from, so when the last stage was said is next_at - cooldown_ms
//   resolved_at  the episode is over (its condition ended); the next one starts again at stage 1
//
// Detection stays with each mechanism (what an episode is, when a stage is due): the ledger holds only what was said.
import type { DatabaseSync } from "node:sqlite";

export interface Nudge {
  key: string;
  /** Who heard the last stage: an agent's id, a team's, "founder", or "" for nobody (a stage passed over). */
  target: string;
  stage: number;
  nextAt: number | null;
  cooldownMs: number | null;
  resolvedAt: number | null;
}

/**
 * Reminders that say the same thing as another one already running: while a nudge of a kind on the right is open
 * for the same subject, the kind on the left is not said. An unlanded reminder (land it: the agent, its lead, then
 * the founder) covers the unpresented-commits one (show it): landing clears the unpresented count anyway, since
 * work on the base branch is not counted, so the lead hears one thing at a time about one worktree.
 */
export const OVERLAPS: Readonly<Record<string, readonly string[]>> = {
  unpresented: ["unlanded"],
};

interface Row { key: string; target: string; stage: number; next_at: number | null; cooldown_ms: number | null; resolved_at: number | null }

const nudge = (r: Row): Nudge => ({
  key: r.key, target: r.target, stage: Number(r.stage),
  nextAt: r.next_at == null ? null : Number(r.next_at),
  cooldownMs: r.cooldown_ms == null ? null : Number(r.cooldown_ms),
  resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at),
});

/** How long an episode that is over is kept: long enough for every recurrence rule that reads one (loops: 30 min). */
export const KEEP_RESOLVED_MS = 24 * 3_600_000;

export class Nudges {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** The nudge under this key, open or over; null when nothing was ever said (or it was pruned). */
  get(key: string): Nudge | null {
    const r = this.db.prepare("SELECT * FROM nudges WHERE key = ?").get(key) as Row | undefined;
    return r ? nudge(r) : null;
  }

  /** The nudge's episode if it is still open (not resolved). */
  open(key: string): Nudge | null {
    const n = this.get(key);
    return n && n.resolvedAt == null ? n : null;
  }

  /** When its last stage was said, if its cooldown records it. */
  static saidAt(n: Nudge | null): number | null {
    return n && n.nextAt != null && n.cooldownMs != null ? n.nextAt - n.cooldownMs : null;
  }

  /** Whether the next stage may be said now: nothing open, or its cooldown has run out. A latch is never due while open. */
  due(key: string, now: number): boolean {
    const n = this.get(key);
    return !n || n.resolvedAt != null || (n.nextAt != null && n.nextAt <= now);
  }

  /**
   * Records a stage as said at `at`, before it is sent: `cooldownMs` until another may be, or null for not again in
   * this episode. Opens the episode if it was over.
   */
  say(key: string, said: { target: string; stage: number; at: number; cooldownMs: number | null }): void {
    const nextAt = said.cooldownMs == null ? null : said.at + said.cooldownMs;
    this.db.prepare(`INSERT INTO nudges (key, target, stage, next_at, cooldown_ms, resolved_at) VALUES (?, ?, ?, ?, ?, NULL)
      ON CONFLICT(key) DO UPDATE SET target = excluded.target, stage = excluded.stage, next_at = excluded.next_at,
        cooldown_ms = excluded.cooldown_ms, resolved_at = NULL`).run(key, said.target, said.stage, nextAt, said.cooldownMs);
  }

  /** The episode is over: the next one starts at stage 1. What it said is kept for a while (recurrence, prune). */
  resolve(key: string, at: number): void {
    this.db.prepare("UPDATE nudges SET resolved_at = ? WHERE key = ? AND resolved_at IS NULL").run(at, key);
  }

  /** Forgets a nudge entirely: its subject starts over as if nothing had been said. */
  forget(key: string): void {
    this.db.prepare("DELETE FROM nudges WHERE key = ?").run(key);
  }

  /** The subjects of a kind whose episode is open. */
  openSubjects(kind: string): string[] {
    const prefix = `${kind}:`;
    return (this.db.prepare("SELECT key FROM nudges WHERE substr(key, 1, ?) = ? AND resolved_at IS NULL").all(prefix.length, prefix) as Array<{ key: string }>)
      .map((r) => r.key.slice(prefix.length));
  }

  /** Whether a reminder of `kind` about `subject` stays unsaid because one that covers it is open (OVERLAPS). */
  quiet(kind: string, subject: string): boolean {
    return (OVERLAPS[kind] ?? []).some((by) => {
      const n = this.open(`${by}:${subject}`);
      return !!n && n.stage >= 1;
    });
  }

  /** The sweep's job: episodes over for longer than KEEP_RESOLVED_MS whose cooldown has run out are forgotten. */
  prune(now: number): number {
    return Number(this.db.prepare(`DELETE FROM nudges WHERE resolved_at IS NOT NULL AND resolved_at < ?
      AND (next_at IS NULL OR next_at < ?)`).run(now - KEEP_RESOLVED_MS, now).changes);
  }
}

export const nudgeKey = (kind: string, subject: string) => `${kind}:${subject}`;
