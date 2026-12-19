// `inbox mcp`: the office's tools for one agent session, served over stdio (MCP) to a harness that runs it as a
// subprocess (agent-talk DESIGN §3.2, §7 step 4). The session is told who it is as the CLI is (its harness's environment,
// or --harness and --session); its tools are the catalogue's for its seat, which the office gives with the team brief.
// Every call goes to the agent HTTP API, as the CLI's do: nothing here decides anything.
import type { Readable, Writable } from "node:stream";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createAgentClient, createAgentRequest } from "../shared/agent-client.ts";
import { OFFICE_RULES, runTool, toolsFor, type OfficeTool, type ToolRole } from "../shared/office-tools.ts";
import { projectRoot } from "../shared/project.ts";
import type { SessionInput, TalkSeat } from "../shared/types.ts";

/** What Claude Code names a call's tool_use id in an MCP request's `_meta`: a side effect is keyed on it. */
const TOOL_USE_ID = "claudecode/toolUseId";
/** A seat the office did not give (an office that predates seats, or out of reach at start): only what every agent has. */
const FALLBACK_SEAT: TalkSeat = { role: "crew", features: [] };

/** One tool as the model reads it: a core tool of this role is loaded up front, the rest wait behind tool search. */
export function listed(tool: OfficeTool, role: ToolRole) {
  return {
    name: tool.name, description: tool.description, inputSchema: tool.parameters,
    ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}),
    ...(tool.core.includes(role) ? { _meta: { "anthropic/alwaysLoad": true } } : {}),
  };
}

export interface McpOptions { baseUrl?: string; input?: Readable; output?: Writable }

/**
 * Serves the session's tools until the harness closes the pipe. When the tools are first listed the office is told the
 * session reads talk protocol v2 (its deliveries are typed with the `<office …>` tag from then on) and asked its seat.
 */
export async function serveMcp(session: SessionInput, options: McpOptions = {}): Promise<void> {
  const client = createAgentClient({ session, ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}) });
  const request = createAgentRequest(options.baseUrl ? { baseUrl: options.baseUrl } : {});
  const project = session.cwd ? projectRoot(session.cwd) : undefined;
  let seat: TalkSeat | null = null;
  const tools = async () => {
    if (!seat) {
      try {
        await client.talk({ version: 2 });
        seat = (await client.team()).talk ?? FALLBACK_SEAT;
      }
      catch (err) {
        process.stderr.write(`inbox mcp: the office did not take this session's talk version or say its seat (${err instanceof Error ? err.message : String(err)}); serving what every agent has\n`);
        return { role: FALLBACK_SEAT.role, list: toolsFor(FALLBACK_SEAT.role, FALLBACK_SEAT.features) };
      }
    }
    return { role: seat.role, list: toolsFor(seat.role, seat.features) };
  };
  const server = new Server({ name: "office", version: "1.0.0" }, { capabilities: { tools: {} }, instructions: OFFICE_RULES });
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const { role, list } = await tools();
    return { tools: list.map((t) => listed(t, role)) };
  });
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = (await tools()).list.find((t) => t.name === req.params.name);
    const id = req.params._meta?.[TOOL_USE_ID];
    const out = tool
      ? await runTool(tool, req.params.arguments, { client, request, session, ...(project ? { project } : {}), ...(typeof id === "string" && id ? { callId: id } : {}) })
      : { text: JSON.stringify({ refused: `${req.params.name} is not one of your office tools` }), isError: true };
    return { content: [{ type: "text" as const, text: out.text }], ...(out.isError ? { isError: true } : {}) };
  });
  await server.connect(new StdioServerTransport(options.input, options.output));
}
