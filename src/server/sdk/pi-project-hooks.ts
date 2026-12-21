// The project's own hooks in a Pi session the office runs (project-hooks.ts): a Pi extension the office loads by path beside
// its own (pi-start.ts), which runs the set the office kept for the session (named by REVIEW_INBOX_HOOK_SET) at each call
// and turn, on Claude Code's wire (hook-steps.ts): before a call (`tool_call`), a stop refuses it and an ask goes to the
// founder as Needs you (the office's confirm), and after it (`tool_result`) a failed result becomes an error carrying the
// hook's words; a call that failed (an error result: Pi gives a call its hooks refused no result) runs `PostToolUseFailure`
// in place of `PostToolUse`, as Claude Code does, with the error's words, and what it adds follows the error. Each call is
// named by Pi's own id (`tool_use_id`). At each prompt (`input`, once per prompt, steer or follow-up) a hook's context is
// added after the prompt, the office's delivery mark kept first, and a block drops the prompt and tells the office which
// delivery it was (its driver refuses it with the hook's words). At a run's end (`agent_end`, which Pi waits for) a hook that asks the turn to go
// on is answered once the run has settled, with `Stop hook feedback`, as claude does: Pi cannot keep a run from ending in
// place. A run stopped or failed runs no stop hook, as in Claude Code; a turn whose last run failed on an error runs
// `StopFailure` once Pi has settled, past its own retries, with the error's words (its kind is `unknown`: Pi names none). Pi
// has no child agents, so no `SubagentStop`. A set that cannot be read back, or whose kept copies changed, refuses every call
// and runs nothing at a turn. The session's end is the office's to run (sdk-source.ts). Loaded inside pi: only node's
// modules, the hook steps and the office's tool names.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { OFFICE_TOOLS } from "../../shared/office-tools.ts";
import { afterCall, afterFailure, afterWords, atEnd, atPrompt, atStop, beforeCall, beforeWords, loadRuns, PI_HOOK_SET_ENV, PI_STOP_FAILURE, piPromptBlocked, runsAt, turnInput } from "./hook-steps.ts";

type Content = { type: string; text?: string }[];

/** The office's delivery mark (pi-driver.ts `piDeliveryText`): the hook reads the prompt without it, as claude's reads it. */
const MARK = /^\[Review inbox delivery: ([^\]\s]+)\]\n/;
/** How claude frames a stop hook's words when the turn goes on (claude 2.1.353). */
export const STOP_FEEDBACK = "Stop hook feedback:\n";
/** How a prompt hook's context follows the prompt in Pi, which has no place of its own for it. */
export const PROMPT_CONTEXT = "\n\nUserPromptSubmit hook additional context:\n";

