// The person's own permission rules, for a session that loads no setting sources. Crew started in a terminal today get the
// person's settings; an SDK session loads none of them (no MCP servers, plugins or hooks of theirs), so the host reads only
// the `permissions` block of the same files and passes it inline, where it applies even with no setting sources.
// Nothing else of those files is read: `env` can hold secrets, and hooks or servers would run the person's code.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";

/** The modes a session may run in. `bypassPermissions` is never passed on: the SDK needs an opt-in the office never gives. */
const MODES: readonly PermissionMode[] = ["default", "acceptEdits", "plan", "dontAsk", "auto"];

export interface PermissionRules {
  defaultMode: PermissionMode | null;
  allow: string[];
  ask: string[];
  deny: string[];
  /** What was read and left out, and why: for the session's log, never its prompt. */
  notes: string[];
}

/** The files today's terminal crew load, lowest precedence first: the person's, the project's, the project's local. */
export function settingsFiles(home: string, cwd: string): string[] {
  return [join(home, ".claude", "settings.json"), join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")];
}

const rules = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : []);

/**
 * The files' `permissions` merged in Claude's order: the rule lists add up (each rule once), and the most specific file's
 * `defaultMode` wins. A refused mode is left out, so the next file's mode (or claude's default) applies.
 */
export function personRules(files: readonly string[]): PermissionRules {
  const out: PermissionRules = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    let permissions: unknown;
    try {
      permissions = (JSON.parse(text) as { permissions?: unknown } | null)?.permissions;
    } catch {
      out.notes.push(`${file}: not JSON, its permissions were not read`);
      continue;
    }
    if (!permissions || typeof permissions !== "object") continue;
    const p = permissions as Record<string, unknown>;
    for (const list of ["allow", "ask", "deny"] as const) {
      for (const rule of rules(p[list])) if (!out[list].includes(rule)) out[list].push(rule);
    }
    const mode = p.defaultMode;
    if (mode === undefined) continue;
    if (typeof mode === "string" && (MODES as readonly string[]).includes(mode)) out.defaultMode = mode as PermissionMode;
    else out.notes.push(`${file}: defaultMode ${JSON.stringify(mode)} refused`);
  }
  return out;
}

/** What a lead seat takes of the person's rules: only `deny`, which narrows it. An allow or a mode would widen it. */
export function leadRules(person: PermissionRules): PermissionRules {
  return { defaultMode: null, allow: [], ask: [], deny: [...person.deny], notes: [...person.notes] };
}
