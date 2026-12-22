// A project's own skills and subagents, for a session the office runs. A Claude session loads no setting sources
// (claude-options.ts), and claude finds a project's `.claude/skills` and `.claude/agents` only through its project source,
// which also brings the project's `.claude/settings.json`: its hooks, live and not the kept copies the office runs
// (project-hooks.ts), with the rest of that file. So the office hands the session the two parts itself, in a local plugin
// it stages in the session's own folder with nothing else in it (no hook, command, server or setting), which claude lists
// as `project:<name>`: links to the checkout's skill folders, and copies of its agent files, since claude follows a linked
// skill folder but passes over a linked agent file (measured with claude 2.1.353). A Pi session is handed the same skills
// as `--skill` paths: in RPC mode Pi loads a project's `.agents/skills` only for a folder the person trusted.
//
// Only what can act by itself is refused: a skill declaring hooks or `allowed-tools` (repo text approving tools past the
// founder's permission card), or running a command as it loads (`` !`cmd` ``); an agent declaring hooks, servers or a
// permission mode. A skill's link is live, so a gate asks again before each Skill call; an agent's copy is as checked.
// Everything else a skill says goes through the session's tools, its permissions, the pipeline guard and the kept hooks,
// as the project's AGENTS.md does.
//
// Adapted from infinitary src/core/session/projectResources.ts (PROJECT_SKILL_DIRS, skillFolders),
// src/core/claude/claudeProjectResources.ts (CLAUDE_PROJECT_PLUGIN, stageClaudeSkills) and
// src/core/claude/claudeClientTools.ts (claudeSkillHooksGate): see THIRD_PARTY_NOTICES.md.

import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";

/** The checkout's skill folders, in the order a name is decided. */
export const PROJECT_SKILL_DIRS = [join(".claude", "skills"), join(".agents", "skills")] as const;
export const PROJECT_AGENTS_DIR = join(".claude", "agents");
/** The plugin name claude lists the project's skills and agents under. */
export const PROJECT_PLUGIN = "project";

export interface ProjectSkill {
  name: string;
  dir: string;
}

export interface ProjectAgent {
  name: string;
  file: string;
  /** The file as it was checked: what the session is handed. */
  text: string;
}

export interface ProjectSkills {
  skills: ProjectSkill[];
  agents: ProjectAgent[];
  /** What was found and is not handed to the session, and why: for the session's log. */
  refused: Array<{ kind: "skill" | "agent"; name: string; why: string }>;
}

const MAX_BYTES = 1024 * 1024;

function read(path: string): string | null {
  try {
    const stat = statSync(path);
    return stat.isFile() && stat.size <= MAX_BYTES ? readFileSync(path, "utf8") : null;
  } catch {
    return null;
  }
}

/** The top-level keys of a Markdown file's YAML frontmatter, and their values as written on the key's line. */
function frontmatter(text: string): Map<string, string> {
  const keys = new Map<string, string>();
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return keys;
  for (const line of lines.slice(1)) {
    if (line.trim() === "---") break;
    const key = /^([A-Za-z][\w-]*)\s*:(.*)$/.exec(line);
    if (key) keys.set(key[1]!, key[2]!.trim());
  }
  return keys;
}

