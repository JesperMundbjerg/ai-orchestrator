// The office's own SDK sessions as a source of agents (agent-source.ts): each one a driver over the person's own harness, a
// Claude driver (claude-driver.ts) over their `claude` or a Pi driver (pi-driver.ts) over their `pi --mode rpc`, held by a
// keeper so it outlives the office. It reports the sessions that run as live agents
// under their handle `sdk:<record id>` (never the raw session id), takes a prompt as one delivery that resolves on claude's
// receipt, starts a session from the same start flags a herdr agent gets, and ends one safely. On office start it
// reattaches every session whose keeper still runs. Nothing here starts a session by itself: until a start path chooses
// this backend (the crew-tree rule, a later step), it has none, and the office is as it was.

import { execFile } from "node:child_process";
import { randomUUID, type UUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { EffortLevel, McpStdioServerConfig, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { Said } from "../../shared/envelope.ts";
import type { ConversationEntry, Harness, PermissionAnswerGiven, PermissionItem, Presence, SessionHookSet, SessionInput } from "../../shared/types.ts";
import type { CutSession, LiveAgent, SessionPlace } from "../agent-source.ts";
import { backgroundWork } from "../background-work.ts";
import { AgentStartingError, PICKING_UP_MS, UnconfirmedError } from "../agent-starting.ts";
import { carriedEffort } from "../crewtree.ts";
import { InboxError } from "../errors.ts";
import { Given, keepGiven, stagedNames } from "../agentgiven.ts";
import { within } from "../teamstore.ts";
import { serviceUrl } from "../../shared/agent-client.ts";
import { limit } from "../../shared/patience.ts";
import { HARNESS_INFO } from "../../shared/harnesses.ts";
import { INBOX_BIN } from "../../shared/pipeline-cli.ts";
import { type AnswerStore, ClaudeDriver, type DriverEvent, type QueryFn } from "./claude-driver.ts";
import { claudeEnv, resolveClaude } from "./claude-env.ts";
import { accountNeeds, type SessionDriver, USAGE_LIMIT } from "./driver.ts";
import { piRecorded, piSessionId, readPiConversation } from "./pi-conversation.ts";
import { PiDriver, type PiSessionSpec } from "./pi-driver.ts";
import { piEnv, resolvePi } from "./pi-env.ts";
import { SESSION_MARK, traceNone, type Program, type SessionPrograms, type Traced } from "../programs.ts";
import { PI_LEVELS, piOfficeArgs, type PiStart, piStart } from "./pi-start.ts";
import { claudeGuard, pipelineGuard } from "./pipeline-guard.ts";
import { claudeProjectHooks, committedAttribution, keepHookSet, keptHookSet, readHookSet, runsAny, sessionEndHooks, shownSet } from "./project-hooks.ts";
import { piSkillArgs, projectSkillGate, projectSkills, stageProjectPlugin } from "./project-skills.ts";
import { PI_HOOK_SET_ENV } from "./hook-steps.ts";
import type { ClaudeSessionSpec, SessionShape } from "./claude-options.ts";
import { commandsAt, crewShape, DYNAMIC_BOUNDARY, keepCommands, keptCommands, keptLacks, leadShape, type SeatInput } from "../seats.ts";
import { type PermissionRules, personRules, settingsFiles } from "./claude-permissions.ts";
import { readConversation } from "./claude-conversation.ts";
import { canResume, locateTranscript, recordedUuids } from "./claude-transcript.ts";
import { follow, type Look, RecordWatch, type Taken } from "./taken.ts";
import { KeeperLink, launchKeeper, readKeeperRecord } from "./keeper-client.ts";
import type { PermissionItems } from "./permission-items.ts";
import { type ProjectInstructions, projectInstructions } from "./project-instructions.ts";
import { RunningModel } from "./running-model.ts";
import { claudeTranscriptModel } from "../models.ts";
import { isSessionId } from "../records/transcripts.ts";
import type { CutAway, HookSetRef, SdkHarness, SdkSessionRecord, SdkSessions, SdkState, UsageStop } from "./sessions.ts";

/**
 * The longest a Claude session may let one command run, when it asks: 12 hours, for a dev server that serves a day's work.
 * Claude stops a background command in a session nobody sits at after 30 minutes unless the call asks for longer, and
 * takes no more than 2 hours unless this says so; its own defaults stay. The person's own value wins.
 */
const LONGEST_COMMAND_MS = String(12 * 60 * 60_000);

export const SDK_HANDLE = "sdk:";
export const isSdkHandle = (handle: string): boolean => handle.startsWith(SDK_HANDLE);
const recordId = (handle: string): string => handle.slice(SDK_HANDLE.length);

/** A seat the office cannot run this session in (a lead's not on talk v2): refused before anything is spawned, with no live record left. */
export class SeatUnsupportedError extends InboxError {
  constructor(seat: string, why = `an SDK session for a ${seat} is not supported yet`) {
    super(409, why, "seat_unsupported");
  }
}

/** The person's own harness (`claude` or `pi`) and what it runs with: read when a session opens, never from the office's own settings. */
export interface Person {
  executable: string;
  env: Record<string, string>;
  home: string;
  rules: PermissionRules;
}

/** One session's way to its claude: through its keeper in the office, straight to the scripted client in tests. */
export interface Connection {
  spawn?: ClaudeSessionSpec["spawn"];
  /** Every line through the message with this uuid is handled. */
  handled?(uuid: string): void;
  /** The keeper wrote down claude's pids: copy them to the record. */
  started?(): void;
  /** The office goes and claude stays. */
  detach(): void;
}

export interface SdkRuntime {
  /**
   * Who a session runs as, for a start or for a reattach (`how`). A reattach joins the harness its keeper already runs and
   * spawns nothing, so it never needs the harness's executable (`localPerson`).
   */
  person(cwd: string, harness?: SdkHarness, how?: "start" | "attach"): Promise<Person>;
  connect(record: SdkSessionRecord, how: "start" | "attach", gap: (through: number) => void): Promise<Connection>;
  query?: QueryFn;
}

/** Pi takes no permission rules from the person's Claude settings: its own questions are the founder's (pi-driver.ts). */
const NO_RULES: PermissionRules = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };

/** A session of the office's own that it no longer runs, which `releaseIn` ended or could not end. */
export interface LeftoverSession {
  handle: string;
  agentId: string | null;
  /** The name it was started with. */
  name: string | null;
}

/** How the person's harness executables are found: `resolveClaude` and `resolvePi` (a test passes its own). */
export interface HarnessFinders {
  claude(env: NodeJS.ProcessEnv): Promise<string | null>;
  pi(env: NodeJS.ProcessEnv): Promise<string | null>;
}
const FINDERS: HarnessFinders = { claude: (env) => resolveClaude(env), pi: (env) => resolvePi(env) };

/**
 * The person a session runs as, from the office's environment `env`: their harness, its environment, their HOME and (Claude)
 * their permission rules. A start spawns the harness, so it needs its executable and is refused without one. A reattach
 * joins the harness its keeper already runs and spawns nothing, so an executable that cannot be found now (Homebrew
 * reinstalling it, an update replacing it) never keeps a live session from its office: it goes on with the bare name,
 * which nothing runs.
 */
export async function localPerson(env: NodeJS.ProcessEnv, cwd: string, harness: SdkHarness = "claude", how: "start" | "attach" = "start", find: HarnessFinders = FINDERS): Promise<Person> {
  if (harness === "pi") {
    const executable = await find.pi(env);
    if (!executable && how === "start") throw new AgentStartingError("no pi is installed for this person: install Pi and sign in, then start the session again");
    const piEnvironment = piEnv(env);
    return { executable: executable ?? "pi", env: piEnvironment, home: piEnvironment.HOME ?? homedir(), rules: NO_RULES };
  }
  const executable = await find.claude(env);
  if (!executable && how === "start") throw new AgentStartingError("no claude is installed for this person: install Claude Code and sign in, then start the session again");
  const claudeEnvironment = claudeEnv(env);
  const home = claudeEnvironment.HOME ?? homedir();
  return { executable: executable ?? "claude", env: claudeEnvironment, home, rules: personRules(settingsFiles(home, cwd)) };
}

/** What a session runs on in the office: the person's claude or pi (or `person`'s, in a test), each session behind a keeper of its own. */
export function keeperRuntime(sessions: SdkSessions, person?: SdkRuntime["person"]): SdkRuntime {
  return {
    person: person ?? ((cwd, harness, how) => localPerson(process.env, cwd, harness, how)),
    async connect(record, how, gap) {
      const folder = sessions.folder(record.id);
      const keeper = how === "start" ? await launchKeeper(folder) : sessions.keeperRecord(record.id);
      if (!keeper) throw new AgentStartingError("its keeper left no record");
      if (how === "start") sessions.keeperStarted(record.id, keeper);
      const link = new KeeperLink(keeper, how, { gap });
      return {
        spawn: link.spawn,
        handled: (uuid) => link.ackFor(uuid),
        started: () => {
          const now = readKeeperRecord(folder);
          if (now) sessions.keeperStarted(record.id, now);
        },
        detach: () => link.detach(),
      };
    },
  };
}

/** What a herdr start's flags say, for an SDK session: the model, the effort, the appended system prompt, and its tools. */
export interface SdkStart {
  model: string | null;
  effort: EffortLevel | null;
  append: string | null;
  /** A start on talk protocol v2: the office's own tool server (`inbox mcp`, talkflags.ts) and the tools it pre-allows. */
  tools: { server: McpStdioServerConfig; allowed: string[] } | null;
}

/** The one tool server a start may give an SDK session: the office's own, under the name a herdr start gives it. */
const OFFICE_SERVER = "office";
const OFFICE_TOOL = /^mcp__office(__[a-z_]+)?$/;

/**
 * The office's tool server from `--mcp-config`, as talkflags.ts writes it: `inbox mcp` reaching this office, nothing else.
 * Any other server, command or environment is refused: a start never brings a tool server the office did not make.
 */
function officeServer(value: string): McpStdioServerConfig {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error("--mcp-config is not JSON"); }
  const servers = (parsed as { mcpServers?: unknown } | null)?.mcpServers;
  const names = servers && typeof servers === "object" ? Object.keys(servers) : [];
  const office = names.length === 1 && names[0] === OFFICE_SERVER ? (servers as Record<string, Partial<McpStdioServerConfig> | null>)[OFFICE_SERVER] : null;
  const env = office?.env;
  const fits = !!office && (office.type === undefined || office.type === "stdio") && office.command === INBOX_BIN
    && JSON.stringify(office.args ?? []) === JSON.stringify(["mcp"])
    && (env === undefined || (typeof env === "object" && env !== null && Object.entries(env).every(([k, v]) => k === "INBOX_URL" && typeof v === "string")));
  if (!fits) throw new Error("an SDK session takes only the office's own tool server (inbox mcp) in --mcp-config");
  return { command: INBOX_BIN, args: ["mcp"], ...(env ? { env: { ...env } } : {}) };
}

