// `inbox mcp`: the office's tools for one agent session, served over stdio (MCP) to a harness that runs it as a
// subprocess (agent-talk DESIGN §3.2, §7 step 4). The session is told who it is as the CLI is (its harness's environment,
// or --harness and --session; a session the office runs, by the handle the office gives it with --handle); its tools are
// the catalogue's for its seat, which the office gives with the team brief, and follow the seat when it changes.
// Every call goes to the agent HTTP API, as the CLI's do: nothing here decides anything.
import type { Readable, Writable } from "node:stream";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { AGENT_WAIT_MS, createAgentClient, createAgentRequest } from "../shared/agent-client.ts";
import { limit } from "../shared/patience.ts";
import { OFFICE_RULES, runTool, SEAT_REFRESH_MS, seatKey, servedTool, toolsFor } from "../shared/office-tools.ts";
import { runChecks } from "./pipeline-check.ts";
import { projectRoot } from "../shared/project.ts";
import type { SessionInput, TalkSeat } from "../shared/types.ts";

/** What Claude Code names a call's tool_use id in an MCP request's `_meta`: a side effect is keyed on it. */
const TOOL_USE_ID = "claudecode/toolUseId";
/** A seat the office did not give (an office that predates seats, or out of reach at start): only what every agent has. */
const FALLBACK_SEAT: TalkSeat = { role: "crew", features: [] };

/**
 * How soon the seat is asked again while the office has not said it. A session the office starts lists its tools while the
 * office still waits for it to come up, and is not known there by its handle until it has.
 */
const UNKNOWN_RETRY_MS = 1_000;

/** `seatMs`: how often the seat is asked again (SEAT_REFRESH_MS). */
export interface McpOptions { baseUrl?: string; input?: Readable; output?: Writable; seatMs?: number }

/**
 * Serves the session's tools until the harness closes the pipe. When the tools are first listed the office is told the
 * session reads talk protocol v2 (its deliveries are typed with the `<office …>` tag from then on) and asked its seat.
 * The seat is asked again every `seatMs`, and at once when the session calls a tool it was not served; when it changed
 * (an agent appointed lead, a team that gained a pipeline or a feature), the harness is told to list the tools again. A seat
 * the office could not say at first is served as every agent's, asked for until it is known, and then listed again too.
 */
export async function serveMcp(session: SessionInput, options: McpOptions = {}): Promise<void> {
  const office = { ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}), writeTimeoutMs: limit(AGENT_WAIT_MS) };
  const client = createAgentClient({ session, ...office });
  const request = createAgentRequest(office);
  const project = session.cwd ? projectRoot(session.cwd) : undefined;
  const server = new Server({ name: "office", version: "1.0.0" }, { capabilities: { tools: { listChanged: true } }, instructions: OFFICE_RULES });
  let seat: TalkSeat | null = null;
  /** The seat whose tools the harness was last given, or told to list again for. */
  let listed: string | null = null;
  let told = false;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  const ask = async (): Promise<void> => {
    if (!told) { await client.talk({ version: 2 }, { timeoutMs: limit(5000) }); told = true; }
    seat = (await client.team()).talk ?? FALLBACK_SEAT;
  };
  /** Has the harness list its tools again when it holds another seat's; true when it was told. */
  const announce = async (): Promise<boolean> => {
    if (!seat || listed === null || seatKey(seat) === listed) return false;
    listed = seatKey(seat);
    await server.sendToolListChanged();
    return true;
  };
  /** Asks the seat again. Out of reach, the tools stay as they are. */
  const reseat = async (): Promise<boolean> => {
    try { await ask(); return await announce(); } catch { return false; }
  };
  const seatMs = options.seatMs ?? SEAT_REFRESH_MS;
  const askAgain = (): void => {
    if (stopped) return;
    timer = setTimeout(() => void reseat().finally(askAgain), seat ? seatMs : Math.min(seatMs, UNKNOWN_RETRY_MS));
    timer.unref();
  };
  const tools = async () => {
    if (!seat) {
      try { await ask(); }
      catch (err) {
        process.stderr.write(`inbox mcp: the office did not take this session's talk version or say its seat (${err instanceof Error ? err.message : String(err)}); serving what every agent has until it does\n`);
      }
      if (!timer) askAgain();
    }
    const now = seat ?? FALLBACK_SEAT;
    return { seat: now, list: toolsFor(now.role, now.features) };
  };
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const { seat: now, list } = await tools();
    listed = seatKey(now);
    return { tools: list.map((t) => servedTool(t, now.role)) };
  });
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const named = async () => (await tools()).list.find((t) => t.name === req.params.name);
    // A tool it was not served may be one its seat has gained since it was last asked.
    const tool = (await named()) ?? (seat && await reseat() ? await named() : undefined);
    // A call may be the first to learn the seat, after a start that could not.
    await announce();
    const id = req.params._meta?.[TOOL_USE_ID];
    const out = tool
      ? await runTool(tool, req.params.arguments, { client, request, session, check: runChecks, ...(project ? { project } : {}), ...(typeof id === "string" && id ? { callId: id } : {}) })
      : { text: JSON.stringify({ refused: `${req.params.name} is not one of your office tools` }), isError: true };
    return { content: [{ type: "text" as const, text: out.text }], ...(out.isError ? { isError: true } : {}) };
  });
  const input = options.input ?? process.stdin;
  const stop = () => { stopped = true; if (timer) clearTimeout(timer); };
  input.once("end", stop); input.once("close", stop);
  server.onclose = stop;
  await server.connect(new StdioServerTransport(options.input, options.output));
}
