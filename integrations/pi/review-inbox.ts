// Review Inbox for Pi: gives the agent `review_submit` / `review_activity` tools, delivers
// the user's replies into this running session (acknowledging each one once Pi has taken it),
// and tells the office which tool the agent is using, which helpers it has running, which model it runs
// and the session's name (Pi's /name, the one in its terminal title), which a project's lane can name it by.
// Install: add this file's absolute path to `extensions` in ~/.pi/agent/settings.json.
// Started with `--inbox-talk 2` (a crew-tree choice on talk v2), a session also gets the office's tools, the same
// catalogue `inbox mcp` serves Claude, for its seat, and the office's rules once in its system prompt.

import { Type, type TSchema } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Deliveries, type ReceiptMessage } from "./delivery.ts";
import { acknowledge, AGENT_WAIT_MS, call, createAgentClient, createAgentRequest, fetchReplies, formatReply } from "../../src/shared/agent-client.ts";
import { OFFICE_RULES, OFFICE_TOOLS, runTool, SEAT_REFRESH_MS, seatKey, toolsFor, type OfficeTool } from "../../src/shared/office-tools.ts";
import { lengthHints, MILESTONE_LIMIT, SOFT_CAPS } from "../../src/shared/decision.ts";
import { modelLabel } from "../../src/shared/models.ts";
import { projectRoot } from "../../src/shared/project.ts";
import { runChecks } from "../../src/cli/pipeline-check.ts";
import { codexHeaderReadings } from "../../src/shared/usage.ts";
import type { ActivityEvent, EffortReport, ItemType, SessionInput, SubmitResult } from "../../src/shared/types.ts";

// Receipt/persistence APIs supported against the pinned Pi SDK 0.86.0, checked below.
// Keep the narrow testable slice and an erased SDK import: no runtime SDK dependency.
interface PiModel { id: string; provider: string; reasoning?: boolean; thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>> }
type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
const THINKING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** Same supported-level rule as Pi's getSupportedThinkingLevels; no runtime SDK dependency here. */
export function thinkingLevels(model: PiModel | undefined): ThinkingLevel[] {
  if (!model) return [...THINKING_LEVELS];
  if (!model.reasoning) return ["off"];
  return THINKING_LEVELS.filter((level) => model.thinkingLevelMap?.[level] !== null && (!(level === "xhigh" || level === "max") || model.thinkingLevelMap?.[level] !== undefined));
}
interface PiContext {
  cwd: string;
  model?: PiModel;
  sessionManager: { getSessionFile(): string | undefined; getEntries?(): readonly unknown[] };
  isIdle(): boolean;
}
interface PiApi {
  on(event: "session_start", handler: (event: unknown, ctx: PiContext) => void | Promise<void>): void;
  on(event: "session_shutdown", handler: (event: unknown, ctx: PiContext) => void | Promise<void>): void;
  on(event: "agent_end", handler: (event: unknown, ctx: PiContext) => void | Promise<void>): void;
  on(event: "tool_call", handler: (event: { toolName: string; toolCallId: string; input: unknown }, ctx: PiContext) => void): void;
  on(event: "model_select", handler: (event: { model: PiModel }, ctx: PiContext) => void): void;
  on(event: "session_info_changed", handler: (event: { name: string | undefined }, ctx: PiContext) => void): void;
  on(event: "tool_execution_end", handler: (event: { toolName: string; toolCallId: string }, ctx: PiContext) => void): void;
  on(event: "after_provider_response", handler: (event: { status: number; headers: Record<string, string> }, ctx: PiContext) => void): void;
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: TSchema;
    execute(id: string, params: any, signal: AbortSignal | undefined, onUpdate: unknown, ctx: PiContext): Promise<{ content: Array<{ type: "text"; text: string }>; details: unknown }>;
  }): void;
  sendUserMessage(text: string, options?: { deliverAs: "steer" | "followUp" }): void;
  appendEntry?(customType: string, data?: unknown): void;
  on(event: "message_end", handler: (event: { message: ReceiptMessage }, ctx: PiContext) => void): void;
  getSessionName(): string | undefined;
  // Talk v2 only; a Pi without them keeps today's protocol.
  registerFlag?(name: string, options: { description?: string; type: "string"; default?: string }): void;
  getFlag?(name: string): boolean | string | undefined;
  getActiveTools?(): string[];
  setActiveTools?(names: string[]): void;
  on(event: "before_agent_start", handler: (event: { systemPromptOptions: { sections: Record<string, string> } }, ctx: PiContext) => void | Promise<void>): void;
  getThinkingLevel(): ThinkingLevel;
  setThinkingLevel(level: ThinkingLevel): void;
  on(event: "thinking_level_select", handler: (event: { level: ThinkingLevel }, ctx: PiContext) => void): void;
}

