// What a Claude SDK session runs: the person's own installed, signed-in `claude` (never the SDK's bundled binary), in an
// environment built from an allowlist, so nothing of the office's own environment and no credential reaches it. Its login
// is the one `claude` keeps for itself; the office never reads, stores or passes a credential.
// Adapted from infinitary src/core/claude/claudeCli.ts (knownClaudeHomes, resolveClaudeExecutable, the login-shell
// lookup, claudeEnvFor's credential names): see THIRD_PARTY_NOTICES.md.

import { execFile } from "node:child_process";
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { limit } from "../../shared/patience.ts";

/** What a session gets of the office's environment: enough for `claude` to run and to find its own login. */
export const CLAUDE_ENV_KEEP = ["HOME", "PATH", "TMPDIR", "USER", "LOGNAME", "SHELL", "LANG", "TERM"] as const;

/**
 * Set for every session: the state events the driver's state model reads (idle, running, requires_action), no terminal
 * title, and no auto memory (with no setting sources alone, claude still made empty memory folders; measured).
 */
export const CLAUDE_SESSION_ENV = {
  CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
  CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
} as const;

/**
 * Names an extra variable may never have: a credential, anything that would point `claude` at another login, account or
 * provider, and the office's and herdr's own variables. Extras are the office's (a dev server's port), never the agent's.
 */
const REFUSED_EXTRA = /^(ANTHROPIC_|CLAUDE|AWS_|GOOGLE_|VERTEX_|HERDR_|INBOX_)/;

/** A session's whole environment: the SDK's `env` replaces the child's, it does not merge. */
export function claudeEnv(base: NodeJS.ProcessEnv, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of CLAUDE_ENV_KEEP) {
    const value = base[key];
    if (value) env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || REFUSED_EXTRA.test(key)) throw new Error(`a session's environment never carries ${key}`);
    env[key] = value;
  }
  return { ...env, ...CLAUDE_SESSION_ENV };
}

/**
 * Where an installed `claude` usually lives, checked before PATH: its own installer, Homebrew on Apple silicon and on
 * Intel, then the Node version managers' global bins. An office started from launchd sees only the login PATH.
 */
export function knownClaudeHomes(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.HOME?.trim() || homedir();
  const homes = [
    join(home, ".local", "bin"),
    join(home, ".claude", "local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".volta", "bin"),
    join(home, ".npm-global", "bin"),
  ];
  for (const version of nodeVersions(join(home, ".nvm", "versions", "node"))) homes.push(join(version, "bin"));
  return homes;
}

function nodeVersions(root: string): string[] {
  try {
    return readdirSync(root).sort().reverse().map((name) => join(root, name));
  } catch {
    return [];
  }
}

function executable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The person's `claude`: the known homes, then PATH. Null when neither has one. */
export function findClaude(env: NodeJS.ProcessEnv = process.env, homes: readonly string[] = knownClaudeHomes(env)): string | null {
  return findInstalled("claude", env, homes);
}

/** The person's installed `name` (a harness's command): the known homes, then PATH. Null when neither has one. */
export function findInstalled(name: string, env: NodeJS.ProcessEnv = process.env, homes: readonly string[] = knownClaudeHomes(env)): string | null {
  for (const dir of [...homes, ...(env.PATH ?? "").split(delimiter)]) {
    if (!dir) continue;
    const path = join(dir, name);
    if (executable(path)) return path;
  }
  return null;
}

/** Asks the person's login shell where `claude` is, for an install neither the known homes nor PATH name. */
export function claudeFromLoginShell(env: NodeJS.ProcessEnv = process.env, timeoutMs = limit(5000)): Promise<string | null> {
  return fromLoginShell("claude", env, timeoutMs);
}

/** Asks the person's login shell where the command `name` is. */
export function fromLoginShell(name: string, env: NodeJS.ProcessEnv = process.env, timeoutMs = limit(5000)): Promise<string | null> {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) return Promise.resolve(null);
  const shell = env.SHELL?.trim() || "/bin/zsh";
  return new Promise((resolve) => {
    execFile(shell, ["-lc", `command -v ${name}`], { timeout: timeoutMs, env: { ...env } }, (error, stdout) => {
      if (error) return resolve(null);
      const line = String(stdout).trim().split("\n").pop()?.trim();
      resolve(line?.startsWith("/") && executable(line) ? line : null);
    });
  });
}

/** The person's `claude`, or null: the office then says Claude Code is not installed rather than using another binary. */
export async function resolveClaude(env: NodeJS.ProcessEnv = process.env, homes?: readonly string[]): Promise<string | null> {
  return findClaude(env, homes) ?? (await claudeFromLoginShell(env));
}
