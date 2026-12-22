// Session-only control. No terminal commands: a live integration advertises and applies it.
import { randomUUID } from "node:crypto";
import type { AgentEffort, Capabilities, EffortReport, Harness, WorldAgent } from "../shared/types.ts";
import { InboxError } from "./errors.ts";

interface SessionEffort { value: AgentEffort; levels: string[]; seen: number; requested: number }
const FRESH = 15_000;
export const EFFORT_TIMEOUT_MS = 30_000;
export const isEffortLevel = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z0-9_-]{0,23}$/.test(v);
const level = isEffortLevel;

/**
 * Tells a lead which of its team the office itself brought down to their model's highest effort (crewtree.ts
 * `carriedEffort`), itself included. Those within `waitMs` of each other go in one line, and so do all an office restart
 * finds (`gather`), however long its sessions take to come back. Never said again for a session that stays as it was brought down: its record has the new level.
 */
export class LoweredEfforts {
  private waiting = new Map<string, string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private gathering = false;
  private readonly o: { agents: () => Pick<WorldAgent, "id" | "name" | "teamId" | "role" | "paneId">[]; tell: (leadId: string, text: string) => void; log: (line: string) => void; waitMs?: number };
  constructor(o: LoweredEfforts["o"]) { this.o = o; }

  /** `who`: the agent's id, or the handle of its session. `how`: "at high effort, not max as before (…)". */
  add(who: string, how: string): void {
    this.waiting.set(who, how);
    this.wait();
  }

  /** Keeps what comes until `work` (the office's own start) is done. */
  gather(work: Promise<unknown>): void {
    this.gathering = true;
    const done = () => { this.gathering = false; this.wait(); };
    work.then(done, done);
  }

