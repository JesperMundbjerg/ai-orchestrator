// Who the office can call gone while herdr does not answer. It runs its own sessions, so it knows by itself when one of those
// has ended; whether an agent in a terminal still runs only herdr can say. So each agent's record keeps where it was last
// seen running (`world_agents.ran_in`, written by the roster), and silence from herdr leaves only the others in doubt.
// herdr may stay closed for good, so that doubt has an end (`Whereabouts`): nothing outlives the Mac's restart, herdr never
// knew of a session that had no pane, and for the rest the Mac's own processes are asked.

import type { DatabaseSync } from "node:sqlite";
import type { AgentSource } from "./agent-source.ts";
import { sessionKey } from "./db.ts";
import { Desktops } from "./desktop.ts";
import { desktopIdentity, splitIdentity } from "./identity.ts";
import { type RunningClaude, workingIn } from "./sdk/restart-mark.ts";

type Source = Pick<AgentSource, "available"> | null | undefined;
type Row = Record<string, unknown>;

const NOBODY: ReadonlySet<string> = new Set();
/** A session outside herdr that called the office within this long may be idle between turns: it is never settled here. */
const TALKING_MS = 24 * 60 * 60 * 1000;

/** Everyone not last seen in the office, and one whose session the office has not taken up again yet (it has just started). */
const IN_DOUBT = `SELECT a.id, a.identity, a.ran_at, a.last_seen_at,
    a.id IN (SELECT s.agent_id FROM sdk_sessions s WHERE s.agent_id IS NOT NULL AND s.state NOT IN ('ended', 'cut')) AS ours
  FROM world_agents a WHERE a.ran_in IS NOT 'office' OR ours`;

/**
 * The agents that may run without the office seeing it: nobody while herdr answers (or there is none configured); otherwise
 * everyone in doubt. This is the rule before the Mac has been asked anything (`Whereabouts` narrows it).
 */
export function mayRunUnseen(db: DatabaseSync, source: Source): ReadonlySet<string> {
  if (!source || source.available()) return NOBODY;
  return new Set((db.prepare(IN_DOUBT).all() as Row[]).map((r) => String(r.id)));
}

export interface WhereaboutsDeps {
  now?: () => Date;
  /** When the Mac last started (ms since the epoch); null when it cannot be read. */
  bootedAt: () => Promise<number | null>;
  /** Every claude that runs on this Mac; null when the list cannot be read. */
  claudes: () => Promise<RunningClaude[] | null>;
  /** Who may run unseen changed. */
  onChange?: () => void;
}

export class Whereabouts {
  private db: DatabaseSync;
  private source: Source;
  private deps: WhereaboutsDeps;
  private desktops: Desktops;
  /** What the Mac said last; null before it has, and whenever its start time could not be read: then nobody is settled. */
  private mac: { bootedAt: string; notRunning: ReadonlySet<string> } | null = null;
  private asking: Promise<void> | null = null;

  constructor(db: DatabaseSync, source: Source, deps: WhereaboutsDeps) {
    this.db = db;
    this.source = source;
    this.deps = deps;
    this.desktops = new Desktops(db, deps.now ?? (() => new Date()));
  }

  /** `mayRunUnseen`, less everyone settled. It reads the records and what the Mac said last, and waits for nothing. */
  unseen(): ReadonlySet<string> {
    const mac = this.mac;
    if (!mac || !this.source || this.source.available()) return mayRunUnseen(this.db, this.source);
    const talking = this.talking();
    return new Set(this.doubted().filter((r) => r.ours || talking.has(String(r.identity)) || (!this.settled(r, mac.bootedAt) && !mac.notRunning.has(String(r.id)))).map((r) => String(r.id)));
  }

  /** Asks the Mac again, off any request's path (at start and with the sweep). While herdr answers it is not asked, and what it said is forgotten. */
  refresh(): Promise<void> {
    return this.asking ??= this.ask().finally(() => { this.asking = null; });
  }

  /** herdr answers again: who runs is its to say, and an old answer of the Mac's must not outlast it. */
  forget(): void {
    this.mac = null;
  }

  private async ask(): Promise<void> {
    if (!this.source || this.source.available()) return this.forget();
    const boot = await this.deps.bootedAt().catch(() => null);
    const bootedAt = boot === null ? null : new Date(boot).toISOString();
    const notRunning = new Set<string>();
    if (bootedAt) {
      const talking = this.talking();
      const open = this.doubted().filter((r) => !r.ours && !talking.has(String(r.identity)) && !this.settled(r, bootedAt));
      const claudes = open.length ? await this.deps.claudes().catch(() => null) : null;
      if (claudes) for (const r of open) if (await this.gone(r, claudes)) notRunning.add(String(r.id));
    }
    if (this.source.available()) return this.forget();
    const before = this.unseen();
    this.mac = bootedAt ? { bootedAt, notRunning } : null;
    const after = this.unseen();
    if (after.size !== before.size || [...after].some((id) => !before.has(id))) this.deps.onChange?.();
  }

  private doubted(): Row[] {
    return this.db.prepare(IN_DOUBT).all() as Row[];
  }

  /** Settled by the records alone: it never had a pane, or was last seen before the Mac started. */
  private settled(r: Row, bootedAt: string): boolean {
    return !r.ran_at || (!!r.last_seen_at && String(r.last_seen_at) < bootedAt);
  }

  private talking(): Set<string> {
    const since = (this.deps.now?.() ?? new Date()).getTime() - TALKING_MS;
    return new Set(this.desktops.list().filter((d) => d.listening || Date.parse(d.lastSpokeAt) >= since).map((d) => desktopIdentity(d.harness, d.cwd, d.sessionId)));
  }

  /**
   * Whether no claude on the Mac can be this agent. One can when it says it has the agent's conversation, or works in its
   * checkout and has no conversation known to be someone else's (a /clear gives an agent a new one herdr never told of).
   * Only claude says what it runs, so an agent on another harness stays unknown.
   */
  private async gone(r: Row, claudes: RunningClaude[]): Promise<boolean> {
    const [harness, cwd] = splitIdentity(String(r.identity));
    if (harness !== "claude" || !cwd) return false;
    const own = this.db.prepare("SELECT session_key FROM world_agent_sessions WHERE agent_id = ?").get(String(r.id))?.session_key;
    const others = new Set([
      ...this.db.prepare("SELECT session_key AS k FROM world_agent_sessions WHERE agent_id != ?").all(String(r.id)).map((x) => String(x.k)),
      ...this.db.prepare("SELECT session_id AS s FROM sdk_sessions WHERE session_id IS NOT NULL").all().map((x) => sessionKey("claude", String(x.s))),
    ]);
    for (const c of claudes) {
      const keys = c.sessions.map((s) => sessionKey("claude", s));
      if (own && keys.includes(String(own))) return false;
      if (keys.some((k) => others.has(k))) continue;
      if (await workingIn(c, cwd)) return false;
    }
    return true;
  }
}
