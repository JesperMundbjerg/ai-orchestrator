// The talk lane's catalogue of session shapes (agent-talk §3.5): what a session the office runs is, by its seat. The host
// (sdk/sdk-source.ts) asks here and adds what is the machine's and the person's (sdk/claude-options.ts).
//   - crew: claude's own coding prompt with the session's brief appended, and its office tools allowed;
//   - lead (build step 14): the seat whose tools are the founder's lead rule (src/shared/lead-seat.ts). Its prompt is in
//     parts: what every lead is told (the same bytes for every team), the SDK's cache boundary, then the team's part, so
//     every team's lead shares one cacheable prefix. It runs only on talk v2: its office tools are its only way to talk,
//     since its shell runs no `inbox` command.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Adapters } from "./adapter.ts";
import { briefArgument } from "./briefs.ts";
import { leadPrefixV2 } from "./leadrole.ts";
import type { SessionShape } from "./sdk/claude-options.ts";
import { checkoutOf } from "./worktrees.ts";
import { LEAD_ENV, LEAD_TOOLS, RESEARCH_AGENT, leadAllowedTools, leadHook, LEAD_OFFICE, teamCommands } from "../shared/lead-seat.ts";
import { GIT_READS } from "../shared/git-reads.ts";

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
  /** Its project's skills are staged for it (project-skills.ts). */
  skills?: boolean;
  /** Its team's notes folder as the office has it at each call (teamnotes.ts), for a lead. */
  notes?: () => string | null;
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

const adapters = new Adapters();

/**
 * Reads the commands of the team working at `cwd` from its repository's orchestrator.json (checks, land, leadCommands), as the file is
 * at each call. The checkout is looked up once, so a later call runs no git.
 */
export function commandsAt(cwd: string): () => string[] {
  const checkout = checkoutOf(cwd);
  return () => (checkout ? teamCommands(adapters.read(checkout.repoRoot, checkout.repoName).adapter) : []);
}

/** Offered to a lead only with its project's skills staged for it; which ones it may use is the skill gate's (project-skills.ts). */
const SKILL_TOOL = "Skill";

/** In a lead session's own folder: Write (its notes), the reading git commands, the office's own for a lead and the project's own that its claude was started with. */
export const STARTED_COMMANDS = "started-commands.json";

/** Keeps them at a start: claude's allowed list is on its command line, so a reattach cannot change it or ask for it. */
export function keepCommands(folder: string, commands: readonly string[]): void {
  writeFileSync(join(folder, STARTED_COMMANDS), JSON.stringify(["Write", ...GIT_READS, ...LEAD_OFFICE, ...commands]), { mode: 0o600 });
}

/** The commands kept in `folder`, or null when none can be read: a session started before they were kept. */
export function keptCommands(folder: string): string[] | null {
  try {
    const kept: unknown = JSON.parse(readFileSync(join(folder, STARTED_COMMANDS), "utf8"));
    return Array.isArray(kept) && kept.every((c) => typeof c === "string") ? kept : null;
  } catch {
    return null;
  }
}

/** Of what the office lists for every lead now, what a claude started with `kept` lacks: it was started before that was listed. */
export const keptLacks = (kept: readonly string[] | null): string[] => (kept ? ["Write", "git -C", ...LEAD_OFFICE].filter((c) => !kept.includes(c)) : []);

/**
 * A lead's seat: its prompt parts, its tools and research agent, `dontAsk` with only these allowed, and the policy hook.
 * `commands` are the project's own that the seat runs; `now` reads them as the project lists them now.
 * `lacks` is what the office lists for every lead now that its claude was started without (`keptLacks`).
 */
export function leadShape(input: SeatInput, commands: readonly string[], now: () => readonly string[], lacks: readonly string[] = []): SessionShape {
  const parts = leadPrompt(input.append);
  const notes = input.append ? input.notes?.() : null;
  if (notes) parts.push(`${parts.length > 1 ? parts.pop()! : ""} Your notes: write and edit .md files yourself in ${notes} (subfolders are fine), your team's folder; no other new files.`.trim());
  return {
    seat: "lead",
    systemPrompt: { parts },
    tools: input.skills ? [...LEAD_TOOLS, SKILL_TOOL] : LEAD_TOOLS,
    agents: { research: RESEARCH_AGENT },
    allowedTools: [...leadAllowedTools(input.officeTools, commands), ...(input.skills ? [SKILL_TOOL] : [])],
    // Its gate refuses every skill but the project's, so claude's own would only fill its list.
    projectSkillsOnly: true,
    policy: leadHook(input.cwd, commands, now, lacks, input.notes),
    env: LEAD_ENV,
  };
}

/** A crew member's shape: claude's coding prompt with its brief appended, and its office tools allowed. */
export function crewShape(input: SeatInput): SessionShape {
  return { seat: "crew", systemPrompt: { preset: "claude_code", append: input.append }, ...(input.officeTools.length ? { allowedTools: input.officeTools } : {}) };
}
