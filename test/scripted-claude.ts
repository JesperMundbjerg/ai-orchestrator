// A scripted stand-in for the Agent SDK's `query()`, for the Claude driver's contract suite: it hands the driver's input to
// a script and emits the message shapes the test (or the script) chooses, shapes as the real client sends them (live
// proof, 2026-12-16). No process, no model. Every attachment is kept, in order.
// Adapted from infinitary tests/helpers/scriptedClaudeQuery.ts: see THIRD_PARTY_NOTICES.md.

import { randomUUID } from "node:crypto";
import type { HookCallbackMatcher, Options, PermissionResult, PermissionUpdate, Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { QueryFn } from "../src/server/sdk/claude-driver.ts";

export interface ClaudeScript {
  /** Each user message the driver writes. */
  onInput?: (message: SDKUserMessage, at: Attachment) => void;
  onInterrupt?: (at: Attachment) => void;
  /** How the initialize request goes: answered (default), refused, or never answered. */
  init?: "ok" | "fail" | "hang";
  /** A client that keeps running after its input ends. */
  ignoresEndOfInput?: boolean;
  /** A wedged client: its interrupt request is never answered. */
  interruptHangs?: boolean;
  /** applyFlagSettings rejects, as claude does for a value that would discard the flag layer. */
  refusesFlags?: boolean;
}

export interface Asked {
  requestId: string;
  result: Promise<PermissionResult>;
  abort: () => void;
}

export interface Attachment {
  options: Options;
  inputs: SDKUserMessage[];
  emit: (message: unknown) => void;
  /** Ends the stream the way a client exit does. */
  end: () => void;
  /** Ends the stream with an error, the way a crashed client does. */
  fail: (error: Error) => void;
  closed: () => boolean;
  closes: () => number;
  inputEnded: () => boolean;
  interrupts: () => number;
  flagSettings: unknown[];
  models: (string | undefined)[];
  /** Claude asks the driver's canUseTool, as the client does before a call that would prompt in a terminal. */
  ask: (toolName: string, input: Record<string, unknown>, extra?: { requestId?: string; suggestions?: PermissionUpdate[]; title?: string; toolUseID?: string }) => Asked;
  /** Runs the PreToolUse hooks claude would run before a call: each matcher's decision, in order. */
  preToolUse: (toolName: string) => Promise<unknown[]>;
}

export function scriptedClaude(script: ClaudeScript = {}): { query: QueryFn; attachments: Attachment[]; latest: () => Attachment } {
  const attachments: Attachment[] = [];
  const query: QueryFn = ({ prompt, options }) => {
    const inputs: SDKUserMessage[] = [];
    const pending: unknown[] = [];
    let deliver: ((value: IteratorResult<unknown>) => void) | undefined;
    let reject: ((error: Error) => void) | undefined;
    let closed = false;
    let failure: Error | undefined;
    let closes = 0;
    let interrupts = 0;
    let inputEnded = false;
    const flagSettings: unknown[] = [];
    const models: (string | undefined)[] = [];
    let initAnswer!: (ok: boolean) => void;
    const initialized = new Promise<boolean>((resolve) => (initAnswer = resolve));
    const emit = (message: unknown): void => {
      if (closed) return;
      if (deliver) {
        const resolve = deliver;
        deliver = reject = undefined;
        resolve({ value: message, done: false });
      } else pending.push(message);
    };
    const end = (): void => {
      closed = true;
      initAnswer(false);
      if (deliver) {
        const resolve = deliver;
        deliver = reject = undefined;
        resolve({ value: undefined, done: true });
      }
    };
    const fail = (error: Error): void => {
      failure = error;
      closed = true;
      initAnswer(false);
      if (reject) {
        const r = reject;
        deliver = reject = undefined;
        r(error);
      }
    };
    const at: Attachment = {
      options,
      inputs,
      emit,
      end,
      fail,
      closed: () => closed,
      closes: () => closes,
      inputEnded: () => inputEnded,
      interrupts: () => interrupts,
      flagSettings,
      models,
      ask: (toolName, input, extra = {}) => {
        const controller = new AbortController();
        const requestId = extra.requestId ?? randomUUID();
        const canUseTool = options.canUseTool;
        if (!canUseTool) throw new Error("the session has no canUseTool");
        const result = canUseTool(toolName, input, {
          signal: controller.signal,
          requestId,
          toolUseID: extra.toolUseID ?? `toolu_${requestId.slice(0, 8)}`,
          ...(extra.suggestions ? { suggestions: extra.suggestions } : {}),
          ...(extra.title ? { title: extra.title } : {}),
        }).then((r) => r ?? { behavior: "deny" as const, message: "no answer" });
        return { requestId, result, abort: () => controller.abort() };
      },
      preToolUse: async (toolName) => {
        const matchers: HookCallbackMatcher[] = options.hooks?.PreToolUse ?? [];
        const out: unknown[] = [];
        for (const matcher of matchers) {
          for (const hook of matcher.hooks) {
            out.push(
              await hook(
                { hook_event_name: "PreToolUse", tool_name: toolName, tool_input: {}, tool_use_id: "toolu_x", session_id: "s", transcript_path: "", cwd: "" } as never,
                "toolu_x",
                { signal: new AbortController().signal },
              ),
            );
          }
        }
        return out;
      },
    };
    // Read the driver's input in the background, as the client does, and exit once it ends.
    void (async () => {
      for await (const message of prompt) {
        inputs.push(message);
        script.onInput?.(message, at);
      }
      inputEnded = true;
      if (!script.ignoresEndOfInput) end();
    })();
    if ((script.init ?? "ok") === "ok") initAnswer(true);
    else if (script.init === "fail") initAnswer(false);
    const q = {
      next: () => {
        const buffered = pending.shift();
        if (buffered !== undefined) return Promise.resolve({ value: buffered, done: false });
        if (failure) return Promise.reject(failure);
        if (closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise<IteratorResult<unknown>>((resolve, rej) => {
          deliver = resolve;
          reject = rej;
        });
      },
      [Symbol.asyncIterator]() {
        return this;
      },
      initializationResult: async () => {
        if (!(await initialized)) throw new Error("Claude Code process exited before initialize");
        return {};
      },
      // A reattach's initialize: answered as the first one is.
      reinitialize: async () => {
        if (!(await initialized)) throw new Error("Claude Code process exited before initialize");
        return {};
      },
      interrupt: () => {
        interrupts += 1;
        script.onInterrupt?.(at);
        return script.interruptHangs ? new Promise(() => {}) : Promise.resolve(undefined);
      },
      applyFlagSettings: async (settings: unknown) => {
        if (script.refusesFlags) throw new Error("the flag settings layer would be discarded");
        flagSettings.push(settings);
      },
      setModel: async (model?: string) => {
        models.push(model);
      },
      close: () => {
        closes += 1;
        end();
      },
    } as unknown as Query;
    attachments.push(at);
    return q;
  };
  return {
    query,
    attachments,
    latest: () => {
      const at = attachments.at(-1);
      if (!at) throw new Error("no session attached");
      return at;
    },
  };
}

// Message shapes as the client sends them.
export const state = (s: "idle" | "running" | "requires_action") => ({ type: "system", subtype: "session_state_changed", state: s, uuid: randomUUID(), session_id: "s" });
export const init = (model = "claude-haiku-5-5", permissionMode = "default") => ({ type: "system", subtype: "init", model, permissionMode, cwd: "/w", tools: [], mcp_servers: [], session_id: "s", uuid: randomUUID() });
export const replay = (m: SDKUserMessage) => ({ ...m, isReplay: true, session_id: "s" });
export const toolUse = (id: string, name = "Bash", parent: string | null = null) => ({
  type: "assistant",
  message: { role: "assistant", content: [{ type: "tool_use", id, name, input: {} }] },
  parent_tool_use_id: parent,
  uuid: randomUUID(),
  session_id: "s",
});
export const toolResult = (id: string) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, parent_tool_use_id: null, session_id: "s" });
export const assistantError = (error: string) => ({ type: "assistant", message: { role: "assistant", content: [] }, parent_tool_use_id: null, error, uuid: randomUUID(), session_id: "s" });
export const result = () => ({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "s", uuid: randomUUID() });

/** A client's ordinary turn for each input: running, the replay (receipt), idle. */
export function answering(): ClaudeScript {
  return {
    onInput: (message, at) => {
      if (message.shouldQuery === false) return at.emit(replay(message));
      at.emit(state("running"));
      at.emit(replay(message));
      at.emit(result());
      at.emit(state("idle"));
    },
  };
}