  private wait(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.gathering || !this.waiting.size) return;
    this.timer = setTimeout(() => this.flush(), this.o.waitMs ?? 2_000);
    this.timer.unref();
  }

  /** Says what waits now: at the end of the wait, and as the office stops. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const waiting = [...this.waiting];
    this.waiting.clear();
    if (!waiting.length) return;
    const agents = this.o.agents();
    const byLead = new Map<string, Map<string, string[]>>();
    for (const [id, how] of waiting) {
      const agent = agents.find((a) => a.id === id || a.paneId === id);
      const lead = agent?.role === "lead" ? agent : agent?.teamId ? agents.find((a) => a.teamId === agent.teamId && a.role === "lead") : undefined;
      if (!agent || !lead) { this.o.log(`effort: ${agent?.name ?? id} runs ${how}; it has no lead to tell`); continue; }
      const hows = byLead.get(lead.id) ?? new Map<string, string[]>();
      hows.set(how, [...(hows.get(how) ?? []), agent.name]);
      byLead.set(lead.id, hows);
    }
    for (const [lead, hows] of byLead) {
      this.o.tell(lead, `The office brought down the effort on your team; nothing to do. ${[...hows].map(([how, names]) => `Now ${how}: ${names.join(", ")}.`).join(" ")}`);
    }
  }
}

export class Efforts {
  private sessions = new Map<string, SessionEffort>();
  private key(harness: Harness, session: string) { return `${harness}:${session}`; }

  report(harness: Harness, session: string, report: EffortReport, now: number): boolean {
    if (!report || !level(report.current) || !Array.isArray(report.levels) || !report.levels.length || report.levels.length > 20 || !report.levels.every(level)) return false;
    const key = this.key(harness, session);
    const old = this.sessions.get(key);
    const before = JSON.stringify(old?.value);
    const entry = old ?? { value: { current: null, request: null }, levels: [], seen: now, requested: 0 };
    this.expire(entry, now);
    entry.value.current = report.current;
    const changedLevels = JSON.stringify(entry.levels) !== JSON.stringify(report.levels);
    entry.levels = [...new Set(report.levels)];
    entry.seen = now;
    const request = entry.value.request;
    // Only an explicit acknowledgement of this request confirms it. A coincidental level event does not.
    if (request?.state === "pending" && report.result?.id === request.id) {
      const error = (typeof report.result.error === "string" ? report.result.error.slice(0, 2000) : undefined) || (report.current !== request.level ? `Session applied ${report.current}, not ${request.level}` : undefined);
      request.state = error ? "failed" : "confirmed";
      if (error) request.error = error;
    }
    this.sessions.set(key, entry);
    return changedLevels || before !== JSON.stringify(entry.value);
  }

  /**
   * A session the office runs itself, whose effort the office holds (a Claude session in the office: no integration reports
   * for it): said again each time the office looks, so it is fresh while the session runs. A change to it is applied by the
   * office and settled at once by `settle`, never fetched by `pending`.
   */
  held(harness: Harness, session: string, current: string | null, levels: string[], now: number): void {
    if (!levels.length || !levels.every(level) || (current !== null && !level(current))) return;
    const key = this.key(harness, session);
    const entry = this.sessions.get(key) ?? { value: { current: null, request: null }, levels: [], seen: now, requested: 0 };
    this.expire(entry, now);
    entry.value.current = current;
    entry.levels = [...new Set(levels)];
    entry.seen = now;
    this.sessions.set(key, entry);
  }

  /** The office's answer to a held session's request: the session took the level, or `error` says why not. Its level is the office's to say again (`held`). */
  settle(harness: Harness, session: string, id: string, error: string | null): void {
    const entry = this.sessions.get(this.key(harness, session));
    const request = entry?.value.request;
    if (!entry || request?.state !== "pending" || request.id !== id) return;
    request.state = error ? "failed" : "confirmed";
    if (error) request.error = error.slice(0, 2000);
  }

  /**
   * `observed` is the level read from the session's own transcript (a Claude session in a terminal; null when it does not
   * say): shown, and never a control. No integration reports for such a session, so what the office held before it moved
   * to a terminal is not said for it any more.
   */
  view(harness: Harness, session: string | null, now: number, observed?: string | null): { capabilities: Pick<Capabilities, "changeEffort" | "effortUnavailable">; effort?: AgentEffort } {
    const entry = session ? this.sessions.get(this.key(harness, session)) : undefined;
    if (!entry || (observed !== undefined && now - entry.seen >= FRESH)) return {
      capabilities: harness === "claude" ? { effortUnavailable: "Effort control unavailable: the installed command also changes your defaults, not just this session." } : {},
      ...(observed !== undefined ? { effort: { current: observed, request: null } } : {}),
    };
    this.expire(entry, now);
    return {
      capabilities: now - entry.seen < FRESH ? { changeEffort: { levels: entry.levels } } : { effortUnavailable: "Effort integration disconnected" },
      effort: structuredClone(entry.value),
    };
  }

  request(harness: Harness, session: string, wanted: unknown, now: number): AgentEffort {
    const entry = this.sessions.get(this.key(harness, session));
    if (!entry || now - entry.seen >= FRESH) throw new InboxError(409, "this session cannot change effort through a live integration");
    if (!level(wanted) || !entry.levels.includes(wanted)) throw new InboxError(400, "unsupported effort level");
    this.expire(entry, now);
    if (entry.value.request?.state === "pending") throw new InboxError(409, "an effort change is already pending");
    entry.value.request = { id: randomUUID(), level: wanted, state: "pending" };
    entry.requested = now;
    return structuredClone(entry.value);
  }

  pending(harness: Harness, session: string, now: number): { id: string; level: string } | null {
    const entry = this.sessions.get(this.key(harness, session));
    if (!entry) return null;
    this.expire(entry, now);
    const request = entry.value.request;
    return request?.state === "pending" ? { id: request.id, level: request.level } : null;
  }

  private expire(entry: SessionEffort, now: number) {
    if (entry.value.request?.state === "pending" && now - entry.requested >= EFFORT_TIMEOUT_MS) {
      entry.value.request.state = "failed";
      entry.value.request.error = "Session did not confirm the change within 30 seconds";
    }
  }
}
