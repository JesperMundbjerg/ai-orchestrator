// How a session's shape reaches `claude`: the SDK options the driver opens a session with. The shape (crew or lead: its
// prompt, tools, agents and policy) comes from the talk lane's catalogue of shapes; the host adds what is the machine's
// and the person's: their `claude`, an allowlisted environment, their permission rules passed inline, the project's
// instructions, its pipeline guard, its own committed hooks and its committed attribution texts, and the restart safety of hooks. Nothing of the person's own
// Claude configuration loads, and no project settings file: it would bring the working copy's hooks, rules and environment.
// Adapted from infinitary src/core/claude/claudeSessionOptions.ts (the rolling session's options, the hook layout and its
// timeouts): see THIRD_PARTY_NOTICES.md.

import type { AgentDefinition, CanUseTool, EffortLevel, HookCallback, McpServerConfig, Options } from "@anthropic-ai/claude-agent-sdk";
import type { PermissionRules } from "./claude-permissions.ts";
import { OFFICE_AWAY_SECONDS } from "./hook-steps.ts";
import { GUARD_TIMEOUT_MS } from "./pipeline-guard.ts";
import type { Attribution, ClaudeProjectHooks } from "./project-hooks.ts";
import { type ProjectInstructions, projectInstructionsText } from "./project-instructions.ts";

/** Claude's questionnaire to the person at its terminal. */
export const QUESTIONNAIRE = "AskUserQuestion";

/**
 * What no session the office runs is offered, crew or lead, nor any subagent of theirs. Nobody sits at such a session, so a
 * questionnaire would stop it; it asks through the office. A claude that was started before this rule, and still has the
 * tool, is refused by the driver (`canUseTool`).
 */
export const NEVER_OFFERED: readonly string[] = [QUESTIONNAIRE];

/** What a session is: from the talk lane's catalogue of shapes. */
export interface SessionShape {
  /** `crew` runs by the person's rules; `lead` asks for nothing (`dontAsk`), runs only `allowedTools`, and takes only the person's deny rules. */
  seat: "crew" | "lead";
  /** Crew: claude's own coding prompt with this appended. Lead: these parts in order (static prompt, the SDK's dynamic boundary, the team part). */
  systemPrompt: { preset: "claude_code"; append: string } | { parts: readonly string[] };
  /** Built-in tools to offer; absent is claude's own set. */
  tools?: readonly string[];
  agents?: Readonly<Record<string, AgentDefinition>>;
  allowedTools?: readonly string[];
  /** Beside `NEVER_OFFERED`. */
  disallowedTools?: readonly string[];
  /** A PreToolUse policy that keeps the seat narrow. Registered to fail closed (`onFailure: 'block'`). */
  policy?: HookCallback;
  /** Claude's own skills are off, so its list is its project's. Claude 2.1.357 still lists one of them, `plugin-authoring`. */
  projectSkillsOnly?: boolean;
  /** Added to the session's environment. */
  env?: Readonly<Record<string, string>>;
}

export interface ClaudeSessionSpec {
  shape: SessionShape;
  cwd: string;
  /** The person's own `claude` (`resolveClaude`). */
  executable: string;
  /** The session's whole environment (`claudeEnv`). */
  env: Record<string, string>;
  /** The person's rules (`personRules`), read when the session opens. */
  rules: PermissionRules;
  instructions: ProjectInstructions | null;
  /** The project's committed `attribution` texts (`committedAttribution`): absent leaves claude's own lines in commits and pull requests. */
  attribution?: Attribution;
  /** A new conversation under the office-minted id, or the one to resume. */
  session: { id: string } | { resume: string };
  model?: string;
  effort?: EffortLevel;
  /** The office's own tool servers, by name; every tool of theirs is allowed, so none reaches `canUseTool`. */
  mcpServers?: Readonly<Record<string, McpServerConfig>>;
  /** How the client process is started: the keeper's, once sessions outlive the office. */
  spawn?: Options["spawnClaudeCodeProcess"];
  /** The project's own pipeline guard (`pipeline-guard.ts`), as a terminal there runs it: before every call, failing closed. */
  guard?: HookCallback;
  /**
   * The project's own hooks (`project-hooks.ts`): before and after each call, each waited for as long as its longest hook
   * may run, a failed or cut callback refusing the call; and after a call that failed, at each prompt, at each stop (the
   * session's and a child agent's) and at a turn that failed, when the set runs hooks there.
   */
  projectHooks?: ClaudeProjectHooks;
  /**
   * The project's own skills and subagents (`project-skills.ts`): the local plugin the office staged for the session, and
   * the gate asked before each Skill call.
   */
  projectSkills?: { plugin: string; gate: HookCallback };
}

