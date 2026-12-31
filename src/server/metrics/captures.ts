// What captures cost and made, per hold of the capture lease and per page comment, kept for good: the lease telemetry it
// comes from (leases.ts notes every grant with its wait, every report, and every end with how long it was held) is
// pruned. Nothing is measured here. A hold belongs to the comments its agent had marked working when the place was given;
// with none it stays its agent's and team's alone. One for several comments is one hold in every total.

import type { DatabaseSync } from "node:sqlite";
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
