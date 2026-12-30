// The office's composition root: every service built with what it depends on, in one explicit order, plus
// the change bus their announcements go to, the coalesced reaction that follows a change, and the regular
// sweep as a list of named jobs. main.ts starts it; http.ts only routes and streams what the bus says.

import { existsSync } from "node:fs";
import { homedir, uptime } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { MIXED } from "../shared/crewtree.ts";
import { AgentSources, cardSessions } from "./agent-sources.ts";
import { AutoApprove } from "./autoapprove.ts";
import { CrewTreeStore } from "./crewtree.ts";
import { openDatabase } from "./db.ts";
import { LoweredEfforts } from "./effort.ts";
import { configureGit } from "./gitcache.ts";
import { Herdr } from "./herdr.ts";
import { Inbox } from "./inbox.ts";
import { LaneRouting, piPaused } from "./lanerouting.ts";
import { Nudges } from "./nudges.ts";
import { Leases } from "./leases.ts";
import { Machine } from "./machine.ts";
import { PageComments } from "./pagecomments.ts";
import { MarkerMilestones } from "./markers.ts";
import { StallWatch } from "./stallwatch.ts";
import { StandingLanes } from "./standing.ts";
import { startIntegrations, type StartupConfig } from "./startup-config.ts";
import { Switches, switchWiring } from "./switch.ts";
import { TeamNotes, ledNotes } from "./teamnotes.ts";
import { Usage, USAGE_ROOTS, type UsageRoots } from "./usage.ts";
import { World } from "./world.ts";
import { Desktops } from "./desktop.ts";
import { Transcripts, type KnownSession, type KnownSessions } from "./records/transcripts.ts";
import { RunRecords } from "./metrics/runs.ts";
import { MetricsReports } from "./metrics/report.ts";
import { PermissionItems } from "./sdk/permission-items.ts";
import { type SdkRuntime, SdkSource } from "./sdk/sdk-source.ts";
import { SdkSessions } from "./sdk/sessions.ts";
import { SessionPrograms } from "./programs.ts";
import { Moves } from "./sdk/move.ts";
import { Whereabouts, type WhereaboutsDeps } from "./whereabouts.ts";
import { conversationRuns, macStartedAt, restartMarks, runningClaudes } from "./sdk/restart-mark.ts";
import { LimitResume, resetsSoon } from "./sdk/limit-resume.ts";
import { CARRY_ON_ABOUT, leaveCut, resumeAtLogin, type StayedDown, stayedDownText } from "./sdk/login-resume.ts";
import { SdkPreview } from "./sdk/preview.ts";
import { anyWorking, Awake, type AwakeOptions, fullWakeNow, HELD_AWAKE_MS, LaunchAgent } from "./launchagent.ts";
import { ProjectServers } from "./projectserver.ts";
import { Release, type Gh } from "./release.ts";
import { FinishedRecords } from "./records/finished.ts";
import { MiniWindow } from "./mini-window/mini-window.ts";

/** Why something changed, as the services say it and the board's event stream carries it. */
export type ChangeReason =
  | "item" | "reply" | "task" | "project" | "auto-approve" // the inbox
  | "world" | "activity" // the office (activity: only what is drawn)
  | "presence" // herdr, and the office's own SDK sessions
  | "permission" // an SDK session's permission requests (Needs you)
  | "conversation" // an SDK session said or did something (its conversation view)
  | "mini-window" // the founder's own small window: its switch, or a click in it
  | "usage" | "machine" | "lanes" | "lease" | "page-comments";

/**
 * Reasons that change only what is drawn: no reaction follows them. "usage" is one: a new meter reading frees or
 * blocks no agent. The Pi pause it can bring is applied by the sweep's "lane routing" job, and the founder's usage
 * notice (the sweep's "usage" job) is followed by that same sweep's "office" job, which reacts.
 */
const DRAWN_ONLY: ReadonlySet<ChangeReason> = new Set(["activity", "usage", "machine", "lanes", "lease", "page-comments", "conversation", "mini-window"]);

/** Many subscribers to every change. A subscriber that throws is logged; the others are still told. */
export class ChangeBus {
  private subscribers = new Set<(reason: ChangeReason) => void>();
  private log: (line: string) => void;

  constructor(log: (line: string) => void = (line) => console.error(line)) {
    this.log = log;
  }

  /** Called with every change from now on, in subscription order; returns the unsubscribe. */
  subscribe(fn: (reason: ChangeReason) => void): () => void {
    this.subscribers.add(fn);
    return () => { this.subscribers.delete(fn); };
  }

