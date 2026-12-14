// Sessions outside herdr (a Claude Code desktop session) that said hello: which exist, when each last called, and whether it is
// collecting its messages live. The office never starts, replaces or offers to replace such a session as a team's lead: it is idle
// between turns, not gone. Who such a session is as an agent is decided by the roster; this keeps only what is recorded about it.

import type { DatabaseSync } from "node:sqlite";
import type { Harness, SessionInput, WorldAgent } from "../shared/types.ts";
import { desktopIdentity } from "./identity.ts";
import { atomic } from "./store/atomic.ts";

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));

/** How often a desktop session's "last spoke" time is written while it keeps calling: hooks call several times a second. */
const SPOKE_WRITE_MS = 10_000;
/** A desktop session that collected its messages live within this window counts as running (as a task's live reply listener, inbox.ts). */
const DESKTOP_LISTENER_FRESH_MS = 15_000;

export interface DesktopSession { harness: Harness; sessionId: string; cwd: string; lastSpokeAt: string; listening: boolean }

export class Desktops {
  private db: DatabaseSync;
  private now: () => Date;

  constructor(db: DatabaseSync, now: () => Date) {
    this.db = db;
    this.now = now;
  }

  /** Every session outside herdr that said hello, however long ago: which of them are on the floor is the roster's rule. */
  list(): DesktopSession[] {
    const now = this.now().getTime();
    return (this.db.prepare("SELECT harness, session_id, cwd, last_spoke_at, listener_seen_at FROM desktop_sessions ORDER BY registered_at").all() as Row[])
      .map((r) => ({ harness: str(r.harness) as Harness, sessionId: str(r.session_id), cwd: str(r.cwd), lastSpokeAt: str(r.last_spoke_at),
        listening: r.listener_seen_at != null && now - Date.parse(str(r.listener_seen_at)) < DESKTOP_LISTENER_FRESH_MS }));
  }

  find(session: SessionInput): DesktopSession | null {
    if (!session.harness || !session.sessionId) return null;
    return this.list().find((d) => d.harness === session.harness && d.sessionId === session.sessionId) ?? null;
  }

  /**
   * Notes that a desktop session called the office now (at most every few seconds: hooks call often). True when it wrote:
   * a session offline long enough has left the floor (roster.ts OFFLINE_MS), and this call brings it back.
   */
  spoke(d: { harness: Harness; sessionId: string; lastSpokeAt: string }): boolean {
    const now = this.now();
    if (now.getTime() - Date.parse(d.lastSpokeAt) < SPOKE_WRITE_MS) return false;
    this.db.prepare("UPDATE desktop_sessions SET last_spoke_at = ? WHERE harness = ? AND session_id = ?").run(now.toISOString(), d.harness, d.sessionId);
    return true;
  }

  /**
   * When an agent that is a desktop session (said hello, no herdr pane) last called the office; null for anyone else.
   * The office never starts, replaces or offers to replace such a session as a team's lead: it is idle between turns, not gone.
   */
  spokeAt(agent: Pick<WorldAgent, "identity" | "paneId">): string | null {
    if (agent.paneId) return null;
    return this.list().find((d) => desktopIdentity(d.harness, d.cwd, d.sessionId) === agent.identity)?.lastSpokeAt ?? null;
  }

  /** Records a session that said hello. Saying hello is running again: someone you removed comes back, as one that runs in herdr does. */
  register(session: { harness: Harness; sessionId: string; cwd: string }): void {
    const at = this.now().toISOString();
    this.db.prepare("INSERT INTO desktop_sessions (harness, session_id, cwd, registered_at, last_spoke_at) VALUES (?, ?, ?, ?, ?)")
      .run(session.harness, session.sessionId, session.cwd, at, at);
    this.db.prepare("UPDATE world_agents SET removed = 0 WHERE identity = ?").run(desktopIdentity(session.harness, session.cwd, session.sessionId));
  }

  /**
   * Records a known session at another folder and keeps its agent: the agent's record is re-keyed to the new identity, so
   * its id, name, team and seat stay. A record already at `cwd`, or a session that never said hello, is left alone.
   */
  move(session: { harness: Harness; sessionId: string }, cwd: string): void {
    const d = this.find(session);
    if (!d || d.cwd === cwd) return;
    atomic(this.db, () => {
      this.db.prepare("UPDATE desktop_sessions SET cwd = ? WHERE harness = ? AND session_id = ?").run(cwd, d.harness, d.sessionId);
      this.db.prepare("UPDATE world_agents SET identity = ? WHERE identity = ?").run(desktopIdentity(d.harness, cwd, d.sessionId), desktopIdentity(d.harness, d.cwd, d.sessionId));
    });
  }

  /** The session collected its messages live just now: it counts as running for a few seconds. */
  listened(d: { harness: Harness; sessionId: string }): void {
    this.db.prepare("UPDATE desktop_sessions SET listener_seen_at = ? WHERE harness = ? AND session_id = ?").run(this.now().toISOString(), d.harness, d.sessionId);
  }

  /** The sessions listening live, as one string that changes when one starts or stops. */
  listeningKey(): string {
    return this.list().filter((d) => d.listening).map((d) => `${d.harness}\0${d.sessionId}`).join("\n");
  }
}
