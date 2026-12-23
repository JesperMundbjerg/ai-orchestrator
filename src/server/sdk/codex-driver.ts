// One Codex session as the office drives it: the person's own `codex app-server` over stdio JSON-RPC (codex-rpc.ts),
// through the session's keeper when the office runs it (the keeper link's spawn), so the session outlives the office. It
// opens a thread or resumes one by Codex's own thread id, writes deliveries as turns (the founder's words steer a running
// turn), keeps the session's state from Codex's turn and item events, turns Codex's approval requests into permission
// requests the founder answers, interrupts a turn within a bound and ends safely. A delivery's receipt is Codex's own echo
// of it: the user message item carrying the delivery's uuid as its client id, or the turn request's answer. Nothing here
// calls a model, and nothing here reads or answers Codex's account or token requests: those are refused.
// Reattach: a later office joins the app-server that runs (no second initialize) and rejoins the thread with
// `thread/resume`; the lines no office handled are replayed by the keeper and taken as they come, so a turn still running
// shows as working and an approval still waiting is asked again (an answer already given is given again, never re-asked).

import { isAbsolute, relative } from "node:path";
import type { PermissionAction } from "../../shared/types.ts";
import { AgentStartingError } from "../agent-starting.ts";
import { priorityOf, type UserInput } from "./claude-input.ts";
import {
  CODEX_ACCOUNT_ERRORS,
  type CodexApprovalAsk,
  type CodexDecision,
  type CodexFileChange,
  type CodexItem,
  type CodexThreadOpened,
  type CodexThreadParams,
  type CodexThreadStatus,
  type CodexTurn,
  type CodexTurnError,
  type CodexUserInput,
} from "./codex-protocol.ts";
import { NOT_TAKEN, type RequestId, RpcPeer } from "./codex-rpc.ts";
import { type AccountLimit, accountNeeds, type AnswerStore, type DriverEvent, type HarnessProcess, type HarnessSpawn, type PermissionAnswer, type PermissionRequest, type SessionDriver, spawnDirect, USAGE_LIMIT } from "./driver.ts";
import type { SdkState } from "./sessions.ts";

export interface CodexSessionSpec {
  cwd: string;
  /** The person's own `codex`. */
  executable: string;
  env: Record<string, string>;
  /** Codex's thread to go on with; none: a new thread. */
  threadId?: string | null;
  model?: string;
  effort?: string;
  /** The office's part of the session's instructions (a herdr start's appended prompt). */
  developerInstructions?: string;
  /** Config the thread starts with, beside the person's own config.toml. */
  config?: Record<string, unknown>;
  /** How the app-server is spawned: through the session's keeper in the office. */
  spawn?: HarnessSpawn;
}

export interface CodexDriverOptions {
  /** How long an interrupt may take before the app-server is closed hard and the session cut. */
  wedgeMs?: number;
  /** How long `end()` lets calls that already run finish before it interrupts them. */
  settleMs?: number;
  /** How long `end()` waits for the app-server to exit once its input is closed. */
  graceMs?: number;
  /** How long opening may wait for the app-server's answers. */
  openMs?: number;
  /** Join an app-server that already runs (through its keeper): no initialize, and `thread/resume` rejoins the thread. */
  reattach?: boolean;
  /** Where answers are kept (default: this driver's memory). */
  answers?: AnswerStore<CodexDecision>;
  /** A turn is over: every line through its `turn/completed` is handled, and the keeper may drop them. */
  handled?: (key: string) => void;
  /** The office's version, as the app-server's client. */
  version?: string;
}

/** The key a turn's end is acknowledged under (keeper-client.ts reads the same from the line). */
export const codexTurnKey = (turnId: string): string => `codex-turn:${turnId}`;

const DIFF_LIMIT = 200_000;
/** What the office says of each of Codex's account errors (CODEX_ACCOUNT_ERRORS). */
const CODEX_STOPPED: Readonly<Record<string, string>> = {
  usageLimitExceeded: USAGE_LIMIT,
  rateLimitExceeded: USAGE_LIMIT,
  sessionBudgetExceeded: "its session budget is spent",
  unauthorized: accountNeeds("its sign-in failed"),
};
const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** How many delivered or finished ids are remembered, against replays. */
const REMEMBERED = 200;

