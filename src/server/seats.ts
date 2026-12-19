// The talk lane's catalogue of session shapes (agent-talk §3.5): what a session the office runs is, by its seat. The host
// (sdk/sdk-source.ts) asks here and adds what is the machine's and the person's (sdk/claude-options.ts).
//   - crew: claude's own coding prompt with the session's brief appended, and its office tools allowed;
//   - lead (build step 14): the seat whose tools are the founder's lead rule (src/shared/lead-seat.ts). Its prompt is in
//     parts: what every lead is told (the same bytes for every team), the SDK's cache boundary, then the team's part, so
//     every team's lead shares one cacheable prefix. It runs only on talk v2: its office tools are its only way to talk,
//     since its shell runs no `inbox` command.
import { Adapters } from "./adapter.ts";
import { briefArgument } from "./briefs.ts";
import { leadPrefixV2 } from "./leadrole.ts";
import type { SessionShape } from "./sdk/claude-options.ts";
import { checkoutOf } from "./worktrees.ts";
import { LEAD_TOOLS, RESEARCH_AGENT, leadAllowedTools, leadHook, teamCommands } from "../shared/lead-seat.ts";

/**
 * The SDK's `SYSTEM_PROMPT_DYNAMIC_BOUNDARY`: written here so this module does not load the SDK while sessions in the
 * office are off (sdk/claude-driver.ts loads it lazily); test/lead-seat.test.ts holds it equal to the SDK's.
 */
export const DYNAMIC_BOUNDARY = "__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__";

/** What a seat is given: its brief as the office composed it (`--append-system-prompt`) and its office tools. */
export interface SeatInput {
  cwd: string;
  append: string;
  /** The office's tools it may call (`mcp__office…`); none on talk v1. */
  officeTools: readonly string[];
}

/**
 * A lead's prompt parts: what every lead is told, the boundary, then the rest of its brief. A start's brief reaches the
 * host on one line (`briefArgument`), so the prefix is found as written or on one line, and kept with its own lines. A
 * brief that holds neither (its protocol changed between the brief and the start, or could not be read) goes whole, in
 * one part, with no boundary: right, only not shared.
 */
export function leadPrompt(append: string, prefix: string | null = leadPrefixV2()): string[] {
  const found = prefix ? [prefix, briefArgument(prefix)].find((p) => append.includes(p)) : undefined;
  if (!prefix || !found) return [append];
  const at = append.indexOf(found);
  const rest = [append.slice(0, at).trimEnd(), append.slice(at + found.length).trim()].filter(Boolean).join(" ");
  return rest ? [prefix, DYNAMIC_BOUNDARY, rest] : [prefix];
}

/** The commands of the team working at `cwd` from its repository's orchestrator.json (checks, land), read now. */
const adapters = new Adapters();
function commandsAt(cwd: string): string[] {
  const checkout = checkoutOf(cwd);
  return checkout ? teamCommands(adapters.read(checkout.repoRoot, checkout.repoName).adapter) : [];
}

/** A lead's seat: its prompt parts, its tools and research agent, `dontAsk` with only these allowed, and the policy hook. */
export function leadShape(input: SeatInput, commands: readonly string[] = commandsAt(input.cwd)): SessionShape {
  return {
    seat: "lead",
    systemPrompt: { parts: leadPrompt(input.append) },
    tools: LEAD_TOOLS,
    agents: { research: RESEARCH_AGENT },
    allowedTools: leadAllowedTools(input.officeTools, commands),
    policy: leadHook(input.cwd, commands),
  };
}

/** A crew member's shape: claude's coding prompt with its brief appended, and its office tools allowed. */
export function crewShape(input: SeatInput): SessionShape {
  return { seat: "crew", systemPrompt: { preset: "claude_code", append: input.append }, ...(input.officeTools.length ? { allowedTools: input.officeTools } : {}) };
}