  publish(reason: ChangeReason): void {
    for (const fn of [...this.subscribers]) {
      try { fn(reason); } catch (err) { this.log(`change ${reason}: ${(err as Error).message}`); }
    }
  }
}

/** The services whose announcements the bus carries; all but the inbox are optional (a test of the inbox alone). */
export interface Announcers {
  inbox: Inbox;
  herdr?: Pick<Herdr, "onChange"> | null;
  world?: World;
  machine?: Pick<Machine, "onChange">;
  usage?: Pick<Usage, "onChange">;
  standing?: Pick<StandingLanes, "onChange">;
  leases?: Pick<Leases, "onChange">;
  pageComments?: Pick<PageComments, "onChange" | "sync">;
}

/** A connected office: its bus, and `begin`, which settles what the office already sees. */
export interface Connection {
  bus: ChangeBus;
  /**
   * The office records once what it already sees, then reacts: reads never reconcile, so this comes before the
   * first request. It is called after `connect`, so a lead the first reconcile appoints is announced, and the
   * reaction tells them. createOffice calls it from `start()`: building the office starts nothing.
   */
  begin(): void;
}

/**
 * Points every service's announcement at a new bus. Nothing runs yet (Connection.begin).
 *
 * Reactions are scheduled, never run inside the change that asked for them: a reaction's own writes would
 * otherwise re-enter it. Changes within one event-loop turn share one reaction, and one runs at a time.
 */
export function connect(services: Announcers, log: (line: string) => void = (line) => console.error(line)): Connection {
  const bus = new ChangeBus(log);
  const { inbox, herdr, world, machine, usage, standing, leases, pageComments } = services;
  // Whatever is announced may be shown in the office (usage, a switch): its next snapshot builds afresh. First,
  // so every later subscriber (the event stream) reads it afresh.
  if (world) bus.subscribe(() => world.invalidate());
  let scheduled = false;
  const react = () => {
    if (scheduled) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false;
      void world?.react().catch((err: Error) => log(`office: ${err.message}`));
      // A delivery done or a lead back may move a page comment on.
      try { pageComments?.sync(); } catch (err) { log(`page comments: ${(err as Error).message}`); }
    });
  };
  // Whatever changes in the inbox, in herdr or in the office may free an agent for an instruction or block a team.
  bus.subscribe((reason) => { if (!DRAWN_ONLY.has(reason)) react(); });
  inbox.onChange = (reason) => bus.publish(reason as ChangeReason);
  if (world) world.onChange = (reason) => bus.publish(reason as ChangeReason);
  if (herdr) herdr.onChange = () => bus.publish("presence");
  if (machine) machine.onChange = () => bus.publish("machine");
  if (usage) usage.onChange = () => bus.publish("usage");
  if (standing) standing.onChange = () => bus.publish("lanes");
  if (leases) leases.onChange = () => bus.publish("lease");
  if (pageComments) pageComments.onChange = () => bus.publish("page-comments");
  return {
    bus,
    begin() {
      if (!world) return;
      world.reconcile();
      react();
    },
  };
}

/**
 * Once per database: switches it to incremental auto-vacuum, which takes one VACUUM. That VACUUM also gives back
 * the space migration 32 freed (the run copies in pipeline_requests). It cannot run inside a migration's transaction,
 * so it runs here, after the migrations and before any service reads the database; a database already incremental
 * costs one PRAGMA read. Nothing is removed: VACUUM rewrites the same rows into fewer pages.
 */
export function reclaimSpace(db: DatabaseSync, log: (line: string) => void = () => {}): void {
  if (Number(db.prepare("PRAGMA auto_vacuum").get()!.auto_vacuum) === 2) return;
  const started = performance.now();
  db.exec("PRAGMA auto_vacuum = INCREMENTAL; VACUUM;");
  log(`database: switched to incremental auto-vacuum in ${Math.round(performance.now() - started)} ms`);
}

/**
 * The sweep's daily database upkeep: `PRAGMA optimize` (refreshes the planner's statistics where they are stale) and
 * `PRAGMA incremental_vacuum` (gives back pages left free since). Run at the first sweep, then once a day.
 */
export function databaseUpkeep(db: DatabaseSync, clock: () => number = Date.now, everyMs = 24 * 60 * 60 * 1000): () => boolean {
  let last: number | null = null;
  return () => {
    const now = clock();
    if (last !== null && now - last < everyMs) return false;
    last = now;
    db.exec("PRAGMA optimize; PRAGMA incremental_vacuum;");
    return true;
  };
}

/** One job of the regular sweep. */
export interface SweepJob {
  name: string;
  run: () => unknown;
}