const POLL_MS = 2000;
const BACKOFF_MS = 10_000;
/** The longest a run waits for its seat to be asked again before it starts (talk v2). */
const SEAT_WAIT_MS = 1_500;

/** The session id is the session FILE'S PATH, not the id in the file's header: replies are addressed to it, so anyone submitting for this agent must use the path too. */
function sessionOf(ctx: PiContext): (SessionInput & { sessionId: string }) | null {
  const file = ctx.sessionManager.getSessionFile();
  return file ? { harness: "pi", sessionId: file, cwd: ctx.cwd } : null;
}

/** Fire and forget: the office is a view, and a tool call never waits for it. */
function report(ctx: PiContext, ...events: ActivityEvent[]): void {
  const session = sessionOf(ctx);
  // herdr's pane id finds this agent in the office however herdr names the session.
  if (session && events.length) call("/api/agent/events", { session: { ...session, paneId: process.env.HERDR_PANE_ID }, events }, 1500).catch(() => {});
}

/** The model Pi runs, as Pi names it: "anthropic/claude-opus-5-5", shown as "Opus 5.5" like everywhere in the office. */
function modelEvent(model: PiModel | undefined): ActivityEvent[] {
  if (!model?.id) return [];
  return [{ kind: "model", model: { id: `${model.provider}/${model.id}`, label: modelLabel(model.id) } }];
}