/** The driver's own callbacks. */
export interface SessionCallbacks {
  canUseTool: CanUseTool;
  /** The safe stop's gate: refuses every tool call while the session ends. */
  gate: HookCallback;
  stderr?: (data: string) => void;
  /**
   * A project hook blocked a prompt (its text, and the words it is refused with): claude takes in nothing then, so no
   * receipt comes for the delivery that carried it.
   */
  promptBlocked?: (prompt: string, why: string) => void;
}

/** The project's prompt hook, telling the driver of a prompt it blocked. */
function promptHook(hook: HookCallback, blocked: SessionCallbacks["promptBlocked"]): HookCallback {
  return async (input, id, options) => {
    const out = await hook(input, id, options);
    if (blocked && input.hook_event_name === "UserPromptSubmit" && "decision" in out && out.decision === "block") blocked(input.prompt, out.reason ?? "");
    return out;
  };
}

/**
 * How long claude waits on the policy hook, in seconds. A hook that times out counts as a failure, which this hook's
 * `onFailure: 'block'` turns into a refused call (seen live: a timed-out hook blocked the call). The office answers it at
 * once, so the limit only counts while no office is there.
 */
export const POLICY_HOOK_TIMEOUT_SECONDS = OFFICE_AWAY_SECONDS;

/** The pipeline guard may ask the office's gate, which ends it at `GUARD_TIMEOUT_MS`; claude waits longer, for an office that is away. */
export const GUARD_HOOK_TIMEOUT_SECONDS = Math.max(GUARD_TIMEOUT_MS / 1000 + 5, OFFICE_AWAY_SECONDS);

/**
 * The safe stop's gate answers at once. Short, so a callback lost to an office restart costs the call a moment, not a
 * wait; a gate that fails lets the call run (it only matters while the session ends, and `end()` interrupts after).
 * On purpose the one hook here without `onFailure: 'block'`: it guards nothing the others do not, and with it every call
 * waiting on it as the office restarts would be refused, in every session.
 */
const GATE_HOOK_TIMEOUT_SECONDS = 30;

/**
 * The context size near which claude shortens a conversation (founder, 24 December 2026), as in the founder's own terminal:
 * 400k tokens on Opus 5.6, 300k on every other model; it compacts about 32k below. Passed inline because a session loads
 * none of the person's settings. Claude caps it at the model's own window, so a smaller model is never raised. It takes
 * effect when a session's claude starts, not in one that runs. Null leaves claude's own default for every model.
 * As infinitary's claudeCompactionSettings passes it.
 */
export const COMPACT_WINDOW: { every: number; models: Readonly<Record<string, number>> } | null = {
  every: 300_000,
  models: { "claude-opus-5-6": 400_000 },
};

export function compactSettings(window = COMPACT_WINDOW): { autoCompactWindow?: number; modelSettings?: Record<string, { autoCompactWindow: number }> } {
  if (!window) return {};
  return {
    autoCompactWindow: window.every,
    modelSettings: Object.fromEntries(Object.entries(window.models).map(([model, size]) => [model, { autoCompactWindow: size }])),
  };
}

const toolServerRule = (name: string): string => `mcp__${name}`;

/**
 * The seat's prompt with the project's instructions. A resumed conversation is sent the prompt composed now: claude records
 * a conversation's prompt on its first request and, by default, sends that record on every resume even when the new launch
 * passes another (`snapshot`), so a session revived or moved into the office would keep the seat and brief it first ran with.
 */
function systemPrompt(spec: ClaudeSessionSpec): Options["systemPrompt"] {
  const project = spec.instructions ? [projectInstructionsText(spec.instructions)] : [];
  const prompt = spec.shape.systemPrompt;
  const fresh = "resume" in spec.session ? { snapshot: false } : {};
  if ("preset" in prompt) return { type: "preset", preset: "claude_code", append: [prompt.append, ...project].filter(Boolean).join("\n\n"), ...fresh };
  const parts = [...prompt.parts, ...project];
  return "resume" in spec.session ? { type: "custom", prompt: parts, snapshot: false } : parts;
}

function permissions(spec: ClaudeSessionSpec): Pick<Options, "permissionMode" | "settings" | "allowedTools"> {
  const servers = Object.keys(spec.mcpServers ?? {}).map(toolServerRule);
  const inline = { ...compactSettings(), ...(spec.attribution ? { attribution: { ...spec.attribution } } : {}), ...(spec.shape.projectSkillsOnly ? { disableBundledSkills: true } : {}) };
  if (spec.shape.seat === "lead") {
    return {
      permissionMode: "dontAsk",
      settings: { ...inline, permissions: { deny: [...spec.rules.deny] } },
      allowedTools: [...(spec.shape.allowedTools ?? []), ...servers],
    };
  }
  const { allow, ask, deny, defaultMode } = spec.rules;
  return {
    ...(defaultMode ? { permissionMode: defaultMode } : {}),
    settings: { ...inline, permissions: { allow: [...allow], ask: [...ask], deny: [...deny] } },
    ...(servers.length > 0 || spec.shape.allowedTools ? { allowedTools: [...(spec.shape.allowedTools ?? []), ...servers] } : {}),
  };
}

