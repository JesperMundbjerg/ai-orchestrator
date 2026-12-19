// What makes a session talk protocol v2 at its start (agent-talk DESIGN §4): the office's tools, served for it, and its
// talk version said. Claude gets `inbox mcp` as its `office` MCP server with every office tool pre-allowed; Codex the same
// server through its own config overrides; Pi gets `--inbox-talk 2`, which the office's Pi extension reads to register the
// same catalogue as Pi tools.

import { serviceUrl } from "../shared/agent-client.ts";
import type { CrewChoice } from "../shared/crewtree.ts";
import { OFFICE_TOOLS } from "../shared/office-tools.ts";
import { INBOX_BIN } from "../shared/pipeline-cli.ts";

/** The talk version a crew-tree choice starts on: 2 only when the founder set it, else today's. */
export const talkOf = (choice: Pick<CrewChoice, "talk">): 1 | 2 => (choice.talk === 2 ? 2 : 1);

/** `inbox mcp` as the session's `office` MCP server, reaching this office, with every office tool pre-allowed (never a prompt). */
export function officeToolsFlags(): string[] {
  const office = { command: INBOX_BIN, args: ["mcp"], env: { INBOX_URL: serviceUrl() } };
  return ["--mcp-config", JSON.stringify({ mcpServers: { office } }), "--allowedTools", OFFICE_TOOLS.map((t) => `mcp__office__${t.name}`).join(",")];
}

/**
 * A string as a TOML basic string, for a Codex `-c key=value` override (Codex reads the value as TOML, and takes text that
 * does not parse as the raw string, quotes and all). JSON's escapes are TOML's; TOML also refuses a raw DEL and a lone
 * surrogate's escape, so those are written as TOML allows.
 */
export function tomlString(value: string): string {
  return JSON.stringify(value.replace(/[\uD800-\uDFFF]/gu, "\uFFFD")).replace(/\x7F/g, "\\u007F");
}

/**
 * `inbox mcp` as a Codex session's `office` MCP server, in Codex's config shape: reaching this office, its tools
 * pre-approved (Codex asks an MCP tool's approval as a question otherwise, which the office never answers; `approve` is
 * what Codex itself saves for a tool the person always allows), and the herdr pane passed through (`env_vars`: Codex starts
 * a server with only a few of its own variables, and `inbox mcp` tells its session by the pane, as the CLI does).
 */
export function codexOfficeServer() {
  return { command: INBOX_BIN, args: ["mcp"], env: { INBOX_URL: serviceUrl() }, env_vars: ["HERDR_PANE_ID"], default_tools_approval_mode: "approve" };
}

/**
 * The office server as Codex's own config overrides (`-c key=value`), one per leaf, every value JSON (a TOML string or a
 * TOML array of strings), so what reads them back needs no TOML. Checked with `codex mcp list` (codex-cli 0.156.1, a
 * throwaway CODEX_HOME): each key is Codex's, and a wrong value is refused.
 */
export function codexOfficeFlags(): string[] {
  const value = (v: string | string[]) => (typeof v === "string" ? tomlString(v) : `[${v.map(tomlString).join(",")}]`);
  return Object.entries(codexOfficeServer()).flatMap(([key, v]) => (typeof v === "object" && !Array.isArray(v)
    ? Object.entries(v).flatMap(([name, text]) => ["-c", `mcp_servers.office.${key}.${name}=${value(text)}`])
    : ["-c", `mcp_servers.office.${key}=${value(v)}`]));
}

/** The start flags for a talk version: none for v1, so today's starts are unchanged. */
export function talkFlags(harness: string, talk: 1 | 2): string[] {
  if (talk !== 2) return [];
  return harness === "claude" ? officeToolsFlags() : harness === "codex" ? codexOfficeFlags() : harness === "pi" ? ["--inbox-talk", "2"] : [];
}
