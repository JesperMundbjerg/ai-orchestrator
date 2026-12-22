// Claude's own transcript of a session: `<home>/.claude/projects/<encoded cwd>/<session id>.jsonl`, written by claude.
// The office reads it for two things: whether a session can be resumed (claude resumes only what it has recorded), and
// whether a delivery's message reached claude when its receipt was lost (a ring gap, or a keeper gone).
// The session's own HOME, not the office's: claude runs with the environment the office gave it (claude-env.ts), which
// carries no CLAUDE_CONFIG_DIR. The folder encoding and the id check are the transcript copies' (records/transcripts.ts).
// Adapted from infinitary src/core/claude/claudeTranscript.ts (locateClaudeTranscript) and the resume rule of
// src/core/claude/session.ts: see THIRD_PARTY_NOTICES.md.

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { encodeClaudeProjectDir, isSessionId } from "../records/transcripts.ts";

/** The transcript's path: the encoded folder first (as given, then resolved), then any project folder holding the id. */
export function locateTranscript(home: string, cwd: string, sessionId: string): string | null {
  if (!isSessionId(sessionId)) return null;
  const file = `${sessionId}.jsonl`;
  const projects = join(home, ".claude", "projects");
  const folders = [cwd];
  try {
    folders.push(realpathSync(cwd));
  } catch {
    // A folder that is gone: its name as given is all there is.
  }
  for (const folder of folders) {
    const direct = join(projects, encodeClaudeProjectDir(folder), file);
    if (existsSync(direct)) return direct;
  }
  let dirs: string[];
  try {
    dirs = readdirSync(projects);
  } catch {
    return null;
  }
  for (const dir of dirs) {
    const candidate = join(projects, dir, file);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Claude resumes only a session it has a transcript for. */
export function canResume(home: string, cwd: string, sessionId: string): boolean {
  return locateTranscript(home, cwd, sessionId) !== null;
}

/**
 * Which of these message uuids claude recorded: a prompt is recorded under the uuid it was sent with, and one read in the
 * middle of a turn as an attachment that names it `source_uuid`.
 */
export function recordedUuids(path: string | null, uuids: Iterable<string>): Set<string> {
  const found = new Set<string>();
  if (!path) return found;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return found;
  }
  for (const uuid of uuids) if (text.includes(`"uuid":"${uuid}"`) || text.includes(`"source_uuid":"${uuid}"`)) found.add(uuid);
  return found;
}

/**
 * The transcript's entries after the one with this uuid (the last the office saw): what a gap dropped from its view.
 * Null when that entry is not there (no transcript, or claude never recorded it), so the caller cannot place the gap.
 */
export function entriesAfter(path: string | null, uuid: string): Record<string, unknown>[] | null {
  if (!path) return null;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const entries: Record<string, unknown>[] = [];
  let found = false;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // a line claude was still writing
    }
    if (found) entries.push(entry);
    else if (entry.uuid === uuid) found = true;
  }
  return found ? entries : null;
}