/** Why a skill is not handed to a session: what in it would act by itself. Null: it is only words and files. */
export function skillRefusal(text: string): string | null {
  const keys = frontmatter(text);
  if (keys.has("hooks")) return "it declares hooks of its own";
  if (keys.has("allowed-tools")) return "it approves tools of its own (allowed-tools)";
  if (/!`[^`\n]+`/.test(text)) return "it runs a command as it loads (!`...`)";
  return null;
}

/** Why a skill any crew member may use is not handed to a lead: it would run in a subagent, and a lead has only the research one. */
export function leadSkillRefusal(text: string): string | null {
  const keys = frontmatter(text);
  return skillRefusal(text) ?? (keys.has("context") || keys.has("agent") ? "it runs in a subagent of its own, and only the research subagent works for a lead" : null);
}

/** Why a subagent is not handed to a session. */
export function agentRefusal(text: string): string | null {
  const keys = frontmatter(text);
  for (const key of ["hooks", "mcpServers", "permissionMode"]) if (keys.has(key)) return `it declares ${key} of its own`;
  return null;
}

/** The checkout's skills (a folder holding a SKILL.md, the first skill folder holding a name winning) and subagents, checked. A lead gets the skills only. */
export function projectSkills(cwd: string, seat: "crew" | "lead" = "crew"): ProjectSkills {
  const out: ProjectSkills = { skills: [], agents: [], refused: [] };
  const seen = new Set<string>();
  for (const root of PROJECT_SKILL_DIRS.map((d) => join(cwd, d))) {
    for (const name of entries(root)) {
      if (name.startsWith(".") || seen.has(name)) continue;
      const dir = join(root, name);
      const text = read(join(dir, "SKILL.md"));
      if (text === null) continue;
      seen.add(name);
      const why = seat === "lead" ? leadSkillRefusal(text) : skillRefusal(text);
      if (why) out.refused.push({ kind: "skill", name, why });
      else out.skills.push({ name, dir });
    }
  }
  // A lead's one subagent is the office's own.
  if (seat === "lead") return out;
  for (const entry of entries(join(cwd, PROJECT_AGENTS_DIR))) {
    if (entry.startsWith(".") || !entry.endsWith(".md")) continue;
    const file = join(cwd, PROJECT_AGENTS_DIR, entry);
    const text = read(file);
    if (text === null) continue;
    const name = entry.slice(0, -3);
    const why = agentRefusal(text);
    if (why) out.refused.push({ kind: "agent", name, why });
    else out.agents.push({ name, file, text });
  }
  return out;
}

function entries(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/**
 * Stages the skills and agents as a local plugin in `dir`, a folder of the session's own outside the checkout: a manifest,
 * one link per skill folder and a copy of each agent file as it was checked, and nothing else. Made from nothing at each start, so claude lists what the
 * checkout has now. Null when there is nothing to stage (and `dir` is gone).
 */
export function stageProjectPlugin(found: ProjectSkills, dir: string): string | null {
  // The links are removed, never followed: the skills stay where they are.
  rmSync(dir, { recursive: true, force: true });
  if (!found.skills.length && !found.agents.length) return null;
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: PROJECT_PLUGIN, description: "The project's own skills and subagents, as the office hands them to this session." }));
  if (found.skills.length) {
    mkdirSync(join(dir, "skills"));
    for (const skill of found.skills) symlinkSync(skill.dir, join(dir, "skills", skill.name), "dir");
  }
  if (found.agents.length) {
    mkdirSync(join(dir, "agents"));
    for (const agent of found.agents) writeFileSync(join(dir, "agents", `${agent.name}.md`), agent.text);
  }
  return dir;
}

/** A Pi session's flags for the same skills: Pi takes each `--skill` path whatever the folder's trust. */
export function piSkillArgs(found: ProjectSkills): string[] {
  return found.skills.flatMap((s) => ["--skill", s.dir]);
}

const REFUSED = "This skill of the project's now has a part that acts by itself (hooks, allowed-tools or a command run as it loads), which the office does not hand a session, so it was not loaded.";
const NOT_THE_PROJECTS = "A lead uses only its project's own skills, as the office hands them, and this is not one of them.";
const UNCHECKED = "A skill of the project's staged for this session now has a part that acts by itself, and this call names no skill the office could check, so it was not loaded.";

/**
 * Asked before each Skill call (PreToolUse, matcher Skill): a staged skill reads as it does now through its link, so one
 * edited since the start to act by itself is refused. Fails closed: while any staged skill would be refused, a call
 * naming none of them is refused too, since claude may know a skill by a name this misses. A lead's call must name one of
 * them: claude has skills of its own, and a lead's seat is not theirs to widen.
 */
export function projectSkillGate(plugin: string, seat: "crew" | "lead" = "crew"): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse" || input.tool_name !== "Skill") return {};
    const staged = entries(join(plugin, "skills")).map((folder) => {
      const text = read(join(plugin, "skills", folder, "SKILL.md")) ?? "";
      const named = frontmatter(text).get("name")?.replace(/^["']|["']$/g, "");
      return { names: [folder, ...(named ? [named] : [])], refused: (seat === "lead" ? leadSkillRefusal(text) : skillRefusal(text)) !== null };
    });
    if (seat === "crew" && !staged.some((s) => s.refused)) return {};
    const asked = (input.tool_input as { skill?: unknown } | undefined)?.skill;
    const name = typeof asked === "string" ? (asked.replace(/^\//, "").split(":").at(-1) ?? "") : "";
    const matched = staged.filter((s) => s.names.includes(name));
    const reason = !matched.length ? (seat === "lead" ? NOT_THE_PROJECTS : UNCHECKED) : matched.some((s) => s.refused) ? REFUSED : null;
    return reason ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } } : {};
  };
}
