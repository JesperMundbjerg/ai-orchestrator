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

/** The end of a failed job's log, for whoever repairs it; empty when GitHub does not give it. */
export function failedLog(cwd: string, check: Check, lines = 30): string {
  const job = /\/job\/(\d+)/.exec(check.url)?.[1];
  if (!job) return "";
  try { return gh(cwd, ["run", "view", "--job", job, "--log-failed"]).split("\n").slice(-lines).join("\n"); } catch { return ""; }
}

export const said = (pr: Pr): string => {
  const count = (s: Check["state"]) => pr.checks.filter((c) => c.state === s).length;
  return `PR #${pr.number}, ${pr.url}: "${pr.title}", at ${short(pr.head)}; checks: ${pr.checks.length ? `${count("pass")} green, ${count("fail")} failed, ${count("pending")} not finished` : "none yet"}`;
};
