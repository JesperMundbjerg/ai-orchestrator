// The run metrics report, computed in a process of its own (process-run.ts) with its own read-only connection. The report
// reads weeks of records and asks git, seconds of work on a loaded Mac, and the office answers everything from one thread:
// on 2026-12-31 a few reports held it for up to 12 s and a founder's comment was cut off. So the office never computes
// one: one process at a time, ended at its time limit and when the office stops; the same question asked meanwhile gets
// the same answer; and when it fails the caller is told, nothing falls back to the office.

import { execFile, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { InboxError } from "../errors.ts";
import type { MetricsReport, MetricsTrailers } from "../../shared/types.ts";
import { metricsWindow, type MetricsQuery } from "./report.ts";

/** What GET /api/metrics and /api/metrics/trailers answer from. */
export interface MetricsAnswers {
  report(query?: MetricsQuery): Promise<MetricsReport>;
  trailers(query?: Pick<MetricsQuery, "project">): Promise<MetricsTrailers>;
}

/** What the process is asked, as its one argument. */
export interface MetricsAsk {
  database: string;
  kind: "report" | "trailers";
  query: MetricsQuery;
}

/** How long one report may take; the command waits longer than this (cli/metrics.ts). */
export const LIMIT_MS = 60_000;
const SCRIPT = fileURLToPath(new URL("./process-run.ts", import.meta.url));

export class MetricsProcess implements MetricsAnswers {
  private readonly database: string;
  private readonly script: string;
  private readonly limitMs: number;
  private readonly asked = new Map<string, Promise<unknown>>();
  private last: Promise<unknown> = Promise.resolve();
  private child: ChildProcess | null = null;
  private stopped = false;

  constructor(db: DatabaseSync, options: { script?: string; limitMs?: number } = {}) {
    const file = db.location();
    if (!file) throw new Error("the metrics report needs a database on disk");
    this.database = file;
    this.script = options.script ?? SCRIPT;
    this.limitMs = options.limitMs ?? LIMIT_MS;
  }

  async report(query: MetricsQuery = {}): Promise<MetricsReport> {
    // A wrong day or window is refused here, as a wrong request, before anything starts.
    metricsWindow(query, new Date());
    return this.ask<MetricsReport>("report", query);
  }

  async trailers(query: Pick<MetricsQuery, "project"> = {}): Promise<MetricsTrailers> {
    return this.ask<MetricsTrailers>("trailers", { project: query.project });
  }

  /** Ends the process that runs; what still waits is refused. */
  stop(): void {
    this.stopped = true;
    this.child?.kill("SIGKILL");
  }

  private ask<T>(kind: MetricsAsk["kind"], { project, from, to }: MetricsQuery): Promise<T> {
    const key = JSON.stringify([kind, project, from, to]);
    const same = this.asked.get(key);
    if (same) return same as Promise<T>;
    const answer = this.last.then(() => this.run<T>({ database: this.database, kind, query: { project, from, to } })).finally(() => this.asked.delete(key));
    this.asked.set(key, answer);
    this.last = answer.catch(() => {});
    return answer;
  }

  private run<T>(ask: MetricsAsk): Promise<T> {
    return new Promise((done, fail) => {
      if (this.stopped) return fail(new InboxError(503, "the office is stopping", "metrics_stopped"));
      this.child = execFile(process.execPath, [this.script, JSON.stringify(ask)], { encoding: "utf8", timeout: this.limitMs, killSignal: "SIGKILL", maxBuffer: 50_000_000 }, (err, out, said) => {
        this.child = null;
        if (this.stopped) return fail(new InboxError(503, "the office is stopping", "metrics_stopped"));
        if (err?.killed) return fail(new InboxError(504, `the metrics report took longer than ${Math.round(this.limitMs / 1000)} s and was ended; ask for fewer days, or again when the Mac is calmer`, "metrics_timeout"));
        if (!err) {
          try { return done(JSON.parse(out) as T); } catch { /* told below */ }
        }
        console.error(`metrics report: ${said.trim() || err?.message || "no answer"}`);
        fail(new InboxError(503, "the metrics report could not be made; the office's log says why", "metrics_failed"));
      });
    });
  }
}