export function claudeOptions(spec: ClaudeSessionSpec, callbacks: SessionCallbacks): Options {
  const { shape } = spec;
  return {
    cwd: spec.cwd,
    pathToClaudeCodeExecutable: spec.executable,
    env: { ...spec.env, ...shape.env },
    // None of the person's settings, hooks, plugins, servers or memory: the shape and the rules above are the session's.
    // The project's settings neither: its skills and subagents come as the plugin the office staged, with nothing else.
    settingSources: [],
    ...(spec.projectSkills ? { plugins: [{ type: "local" as const, path: spec.projectSkills.plugin, skipMcpDiscovery: true }] } : {}),
    strictMcpConfig: true,
    systemPrompt: systemPrompt(spec),
    ...(shape.tools ? { tools: [...shape.tools] } : {}),
    ...(shape.agents ? { agents: { ...shape.agents } } : {}),
    disallowedTools: [...new Set([...NEVER_OFFERED, ...(shape.disallowedTools ?? [])])],
    ...permissions(spec),
    // The inline settings are permission rules, the compaction window, the project's attribution texts and whether claude's own skills are off (never env or credentials), so the command line, which other users
    // of the machine can read, shows nothing secret. Kept on argv, as the live proof ran it: over stdin (`initialize`)
    // they would be sent again by every reattach's initialize, which is not yet proven against a running claude.
    settingsDelivery: "argv",
    ...(spec.mcpServers ? { mcpServers: { ...spec.mcpServers } } : {}),
    canUseTool: callbacks.canUseTool,
    hooks: {
      PreToolUse: [
        // No matcher: every call. A failed or cut callback refuses the call, so nothing runs unchecked.
        ...(spec.guard ? [{ hooks: [spec.guard], timeout: GUARD_HOOK_TIMEOUT_SECONDS, onFailure: "block" as const }] : []),
        ...(spec.projectHooks ? [{ hooks: [spec.projectHooks.pre], timeout: spec.projectHooks.preTimeout, onFailure: "block" as const }] : []),
        ...(shape.policy ? [{ hooks: [shape.policy], timeout: POLICY_HOOK_TIMEOUT_SECONDS, onFailure: "block" as const }] : []),
        ...(spec.projectSkills ? [{ matcher: "Skill", hooks: [spec.projectSkills.gate], onFailure: "block" as const }] : []),
        { hooks: [callbacks.gate], timeout: GATE_HOOK_TIMEOUT_SECONDS },
      ],
      ...(spec.projectHooks ? { PostToolUse: [{ hooks: [spec.projectHooks.post], timeout: spec.projectHooks.postTimeout }] } : {}),
      // Once per prompt claude takes in, and once per stop (seen live: claude 2.1.353 runs neither for a stop hook's own
      // feedback); a cut callback lets the turn go on, as a failed hook there does in Claude Code.
      ...(spec.projectHooks?.prompt ? { UserPromptSubmit: [{ hooks: [promptHook(spec.projectHooks.prompt, callbacks.promptBlocked)], timeout: spec.projectHooks.promptTimeout }] } : {}),
      ...(spec.projectHooks?.stop ? { Stop: [{ hooks: [spec.projectHooks.stop], timeout: spec.projectHooks.stopTimeout }] } : {}),
      // No matcher on any: the office reads each kept hook's against the call's tool, the child's type or the error's kind.
      ...(spec.projectHooks?.failure ? { PostToolUseFailure: [{ hooks: [spec.projectHooks.failure], timeout: spec.projectHooks.failureTimeout }] } : {}),
      ...(spec.projectHooks?.childStop ? { SubagentStop: [{ hooks: [spec.projectHooks.childStop], timeout: spec.projectHooks.childStopTimeout }] } : {}),
      ...(spec.projectHooks?.turnFailed ? { StopFailure: [{ hooks: [spec.projectHooks.turnFailed], timeout: spec.projectHooks.turnFailedTimeout }] } : {}),
    },
    ...(spec.model ? { model: spec.model } : {}),
    ...(spec.effort ? { effort: spec.effort } : {}),
    ...("resume" in spec.session ? { resume: spec.session.resume } : { sessionId: spec.session.id }),
    // Claude replays each user message with its uuid once a turn takes it in: the delivery's receipt.
    extraArgs: { "replay-user-messages": null },
    includePartialMessages: false,
    ...(callbacks.stderr ? { stderr: callbacks.stderr } : {}),
    ...(spec.spawn ? { spawnClaudeCodeProcess: spec.spawn } : {}),
  };
}
