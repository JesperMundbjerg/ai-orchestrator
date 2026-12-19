// The office's own pipeline guard in the sessions it runs. A project with the guard installed (`inbox pipeline
// install-hooks`, src/cli/pipeline-hooks.ts) runs it in a terminal from its committed hooks: Claude through
// `.claude/settings.json`'s PreToolUse, Pi by finding `.pi/extensions`. A session in the office loads neither (no setting
// sources; `--no-extensions`), so the host runs the same generated guard itself: Claude's launcher from the session's own
// PreToolUse callback, given the call on its standard input as Claude Code gives a command hook, and Pi's extension loaded
// by name. Always the main checkout's copy, which is what a terminal there runs, so an edit in a worktree cannot change
// it. A delivery the founder has not approved is then refused wherever the office runs the session.

import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { HookCallback, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { checkoutOf } from "../worktrees.ts";

/** The first lines of each file the installer generates carry this; a file without it is not the office's and never runs. */
export const PIPELINE_GUARD_MARK = "review-inbox-pipeline-guard-v2";
const LAUNCHER = ".claude/hooks/review-inbox-pipeline.sh";
const PI_EXTENSION = ".pi/extensions/review-inbox-pipeline.ts";

/** As long as the installed hook may take (its 45 s): the guard's gate asks the office within 30. */
export const GUARD_TIMEOUT_MS = 45_000;
/** More of a guard's output than this is not an answer. */
const OUTPUT_LIMIT = 64 * 1024;

export interface PipelineGuard {
  /** The launcher a Claude session's calls go through, or null when the project has none. */
  claude: string | null;
  /** The extension a Pi session loads, or null when the project has none. */
  pi: string | null;
}

function generated(path: string): string | null {
  try {
    if (!statSync(path).isFile()) return null;
    return readFileSync(path, "utf8").split("\n", 3).some((line) => line.includes(PIPELINE_GUARD_MARK)) ? path : null;
  } catch {
    return null; // absent or unreadable: not installed here
  }
}

/** The guard of the project `cwd` belongs to, from its main checkout. Outside a git checkout, none. */
export function pipelineGuard(cwd: string): PipelineGuard {
  const repo = checkoutOf(cwd)?.repoRoot;
  if (!repo) return { claude: null, pi: null };
  return { claude: generated(join(repo, LAUNCHER)), pi: generated(join(repo, PI_EXTENSION)) };
}

const refuse = (reason: string): HookJSONOutput => ({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
});

/**
 * A Claude session's PreToolUse callback that runs the project's launcher as Claude Code runs a command hook. The guard
 * reads only a call's command, so a call without one starts no process. Only its refusal is taken (it never allows: its `{}`
 * leaves the call to the rest of the session's checks), and a guard that cannot answer refuses the call, so nothing
 * delivers unchecked. Its caller is the session's own id, which the office resolves to the session (`handleOf`).
 */
export function claudeGuard(launcher: string, env: Readonly<Record<string, string>>, timeoutMs = GUARD_TIMEOUT_MS): HookCallback {
  return async (input, _toolUseId, { signal }) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const call = (input.tool_input ?? {}) as { command?: unknown; cmd?: unknown };
    const command = call.command ?? call.cmd;
    if (typeof command !== "string" && !Array.isArray(command)) return {};
    const answer = await runLauncher(launcher, input.cwd, env, JSON.stringify(input), timeoutMs, signal);
    if ("failed" in answer) {
      return refuse(`Protected delivery blocked: the project's pipeline guard did not answer (${answer.failed}). Retry; editing, tests and local commits remain available.`);
    }
    const decision = (answer.output as { hookSpecificOutput?: { permissionDecision?: unknown; permissionDecisionReason?: unknown } } | null)?.hookSpecificOutput;
    if (decision?.permissionDecision !== "deny") return {};
    return refuse(typeof decision.permissionDecisionReason === "string" && decision.permissionDecisionReason ? decision.permissionDecisionReason : "Protected delivery blocked by the project's pipeline guard.");
  };
}

type Answer = { output: unknown } | { failed: string };

/** The launcher run once: its JSON answer, or why there is none. Stopped (the process it started) when it takes too long or the call is cut. */
function runLauncher(launcher: string, cwd: string, env: Readonly<Record<string, string>>, stdin: string, timeoutMs: number, signal: AbortSignal): Promise<Answer> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (answer: Answer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cut);
      resolve(answer);
    };
    const child = spawn("/bin/sh", [launcher, "claude"], { cwd, env: { ...env }, stdio: ["pipe", "pipe", "pipe"] });
    const stop = (why: string) => {
      child.kill("SIGKILL");
      done({ failed: why });
    };
    timer = setTimeout(() => stop(`no answer in ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    const cut = () => stop("the call was cut");
    if (signal.aborted) return stop("the call was cut");
    signal.addEventListener("abort", cut, { once: true });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (out = (out + d).slice(0, OUTPUT_LIMIT)));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (err = (err + d).slice(-OUTPUT_LIMIT)));
    child.on("error", (e) => done({ failed: e.message }));
    child.on("close", (code) => {
      if (code !== 0) {
        const last = err.trim().split("\n").at(-1);
        return done({ failed: `it exited ${code ?? "on a signal"}${last ? `: ${last}` : ""}` });
      }
      try {
        done({ output: JSON.parse(out.trim() || "{}") });
      } catch {
        done({ failed: "its answer was not JSON" });
      }
    });
    child.stdin.on("error", () => {}); // it may exit before reading the call
    child.stdin.end(stdin);
  });
}
