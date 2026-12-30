// One Pi session as the office drives it: the person's own `pi --mode rpc` (pi-rpc.ts), through the session's keeper when
// the office runs it (the keeper link's spawn), so the session outlives the office. It opens a new session or Pi's own by
// its session file, writes deliveries as prompts (the founder's words steer a running one), keeps the session's state from
// Pi's agent events, turns an extension's yes-or-no question into a permission request the founder answers, interrupts
// within a bound and ends safely. A delivery's receipt is Pi's own user message carrying it, marked as the office's Pi
// extension marks one in a terminal (`[Review inbox delivery: <id>]`), so a session moved between the two reads the same.
// Pi has no permission prompts of its own (its docs/security.md); an extension's other questions (a choice, a text, an
// editor) are cancelled at once, so nothing waits on them. Nothing here calls a model: Pi does, in its own process.
// Reattach: a later office joins the Pi that runs (no second start) and asks it where it is (`get_state`); the lines no
// office handled are replayed by the keeper and taken as they come, so a run still going shows as working and a question
// still open is asked again (an answer already given is given again, never re-asked).
// Which errors are the person's account to settle is adapted from infinitary (src/shared/authFailure.ts
// `isAuthFailureMessage`, the allowance rule in src/shared/plainProblem.ts; see THIRD_PARTY_NOTICES.md).

import type { PermissionAction } from "../../shared/types.ts";
import { AgentStartingError } from "../agent-starting.ts";
import { priorityOf, type UserInput } from "./claude-input.ts";
import { type AccountLimit, accountNeeds, type AnswerStore, type DriverEvent, type HarnessProcess, type HarnessSpawn, type PermissionAnswer, type PermissionRequest, type SessionDriver, spawnDirect, USAGE_LIMIT } from "./driver.ts";
import { piPromptBlockedOf, promptBlockedWords } from "./hook-steps.ts";
import { PiCommandError, PiPeer } from "./pi-rpc.ts";
import type { SdkState } from "./sessions.ts";

export interface PiSessionSpec {
  cwd: string;
  /** The person's own `pi`. */
  executable: string;
  env: Record<string, string>;
  /** Pi's session to go on with: its session file. None: a new session. */
  session?: string | null;
  /** The start's own flags, as the session source checked them (a herdr start's `--model <model>:<effort>`, ...). */
  args?: readonly string[];
  /** How Pi is spawned: through the session's keeper in the office. */
  spawn?: HarnessSpawn;
}

export interface PiDriverOptions {
  /** How long an abort may take before Pi is closed hard and the session cut. */
  wedgeMs?: number;
  /** How long `end()` lets tool calls that already run finish before it aborts them. */
  settleMs?: number;
  /** How long `end()` waits for Pi to exit once its input is closed. */
  graceMs?: number;
  /** How long opening may wait for Pi's answer. */
  openMs?: number;
  /** Join a Pi that already runs (through its keeper): nothing is started. */
  reattach?: boolean;
  /** Where answers are kept (default: this driver's memory). */
  answers?: AnswerStore<boolean>;
  /** A run settled: every line through its `agent_settled` is handled, and the keeper may drop them. Once per such line. */
  handled?: (key: string) => void;
}

/** The key a settled run is acknowledged under (keeper-client.ts reads `agent_settled` lines in the same order). */
export const PI_SETTLED = "pi-settled";

/** A delivery as Pi's conversation holds it: marked with its id, as the office's Pi extension writes one (integrations/pi/delivery.ts). */
export const piDeliveryText = (uuid: string, body: string): string => `[Review inbox delivery: ${uuid}]\n${body}`;
const MARKED = /^\[Review inbox delivery: ([^\]\s]+)\]\n/;

const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const REMEMBERED = 200;
/**
 * A sign-in the provider no longer takes, as Pi words one: a 401 or 403 only where Pi's error shapes put a status, an
 * HTTP reason phrase, a machine error code, or Pi's own check before it asks the provider. Never a loose word ("auth"
 * is in "authoritative").
 */
