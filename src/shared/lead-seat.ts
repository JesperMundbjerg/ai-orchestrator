// A lead's seat (agent-talk DESIGN D5, §3.5, build step 14): what a lead's tool surface allows, decided by plain code in
// a PreToolUse hook, never by the model. Its tools are exactly the founder's lead rule (DELEGATION_RULE): it delegates
// everything, with three exceptions:
//   - read-only research by a subagent: only the office's `research` agent, whose own tools are Read, Grep and Glob;
//   - a tiny mechanical change: Edit (no Write), at most TINY_LINES lines a side, no replace_all;
//   - landing and the checks: Bash runs one listed command only (git for landing, the checks, and the team's own check
//     and land commands from its orchestrator.json), with no chaining, pipes, redirection or substitution.
// The office's tools run as they are: their side effects are keyed on Claude's tool_use id, which `inbox mcp` reads
// from each call's `_meta` (src/cli/mcp.ts), so no input is rewritten here. `dontAsk` with `allowedTools` (the host,
// sdk/claude-options.ts) stays the outer wall; this hook also runs inside subagents.
// Ported from my own prototype (agent-talk proto/lead-seat.ts), not from infinitary.
import type { AgentDefinition, HookCallback } from "@anthropic-ai/claude-agent-sdk";
import type { ProjectAdapter } from "./types.ts";

/** The most lines a lead's own Edit may replace or write, a side. */
export const TINY_LINES = 12;

/** The one subagent a lead may use: it reads and reports, and has no tool that writes or runs anything. */
export const RESEARCH_AGENT: AgentDefinition = {
  description: "Read-only research for the lead: read code, docs, logs or a downloaded repository; check facts or policies. Reports findings; never edits or runs anything.",
  tools: ["Read", "Grep", "Glob"],
  prompt: "You research for your lead and only read. Answer with the findings, briefly, with file paths and line numbers.",
  model: "haiku",
};

/** Commands every lead may run: git for landing and for a tiny change, and the office's own checks. */
export const LEAD_COMMANDS: readonly string[] = [
  "git status", "git diff", "git log", "git show", "git fetch", "git add", "git commit", "git merge", "git rebase", "git push",
  "npm run typecheck", "npm test", "npm run build",
];

/** A lead's built-in tools: reads, the research subagent, a tiny Edit and the landing shell. No Write. */
export const LEAD_TOOLS: readonly string[] = ["Read", "Grep", "Glob", "Agent", "Edit", "Bash"];

/** What a shell command may not contain: a second command, a pipe, a redirection or a substitution. */
const CHAINED = /[;&|`<>\n\r]|\$\(/;

/**
 * The team's own commands, from its orchestrator.json: each check (by tier) and the land command's `publish` and
 * `setup`, a check written as `a && b` split into its commands. One that would still chain is left out, since the
 * policy refuses it anyway.
 */
export function teamCommands(adapter: Pick<ProjectAdapter, "checks" | "land"> | null): string[] {
  if (!adapter) return [];
  const declared = [...Object.values(adapter.checks ?? {}), adapter.land?.publish, adapter.land?.setup];
  const out = declared.flatMap((c) => (typeof c === "string" ? c.split("&&") : [])).map((c) => c.trim().replace(/\s+/g, " "));
  return [...new Set(out.filter((c) => c && !CHAINED.test(c) && !LEAD_COMMANDS.includes(c)))];
}

/** The same commands as permission rules, for `allowedTools` under `dontAsk` (anything else is refused there too). */
export const leadBashRules = (extra: readonly string[] = []): string[] => [...LEAD_COMMANDS, ...extra].map((c) => `Bash(${c}:*)`);

/** Every tool a lead's seat names as allowed: its built-in tools with the shell narrowed to its commands, and the office's tools. */
export const leadAllowedTools = (officeTools: readonly string[], extra: readonly string[] = []): string[] =>
  [...new Set([...LEAD_TOOLS.filter((t) => t !== "Bash"), ...leadBashRules(extra), ...officeTools])];

export type LeadVerdict = { allow: true } | { allow: false; reason: string };

const lines = (s: unknown) => (typeof s === "string" && s.length ? s.split("\n").length : 0);

/** The policy, as a pure function: a tool's name and input in, a verdict out. `extra` is the team's own commands. */
export function leadPolicy(tool: string, input: Record<string, unknown>, extra: readonly string[] = []): LeadVerdict {
  if (tool === "Agent" || tool === "Task") {
    return input.subagent_type === "research" ? { allow: true }
      : { allow: false, reason: "Only the research subagent (read-only) works for a lead; delegate anything else to crew." };
  }
  if (tool === "Edit") {
    if (input.replace_all) return { allow: false, reason: "A lead's change is tiny: no replace_all. Delegate it." };
    if (Math.max(lines(input.old_string), lines(input.new_string)) > TINY_LINES) {
      return { allow: false, reason: `A lead's change is tiny (at most ${TINY_LINES} lines a side). Delegate it.` };
    }
    return { allow: true };
  }
  if (tool === "Write" || tool === "MultiEdit" || tool === "NotebookEdit") return { allow: false, reason: "A lead writes no new files. Delegate it." };
  if (tool === "Bash") {
    const cmd = String(input.command ?? "").trim();
    if (CHAINED.test(cmd)) return { allow: false, reason: "One command at a time, with no chaining, pipes, redirection or substitution." };
    const ok = [...LEAD_COMMANDS, ...extra].some((p) => cmd === p || cmd.startsWith(`${p} `));
    return ok ? { allow: true } : { allow: false, reason: "A lead runs only the checks and git for landing; delegate anything else." };
  }
  return { allow: true };
}

/**
 * The policy as a PreToolUse hook: a refusal denies the call with its reason; anything else gives no decision, so the
 * seat's own rules (`dontAsk`, `allowedTools`) still decide. Registered with no matcher and to fail closed (the host).
 */
export function leadHook(extra: readonly string[] = []): HookCallback {
  return async (hookInput) => {
    if (hookInput.hook_event_name !== "PreToolUse") return {};
    const v = leadPolicy(hookInput.tool_name, (hookInput.tool_input ?? {}) as Record<string, unknown>, extra);
    if (v.allow) return {};
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: v.reason } };
  };
}
