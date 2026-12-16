// What makes a session talk protocol v2 at its start (agent-talk DESIGN §4): the office's tools, served for it, and its
// talk version said. Claude gets `inbox mcp` as its `office` MCP server with every office tool pre-allowed; Pi gets
// `--inbox-talk 2`, which the office's Pi extension reads to register the same catalogue as Pi tools.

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

/** The start flags for a talk version: none for v1, so today's starts are unchanged. */
export function talkFlags(harness: string, talk: 1 | 2): string[] {
  if (talk !== 2) return [];
  return harness === "claude" ? officeToolsFlags() : harness === "pi" ? ["--inbox-talk", "2"] : [];
}
