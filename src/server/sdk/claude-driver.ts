// One Claude SDK session as the office drives it: the Agent SDK's `query()` over the person's own `claude`. It opens the
// session, writes deliveries into it (each claude replays with the office's uuid: the receipt), keeps the session's state
// from claude's own state events, turns permission requests into requests the office answers, interrupts a turn within a
// bound, changes effort and model live, and ends safely. `query` is injected: tests drive a scripted fake, and nothing
// here calls a model. Not wired in yet: the session source (a later step) opens drivers from session records.
// Through a keeper (keeper-client.ts) a driver can also join a claude that is already running: `reattach` opens with
// `reinitialize()`, so claude re-registers this office's hooks and hands back the permission requests it still waits on.
// The interrupt bound, the settle rule and the safe stop are adapted from infinitary
// src/core/claude/claudeRollingSession.ts and src/core/claude/claudeSafeStop.ts: see THIRD_PARTY_NOTICES.md.

import type {
  CanUseTool,
  EffortLevel,
  HookCallback,
  Options,
  PermissionResult,
  PermissionUpdate,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { AgentStartingError } from "../agent-starting.ts";
import { MessageQueue, type UserInput, userMessage } from "./claude-input.ts";
import { type ClaudeSessionSpec, claudeOptions, QUESTIONNAIRE } from "./claude-options.ts";
import { type AccountLimit, accountNeeds, type AnswerStore, type DriverEvent, type PermissionAnswer, type PermissionRequest, type SessionDriver, USAGE_LIMIT } from "./driver.ts";
import type { SdkState } from "./sessions.ts";

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query;

/** The SDK's own `query`, loaded only when a session opens without one given: nothing loads it while SDK sessions are off. */
async function sdkQuery(): Promise<QueryFn> {
  return (await import("@anthropic-ai/claude-agent-sdk")).query;
}

export type { AnswerStore, DriverEvent, PermissionAnswer, PermissionRequest } from "./driver.ts";

export interface DriverOptions {
  query?: QueryFn;
  /** How long an interrupt may take before the client is closed hard (infinitary's wedge rule). */
  wedgeMs?: number;
  /** How long `end()` lets tool calls that already run finish before it interrupts them. */
  settleMs?: number;
  /** How long `end()` waits for claude to exit once its input is closed. */
  graceMs?: number;
  /** Join a claude that already runs (through its keeper): open with `reinitialize()` rather than a first initialize. */
  reattach?: boolean;
  /** Where answers are kept (default: this driver's memory). */
  answers?: AnswerStore;
  /** A turn is over: every line through the message with this uuid is handled, and its keeper may drop them. */
  handled?: (uuid: string) => void;
}

/** Claude's word for a sign-in that no longer works: it ran out, or was taken back. */
export const SIGN_IN_FAILED = "authentication_failed";

/** What claude reports that only the person can fix, and what the office says of it: the session stops on it, not cut. */
const ACCOUNT_ERRORS: ReadonlyMap<string, string> = new Map([
  [SIGN_IN_FAILED, accountNeeds("its sign-in failed")],
  ["oauth_org_not_allowed", accountNeeds("its organization does not allow this sign-in")],
  ["account_on_hold", accountNeeds("it is on hold")],
  ["verification_required", accountNeeds("it needs verifying")],
  ["billing_error", accountNeeds("billing")],
  ["rate_limit", USAGE_LIMIT],
  ["cloud_credential_error", accountNeeds("its cloud credentials")],
]);

/** What claude says of a refused request beside its public `error` (seen live: claude 2.1.353), and in `rate_limit_event`. */
interface LimitInfo { status?: unknown; resetsAt?: unknown; rateLimitType?: unknown }
/** Claude's windows for every model alike; its others are one model's or the credits'. */
const ACCOUNT_WINDOWS: ReadonlySet<unknown> = new Set(["five_hour", "seven_day"]);
interface LimitDetail { api_error?: unknown; api_error_status?: unknown; api_error_params?: { rate_limit_info?: LimitInfo | null } | null }

/**
 * The limit behind a `rate_limit`: a spent allowance when claude says so, with its reset (unix seconds) from the refused
 * reply or the event before it; brief when claude gives the API's 429 and no spent allowance. A claude that gives no
 * detail is taken to mean the allowance.
 */
function claudeLimit(message: LimitDetail, event: LimitInfo | null): AccountLimit {
  const own = message.api_error_params?.rate_limit_info;
  const info = own?.status === "rejected" ? own : event;
  const spent = message.api_error === "usage_limit_reached" || !!info || message.api_error_status === undefined;
  const at = info?.resetsAt;
  return { spent, resetsAt: spent && typeof at === "number" && at > 0 ? at * 1000 : null, ...(ACCOUNT_WINDOWS.has(info?.rateLimitType) ? { accountWide: true } : {}) };
}

export const ENDING_TEXT = "This session is ending: no new tool calls.";
export const DENIED_TEXT = "The person denied this.";
/** What claude reads when it calls its questionnaire all the same (QUESTIONNAIRE): who to ask, and how. */
export const QUESTION_TEXT = "Nobody sits at this session, so a questionnaire here is never answered. Ask through the office instead: crew write to their lead, a lead puts a decision to the founder, and a subagent returns the question to the agent that started it. Carry on with whatever does not depend on the answer.";
/** What the founder reads on one that was already before them. */
export const QUESTION_WITHDRAWN = "The office no longer takes questionnaires: the agent was told to ask through the office";
const WITHDRAWN_TEXT = "No longer needed.";
/** Deliveries kept by text until taken in: more than a session ever has written and not yet taken in. */
const WRITTEN_KEPT = 200;

interface Pending {
  request: PermissionRequest;
  suggestions: PermissionUpdate[];
  waiters: ((result: PermissionResult) => void)[];
}

interface Stopping {
  done: Promise<void>;
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ClaudeDriver implements SessionDriver {
  private query: Query | null = null;
  private readonly input = new MessageQueue();
  private phase: "starting" | "open" | "cut" | "ended" = "starting";
  /** A turn runs (claude's state events; without them, from a write until its result). */
  private running = false;
  /** A prompt was written and its turn has not begun. */
  private awaiting = false;
  private statesSeen = false;
  /** Claude is making its conversation shorter: a message written now could be left out of what it goes on with. */
  private compacting = false;
  private stopping: Stopping | null = null;
  private ending = false;
  private accountError: string | null = null;
  private accountLimit: AccountLimit | null = null;
  /** The last `rate_limit_event` that refused a request since the last delivery. */
  private rejected: LimitInfo | null = null;
  private reason: string | null = null;
  private closeReason: string | null = null;
  private readonly pending = new Map<string, Pending>();
  /** Answers given, by request id: a request asked again (a reattach redelivers it) gets the same answer, never a new item. */
  private readonly answered: AnswerStore;
  private readonly receipts = new Set<string>();
  /** Deliveries written and not yet taken in, by uuid, with their text: a project hook that blocks a prompt names its text. */
  private readonly written = new Map<string, string>();
  /** Tool calls the turn began and has no result for yet; a subagent's run inside its call. */
  private readonly executing = new Set<string>();
  /** The shell commands among them, and those of subagents. */
  private readonly commands = new Set<string>();
  private settleWaiters: (() => void)[] = [];
  private last: SdkState = "starting";
  private stderrTail = "";
  private readonly exited: Promise<void>;
  private markExited!: () => void;
  private readonly wedgeMs: number;
  private readonly settleMs: number;
  private readonly graceMs: number;
  private readonly spec: ClaudeSessionSpec;
  private readonly onEvent: (event: DriverEvent) => void;
  private readonly options: DriverOptions;

  constructor(spec: ClaudeSessionSpec, onEvent: (event: DriverEvent) => void, options: DriverOptions = {}) {
    this.spec = spec;
    this.onEvent = onEvent;
    this.options = options;
    this.wedgeMs = options.wedgeMs ?? 20_000;
    this.settleMs = options.settleMs ?? 30_000;
    this.graceMs = options.graceMs ?? 5_000;
    this.answered = options.answers ?? new Map<string, PermissionResult>();
    this.exited = new Promise((resolve) => (this.markExited = resolve));
  }

  get state(): SdkState {
    if (this.phase !== "open") return this.phase;
    if (this.ending || this.stopping) return "stopping";
    if (this.pending.size > 0) return "needs-you";
    if (this.running || this.awaiting) return "working";
    return this.accountError ? "error" : "idle";
  }

  /** Why the session is cut, ended or in error. */
  get why(): string | null {
    return this.state === "error" ? this.accountError : this.reason;
  }

  /** Free for the next queued delivery: open, no turn running or about to, nothing being stopped or asked. */
  get free(): boolean {
    const state = this.state;
    return state === "idle" || state === "error";
  }

  get steerable(): boolean {
    return this.state === "working" && this.running && !this.compacting;
  }

  get stoppedWhy(): string | null {
    return this.state === "error" && this.accountError ? (ACCOUNT_ERRORS.get(this.accountError) ?? null) : null;
  }

  get limit(): AccountLimit | null {
    return this.state === "error" && this.accountError === "rate_limit" ? this.accountLimit : null;
  }

  get signIn(): string | null {
    return this.state === "error" && this.accountError === SIGN_IN_FAILED ? "Claude" : null;
  }

  /** The last of claude's error output, for diagnostics. */
  get stderr(): string {
    return this.stderrTail;
  }

  /**
   * Starts claude and resolves once it has answered the SDK's initialize request (claude's own init message comes only
   * with the first turn). A failure before that is an AgentStartingError, so a delivery that waited on it stays queued.
   * On a reattach it resolves once the running claude has answered `reinitialize()`; what it replays meanwhile (the lines
   * no office handled) is taken as it comes, so a turn still running shows as working.
   */
  async open(): Promise<void> {
    if (this.query || this.phase !== "starting") throw new Error("this session was already opened");
    const create = this.options.query ?? (await sdkQuery());
    const options = claudeOptions(this.spec, { canUseTool: this.canUseTool, gate: this.gate, stderr: (data) => this.keepStderr(data), promptBlocked: (prompt, why) => this.promptBlocked(prompt, why) });
    let query: Query;
    try {
      query = create({ prompt: this.input, options });
    } catch (err) {
      this.streamEnded(errorText(err));
      throw new AgentStartingError(`Claude did not start: ${this.reason}`);
    }
    this.query = query;
    void this.pump(query);
    if (this.options.reattach) query.initializationResult().catch((err: unknown) => this.note(`claude did not answer the attach's initialize: ${errorText(err)}`));
    const started = await Promise.race([
      (this.options.reattach ? query.reinitialize() : query.initializationResult()).then(
        () => null,
        (err: unknown) => errorText(err),
      ),
      this.exited.then(() => this.reason ?? "claude exited"),
    ]);
    if (started === null && this.phase === "starting") {
      this.phase = "open";
      this.emitState();
      return;
    }
    this.closeReason = started ?? "claude exited";
    this.input.close();
    this.closeQuery();
    this.streamEnded(null);
    throw new AgentStartingError(`Claude did not start: ${this.reason}`);
  }

  /**
   * Writes one delivery into the session. A message that waits for the turn's end is written only when the session is
   * free, so the office's own queue keeps the order; the founder's steer goes into a running turn. False: not written,
   * still the office's to deliver.
   */
  deliver(input: UserInput): boolean {
    if (this.phase !== "open" || this.ending || this.stopping) return false;
    const message = userMessage(input);
    const steer = message.priority === "next" || message.priority === "now";
    if (!this.free && !(steer && (this.running || this.awaiting))) return false;
    if (!this.input.push(message)) return false;
    if (message.uuid) {
      this.written.set(message.uuid, input.text);
      if (this.written.size > WRITTEN_KEPT) this.written.delete(this.written.keys().next().value!);
    }
    this.accountError = null;
    this.rejected = null;
    if (input.shouldQuery !== false && !this.running) this.awaiting = true;
    this.emitState();
    return true;
  }

  /**
   * The keeper dropped lines nobody read. A turn may have begun in them: the session counts as working until claude says
   * it is idle (a turn that ended did so in the newest lines, which the keeper always keeps and replays).
   */
  gap(through: number): void {
    if (this.phase === "cut" || this.phase === "ended") return;
    this.running = true;
    this.emit({ type: "gap", through });
    this.emitState();
  }

  /** Stops the running turn. Claude has `wedgeMs` to reach idle; after that it is closed hard and the session is cut. */
  async interrupt(): Promise<void> {
    const query = this.query;
    if (!query || this.phase !== "open") return;
    if (this.stopping) return this.stopping.done;
    if (!this.running && !this.awaiting && this.pending.size === 0) return;
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    const timer = setTimeout(() => this.wedged(), this.wedgeMs);
    this.stopping = { done, resolve, timer };
    this.emitState();
    // Not awaited: a wedged client may never answer the request itself, and the bound must still hold.
    query.interrupt().catch((err: unknown) => this.note(`interrupt failed: ${errorText(err)}`));
    return done;
  }

  /** From the next model request on. False when claude refused it: the session keeps the effort it had. */
  async setEffort(level: EffortLevel): Promise<boolean> {
    if (!this.query || this.phase !== "open") return false;
    try {
      await this.query.applyFlagSettings({ effortLevel: level });
      return true;
    } catch (err) {
      this.note(`effort ${level} was not applied: ${errorText(err)}`);
      return false;
    }
  }

  /**
   * From the next model request on, a running turn's included (live proof, 2026-12-21: set while a tool ran, the turn's next
   * request was the new model's). False when the session is not open. Rejects with claude's words when it refuses the model
   * (one it does not know): the session keeps the model it had.
   */
  async setModel(model: string): Promise<boolean> {
    if (!this.query || this.phase !== "open") return false;
    try {
      await this.query.setModel(model);
      return true;
    } catch (err) {
      this.note(`model ${model} was not applied: ${errorText(err)}`);
      throw new Error(errorText(err));
    }
  }

  /**
   * The person's answer to a permission request. `unknown`: no such request waits (answered already, withdrawn), and a
   * second answer changes nothing. `refused`: "for this session" when claude suggested no rules for it.
   */
  answer(requestId: string, answer: PermissionAnswer): "answered" | "unknown" | "refused" {
    const pending = this.pending.get(requestId);
    if (!pending) return "unknown";
    let result: PermissionResult;
    if (answer.allow && answer.forSession) {
      if (pending.suggestions.length === 0) return "refused";
      result = { behavior: "allow", updatedPermissions: pending.suggestions };
    } else if (answer.allow) result = { behavior: "allow" };
    else result = { behavior: "deny", message: answer.note?.trim() || DENIED_TEXT };
    this.settle(requestId, result);
    return "answered";
  }

  /**
   * Ends the session safely: no new tool call starts, the calls already running get `settleMs` to finish, then the turn
   * is interrupted, claude's input ends and it exits on its own (writing the last of its transcript), closed hard after
   * `graceMs`. Pending permission requests are refused: their calls never ran.
   */
  async end(): Promise<void> {
    const query = this.query;
    if (!query || this.phase !== "open") {
      this.input.close();
      if (this.phase === "starting" && !query) this.streamEnded(null, "ended before it opened");
      return;
    }
    if (this.ending) return this.exited;
    this.ending = true;
    this.emitState();
    for (const requestId of [...this.pending.keys()]) this.settle(requestId, { behavior: "deny", message: ENDING_TEXT }, true);
    if (this.running || this.awaiting) {
      await this.settled();
      if (this.phase === "open" && (this.running || this.awaiting)) await this.interrupt();
    }
    this.input.close();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exited = await Promise.race([this.exited.then(() => true), new Promise<boolean>((r) => (timer = setTimeout(() => r(false), this.graceMs)))]);
    clearTimeout(timer);
    if (!exited) {
      this.closeReason = `claude did not exit within ${this.graceMs} ms of its input ending`;
      this.closeQuery();
      this.streamEnded(null);
    }
  }

  private readonly canUseTool: CanUseTool = (toolName, input, options) => {
    const { requestId, signal } = options;
    const given = this.answered.get(requestId);
    if (given) return Promise.resolve(given);
    if (this.ending) return Promise.resolve({ behavior: "deny", message: ENDING_TEXT });
    if (toolName === QUESTIONNAIRE) {
      this.emit({ type: "withdrawn", requestId, why: QUESTION_WITHDRAWN });
      return Promise.resolve({ behavior: "deny", message: QUESTION_TEXT });
    }
    return new Promise<PermissionResult>((resolve) => {
      const waiting = this.pending.get(requestId);
      if (waiting) {
        waiting.waiters.push(resolve);
      } else {
        const request: PermissionRequest = {
          requestId,
          toolUseId: options.toolUseID,
          toolName,
          input,
          title: options.title ?? null,
          displayName: options.displayName ?? null,
          description: options.description ?? null,
          decisionReason: options.decisionReason ?? null,
          blockedPath: options.blockedPath ?? null,
          mcpServer: options.mcpServer ? { name: options.mcpServer.name, source: options.mcpServer.source } : null,
          subagent: options.agentID ?? null,
          forSession: (options.suggestions ?? []).length > 0,
        };
        this.pending.set(requestId, { request, suggestions: options.suggestions ?? [], waiters: [resolve] });
        this.emit({ type: "permission", request });
        this.emitState();
      }
      signal.addEventListener("abort", () => this.settle(requestId, { behavior: "deny", message: WITHDRAWN_TEXT }, true), { once: true });
    });
  };

  /** The safe stop's gate: while the session ends, claude may start no new tool call. */
  private readonly gate: HookCallback = async () =>
    this.ending
      ? { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: ENDING_TEXT } }
      : {};

  private settle(requestId: string, result: PermissionResult, withdrawn = false): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    if (!withdrawn) this.answered.set(requestId, result);
    for (const resolve of pending.waiters) resolve(result);
    if (withdrawn) this.emit({ type: "withdrawn", requestId });
    this.emitState();
  }

  private async pump(query: Query): Promise<void> {
    let failure: string | null = null;
    try {
      for await (const message of query) this.take(message);
    } catch (err) {
      failure = errorText(err);
    }
    this.streamEnded(failure);
  }

  private take(message: SDKMessage): void {
    if (this.phase === "cut" || this.phase === "ended") return;
    this.emit({ type: "message", message });
    if (message.type === "system" && message.subtype === "init") {
      this.emit({ type: "init", model: message.model, permissionMode: message.permissionMode });
      const asked = this.spec.shape.seat === "lead" ? "dontAsk" : (this.spec.rules.defaultMode ?? "default");
      if (message.permissionMode !== asked) this.note(`claude runs in permission mode ${message.permissionMode}; it was asked for ${asked}`);
      // Every turn opens with it. Claude says "running" once for turns that follow each other without a pause, so an office
      // that joins in a later one never hears that word: this line tells it a turn runs.
      if (!this.statesSeen && !this.running) {
        this.running = true;
        this.awaiting = false;
        this.emitState();
      }
      return;
    }
    if (message.type === "system" && message.subtype === "status") {
      this.compacting = message.status === "compacting";
      return;
    }
    if (message.type === "system" && message.subtype === "session_state_changed") {
      this.statesSeen = true;
      if (message.state === "running") {
        this.running = true;
        this.awaiting = false;
        this.emitState();
      } else if (message.state === "idle") {
        this.turnOver();
        this.handledThrough(message.uuid);
      }
      return;
    }
    if (message.type === "user" && "isReplay" in message && message.isReplay === true) {
      const uuid = message.uuid;
      if (uuid) this.written.delete(uuid);
      if (uuid && !this.receipts.has(uuid)) {
        this.receipts.add(uuid);
        this.emit({ type: "receipt", uuid });
      }
      if (!this.statesSeen && this.awaiting) {
        this.running = true;
        this.awaiting = false;
        this.emitState();
      }
      return;
    }
    if (message.type === "rate_limit_event") {
      if (message.rate_limit_info.status === "rejected") this.rejected = message.rate_limit_info;
      return;
    }
    if (message.type === "assistant") {
      this.commandsBegan(message.message.content);
      // A subagent's refusal is its caller's to read: the turn stops on one only when its own next request is refused too.
      if (message.parent_tool_use_id) return;
      if (message.error && ACCOUNT_ERRORS.has(message.error)) {
        this.accountError = message.error;
        if (message.error === "rate_limit") this.accountLimit = claudeLimit(message as LimitDetail, this.rejected);
        this.note(`claude reports ${message.error}`);
      } else if (!message.error) this.accountError = null; // The turn went on.
      for (const block of contentOf(message.message.content)) if (block.type === "tool_use" && typeof block.id === "string") this.executing.add(block.id);
      return;
    }
    if (message.type === "user") {
      let ended = false;
      for (const block of contentOf(message.message.content)) {
        if (block.type !== "tool_result" || typeof block.tool_use_id !== "string") continue;
        ended = this.executing.delete(block.tool_use_id) || ended;
        if (this.commands.delete(block.tool_use_id) && !this.commands.size) this.emit({ type: "commands", running: false });
      }
      if (ended && this.executing.size === 0) this.wakeSettled();
      return;
    }
    if (message.type === "result" && !this.statesSeen) {
      this.turnOver();
      this.handledThrough(message.uuid);
    }
  }

  /**
   * A project hook blocked a prompt: claude takes nothing in, replays nothing and records nothing (seen live: claude 2.1.353
   * ended the turn with no replay), so the delivery that carried it, the oldest written with its text, is refused at once
   * with the hook's words; never given again, as Claude Code drops a prompt its hook blocks.
   */
  private promptBlocked(prompt: string, why: string): void {
    const text = prompt.trim();
    for (const [uuid, written] of this.written) {
      if (written.trim() !== text) continue;
      this.written.delete(uuid);
      this.emit({ type: "refused", uuid, why: why || "a project hook blocked it", later: false });
      return;
    }
    this.note(`a project hook blocked a prompt that was none of the office's deliveries: ${why}`);
  }

  private handledThrough(uuid: string | undefined): void {
    if (!uuid) return;
    try {
      this.options.handled?.(uuid);
    } catch (err) {
      this.note(`could not acknowledge claude's output: ${errorText(err)}`);
    }
  }

  private commandsBegan(content: unknown): void {
    const none = !this.commands.size;
    for (const block of contentOf(content)) if (block.type === "tool_use" && typeof block.id === "string" && COMMAND_TOOLS.has(String(block.name))) this.commands.add(block.id);
    if (none && this.commands.size) this.emit({ type: "commands", running: true });
  }

  private commandsOver(): void {
    if (!this.commands.size) return;
    this.commands.clear();
    this.emit({ type: "commands", running: false });
  }

  /** The turn is over: nothing it began still runs, nothing it asked still waits, an interrupt of it has landed. */
  private turnOver(): void {
    this.running = false;
    this.compacting = false;
    this.awaiting = false;
    this.executing.clear();
    this.commandsOver();
    this.wakeSettled();
    for (const requestId of [...this.pending.keys()]) this.settle(requestId, { behavior: "deny", message: WITHDRAWN_TEXT }, true);
    this.stopped();
    this.emitState();
  }

  private stopped(): void {
    const stopping = this.stopping;
    if (!stopping) return;
    this.stopping = null;
    clearTimeout(stopping.timer);
    stopping.resolve();
  }

  /** The interrupt never landed within its bound: claude is wedged. It is closed, and the session is cut. */
  private wedged(): void {
    if (!this.stopping) return;
    this.closeReason = `the turn did not stop within ${this.wedgeMs} ms of an interrupt`;
    this.closeQuery();
    this.streamEnded(null);
  }

  private closeQuery(): void {
    try {
      this.query?.close();
    } catch (err) {
      this.note(`close failed: ${errorText(err)}`);
    }
  }

  /** The calls already running have finished, or `settleMs` has passed. */
  private settled(): Promise<void> {
    if (this.executing.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(done, this.settleMs);
      function done(): void {
        clearTimeout(timer);
        resolve();
      }
      this.settleWaiters.push(done);
    });
  }

  private wakeSettled(): void {
    const waiters = this.settleWaiters;
    this.settleWaiters = [];
    for (const wake of waiters) wake();
  }

  /** Claude's stream is over: the session ended if it was ending, never started if it had not, and is cut otherwise. */
  private streamEnded(failure: string | null, why?: string): void {
    if (this.phase === "cut" || this.phase === "ended") return;
    const reason = why ?? this.closeReason ?? failure ?? (this.phase === "starting" ? "claude exited before it started" : "claude exited");
    this.phase = this.ending || this.phase === "starting" ? "ended" : "cut";
    this.reason = this.ending && !this.closeReason && !failure ? null : reason;
    this.running = false;
    this.awaiting = false;
    this.executing.clear();
    this.commandsOver();
    this.wakeSettled();
    for (const requestId of [...this.pending.keys()]) this.settle(requestId, { behavior: "deny", message: WITHDRAWN_TEXT }, true);
    this.stopped();
    this.input.close();
    this.emitState();
    this.markExited();
  }

  private keepStderr(data: string): void {
    this.stderrTail = (this.stderrTail + data).slice(-4096);
  }

  private note(text: string): void {
    this.emit({ type: "note", text });
  }

  private emitState(): void {
    const state = this.state;
    if (state === this.last) return;
    this.last = state;
    this.emit({ type: "state", state, reason: this.why });
  }

  private emit(event: DriverEvent): void {
    try {
      this.onEvent(event);
    } catch {
      // A listener's failure is its own; the session goes on.
    }
  }
}

/** Claude's tools that run a shell command. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(["Bash", "Monitor"]);

interface Block {
  type?: unknown;
  name?: unknown;
  id?: unknown;
  tool_use_id?: unknown;
}

function contentOf(content: unknown): Block[] {
  return Array.isArray(content) ? (content as Block[]).filter((b) => b !== null && typeof b === "object") : [];
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