interface Pending {
  request: PermissionRequest;
  rpcId: RequestId;
}

interface Stopping {
  done: Promise<void>;
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
}

export class CodexDriver implements SessionDriver {
  private peer: RpcPeer | null = null;
  private proc: HarnessProcess | null = null;
  private readonly abort = new AbortController();
  private phase: "starting" | "open" | "cut" | "ended" = "starting";
  private threadId: string | null;
  private turnId: string | null = null;
  /** A turn runs (from `turn/started`, or a reattach that finds one in progress, until `turn/completed`). */
  private running = false;
  /** A turn was asked for and has not begun. */
  private awaiting = false;
  private stopping: Stopping | null = null;
  /** An interrupt asked for before the turn had an id: sent when it begins. */
  private interruptWanted = false;
  private ending = false;
  private blocked: string | null = null;
  /** What the office says of `blocked` (stoppedWhy). */
  private blockedAs: string | null = null;
  private blockedLimit: AccountLimit | null = null;
  private reason: string | null = null;
  private closeReason: string | null = null;
  private readonly pending = new Map<string, Pending>();
  private readonly answered: AnswerStore<CodexDecision>;
  private readonly receipted = new Set<string>();
  private readonly finished = new Set<string>();
  /** The running turn's items by id: a command or a file change its approval request names. */
  private readonly items = new Map<string, CodexItem>();
  /** Calls the turn began and has not finished. */
  private readonly executing = new Set<string>();
  private settleWaiters: (() => void)[] = [];
  private last: SdkState = "starting";
  private stderrTail = "";
  private readonly exited: Promise<void>;
  private markExited!: () => void;
  private readonly wedgeMs: number;
  private readonly settleMs: number;
  private readonly graceMs: number;
  private readonly openMs: number;
  private readonly spec: CodexSessionSpec;
  private readonly onEvent: (event: DriverEvent) => void;
  private readonly options: CodexDriverOptions;