const SIGN_IN_FAILED: readonly RegExp[] = [
  /^\s*40[13]\b/,
  /\(40[13]\)/,
  /\b(?:status(?:\s+code)?|code)["']?\s*[:=]?\s*["']?40[13]\b/i,
  /\b(?:unauthorized|forbidden)\b/i,
  /\b(?:invalid_api_key|authentication_error|unauthenticated|permission_denied|permission_error|invalid_grant|invalid_token|token_expired|access_denied)\b/i,
  /^No API key (?:found )?for /m,
  /^Authentication failed for "/m,
];
/** The provider says the allowance is spent: the account's, even when it comes as a 429. */
const ALLOWANCE_SPENT = /\b(?:insufficient_quota|quota exceeded|exceeded your current quota|usage limit|out of credits)\b/i;
/** When the provider says a spent allowance is back: "Try again in ~42 min", "in 3 hours". */
const TRY_AGAIN = /try again in ~?(\d+)\s*(min|hour|day)/i;
const UNIT_MS: Readonly<Record<string, number>> = { min: 60_000, hour: 3_600_000, day: 86_400_000 };
/** Pi refuses a prompt while it compacts the conversation: one to give again once it is done. */
const COMPACTING = /compaction is in progress/i;

/** Whether an error is the person's account to settle: a sign-in, or a spent allowance. A 429 or rate limit alone is not: Pi retries those itself. */
export function accountError(error: string): boolean {
  return SIGN_IN_FAILED.some((pattern) => pattern.test(error)) || ALLOWANCE_SPENT.test(error);
}

interface PiState {
  sessionId?: unknown;
  sessionFile?: unknown;
  isStreaming?: unknown;
  model?: { id?: unknown; provider?: unknown } | null;
}

interface PiMessage {
  role?: unknown;
  content?: unknown;
  stopReason?: unknown;
  errorMessage?: unknown;
}

interface Pending {
  request: PermissionRequest;
  dialogId: string;
  timer: ReturnType<typeof setTimeout> | null;
}

interface Stopping {
  done: Promise<void>;
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PiDriver implements SessionDriver {
  private peer: PiPeer | null = null;
  private proc: HarnessProcess | null = null;
  private readonly abort = new AbortController();
  private phase: "starting" | "open" | "cut" | "ended" = "starting";
  private sessionId: string | null = null;
  /** A run goes on (from `agent_start`, or a reattach that finds one streaming, until `agent_settled`). */
  private running = false;
  /** A prompt was sent and its run has not begun. */
  private awaiting = false;
  /** Pi is making its conversation shorter, during a run too. */
  private compacting = false;
  private stopping: Stopping | null = null;
  private ending = false;
  private blocked: string | null = null;
  private blockedAt = 0;
  /** The error the last run ended on, said when it settles. */
  private runError: string | null = null;
  private reason: string | null = null;
  private closeReason: string | null = null;
  private readonly pending = new Map<string, Pending>();
  private readonly answered: AnswerStore<boolean>;
  private readonly receipted = new Set<string>();
  /** Deliveries written into Pi's queue (a steer or a follow-up) and not yet taken in. */
  private readonly queued = new Set<string>();
  /** Tool calls the run began and has not finished. */
  private readonly executing = new Set<string>();
  /** The shell commands among them. */
  private readonly commands = new Set<string>();
  private settleWaiters: (() => void)[] = [];
  private last: SdkState = "starting";
  private stderrTail = "";
  private readonly exited: Promise<void>;
  private markExited!: () => void;
  private readonly wedgeMs: number;
  private readonly settleMs: number;
  private readonly graceMs: number;
  private readonly openMs: number;
  private readonly spec: PiSessionSpec;
  private readonly onEvent: (event: DriverEvent) => void;
  private readonly options: PiDriverOptions;

  constructor(spec: PiSessionSpec, onEvent: (event: DriverEvent) => void, options: PiDriverOptions = {}) {
    this.spec = spec;
    this.onEvent = onEvent;
    this.options = options;
    this.wedgeMs = options.wedgeMs ?? 20_000;
    this.settleMs = options.settleMs ?? 30_000;
    this.graceMs = options.graceMs ?? 5_000;
    this.openMs = options.openMs ?? 60_000;
    this.answered = options.answers ?? new Map<string, boolean>();
    this.exited = new Promise((resolve) => (this.markExited = resolve));
  }

  get state(): SdkState {
    if (this.phase !== "open") return this.phase;
    if (this.ending || this.stopping) return "stopping";
    if (this.pending.size > 0) return "needs-you";
    if (this.running || this.awaiting) return "working";
    return this.blocked ? "error" : "idle";
  }

  get why(): string | null {
    return this.state === "error" ? this.blocked : this.reason;
  }

  get free(): boolean {
    const state = this.state;
    return state === "idle" || state === "error";
  }

  get steerable(): boolean {
    return this.state === "working" && this.running && !this.compacting;
  }

  /** A spent allowance is the usage limit; any other account error, a sign-in that failed (accountError). */
  get stoppedWhy(): string | null {
    if (this.state !== "error" || !this.blocked) return null;
    return ALLOWANCE_SPENT.test(this.blocked) ? USAGE_LIMIT : accountNeeds("its sign-in failed");
  }

  get limit(): AccountLimit | null {
    if (this.state !== "error" || !this.blocked || !ALLOWANCE_SPENT.test(this.blocked)) return null;
    const said = TRY_AGAIN.exec(this.blocked);
    return { spent: true, resetsAt: said ? this.blockedAt + Number(said[1]) * UNIT_MS[said[2]!.toLowerCase()]! : null };
  }

  /** Pi's own session id, once Pi has said it. */
  get session(): string | null {
    return this.sessionId;
  }

  /** The last of Pi's error output, for diagnostics (none through a keeper). */
  get stderr(): string {
    return this.stderrTail;
  }

  /** Starts Pi in RPC mode (a new session, or Pi's own by its file) and asks where it is; on a reattach, joins the Pi that runs. */
  async open(): Promise<void> {
    if (this.peer || this.phase !== "starting") throw new Error("this session was already opened");
    const args = ["--mode", "rpc", ...(this.spec.session ? ["--session", this.spec.session] : []), ...(this.spec.args ?? [])];
    let proc: HarnessProcess;
    try {
      proc = (this.spec.spawn ?? spawnDirect)({ command: this.spec.executable, args, cwd: this.spec.cwd, env: this.spec.env, signal: this.abort.signal });
    } catch (err) {
      this.streamEnded(errorText(err));
      throw new AgentStartingError(`Pi did not start: ${this.reason}`);
    }
    this.proc = proc;
    proc.stderr?.on("data", (chunk: Buffer | string) => (this.stderrTail = (this.stderrTail + String(chunk)).slice(-4096)));
    proc.on("exit", (code, signal) => this.processExited(code, signal));
    proc.on("error", (err) => (this.phase === "starting" ? this.processExited(null, null, err.message) : this.note(`pi: ${err.message}`)));
    this.peer = new PiPeer(proc.stdin, proc.stdout, {
      event: (event) => this.event(event),
      dialog: (request) => this.dialog(request),
      junk: (line) => this.note(`pi wrote a line that is not a message: ${line.slice(0, 200)}`),
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = await Promise.race([
      this.where().then(() => null, (err: unknown) => errorText(err)),
      this.exited.then(() => this.reason ?? "pi exited"),
      new Promise<string>((resolve) => (timer = setTimeout(() => resolve(`pi did not answer within ${this.openMs} ms`), this.openMs))),
    ]);
    clearTimeout(timer);
    if (started === null && this.phase === "starting") {
      this.phase = "open";
      this.emitState();
      return;
    }
    this.closeReason = started ?? "pi exited";
    this.closeProcess();
    this.streamEnded(null);
    throw new AgentStartingError(`Pi did not start: ${this.reason}`);
  }

  /**
   * Writes one delivery. A message that waits for the run's end is written only when the session is free, so the office's
   * own queue keeps the order; the founder's words steer a running one. False: not written, still the office's.
   */
  deliver(input: UserInput): boolean {
    if (this.phase !== "open" || this.ending || this.stopping || !this.peer) return false;
    // Pi records nothing without running: a notice that must not start a run stays with the office.
    if (input.shouldQuery === false) return false;
    const steer = (input.priority ?? priorityOf(input.said)) !== "later";
    if (this.running) {
      if (!steer) return false;
      this.prompt(input, steer, "steer");
      return true;
    }
    if (!this.free) return false;
    this.awaiting = true;
    this.blocked = null;
    this.emitState();
    this.prompt(input, steer, null);
    return true;
  }

  /** The keeper dropped lines nobody read: a run may have begun in them, so the session is working until one settles. */
  gap(through: number): void {
    if (this.phase === "cut" || this.phase === "ended") return;
    this.running = true;
    this.emit({ type: "gap", through });
    this.emitState();
  }

  /**
   * Stops the run. Pi's abort answers once the session is idle; if it has not within `wedgeMs`, Pi is closed hard and the
   * session cut. Pi keeps what it queued through an abort and serves it only behind the next prompt, so a delivery it still
   * holds is taken out of its queue first and handed back (`refused`, later): the office gives it again once the session
   * is free, rather than it waiting unseen and arriving late.
   */
  async interrupt(): Promise<void> {
    if (!this.peer || this.phase !== "open") return;
    if (this.stopping) return this.stopping.done;
    if (!this.running && !this.awaiting && this.pending.size === 0) return;
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    const timer = setTimeout(() => this.wedged(), this.wedgeMs);
    this.stopping = { done, resolve, timer };
    this.emitState();
    // What waits on the founder is moot once the run stops: cancelled and withdrawn.
    for (const requestId of [...this.pending.keys()]) this.settle(requestId, { cancelled: true }, true);
    if (!this.running && !this.awaiting) {
      this.stopped();
      this.emitState();
      return done;
    }
    const queue = this.takeQueue();
    this.peer.send("abort").then(
      async () => {
        await queue;
        this.running = false;
        this.awaiting = false;
        this.callsOver();
        this.wakeSettled();
        this.stopped();
        this.emitState();
      },
      (err: unknown) => this.note(`abort failed: ${errorText(err)}`),
    );
    return done;
  }

  /** Takes Pi's queue (Pi's word for what it held): each delivery in it is handed back to the office, nothing else is kept. */
  private async takeQueue(): Promise<void> {
    if (this.queued.size === 0) return;
    let held: { steering?: unknown; followUp?: unknown } | undefined;
    try {
      held = await this.peer!.send<{ steering?: unknown; followUp?: unknown }>("clear_queue");
    } catch (err) {
      this.note(`Pi's queue was not taken: ${errorText(err)}`);
      return;
    }
    for (const text of [...texts(held?.steering), ...texts(held?.followUp)]) {
      const uuid = MARKED.exec(text)?.[1];
      if (uuid && this.queued.delete(uuid)) this.emit({ type: "refused", uuid, why: "the run was stopped before it took this in", later: true });
      else this.note("Pi's queue held a message the office did not write: it went with the stop");
    }
  }

  /** The person's answer to an extension's question. `unknown`: no such question waits, and a second answer changes nothing. */
  answer(requestId: string, answer: PermissionAnswer): "answered" | "unknown" | "refused" {
    if (!this.pending.has(requestId)) return "unknown";
    this.settle(requestId, { confirmed: answer.allow });
    // A "no" carries no words in Pi: the founder's note reaches the run as a steer.
    const note = !answer.allow ? answer.note?.trim() : undefined;
    if (note && this.running) {
      this.peer?.send("prompt", { message: `The person denied this: ${note}`, streamingBehavior: "steer" })
        .catch((err: unknown) => this.note(`the founder's note did not reach the run: ${errorText(err)}`));
    }
    return "answered";
  }

  /**
   * Ends the session safely: questions waiting on the founder are answered no, tool calls already running get `settleMs`
   * to finish, then the run is aborted, Pi's input closes and it exits on its own, closed hard after `graceMs`.
   */
  async end(): Promise<void> {
    if (!this.peer || this.phase !== "open") {
      if (this.phase === "starting" && !this.peer) this.streamEnded(null, "ended before it opened");
      return;
    }
    if (this.ending) return this.exited;
    this.ending = true;
    this.emitState();
    for (const requestId of [...this.pending.keys()]) this.settle(requestId, { confirmed: false }, true);
    if (this.running || this.awaiting) {
      await this.settled();
      if (this.phase === "open" && (this.running || this.awaiting)) await this.interrupt();
    }
    try {
      this.proc?.stdin.end();
    } catch (err) {
      this.note(`closing its input failed: ${errorText(err)}`);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exited = await Promise.race([this.exited.then(() => true), new Promise<boolean>((r) => (timer = setTimeout(() => r(false), this.graceMs)))]);
    clearTimeout(timer);
    if (!exited) {
      this.closeReason = `pi did not exit within ${this.graceMs} ms of its input ending`;
      this.closeProcess();
      this.streamEnded(null);
    }
  }

  /** Pi's session and whether a run goes on: what a new session or a reattach starts from. */
  private async where(): Promise<void> {
    const state = (await this.peer!.send<PiState>("get_state")) ?? {};
    if (typeof state.sessionId !== "string" || !state.sessionId) throw new Error("Pi named no session");
    this.sessionId = state.sessionId;
    this.emit({ type: "thread", id: state.sessionId, path: typeof state.sessionFile === "string" ? state.sessionFile : null });
    const model = state.model && typeof state.model.id === "string" ? (typeof state.model.provider === "string" ? `${state.model.provider}/${state.model.id}` : state.model.id) : "";
    // Pi asks no permissions: everything it runs, it runs.
    this.emit({ type: "init", model, permissionMode: "none" });
    // Pi's answer comes after the lines the keeper replayed: whether a run goes on now is its word.
    this.running = state.isStreaming === true;
    if (!this.running) this.callsOver();
  }

  private prompt(input: UserInput, steer: boolean, behavior: "steer" | "followUp" | null): void {
    const images = (input.images ?? []).filter((image) => IMAGE_TYPES.has(image.mimeType)).map((image) => ({ type: "image", data: image.data, mimeType: image.mimeType }));
    const fields = { message: piDeliveryText(input.uuid, input.text), ...(images.length ? { images } : {}), ...(behavior ? { streamingBehavior: behavior } : {}) };
    if (behavior) this.queued.add(input.uuid);
    // Taken is not received: the receipt is Pi's user message carrying the delivery.
    this.peer!.send("prompt", fields).catch(async (err: unknown) => {
      if (behavior) this.queued.delete(input.uuid);
      // Pi refuses a prompt when a run began before it arrived (one the office did not start): asked, and if so the
      // delivery waits in Pi's queue instead, the founder's words as a steer.
      if (!behavior && this.phase === "open" && !this.ending && (await this.streaming())) {
        this.running = true;
        this.awaiting = false;
        this.emitState();
        this.prompt(input, steer, steer ? "steer" : "followUp");
        return;
      }
      // Pi refused before it took the delivery in (its own check of the person's sign-in, say): no receipt comes, so the
      // office hears so now rather than when its wait runs out.
      const why = err instanceof PiCommandError ? err.why : errorText(err);
      if (accountError(why)) this.block(why);
      else this.note(`a delivery was not taken: ${why}`);
      if (!behavior) this.awaiting = false;
      this.emit({ type: "refused", uuid: input.uuid, why, later: COMPACTING.test(why) });
      this.emitState();
    });
  }

  /** Whether Pi says a run goes on now. */
  private async streaming(): Promise<boolean> {
    try {
      return ((await this.peer!.send<PiState>("get_state")) ?? {}).isStreaming === true;
    } catch {
      return false;
    }
  }

  private event(e: { type: string } & Record<string, unknown>): void {
    if (this.phase === "cut" || this.phase === "ended") return;
    switch (e.type) {
      case "agent_start":
        this.running = true;
        this.awaiting = false;
        this.emitState();
        return;
      case "agent_end":
        if (e.willRetry !== true) this.runError = lastError(e.messages);
        return;
      case "agent_settled":
        return this.runSettled();
      case "tool_execution_start":
        if (typeof e.toolCallId !== "string") return;
        this.executing.add(e.toolCallId);
        if (e.toolName === "bash" && this.commands.add(e.toolCallId).size === 1) this.emit({ type: "commands", running: true });
        return;
      case "tool_execution_end":
        if (typeof e.toolCallId === "string" && this.commands.delete(e.toolCallId) && !this.commands.size) this.emit({ type: "commands", running: false });
        if (typeof e.toolCallId === "string" && this.executing.delete(e.toolCallId) && this.executing.size === 0) this.wakeSettled();
        return;
      case "message_end":
        this.messageEnded(e.message as PiMessage | undefined);
        return;
      case "compaction_start":
        this.compacting = true;
        return;
      case "compaction_end":
        this.compacting = false;
        // A failed compaction has no result: Pi gives undefined, which its JSON line leaves out (its docs say null).
        if (e.result == null && e.aborted !== true && typeof e.errorMessage === "string") this.failed(e.errorMessage, "compaction failed");
        this.emit({ type: "conversation" });
        return;
      case "auto_retry_start":
        if (typeof e.errorMessage === "string") this.note(`Pi retries after: ${e.errorMessage}`);
        return;
      case "auto_retry_end":
        if (e.success === false && typeof e.finalError === "string") this.runError = e.finalError;
        return;
      case "extension_error":
        this.note(`a Pi extension failed: ${typeof e.error === "string" ? e.error : "no reason given"}`);
        return;
    }
  }

  private messageEnded(message: PiMessage | undefined): void {
    if (message?.role === "user") {
      const uuid = MARKED.exec(messageText(message) ?? "")?.[1];
      if (uuid) this.receipt(uuid);
    }
    this.emit({ type: "conversation" });
  }

  private callsOver(): void {
    this.executing.clear();
    if (!this.commands.size) return;
    this.commands.clear();
    this.emit({ type: "commands", running: false });
  }

  private runSettled(): void {
    this.running = false;
    this.compacting = false;
    this.awaiting = false;
    this.callsOver();
    this.wakeSettled();
    const error = this.runError;
    this.runError = null;
    if (error) this.failed(error, "a run failed");
    this.stopped();
    this.emit({ type: "conversation" });
    this.emitState();
    this.options.handled?.(PI_SETTLED);
  }

  private block(error: string): void {
    this.blocked = error;
    this.blockedAt = Date.now();
  }

  /** A run or compaction ended on an error: the person's to settle when it is their account's, else only said. */
  private failed(error: string, what: string): void {
    if (accountError(error)) this.block(error);
    else this.note(`${what}: ${error}`);
    this.emitState();
  }

  private dialog(request: { id: string; method: string } & Record<string, unknown>): void {
    if (this.phase === "cut" || this.phase === "ended") return;
    const title = typeof request.title === "string" ? request.title : "";
    if (request.method === "confirm") return this.asked(request.id, title, typeof request.message === "string" ? request.message : "", request.timeout);
    if (request.method === "select" || request.method === "input" || request.method === "editor") {
      // Not the founder's to answer from the office: cancelled at once, so nothing waits on it (the extension gets no answer).
      this.peer?.answer(request.id, { cancelled: true });
      this.note(`cancelled a Pi extension's ${request.method}${title ? `: ${title}` : ""}`);
      return;
    }
    if (request.method === "notify" && (request.notifyType === "warning" || request.notifyType === "error") && typeof request.message === "string") {
      const blocked = piPromptBlockedOf(request.message);
      if (blocked) return this.promptBlocked(blocked.uuid, blocked.block);
      this.note(`pi: ${request.message}`);
    }
    // setStatus, setWidget, setTitle, set_editor_text: a terminal's furniture; nothing to answer.
  }

  /**
   * A project hook blocked one of the office's deliveries (pi-project-hooks.ts): Pi dropped it, so no receipt or run comes
   * for it. It is refused at once with the hook's words and never given again, as Claude Code drops a prompt its hook
   * blocks; a session that waited for its run is free again.
   */
  private promptBlocked(uuid: string, block: string): void {
    if (this.receipted.has(uuid)) return;
    this.queued.delete(uuid);
    if (!this.running) this.awaiting = false;
    this.emit({ type: "refused", uuid, why: promptBlockedWords(block), later: false });
    this.emitState();
  }

  private asked(dialogId: string, title: string, message: string, timeout: unknown): void {
    // Pi's dialog ids are its own and unique, so one asked again (replayed by the keeper) is the same question.
    const requestId = `dialog/${dialogId}`;
    const given = this.answered.get(requestId);
    if (given !== undefined) return this.peer?.answer(dialogId, { confirmed: given });
    if (this.ending) return this.peer?.answer(dialogId, { confirmed: false });
    if (this.pending.has(requestId)) return;
    const action: PermissionAction = { kind: "input", input: message ? `${title}\n\n${message}` : title };
    const request: PermissionRequest = {
      requestId, toolUseId: dialogId, toolName: "confirm", input: { title, message }, title: title || null, displayName: null,
      description: message || null, decisionReason: null, blockedPath: null, mcpServer: null, subagent: null, forSession: false, action,
    };
    // A question with a time limit is answered by Pi itself when it runs out: the founder's item resolves itself then.
    const timer = typeof timeout === "number" && timeout > 0 ? setTimeout(() => this.settle(requestId, null, true), timeout) : null;
    this.pending.set(requestId, { request, dialogId, timer });
    this.emit({ type: "permission", request });
    this.emitState();
  }

  /** Answers (or, withdrawn, only forgets) a question: `answer` null when Pi no longer waits on it. */
  private settle(requestId: string, answer: { confirmed: boolean } | { cancelled: true } | null, withdrawn = false): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    if (pending.timer) clearTimeout(pending.timer);
    if (answer) {
      if (!withdrawn && "confirmed" in answer) this.answered.set(requestId, answer.confirmed);
      this.peer?.answer(pending.dialogId, answer);
    }
    if (withdrawn) this.emit({ type: "withdrawn", requestId });
    this.emitState();
  }

  private receipt(uuid: string): void {
    this.queued.delete(uuid);
    if (this.receipted.has(uuid)) return;
    remember(this.receipted, uuid);
    this.emit({ type: "receipt", uuid });
  }

  private stopped(): void {
    const stopping = this.stopping;
    if (!stopping) return;
    this.stopping = null;
    clearTimeout(stopping.timer);
    stopping.resolve();
  }

  /** The abort never landed within its bound: Pi is wedged. It is closed, and the session is cut. */
  private wedged(): void {
    if (!this.stopping) return;
    this.closeReason = `the run did not stop within ${this.wedgeMs} ms of an interrupt`;
    this.closeProcess();
    this.streamEnded(null);
  }

  private closeProcess(): void {
    try {
      this.proc?.kill("SIGKILL");
    } catch (err) {
      this.note(`close failed: ${errorText(err)}`);
    }
    this.abort.abort();
  }

  /** The tool calls already running have finished, or `settleMs` has passed. */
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

  private processExited(code: number | null, signal: NodeJS.Signals | null, failure?: string): void {
    const how = failure ?? (signal ? `pi was ended (${signal})` : code ? `pi exited with code ${code}` : null);
    this.streamEnded(how);
  }

  /** Pi is gone: the session ended if it was ending, never started if it had not, and is cut otherwise. */
  private streamEnded(failure: string | null, why?: string): void {
    if (this.phase === "cut" || this.phase === "ended") return;
    const reason = why ?? this.closeReason ?? failure ?? (this.phase === "starting" ? "pi exited before it started" : "pi exited");
    this.phase = this.ending || this.phase === "starting" ? "ended" : "cut";
    this.reason = this.ending && !this.closeReason && !failure ? null : reason;
    this.running = false;
    this.awaiting = false;
    this.callsOver();
    this.wakeSettled();
    this.peer?.close(reason);
    for (const requestId of [...this.pending.keys()]) this.settle(requestId, null, true);
    this.stopped();
    this.emitState();
    this.markExited();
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

/** A user message's text, as Pi keeps it: a string, or its text parts. */
function messageText(message: PiMessage): string | null {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return null;
  return message.content.filter((p): p is { type: "text"; text: string } => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n");
}

/** The strings in a list Pi gave. */
function texts(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** The error a run's last assistant message ended on, if it ended on one. */
function lastError(messages: unknown): string | null {
  if (!Array.isArray(messages)) return null;
  const last = (messages as PiMessage[]).findLast((m) => m?.role === "assistant");
  if (last?.stopReason !== "error") return null;
  return typeof last.errorMessage === "string" && last.errorMessage ? last.errorMessage : "the model's provider returned an error";
}

function remember(set: Set<string>, value: string): void {
  set.add(value);
  if (set.size > REMEMBERED) set.delete(set.values().next().value!);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
