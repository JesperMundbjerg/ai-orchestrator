// What a project landed in a window, read only from its own repository and the office's records: each first-parent commit
// on its landing branch (worktrees.ts landingRef: orchestrator.json's integrationBranch, else the main checkout's branch)
// is one landing, a revert among them is one revert, and a pipeline run the office saw land (`pipeline.landed`) counts
// once more only when its tip is not one of those commits. A project whose repository cannot be read has no landings
// (null), never zero.
//
// FysikLab counts landings from its land events (space-app/lib/dev/metrics/landings.mjs, space-shuttle 2026-12-15); the
// office has no land event of its own outside pipelines, so a landing is what reached the branch (Clara, plan answer 1).

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DatabaseSync } from "node:sqlite";

const run = promisify(execFile);

/** One landing: when it reached the branch (committer time), and whether it reverts an earlier commit. */
export interface Landing {
  project: string;
  sha: string;
  at: number;
  revert: boolean;
  /** A pipeline run's landing whose tip is not a first-parent commit of the branch (published elsewhere). */
  pipeline?: boolean;
}

const SEP = "\x1e";

/**
 * The first-parent commits on `ref` committed in [from, to), newest first, read with `git log` (read only). Only each
 * commit's sha, time and whether its message says it reverts a commit are kept; the message is dropped.
 */
export async function branchLandings(root: string, ref: string, project: string, from: number, to: number): Promise<Landing[] | null> {
  try {
    const { stdout } = await run("git", ["log", "--first-parent", `--since=@${Math.floor(from / 1000)}`, `--until=@${Math.ceil(to / 1000)}`, `--format=%H%x00%ct%x00%B${SEP}`, ref, "--"],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30_000 });
    return stdout.split(SEP).map((entry) => entry.replace(/^\n+/, "")).filter(Boolean).flatMap((entry) => {
      const [sha, seconds, message = ""] = entry.split("\0");
      const at = Number(seconds) * 1000;
      // --since/--until read the committer time; a commit dated outside the window by a rebase is left to its own window.
      if (!sha || !Number.isFinite(at) || at < from || at >= to) return [];
      return [{ project, sha, at, revert: /^This reverts commit [0-9a-f]{7,40}/m.test(message) }];
    });
  } catch {
    return null;
  }
}

/** The tips of pipeline runs the office saw land in [from, to), by the team whose run it was. */
export function pipelineLandings(db: DatabaseSync, from: number, to: number): { teamId: string; tip: string; at: number }[] {
  const rows = db.prepare(`SELECT e.at, e.detail, r.team_id FROM events e LEFT JOIN pipeline_runs r ON r.id = json_extract(e.detail, '$.runId')
    WHERE e.kind = 'pipeline.landed' AND e.at >= ? AND e.at < ?`).all(new Date(from).toISOString(), new Date(to).toISOString()) as Record<string, unknown>[];
  return rows.flatMap((r) => {
    let tip: unknown;
    try {
      tip = (JSON.parse(String(r.detail)) as { tip?: unknown }).tip;
    } catch {
      return [];
    }
    return typeof tip === "string" && r.team_id != null ? [{ teamId: String(r.team_id), tip, at: Date.parse(String(r.at)) }] : [];
  });
}
