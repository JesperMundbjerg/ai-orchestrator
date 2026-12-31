// What captures cost and made, per hold of the capture lease and per page comment, kept for good: the lease telemetry it
// comes from (leases.ts notes every grant with its wait, every report, and every end with how long it was held) is
// pruned. Nothing is measured here. A hold belongs to the comments its agent had marked working when the place was given;
// with none it stays its agent's and team's alone. One for several comments is one hold in every total.

import type { DatabaseSync } from "node:sqlite";
import type { TryCaptures } from "../../shared/pagecomments.ts";
import type { MetricsCaptures } from "../../shared/types.ts";
import { atomic } from "../store/atomic.ts";

type Row = Record<string, unknown>;
const num = (v: unknown): number | null => (v == null ? null : Number(v));
const ENDS = new Set(["release", "expire", "revoke"]);

/** What a hold was for, by the first word FysikLab's tool gives its reason (`visual-probe /take …`); null for any other. */
const KINDS: Record<string, string> = { "/probe": "still", "/filmstrip": "strip", "/motion-check": "motion check", "/take": "film" };
export function captureKind(reason: unknown): string | null {
  const word = /^visual-probe (\S+)/.exec(String(reason ?? ""))?.[1] ?? "";
  return Object.hasOwn(KINDS, word) ? KINDS[word]! : null;
}

export class CaptureLog {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  /** One lease note, after the lease's own commit. A hold given before these records began has no row, and nothing more of it is kept. */
  note(detail: Record<string, unknown>, at: string, teamOf: (agentId: string) => string | null): void {
    if (detail.resource !== "capture") return;
    const lease = String(detail.lease);
    if (detail.action === "grant") {
      const agent = String(detail.agentId);
      const team = teamOf(agent);
      atomic(this.db, () => {
        const hold = this.db.prepare("INSERT INTO capture_holds (lease_id, agent_id, agent_name, team_id, kind, granted_at, wait_ms) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(lease, agent, String(detail.holder), team, captureKind(detail.purpose), at, Number(detail.waitMs)).lastInsertRowid;
        // In its current round, by whoever marked it last. One whose fix is called and waits to land is no longer worked on.
        this.db.prepare(`INSERT INTO capture_hold_comments (hold_id, comment_id, round)
          SELECT ?, c.id, t.round FROM page_comments c JOIN page_comment_timing t ON t.comment_id = c.id AND t.work_agent = ?
          WHERE c.team_id = ? AND c.status = 'working' AND c.landing_commit IS NULL
            AND t.round = 1 + (SELECT COUNT(*) FROM page_comment_entries e WHERE e.comment_id = c.id AND e.kind = 'verdict' AND e.verdict = 'still-wrong')`).run(hold, agent, team);
      });
      return;
    }
    const ends = ENDS.has(String(detail.action));
    if (!ends && detail.action !== "report") return;
    // Reports and the release add up; a number none of them says stays unknown.
    this.db.prepare(`UPDATE capture_holds SET ${["pictures", "frames", "render_seconds"].map((c) => `${c} = coalesce(${c} + ?, ${c}, ?)`).join(", ")},
      kind = coalesce(?, kind), ended_at = coalesce(?, ended_at), held_ms = coalesce(?, held_ms) WHERE lease_id = ? AND ended_at IS NULL`)
      .run(...[detail.pictures, detail.frames, detail.renderSeconds].flatMap((v) => [num(v), num(v)]), captureKind(detail.purpose), ends ? at : null, ends ? Number(detail.heldMs) : null, lease);
  }
}

/** The sum of the values that are known, null when none is. */
const known = (values: readonly (number | null)[]): number | null => {
  const said = values.filter((v): v is number => v !== null);
  return said.length ? said.reduce((a, b) => a + b, 0) : null;
};

/** What a comment's captures cost, by round. */
export function commentCaptures(db: DatabaseSync, id: string): Map<number, TryCaptures> {
  const rows = db.prepare("SELECT k.round, h.* FROM capture_hold_comments k JOIN capture_holds h ON h.id = k.hold_id WHERE k.comment_id = ?").all(id) as Row[];
  const others = db.prepare(`SELECT COUNT(DISTINCT o.comment_id) AS n FROM capture_hold_comments k JOIN capture_hold_comments o ON o.hold_id = k.hold_id AND o.comment_id != k.comment_id
    WHERE k.comment_id = ? AND k.round = ?`);
  const out = new Map<number, TryCaptures>();
  for (const round of new Set(rows.map((r) => Number(r.round)))) {
    const holds = rows.filter((r) => Number(r.round) === round);
    out.set(round, {
      holds: holds.length, waitMs: holds.reduce((n, h) => n + Number(h.wait_ms), 0), usedMs: known(holds.map((h) => num(h.held_ms))),
      pictures: known(holds.map((h) => num(h.pictures))), frames: known(holds.map((h) => num(h.frames))),
      complete: holds.every((h) => h.ended_at != null && (h.pictures != null || h.frames != null)), sharedWith: Number((others.get(id, round) as Row).n),
    });
  }
  return out;
}

/** A hold as the metrics report counts it. */
export interface CaptureHold {
  agent: string;
  teamId: string | null;
  waitMs: number;
  usedMs: number | null;
  pictures: number | null;
  frames: number | null;
  /** It was for at least one page comment. */
  tied: boolean;
}

/** Every hold given in [from, to). */
export function readCaptures(db: DatabaseSync, from: number, to: number): CaptureHold[] {
  return (db.prepare(`SELECT h.*, EXISTS (SELECT 1 FROM capture_hold_comments k WHERE k.hold_id = h.id) AS tied
    FROM capture_holds h WHERE h.granted_at >= ? AND h.granted_at < ?`).all(new Date(from).toISOString(), new Date(to).toISOString()) as Row[])
    .map((h) => ({ agent: String(h.agent_name), teamId: h.team_id == null ? null : String(h.team_id), waitMs: Number(h.wait_ms), usedMs: num(h.held_ms),
      pictures: num(h.pictures), frames: num(h.frames), tied: Number(h.tied) === 1 }));
}

/** Holds summed, each once whatever number of comments it was for; those for no comment also by agent and team, most time first. */
export function captureTotals(holds: readonly CaptureHold[], teamName: (id: string) => string): MetricsCaptures {
  const by = new Map<string, CaptureHold[]>();
  for (const h of holds) if (!h.tied) { const key = JSON.stringify([h.teamId, h.agent]); by.set(key, [...(by.get(key) ?? []), h]); }
  return {
    holds: holds.length, waitMs: holds.reduce((n, h) => n + h.waitMs, 0), usedMs: known(holds.map((h) => h.usedMs)),
    pictures: known(holds.map((h) => h.pictures)), frames: known(holds.map((h) => h.frames)),
    unsaid: holds.filter((h) => h.usedMs !== null && h.pictures === null && h.frames === null).length,
    loose: [...by.values()].map((l) => ({ team: l[0]!.teamId === null ? null : teamName(l[0]!.teamId), agent: l[0]!.agent, holds: l.length, usedMs: known(l.map((h) => h.usedMs)) }))
      .sort((a, b) => (b.usedMs ?? 0) - (a.usedMs ?? 0) || a.agent.localeCompare(b.agent)),
  };
}