/** The session's name as Pi keeps it; none is reported too, so a cleared name is forgotten. */
function nameEvent(name: string | undefined): ActivityEvent[] {
  return [{ kind: "session_name", sessionName: name ?? null }];
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

/** The flag a crew-tree choice on talk v2 starts Pi with (the office's `talkFlags`). */
export const TALK_FLAG = "inbox-talk";
/** The prompt section the office's rules go in, once per session. */
export const RULES_SECTION = "office-talk";

/** The session as the office knows it, with herdr's pane id, which finds it however herdr names it. */
const officeSession = (session: SessionInput) => ({ ...session, paneId: process.env.HERDR_PANE_ID });

/** One office tool as a Pi tool: the catalogue's name, words and schema; what the office refuses is thrown, as Pi expects. */
function piTool(tool: OfficeTool) {
  return {
    name: tool.name,
    label: `Office ${tool.name}`,
    description: tool.description,
    parameters: tool.parameters,
    async execute(id: string, params: any, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: PiContext) {
      const own = sessionOf(ctx);
      if (!own) throw new Error("This session is not saved to disk, so the office cannot tell who is calling.");
      const session = officeSession(own);
      const out = await runTool(tool, params, { client: createAgentClient({ session, writeTimeoutMs: AGENT_WAIT_MS }), request: createAgentRequest({ writeTimeoutMs: AGENT_WAIT_MS }), session, project: projectRoot(ctx.cwd), callId: id, check: runChecks });
      if (out.isError) throw new Error(out.text);
      return text(out.text);
    },
  };
}

export default function reviewInbox(pi: PiApi): void {
  let timer: NodeJS.Timeout | null = null;
  let generation = 0;
  let effortResult: EffortReport["result"];
  const effortReport = (ctx: PiContext): EffortReport => ({ current: pi.getThinkingLevel(), levels: thinkingLevels(ctx.model), result: effortResult });
  let deliveries: Deliveries | null = null;
  let deliverySession: string | null = null;
  // Talk v2: the session the office's tools are seated for, and the tools registered so far (registered once each).
  pi.registerFlag?.(TALK_FLAG, { description: "2: talk to the Review Inbox office through its tools (talk protocol v2)", type: "string" });
  const talks = () => pi.getFlag?.(TALK_FLAG) === "2";
  let seated: string | null = null;
  // The seat its office tools are for (seatKey), and when it was last asked (SEAT_REFRESH_MS).
  let seatedAs = "";
  let seatedAt = 0;
  const registered = new Set<string>();
  /**
   * Says the session reads v2 (the first time), asks its seat, and when the seat changed (or is new) makes exactly that
   * seat's office tools active: an agent appointed lead, or on a team that gained a pipeline, gets their tools. An answer
   * that comes `late` (a run has started without it) changes nothing: the next idle poll asks again.
   */
  const seat = async (session: SessionInput & { sessionId: string }, late = () => false) => {
    const client = createAgentClient({ session: officeSession(session) });
    if (seated !== session.sessionId) await client.talk({ version: 2 });
    const now = (await client.team()).talk ?? { role: "crew" as const, features: [] };
    if (late()) return;
    seated = session.sessionId; seatedAt = Date.now();
    if (seatKey(now) === seatedAs) return;
    seatedAs = seatKey(now);
    const tools = toolsFor(now.role, now.features);
    for (const tool of tools) if (!registered.has(tool.name)) { pi.registerTool(piTool(tool)); registered.add(tool.name); }
    const office = new Set(OFFICE_TOOLS.map((t) => t.name));
    pi.setActiveTools?.([...(pi.getActiveTools?.() ?? []).filter((name) => !office.has(name)), ...tools.map((t) => t.name)]);
  };
  // Each run starts with its seat's tools as they are now (Pi 0.86.0 awaits this handler and takes setActiveTools
  // called in it): whatever it is about to act on, an office message, a founder's reply or the person's own words, it
  // acts with them. An office out of reach holds the run back at most SEAT_WAIT_MS, its tools as they were.
  pi.on("before_agent_start", async (event, ctx) => {
    const session = sessionOf(ctx);
    if (!talks() || !session) return;
    event.systemPromptOptions.sections[RULES_SECTION] = OFFICE_RULES;
    if (seated !== session.sessionId) return; // the poll seats it first
    let started = false;
    await Promise.race([seat(session, () => started).catch(() => {}), new Promise((done) => setTimeout(done, SEAT_WAIT_MS).unref?.())]);
    started = true;
  });

  pi.registerTool({
    name: "review_submit",
    label: "Review inbox",
    description:
      "Put a result in front of the user in their Review Inbox and get their answer back in this conversation. " +
      "Use at a meaningful point, not for every turn: `decide` for a concrete question with 2-3 options (or none, for an open question the user answers in words: you get \"Answer: <text>\"; one option is refused), " +
      "`try` for a preview the user should interact with (or `pages`, a walkthrough of live pages they step through), `milestone` for an increment to accept or send back: keep it short, a very short `context` (why, one or two sentences) and a very short `fixed` (what changed, one or two sentences), each at most " + MILESTONE_LIMIT + " characters, with the detail in screenshots or pages. A `try` comes back as \"Approved\" or \"Needs changes\" with a note saying what. " +
      "Write a decision the way an engineer asks a colleague, e.g. title \"Should search cover the note or sit beside it?\", " +
      "request \"I need this to finish note search. Until you answer I'll keep it docked.\", " +
      "options [\"Overlay: search covers part of the draft\", \"Docked: the editor narrows; the draft stays visible\"], " +
      "recommendation \"Docked, because writers need the draft in view\". " +
      "Attach screenshots as evidence. Resubmitting the same key revises the item. The answer arrives later as a user message.",
    parameters: Type.Object({
      type: Type.Union([Type.Literal("decide"), Type.Literal("try"), Type.Literal("milestone")]),
      title: Type.String({ description: `For decide, the question itself, ending in "?"; otherwise what this is. About ${SOFT_CAPS.title} characters` }),
      request: Type.Optional(Type.String({ description: `1-2 sentences: what you need from the user and what happens if nobody answers. About ${SOFT_CAPS.request} characters` })),
      context: Type.Optional(Type.String({ description: `Only what matters for choosing or checking, not a report of what you did; a few sentences. For a milestone: why, one or two sentences, at most ${MILESTONE_LIMIT} characters` })),
      fixed: Type.Optional(Type.String({ description: `Required for a new milestone: what was fixed or changed, one or two plain sentences, at most ${MILESTONE_LIMIT} characters; longer is refused, so put detail in screenshots or pages` })),
      recommendation: Type.Optional(Type.String({ description: "Your pick and the reason for it" })),
      options: Type.Optional(Type.Array(Type.String({ description: "\"Label: consequence in plain words\"" }), { description: "For decide: 2-3 options, or none for an open question answered in words. Never one; a recommendation needs options" })),
      check: Type.Optional(Type.String({ description: "For try: the interaction to perform and the expected behaviour" })),
      preview_url: Type.Optional(Type.String()),
      pages: Type.Optional(Type.Array(
        Type.Object({
          url: Type.String({ description: "http(s) URL of a live page, e.g. http://localhost:3000/notes?view=search. Use localhost: dev servers such as Next only answer on localhost, not 127.0.0.1" }),
          label: Type.Optional(Type.String({ description: "Short name, e.g. \"Step 2\"" })),
          look: Type.Optional(Type.String({ description: "What to look at on this page" })),
        }),
        { description: "To show what you did in the app itself: the pages to go through in order. The user sees each live in a frame and presses Next. Works on any type" },
      )),
      viewport: Type.Optional(Type.Union([Type.Literal("desktop"), Type.Literal("phone")])),
      setup: Type.Optional(Type.String()),
      screenshots: Type.Optional(Type.Array(Type.String({ description: "Absolute path of an image to attach" }))),
      videos: Type.Optional(Type.Array(Type.String({ description: "Absolute path of an MP4, WebM or MOV video to attach (up to 200 MB each; browser-supported codecs)" }))),
      key: Type.Optional(Type.String({ description: "Stable id; reuse it to revise this item" })),
      blocking: Type.Optional(Type.Boolean({ description: "true if you are waiting on this answer rather than continuing other work" })),
      task_title: Type.Optional(Type.String({ description: "Name of your overall task, e.g. \"Note search\"" })),
    }),
    async execute(_id, p, _signal, _onUpdate, ctx) {
      const session = sessionOf(ctx);
      if (!session) return text("This session is not saved to disk, so the inbox cannot route replies back to it.");
      const result = await call<SubmitResult>("/api/agent/items", {
        session,
        project: projectRoot(ctx.cwd),
        task: p.task_title ? { title: p.task_title } : undefined,
        item: {
          type: p.type as ItemType,
          title: p.title,
          key: p.key,
          request: p.request,
          context: p.context,
          fixed: p.fixed,
          recommendation: p.recommendation,
          options: p.options,
          check: p.check,
          preview: p.preview_url || (p.pages?.length && (p.viewport || p.setup)) ? { url: p.preview_url, viewport: p.viewport ?? null, setup: p.setup ?? "" } : undefined,
          pages: p.pages,
          blocking: p.blocking,
          evidence: [
            ...(p.screenshots ?? []).map((path: string) => ({ path })),
            ...(p.videos ?? []).map((path: string) => ({ path, kind: "video" as const })),
          ],
        },
      });
      const hints = lengthHints({ title: p.title, request: p.request }).map((h) => `\nHint: ${h}`).join("") + (result.warnings ?? []).map((w) => `\nWarning: ${w}`).join("");
      return text((result.changed
        ? `In the review inbox (revision ${result.revision}). The user's answer will arrive in this conversation; carry on with other work unless you are blocked on it.`
        : `Unchanged: the inbox already shows revision ${result.revision} of this item.`) + hints);
    },
  });

  pi.registerTool({
    name: "review_activity",
    label: "Review inbox activity",
    description: "Tell the Review Inbox what you are working on now and what the next milestone is. Call when the objective or next milestone changes, not every turn.",
    parameters: Type.Object({
      activity: Type.String(),
      next_milestone: Type.Optional(Type.String()),
    }),
    async execute(_id, p, _signal, _onUpdate, ctx) {
      const session = sessionOf(ctx);
      if (!session) return text("This session is not saved to disk, so the inbox cannot track it.");
      await call("/api/agent/activity", { session, activity: p.activity, nextMilestone: p.next_milestone });
      return text("Activity updated.");
    },
  });

  pi.on("session_start", (_event, ctx) => {
    const run = ++generation;
    if (timer) clearTimeout(timer);
    timer = null;
    const session = sessionOf(ctx);
    deliveries = null;
    deliverySession = session?.sessionId ?? null;
    if (!session) return;
    // Fail closed on older SDKs without durable receipt support; no fire-and-forget success.
    const receiptSupport = typeof pi.appendEntry === "function" && typeof ctx.sessionManager.getEntries === "function";
    const receipts = receiptSupport ? new Deliveries(session.sessionId, ctx.sessionManager.getEntries!(), (type, data) => pi.appendEntry!(type, data)) : null;
    deliveries = receipts;
    effortResult = undefined;
    report(ctx, ...modelEvent(ctx.model), ...nameEvent(pi.getSessionName()), { kind: "effort", effort: effortReport(ctx) });
    let reachable = false;
    const poll = async () => {
      let wait = POLL_MS;
      try {
        // First, and again after the office was out of reach: a v2 session's tools before anything it is sent; then its
        // seat again now and then while it is idle. Never mid-run: a change waits for the next run's start (adapted
        // from infinitary's PiSession.serveInstructions).
        if (talks() && seated !== session.sessionId) await seat(session);
        else if (talks() && ctx.isIdle() && Date.now() - seatedAt >= SEAT_REFRESH_MS) await seat(session, () => !ctx.isIdle());
        if (run !== generation) return;
        const control = await call<{ request: { id: string; level: string } | null }>("/api/agent/effort", {
          session: { ...session, paneId: process.env.HERDR_PANE_ID }, report: effortReport(ctx),
        }, 1500).catch(() => ({ request: null })); // Older offices still deliver replies without effort control.
        if (run !== generation) return;
        if (control.request && control.request.id !== effortResult?.id && ctx.isIdle()) {
          const { id, level } = control.request;
          let error: string | undefined;
          try {
            if (!thinkingLevels(ctx.model).includes(level as ThinkingLevel)) throw new Error("This model no longer supports that effort level");
            pi.setThinkingLevel(level as ThinkingLevel);
          } catch (err) { error = (err as Error).message; }
          effortResult = { id, error };
          report(ctx, { kind: "effort", effort: effortReport(ctx) });
        }
        for (const reply of await fetchReplies(session, "live")) {
          if (run !== generation) return;
          if (!receipts) {
            await acknowledge(session, reply.deliveryId, "Pi lacks durable message receipt support; use Pi 0.86.0 or pull delivery");
            continue;
          }
          const message = receipts.attempt(reply.deliveryId, reply.turn ?? formatReply(reply));
          if (message !== null) {
            try {
              pi.sendUserMessage(message, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
            } catch (err) {
              receipts.failed(reply.deliveryId, `Pi could not take the message: ${(err as Error).message}`);
            }
          }
          // Returning from sendUserMessage confirms nothing. A queued follow-up or async
          // preflight rejection stays uncertain until its actual user message is observed.
          const ack = receipts.acknowledgement(reply.deliveryId);
          if (ack && run === generation) {
            await acknowledge(session, reply.deliveryId, ack.error);
            if (run === generation) receipts.acknowledged(reply.deliveryId);
          }
        }
        // An office started again keeps nothing in memory: tell it the name and model again.
        if (!reachable) report(ctx, ...modelEvent(ctx.model), ...nameEvent(pi.getSessionName()));
        reachable = true;
      } catch {
        wait = BACKOFF_MS; // the inbox is not running; keep quiet and try again later
        reachable = false;
      }
      if (run !== generation) return;
      timer = setTimeout(poll, wait);
      timer.unref?.();
    };
    void poll();
  });

  pi.on("message_end", (e, ctx) => {
    if (sessionOf(ctx)?.sessionId === deliverySession) deliveries?.observe(e.message);
  });

  pi.on("tool_call", (e, ctx) => report(ctx, { kind: "tool", tool: e.toolName, callId: e.toolCallId, input: (e.input ?? {}) as Record<string, unknown> }));
  pi.on("tool_execution_end", (e, ctx) => report(ctx, { kind: "tool_end", tool: e.toolName, callId: e.toolCallId }));
  // Every turn's end repeats the model and name, so an office started later still learns them.
  pi.on("agent_end", (_e, ctx) => report(ctx, { kind: "idle" }, ...modelEvent(ctx.model), ...nameEvent(pi.getSessionName())));
  pi.on("model_select", (e, ctx) => report(ctx, ...modelEvent(e.model), { kind: "effort", effort: effortReport(ctx) }));
  pi.on("thinking_level_select", (_e, ctx) => report(ctx, { kind: "effort", effort: effortReport(ctx) }));
  pi.on("session_info_changed", (e, ctx) => report(ctx, ...nameEvent(e.name)));

  // Codex says the plan's limits, and the account's credits, in each reply's headers; the office keeps
  // the latest. A change in credits alone is sent too: at a limit's 100% only the balance moves.
  let lastLimits = "";
  pi.on("after_provider_response", (e) => {
    const limits = codexHeaderReadings(e.headers ?? {});
    const key = JSON.stringify(limits.map((l) => [l.usedPercent, l.windowMinutes, l.resetsAt, l.credits ?? null]));
    if (!limits.length || key === lastLimits) return;
    lastLimits = key;
    call("/api/agent/usage", { provider: "codex", limits }, 1500).catch(() => { lastLimits = ""; });
  });

  pi.on("session_shutdown", () => {
    generation++;
    seated = null;
    seatedAs = "";
    deliveries = null;
    deliverySession = null;
    if (timer) clearTimeout(timer);
    timer = null;
  });
}

// The adapter must accept the real pinned SDK API, not just our mocks.
reviewInbox satisfies (pi: ExtensionAPI) => void;