const EFFORTS: ReadonlySet<string> = new Set(["low", "medium", "high", "xhigh", "max"]);

/**
 * Reads the start flags the office gives a herdr agent (crewtree.ts startFlags, briefs.ts briefFlags, on talk v2 the office's
 * tools from talkflags.ts). `--settings` carries
 * the hooks and status line that report a herdr session to the office; an SDK session reports through its driver, so it is
 * left out. Any other flag is refused rather than dropped, so nothing a start asks for is silently lost.
 */
export function sdkStart(args: readonly string[]): SdkStart {
  const start: SdkStart = { model: null, effort: null, append: null, tools: null };
  let server: McpStdioServerConfig | null = null;
  let allowed: string[] | null = null;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    const value = args[i + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === "--model") start.model = value;
    else if (flag === "--effort") {
      if (!EFFORTS.has(value)) throw new Error(`an SDK session cannot run at effort ${value}`);
      start.effort = value as EffortLevel;
    } else if (flag === "--append-system-prompt") start.append = value;
    else if (flag === "--mcp-config") server = officeServer(value);
    else if (flag === "--allowedTools") {
      allowed = value.split(/[\s,]+/).filter(Boolean);
      const other = allowed.find((tool) => !OFFICE_TOOL.test(tool));
      if (other) throw new Error(`an SDK session pre-allows only the office's own tools, not ${other}`);
    } else if (flag !== "--settings") throw new Error(`an SDK session does not take ${flag}`);
    i++;
  }
  if (allowed && !server) throw new Error("--allowedTools names the office's tools, and no --mcp-config gives their server");
  if (server) start.tools = { server, allowed: allowed ?? [] };
  return start;
}

/**
 * The office's tool server as the session runs it: bound to the session by its handle (`inbox mcp --handle`), so every call
 * is the session's whoever writes it, and the raw session id is never used. claude runs it as its own child, so it outlives
 * an office restart with the keeper's claude, as the tools of a session herdr runs do.
 */
export function boundServer(server: McpStdioServerConfig, handle: string): McpStdioServerConfig {
  return { ...server, args: [...(server.args ?? []), "--handle", handle] };
}

/** The office's status for an SDK session's state; a session that is cut or ended is not live. */
export function statusOf(state: SdkState): Presence["status"] | null {
  if (state === "idle") return "idle";
  if (state === "needs-you" || state === "error") return "blocked";
  if (state === "cut" || state === "ended") return null;
  return "working";
}

