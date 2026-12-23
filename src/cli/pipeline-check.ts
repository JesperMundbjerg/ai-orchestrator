// `inbox pipeline check RUN NODE`: the agent-side runner for a check step that names its command.
// The office service never runs a command; this process does, in the candidate's checkout, and records
// what happened as evidence for the service to judge by exact command, exit code and candidate.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHECK_OUTPUT_TAIL_MAX, requiredCommands } from "../shared/pipeline.ts";
import { WAITS_FILE, waitedMs } from "../shared/run-waits.ts";
import type { PipelineEvidenceInput, PipelineRun } from "../shared/pipeline.ts";

/** A hung command must not hold an agent forever. Time in line for our test queue does not count: that ends by itself. */
export const CHECK_TIMEOUT_MS = 30 * 60 * 1000;

export interface CheckRun { command: string; exitCode: number; durationMs: number; outputTail: string; /** In line for our test queue, beyond `durationMs`. */ waitedMs?: number }

/** Runs one command through the shell in `cwd`, echoing its output to stderr and keeping only the last CHECK_OUTPUT_TAIL_MAX characters. */
export function runCommand(command: string, cwd: string, options: { timeoutMs?: number; echo?: (chunk: string) => void } = {}): Promise<CheckRun> {
  const started = Date.now(); let tail = ""; let timedOut = false;
  const keep = (chunk: Buffer) => {
    const text = chunk.toString("utf8"); options.echo?.(text);
    // Bounded memory however chatty the command is.
    tail = (tail + text).slice(-CHECK_OUTPUT_TAIL_MAX * 2);
  };
  return new Promise((resolve, reject) => {
    // Own process group, so the timeout stops the whole check, never a process this command did not start.
    const own = mkdtempSync(join(tmpdir(), "inbox-check-"));
    const waits = join(own, "waits");
    const child = spawn("/bin/sh", ["-c", command], { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true, env: { ...process.env, [WAITS_FILE]: waits } });
    const limit = options.timeoutMs ?? CHECK_TIMEOUT_MS;
    const look = () => {
      const left = limit - (Date.now() - started - waitedMs(waits));
      if (left > 0) { timer = setTimeout(look, Math.max(50, left)); return; }
      timedOut = true; try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    };
    let timer = setTimeout(look, limit);
    child.stdout.on("data", keep); child.stderr.on("data", keep);
    child.on("error", err => { clearTimeout(timer); rmSync(own, { recursive: true, force: true }); reject(err); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const waited = waitedMs(waits);
      rmSync(own, { recursive: true, force: true });
      const note = timedOut ? `\n[inbox: stopped after ${Math.round(limit / 1000)}s]` : signal ? `\n[inbox: ended by ${signal}]` : "";
      resolve({ command, exitCode: code ?? (timedOut ? 124 : 1), durationMs: Date.now() - started - waited, outputTail: (tail + note).slice(-CHECK_OUTPUT_TAIL_MAX), ...(waited ? { waitedMs: waited } : {}) });
    });
  });
}

/** The check evidence for one finished command, bound to the candidate it ran at. */
export function checkEvidence(result: CheckRun, candidate: string): PipelineEvidenceInput {
  const seconds = (result.durationMs / 1000).toFixed(1);
  return { kind: "check", summary: `\`${result.command}\` exit ${result.exitCode} in ${seconds}s${result.waitedMs ? `, after ${Math.round(result.waitedMs / 1000)}s in line for the test queue` : ""} at ${candidate.slice(0, 10)}`, command: result.command, exitCode: result.exitCode,
    durationMs: result.durationMs, outputTail: result.outputTail, candidate };
}

/** Why this run cannot be checked from here, or the commands to run, in order. */
export function checkPlan(run: PipelineRun, nodeId: string | undefined, how: string): string[] {
  if (!nodeId) throw new Error(`name the step: ${how}`);
  const node = run.graph.nodes.find(n => n.id === nodeId);
  if (!node) throw new Error(`no step ${nodeId} in run ${run.id}`);
  const commands = requiredCommands(node);
  if (!commands.length) throw new Error(`${node.label} (${node.id}) names no required command, so there is nothing for the office to run; record its check with report|done --check "command" --exit-code N`);
  if (run.state !== "open" || run.archived) throw new Error(`run ${run.id} is ${run.archived ? "archived" : run.state}; checks are recorded only on an open run`);
  const step = run.steps.find(s => s.nodeId === nodeId);
  if (step?.state === "inactive") throw new Error(`${node.label} (${node.id}) is not on this run's selected branches`);
  return commands;
}

/** The checkout must be at the commit the run pins; its bytes are re-verified by the office when the evidence is submitted. */
export function requirePinnedCheckout(run: PipelineRun, refresh: string): void {
  let head: string;
  try { head = execFileSync("git", ["-C", run.candidate.checkout, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); }
  catch { throw new Error(`the run's checkout ${run.candidate.checkout} is unavailable`); }
  if (head !== run.candidate.head) throw new Error(`checkout ${run.candidate.checkout} is at ${head.slice(0, 10)}, not the run's candidate ${run.candidate.head.slice(0, 10)}; check out the candidate or re-pin the run first: ${refresh}`);
}

/** What running a check step's commands gave: its evidence (failures included), and the first failure, if any. */
export interface ChecksRan { commands: string[]; evidence: PipelineEvidenceInput[]; ran: CheckRun[]; failed: string | null }

/**
 * Runs a check step's named commands in order in the run's checkout, at its candidate, stopping at the first failure:
 * `inbox pipeline check`'s runner, and the office tool's (`pipeline_step` check), which name how to retry in their own words.
 */
export async function runChecks(run: PipelineRun, nodeId: string | undefined, hints: { how: string; refresh: string }, options: { log?: (line: string) => void; echo?: (chunk: string) => void } = {}): Promise<ChecksRan> {
  const commands = checkPlan(run, nodeId, hints.how);
  requirePinnedCheckout(run, hints.refresh);
  const evidence: PipelineEvidenceInput[] = []; const ran: CheckRun[] = [];
  for (const command of commands) {
    options.log?.(`$ ${command}   (in ${run.candidate.checkout})`);
    const result = await runCommand(command, run.candidate.checkout, options.echo ? { echo: options.echo } : {});
    ran.push(result); evidence.push(checkEvidence(result, run.candidate.head));
    options.log?.(`-> exit ${result.exitCode} in ${(result.durationMs / 1000).toFixed(1)}s`);
    if (result.exitCode !== 0) return { commands, evidence, ran, failed: `\`${command}\` exited ${result.exitCode}` };
  }
  return { commands, evidence, ran, failed: null };
}