export interface SweepOutcome {
  name: string;
  ms: number;
  error: string | null;
}

/**
 * The regular sweep: named jobs run one after another, each inside its own error boundary and timed. A job that
 * throws (or rejects) is logged and the next still runs; one over its budget is logged with how long it took.
 * A sweep still running when the next is due is skipped, not stacked.
 */
export class Sweeps {
  readonly jobs: readonly SweepJob[];
  private budgetMs: number;
  private log: (line: string) => void;
  private clock: () => number;
  private running = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(jobs: SweepJob[], opts: { budgetMs?: number; log?: (line: string) => void; clock?: () => number } = {}) {
    const names = new Set<string>();
    for (const job of jobs) {
      if (names.has(job.name)) throw new Error(`sweep job ${job.name} is listed twice`);
      names.add(job.name);
    }
    this.jobs = jobs;
    this.budgetMs = opts.budgetMs ?? 1000;
    this.log = opts.log ?? ((line) => console.error(line));
    this.clock = opts.clock ?? (() => performance.now());
  }

  /** Runs every job once; null when a sweep was already running. */
  async run(): Promise<SweepOutcome[] | null> {
    if (this.running) {
      this.log("sweep: the last sweep is still running; this one is skipped");
      return null;
    }
    this.running = true;
    const outcomes: SweepOutcome[] = [];
    try {
      for (const job of this.jobs) {
        const started = this.clock();
        let error: string | null = null;
        try {
          await job.run();
        } catch (err) {
          error = (err as Error)?.message ?? String(err);
          this.log(`sweep ${job.name}: ${error}`);
        }
        const ms = this.clock() - started;
        if (ms > this.budgetMs) this.log(`sweep ${job.name}: took ${Math.round(ms)} ms (budget ${this.budgetMs} ms)`);
        outcomes.push({ name: job.name, ms, error });
      }
    } finally {
      this.running = false;
    }
    return outcomes;
  }