/** What the office says of a session its usage limit stopped: when it carries on, once that is known. */
function usageStopText(stop: UsageStop, now: Date): string {
  if (stop.signIn) return `${accountNeeds("its sign-in failed")}${stop.held ? "" : ", carries on by itself once it works again"}`;
  if (stop.held || !stop.resetsAt) return USAGE_LIMIT;
  const at = new Date(stop.resetsAt);
  const day = Math.abs(at.getTime() - now.getTime()) > 20 * 3_600_000 ? `${at.toLocaleDateString("en-GB", { weekday: "long" })} at ` : "";
  return `${USAGE_LIMIT}, carries on ${day || "at "}${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

/** A window of the account's use as a session's harness gave it: percent used, and when it resets (ms). */
export interface SessionLimitReading {
  window: "five_hour" | "week";
  usedPercent: number;
  resetsAt: number;
}

/**
 * The reading in claude's `rate_limit_event`, or null. Seen live (claude 2.1.353): the share used, as a fraction, comes only
 * once it passes a threshold (0.9); a refusal means all of it; an ordinary event gives the reset alone, which says nothing.
 */
export function limitReading(info: { status?: string; rateLimitType?: string; resetsAt?: number; utilization?: number }): SessionLimitReading | null {
  const window = info.rateLimitType === "five_hour" ? "five_hour" as const : info.rateLimitType === "seven_day" ? "week" as const : null;
  const used = info.status === "rejected" ? 1 : info.utilization;
  if (!window || typeof used !== "number" || typeof info.resetsAt !== "number") return null;
  return { window, usedPercent: used * 100, resetsAt: info.resetsAt * 1000 };
}

/** A program still running, and whose it provably is: the office's own session that started it, if any. */
export interface KnownProgram extends Traced {
  owner: ProgramOwner | null;
}

export interface ProgramOwner {
  /** The session its agent has now, else the one that started it. */
  handle: string;
  agentId: string | null;
  name: string | null;
  cwd: string;
  /** That session, or a later one of the same agent, still runs: the program may be in use. */
  runs: boolean;
}

/** What a session was started on: its restart that fails goes back to it (move.ts `again`). `instructions` undefined: not known. */
export interface StartedOn {
  instructions: ProjectInstructions | null | undefined;
  hooks: HookSetRef | null;
}

/** A session stopped on its usage limit, for limit-resume.ts. */
export interface StoppedOnUsage {
  handle: string;
  lead: boolean;
  harness: SdkHarness;
  stop: UsageStop;
}

/** A claude being ended may write its transcript this long after its keeper's last word; later than that, another one wrote it. */
const CARRIED_ON_MS = 60_000;

/** Whether two sessions run on one sign-in, by the harness and the person's home and environment. */
const sameAccount = (a: Entry, b: Entry): boolean =>
  a.record.harness === b.record.harness && JSON.stringify([a.person.home, a.person.env]) === JSON.stringify([b.person.home, b.person.env]);

interface Entry {
  record: SdkSessionRecord;
  driver: SessionDriver;
  connection: Connection;
  person: Person;
  /** The project hooks it runs, as kept (project-hooks.ts), or null when its project commits none. */
  hooks: Hooks | null;
  /** The model a Claude session runs, as claude says it (running-model.ts); null for another harness. */
  running: RunningModel | null;
  /** The usage limit it stopped on, kept on its record; it stays through the turn that follows, until that ends well. */
  stop: UsageStop | null;
  /** The founder stopped its turn, and none ran since. */
  interrupted: boolean;
  /** When the turn that runs began (ms), as this office saw it; null between turns. */
  turnAt: number | null;
  /** A shell command of its runs now, and one ran in this turn (programs.ts). */
  commands: boolean;
  ranCommands: boolean;
  /** What claude says it runs in the background, by its own description; null until a claude that was joined says it. */
  background: string[] | null;
  /** Its harness answered something while it was being joined: a turn ran since the office before this one. */
  ranOn: boolean;
  /** Deliveries written and not yet taken in, by uuid. */
  receipts: Map<string, Receipt>;
  /** Resolves once the session is cut, ended or let go of: no receipt comes after that. */
  gone: Promise<void>;
  markGone: () => void;
}

export interface SdkSourceOptions {
  runtime?: SdkRuntime;
  /** The founder's Needs-you items for what the sessions ask, and their answers, which outlive a restart. */
  permissions?: PermissionItems;
  /** How long a delivery may wait for claude's receipt. */
  receiptMs?: number;
  /** How often a message in a running turn is looked for, and how long after a session went its record is still awaited. */
  taken?: { everyMs?: number; goneMs?: number };
  driver?: { wedgeMs?: number; settleMs?: number; graceMs?: number };
  /**
   * How long `released` waits for a session's keeper and claude to exit, before and after ending them by their record, and
   * how long `releaseIn` waits for those of a session it ended by its record (`leftoverMs`: its keeper's own grace included).
   */
  release?: { releaseMs?: number; pollMs?: number; leftoverMs?: number };
  /** A running session was brought down to its model's highest effort by the office itself, asked by nobody: said once (`how`: "at high effort, …"). */
  lowered?: (handle: string, how: string) => void;
  /** How long a change of model waits for claude's answer. */
  modelMs?: number;
  log?: (line: string) => void;
  now?: () => Date;
  /** What claude said of the account's use in a reply's limit event: for the usage meters (Usage.fromSession). */
  used?: (reading: SessionLimitReading) => void;
  /**
   * What a session in `cwd` starts with beside the person's environment, which it never overrides: a crew worktree's dev
   * server port, as herdr's pane gets it. Read at each start, so a restart, a move or a revive gets it too.
   */
  sessionEnv?: (cwd: string) => Record<string, string>;
  /** The notes folder of the team a lead's session leads now (teamnotes.ts), or null. `make`: the folder is made. */
  notes?: (session: { agentId: string | null; teamId: string | null }, make: boolean) => string | null;
  /** What the sessions start and leave running (programs.ts), given once by office.ts; without it nothing is known of it. */
  programs?: SessionPrograms;
  /** How long after `start` a call from a session not joined yet is told to try again (PICKING_UP_MS). */
  pickingUpMs?: number;
}

export class SdkSource {
  /** Called when a session starts, changes state or ends: the office redraws presence. */
  onChange: () => void = () => {};
  /** Called when a session's conversation moved (claude said or did something): an open conversation view reads it again. */
  onConversation: () => void = () => {};
  private readonly sessions: SdkSessions;
  private readonly runtime: SdkRuntime;
  private readonly options: SdkSourceOptions;
  private readonly entries = new Map<string, Entry>();
  /** Sessions a start found running and has not joined yet (`pickingUp`). */
  private readonly reattaching = new Map<string, SdkSessionRecord>();
  private pickingUpUntil = 0;
  /** Messages written into running turns, by uuid: what the harness said of each, and who waits to hear it. */
  private readonly steered = new Map<string, { said: Taken | null; heard: () => void }>();
  private halted = false;
  /** Records opened to resume a given conversation: their start is refused when claude has no record of it. */
  private readonly resumeOnly = new Set<string>();
  private readonly memory = new Map<string, Map<string, unknown>>();
  /** Records whose start is to be on what an earlier session had (`startOn`). */
  private readonly startsOn = new Map<string, StartedOn>();
  private joining: Promise<unknown> = Promise.resolve();
  /** What each running session was given at its start, and whether its rules are the current ones (agentgiven.ts). */
  readonly given = new Given({
    session: (handle) => {
      const entry = this.entries.get(recordId(handle));
      return entry ? { record: entry.record, home: entry.person.home, folder: this.sessions.folder(entry.record.id) } : null;
    },
    changed: () => this.onChange(),
  });

  constructor(sessions: SdkSessions, options: SdkSourceOptions = {}) {
    this.sessions = sessions;
    this.runtime = options.runtime ?? keeperRuntime(sessions);
    this.options = options;
  }

  /** The office itself runs these sessions: there is nothing to reach that could be down. */
  available(): boolean {
    return true;
  }

  live(): LiveAgent[] {
    const out: LiveAgent[] = [];
    for (const entry of this.entries.values()) {
      const { record, driver } = entry;
      const stop = this.standing(entry);
      const status = stop ? "blocked" : statusOf(driver.state);
      if (!status) continue;
      const stoppedWhy = stop ? usageStopText(stop, this.now()) : status === "blocked" ? driver.stoppedWhy : null;
      out.push({ paneId: `${SDK_HANDLE}${record.id}`, harness: record.harness, sessionId: null, cwd: record.cwd, status, title: null, name: record.name, ...(stoppedWhy ? { stoppedWhy } : {}), ...(stop?.signIn && !stop.held ? { awaitsSignIn: stop.signIn } : {}) });
    }
    return out;
  }

  /** The usage limit a session stands on now: its driver says so, or (after a reattach, which forgets it) its record does. */
  private standing(entry: Entry): UsageStop | null {
    return entry.stop && entry.driver.free ? entry.stop : null;
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /** The sessions stopped on their usage limit, for the office to carry on (limit-resume.ts). */
  usageStops(): StoppedOnUsage[] {
    return [...this.entries.values()].flatMap((entry) => {
      const stop = this.standing(entry);
      return stop ? [{ handle: `${SDK_HANDLE}${entry.record.id}`, lead: entry.record.seat === "lead", harness: entry.record.harness, stop }] : [];
    });
  }

  /** One let on to try the sign-in is at work on it: nobody else tries meanwhile. */
  tryingSignIn(): boolean {
    return [...this.entries.values()].some((entry) => entry.stop?.signIn && entry.stop.releasedAt && !entry.driver.free);
  }

  /** Changes what is kept of a session's stop: its reset, once the meters say it, or that it may carry on now. */
  usageStop(handle: string, change: Partial<UsageStop>): void {
    const entry = this.entries.get(recordId(handle));
    if (!entry?.stop) return;
    this.keepStop(entry, { ...entry.stop, ...change });
    this.onChange();
  }

  /** A session started again after a cut that found it standing on its usage limit stands on it still. */
  stoppedBefore(handle: string, stop: UsageStop): void {
    const entry = this.entries.get(recordId(handle));
    if (!entry || !entry.driver.free) return;
    this.keepStop(entry, stop);
    this.sessions.setState(entry.record.id, "error", stop.signIn ? usageStopText(stop, this.now()) : USAGE_LIMIT);
    this.onChange();
  }

  /**
   * Its usage limit is known to hold still, so its harness would refuse whatever it is given: messages wait, but for the
   * founder's own, who may know better (more use was bought). So too while its sign-in fails, until it is known to work.
   */
  limited(handle: string): boolean {
    const entry = this.entries.get(recordId(handle));
    const stop = entry ? this.standing(entry) : null;
    if (stop?.signIn && !stop.resetsAt) return !stop.releasedAt;
    if (!stop?.resetsAt || stop.releasedAt) return false;
    // One the founder stopped is not carried on by the office: past the reset, a message starts it as it does any free session.
    return !stop.held || Date.parse(stop.resetsAt) > this.now().getTime();
  }

  private keepStop(entry: Entry, stop: UsageStop | null): void {
    if (!stop && !entry.stop) return;
    entry.stop = stop;
    this.sessions.usageStopped(entry.record.id, stop);
  }

  /** Keeps what a session's new state says of its usage limit: stopped on it (again), or a turn of its ended otherwise. */
  private noteLimit(entry: Entry, state: SdkState): void {
    if (state === "working") {
      entry.interrupted = false;
      entry.turnAt ??= this.now().getTime();
    }
    if (state !== "error" && state !== "idle") return;
    entry.turnAt = null;
    if (entry.driver.signIn) return this.noteSignIn(entry, entry.driver.signIn);
    const limit = entry.driver.limit;
    if (!limit) return this.keepStop(entry, null);
    const now = this.now();
    const ahead = (at: number | null) => (at !== null && at > now.getTime() ? new Date(at).toISOString() : null);
    const before = entry.stop?.signIn ? null : entry.stop;
    const known = before?.resetsAt ? Date.parse(before.resetsAt) : null;
    // Refused while it waited (the founder wrote early): the same stop. Refused after its reset, or once let on: a new one.
    const again = !!before && (before.releasedAt !== null || (known !== null && known <= now.getTime()));
    this.keepStop(entry, {
      at: before && !again ? before.at : now.toISOString(),
      resetsAt: ahead(limit.resetsAt) ?? (again ? null : ahead(known)),
      spent: limit.spent,
      tries: before ? before.tries + (again ? 1 : 0) : 0,
      releasedAt: null,
      held: entry.interrupted,
      ...(limit.accountWide ? { accountWide: true } : {}),
    });
  }

  /** Refused because the sign-in failed. A usage limit that holds still goes first: the session waits for its reset as before. */
  private noteSignIn(entry: Entry, signIn: string): void {
    const now = this.now();
    const before = entry.stop;
    if (before && !before.signIn && before.resetsAt && Date.parse(before.resetsAt) > now.getTime()) return this.keepStop(entry, { ...before, held: before.held || entry.interrupted });
    const again = !!before?.signIn && before.releasedAt !== null;
    this.keepStop(entry, {
      at: before?.signIn && !again ? before.at : now.toISOString(), resetsAt: null, spent: false, signIn,
      tries: before?.signIn ? before.tries + (again ? 1 : 0) : 0, releasedAt: null, held: entry.interrupted,
    });
    // It does not work after all: those not let on yet wait for the next answer that shows it does.
    for (const other of this.entries.values()) {
      if (other !== entry && other.stop?.signIn && other.stop.resetsAt && !other.stop.releasedAt && sameAccount(other, entry)) this.keepStop(other, { ...other.stop, resetsAt: null });
    }
  }

  /**
   * Claude answered in a turn that began after others stopped on a limit of the whole account: it was lifted early (credits,
   * another plan), so those may carry on now, at the sweep's pace. Only for a session on the same sign-in, by the person's home
   * and environment, and once per stop: one refused again waits for the reset it is given then. Those whose sign-in failed
   * may carry on by the same sign, each time.
   */
  private lifted(by: Entry): void {
    if (by.turnAt === null || by.record.harness !== "claude") return;
    for (const entry of this.entries.values()) {
      const stop = entry === by ? null : this.standing(entry);
      if (stop?.signIn && !stop.resetsAt && !stop.releasedAt && Date.parse(stop.at) < by.turnAt && sameAccount(entry, by)) {
        this.usageStop(`${SDK_HANDLE}${entry.record.id}`, { resetsAt: this.now().toISOString() });
        this.log(`sdk: ${SDK_HANDLE}${entry.record.id}: its sign-in works again, as another session's turn shows`);
        continue;
      }
      if (!stop?.accountWide || !stop.resetsAt || stop.releasedAt || stop.tries > 0 || entry.record.harness !== "claude") continue;
      if (Date.parse(stop.at) >= by.turnAt || Date.parse(stop.resetsAt) <= this.now().getTime() || !sameAccount(entry, by)) continue;
      this.usageStop(`${SDK_HANDLE}${entry.record.id}`, { resetsAt: this.now().toISOString() });
      this.log(`sdk: ${SDK_HANDLE}${entry.record.id}: its usage limit was lifted early, as another session's turn shows`);
    }
  }

  /** Free for a delivery now: open, no turn running, nothing asked of the person. */
  async canPrompt(handle: string): Promise<boolean> {
    return this.entries.get(recordId(handle))?.driver.free ?? false;
  }

  /**
   * One delivery, resolved once claude has taken it in (its replay of the uuid). A delivery not written (the session is busy
   * or gone) is an AgentStartingError, so the office keeps it queued. When the session goes before the receipt, claude's
   * transcript says whether it arrived. One the harness refused (Pi's own check of the sign-in, say) fails at once with its
   * words, or, when it may take it once free (Pi compacting, a run stopped before it took it in), is kept queued. One written
   * and not confirmed in time is an UnconfirmedError: it is `taken`'s to say how it ends.
   */
  async prompt(handle: string, text: string, said: Said = { by: "office", about: "delivery" }, named?: string): Promise<void> {
    const entry = this.entries.get(recordId(handle));
    if (!entry) throw new AgentStartingError(`${handle} is not running`);
    const uuid = named ?? randomUUID();
    let taken!: () => void;
    let refused!: (refusal: Refusal) => void;
    const receipt = new Promise<void>((resolve) => (taken = resolve));
    const refusal = new Promise<Refusal>((resolve) => (refused = resolve));
    entry.receipts.set(uuid, { taken, refused });
    if (!entry.driver.deliver({ uuid: uuid as UUID, text, said })) {
      entry.receipts.delete(uuid);
      throw new AgentStartingError(`${entry.record.name ?? handle} is busy`);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), this.options.receiptMs ?? 60_000)));
    const outcome = await Promise.race([receipt.then(() => "taken" as const), refusal, bound, entry.gone.then(() => "gone" as const)]);
    clearTimeout(timer);
    entry.receipts.delete(uuid);
    if (typeof outcome === "object") {
      const why = `${entry.record.name ?? handle} did not take the message in: ${outcome.why}`;
      throw outcome.later ? new AgentStartingError(why) : new Error(why);
    }
    if (outcome === "taken" || this.arrived(entry, uuid)) return;
    // It is this office that goes, not the session: claude has the message, and the next office follows it.
    if (outcome === "gone" && this.halted && named) throw new UnconfirmedError(`the office stopped before ${entry.record.name ?? handle} confirmed the message`);
    if (outcome === "gone") throw new AgentStartingError(`${entry.record.name ?? handle} stopped before taking the message in`);
    // Claude has it and may read it later (it made its conversation shorter first, say): `taken` says how it ended.
    if (named) this.steered.set(uuid, { said: null, heard: () => {} });
    throw new UnconfirmedError(`${entry.record.name ?? handle} did not take the message in within ${Math.round((this.options.receiptMs ?? 60_000) / 1000)} s`);
  }

  /** A turn runs that an urgent message can go into now. */
  canSteer(handle: string): boolean {
    return this.entries.get(recordId(handle))?.driver.steerable ?? false;
  }

  /**
   * Writes a message into the running turn, for the agent to read when the tool calls that run have ended. Nothing is
   * interrupted. False: not written, still the office's. Whether it was taken in is `taken`'s to say.
   */
  steer(handle: string, text: string, said: Said, uuid: string): boolean {
    const entry = this.entries.get(recordId(handle));
    if (!entry?.driver.steerable) return false;
    this.steered.set(uuid, { said: null, heard: () => {} });
    if (entry.driver.deliver({ uuid: uuid as UUID, text, said, priority: "next" })) return true;
    this.steered.delete(uuid);
    return false;
  }

  /**
   * How a message `steer` or `prompt` wrote ended, also one an earlier office wrote: the session outlives the office, and its record
   * is on disk. Null when this office stops first.
   */
  async taken(handle: string, uuid: string): Promise<Taken | null> {
    const id = recordId(handle);
    const letter = this.steered.get(uuid) ?? { said: null, heard: () => {} };
    this.steered.set(uuid, letter);
    const watch = new RecordWatch(uuid);
    const recorded = async (record: SdkSessionRecord): Promise<boolean> => {
      if (!record.sessionId) return false;
      if (record.harness === "pi") return piRecorded(record.sessionId, uuid);
      const home = (this.entries.get(id)?.person ?? await this.runtime.person(record.cwd)).home;
      return watch.look(locateTranscript(home, record.cwd, record.sessionId));
    };
    const look = async (): Promise<Look> => {
      const record = this.sessions.get(id);
      if (!record) return { said: letter.said ?? { taken: false, again: false, why: "the office has no record of the session it was given to; it may have arrived" }, recorded: false, session: "gone" };
      const session = record.state === "cut" || record.state === "ended" ? "gone" : this.entries.get(id)?.driver.free ? "free" : "running";
      return { said: letter.said, recorded: await recorded(record), session };
    };
    const pause = (ms: number) => new Promise<void>((resolve) => {
      if (letter.said) return resolve();
      const timer = setTimeout(resolve, ms);
      timer.unref();
      letter.heard = () => { clearTimeout(timer); resolve(); };
    });
    try {
      return await follow({ look, pause, halted: () => this.halted, ...this.options.taken, freeMs: this.options.receiptMs });
    } finally {
      this.steered.delete(uuid);
    }
  }

  private heard(uuid: string, said: Taken): void {
    const letter = this.steered.get(uuid);
    if (!letter) return;
    letter.said ??= said;
    letter.heard();
  }

  /**
   * A session's record, made before anything runs; `startAgent` starts it. Its handle stands in for a pane. With `sessionId`,
   * a conversation claude already has (one moved here from a terminal, or a finished project's revived): `startAgent`
   * resumes it, and refuses when claude has no record of it, so nothing starts fresh in its place. A lead's seat is
   * started only on talk v2 (`run`). Two sessions never hold one conversation: an id a session the office runs
   * holds is refused (409 `session_running`); one only a record holds, whose keeper and claude are gone (a cut session), has
   * that record closed first.
   */
  open(cwd: string, place: SessionPlace = {}): string {
    const seat = place.seat ?? "crew";
    const harness = place.harness ?? "claude";
    if (harness !== "claude" && harness !== "pi") throw new InboxError(400, `the office runs claude and pi sessions, not ${harness}`);
    // A lead's seat is decided by claude's policy hook (seats.ts), which Pi has no counterpart of.
    if (harness === "pi" && seat === "lead") throw new SeatUnsupportedError("lead", "a lead runs in the office on claude only");
    if (place.sessionId !== undefined) {
      if (harness === "claude" && !isSessionId(place.sessionId)) throw new InboxError(400, "not a claude session id");
      if (harness === "pi" && !isPiSessionFile(place.sessionId)) throw new InboxError(400, "not a pi session file");
      this.free(harness, place.sessionId);
    }
    // A new Pi session is named by Pi (its session file, `named`) once it runs.
    const sessionId = place.sessionId ?? (harness === "claude" ? randomUUID() : null);
    const record = this.sessions.open({ harness, sessionId, cwd, seat, agentId: place.agentId, teamId: place.teamId, worktree: place.worktree, cutTry: place.cutTry });
    if (place.sessionId !== undefined) this.resumeOnly.add(record.id);
    return `${SDK_HANDLE}${record.id}`;
  }

  /** Makes way for a session on `sessionId`: refused while one runs on it; a record nothing runs behind is closed. */
  private free(harness: SdkHarness, sessionId: string): void {
    const holder = this.sessions.live().find((r) => r.harness === harness && r.sessionId === sessionId);
    if (!holder) return;
    if (this.entries.has(holder.id) || holder.state === "starting" || !this.sessions.quiet(holder.id)) {
      throw new InboxError(409, "this conversation already runs in the office", "session_running");
    }
    this.sessions.ended(holder.id, "a new session took over its conversation");
  }

  /** The projects folder the sessions' claude reads (`<its HOME>/.claude/projects`): its environment carries no CLAUDE_CONFIG_DIR. */
  async claudeProjects(cwd: string): Promise<string> {
    return join((await this.runtime.person(cwd)).home, ".claude", "projects");
  }

  /** `sessionEnv` for `cwd`; one that cannot be read starts the session without it, and says so. */
  private sessionEnv(cwd: string): Record<string, string> {
    try {
      return this.options.sessionEnv?.(cwd) ?? {};
    } catch (err) {
      this.log(`sdk: no dev server environment for ${cwd}: ${errorText(err)}`);
      return {};
    }
  }

  /** Whether claude has recorded the conversation `sessionId` in `cwd`, so a session can resume it. */
  async recorded(cwd: string, sessionId: string): Promise<boolean> {
    return canResume((await this.runtime.person(cwd)).home, cwd, sessionId);
  }

  /** A running session, with what moving it back to a terminal needs. For the office's own use: the session id is never served. */
  session(handle: string): { name: string | null; cwd: string; sessionId: string | null; model: string | null; effort: string | null } | null {
    const entry = this.entries.get(recordId(handle));
    if (!entry) return null;
    const r = this.sessions.get(entry.record.id) ?? entry.record;
    return { name: r.name, cwd: r.cwd, sessionId: r.sessionId, model: r.model, effort: r.effort };
  }

  /**
   * The conversation a running session holds, for the office's own use and never served: claude's session id (holds are
   * keyed by it, so a conversation moved between a terminal and the office keeps them) and its transcript under the
   * session's own HOME, null until claude has written one. Synchronous, for a delivery being rendered. Null for a session
   * the office does not run.
   */
  harnessSession(handle: string): { sessionId: string; transcript: string | null } | null {
    const entry = this.entries.get(recordId(handle));
    if (!entry) return null;
    const r = this.sessions.get(entry.record.id) ?? entry.record;
    if (!r.sessionId) return null;
    // Pi's file is not claude's transcript: a comment is given again.
    if (r.harness === "pi") return { sessionId: r.sessionId, transcript: null };
    return { sessionId: r.sessionId, transcript: locateTranscript(entry.person.home, r.cwd, r.sessionId) };
  }

  /** The handle of the running session on the harness's conversation `sessionId`, for a call from inside it; never served. */
  handleOf(harness: string, sessionId: string): string | null {
    for (const { record } of this.entries.values()) {
      if (record.harness === harness && record.sessionId === sessionId) return `${SDK_HANDLE}${record.id}`;
    }
    return null;
  }

  /** A session on record whose claude runs, which this office has not joined yet: a restart takes them one after another. */
  pickingUp(session: SessionInput): boolean {
    if (Date.now() >= this.pickingUpUntil) return false;
    for (const r of this.reattaching.values()) {
      if (session.paneId === `${SDK_HANDLE}${r.id}` || (!!session.sessionId && r.harness === session.harness && r.sessionId === session.sessionId)) return true;
    }
    return false;
  }

  /** The running session on a conversation as an inbox task shows it (inbox.ts PresenceSource): by its handle, never its raw id. */
  forSession(harness: Harness, sessionId: string): Presence | null {
    const handle = this.handleOf(harness, sessionId);
    const a = handle ? this.live().find((s) => s.paneId === handle) : undefined;
    return a ? { source: "sdk", paneId: a.paneId, status: a.status, name: a.name, title: a.title, seenAt: new Date().toISOString() } : null;
  }

  /**
   * The conversation a call by this handle comes from (the office's tool server in the session sends nothing else), for the
   * inbox to bind its cards to: the one the session's own shell reports, so both reach one task. Read from the session's
   * record, so a card sent while a restarted office is still reattaching to the session is bound all the same. A session with
   * nothing to bind to is refused, saying why: nothing is kept for later.
   */
  resolvePane(handle: string): { harness: Harness; sessionId: string; cwd: string | null } {
    const r = this.sessions.get(recordId(handle));
    if (!r) throw new InboxError(409, `the office runs no session ${handle}`);
    if (r.state === "ended") throw new InboxError(409, `session ${handle} has ended in the office, so nothing can be sent from it`);
    if (!r.sessionId) {
      const who = HARNESS_INFO[r.harness].label;
      throw new InboxError(409, `session ${handle} is still starting: ${who} has not named its conversation yet, so there is nothing to bind this to. Nothing was sent; send it again in a moment`, "session_unnamed");
    }
    return { harness: r.harness, sessionId: r.sessionId, cwd: r.cwd };
  }

  /**
   * The handle a conversation is served under once the office has run it, still or not: its raw id never is. The records are
   * read once for all that one answer names.
   */
  servedHandles(): (session: { harness: string; sessionId: string }) => string | null {
    const holders = this.sessions.holders();
    return (session) => {
      const id = holders.get(`${session.harness}\0${session.sessionId}`);
      return id ? `${SDK_HANDLE}${id}` : null;
    };
  }

  /**
   * Whether nothing of a session the office no longer runs is left: its keeper and its claude have exited. Waits for them a
   * while, then ends them by their record (never a pid it cannot verify). False: something still runs.
   */
  async released(handle: string): Promise<boolean> {
    const id = recordId(handle);
    if (this.entries.has(id)) return false;
    const { releaseMs = 5_000, pollMs = 100 } = this.options.release ?? {};
    const wait = async () => {
      for (const end = Date.now() + releaseMs; ; await new Promise((r) => setTimeout(r, pollMs))) {
        if (this.sessions.quiet(id)) return true;
        if (Date.now() > end) return false;
      }
    };
    if (await wait()) return true;
    const ended = this.sessions.endByRecord(id);
    for (const line of [...ended.signalled, ...ended.refused]) this.log(`sdk: releasing ${line}`);
    return wait();
  }

  /**
   * Ends what still runs of the office's own sessions in `folder` that it no longer runs: a record not ended whose keeper or
   * claude still runs there (one cut when a reattach failed, say), as a finished worktree must. Each is ended by its record
   * as recovery ends one (keeper.json: its pid, start time and folder verified; a pid that cannot be verified is never
   * signalled), waited for, and its record ended (`why`); one with nothing left running is only ended. A session the office
   * runs is `closePane`'s, and one still starting is left. Returns those ended, and those still running.
   */
  async releaseIn(folder: string, why: string): Promise<{ released: LeftoverSession[]; left: LeftoverSession[] }> {
    const out: { released: LeftoverSession[]; left: LeftoverSession[] } = { released: [], left: [] };
    const { leftoverMs = 15_000, pollMs = 100 } = this.options.release ?? {};
    for (const r of this.sessions.live()) {
      if (this.entries.has(r.id) || r.state === "starting" || !(r.cwd === folder || r.cwd.startsWith(`${folder}/`))) continue;
      const which: LeftoverSession = { handle: `${SDK_HANDLE}${r.id}`, agentId: r.agentId, name: r.name };
      if (this.sessions.quiet(r.id)) {
        this.sessions.ended(r.id, why);
        continue;
      }
      const ended = this.sessions.endByRecord(r.id);
      for (const line of [...ended.signalled, ...ended.refused]) this.log(`sdk: releasing ${line}`);
      let quiet = false;
      for (const end = Date.now() + leftoverMs; !(quiet = this.sessions.quiet(r.id)) && Date.now() < end; await new Promise((done) => setTimeout(done, pollMs)));
      if (quiet) {
        this.sessions.ended(r.id, why);
        out.released.push(which);
      } else out.left.push(which);
    }
    if (out.released.length) this.onChange();
    return out;
  }

  ownProcesses(folder: string): number[] {
    return this.sessions.processesIn(folder);
  }

  /** Whose each of `programs` is, by a look taken now; one that is over is left out. Throws `processes_unknown` when the Mac did not say. */
  async programsOf(programs: Program[]): Promise<KnownProgram[]> {
    const traced = await (this.options.programs?.trace(programs) ?? traceNone(programs));
    return traced.map((p) => ({ ...p, owner: p.session ? this.programOwner(p.session) : null }));
  }

  private programOwner(id: string): ProgramOwner | null {
    const r = this.sessions.get(id);
    if (!r) return null;
    const later = r.agentId ? this.sessions.live().filter((s) => s.agentId === r.agentId && s.id !== id) : [];
    const now = [r, ...later].find((s) => this.entries.has(s.id) || this.reattaching.has(s.id) || (s.state !== "ended" && !this.sessions.quiet(s.id)));
    const { id: which, cwd } = now ?? r;
    return { handle: `${SDK_HANDLE}${which}`, agentId: r.agentId, name: r.name, cwd, runs: !!now };
  }

  /** The agent a running session is, once the office knows it: kept on its record, which a crew member's start writes before its agent exists. */
  knownAs(handle: string, agentId: string): void {
    const entry = this.entries.get(recordId(handle));
    if (!entry || entry.record.agentId) return;
    this.sessions.agentKnown(entry.record.id, agentId);
    entry.record = { ...entry.record, agentId };
  }

  /** The cut sessions nothing has started again, newest first. */
  cutSessions(): CutSession[] {
    return this.sessions.live().filter((r) => r.state === "cut" && !this.entries.has(r.id)).reverse()
      .map((r) => ({ handle: `${SDK_HANDLE}${r.id}`, name: r.name, agentId: r.agentId, cwd: r.cwd, worktree: r.worktree }));
  }

  cutRecord(handle: string): SdkSessionRecord | null {
    const record = this.sessions.get(recordId(handle));
    return record?.state === "cut" && !this.entries.has(record.id) ? record : null;
  }

  record(handle: string): SdkSessionRecord | null {
    return this.sessions.get(recordId(handle));
  }

  /**
   * What a restart of a running session needs before it ends: that one could start in its folder now (its harness is there,
   * its project's hooks can be read; throws why not), what it still runs in the background, and what it was
   * started on. The work is null when that is not known: the Mac did not say, or its claude, joined after an office restart,
   * has not listed it yet.
   */
  async beforeAgain(handle: string): Promise<{ work: string[] | null; on: StartedOn }> {
    const entry = this.entries.get(recordId(handle));
    if (!entry) throw new AgentStartingError(`${handle} is not running`);
    const { record } = entry;
    await this.runtime.person(record.cwd, record.harness, "start");
    readHookSet(record.cwd);
    const instructions = await this.given.rulesOf(handle);
    const pid = this.sessions.get(record.id)?.harnessPid;
    const table = pid ? await promisify(execFile)("ps", ["-axo", "pid=,ppid=,command="], { timeout: limit(5000), maxBuffer: 16_000_000 }).then((r) => r.stdout, () => "") : "";
    const work = pid && table && entry.background ? [...new Set([...entry.background, ...backgroundWork(table, pid)])] : null;
    return { work, on: { instructions, hooks: record.hooks } };
  }

  /** The session `open` made is to start on what an earlier one had, not on what its folder has now. */
  startOn(handle: string, on: StartedOn): void {
    this.startsOn.set(recordId(handle), on);
  }

  /** Ends a cut session's record; what may still run of it (a failed reattach leaves its keeper) is ended first, by its record. */
  async endCut(handle: string, why: string): Promise<boolean> {
    const id = recordId(handle);
    if (this.sessions.get(id)?.state !== "cut" || !(await this.released(handle))) return false;
    this.sessions.ended(id, why);
    return true;
  }

  endedAsCut(handle: string, why: string): boolean {
    const record = this.sessions.get(recordId(handle));
    if (record?.state !== "ended" || !record.sessionId || this.entries.has(record.id)) return false;
    if (this.sessions.onConversation(record.harness, record.sessionId).some((r) => r.state !== "ended")) return false;
    this.sessions.leftCut(record.id, why, record);
    return true;
  }

  /** A start of a cut session failed: its new record is the cut one, for its lead to bring back. */
  leftCut(handle: string, why: string, was: SdkSessionRecord): void {
    this.sessions.leftCut(recordId(handle), why, was);
  }

  /**
   * Why a cut session must not start again, by what the office itself keeps, or null: something of its conversation still
   * runs, its transcript was written after everything the office ran on it had ended (another claude carried it on), a later
   * session is the one its agent left, or another agent's later session has its worktree. Read just before it is opened.
   */
  async heldBack(record: SdkSessionRecord): Promise<string | null> {
    const same = this.sessions.onConversation(record.harness, record.sessionId!);
    if (same.some((r) => this.entries.has(r.id) || r.state === "starting" || !this.sessions.quiet(r.id))) return "its conversation still runs in the office";
    const ran = Math.max(...same.map((r) => this.sessions.lastRan(r.id) ?? 0));
    const path = record.harness === "pi" ? record.sessionId : locateTranscript((await this.runtime.person(record.cwd)).home, record.cwd, record.sessionId!);
    const written = path ? (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) : 0;
    if (ran && written > ran + CARRIED_ON_MS) return "its conversation went on somewhere else after it was cut";
    if (record.agentId && this.sessions.lastFor(record.agentId)?.id !== record.id) return "it ran another session after this one";
    const after = record.worktree ? this.sessions.live().find((r) => r.id !== record.id && r.agentId !== record.agentId && r.createdAt > record.createdAt && within(r.cwd, record.worktree!)) : undefined;
    return after ? `${after.name ?? "another member"} was started in its worktree after it` : null;
  }

  /** Starts the session `open` made. Anything that fails before the harness has answered (claude's initialize, Pi's state) is an AgentStartingError. */
  async startAgent(handle: string, name: string, harness: Harness, args: string[]): Promise<void> {
    const id = recordId(handle);
    const record = this.sessions.get(id);
    if (!record || record.state !== "starting" || this.entries.has(id)) throw new Error(`${handle} is not a session waiting to start`);
    if (harness !== record.harness) throw new Error(`${handle} was opened for ${record.harness}, not ${harness}`);
    let start: SdkStart | PiStart;
    try {
      start = record.harness === "pi" ? piStart(args) : sdkStart(args);
      this.sessions.started(id, { name, model: start.model, effort: start.effort });
    } catch (err) {
      this.sessions.ended(id, errorText(err));
      throw err;
    }
    await this.run(this.sessions.get(id)!, "start", start).finally(() => this.startsOn.delete(id));
  }

  /**
   * Ends the session safely (its running calls finish, then claude exits) and closes its record. Resolves once its keeper
   * and claude are gone (`released`), so a folder can be removed after it, or its conversation resumed elsewhere.
   */
  async closePane(handle: string): Promise<void> {
    const id = recordId(handle);
    const entry = this.entries.get(id);
    this.resumeOnly.delete(id);
    if (!entry) {
      if (this.sessions.get(id)?.state === "starting") this.sessions.ended(id, "closed before it started");
      return;
    }
    this.sessions.ending(id);
    await entry.driver.end();
    this.sessions.ended(id);
    this.entries.delete(id);
    this.onChange();
    if (!(await this.released(handle))) this.log(`sdk: session ${id} was ended, and its keeper or claude still runs`);
  }

  async rename(handle: string, name: string): Promise<void> {
    const entry = this.entries.get(recordId(handle));
    if (!entry) throw new Error(`${handle} is not running`);
    this.sessions.rename(entry.record.id, name);
    entry.record = { ...entry.record, name };
    this.onChange();
  }

  /** Every session that runs is the office's own: read and stopped here. */
  inOffice(handle: string): boolean {
    return this.entries.has(recordId(handle));
  }

  /** The most recent part of the session's conversation, from claude's own transcript or Pi's session file. */
  conversation(handle: string): { entries: ConversationEntry[]; earlier: boolean } {
    const entry = this.entries.get(recordId(handle));
    if (!entry) throw new InboxError(409, `${handle} is not running`);
    const sessionId = entry.record.sessionId;
    if (entry.record.harness === "pi") return readPiConversation(sessionId);
    return readConversation(sessionId ? locateTranscript(entry.person.home, entry.record.cwd, sessionId) : null);
  }

  /**
   * A Claude session's effort as the office holds it, while it runs: the record's level (the start's `--effort`, then each
   * change) and the levels the crew guide offers. A Pi session's is its office extension's to report, as in a terminal.
   */
  effort(handle: string): { current: string | null; levels: string[] } | null {
    const entry = this.entries.get(recordId(handle));
    if (!entry || !(entry.driver instanceof ClaudeDriver) || !statusOf(entry.driver.state)) return null;
    const effort = this.sessions.get(entry.record.id)?.effort ?? null;
    return { current: effort && EFFORTS.has(effort) ? effort : null, levels: [...EFFORTS] };
  }

  /**
   * From claude's next model request on (its flag settings: this session only, none of the person's own defaults), and
   * kept on the record, so its resume and a restart at login start at it. Rejects, changing nothing, when claude refuses.
   */
  async setEffort(handle: string, level: string): Promise<void> {
    const entry = this.entries.get(recordId(handle));
    if (!entry || !(entry.driver instanceof ClaudeDriver)) throw new InboxError(409, `${handle} has no effort the office changes`);
    if (!EFFORTS.has(level)) throw new InboxError(400, `a Claude session cannot run at effort ${level}`);
    if (!(await entry.driver.setEffort(level as EffortLevel))) throw new Error(`Claude did not take effort ${level}`);
    this.sessions.setEffort(entry.record.id, level);
  }

  /**
   * The model a Claude session the office runs is on: `current` as its record names it, an alias maybe (null: claude's own
   * default), and `runs`, the id claude says it runs (null until it does). Null for any other session.
   */
  model(handle: string): { current: string | null; runs: string | null } | null {
    const entry = this.entries.get(recordId(handle));
    if (!entry || !(entry.driver instanceof ClaudeDriver) || !statusOf(entry.driver.state)) return null;
    return { current: this.sessions.get(entry.record.id)?.model ?? null, runs: entry.running?.id ?? null };
  }

  /** What a session runs before its first reply here: one that ran while the office was away reads its transcript once. */
  private runningModel(record: SdkSessionRecord, how: "start" | "attach", person: Person): RunningModel | null {
    if (record.harness !== "claude") return null;
    const transcript = how === "attach" && record.sessionId ? locateTranscript(person.home, record.cwd, record.sessionId) : null;
    return new RunningModel(record.model, transcript ? (claudeTranscriptModel(transcript)?.id ?? null) : null);
  }

  /**
   * From claude's next model request on, a running turn's included, and kept on the record, so a reattach reads it and a
   * resume and a restart at login start on it. Rejects, changing nothing, when claude refuses. A claude that has not answered
   * within the bound rejects too; should it still take the model later, the record then says so.
   *
   * A session above the new model's highest effort is brought down to it first, so no request of the new model runs above
   * it, and back up when claude refuses the model. Going back to another model later leaves it at the lower level.
   */
  async setModel(handle: string, model: string): Promise<void> {
    const entry = this.entries.get(recordId(handle));
    if (!entry || !(entry.driver instanceof ClaudeDriver)) throw new InboxError(409, `${handle} has no model the office changes`);
    const driver = entry.driver;
    const before = this.sessions.get(entry.record.id)?.effort ?? null;
    const { effort, said } = carriedEffort(model, before);
    const lower = async () => {
      if (said && !(await driver.setEffort(effort as EffortLevel))) throw new InboxError(409, `Claude did not take effort ${effort}, the most ${model} may run at, so its model was not changed`);
    };
    const change = () => driver.setModel(model).then(async (done) => {
      if (!done) throw new InboxError(409, `${handle} is not running`);
      if (said) this.sessions.setEffort(entry.record.id, effort!);
      this.sessions.setModel(entry.record.id, model);
      entry.running?.changed(model);
      this.onChange();
    }, async (err: unknown) => {
      if (said) await driver.setEffort(before as EffortLevel);
      throw new InboxError(409, `Claude did not take the model ${model}: ${errorText(err)}`, "model_refused");
    });
    const taken = said ? lower().then(change) : change();
    const { modelMs = 30_000 } = this.options;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_done, fail) => {
      timer = setTimeout(() => fail(new InboxError(504, `Claude has not answered whether it takes the model ${model}; it may still take it`, "model_unanswered")), modelMs);
    });
    try { await Promise.race([taken, late]); } finally { clearTimeout(timer); }
  }

  /**
   * Brings a running Claude session down to its model's highest effort when it is above: one started before the rule that
   * the office reattaches, or one whose model claude only named once it ran (none given, or claude's `default`).
   */
  private holdEffort(entry: Entry): void {
    this.lowerEffort(entry).catch((err: unknown) => this.log(`sdk: session ${entry.record.id}: its effort could not be looked at: ${errorText(err)}`));
  }

  private async lowerEffort(entry: Entry): Promise<void> {
    const record = this.sessions.get(entry.record.id);
    if (!record || !(entry.driver instanceof ClaudeDriver)) return;
    const { effort, said } = carriedEffort(entry.running?.id ?? record.model, record.effort);
    if (!said) return;
    if (!(await entry.driver.setEffort(effort as EffortLevel))) return this.log(`sdk: session ${record.id} is above its model's highest effort, and claude did not take ${effort}`);
    // Two looks at once bring it down once.
    if (this.sessions.get(record.id)?.effort !== record.effort) return;
    this.sessions.setEffort(record.id, effort!);
    this.options.lowered?.(`${SDK_HANDLE}${record.id}`, said);
    this.onChange();
  }

  /** The model claude says it runs was another than the one shown. */
  private modelLearnt(entry: Entry): void {
    this.onChange();
    this.holdEffort(entry);
  }

  /** What a session's own integration reported its effort to be (Pi's office extension): kept for its next start. */
  keepEffort(handle: string, level: string): void {
    const entry = this.entries.get(recordId(handle));
    const r = entry ? this.sessions.get(entry.record.id) : null;
    if (r && r.effort !== level && (r.harness === "pi" ? PI_LEVELS : EFFORTS).has(level)) this.sessions.setEffort(r.id, level);
  }

  /** Stops the running turn (Stop), and withdraws what it asked; the session stays, idle. */
  async interrupt(handle: string): Promise<void> {
    const entry = this.entries.get(recordId(handle));
    if (!entry) throw new InboxError(409, `${handle} is not running`);
    entry.interrupted = true;
    if (this.standing(entry)) this.usageStop(handle, { held: true });
    await entry.driver.interrupt();
  }

  /**
   * On office start: reattach every session whose keeper still runs; the others are cut or ended by their records. Returns
   * the ones found cut, with what each was doing, for an office started at login to resume (login-resume.ts).
   */
  start(): Promise<CutAway[]> {
    const joined = this.join();
    this.joining = joined.catch(() => {});
    return joined;
  }

  /** Resolves once every session a start found running is joined, or could not be. */
  async joined(): Promise<void> {
    await this.joining;
  }

  private async join(): Promise<CutAway[]> {
    const found = this.sessions.recover();
    for (const line of [...found.signalled, ...found.refused]) this.log(`sdk: ${line}`);
    for (const record of [...found.cut, ...found.ended]) this.options.permissions?.sessionGone(record.id, "the session stopped while the office was away");
    for (const record of found.running) this.reattaching.set(record.id, record);
    this.options.programs?.start();
    this.pickingUpUntil = Date.now() + (this.options.pickingUpMs ?? PICKING_UP_MS);
    for (const record of found.running) {
      await this.run(record, "attach", null).finally(() => this.reattaching.delete(record.id)).catch((err: unknown) => {
        this.sessions.setState(record.id, "cut", `could not reattach: ${errorText(err)}`);
        this.options.permissions?.sessionGone(record.id, "the session could not be reattached");
        this.log(`sdk: session ${record.id} could not be reattached: ${errorText(err)}`);
      });
    }
    return found.away;
  }

  /** The office goes: every session stays with its keeper, for the next office to reattach. */
  stop(): void {
    this.halted = true;
    this.options.programs?.stop();
    for (const letter of this.steered.values()) letter.heard();
    for (const entry of this.entries.values()) {
      entry.connection.detach();
      entry.markGone();
    }
    this.entries.clear();
  }

  private async run(record: SdkSessionRecord, how: "start" | "attach", start: SdkStart | PiStart | null): Promise<void> {
    let connection: Connection | null = null;
    let driver: SessionDriver | null = null;
    try {
      // A lead runs in its seat (seats.ts: its prompt parts, tools and policy), never as crew, which is wider; only on
      // talk v2, since its office tools are its only way to talk (its shell runs no inbox command). A reattach joins the
      // claude that runs, which a start on v2 made.
      if (how === "start" && record.seat === "lead" && !(record.harness === "claude" && (start as SdkStart | null)?.tools)) {
        throw new SeatUnsupportedError("lead", "a lead runs in the office only on talk v2, with the office's tools");
      }
      const person = await this.runtime.person(record.cwd, record.harness, how);
      // A harness resumes only what it has recorded: a conversation it has goes on; a new one starts; one the session was
      // opened to resume that it has no record of is refused, before anything is spawned. A reattach joins the one that runs.
      const resume = how === "start" && !!record.sessionId
        && (record.harness === "pi" ? existsSync(record.sessionId) : canResume(person.home, record.cwd, record.sessionId));
      if (how === "start" && !resume && this.resumeOnly.has(record.id)) {
        throw new AgentStartingError(`${record.harness} has no record of the conversation to resume in ${record.cwd}, so nothing was started`);
      }
      // Before anything is spawned: a start reads its project's committed hooks again and keeps them; a reattach runs the set
      // it started with.
      const hooks = this.hooks(record, how);
      connection = await this.runtime.connect(record, how, (through) => driver?.gap(through));
      let markGone!: () => void;
      const gone = new Promise<void>((resolve) => (markGone = resolve));
      const entry: Entry = { record, driver: null as unknown as SessionDriver, connection, person, hooks, running: this.runningModel(record, how, person), stop: how === "attach" ? record.usageStop : null, interrupted: false, turnAt: null, commands: false, ranCommands: false, background: how === "start" ? [] : null, ranOn: false, receipts: new Map(), gone, markGone };
      const made = { record, how, person, connection, resume, hooks, onEvent: (event: DriverEvent) => this.take(entry, event) };
      driver = record.harness === "pi" ? this.piDriver(made, start as PiStart | null) : this.claudeDriver(made, start as SdkStart | null);
      entry.driver = driver;
      await driver.open();
      this.resumeOnly.delete(record.id);
      connection.started?.();
      this.entries.set(record.id, entry);
      // The driver of a reattach knows nothing of a stop before it, unless claude's last lines are read again: the record does.
      const stands = driver.state === "idle" && !!entry.stop && record.state === "error" && !entry.ranOn;
      if (!stands) this.noteLimit(entry, driver.state);
      this.sessions.setState(record.id, stands ? "error" : toRecordState(driver.state), stands ? record.error : driver.why);
      this.holdEffort(entry);
      this.onChange();
    } catch (err) {
      connection?.detach();
      const why = errorText(err);
      this.resumeOnly.delete(record.id);
      if (err instanceof SeatUnsupportedError) {
        if (how === "start") this.sessions.ended(record.id, why);
        throw err;
      }
      if (how === "start") {
        this.sessions.ended(record.id, why);
        // Nothing of a failed start stays: its keeper was told to end the harness; one that lingers is ended by its record.
        void this.released(`${SDK_HANDLE}${record.id}`).then((gone) => gone || this.log(`sdk: session ${record.id} did not start, and its keeper or harness still runs`));
      }
      throw err instanceof AgentStartingError ? err : new AgentStartingError(why);
    }
  }

  /**
   * The project hooks a session runs (project-hooks.ts): on a start, those committed at its main checkout's HEAD, kept and
   * recorded; on a reattach, the set recorded, read back from its kept copy (or why it cannot run, which refuses every call).
   * A start whose project's hooks cannot be read is refused, before anything is spawned.
   */
  private hooks(record: SdkSessionRecord, how: "start" | "attach"): Hooks | null {
    const root = this.sessions.hooksFolder();
    if (how === "start") {
      const before = this.startsOn.get(record.id);
      let read: ReturnType<typeof readHookSet> = null;
      if (!before) {
        try { read = readHookSet(record.cwd); } catch (err) { throw new AgentStartingError(`the project's hooks could not be read, so nothing was started: ${errorText(err)}`); }
      }
      record.hooks = before ? before.hooks : read ? keepHookSet(root, read) : null;
      this.sessions.hooksRun(record.id, record.hooks);
    }
    if (!record.hooks) return null;
    const loaded = keptHookSet(root, record.hooks);
    return { ref: record.hooks, loaded, folder: join(root, record.hooks.fingerprint), runs: "error" in loaded || runsAny(loaded.set) };
  }

  /** What Settings shows of the project hooks each live session runs. */
  hookSets(): SessionHookSet[] {
    const out: SessionHookSet[] = [];
    for (const { record, hooks } of this.entries.values()) {
      if (!hooks) continue;
      const guard = pipelineGuard(record.cwd);
      out.push({ agent: record.name ?? record.agentId ?? record.id, harness: record.harness, ...shownSet(hooks.ref, hooks.loaded, !!(record.harness === "pi" ? guard.pi : guard.claude)) });
    }
    return out;
  }

  /** A Claude session's driver: its seat's shape, the person's rules and the project's instructions, the office's tools on v2. */
  private claudeDriver(made: Made, start: SdkStart | null): ClaudeDriver {
    const { record, how, person, connection, resume } = made;
    // A reattach joins the claude that runs, with the tool server it started with; a start gives its own.
    const tools = start?.tools ?? null;
    const seat = { cwd: record.cwd, append: start?.append ?? "", officeTools: tools?.allowed ?? [] };
    // This office's address, so its own commands in the session (and the guard's gate) reach the office that runs it.
    const env = { BASH_MAX_TIMEOUT_MS: LONGEST_COMMAND_MS, ...(how === "start" ? this.sessionEnv(record.cwd) : {}), ...person.env, INBOX_URL: serviceUrl(), [SESSION_MARK]: record.id };
    const guard = pipelineGuard(record.cwd).claude;
    // The project's skills, and for crew its subagents: a lead's one subagent is the office's own.
    const skills = this.projectPlugin(record, how);
    // Read as its claude starts, new or resumed: one that runs keeps what it was started with.
    const attribution = how === "start" ? committedAttribution(record.cwd) : null;
    // On a reattach a lead's shape is made again, so claude registers its policy hook with this office.
    const shape = record.seat === "lead" ? this.leadSeat(record, how, { ...seat, skills: !!skills }) : crewShape(seat);
    const before = this.startsOn.get(record.id)?.instructions;
    const instructions = before === undefined ? projectInstructions(record.cwd) : before;
    if (how === "start") {
      const prompt = shape.systemPrompt;
      this.keepGiven(record, instructions, "parts" in prompt ? prompt.parts.filter((part) => part !== DYNAMIC_BOUNDARY).join("\n\n") : prompt.append, stagedNames(skills));
    }
    const spec: ClaudeSessionSpec = {
      shape,
      cwd: record.cwd,
      executable: person.executable,
      env,
      rules: person.rules,
      instructions,
      ...(attribution ? { attribution } : {}),
      session: resume ? { resume: record.sessionId! } : { id: record.sessionId ?? randomUUID() },
      ...(record.model ? { model: record.model } : {}),
      ...(record.effort && EFFORTS.has(record.effort) ? { effort: record.effort as EffortLevel } : {}),
      ...(tools ? { mcpServers: { [OFFICE_SERVER]: boundServer(tools.server, `${SDK_HANDLE}${record.id}`) } } : {}),
      ...(connection.spawn ? { spawn: connection.spawn } : {}),
      // Registered again on a reattach, as the lead's policy is: claude asks the office that serves it now.
      ...(guard ? { guard: claudeGuard(guard, env) } : {}),
      // The project's own hooks, from the set the session runs: registered again on a reattach, as the guard is.
      ...(made.hooks?.runs ? { projectHooks: claudeProjectHooks("error" in made.hooks.loaded ? made.hooks.loaded : made.hooks.loaded.runs, env, record.cwd, (line) => this.log(`${SDK_HANDLE}${record.id}: ${line}`)) } : {}),
      // Its gate is registered again on a reattach, as the guard is; the plugin is what the running claude loaded.
      ...(skills ? { projectSkills: { plugin: skills, gate: projectSkillGate(skills, record.seat === "lead" ? "lead" : "crew") } } : {}),
    };
    return new ClaudeDriver(spec, made.onEvent, {
      query: this.runtime.query,
      reattach: how === "attach",
      answers: this.answers<PermissionResult>(record.id),
      handled: connection.handled ? (uuid) => connection.handled!(uuid) : undefined,
      ...this.options.driver,
    });
  }

  /**
   * A lead's shape. Its claude keeps the allowed commands it was started with, so a start keeps them in the session's folder
   * and a reattach decides by those the project still lists: the policy never passes a command claude itself then refuses,
   * and a command the project removed is refused. When they cannot be read, a reattach goes by what the project lists now;
   * not being able to keep them never costs a start.
   */
  private leadSeat(record: SdkSessionRecord, how: "start" | "attach", given: SeatInput): SessionShape {
    const folder = this.sessions.folder(record.id);
    // Asked at each call, by the record as it is then: a lead moved to another team writes in that team's folder.
    const notes = (make = false) => this.options.notes?.(this.sessions.get(record.id) ?? record, make) ?? null;
    const seat = { ...given, notes: () => notes() };
    if (how === "start") {
      try { notes(true); } catch (err) { this.log(`${SDK_HANDLE}${record.id}: its team's notes folder was not made: ${errorText(err)}`); }
    }
    const now = commandsAt(record.cwd);
    const commands = now();
    if (how === "attach") {
      const kept = keptCommands(folder);
      return leadShape(seat, kept?.filter((c) => commands.includes(c)) ?? commands, now, keptLacks(kept));
    }
    try {
      keepCommands(folder, commands);
    } catch (err) {
      this.log(`${SDK_HANDLE}${record.id}: the commands its seat started with were not kept: ${errorText(err)}`);
    }
    return leadShape(seat, commands, now);
  }

  /**
   * The local plugin of the project's skills and subagents a Claude session runs with (`project-skills.ts`): staged afresh
   * in the session's folder at a start, so it lists what the checkout has now; at a reattach, the one the running claude
   * loaded. A stage that fails costs the session those skills, never its start.
   */
  private projectPlugin(record: SdkSessionRecord, how: "start" | "attach"): string | null {
    const dir = join(this.sessions.folder(record.id), "project-plugin");
    if (how === "attach") return existsSync(dir) ? dir : null;
    try {
      return stageProjectPlugin(this.checkedSkills(record), dir);
    } catch (err) {
      this.log(`${SDK_HANDLE}${record.id}: the project's skills were not staged: ${(err as Error).message}`);
      return null;
    }
  }

  /** Writes down what a session is given as it starts; not being able to never costs a start. */
  private keepGiven(record: SdkSessionRecord, instructions: ProjectInstructions | null, brief: string, names: { skills: string[]; helpers: string[] }): void {
    try {
      keepGiven(this.sessions.folder(record.id), { cwd: record.cwd, instructions, brief, ...names });
    } catch (err) {
      this.log(`${SDK_HANDLE}${record.id}: what it was given was not kept: ${errorText(err)}`);
    }
  }

  /** The checkout's skills and subagents a session is handed, what is not handed to it said in the log. */
  private checkedSkills(record: SdkSessionRecord) {
    const found = projectSkills(record.cwd, record.seat === "lead" ? "lead" : "crew");
    for (const r of found.refused) this.log(`${SDK_HANDLE}${record.id}: the project's ${r.kind} ${r.name} is not handed to the session: ${r.why}`);
    return found;
  }

  /**
   * A Pi session's driver (pi-start.ts): only the office's extension and the project's pipeline guard, its session file in
   * the office's data folder, the start's checked flags, and this office's address, so the extension reaches the office
   * that runs it.
   */
  private piDriver(made: Made, start: PiStart | null): PiDriver {
    const { record, how, person, connection, resume } = made;
    const hooks = made.hooks?.runs ? made.hooks.folder : null;
    // A reattach starts nothing: the project's skills are read for a start only.
    const skills = how === "start" ? this.checkedSkills(record) : null;
    if (skills) {
      const args = start?.args ?? [];
      const brief = args.indexOf("--append-system-prompt");
      // Pi reads the folder's rules file itself as it starts, a moment from now.
      this.keepGiven(record, projectInstructions(record.cwd), brief < 0 ? "" : args[brief + 1] ?? "", { skills: skills.skills.map((s) => s.name), helpers: [] });
    }
    const spec: PiSessionSpec = {
      cwd: record.cwd,
      executable: person.executable,
      env: { ...(how === "start" ? this.sessionEnv(record.cwd) : {}), ...person.env, INBOX_URL: serviceUrl(), [SESSION_MARK]: record.id, ...(hooks ? { [PI_HOOK_SET_ENV]: hooks } : {}) },
      session: resume ? record.sessionId : null,
      args: [...piOfficeArgs(this.sessions.piFolder(), pipelineGuard(record.cwd).pi, !!hooks, skills ? piSkillArgs(skills) : []), ...(start?.args ?? [])],
      ...(connection.spawn ? { spawn: connection.spawn } : {}),
    };
    return new PiDriver(spec, made.onEvent, {
      reattach: how === "attach",
      answers: this.answers<boolean>(record.id),
      handled: connection.handled ? (key) => connection.handled!(key) : undefined,
      ...this.options.driver,
    });
  }

  /**
   * The founder's answer to a permission item, handed to the session that asked. Refused when it no longer waits: answered
   * already, withdrawn, or its session gone (then it is withdrawn, so it leaves Needs you).
   */
  answerPermission(id: string, input: { answer: PermissionAnswerGiven["answer"]; note?: string | null }): PermissionItem {
    const permissions = this.options.permissions;
    const found = permissions?.find(id);
    if (!permissions || !found) throw new InboxError(404, "no such permission request");
    const { item, session, requestId } = found;
    if (item.state !== "waiting") throw new InboxError(409, `this permission request was already ${item.state}`, "permission_settled");
    if (input.answer === "allow-session" && !item.forSession) throw new InboxError(400, "Allow for this session is not offered for this request: claude suggested no rule for it");
    const note = input.answer === "deny" ? input.note?.trim() || null : null;
    const entry = this.entries.get(session);
    if (!entry) {
      permissions.withdrawn(session, requestId, "the session is not running");
      throw new InboxError(409, "the session that asked is not running, so nothing waits on this any more", "permission_moot");
    }
    const taken = entry.driver.answer(requestId, input.answer === "deny" ? { allow: false, note: note ?? undefined } : { allow: true, forSession: input.answer === "allow-session" });
    if (taken === "refused") throw new InboxError(400, "Allow for this session is not offered for this request");
    if (taken === "unknown") {
      permissions.withdrawn(session, requestId, `${entry.record.harness} no longer asks this`);
      throw new InboxError(409, `${entry.record.harness} no longer asks this`, "permission_moot");
    }
    permissions.answered(id, { answer: input.answer, note });
    return permissions.get(id)!;
  }

  private take(entry: Entry, event: DriverEvent): void {
    if (event.type === "receipt") {
      entry.receipts.get(event.uuid)?.taken();
      this.heard(event.uuid, { taken: true });
      return;
    }
    if (event.type === "refused") {
      entry.receipts.get(event.uuid)?.refused({ why: event.why, later: event.later });
      this.heard(event.uuid, { taken: false, again: event.later, why: event.why });
      return;
    }
    // Asks come before the session is registered too: a reattach's redelivered requests arrive while it opens.
    if (event.type === "permission") {
      this.options.permissions?.asked(entry.record.id, entry.record.cwd, event.request);
      return;
    }
    if (event.type === "withdrawn") return this.options.permissions?.withdrawn(entry.record.id, event.requestId, event.why ?? "No longer needed: the turn was stopped");
    if (event.type === "commands") {
      entry.commands = event.running;
      entry.ranCommands ||= event.running;
      return this.watchPrograms(entry);
    }
    if (event.type === "note") return this.log(`sdk: session ${entry.record.id}: ${event.text}`);
    if (event.type === "gap") return this.log(`sdk: session ${entry.record.id}: lines through ${event.through} were dropped while no office read them`);
    if (event.type === "init") {
      if (entry.running?.begins(event.model)) this.modelLearnt(entry);
      return;
    }
    if (event.type === "message") {
      if (entry.running?.read(event.message as Parameters<RunningModel["read"]>[0])) this.modelLearnt(entry);
      if (event.message.type === "system" && event.message.subtype === "background_tasks_changed") {
        entry.background = event.message.tasks.filter((task) => !task.ambient).map((task) => task.description || task.task_type);
      }
      if (event.message.type === "rate_limit_event") {
        const reading = limitReading(event.message.rate_limit_info);
        if (reading) this.options.used?.(reading);
      }
      if (event.message.type === "assistant" && !event.message.error) {
        entry.ranOn = true;
        // Claude's own fill-in for a reply it never asked a model for shows nothing of the limit.
        if (event.message.message.model !== "<synthetic>") this.lifted(entry);
      }
      if (event.message.type === "assistant" || event.message.type === "user" || event.message.type === "result") this.onConversation();
      return;
    }
    if (event.type === "conversation") return this.onConversation();
    // Pi names its session file as it opens: the record keeps it, so the session's own calls (by that file) find it, and a
    // later start resumes it.
    if (event.type === "thread") {
      if (entry.record.harness === "pi" && event.path && event.path !== entry.record.sessionId) {
        this.sessions.named(entry.record.id, event.path);
        entry.record = { ...entry.record, sessionId: event.path };
      }
      return;
    }
    if (event.type !== "state") return;
    this.watchPrograms(entry);
    if (entry.ranCommands && event.state !== "working" && event.state !== "needs-you") {
      entry.ranCommands = false;
      this.options.programs?.turnEnded();
    }
    if (event.state === "cut" || event.state === "ended") {
      entry.markGone();
      this.options.permissions?.sessionGone(entry.record.id, event.state === "cut" ? "the session was cut" : "the session ended");
    }
    if (!this.entries.has(entry.record.id)) return;
    this.noteLimit(entry, event.state);
    if (event.state === "ended") {
      this.sessions.ended(entry.record.id, event.reason);
      this.entries.delete(entry.record.id);
      this.sessionEnd(entry).catch((err) => this.log(`${SDK_HANDLE}${entry.record.id}: the project's hooks at the session's end did not run: ${errorText(err)}`));
    } else this.sessions.setState(entry.record.id, toRecordState(event.state), event.reason);
    if (event.state === "cut") this.entries.delete(entry.record.id);
    this.onChange();
  }

  /** The office looks what a session starts while a command of its runs; one that waits for the person's answer runs none. */
  private watchPrograms(entry: Entry): void {
    this.options.programs?.running(entry.record.id, entry.commands && entry.driver?.state !== "needs-you");
  }

  /**
   * The project's hooks at the session's end, run by the office once it has ended (project-hooks.ts `sessionEndHooks`), on
   * Claude Code's wire with the session's own id: claude's transcript beside it, Pi's id from its session file. Not for a
   * cut session, which may yet be revived, as Claude Code runs none when it is killed. Nothing waits on them.
   */
  private async sessionEnd(entry: Entry): Promise<void> {
    const { record, hooks, person } = entry;
    if (!hooks || "error" in hooks.loaded) return;
    const runs = hooks.loaded.runs;
    if (!runs.hooks.some((hook) => hook.event === "SessionEnd")) return;
    const report = (line: string) => this.log(`${SDK_HANDLE}${record.id}: ${line}`);
    const pi = record.harness === "pi";
    const sessionId = pi ? piSessionId(record.sessionId) : record.sessionId;
    if (!sessionId) return report("the project's hooks at the session's end did not run: the session has no id");
    const transcriptPath = pi ? null : locateTranscript(person.home, record.cwd, sessionId);
    const env = { ...this.sessionEnv(record.cwd), ...person.env, INBOX_URL: serviceUrl() };
    await sessionEndHooks(runs, { sessionId, cwd: record.cwd, ...(transcriptPath ? { transcriptPath } : {}) }, env, report);
  }

  /** Whether the harness recorded the message (claude under its uuid, Pi with its mark): a receipt lost with a cut does not make a delivery fail. */
  private arrived(entry: Entry, uuid: string): boolean {
    const sessionId = entry.record.sessionId;
    if (!sessionId) return false;
    if (entry.record.harness === "pi") return piRecorded(sessionId, uuid);
    return recordedUuids(locateTranscript(entry.person.home, entry.record.cwd, sessionId), [uuid]).has(uuid);
  }

  private answers<T>(id: string): AnswerStore<T> {
    const kept = this.options.permissions?.answers<T>(id);
    if (kept) return kept;
    let memory = this.memory.get(id);
    if (!memory) this.memory.set(id, (memory = new Map()));
    return memory as Map<string, T>;
  }

  private log(line: string): void {
    this.options.log?.(line);
  }
}

/** What a driver is made from. */
/** What a delivery waits on: the harness taking it in, or refusing it. */
interface Receipt {
  taken: () => void;
  refused: (refusal: Refusal) => void;
}

interface Refusal {
  why: string;
  later: boolean;
}

interface Made {
  record: SdkSessionRecord;
  how: "start" | "attach";
  person: Person;
  connection: Connection;
  resume: boolean;
  hooks: Hooks | null;
  onEvent: (event: DriverEvent) => void;
}

/** The project hooks a session runs: the set recorded, as read back from its kept copy, and whether anything runs. */
interface Hooks {
  ref: HookSetRef;
  loaded: ReturnType<typeof keptHookSet>;
  folder: string;
  /** Some hook runs, or the kept set cannot run (which refuses every call). */
  runs: boolean;
}

/** Pi's session file as the office keeps it: an absolute path to its JSON lines. */
function isPiSessionFile(path: string): boolean {
  return isAbsolute(path) && path.endsWith(".jsonl") && !path.includes("\0");
}

function toRecordState(state: SdkState): Exclude<SdkState, "ended"> {
  return state === "ended" ? "cut" : state;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
