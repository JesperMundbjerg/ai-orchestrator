// The rebase by hand a pipeline run waits on: from a landing its tool deferred (`pipeline_land_reports`, a deferral it
// reported), the office's own "Rebase first" refusal at the gate (`candidate_behind`), or its team lead telling the crew
// that dev moved and to rebase (an office message), to the run's rebased round arriving (a re-base in its history) or its
// delivery as a rebased copy (Pipelines.landReport). Measured until landing tools hand the office their rebased copies,
// so the next review shows what that saved. Read only from the office's records: run snapshots, land reports, gate
// telemetry and the leads' messages. In FysikLab's week of 16-21 Dec 2026 the gate was never asked, and nearly every
// rebase by hand began with such a message.

import type { DatabaseSync } from "node:sqlite";
import type { PipelineRun } from "../../shared/pipeline.ts";

/** One rebase by hand: the run, its team, when it was asked for (`at`) and how long until the rebased round came. */
export interface RebaseWait {
  runId: string;
  teamId: string;
  at: number;
  ms: number;
}

type Row = Record<string, unknown>;

/**
 * Whether a lead's message tells its crew to rebase: "rebase" as a verb ("Dev moved: … Rebase before your next report",
 * "Land deferred … Rebase crew-3 onto origin/dev"), not "rebased", and not only as a noun ("on your next rebase").
 */
export function asksRebase(text: string): boolean {
  const verbs = text.replace(/\b(?:next|your|the|a|this|that|each|every|one)\s+re-?base\b/gi, "");
  return /\bre-?base\b(?![d-])/i.test(verbs);
}

/**
 * Every finished wait, oldest first. A run's waits are cut at each rebased round: the earliest ask since the round before
 * counts, so a refusal repeated while the lead rebases is one wait, not several. An ask still unanswered is no wait yet,
 * and a re-base nothing asked for (a lead rebasing on their own) is none either.
 */
export function manualRebases(db: DatabaseSync): RebaseWait[] {
  const asks = new Map<string, number[]>();
  const ask = (runId: unknown, at: unknown) => {
    const t = Date.parse(String(at));
    if (typeof runId === "string" && Number.isFinite(t)) asks.set(runId, [...(asks.get(runId) ?? []), t]);
  };
  for (const r of db.prepare("SELECT run_id, at FROM pipeline_land_reports WHERE outcome = 'deferred'").all() as Row[]) ask(r.run_id, r.at);
  // A gate refusal is written once and bumped while it repeats (telemetry.ts): its `at` is when it was first refused.
  for (const r of db.prepare(`SELECT at, detail FROM events WHERE kind = 'pipeline.telemetry.gate' AND json_extract(detail, '$.outcome') = 'refused'
    AND detail LIKE '%candidate_behind%'`).all() as Row[]) {
    try {
      const d = JSON.parse(String(r.detail)) as { runId?: unknown; reasons?: { code?: unknown }[] };
      if (d.reasons?.some((x) => x?.code === "candidate_behind")) ask(d.runId, r.at);
    } catch { /* an unreadable row is no ask */ }
  }
  const runs = new Map<string, { teamId: string; run: PipelineRun }>();
  for (const r of db.prepare("SELECT id, team_id, snapshot FROM pipeline_runs").all() as Row[]) {
    try { runs.set(String(r.id), { teamId: String(r.team_id), run: JSON.parse(String(r.snapshot)) as PipelineRun }); } catch { /* an unreadable run has no waits */ }
  }
  // A lead's "dev moved, rebase" asks it of every run of its team open then: pinned, and neither delivered nor abandoned.
  const open = (run: PipelineRun, t: number) => Date.parse(run.createdAt) <= t
    && !(Date.parse(run.landed?.at ?? "") <= t) && !(Date.parse(run.abandonment?.at ?? "") <= t);
  for (const m of db.prepare(`SELECT m.created_at, a.team_id, m.text FROM messages m JOIN world_agents a ON a.id = m.from_agent_id
    WHERE a.role = 'lead' AND a.team_id IS NOT NULL AND (m.text LIKE '%rebase%' OR m.text LIKE '%re-base%')`).all() as Row[]) {
    const t = Date.parse(String(m.created_at));
    if (!Number.isFinite(t) || !asksRebase(String(m.text))) continue;
    for (const [runId, { teamId, run }] of runs) if (teamId === String(m.team_id) && open(run, t)) ask(runId, m.created_at);
  }
  const waits: RebaseWait[] = [];
  for (const [runId, times] of asks) {
    const found = runs.get(runId);
    if (!found) continue;
    const { run } = found;
    const row = { team_id: found.teamId };
    // A re-base is the rebased round arriving; an entry that records a delivery as a rebased copy is its landing tool's.
    const rounds = (run.rebases ?? []).map((r) => Date.parse(r.at)).filter(Number.isFinite).sort((a, b) => a - b);
    const pending = [...times].sort((a, b) => a - b);
    let since = -Infinity;
    for (const end of rounds) {
      const first = pending.find((t) => t > since && t <= end);
      if (first !== undefined) waits.push({ runId, teamId: String(row.team_id), at: first, ms: end - first });
      since = end;
    }
  }
  return waits.sort((a, b) => a.at - b.at);
}