  start(everyMs: number): void {
    this.stop();
    this.timer = setInterval(() => void this.run(), everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export interface OfficeConfig {
  /** The data directory: the database, attachments, the crew tree, switches and settings live here. */
  dir: string;
  startup: StartupConfig;
  /** What the office's own sessions run on; defaults to the person's harness, each behind a keeper (sdk/sdk-source.ts). */
  sdkRuntime?: SdkRuntime;
  /** Which herdr; defaults to the one HERDR_BIN_PATH and HERDR_SOCKET_PATH name. It is only listened to with presence discovery on. */
  herdr?: { bin: string; socketPath: string };
  /** What the Mac says of its start and its claudes (whereabouts.ts), and whether it is fully awake and what keeps it so (launchagent.ts); a test gives its own. */
  mac?: Partial<Pick<WhereaboutsDeps, "bootedAt" | "claudes">> & { awake?: () => Promise<boolean | null>; lock?: AwakeOptions };
  /** Where the founder's Pi settings are read; defaults to Pi's own. */
  piStore?: string;
  /** The harnesses' session files usage reads; defaults to the founder's. */
  usageRoots?: UsageRoots;
  /** Blocks of the event loop over a second, with a CPU profile of each; off unless asked. */
  stallWatch?: boolean;
  /** Claude Code's projects folder, whose transcripts the office copies; defaults to the founder's (records/transcripts.ts). */
  claudeProjects?: string;
  /** The office's LaunchAgent (launchagent.ts), offered by the live office only: its port, and whether launchd started it. */
  launchAgent?: { port: number; startedByAgent: boolean };
  /** The office's own small window (mini-window/), offered by the live office; `offscreen` gives a scratch office on `port` an invisible one, for its test. */
  miniWindow?: { port: number; offscreen: boolean };
  /** What the Release button releases and how GitHub is asked (release.ts): the folder this code runs from and the real `gh`; a test gives its own. */
  release?: { codeRoot?: string; gh?: Gh };
  log?: (line: string) => void;
}

/** Every service of one office, built and wired but not started. */
export interface Office {
  dir: string;
  db: DatabaseSync;
  herdr: Herdr;
  /** The office's own SDK sessions (sdk/sdk-source.ts): none until a start chooses that backend. */
  sdk: SdkSource;
  /** What those sessions ask before a tool call, as Needs-you items (sdk/permission-items.ts). */
  permissions: PermissionItems;
  /** Claude sessions in the office, the founder's preview switch in Settings (sdk/preview.ts): off by default. */
  sdkPreview: SdkPreview;
  /** Moving an agent's session between its terminal and the office (sdk/move.ts). */
  moves: Moves;
  /** The office's LaunchAgent, the founder's to install from Settings (launchagent.ts); absent when not configured. */
  launchAgent: LaunchAgent | undefined;
  /** The projects' own servers, the founder's to install from Settings (projectserver.ts); offered where the LaunchAgent is. */
  projectServers: ProjectServers | undefined;
  inbox: Inbox;
  autoApprove: AutoApprove;
  world: World;
  usage: Usage;
  standing: StandingLanes;
  switches: Switches;
  laneRouting: LaneRouting;
  leases: Leases;
  machine: Machine | undefined;
  pageComments: PageComments;
  /** The Release button for the office's own code (release.ts). */
  release: Release;
  /** The founder's own small window on the Mac (mini-window/): off until they turn it on. */
  miniWindow: MiniWindow;
  /** Milestones that present page comments, settled once the founder has verified every one (markers.ts). */
  markers: MarkerMilestones;
  /** The office's own byte copies of session transcripts (records/transcripts.ts). */
  transcripts: Transcripts;
  /** The run metrics report over the run records (metrics/report.ts), for GET /api/metrics. */
  metrics: MetricsReports;
  /** The reminders' ledger (nudges.ts), the one instance every reminder uses. */
  nudges: Nudges;
  stalls: StallWatch | undefined;
  bus: ChangeBus;
  sweeps: Sweeps;
  /** Settles what the office already sees (the first reconcile and reaction), starts the integrations config opts
   * into, resumes switches, catches up and starts the sweep. Resolves once the start's own work has settled (usage's
   * first reading, recovery and a login's resume, the switches resumed); it never rejects, each part's failure logged. */
  start(): Promise<void>;
  /** Stops what start started and closes the database. */
  stop(): void;
}

/**
 * Builds the office. The order is the dependency order; a dependency built later (the world, for the inbox's
 * presentation path) is reached through a function only called once everything is built.
 */
export function createOffice(config: OfficeConfig): Office {
  const { dir } = config;
  const log = config.log ?? ((line: string) => console.error(line));
  // The office's world, built below; the functions handed out before it exists only read it later.
  let world!: World;
  // What the office has queued for a pane keeps herdr from calling it stale (herdr.ts).
  const herdr = new Herdr(config.herdr?.bin, config.herdr?.socketPath, undefined, undefined, () => world.messages.queuedPanes(world.snapshot()));
  const db = openDatabase(join(dir, "inbox.sqlite"));
  reclaimSpace(db, log);
  // What the office has reminded whom of, and when it may again: one durable ledger for every reminder.
  const nudges = new Nudges(db);
  // A card's session is a herdr pane's or one of the office's own, built below.
  const inbox = new Inbox(db, join(dir, "files"), cardSessions(herdr, () => sdk), undefined, {
    // Presented to the project the office has the session in, or else its own worktree.
    presentationPath: (session) => {
      try {
        const agent = world.resolve({ ...session, cwd: session.cwd ?? undefined });
        const team = world.snapshot().teams.find((t) => t.id === agent.teamId);
        return team ? (team.standing ? null : team.path) : session.cwd;
      } catch { return session.cwd; }
    },
    // Approve all answers what is submitted, once it is committed.
    onSubmitted: (itemId) => autoApprove.answer(itemId),
    // Who runs a task and what they are doing, for an item's whose-turn line.
    agentOf: (taskId) => {
      const agent = world?.snapshot().agents.find((a) => a.taskIds.includes(taskId));
      return agent ? { name: agent.name, status: agent.status, doing: agent.doing } : null;
    },
    // A session the office runs itself, built below: its founder replies are typed in by the office, never handed to a hook.
    officeSession: (session) => sdk.handleOf(session.harness, session.sessionId),
    servedHandles: () => sdk.servedHandles(),
  });
  const autoApprove: AutoApprove = new AutoApprove(db, inbox);
  // The plan's limits and each agent's use; near Claude's 5-hour limit the crew guide gives Pi under Mix, and near Codex's limits Claude.
  const usage = new Usage(db, undefined, config.usageRoots ?? USAGE_ROOTS);
  // Claude sessions in the office, a preview in Settings: off by default, and while off no start path runs one.
  const sdkPreview = new SdkPreview(db);
  // An office launchd started keeps the Mac awake while an agent works (launchagent.ts); no other office does.
  const awake = config.launchAgent?.startedByAgent ? new Awake({ log: join(dir, "awake.log"), ...config.mac?.lock }) : null;
  const launchAgent = config.launchAgent
    ? new LaunchAgent({ dataDir: dir, port: config.launchAgent.port, startedByAgent: config.launchAgent.startedByAgent, awake: () => awake?.holding() ?? null })
    : undefined;
  const projectServers = launchAgent && new ProjectServers({ dataDir: dir, refusal: () => launchAgent.refusal(),
    projects: () => world.snapshot().repositories.flatMap(({ root, adapter }) => adapter?.mainServer ? [{ project: adapter.project, root, server: adapter.mainServer }] : []) });
  const crew = new CrewTreeStore(dir, { piStore: config.piStore, pause: () => usage.crewPause(), office: () => sdkPreview.enabled() });
  crew.seed();
  // Standing lanes whose project declares an attach command: checked when read, recovered only when you ask.
  const standing: StandingLanes = new StandingLanes(() => world.snapshot(), {
    available: () => herdr.available(), live: () => sources.live(), refresh: () => herdr.refresh(), harnessSession: (handle) => sources.harnessSession(handle),
  });
  // The office's own copy of every Claude transcript it knows of, kept until an explicit purge (founder decision 8).
  const transcripts = new Transcripts({ db, dir: join(dir, "transcripts"), claudeProjects: config.claudeProjects, log });
  // Every session's runs, measured from its own record and filed under its agent's team (founder decision on run metrics).
  const roots = config.usageRoots ?? USAGE_ROOTS;
  const runs = new RunRecords({ db, copyPath: (id, generation) => transcripts.copyPath("claude", id, generation),
    keptSubagents: (id) => transcripts.subagentsPath("claude", id), claudeProjects: transcripts.claudeProjects,
    piRoots: [roots.pi], officePi: join(dir, "sessions", "pi"), codexRoot: roots.codex,
    suiteLog: join(homedir(), ".cache", "review-inbox", "test-slot", "runs.jsonl"), log });
  const metrics = new MetricsReports(db);
  // The office's own SDK sessions, each behind a keeper in <data>/sessions; the world sees them beside herdr's agents.
  const permissions = new PermissionItems(db, {
    agentOf: (handle) => {
      const agent = world.snapshot().agents.find((a) => a.paneId === handle);
      return agent ? { id: agent.id, name: agent.name } : null;
    },
  });
  // A session in a crew worktree gets its dev server port, as herdr's pane does.
  const sdkSessions = new SdkSessions(db, join(dir, "sessions"));
  const sdk: SdkSource = new SdkSource(sdkSessions, { runtime: config.sdkRuntime, log, permissions, programs: new SessionPrograms(db, () => sdkSessions.roots(), { log }), sessionEnv: (cwd) => world.devEnv(cwd),
    notes: ledNotes(new TeamNotes(db, dir), (id) => world.agentRecord(id)),
    lowered: (handle, how) => lowered.add(handle, how),
    used: (reading) => { if (usage.fromSession(reading)) world.onChange("usage"); } });
  // A level the office itself brought down is told to the agent's lead, one line per team (effort.ts).
  const lowered = new LoweredEfforts({ agents: () => world.snapshot().agents, tell: (lead, text) => void world.messages.notice(lead, text, { about: "effort" }), log });
  // Settings shows which project hooks each session in the office runs.
  sdkPreview.hookSets = () => sdk.hookSets();
  // Built below, once the world it reads agents from exists.
  let moves!: Moves;
  // herdr's panes and the office's own sessions as one: what the world sees, and what a switch drives.
  const sources = new AgentSources(herdr, sdk);
  // While herdr is closed the Mac itself is asked who may still run in a terminal, at start and with every sweep.
  const whereabouts = new Whereabouts(db, herdr, { bootedAt: () => macStartedAt(), claudes: () => runningClaudes(homedir()), ...config.mac, onChange: () => world.onChange("world") });
  world = new World(db, sources, () => inbox.officeInputs(), undefined, undefined, {
    crew,
    usage,
    replies: inbox,
    uploads: inbox.uploads,
    // A team with no lead online that others wait on is put to the founder as one inbox decision (lead watch), and
    // exact-SHA repair waivers too, which only the founder's own choice grants.
    decisions: inbox,
    // One reminder ledger for the office: the floor's reminders and the machine's share this instance.
    nudges,
    transcripts,
    leftovers: join(dir, "team-leftovers"),
    runs,
    laneRegistration: standing.registered,
    standingHolds: standing.holding,
    // Built below: what is being switched is read from them once they exist.
    ...switchWiring(() => switches),
    moves: () => moves,
    unseen: () => whereabouts.unseen(),
    conversationRuns: (sessionId, cwd) => conversationRuns(sessionId, cwd, homedir()),
  });
  const tellRestart = (said: { agentId: string; title: string; body: string }) => {
    world.messages.founderNotices.record(said.title, said.body, [said.agentId], Date.now());
    world.onChange("world");
  };
  moves = new Moves({ terminal: herdr, office: sdk, agents: () => world.snapshot().agents, known: (id) => world.agentRecord(id), crewWorktree: (teamId, path) => existsSync(path) && !!world.snapshot().teams.find((t) => t.id === teamId)?.crewWorktrees?.some((c) => c.path === path), preview: () => sdkPreview.enabled(), held: () => switches.heldAgents(), talk: (id) => world.messages.talkOf(id), brief: (id, cwd, talk) => world.leadStartFor(id, cwd, talk), setTalk: (id, talk) => void world.messages.setTalk({ id }, talk), typing: (id) => world.messages.typing(id), changed: () => world.onChange("world"), lowered: (agent, how) => lowered.add(agent.id, how), tell: (said) => tellRestart(said), marks: restartMarks(dir), runs: (sessionId, cwd) => conversationRuns(sessionId, cwd, homedir()), booted: () => Date.now() - uptime() * 1000 });
  // Office requests and timers never wait on a git process (gitcache.ts); a refreshed fact redraws the office.
  configureGit({ nonblocking: true, changed: () => world.onChange("activity") });
  // A project that declares a lane-routing override gets its standing lanes' harness written there: by the founder's switch, and by the Pi pause.
  const laneRouting = new LaneRouting(db, {
    notice: (title, body, agentIds) => { world.messages.founderNotices.record(title, body, agentIds, Date.now()); world.onChange("world"); },
    tree: () => crew.state().tree,
    registered: standing.registered,
  });
  const switches: Switches = new Switches(db, world, sources, dir, { tookOver: (agentId, to, model) => laneRouting.switched(world.snapshot(), agentId, to, model), office: () => sdkPreview.enabled() });
  // The capture lease: one headless checker per repository, passed on FIFO and told through ordinary office notices.
  const leases = new Leases(db, {
    state: () => world.snapshot(),
    // No tool takes a lease yet, so a session on talk v2 is typed today's text, which names the inbox commands.
    notify: (agentId, text) => void world.messages.notice(agentId, text, { about: "lease" }),
    presence: (agentId) => !whereabouts.unseen().has(agentId),
    telemetry: world.pipelines.telemetry,
  });
  const stalls = config.stallWatch ? new StallWatch({ dir: join(dir, "stalls") }) : undefined;
  // When disabled there is no process watcher or process-control HTTP surface at all.
  const machine = config.startup.browserCleanup
    ? new Machine(() => world.snapshot(), { capture: () => leases.participants(), tellLead: (teamId, text, about) => world.tellLead(teamId, text, about), nudges })
    : undefined;
  // Comments from web pages go to a team by id as ordinary founder messages; hosting pages are the founder's setting.
  const pageComments = new PageComments(db, {
    state: () => world.snapshot(),
    instruct: (teamId, input) => world.messages.instruct(teamId, input),
    message: (id) => world.messages.message(id),
    resolve: (session) => world.resolve({ ...session, cwd: session.cwd ?? undefined }),
    takeUnread: (agent, comment, leads, all) => world.messages.takeUnread(agent, comment, leads, all),
    lastToldOf: (agentId, comment, leads) => world.messages.lastToldOf(agentId, comment, leads),
    toldSince: (agentId, comment, leads, since) => world.messages.toldSince(agentId, comment, leads, since),
    notice: (agentId, text, v2) => void world.messages.notice(agentId, text, { about: "comment", text: v2 }),
    // A card's images and videos are uploads (uploads.ts): one the office does not hold is refused.
    media: (id) => inbox.uploads.media(id)?.kind ?? null,
    file: (id) => inbox.uploads.media(id)?.path ?? null,
    talkOf: (agentId) => world.messages.talkOf(agentId),
  }, join(dir, "page-comments.json"));
  // A milestone names the comments it presents; the founder's verdict on the last of them settles it.
  const markers = new MarkerMilestones(db, inbox, pageComments);

  // Building it reads nothing: git and GitHub are asked when a page shows the button.
  const finished = new FinishedRecords(db, null);
  const release = new Release({
    state: () => world.snapshot(),
    createTeam: (input) => world.createTeam(input),
    instruct: (teamId, input) => world.messages.instruct(teamId, input),
    awaiting: () => pageComments.awaiting().awaiting,
    finishedRepository: (teamId) => finished.project(teamId)?.repoRoot ?? null,
  }, { codeRoot: fileURLToPath(new URL("../..", import.meta.url)), ...config.release });

  const desktops = new Desktops(db, () => new Date());
  let backfilled = false;
  // Who to copy: Claude sessions live in herdr or the office (one that leaves is copied at once), desktop sessions, and, at
  // the first sweep, every Claude task the office was ever given and every session it ran that is over (so old sessions are
  // copied before Claude's clean-up takes them).
  const knownSessions = (): KnownSessions => {
    const own = sdkSessions.conversations();
    const inHerdr: KnownSession[] = herdr.available() ? herdr.live().flatMap((a) => (a.sessionId ? [{ harness: a.harness, sessionId: a.sessionId, cwd: a.cwd }] : [])) : [];
    const others: KnownSession[] = desktops.list().map((d) => ({ harness: d.harness, sessionId: d.sessionId, cwd: d.cwd }));
    const first = !backfilled;
    if (first) {
      backfilled = true;
      for (const t of db.prepare("SELECT harness, session_id, cwd FROM tasks WHERE harness = 'claude' ORDER BY created_at").all()) {
        others.push({ harness: "claude", sessionId: String(t.session_id), cwd: t.cwd == null ? null : String(t.cwd) });
      }
    }
    return { live: [...inHerdr, ...own.live], others, ended: first ? own.ended : [] };
  };

  const miniPort = config.miniWindow?.port ?? 0;
  const miniWindow = new MiniWindow({
    db, dir: join(dir, "mini-window"), url: `http://localhost:${miniPort}`, log,
    mode: !config.miniWindow ? null : config.miniWindow.offscreen ? "offscreen" : launchAgent && launchAgent.refusal() === null ? "screen" : null,
    changed: () => bus.publish("mini-window"),
  });

  const connection = connect({ inbox, herdr, world, machine, usage, standing, leases, pageComments }, log);
  const bus = connection.bus;
  sdk.onChange = () => bus.publish("presence");
  permissions.onChange = () => bus.publish("permission");
  sdkPreview.onChange = () => world.onChange("world");
  sdk.onConversation = () => bus.publish("conversation");
  bus.subscribe((reason) => { if (reason === "presence" && herdr.available()) whereabouts.forget(); });
  const askMac = () => void whereabouts.refresh().catch((err: Error) => log(`whereabouts: ${err.message}`));
  const working = () => anyWorking([...herdr.live(), ...sdk.live()]);
  // With every sweep too: a reset comes near with no word from anybody.
  const keepAwake = () => awake?.update(working(), sdk.usageStops().some(({ stop }) => resetsSoon(stop, Date.now())));
  bus.subscribe((reason) => { if (reason === "presence") keepAwake(); });

  // Sessions a usage limit stopped carry on by themselves once it has reset.
  const limits = new LimitResume({
    stopped: () => sdk.usageStops(),
    agent: (handle) => world.snapshot().agents.find((a) => a.paneId === handle)?.id ?? null,
    spentUntil: (harness) => usage.spentUntil(harness === "claude" ? "claude" : "codex"),
    startsTurn: (agentId, handle) => world.messages.startsTurn(agentId, handle),
    tell: (agentId, text, about) => void world.messages.notice(agentId, text, { about }),
    trying: () => sdk.tryingSignIn(),
    keep: (handle, change) => sdk.usageStop(handle, change),
    // Held awake for a while counts, whatever macOS says of a Mac whose screen or lid is shut.
    awake: async () => (awake && awake.heldMs() >= HELD_AWAKE_MS) || (config.mac?.awake ?? fullWakeNow)(),
    log,
  });
  const syncLaneRouting = () => laneRouting.sync(world.snapshot(), piPaused(crew.state().tree.mode, usage.crewPause()));
  // Work bound to a run that landed is accepted with its landing; this catches runs that closed before that, or whose acceptance failed.
  const reconcileLanded = () => world.pipelines.reconcileLanded();
  const upkeep = databaseUpkeep(db);
  const sweeps = new Sweeps([
    { name: "landed work", run: reconcileLanded },
    { name: "database upkeep", run: upkeep },
    // Not awaited: it reads the Mac's processes, and only while herdr is closed.
    { name: "whereabouts", run: askMac },
    { name: "due items", run: () => inbox.wakeDue() },
    { name: "usage", run: () => { if (usage.tellFounder(world.messages.founderNotices, crew.state().tree.mode === MIXED)) world.onChange("usage"); } },
    { name: "lane routing", run: syncLaneRouting },
    { name: "capture leases", run: () => leases.sweep() },
    { name: "page comments", run: () => pageComments.sync() },
    { name: "marker milestones", run: () => markers.sweep() },
    { name: "waivers", run: () => world.waivers.sync() },
    // Reminder episodes long over are forgotten; open ones and recent ones (a recurrence reads them) are kept.
    { name: "nudges", run: () => nudges.prune(Date.now()) },
    // Not awaited: a first copy of a long session is tens of megabytes. One transcript sweep runs at a time.
    // Run records read on after the copies are up to date, every ten minutes (the first pass at start is the backfill).
    { name: "usage limits", run: () => { keepAwake(); void limits.sweep().catch((err: Error) => log(`usage limits: ${err.message}`)); } },
    { name: "transcripts", run: () => { void transcripts.sweep(knownSessions).catch((err: Error) => log(`transcripts: ${err.message}`)).then(() => runs.sweep()).catch((err: Error) => log(`run records: ${err.message}`)); } },
    // Not awaited: a reaction delivers (a prompt can take 20 s), and the sweep waits on no delivery. One reaction
    // runs at a time (World.react), so a slow one is not stacked either.
    { name: "office", run: () => { void world.react().catch((err: Error) => log(`office: ${err.message}`)); } },
  ], { log });

  const guarded = (name: string, fn: () => void) => { try { fn(); } catch (err) { log(`${name}: ${(err as Error).message}`); } };
  return {
    dir, db, herdr, sdk, permissions, sdkPreview, moves, launchAgent, projectServers, inbox, autoApprove, world, usage, standing, switches, laneRouting, leases, machine, pageComments, release, miniWindow, markers, transcripts, metrics, nudges, stalls, bus, sweeps,
    start() {
      connection.begin();
      void stalls?.start().catch((err: Error) => log(`stall watch: ${err.message}`));
      const reading = startIntegrations(config.startup, { herdr, machine, usage });
      // Every session whose keeper still runs is reattached; one that lost its keeper is cut, to resume by id. An office
      // its LaunchAgent started starts again in the office the ones a reboot or a logout cut (founder decision 9).
      // A session's record from before the office knew whose it was gets its agent first. Crew that stay down are their
      // lead's to bring back or close, in one line to each lead.
      guarded("sdk agents", () => {
        for (const r of sdkSessions.unknown()) {
          const agent = world.agentOfSession(r);
          if (agent) sdkSessions.agentKnown(r.id, agent);
        }
      });
      const down = (all: StayedDown[]) => {
        const teams = new Map<string, StayedDown[]>();
        for (const d of all) {
          const team = d.record.agentId ? world.agentRecord(d.record.agentId)?.teamId : null;
          if (team) teams.set(team, [...(teams.get(team) ?? []), d]);
        }
        for (const [team, theirs] of teams) world.tellLead(team, stayedDownText(theirs), "crew-not-resumed");
      };
      const tried = (id: string) => sdkSessions.tried(id);
      const recovered = sdk.start().then(async (away) => !config.launchAgent?.startedByAgent ? leaveCut(away, { tried, down }) : void await resumeAtLogin(away, {
        resume: (record) => moves.resumeCut(record),
        carriedOn: (id, count) => sdkSessions.carriedOn(id, count),
        stopped: (handle, stop) => sdk.stoppedBefore(handle, stop),
        tell: (agentId, text) => void world.messages.notice(agentId, text, { about: CARRY_ON_ABOUT }),
        founder: (title, body, agentIds) => { world.messages.founderNotices.record(title, body, agentIds, Date.now()); world.onChange("world"); },
        tried, down, log,
      })).catch((err: Error) => log(`sdk: ${err.message}`));
      // Before anything is typed: a lead whose restart the last office was stopped in has its messages held from here.
      const unfinished = moves.unfinished().then((said) => {
        if (said) tellRestart(said);
      }).catch((err: Error) => log(`lead restart: ${err.message}`));
      lowered.gather(Promise.all([recovered, unfinished]).then(() => {}));
      const resumed = switches.resume().catch((err: Error) => log(`switches: ${err.message}`));
      awake?.begin();
      keepAwake();
      askMac();
      guarded("lane routing", syncLaneRouting);
      guarded("landed work", reconcileLanded);
      guarded("small window", () => miniWindow.start());
      sweeps.start(30_000);
      return Promise.all([reading, recovered, resumed]).then(() => {});
    },
    stop() {
      miniWindow.stop();
      moves.stop();
      lowered.flush();
      sweeps.stop();
      usage.stop();
      herdr.stop();
      // The sessions stay with their keepers, for the next office.
      sdk.stop();
      awake?.stop();
      machine?.stop();
      stalls?.stop();
      db.close();
    },
  };
}
