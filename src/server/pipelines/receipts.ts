// Replay receipts of pipeline mutations (`pipeline_requests`), stored compactly: the run id and revision the request
// answered with, and the answer itself less what the run still holds, deflated. Pure: the store and migration 32 share it.
import { deflateRawSync, inflateRawSync } from "node:zlib";

/**
 * A run's fields that never change after it starts (`start` sets them; no edit, archive or landing touches them).
 * A receipt leaves them out and reads them back from the run, so a replay still answers byte for byte as it did,
 * however the run has moved on since. They were ~60% of every stored answer.
 */
export const FIXED_RUN_FIELDS = ["graph", "definitionHashes", "policyHash"] as const;

/** One stored receipt: `runId`/`revision` name the run state answered with (null when the answer is not a run). */
export interface PackedReceipt { runId: string | null; revision: number | null; body: Uint8Array }

interface Payload { fixed: string[]; result: unknown }

/**
 * Packs an answer. `snapshot` is the stored run (`pipeline_runs.snapshot`, parsed) the answer is of, or null.
 * A fixed field is left out only when it is exactly the run's own, so nothing the answer said is lost.
 * Its key stays in place (as 0), so the replayed object keeps its key order and serializes identically.
 */
export function packReceipt(result: unknown, snapshot: Record<string, unknown> | null): PackedReceipt {
  const run = isRun(result) && snapshot && snapshot.id === result.id ? result : null;
  const fixed: string[] = []; let body = result;
  if (run) {
    const copy: Record<string, unknown> = { ...run };
    for (const key of FIXED_RUN_FIELDS) {
      if (Object.hasOwn(copy, key) && JSON.stringify(copy[key]) === JSON.stringify(snapshot![key])) { copy[key] = 0; fixed.push(key); }
    }
    body = copy;
  }
  const payload: Payload = { fixed, result: body };
  return { runId: run ? run.id : null, revision: run && typeof run.revision === "number" ? run.revision : null, body: deflateRawSync(JSON.stringify(payload)) };
}

/** The answer a receipt holds. `snapshot` reads the run's stored snapshot; it is called only when a field was left out. */
export function unpackReceipt(receipt: { runId: string | null; body: Uint8Array }, snapshot: (runId: string) => Record<string, unknown>): unknown {
  const payload = JSON.parse(inflateRawSync(receipt.body).toString("utf8")) as Payload;
  if (!payload.fixed.length) return payload.result;
  if (!receipt.runId) throw new Error("pipeline receipt leaves out run fields but names no run");
  const run = snapshot(receipt.runId); const result = payload.result as Record<string, unknown>;
  for (const key of payload.fixed) result[key] = run[key];
  return result;
}

function isRun(value: unknown): value is { id: string; revision?: unknown } & Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as { id?: unknown }).id === "string";
}
