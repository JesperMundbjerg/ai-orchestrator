// A session loads no setting sources, so claude no longer reads the project's instructions itself: the host reads them
// when a session opens and hands the text to the session's shape for its system prompt.
// Adapted from infinitary src/core/session/projectResources.ts (PROJECT_INSTRUCTION_FILES, projectInstructions) and
// src/core/claude/claudeProjectResources.ts (claudeProjectInstructionsText): see THIRD_PARTY_NOTICES.md.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The instruction files a working copy may have, the first one present winning; read from its root only. */
export const PROJECT_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

export interface ProjectInstructions {
  path: string;
  content: string;
}

export function projectInstructions(cwd: string): ProjectInstructions | null {
  for (const name of PROJECT_INSTRUCTION_FILES) {
    const path = join(cwd, name);
    try {
      if (!statSync(path).isFile()) continue;
      return { path, content: readFileSync(path, "utf8").replace(/^﻿/, "") };
    } catch {
      // Absent or unreadable: the next name, or none.
    }
  }
  return null;
}

export function projectInstructionsText(instructions: ProjectInstructions): string {
  return [
    "Project-specific instructions and guidelines:",
    `<project_instructions path="${instructions.path}">\n${instructions.content}\n</project_instructions>`,
  ].join("\n\n");
}
