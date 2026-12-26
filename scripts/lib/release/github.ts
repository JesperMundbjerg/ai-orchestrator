// The GitHub half of a release: its one open PR and that PR's checks, through the founder's own signed-in gh.

import { spawnSync } from "node:child_process";
import { short, Stop } from "../land/git.ts";
import { MAIN, PR_BRANCH } from "./range.ts";

export interface Check { name: string; state: "pass" | "fail" | "pending"; url: string }
export interface Pr { number: number; url: string; title: string; head: string; checks: Check[] }

function gh(cwd: string, args: readonly string[]): string {
  const r = spawnSync("gh", args, { cwd, encoding: "utf8", timeout: 60_000, maxBuffer: 64 << 20, env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" } });
  if (r.error || r.status !== 0) throw new Stop(`gh ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.error?.message || `ended by ${r.signal}`).trim().slice(0, 600)}`);
  return r.stdout.trim();
}

interface RawCheck { name?: string; context?: string; workflowName?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string }

/** One GitHub check: a check run, or a commit status. What is skipped or neutral has not failed. */
function checkOf(c: RawCheck): Check {
  const state = c.state !== undefined
    ? c.state === "SUCCESS" ? "pass" : c.state === "PENDING" || c.state === "EXPECTED" ? "pending" : "fail"
    : c.status !== "COMPLETED" ? "pending" : ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.conclusion ?? "") ? "pass" : "fail";
  return { name: c.name ?? c.context ?? c.workflowName ?? "a check", state, url: c.detailsUrl ?? c.targetUrl ?? "" };
}

/** The open release PR of this repository itself, never one from a fork with a branch of the same name. */
export function openPr(cwd: string): Pr | null {
  const list = JSON.parse(gh(cwd, ["pr", "list", "--head", PR_BRANCH, "--base", MAIN, "--state", "open", "--json", "number,url,title,headRefOid,isCrossRepository,statusCheckRollup"])) as
    { number: number; url: string; title: string; headRefOid: string; isCrossRepository: boolean; statusCheckRollup: RawCheck[] | null }[];
  const pr = list.find((p) => !p.isCrossRepository);
  return pr ? { number: pr.number, url: pr.url, title: pr.title, head: pr.headRefOid, checks: (pr.statusCheckRollup ?? []).map(checkOf) } : null;
}

export function writePr(cwd: string, open: Pr | null, title: string, bodyFile: string): void {
  const text = ["--title", title, "--body-file", bodyFile];
  gh(cwd, open ? ["pr", "edit", String(open.number), ...text] : ["pr", "create", "--head", PR_BRANCH, "--base", MAIN, ...text]);
}

/**
 * What a failed job says, for whoever repairs it: its failed tests by name and the end of its log. A job that no machine
 * took has no log, and gh then answers with nothing: GitHub's own notes on the job say why it did not run.
 */
export function failedLog(cwd: string, check: Check, lines = 30): string {
  const job = /\/job\/(\d+)/.exec(check.url)?.[1];
  if (!job) return "It is not a job of GitHub's own, so its log is only behind the link.";
  let log: string;
  try { log = gh(cwd, ["run", "view", "--job", job, "--log-failed"]); } catch (err) { return `Its log could not be read: ${(err as Error).message}`; }
  if (log) {
    const all = log.split("\n");
    // node repeats every failed test after this line, each with its whole error: the end alone shows only the last few.
    const from = all.findLastIndex((line) => line.includes("✖ failing tests:"));
    const names = from < 0 ? [] : all.slice(from + 1).flatMap((line) => /✖ .*/.exec(line)?.[0] ?? []);
    return [...(names.length ? [`${names.length} failed:`, ...names.map((name) => `  ${name}`), ""] : []), ...all.slice(-lines)].join("\n");
  }
  let notes: string[] = [];
  try { notes = (JSON.parse(gh(cwd, ["api", `repos/{owner}/{repo}/check-runs/${job}/annotations`])) as { message?: string }[]).flatMap((note) => note.message ?? []); } catch { /* the line below says enough */ }
  // GitHub's words for a job it found no machine for: nothing to look for in the code.
  if (notes.some((note) => /not acquired by Runner/i.test(note))) {
    return `GitHub had no free ${/mac/i.test(check.name) ? "Mac" : "machine"} for it; no step ran, so this says nothing about the code. Run it again: gh run rerun --job ${job}`;
  }
  return `GitHub has no log of it${notes.length ? `, and says:\n${notes.map((note) => `  ${note}`).join("\n")}` : " and gives no reason."}`;
}

export const said = (pr: Pr): string => {
  const count = (s: Check["state"]) => pr.checks.filter((c) => c.state === s).length;
  return `PR #${pr.number}, ${pr.url}: "${pr.title}", at ${short(pr.head)}; checks: ${pr.checks.length ? `${count("pass")} green, ${count("fail")} failed, ${count("pending")} not finished` : "none yet"}`;
};