  constructor(spec: CodexSessionSpec, onEvent: (event: DriverEvent) => void, options: CodexDriverOptions = {}) {
    this.spec = spec;
    this.onEvent = onEvent;
    this.options = options;
    this.threadId = spec.threadId ?? null;
    this.wedgeMs = options.wedgeMs ?? 20_000;
    this.settleMs = options.settleMs ?? 30_000;
    this.graceMs = options.graceMs ?? 5_000;
    this.openMs = options.openMs ?? 60_000;
    this.answered = options.answers ?? new Map<string, CodexDecision>();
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

  get steerable(): boolean {
    return this.state === "working" && this.running && !!this.turnId;
  }

  get free(): boolean {
    const state = this.state;
    return state === "idle" || state === "error";
  }

  get stoppedWhy(): string | null {
    return this.state === "error" ? this.blockedAs : null;
  }

  get limit(): AccountLimit | null {
    return this.state === "error" ? this.blockedLimit : null;
  }

  /** Codex's own thread id, once the app-server has named it. */
  get thread(): string | null {
    return this.threadId;
  }

  /** The last of the app-server's error output, for diagnostics (none through a keeper). */
  get stderr(): string {
    return this.stderrTail;
  }

  /**
   * Starts the app-server, initializes it and opens the thread (a new one, or Codex's own by id); on a reattach, rejoins
   * the thread on the app-server that runs. A failure before the thread is open is an AgentStartingError.
   */
  async open(): Promise<void> {
    if (this.peer || this.phase !== "starting") throw new Error("this session was already opened");
    if (this.options.reattach && !this.threadId) throw new AgentStartingError("Codex has no thread to rejoin");
    let proc: HarnessProcess;
    try {
      proc = (this.spec.spawn ?? spawnDirect)({ command: this.spec.executable, args: ["app-server"], cwd: this.spec.cwd, env: this.spec.env, signal: this.abort.signal });
    } catch (err) {
      this.streamEnded(errorText(err));
      throw new AgentStartingError(`Codex did not start: ${this.reason}`);
    }
    this.proc = proc;
    proc.stderr?.on("data", (chunk: Buffer | string) => (this.stderrTail = (this.stderrTail + String(chunk)).slice(-4096)));
    proc.on("exit", (code, signal) => this.processExited(code, signal));
    proc.on("error", (err) => (this.phase === "starting" ? this.processExited(null, null, err.message) : this.note(`codex app-server: ${err.message}`)));
    this.peer = new RpcPeer(proc.stdin, proc.stdout, {
      notification: (method, params) => this.notification(method, params),
      request: (id, method, params) => this.request(id, method, params),
      junk: (line) => this.note(`codex app-server wrote a line that is not a message: ${line.slice(0, 200)}`),
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = await Promise.race([
      this.handshake().then(() => null, (err: unknown) => errorText(err)),
      this.exited.then(() => this.reason ?? "codex exited"),
      new Promise<string>((resolve) => (timer = setTimeout(() => resolve(`codex app-server did not answer within ${this.openMs} ms`), this.openMs))),
    ]);
    clearTimeout(timer);
    if (started === null && this.phase === "starting") {
      this.phase = "open";
      this.emitState();
      return;
    }
    this.closeReason = started ?? "codex exited";
    this.closeProcess();
    this.streamEnded(null);
    throw new AgentStartingError(`Codex did not start: ${this.reason}`);
  }

  /**
   * Writes one delivery. A message that waits for the turn's end starts a turn only when the session is free, so the
   * office's own queue keeps the order; the founder's words steer a running turn. False: not written, still the office's.
   */
  deliver(input: UserInput): boolean {
    if (this.phase !== "open" || this.ending || this.stopping || !this.peer || !this.threadId) return false;
    // Codex records nothing outside a turn: a notice that must not start one stays with the office.
    if (input.shouldQuery === false) return false;
    const steer = (input.priority ?? priorityOf(input.said)) !== "later";
    const items = codexInput(input);
    if (this.running && this.turnId) {
      if (!steer) return false;
      this.steer(input.uuid, items, this.turnId);
      return true;
    }
    if (!this.free) return false;
    this.startTurn(input.uuid, items);
    return true;
  }

  /** The keeper dropped lines nobody read: a turn may have begun in them, so the session is working until one ends. */
  gap(through: number): void {
    if (this.phase === "cut" || this.phase === "ended") return;
    this.running = true;
    this.emit({ type: "gap", through });
    this.emitState();
  }

  /** Stops the running turn. Codex has `wedgeMs` to end it; after that the app-server is closed hard and the session cut. */
  async interrupt(): Promise<void> {
    if (!this.peer || this.phase !== "open") return;
    if (this.stopping) return this.stopping.done;
    if (!this.running && !this.awaiting && this.pending.size === 0) return;
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    const timer = setTimeout(() => this.wedged(), this.wedgeMs);
    this.stopping = { done, resolve, timer };
    this.emitState();
    // What waits on the founder is moot once the turn stops: cancelled (which also stops the turn) and withdrawn.
    for (const requestId of [...this.pending.keys()]) this.settle(requestId, "cancel", true);
    if (this.turnId) this.sendInterrupt(this.turnId);
    else if (this.awaiting) this.interruptWanted = true;
    else this.stopped();
    return done;
  }

  /** The person's answer to an approval request. `unknown`: no such request waits, and a second answer changes nothing. */
  answer(requestId: string, answer: PermissionAnswer): "answered" | "unknown" | "refused" {
    if (!this.pending.has(requestId)) return "unknown";
    this.settle(requestId, answer.allow ? (answer.forSession ? "acceptForSession" : "accept") : "decline");
    // Codex's decline carries no words: the founder's note reaches the turn as a steer.
    const note = !answer.allow ? answer.note?.trim() : undefined;
    if (note && this.running && this.turnId && this.threadId) {
      this.peer?.request("turn/steer", { threadId: this.threadId, input: [text(`The person denied this: ${note}`)], expectedTurnId: this.turnId })
        .catch((err: unknown) => this.note(`the founder's note did not reach the turn: ${errorText(err)}`));
    }
    return "answered";
  }

  /**
   * Ends the session safely: what waits on the founder is declined, calls already running get `settleMs` to finish, then
   * the turn is interrupted, the app-server's input closes and it exits on its own, closed hard after `graceMs`.
   */
  async end(): Promise<void> {
    if (!this.peer || this.phase !== "open") {
      if (this.phase === "starting" && !this.peer) this.streamEnded(null, "ended before it opened");
      return;
    }
    if (this.ending) return this.exited;
    this.ending = true;
    this.emitState();
    for (const requestId of [...this.pending.keys()]) this.settle(requestId, "decline", true);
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
      this.closeReason = `codex did not exit within ${this.graceMs} ms of its input ending`;
      this.closeProcess();
      this.streamEnded(null);
    }
  }

  private async handshake(): Promise<void> {
    const peer = this.peer!;
    if (!this.options.reattach) {
      await peer.request("initialize", {
        clientInfo: { name: "review_inbox", title: "Review Inbox", version: this.options.version ?? "0" },
        capabilities: { experimentalApi: false, requestAttestation: false },
      });
      peer.notify("initialized");
    }
    const params = this.threadParams();
    const opened = this.options.reattach
      ? await peer.request<CodexThreadOpened>("thread/resume", { threadId: this.threadId })
      : this.threadId
        ? await peer.request<CodexThreadOpened>("thread/resume", { threadId: this.threadId, excludeTurns: true, ...params })
        : await peer.request<CodexThreadOpened>("thread/start", params);
    const thread = opened?.thread;
    if (!thread?.id) throw new Error("Codex opened no thread");
    this.threadId = thread.id;
    this.emit({ type: "thread", id: thread.id, path: thread.path ?? null });
    this.emit({ type: "init", model: opened.model, permissionMode: typeof opened.approvalPolicy === "string" ? opened.approvalPolicy : JSON.stringify(opened.approvalPolicy ?? null) });
    // A reattach joins a turn that may be running: the one still in progress is the one to interrupt.
    const live = (thread.turns ?? []).findLast((t) => t.status === "inProgress");
    if (live && !this.finished.has(live.id)) {
      this.turnId = live.id;
      this.running = true;
    } else if (thread.status?.type === "active") this.running = true;
  }

  private threadParams(): CodexThreadParams {
    const config = { ...(this.spec.config ?? {}), ...(this.spec.effort ? { model_reasoning_effort: this.spec.effort } : {}) };
    return {
      cwd: this.spec.cwd,
      ...(this.spec.model ? { model: this.spec.model } : {}),
      ...(this.spec.developerInstructions ? { developerInstructions: this.spec.developerInstructions } : {}),
      ...(Object.keys(config).length ? { config } : {}),
    };
  }

  private startTurn(uuid: string, input: CodexUserInput[]): void {
    this.awaiting = true;
    this.blocked = null;
    this.emitState();
    this.peer!.request<{ turn?: CodexTurn }>("turn/start", { threadId: this.threadId, input, clientUserMessageId: uuid }).then(
      (answer) => {
        this.receipt(uuid);
        const id = answer?.turn?.id;
        if (id && !this.finished.has(id) && this.awaiting && !this.turnId) this.turnStarted({ id, status: "inProgress", error: null });
      },
      (err: unknown) => {
        this.note(`a delivery was not taken: ${errorText(err)}`);
        if (this.awaiting && !this.turnId) {
          this.awaiting = false;
          if (this.interruptWanted) this.stopped();
          this.emitState();
        }
      },
    );
  }

  private steer(uuid: string, input: CodexUserInput[], turnId: string): void {
    this.peer!.request("turn/steer", { threadId: this.threadId, input, expectedTurnId: turnId, clientUserMessageId: uuid }).then(
      () => this.receipt(uuid),
      (err: unknown) => {
        // The turn ended before the steer reached it: the words start the next turn instead.
        if (this.phase === "open" && !this.ending && !this.stopping && this.free) this.startTurn(uuid, input);
        else this.note(`a steer was not taken: ${errorText(err)}`);
      },
    );
  }

  private sendInterrupt(turnId: string): void {
    this.interruptWanted = false;
    this.peer?.request("turn/interrupt", { threadId: this.threadId, turnId }).catch((err: unknown) => this.note(`interrupt failed: ${errorText(err)}`));
  }

  private notification(method: string, params: unknown): void {
    if (this.phase === "cut" || this.phase === "ended") return;
    const p = (params ?? {}) as Record<string, unknown>;
    const ours = !this.threadId || p.threadId === undefined || p.threadId === this.threadId;
    if (method === "turn/started" && ours) this.turnStarted(p.turn as CodexTurn);
    else if (method === "turn/completed" && ours) this.turnCompleted(p.turn as CodexTurn);
    else if (method === "item/started") this.itemStarted(p.item as CodexItem, ours);
    else if (method === "item/completed") this.itemCompleted(p.item as CodexItem, ours);
    else if (method === "thread/status/changed" && ours) this.statusChanged(p.status as CodexThreadStatus);
    else if (method === "serverRequest/resolved") this.resolved(p.requestId as RequestId);
    else if (method === "error" && ours) this.turnError(p.error as CodexTurnError, p.willRetry === true);
  }

  private turnStarted(turn: CodexTurn | undefined): void {
    if (!turn?.id || this.finished.has(turn.id)) return;
    this.turnId = turn.id;
    this.running = true;
    this.awaiting = false;
    if (this.interruptWanted) this.sendInterrupt(turn.id);
    this.emitState();
  }

  private turnCompleted(turn: CodexTurn | undefined): void {
    if (!turn?.id) return;
    remember(this.finished, turn.id);
    if (this.turnId && this.turnId !== turn.id && this.running) {
      // An earlier turn's end, replayed: the one running now goes on.
      this.options.handled?.(codexTurnKey(turn.id));
      return;
    }
    this.running = false;
    this.awaiting = false;
    this.turnId = null;
    this.items.clear();
    this.executing.clear();
    this.wakeSettled();
    if (turn.status === "failed" && turn.error) this.turnError(turn.error, false);
    // Codex no longer waits on anything the turn asked.
    for (const requestId of [...this.pending.keys()]) this.settle(requestId, null, true);
    this.stopped();
    this.emit({ type: "conversation" });
    this.emitState();
    this.options.handled?.(codexTurnKey(turn.id));
  }

  private itemStarted(item: CodexItem | undefined, ours: boolean): void {
    if (!item?.id) return;
    if (item.type === "userMessage") {
      const clientId = (item as { clientId?: unknown }).clientId;
      if (typeof clientId === "string") this.receipt(clientId);
      return;
    }
    if (!ours) return;
    this.items.set(item.id, item);
    if (item.type === "commandExecution" || item.type === "fileChange" || item.type === "mcpToolCall" || item.type === "dynamicToolCall") this.executing.add(item.id);
  }

  private itemCompleted(item: CodexItem | undefined, ours: boolean): void {
    if (!item?.id) return;
    if (item.type === "userMessage") {
      const clientId = (item as { clientId?: unknown }).clientId;
      if (typeof clientId === "string") this.receipt(clientId);
    } else if (ours) {
      this.items.set(item.id, item);
      if (this.executing.delete(item.id) && this.executing.size === 0) this.wakeSettled();
    }
    this.emit({ type: "conversation" });
  }

  private statusChanged(status: CodexThreadStatus | undefined): void {
    if (!status) return;
    if (status.type === "systemError") {
      this.blocked = this.blockedAs = "Codex reported an error on this thread";
      this.blockedLimit = null;
    } else if (status.type === "active") this.running = true;
    else if (status.type === "idle" && !this.awaiting && this.running) {
      this.running = false;
      this.turnId = null;
      this.stopped();
    }
    this.emitState();
  }

  private turnError(error: CodexTurnError | undefined, willRetry: boolean): void {
    if (!error) return;
    if (willRetry) return this.note(`Codex retries after: ${error.message}`);
    const info = error.codexErrorInfo;
    const kind = typeof info === "string" ? info : info && typeof info === "object" ? Object.keys(info)[0] : undefined;
    if (kind && CODEX_ACCOUNT_ERRORS.has(kind)) {
      this.blocked = error.message || kind;
      this.blockedAs = CODEX_STOPPED[kind] ?? accountNeeds(kind);
      // Its error names no reset: the office's meters say it (limit-resume.ts).
      this.blockedLimit = this.blockedAs === USAGE_LIMIT ? { spent: kind === "usageLimitExceeded", resetsAt: null } : null;
    }
    else this.note(`a turn failed: ${error.message}`);
    this.emitState();
  }

  /** Codex answered an ask some other way (the turn stopped, it no longer needs it): the founder's item resolves itself. */
  private resolved(rpcId: RequestId | undefined): void {
    for (const [requestId, pending] of this.pending) if (pending.rpcId === rpcId) this.settle(requestId, null, true);
  }

  private request(id: RequestId, method: string, params: unknown): void {
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
      return this.asked(id, method, (params ?? {}) as CodexApprovalAsk);
    }
    // Anything else Codex may ask is not the office's to answer (its account tokens, attestation, a client's own tool, a
    // question for the user, an MCP form, a wider permission profile): refused at once, so no turn waits on it.
    this.peer?.refuse(id, { code: NOT_TAKEN, message: `the office does not answer ${method}` });
    this.note(`refused codex's ${method}`);
  }

  private asked(rpcId: RequestId, method: string, ask: CodexApprovalAsk): void {
    // One ask per item and approval, within its turn: a new app-server's request ids start over, these never do.
    const requestId = `${ask.turnId}/${ask.itemId}${ask.approvalId ? `/${ask.approvalId}` : ""}`;
    const given = this.answered.get(requestId);
    if (given) return this.peer?.respond(rpcId, { decision: given });
    if (this.ending) return this.peer?.respond(rpcId, { decision: "decline" });
    const waiting = this.pending.get(requestId);
    if (waiting) {
      waiting.rpcId = rpcId;
      return;
    }
    const request = method === "item/commandExecution/requestApproval" ? this.commandAsk(requestId, ask) : this.changeAsk(requestId, ask);
    this.pending.set(requestId, { request, rpcId });
    this.emit({ type: "permission", request });
    this.emitState();
  }

  private commandAsk(requestId: string, ask: CodexApprovalAsk): PermissionRequest {
    const item = this.items.get(ask.itemId);
    const command = ask.command ?? (item?.type === "commandExecution" ? (item as { command: string }).command : null);
    const cwd = ask.cwd ?? (item?.type === "commandExecution" ? (item as { cwd: string }).cwd : null) ?? this.spec.cwd;
    const action: PermissionAction = command !== null
      ? { kind: "command", command, description: ask.reason ?? null, cwd }
      : { kind: "input", input: JSON.stringify({ reason: ask.reason ?? null, cwd }, null, 2) };
    return this.ask(requestId, ask, "command", { command, cwd, reason: ask.reason ?? null }, action);
  }

  private changeAsk(requestId: string, ask: CodexApprovalAsk): PermissionRequest {
    const item = this.items.get(ask.itemId);
    const changes = item?.type === "fileChange" ? ((item as { changes?: CodexFileChange[] }).changes ?? []) : [];
    const note = ask.grantRoot ? `asks to write under ${ask.grantRoot}${ask.reason ? `: ${ask.reason}` : ""}` : (ask.reason ?? null);
    const action: PermissionAction = changes.length
      ? { kind: "edit", ...changeDiff(changes, this.spec.cwd), note }
      : { kind: "input", input: JSON.stringify({ reason: ask.reason ?? null, grantRoot: ask.grantRoot ?? null }, null, 2) };
    return this.ask(requestId, ask, "file change", { paths: changes.map((c) => c.path), reason: ask.reason ?? null }, action);
  }

  private ask(requestId: string, ask: CodexApprovalAsk, toolName: string, input: Record<string, unknown>, action: PermissionAction): PermissionRequest {
    return {
      requestId, toolUseId: ask.itemId, toolName, input, title: null, displayName: null,
      description: ask.reason ?? null, decisionReason: ask.reason ?? null, blockedPath: ask.grantRoot ?? null,
      mcpServer: null,
      // A subagent's thread is named by its own raw id: never shown, only that it is one.
      subagent: this.threadId && ask.threadId && ask.threadId !== this.threadId ? "a subagent" : null,
      // Codex offers "for this session" on every approval.
      forSession: true,
      action,
    };
  }

  /** Answers (or, withdrawn, only forgets) an ask: `decision` null when Codex no longer waits on it. */
  private settle(requestId: string, decision: CodexDecision | null, withdrawn = false): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    if (decision) {
      if (!withdrawn) this.answered.set(requestId, decision);
      this.peer?.respond(pending.rpcId, { decision });
    }
    if (withdrawn) this.emit({ type: "withdrawn", requestId });
    this.emitState();
  }

