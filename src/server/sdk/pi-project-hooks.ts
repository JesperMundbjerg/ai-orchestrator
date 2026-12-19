// The project's own hooks in a Pi session the office runs (project-hooks.ts): a Pi extension the office loads by path beside
// its own (pi-start.ts), which runs the set the office kept for the session (named by REVIEW_INBOX_HOOK_SET) at each call,
// on Claude Code's wire (hook-steps.ts): before a call (`tool_call`), a stop refuses it and an ask goes to the founder as
// Needs you (the office's confirm), and after it (`tool_result`) a failed result becomes an error carrying the hook's words.
// A set that cannot be read back, or whose kept copies changed, refuses every call. Loaded inside pi: only node's modules,
// the hook steps and the office's tool names.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { OFFICE_TOOLS } from "../../shared/office-tools.ts";
import { afterCall, afterWords, beforeCall, beforeWords, loadRuns, PI_HOOK_SET_ENV } from "./hook-steps.ts";

type Content = { type: string; text?: string }[];

export default function projectHooks(pi: ExtensionAPI): void {
  const dir = process.env[PI_HOOK_SET_ENV];
  if (!dir) return;
  const loaded = loadRuns(dir);
  const officeTools = new Set(OFFICE_TOOLS.map((tool) => tool.name));
  const notes = new Map<string, string[]>();
  const env = process.env as Record<string, string | undefined>;
  pi.on("tool_call", async (event, ctx) => {
    if ("error" in loaded) return { block: true, reason: `Refused: the project's hooks for this session cannot run: ${loaded.error}. Ask your lead; the office must start this session again.` };
    const call = { harness: "pi" as const, cwd: ctx.cwd, tool: event.toolName, input: event.input, sessionId: ctx.sessionManager.getSessionId(), officeTools, ...(ctx.signal ? { signal: ctx.signal } : {}) };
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
    const call = { harness: "pi" as const, cwd: ctx.cwd, tool: event.toolName, input: event.input, sessionId: ctx.sessionManager.getSessionId(), officeTools, ...(ctx.signal ? { signal: ctx.signal } : {}) };
    const after = await afterCall(loaded.runs, call, { content: event.content, details: event.details, isError: event.isError }, env);
    const words = [beforeWords(said), afterWords(after)].filter(Boolean).join("\n");
    if (!words) return undefined;
    return { content: [...(event.content as Content), { type: "text", text: words }] as typeof event.content, ...(after.fail ? { isError: true } : {}) };
  });
}