export default function projectHooks(pi: ExtensionAPI): void {
  const dir = process.env[PI_HOOK_SET_ENV];
  if (!dir) return;
  const loaded = loadRuns(dir);
  const officeTools = new Set(OFFICE_TOOLS.map((tool) => tool.name));
  const notes = new Map<string, string[]>();
  const env = process.env as Record<string, string | undefined>;
  pi.on("tool_call", async (event, ctx) => {
    if ("error" in loaded) return { block: true, reason: `Refused: the project's hooks for this session cannot run: ${loaded.error}. Ask your lead; the office must start this session again.` };
    const call = { harness: "pi" as const, cwd: ctx.cwd, tool: event.toolName, input: event.input, sessionId: ctx.sessionManager.getSessionId(), toolUseId: event.toolCallId, officeTools, ...(ctx.signal ? { signal: ctx.signal } : {}) };
    const before = await beforeCall(loaded.runs, call, env);
    if (before.notes.length) notes.set(event.toolCallId, before.notes);
    if (!before.stop) return undefined;
    if (before.stop.answer === "ask" && ctx.hasUI && await ctx.ui.confirm("A project hook asks before this call", before.stop.words)) return undefined;
    notes.delete(event.toolCallId);
    return { block: true, reason: `${before.stop.answer === "ask" ? "A project hook asked before this call, and it was not allowed" : "A project hook stopped this call"}:\n${before.stop.words}` };
  });
  pi.on("tool_result", async (event, ctx) => {
    const said = notes.get(event.toolCallId) ?? [];
    notes.delete(event.toolCallId);
    if ("error" in loaded) return undefined;
    const call = { harness: "pi" as const, cwd: ctx.cwd, tool: event.toolName, input: event.input, sessionId: ctx.sessionManager.getSessionId(), toolUseId: event.toolCallId, officeTools, ...(ctx.signal ? { signal: ctx.signal } : {}) };
    const after = event.isError
      ? await afterFailure(loaded.runs, call, textOf(event.content as Content), env)
      : await afterCall(loaded.runs, call, { content: event.content, details: event.details, isError: event.isError }, env);
    const words = [beforeWords(said), afterWords(after)].filter(Boolean).join("\n");
    if (!words) return undefined;
    return { content: [...(event.content as Content), { type: "text", text: words }] as typeof event.content, ...(after.fail ? { isError: true } : {}) };
  });
  if ("error" in loaded) return;
  const runs = loaded.runs;
  const said = (ctx: { ui: { notify(message: string, type?: "info" | "warning" | "error"): void } }, lines: readonly string[], where: string) => {
    for (const line of lines) ctx.ui.notify(`A project hook ${where} did not run cleanly: ${line}`, "warning");
  };
  /** The stop hooks' words the extension sends to go on, each once; and whether the run now going came from one. */
  const feedback = new Set<string>();
  let fromFeedback = false;
  let goOn: string | null = null;
  /** How the run Pi last ended stopped: a turn whose last run failed runs its `StopFailure` hooks once Pi settles. */
  let lastEnd: ReturnType<typeof lastAssistant> = null;
  pi.on("input", async (event, ctx) => {
    // A stop hook's feedback is no prompt of the person's: claude runs no prompt hook for it either.
    if (event.source === "extension" && feedback.delete(event.text)) {
      fromFeedback = true;
      return { action: "continue" };
    }
    if (!runsAt(runs, "UserPromptSubmit")) return { action: "continue" };
    const uuid = MARK.exec(event.text)?.[1] ?? null;
    const prompt = uuid ? event.text.replace(MARK, "") : event.text;
    const input = turnInput("UserPromptSubmit", { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd }, { prompt });
    const at = await atPrompt(runs, input, { cwd: ctx.cwd, env, ...(ctx.signal ? { signal: ctx.signal } : {}) });
    said(ctx, at.notes, "at a prompt");
    if (at.block) {
      ctx.ui.notify(uuid ? piPromptBlocked(uuid, at.block) : `A project hook blocked a prompt:\n${at.block}`, "warning");
      return { action: "handled" };
    }
    if (!at.context.length) return { action: "continue" };
    return { action: "transform", text: `${event.text}${PROMPT_CONTEXT}${at.context.join("\n\n")}`, ...(event.images ? { images: event.images } : {}) };
  });
  pi.on("agent_end", async (event, ctx) => {
    const active = fromFeedback;
    fromFeedback = false;
    const last = lastAssistant(event.messages);
    lastEnd = last;
    if (!runsAt(runs, "Stop")) return;
    if (last?.stopReason === "aborted" || last?.stopReason === "error") return;
    const input = turnInput("Stop", { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd }, { stop_hook_active: active, ...(last?.text ? { last_assistant_message: last.text } : {}) });
    const signal = ctx.signal;
    const at = await atStop(runs, input, { cwd: ctx.cwd, env, ...(signal ? { signal } : {}) });
    // Stopped while its hooks ran: the person's stop wins, as an interrupt does in Claude Code.
    if (signal?.aborted) return;
    said(ctx, at.notes, "at a stop");
    if (at.halt !== undefined) {
      if (at.halt) ctx.ui.notify(`A project hook stopped the session's turn: ${at.halt}`, "info");
      return;
    }
    const words = [...(at.goOn ? [`${STOP_FEEDBACK}${at.goOn}`] : []), ...at.context];
    if (words.length) goOn = words.join("\n\n");
  });
  pi.on("agent_settled", async (_event, ctx) => {
    const ended = lastEnd;
    lastEnd = null;
    // Pi retries an error it can and recovers from an overflow before it settles: an error still last failed the turn.
    if (ended?.stopReason === "error" && runsAt(runs, "StopFailure")) {
      const fields = { error: PI_STOP_FAILURE, ...(ended.error ? { error_details: ended.error } : {}), ...(ended.text ? { last_assistant_message: ended.text } : {}) };
      const input = turnInput("StopFailure", { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd }, fields);
      said(ctx, await atEnd(runs, input, { cwd: ctx.cwd, env }, "StopFailure"), "at a turn that failed");
    }
    if (goOn === null) return;
    const text = goOn;
    goOn = null;
    feedback.add(text);
    // Settled, Pi starts a run with it; were a prompt quicker, it waits behind that one's turn.
    pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
  });
}

/** The words of a message's or a result's text parts. */
function textOf(content: unknown): string {
  return (Array.isArray(content) ? (content as Content) : []).filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
}

/** The run's last assistant message: how it stopped, its text, and the error it ended on. */
function lastAssistant(messages: readonly unknown[]): { stopReason: unknown; text: string; error: string } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown; stopReason?: unknown; content?: unknown; errorMessage?: unknown };
    if (m?.role !== "assistant") continue;
    return { stopReason: m.stopReason, text: textOf(m.content), error: typeof m.errorMessage === "string" ? m.errorMessage : "" };
  }
  return null;
}