  private receipt(uuid: string): void {
    if (this.receipted.has(uuid)) return;
    remember(this.receipted, uuid);
    this.emit({ type: "receipt", uuid });
  }

  private stopped(): void {
    this.interruptWanted = false;
    const stopping = this.stopping;
    if (!stopping) return;
    this.stopping = null;
    clearTimeout(stopping.timer);
    stopping.resolve();
  }

  /** The interrupt never landed within its bound: Codex is wedged. It is closed, and the session is cut. */
  private wedged(): void {
    if (!this.stopping) return;
    this.closeReason = `the turn did not stop within ${this.wedgeMs} ms of an interrupt`;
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

  private processExited(code: number | null, signal: NodeJS.Signals | null, failure?: string): void {
    const how = failure ?? (signal ? `codex app-server was ended (${signal})` : code ? `codex app-server exited with code ${code}` : null);
    this.streamEnded(how);
  }

  /** The app-server is gone: the session ended if it was ending, never started if it had not, and is cut otherwise. */
  private streamEnded(failure: string | null, why?: string): void {
    if (this.phase === "cut" || this.phase === "ended") return;
    const reason = why ?? this.closeReason ?? failure ?? (this.phase === "starting" ? "codex exited before it started" : "codex exited");
    this.phase = this.ending || this.phase === "starting" ? "ended" : "cut";
    this.reason = this.ending && !this.closeReason && !failure ? null : reason;
    this.running = false;
    this.awaiting = false;
    this.executing.clear();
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

function text(value: string): CodexUserInput {
  return { type: "text", text: value, text_elements: [] };
}

/** A delivery as Codex's user input: its text, and its pictures as data URLs. */
export function codexInput(input: UserInput): CodexUserInput[] {
  const items: CodexUserInput[] = [text(input.text)];
  for (const image of input.images ?? []) if (IMAGE_TYPES.has(image.mimeType)) items.push({ type: "image", url: `data:${image.mimeType};base64,${image.data}` });
  return items;
}

/** A file change as the card shows it: one file by its path, several as a count, each with Codex's own diff. */
export function changeDiff(changes: readonly CodexFileChange[], cwd: string): { path: string; diff: string; truncated: boolean } {
  const label = (path: string) => {
    const inside = relative(cwd, path);
    return inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside : path;
  };
  const parts = changes.map((c) => {
    const path = label(c.path);
    const head = c.kind.type === "add" ? `new file ${path}` : c.kind.type === "delete" ? `deleted ${path}` : c.kind.move_path ? `${path} → ${label(c.kind.move_path)}` : path;
    return `${head}\n${c.diff}`;
  });
  const diff = parts.join("\n");
  const truncated = diff.length > DIFF_LIMIT;
  return { path: changes.length === 1 ? label(changes[0]!.path) : `${changes.length} files`, diff: truncated ? diff.slice(0, DIFF_LIMIT) : diff, truncated };
}

function remember(set: Set<string>, value: string): void {
  set.add(value);
  if (set.size > REMEMBERED) set.delete(set.values().next().value!);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
