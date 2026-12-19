// What a Pi session in the office runs: the person's own installed `pi`, in an environment built from the same allowlist
// as a Claude session's, so nothing of the office's own environment and no credential reaches it. Pi signs in with what it
// keeps for itself (its own login under the person's HOME); the office never reads, stores or passes a credential, and an
// API key the person keeps only in their shell's environment does not reach it.

import { CLAUDE_ENV_KEEP, findInstalled, fromLoginShell, knownClaudeHomes } from "./claude-env.ts";

/** Names an extra variable may never have: a credential or provider setting, and the office's and herdr's own variables. */
const REFUSED_EXTRA = /^(ANTHROPIC_|CLAUDE|OPENAI_|GEMINI_|AWS_|GOOGLE_|VERTEX_|AZURE_|PI_|HERDR_|INBOX_)/;

/** A Pi session's whole environment. */
export function piEnv(base: NodeJS.ProcessEnv, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of CLAUDE_ENV_KEEP) {
    const value = base[key];
    if (value) env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || REFUSED_EXTRA.test(key)) throw new Error(`a session's environment never carries ${key}`);
    env[key] = value;
  }
  return env;
}

/** The person's `pi`, or null: the office then says Pi is not installed rather than using another binary. */
export async function resolvePi(env: NodeJS.ProcessEnv = process.env, homes: readonly string[] = knownClaudeHomes(env)): Promise<string | null> {
  return findInstalled("pi", env, homes) ?? (await fromLoginShell("pi", env));
}
