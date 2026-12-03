// The office world's state rules: which agents exist, who they are across session restarts,
// which team each one is on, and where each team stands. An agent is whatever herdr sees
// running plus every inbox task not bound to a running agent. A team is a project's worktree:
// an agent working in a worktree is on that project, one of them leads it, and finishing the
// project removes the worktree. A standing team (Mission Control) has no worktree and keeps its
// members' desks while they are offline. What is said between them is kept and delivered by
// messages.ts, and a team becoming blocked is announced once.

import type { DatabaseSync, StatementSync } from "node:sqlite";
import { afterCommit, atomic } from "./store/atomic.ts";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import type {
  ActivityEvent, AgentModel, AgentRole, Harness, InboxState, MessageAck, PendingMessage, Presence, Repository, SessionInput, SwitchesView, Team, TeamBrief, TeamStatus, WorldAgent, WorldState,
} from "../shared/types.ts";
import { serviceUrl } from "../shared/agent-client.ts";
import { Activity } from "./activity.ts";
import { ReviewFallback } from "./review-fallback.ts";
import { DEFAULT_LEAD, type CrewChoice } from "../shared/crewtree.ts";
import { startFlags, type CrewTreeStore } from "./crewtree.ts";
import { ADAPTER_FILE, Adapters } from "./adapter.ts";
import type { Inbox as InboxService, OfficeInputs } from "./inbox.ts";
import type { LaneRegistration } from "./queue.ts";
import type { LeadWatchInbox } from "./leadwatch.ts";
import type { WaiverInbox } from "./pipelines/waiver.ts";
import { InboxError } from "./errors.ts";
import { sessionKey } from "./db.ts";
import { FOUNDER, Messages } from "./messages.ts";
import { Pipelines } from "./pipelines/store.ts";
import { Waivers } from "./pipelines/waiver.ts";
import { SessionFiles } from "./models.ts";
import { allocateName, NAMES } from "./names.ts";
import { PaneNames } from "./panenames.ts";
import type { Usage } from "./usage.ts";
import { EFFORT_TIMEOUT_MS, Efforts } from "./effort.ts";
import type { EffortReport } from "../shared/types.ts";
import { whyStuck } from "../shared/stuck.ts";
import { Unpresented } from "./unpresented.ts";
import { LEAD_WATCH_SESSION, LeadWatch } from "./leadwatch.ts";
import { INBOX_BIN, inboxCommand } from "../shared/pipeline-cli.ts";
import { withInboxPath } from "./inboxtext.ts";
import { LeadRoles, OFFICE_TAG_RULES, ROLE_PATH_MAX_CHARS, ROLE_TEXT_MAX_CHARS, effectiveRole, leadBrief, roleFileProblem } from "./leadrole.ts";
import { projectSlug } from "../shared/slug.ts";
import { MERGE_PATH_MAX_CHARS, MERGE_TEXT_MAX_CHARS, MergeInstructions, mergeBrief, mergeFileProblem, mergeInstructionBody } from "./unlanded-merge.ts";
import { Unlanded } from "./unlanded.ts";
import { withOffline } from "../shared/waiting.ts";
import { FinishCleanup, type FinishScope, type PaneInfo, type WorkspaceInfo } from "./finish-cleanup.ts";
import { checkoutOf, checkoutsIn, currentBranch, deleteMergedBranch, git, isProjectsFolder, landingRef, linkedWorktrees, nameFor, notLanded, placeFor, processesIn, stopProcesses, uncommitted, type Checkout } from "./worktrees.ts";

/** An agent a terminal multiplexer reports as running. */
export interface LiveAgent {
  paneId: string;
  harness: Harness;
  sessionId: string | null;
  cwd: string | null;
  status: Presence["status"];
  title: string | null;
  /** The name herdr knows it by, when it was started with one. */
  name: string | null;
}

export interface AgentSource {
  available(): boolean;
  live(): LiveAgent[];
  /** Reconciles fresh status before claiming a delivery; false leaves it queued. */
  canPrompt?(paneId: string): Promise<boolean>;
  /** Types a prompt into the agent and resolves once it has started on it. */
  prompt(paneId: string, text: string): Promise<void>;
  /** Tells you something, wherever you are working. */
  notify(title: string, body: string): Promise<void>;
  /** Makes a worktree with a workspace of its own and resolves with the pane a lead can start in. */
  createWorktree(repoRoot: string, place: { path: string; branch: string; base: string | null; label: string }): Promise<{ paneId: string; alsoOpened?: string[] }>;
  /** A shell pane in `cwd`: beside `beside` in its tab, or in a workspace of its own when null. A standing team's lead starts in one. */
  openPane?(cwd: string, beside: string | null, label: string): Promise<string>;
  /** Starts an agent in a pane. One stopped at a question while starting still counts: it is there, waiting on you. */
  startAgent(paneId: string, name: string, harness: Harness, args: string[]): Promise<void>;
  /** Reads the agent list again now, rather than waiting for the next change or poll. */
  refresh?(): Promise<void>;
  closePane(paneId: string): Promise<void>;
  /** Every pane herdr has, plain shells included (`live` has only the agents); finishing a project looks for shells with it. */
  panes?(): Promise<PaneInfo[]>;
  workspaces?(): Promise<WorkspaceInfo[]>;
  /** Closes one workspace, never its repository's whole group. */
  closeWorkspace?(workspaceId: string): Promise<void>;
  /** Sets the label herdr shows for a pane: its office name (panenames.ts). */
  renamePane?(paneId: string, label: string): Promise<void>;
  /** Removes a worktree and closes its workspace. It refuses a worktree with uncommitted changes. */
  removeWorktree(repoRoot: string, path: string): Promise<void>;
}

type Inbox = () => OfficeInputs;

/**
 * What the office's composition root (office.ts) gives World as it is built. Each is optional so a test can
 * build the office's floor alone; none is set afterwards.
 */
export interface WorldWiring {
  /** The founder's crew tree. Leads read it, so an edit reaches them without a restart. */
  crew?: CrewTreeStore;
  /** The founder's subscription use. */
  usage?: Usage;
  /** The inbox's replies waiting for a pane, typed by the office. */
  replies?: Pick<InboxService, "typeable" | "claimTyping" | "typed">;
  /** Where images attached to a message are stored. */
  uploads?: InboxService["uploads"];
  /** Where the founder is asked: a team with no lead online that others wait on (lead watch), and exact-SHA repair waivers. */
  decisions?: LeadWatchInbox & WaiverInbox;
  /** A lane's verified registered session (standing.ts). */
  laneRegistration?: LaneRegistration;
  /** The standing lanes ("project/lane") an agent is the registered running session of (standing.ts). */
  standingHolds?: (agent: WorldAgent) => string[];
  /** Panes the office does not see yet or any more: those of agents being switched to another harness (switch.ts). */
  hiddenPanes?: () => ReadonlySet<string>;
  /** Agents being switched: what waits for them is held until the new session has its brief (switch.ts). */
  held?: () => ReadonlySet<string>;
  /** The switches, for the view of each (switch.ts; built after World, so read when drawn). */
  switches?: () => { view(agents: WorldAgent[]): SwitchesView } | null;
}
type Joined = Omit<WorldAgent, "id" | "name" | "project" | "branch" | "teamId" | "role" | "waitingOnYou" | "doing" | "helpers" | "model" | "sessionName" | "ran"> & { sessionId: string | null };

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));

const NONE: ReadonlySet<string> = new Set();

/** How often a desktop session's "last spoke" time is written while it keeps calling: hooks call several times a second. */
const SPOKE_WRITE_MS = 10_000;
/** A desktop session that collected its messages live within this window counts as running (as a task's live reply listener, inbox.ts). */
const DESKTOP_LISTENER_FRESH_MS = 15_000;

/**
 * `git worktree add -b BRANCH PATH [BASE]` without blocking the event loop: a desktop team's worktree when herdr
 * is not running to make it.
 */
function gitWorktreeAdd(repoRoot: string, path: string, branch: string, base: string | null): Promise<void> {
  return new Promise((done, fail) => {
    execFile("git", ["worktree", "add", "-b", branch, path, ...(base ? [base] : [])], { cwd: repoRoot, encoding: "utf8", timeout: 60_000 }, (err, _out, stderr) => {
      if (err) fail(new Error(String(stderr ?? "").trim() || err.message)); else done();
    });
  });
}

/** How long a pane opened for a team keeps its record while nothing runs there. */
const PANE_RECORD_LIFE_MS = 24 * 60 * 60 * 1000;

/** How long the folders beside known repositories are trusted before they are read again. */
const SCAN_CACHE_MS = 3000;

/** A first mate's model when the service has no crew tree: it plans, splits and supervises, which is the deep thinking. */
const FIRST_MATE_CHOICE: CrewChoice = DEFAULT_LEAD.use;

/** "1 commit", "2 commits"; `plural` for other forms ("1 commit is", "2 commits are"). */
const count = (n: number, one: string, plural = `${one}s`) => `${n} ${n === 1 ? one : plural}`;

/** A string as one shell word. */
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** Prose passed as an agent argument: herdr refuses shell words containing controls.
 * Keep word boundaries (including Unicode whitespace), strip other controls, and leave
 * quotes and Unicode intact: herdr, not this helper, does the shell quoting.
 */
function briefArgument(text: string): string {
  return text.replace(/[\s\p{White_Space}]/gu, " ").replace(/\p{Cc}/gu, "").replace(/ +/g, " ").trim();
}

/**
 * What a project's lead is, in the sense of firstmate (github.com/kunchenguid/firstmate): the
 * founder's one contact for the project, who runs a crew rather than doing the work itself.
 * Mission Control's lead is different: it dispatches a queue of comments to standing lanes.
 */
const FIRST_MATE_INTRO = "You are the project's first mate: the founder's one contact for it.";
/** How a project's first mate starts crew: beside it, in its own worktree, which they share. */
const PROJECT_CREW_START = [
  "Start crew in this worktree:",
  `\`P=$(${quote(INBOX_BIN)} pane)\` opens a pane in your tab, laid out with the others as a grid, and prints its id (never split panes yourself);`,
  '`herdr agent start <name> --kind <kind> --pane "$P" -- <model>` starts a crew member in it (a unique lowercase name).',
].join(" ");
const PROJECT_CREW_FILES = "Crew share this checkout, so give each one files of its own: put a `Writes: <globs>` line in its task (for example `Writes: src/server/leases*.ts, test/lease*`), and before you land its work run `inbox surface-check --writes \"<the same globs>\" --base <sha it started from> [--commit <sha>]` in the repository, which names every file changed outside them (exit 1); send each stray file back or to its owner.";
/** How a standing team's lead starts crew: each in a new worktree of its own, never in the main checkout it reads. */
const STANDING_CREW_START = [
  "Start every crew member in a worktree of its own:",
  `\`P=$(${quote(INBOX_BIN)} pane --worktree <slug>)\` makes a new worktree beside the main checkout (folder <repository>-<slug>, branch worktree-<slug>, from your checkout's branch) through herdr, adds it to your team, opens a pane there and prints its id;`,
  '`herdr agent start <name> --kind <kind> --pane "$P" -- <model>` starts a crew member in it (a unique lowercase name; `inbox say` reaches it by that name or its office name).',
  "Never make a worktree with `git worktree add` or a harness's own worktree flag: the repository's hooks may refuse it, and the office would not know it is your team's.",
].join(" ");
const STANDING_CREW_FILES = "Each worker has its own worktree, but their work still merges into one branch: give each one files of its own, with a `Writes: <globs>` line in its task, and before you have its work landed run `inbox surface-check --writes \"<the same globs>\" --base <sha it started from> --commit <its sha>` in the repository, which names every file changed outside them (exit 1); send each stray file back or to its owner.";
const crewBody = (start: string, files: string) => [
  "Split the work into tasks, start a crew member for each in herdr, supervise them to completion, check what they deliver, and report plain outcomes.",
  start,
  "Choose each member's harness, model and effort by the founder's crew guide, a decision tree they edit: `inbox crew` prints it with the exact start command for each choice. Read it before you start each member, not once, since it changes while you work: take the first rule whose \"when\" fits the task.",
  "Never any other kind or model: crew run only as Claude Code or Pi, which have the permissions set up. The crew guide also carries the founder's switch, which can turn one of the two off for a while (its subscription is running out): `inbox crew` says so, and shows only the commands that run on the other; never start the harness it says is switched off.",
  '`herdr agent prompt <name> "<task>"` gives it its task.',
  files,
  'Tell each crew member to report to you with `inbox say <your office name> "…"` when done or stuck, and not to ask the founder; their reports arrive in your terminal. Put the office-messages paragraph of your brief in each crew task once: crew the office did not start never get it otherwise.',
  "Ask for each report in six parts, so reports compare at a glance: Changed (files) / Why / Verified (commands with their result) / Left undone / Needs outside my surface / Questions.",
  "Do not answer acknowledgments or thanks, and tell your crew not to either; continue the work instead.",
  "Close a member's pane when its work is done: `herdr pane close <pane id>`. Done in herdr means a turn ended, not that it can go: never close one `inbox team` marks as a standing lane's session (recover the lane onto its replacement first, `inbox lane`), and see what still waits for it.",
  "Tell crew to close every browser they open: close its pages, `browser.close()` in a `finally`, one shared browser per task, and never leave a dev server's probe browser running; the office closes a headless browser left running (its script gone, or unused for 10 minutes) and tells you, and lists the ones still in use when they load the machine.",
  "Tell crew never to open a visible browser window: it makes the founder's screen jump to it. They use headless browsers (Playwright headless, which can still use the GPU with `--use-angle=metal`), and to show the founder a page they add it to the review inbox with `--page \"Label=URL\"`, never `open URL`; if a real window is unavoidable, `open -g URL` (macOS: in the background, without taking focus).",
  "Bring the founder only real decisions (`inbox decide`), each stating what, why, gain (measured where possible) and architecture (simpler or more complex, new risks), and finished, checked increments they can look at (`inbox milestone`): present every visible step as soon as it is done, even if the project is not finished, with a milestone per visible step. Keep each milestone short: a very short context (`--context`: why, one or two sentences) and a very short `--fixed` (what changed, one or two sentences), each at most 280 characters, because longer is refused; then screenshots (`--screenshot`), pages to step through (`--page \"Label=URL\"`) or a video (`--video`) carry the rest. The office reminds you about commits you have not shown; if they are not ready, tell the founder why in one line with `inbox say founder`.",
  "When the whole team is idle, present finished work, ask for what you need with `inbox decide`, or tell the founder what happens next with `inbox say founder`; the office checks after five idle minutes and reminds you once until someone works again.",
  'Answer each message from the founder in one or two sentences with `inbox say founder "…"`, and follow up the same way when the job is done or something new happens, such as a crew member finishing.',
  "After you submit a decision, try or milestone, keep your team working on whatever does not depend on the answer, and for a decision with a recommendation have that path prepared without anything irreversible, since only the founder's answer is approval; check `inbox replies` when you next stop.",
  "Ask a decision the way an engineer asks a colleague: the title is the question, the request says what you need and what happens if nobody answers, options read \"Label: consequence\", and the recommendation gives your pick and why; `inbox --help` has an example.",
].join(" ");
const FIRST_MATE_BODY = crewBody(PROJECT_CREW_START, PROJECT_CREW_FILES);
const STANDING_LEAD_BODY = crewBody(STANDING_CREW_START, STANDING_CREW_FILES);
/** A project's first mate brief: who it is, the founder's rule and its team's role (`lead`, from leadrole.ts), then how it runs a crew. */
const firstMate = (lead: string) => withInboxPath(`${FIRST_MATE_INTRO} ${lead}\n${FIRST_MATE_BODY}`);
/** A standing team's lead started by the office: the same, with each worker in a worktree of its own. */
const standingLead = (lead: string) => withInboxPath(`You are the team's lead: the founder's one contact for it. ${lead}\n${STANDING_LEAD_BODY}`);

/**
 * Claude Code settings, for this session only, that run the inbox hook in a lead the office
 * starts, so the founder's answers reach it at its turn boundaries, and the inbox statusline, which
 * tells the office the plan's 5-hour and weekly use. Nothing is written to anyone's settings. The
 * hook is left out when the settings Claude Code reads there already run it (two hooks would hand
 * each reply over twice), and the statusline when they set one (the founder's own stays).
 * The appended system prompt is the session's brief, or for a session started without one (a switch)
 * the office-tag rules alone: once per session, surviving /compact, so each message need carry only its tag.
 */
export function hookSettings(cwd: string, systemPrompt = withInboxPath(OFFICE_TAG_RULES)): string[] {
  const config = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const files = [join(config, "settings.json"), join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")]
    .flatMap((f) => (existsSync(f) ? [readFileSync(f, "utf8")] : []));
  const inbox = `INBOX_URL=${quote(serviceUrl())} ${quote(INBOX_BIN)}`;
  const hook = [{ hooks: [{ type: "command", command: `${inbox} hook claude` }] }];
  const settings = {
    ...(files.some((text) => /\bhook claude\b/.test(text)) ? {} : { hooks: { SessionStart: hook, UserPromptSubmit: hook, Stop: hook } }),
    ...(files.some((text) => /"statusLine"/.test(text)) ? {} : { statusLine: { type: "command", command: `${inbox} statusline` } }),
  };
  return [...(Object.keys(settings).length ? ["--settings", JSON.stringify(settings)] : []), "--append-system-prompt", systemPrompt];
}

/** Start flags that carry a lead's brief: Claude takes it with its settings (hookSettings), Pi as its own appended system prompt. */
const briefFlags = (harness: Harness, cwd: string, brief: string): string[] =>
  harness === "claude" ? hookSettings(cwd, briefArgument(brief)) : ["--append-system-prompt", briefArgument(brief)];

export function agentId(identity: string): string {
  return createHash("sha256").update(identity).digest("hex").slice(0, 12);
}

/** Passes one reaction may run for changes it made itself before it stops and waits for the next change. */
const MAX_REACTION_PASSES = 20;
/** How long a snapshot is reused while nothing it reads changes: what is derived from the clock (a tool line, a listener gone quiet) is never older. */
const SNAPSHOT_MS = 1000;
/** How often an agent's last sighting is written. Names are reused only after days unseen (names.ts NAME_REUSE_MS). */
const LAST_SEEN_WRITE_MS = 60_000;
/**
 * A task nobody runs shows its session as an offline agent for this long after the task last changed. Without a bound
 * every task ever made sits on the floor, and each snapshot costs more as the database ages. Two weeks spans a holiday;
 * a task still waiting on the founder stays regardless, and posting again brings a session back.
 */
const OFFLINE_TASK_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Freezes what a reader of a shared snapshot walks and might change: the state, its lists and their entries (an agent,
 * a team, a message). Deeper values can be a collaborator's own cached objects (an adapter, a stall) and are left alone.
 */
function freezeSnapshot(state: WorldState): WorldState {
  for (const value of Object.values(state)) {
    if (!Array.isArray(value)) continue;
    for (const entry of value) if (entry && typeof entry === "object") Object.freeze(entry);
    Object.freeze(value);
  }
  return Object.freeze(state);
}

export class World {
  private db: DatabaseSync;
  private source: AgentSource | null;
  private inbox: Inbox;
  private now: () => Date;
  private checkouts = new Map<string, Checkout | null>();
  private scanned = new Map<string, { at: number; found: ReturnType<typeof checkoutsIn> }>();
  /** The last status seen per team, so a team is announced when it becomes blocked, not while it stays so. */
  private announced: Map<string, TeamStatus> | null = null;
  /** Each team's lead role setting (leadrole.ts). */
  private readonly leadRoles: LeadRoles;
  /** Each team's merge instruction (unlanded-merge.ts). */
  private readonly mergeInstructions: MergeInstructions;
  /** Idle agents with work that never reached the team's landing branch (unlanded.ts). */
  readonly unlanded: Unlanded;
  /** Agents the office made lead while computing state; told what a lead is told once the state is settled (react). */
  private newLeads = new Set<string>();
  /** Desktop sessions listening live at the last look, so the board redraws when one starts or stops. */
  private liveDesktops = "";
  readonly messages: Messages;
  readonly pipelines: Pipelines;
  /** Founder-only exact-SHA repair waivers; the service wires in the inbox. */
  readonly waivers: Waivers;
  /** The founder's crew tree (WorldWiring); none in a test of the floor alone. */
  readonly crew: CrewTreeStore | null;
  private activity = new Activity();
  private reviewFallback = new ReviewFallback(undefined, () => this.onChange("activity"));
  private efforts = new Efforts();
  /** Session files, for the model of an agent whose harness does not report it. */
  private files: SessionFiles;
  private activityTimer: NodeJS.Timeout | null = null;
  private adapters = new Adapters();
  private unpresented: Unpresented;
  /** Teams with no lead online while others wait on them; the founder is asked to make someone lead. */
  readonly leadWatch: LeadWatch;
  /** Standing lanes lend their names, and herdr's panes show office names. */
  private paneNames: PaneNames;
  private listener: (reason: string) => void = () => {};
  /** Whatever changed in the office; the service wires it. Every call also makes the next snapshot build afresh. */
  get onChange(): (reason: string) => void {
    return this.changed;
  }
  set onChange(fn: (reason: string) => void) {
    this.listener = fn;
  }
  private changed = (reason: string): void => {
    this.revision++;
    this.listener(reason);
  };
  /** The standing lanes ("project/lane") an agent is the registered running session of (standing.ts). */
  private readonly standingHolds: (agent: WorldAgent) => string[];
  /** Panes the office does not see yet or any more: an agent being switched to another harness (switch.ts) sets them. */
  private readonly hiddenPanes: () => ReadonlySet<string>;
  /** Agents being switched to another harness, and what each can be switched to; switch.ts sets it. */
  private readonly switches: () => { view(agents: WorldAgent[]): SwitchesView } | null;
  /** The founder's subscription use (WorldWiring). */
  readonly usage: Usage | null;

  constructor(db: DatabaseSync, source: AgentSource | null, inbox: Inbox, now: () => Date = () => new Date(), files = new SessionFiles(), wiring: WorldWiring = {}) {
    this.db = db;
    this.crew = wiring.crew ?? null;
    this.usage = wiring.usage ?? null;
    this.standingHolds = wiring.standingHolds ?? (() => []);
    this.hiddenPanes = wiring.hiddenPanes ?? (() => NONE);
    this.switches = wiring.switches ?? (() => null);
    // Their ticks keep what the snapshot shows (unlanded work, unpresented commits, stalls) in memory: a tick that
    // changed it, from the reaction or anywhere else, says so and the next snapshot builds afresh.
    const ticked = () => { this.revision++; };
    this.unpresented = new Unpresented(db, ticked);
    this.leadRoles = new LeadRoles(db);
    this.mergeInstructions = new MergeInstructions(db);
    this.source = source;
    this.inbox = inbox;
    this.paneNames = new PaneNames({ claimName: (id, name) => this.claimName(id, name), renamePane: source?.renamePane?.bind(source), registered: () => this.messages.laneRegistration, now: () => this.now().getTime() });
    this.now = now;
    this.files = files;
    // Sending names its recipients: who they are must be reconciled first.
    this.messages = new Messages(db, source, () => this.state(), now, (redrawOnly) => this.onChange(redrawOnly ? "activity" : "world"), {
      replies: wiring.replies,
      uploads: wiring.uploads,
      laneRegistration: wiring.laneRegistration,
      pipelines: () => this.pipelines,
      goneAfterMs: PANE_RECORD_LIFE_MS,
      held: wiring.held,
    });
    this.pipelines = new Pipelines(db, () => this.snapshot(), { now, changed: () => this.onChange("world"), landedWork: (run) => this.messages.acceptLanded(run) });
    this.waivers = new Waivers(db, () => this.state(), now, { inbox: wiring.decisions, changed: () => this.onChange("world") });
    this.unlanded = new Unlanded(db, {
      state: () => this.snapshot(),
      checkout: (cwd) => this.checkout(cwd),
      landing: (checkout) => this.landing(checkout),
      merge: (team, top) => team ? mergeInstructionBody(team.name, { text: team.mergeInstruction ?? "", path: team.mergeInstructionPath ?? "" }, [top, ...this.roleRoots(team, this.snapshot().agents.filter((a) => a.teamId === team.id))]) : null,
      runs: (teamId, top) => this.openRuns(teamId, top),
      switching: (state) => new Set((state.switches?.recent ?? []).filter((x) => x.step !== "done" && x.step !== "failed").map((x) => x.agentId)),
      tell: (agentId, text) => void this.messages.notice(agentId, text),
      tellFounder: (text, agentIds, at) => this.messages.founderNotices.record("Unlanded work", text, agentIds, at),
      changed: ticked,
    });
    this.leadWatch = new LeadWatch(db, now, {
      makeLead: (id) => { this.updateAgent(id, { role: "lead" }); },
      desktopLead: (agent) => this.desktopSpoke(agent),
      handOver: (teamId, from, to) => this.messages.handOverQueued(teamId, from, to),
      openRuns: (teamId) => (this.db.prepare("SELECT id, snapshot FROM pipeline_runs WHERE team_id = ?").all(teamId) as Row[])
        .filter((r) => (JSON.parse(str(r.snapshot)) as { state?: string }).state === "open").map((r) => this.pipelines.get(str(r.id))),
      changed: ticked,
    }, wiring.decisions ?? null);
  }

  /**
   * The office as it stands, reconciled first: for a change that needs fresh identity (a caller just seen, a
   * placement about to be made). Reconciling is skipped while nothing it reads has changed, so this is cheap when
   * the office is settled. Reads that only show the office use `snapshot()`.
   */
  state(): WorldState {
    this.reconcile();
    return this.snapshot();
  }

  /**
   * Writes what the office learned from presence and tasks into its records: registration, last seen (at most once a
   * minute per agent), revival, adoption of new worktrees, seats in opened panes, folded leads and appointed leads. It
   * runs from the coalesced reaction (react), so after any presence, inbox or office change, and from `state()` before a
   * change that needs fresh identity. Its projection seeds the snapshot memo, so the reads after it build nothing.
   */
  reconcile(): void {
    if (this.memo?.reconciled && this.fresh(this.memo)) return;
    const built = this.build(true);
    this.remember(built, true);
  }

  /**
   * The office as the database, presence and activity show it now. Pure: it never writes, so a GET is a read. It
   * shows what the last `reconcile()` recorded; an agent seen since then is shown once the reaction reconciles it.
   * Memoised until anything it reads changes: a write on this connection (total_changes) or another one
   * (data_version), presence, an office change (onChange/invalidate), or a second passing. Frozen: callers share it.
   */
  snapshot(): WorldState {
    if (this.memo && this.fresh(this.memo)) return this.memo.state;
    return this.remember(this.build(false), false);
  }

  /** Something the snapshot reads outside the database changed (usage, a switch, a redraw): the next read builds afresh. */
  invalidate(): void {
    this.revision++;
  }

  private memo: { key: string; at: number; state: WorldState; reconciled: boolean } | null = null;
  private revision = 0;
  private changesQuery: StatementSync | null = null;
  private versionQuery: StatementSync | null = null;

  /**
   * What the snapshot depends on, read cheaply: the change counters of the database, presence, office changes, and the
   * adapter files of the repositories it showed (edited by hand, with nothing else changing).
   */
  private memoKey(repositories: readonly Repository[]): string {
    this.changesQuery ??= this.db.prepare("SELECT total_changes() AS n");
    this.versionQuery ??= this.db.prepare("PRAGMA data_version");
    const changes = (this.changesQuery.get() as Row).n;
    const version = (this.versionQuery.get() as Row).data_version;
    const live = this.source?.live() ?? [];
    const presence = live.map((a) => `${a.paneId}\0${a.harness}\0${a.sessionId}\0${a.cwd}\0${a.status}\0${a.name}\0${a.title}`).join("\n");
    const hidden = [...this.hiddenPanes()].join(",");
    const adapters = repositories.map((r) => {
      const stat = statSync(join(r.root, ADAPTER_FILE), { throwIfNoEntry: false });
      return stat ? `${stat.mtimeMs}:${stat.size}` : "";
    }).join(",");
    return `${changes}|${version}|${this.revision}|${this.source?.available() ?? false}|${hidden}|${adapters}|${presence}`;
  }

  private fresh(memo: { key: string; at: number; state: WorldState }): boolean {
    // Inside a transaction the snapshot sees writes that may still roll back, and total_changes does not go back.
    if (this.db.isTransaction) return false;
    const now = this.now().getTime();
    return now >= memo.at && now - memo.at < SNAPSHOT_MS && memo.key === this.memoKey(memo.state.repositories);
  }

  private remember(state: WorldState, reconciled: boolean): WorldState {
    freezeSnapshot(state);
    this.memo = this.db.isTransaction ? null : { key: this.memoKey(state.repositories), at: this.now().getTime(), state, reconciled };
    return state;
  }

  /** The projection of `snapshot()`; with `write`, the reconciliation of `reconcile()` too, applied as it goes. */
  private build(write: boolean): WorldState {
    const inbox = this.inbox();
    const agents = this.join(inbox.tasks, new Set(inbox.items.filter((i) => i.state === "needs_attention").map((i) => i.taskId)));
    const projectOfTask = new Map(inbox.tasks.map((t) => [t.id, inbox.projects.find((p) => p.id === t.projectId)?.name ?? null]));
    const waitedOn = new Set(inbox.items.filter((i) => i.state === "needs_attention" && i.blocking).map((i) => i.taskId));
    const rows = new Map((this.db.prepare("SELECT * FROM world_agents").all() as Row[]).map((r) => [str(r.identity), r]));
    // Protect the whole snapshot before assigning any name: an old record may return beside a newcomer.
    // Tasks also reserve their agent's name; hidden panes (during a switch) are still running.
    const present = new Set([...agents.map((a) => a.identity), ...(this.source?.live() ?? []).map(liveIdentity)]);
    const protectedIds = new Set([...present].flatMap((identity) => rows.has(identity) ? [str(rows.get(identity)!.id)] : []));
    if (write) {
      // Last seen only names records worth keeping (names.ts reuses one unseen for days): once a minute is plenty,
      // and one write for them all rather than one disk commit per visible agent.
      const now = this.now();
      const lastSeenAt = now.toISOString();
      const stale = new Date(now.getTime() - LAST_SEEN_WRITE_MS).toISOString();
      const due = [...present].flatMap((identity) => {
        const row = rows.get(identity);
        return row && !(str(row.last_seen_at) > stale) ? [row] : [];
      });
      if (due.length) this.db.prepare(`UPDATE world_agents SET last_seen_at = ? WHERE id IN (${due.map(() => "?").join(",")})`)
        .run(lastSeenAt, ...due.map((r) => str(r.id)));
      for (const row of due) row.last_seen_at = lastSeenAt;
      for (const a of agents) if (!rows.has(a.identity)) rows.set(a.identity, this.register(a.identity, rows, protectedIds));
      // Someone you removed stays out while nothing runs behind them; running again brings them back.
      for (const a of agents) {
        const row = rows.get(a.identity)!;
        if (!a.paneId) continue;
        if (row.removed || !row.ran_at) {
          row.ran_at ??= this.now().toISOString();
          row.removed = 0;
          this.db.prepare("UPDATE world_agents SET ran_at = ?, removed = 0 WHERE id = ?").run(str(row.ran_at), str(row.id));
        }
      }
    }
    // Not reconciled yet (seen since the last reaction): shown once it is, never made up here.
    for (let i = agents.length - 1; i >= 0; i--) {
      const row = rows.get(agents[i]!.identity);
      if (!row || (!agents[i]!.paneId && row.removed)) agents.splice(i, 1);
    }
    const teams = this.teams(write);

    // Working in a project's worktree puts an agent on that project, which is made for a worktree seen for the first time.
    // A worktree a team owns besides its own (a lane) puts the agent on that team instead, and is never made a project.
    if (write) for (const a of agents) {
      const row = rows.get(a.identity)!;
      const checkout = a.cwd ? this.checkout(a.cwd) : null;
      if (row.team_id || !checkout?.linked) continue;
      const team = teams.find((t) => t.path === checkout.top) ?? teams.find((t) => t.worktrees.includes(checkout.top)) ?? this.adopt(checkout, teams);
      this.db.prepare("UPDATE world_agents SET team_id = ?, role = 'member' WHERE id = ?").run(team.id, str(row.id));
      Object.assign(row, { team_id: team.id, role: "member" });
    }

    const seen = new Set(agents.map((a) => a.identity));
    if (write) {
      this.placeInOpenedPanes(agents, rows, teams);
      this.seatLeads(agents, rows, seen);
    }
    // A standing team keeps its members' desks, and a project its lead's, while they are neither running nor holding a task,
    // unless someone else runs in the same checkout: that one replaced them, so they leave (the record stays, unplaced).
    // A lead is stricter, as a standing team's lead often works in a main checkout other projects' agents run in: it leaves
    // only for a replacement on its own team. A project's offline lead is the other way round and stays while one of that
    // project's own members runs beside it, as that one may take its place and name.
    const running = new Map<string, Set<string>>();
    for (const a of agents) {
      if (!a.paneId || a.status === "offline" || !a.cwd) continue;
      const top = this.top(a.cwd);
      running.set(top, (running.get(top) ?? new Set()).add(str(rows.get(a.identity)?.team_id)));
    }
    for (const row of rows.values()) {
      const team = row.team_id ? teams.find((t) => t.id === row.team_id) : undefined;
      if (!team || row.removed || seen.has(str(row.identity)) || (!team.standing && row.role !== "lead")) continue;
      const [harness, cwd] = splitIdentity(str(row.identity));
      const beside = cwd ? running.get(this.top(cwd)) : undefined;
      if (beside && (row.role !== "lead" || team.standing === beside.has(team.id))) {
        if (write) this.db.prepare("UPDATE world_agents SET team_id = NULL, role = 'member' WHERE id = ?").run(str(row.id));
        Object.assign(row, { team_id: null, role: "member" });
        continue;
      }
      agents.push({ identity: str(row.identity), harness, cwd, status: "offline", title: null, paneId: null, taskIds: [], sessionId: null });
    }

    const sessions = new Map<string, string | null>();
    const world = agents.map(({ sessionId, ...a }): WorldAgent => {
      const row = rows.get(a.identity)!;
      sessions.set(str(row.id), sessionId);
      if (write && a.paneId && sessionId) this.recordSession(str(row.id), sessionKey(a.harness, sessionId));
      return {
        ...a,
        id: str(row.id),
        name: str(row.name),
        project: (a.cwd ? this.checkout(a.cwd)?.repoName : null) ?? projectOfTask.get(a.taskIds[0] ?? "") ?? null,
        branch: (a.cwd ? this.checkout(a.cwd)?.branch : null) ?? null,
        teamId: row.team_id ? str(row.team_id) : null,
        role: str(row.role) as AgentRole,
        waitingOnYou: a.taskIds.some((t) => waitedOn.has(t)),
        ...this.activityOf(str(row.id), a.status),
        // What the harness reported wins; its own session file is the fallback, read lazily.
        model: this.activity.modelOf(str(row.id), sessionId) ?? this.files.modelOf(a.harness, sessionId, this.now().getTime(), a.cwd),
        sessionName: this.activity.sessionNameOf(str(row.id), sessionId),
        ...this.efforts.view(a.harness, sessionId, this.now().getTime()),
        ran: Boolean(row.ran_at),
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
    if (write) this.appointLeads(world, teams, rows);
    const work = this.messages.work();
    const now = this.now().getTime();
    for (const agent of world) agent.reviewExcerpt = this.reviewFallback.forAgent(agent, world, work, teams, now);
    const switches = this.switches();

    return {
      agents: world,
      teams: teams.map((team) => ({ ...team, unpresentedCommits: team.standing ? 0 : this.unpresented.count(team.path), ...teamStatus(world.filter((a) => a.teamId === team.id)), stalled: this.leadWatch.stall(team.id), leadRoleProblem: this.leadRoleProblem(team, world), mergeInstructionProblem: this.mergeProblem(team, world) })),
      unlanded: [...this.unlanded.list()],
      messages: withOffline(this.messages.list(), world, teams),
      withFounder: withOffline(this.messages.withFounder(), world, teams),
      work,
      repositories: this.repositories(world, teams),
      herdr: this.source?.available() ? "connected" : "unavailable",
      ...(switches ? { switches: switches.view(world) } : {}),
      ...(this.usage ? { usage: this.usage.view(world.map((a) => ({ ...a, sessionId: sessions.get(a.id) ?? null })), teams) } : {}),
    };
  }

  /**
   * An agent placed nowhere that runs in a pane someone on a team opened for its crew (`inbox pane`) joins that
   * team as a member, never its lead. This comes after the worktree rules, so an agent in a project's own worktree
   * or one of its lanes stays where they put it, and the checkout it works in becomes neither a lane nor a project.
   * A record goes once an agent runs in its pane, or a day after the pane was opened.
   */
  private placeInOpenedPanes(agents: Joined[], rows: Map<string, Row>, teams: Team[]): void {
    const cutoff = new Date(this.now().getTime() - PANE_RECORD_LIFE_MS).toISOString();
    this.db.prepare("DELETE FROM pane_teams WHERE opened_at < ?").run(cutoff);
    const opened = new Map((this.db.prepare("SELECT pane_id, team_id FROM pane_teams").all() as Row[]).map((r) => [str(r.pane_id), str(r.team_id)]));
    if (!opened.size) return;
    for (const a of agents) {
      if (!a.paneId || a.status === "offline" || !opened.has(a.paneId)) continue;
      const row = rows.get(a.identity)!;
      const teamId = opened.get(a.paneId)!;
      if (!row.team_id && teams.some((t) => t.id === teamId)) {
        this.db.prepare("UPDATE world_agents SET team_id = ?, role = 'member' WHERE id = ?").run(teamId, str(row.id));
        Object.assign(row, { team_id: teamId, role: "member" });
      }
      this.db.prepare("DELETE FROM pane_teams WHERE pane_id = ?").run(a.paneId);
    }
  }

  /**
   * `inbox pane` run by `session` opened `paneId`: whoever first runs there and is placed nowhere joins the caller's
   * team. Nothing is recorded for a caller on no team.
   */
  paneOpened(session: SessionInput, paneId: unknown): { recorded: boolean } {
    if (typeof paneId !== "string" || !paneId) throw new InboxError(400, "paneOpened needs the new pane's id");
    const team = this.resolve(session).teamId;
    if (!team) return { recorded: false };
    this.db.prepare("INSERT OR REPLACE INTO pane_teams (pane_id, team_id, opened_at) VALUES (?, ?, ?)").run(paneId, team, this.now().toISOString());
    this.onChange("world");
    return { recorded: true };
  }

  /**
   * The agent running in the pane a project's first mate (or a standing team's lead) was started in is its lead, whatever
   * herdr calls it. herdr can lose the name it started the agent with, which makes it a new
   * record; the lead record left offline is folded into it, keeping its name and what was said
   * to it. A lead who is running, such as one you picked, is left alone.
   */
  private seatLeads(agents: Joined[], rows: Map<string, Row>, seen: Set<string>): void {
    const panes = this.db.prepare("SELECT id, lead_pane FROM teams WHERE lead_pane IS NOT NULL").all() as Row[];
    for (const t of panes) {
      const teamId = str(t.id);
      const running = agents.find((a) => a.paneId === str(t.lead_pane) && a.status !== "offline");
      const row = running && rows.get(running.identity);
      if (!row || (row.team_id === teamId && row.role === "lead")) continue;
      const lead = [...rows.values()].find((r) => r.team_id === teamId && r.role === "lead");
      if (lead && seen.has(str(lead.identity))) continue;
      atomic(this.db, () => this.seat(row, teamId, lead ?? null, rows));
    }
  }

  /**
   * Makes `row` the team's lead. With `fold`, the lead record it replaces goes into it: `row`
   * takes its name, and the messages, deliveries and work that were its. Call inside a transaction.
   */
  private seat(row: Row, teamId: string, fold: Row | null, rows?: Map<string, Row>): void {
    if (fold) {
      const [from, to] = [str(fold.id), str(row.id)];
      this.db.prepare("UPDATE OR IGNORE message_deliveries SET agent_id = ? WHERE agent_id = ?").run(to, from);
      this.db.prepare("DELETE FROM message_deliveries WHERE agent_id = ?").run(from);
      this.db.prepare("UPDATE messages SET from_agent_id = ? WHERE from_agent_id = ?").run(to, from);
      this.db.prepare("UPDATE work SET from_agent_id = ? WHERE from_agent_id = ?").run(to, from);
      this.db.prepare("UPDATE work SET reviewer_id = ? WHERE reviewer_id = ?").run(to, from);
      this.db.prepare("DELETE FROM world_agents WHERE id = ?").run(from);
      rows?.delete(str(fold.identity));
      row.name = fold.name;
    }
    this.db.prepare("UPDATE world_agents SET role = 'member' WHERE team_id = ? AND id != ?").run(teamId, str(row.id));
    for (const r of rows?.values() ?? []) if (r.team_id === teamId) r.role = "member";
    this.db.prepare("UPDATE world_agents SET name = ?, team_id = ?, role = 'lead' WHERE id = ?").run(str(row.name), teamId, str(row.id));
    Object.assign(row, { team_id: teamId, role: "lead" });
  }

  /** Agent id → the session key last written for it, so a snapshot writes only what changed. */
  private sessionKeys = new Map<string, string>();
  /**
   * The harness session a running agent's pane has, as herdr reports it (its agent_session), kept per agent id.
   * Only a live pane's session counts: a task's binding names a session nobody may be running.
   */
  private recordSession(agentId: string, key: string): void {
    if (this.sessionKeys.get(agentId) === key) return;
    this.db.prepare(`INSERT INTO world_agent_sessions (agent_id, session_key, seen_at) VALUES (?, ?, ?)
      ON CONFLICT (agent_id) DO UPDATE SET session_key = excluded.session_key, seen_at = excluded.seen_at`).run(agentId, key, this.now().toISOString());
    // Inside a transaction (a pipeline decision looks at the world) the write may be rolled back: remember it only once committed.
    afterCommit(this.db, () => this.sessionKeys.set(agentId, key));
  }

  /**
   * Every team with anyone on it has a lead: the one who has been on it longest, preferring someone running.
   * Someone working in one of its lanes is never appointed: they are crew, and only you make one lead.
   */
  private appointLeads(world: WorldAgent[], teams: Team[], rows: Map<string, Row>): void {
    const since = (a: WorldAgent) => str(rows.get(a.identity)?.first_seen_at);
    for (const team of teams) {
      const inLane = (a: WorldAgent) => !!a.cwd && team.worktrees.some((w) => a.cwd === w || a.cwd!.startsWith(`${w}/`));
      const members = world.filter((a) => a.teamId === team.id);
      const candidates = members.filter((a) => !inLane(a));
      if (!candidates.length || members.some((a) => a.role === "lead")) continue;
      const lead = [...candidates].sort((a, b) => Number(!a.paneId) - Number(!b.paneId) || since(a).localeCompare(since(b)))[0]!;
      // Only while the team has no lead in the database either: a lead this snapshot does not show (one lead per team is
      // a unique index, schema migration 30) is kept, never doubled.
      if (!this.db.prepare("UPDATE world_agents SET role = 'lead' WHERE id = ? AND NOT EXISTS (SELECT 1 FROM world_agents WHERE team_id = ? AND role = 'lead')")
        .run(lead.id, team.id).changes) continue;
      lead.role = "lead";
      this.newLeads.add(lead.id);
    }
  }

  /** The roots a team's lead role file is looked for in: git checkouts of the lead, the team and its lanes, then its other members. */
  private roleRoots(team: Team, agents: ReadonlyArray<Pick<WorldAgent, "cwd" | "role">>): string[] {
    const lead = agents.find((a) => a.role === "lead");
    const cwds = [lead?.cwd, team.path, ...team.worktrees, ...agents.map((a) => a.cwd)];
    return [...new Set(cwds.flatMap((c) => (c ? [this.checkout(c)?.top ?? []].flat() : [])))];
  }

  private leadRoleProblem(team: Team, world: readonly WorldAgent[]): string | null {
    const setting = { text: team.leadRole ?? "", path: team.leadRolePath ?? "" };
    return setting.path ? roleFileProblem(setting, this.roleRoots(team, world.filter((a) => a.teamId === team.id))) : null;
  }

  private mergeProblem(team: Team, world: readonly WorldAgent[]): string | null {
    const setting = { text: team.mergeInstruction ?? "", path: team.mergeInstructionPath ?? "" };
    return setting.path ? mergeFileProblem(setting, this.roleRoots(team, world.filter((a) => a.teamId === team.id))) : null;
  }

  /** The branch a checkout's work lands on: its repository's integration branch, else the main checkout's. */
  private landing(checkout: Checkout): { ref: string; name: string } {
    return landingRef(checkout.repoRoot, this.adapters.read(checkout.repoRoot, checkout.repoName).adapter?.integrationBranch ?? null);
  }

  /** Open pipeline runs of a team whose candidate is in a checkout, with the next step each still needs. */
  private openRuns(teamId: string, top: string): Array<{ id: string; head: string; next: string | null }> {
    return this.pipelines.teamView(teamId).runs
      .filter((r) => r.state === "open" && !r.archived && (r.candidate.checkout === top || r.candidate.checkout.startsWith(`${top}/`)))
      .map((r) => {
        const step = r.steps.find((x) => x.state !== "inactive" && x.state !== "done");
        return { id: r.id, head: r.candidate.head, next: step ? `${step.nodeId} (${step.state})` : null };
      });
  }

  /**
   * How to land work, for a brief: the team's merge instruction (text and file, read now) with the branch it
   * lands on when the team has one worktree to say it by. Empty when the team has none.
   */
  private mergeStart(team: Team, members: ReadonlyArray<Pick<WorldAgent, "cwd" | "role">>, lead: boolean): string {
    const setting = { text: team.mergeInstruction ?? "", path: team.mergeInstructionPath ?? "" };
    if (!setting.text && !setting.path) return "";
    const top = team.standing ? null : team.path && this.checkout(team.path);
    return mergeBrief(team.name, setting, this.roleRoots(team, members), top ? this.landing(top).name : null, lead);
  }

  /**
   * What a lead is told when it starts, for every start the office causes or sees: the founder's
   * delegation rule and its team's lead role (text and role file, read now). The only place this is
   * composed: a new project's system prompt, a takeover brief (switch.ts), `inbox team` and the notice
   * sent to someone made lead all take it from here.
   */
  leadStart(team: Team, members: ReadonlyArray<Pick<WorldAgent, "cwd" | "role">> = []): string {
    const role = effectiveRole(team.standing, { text: team.leadRole ?? "", path: team.leadRolePath ?? "" });
    return [leadBrief(team.name, role, this.roleRoots(team, members)), this.mergeStart(team, members, true)].filter(Boolean).join("\n");
  }

  /**
   * The same for an agent the office knows, or null when it does not lead a team. `cwd` is where its
   * new session runs when that is known better than the record (a takeover for a lead whose pane is gone).
   */
  leadStartFor(agentId: string, cwd?: string | null): string | null {
    const state = this.snapshot();
    const agent = state.agents.find((a) => a.id === agentId);
    const team = agent?.role === "lead" && agent.teamId ? state.teams.find((t) => t.id === agent.teamId) : null;
    return team ? this.leadStart(team, [...(cwd ? [{ cwd, role: "lead" as const }] : []), ...state.agents.filter((a) => a.teamId === team.id)]) : null;
  }

  /** Tells someone just made lead what a lead is told (the office is not there to brief a session that is already running). */
  private announceLead(agentId: string): void {
    // Only a team with a role of its own: the delegation rule alone is in every `inbox team`, and a notice for each lead
    // the service appoints by itself would be noise.
    const team = this.snapshot().agents.find((a) => a.id === agentId)?.teamId;
    const set = team ? this.leadRoles.get(team) : null;
    const merge = team ? this.mergeInstructions.get(team) : null;
    if (!set?.text && !set?.path && !merge?.text && !merge?.path) return;
    const text = this.leadStartFor(agentId);
    if (!text) return;
    this.messages.notice(agentId, withInboxPath(`You are now the lead of your team. ${text}\nRun \`inbox team\` for your crew and what waits for you.`));
  }

  /**
   * The repositories a new project can be made in: those agents work in, then the other main
   * checkouts beside them, so a repository made today shows without anyone working in it yet.
   */
  private repositories(world: WorldAgent[], teams: Team[]): Repository[] {
    const known = new Map<string, Repository>();
    for (const cwd of [...world.map((a) => a.cwd), ...teams.flatMap((t) => [t.path, ...t.worktrees])]) {
      const checkout = cwd ? this.checkout(cwd) : null;
      if (checkout && !known.has(checkout.repoRoot)) known.set(checkout.repoRoot, this.repository(checkout.repoName, checkout.repoRoot, this.checkout(checkout.repoRoot)?.branch ?? null));
    }
    const beside = new Map<string, Repository>();
    for (const parent of new Set([...known.keys()].map((root) => dirname(root)))) {
      for (const found of this.siblings(parent)) if (!known.has(found.root)) beside.set(found.root, this.repository(found.name, found.root, found.branch));
    }
    const byName = (a: Repository, b: Repository) => a.name.localeCompare(b.name);
    return [...[...known.values()].sort(byName), ...[...beside.values()].sort(byName)];
  }

  /** The main checkouts in a folder, scanned at most once per few seconds: one level, never a walk. */
  private siblings(parent: string): ReturnType<typeof checkoutsIn> {
    const now = this.now().getTime();
    const cached = this.scanned.get(parent);
    if (cached && now - cached.at < SCAN_CACHE_MS) return cached.found;
    const found = isProjectsFolder(parent) ? checkoutsIn(parent) : [];
    this.scanned.set(parent, { at: now, found });
    return found;
  }

  private repository(name: string, root: string, base: string | null): Repository {
    const { adapter, problems } = this.adapters.read(root, name);
    return { name, root, base, adapter, adapterProblems: problems };
  }

  /** A repository nobody works in yet, named by the path of its main checkout. */
  private mainCheckout(path: string | undefined): Repository | undefined {
    const checkout = path && isAbsolute(path) ? checkoutOf(path) : null;
    if (!checkout || checkout.linked || checkout.top !== path) return undefined;
    return this.repository(checkout.repoName, checkout.repoRoot, checkout.branch);
  }

  /** A worktree seen for the first time becomes a project, named after its folder. */
  private adopt(checkout: Checkout, teams: Team[]): Team {
    let name = nameFor(checkout);
    for (let n = 2; teams.some((t) => t.name.toLowerCase() === name.toLowerCase()); n++) name = `${nameFor(checkout)} ${n}`;
    const team = this.insertTeam({ name, purpose: "", handsTo: null, path: checkout.top, branch: checkout.branch, standing: false });
    teams.push(team);
    return team;
  }

  /**
   * What an agent's harness reports it doing, the model it runs and its session's name. An unknown session is
   * ignored rather than an error, since a hook must never get in an agent's way. `modelFor` is
   * asked for the model when the caller has to read it from somewhere, given the one known now.
   */
  report(session: SessionInput, events: ActivityEvent[], helperId: string | null = null, modelFor?: (known: AgentModel | null) => AgentModel | null): { ok: boolean } {
    if (!events.length && !helperId && !modelFor) return { ok: true };
    let agent: Pick<WorldAgent, "id" | "cwd">;
    try {
      agent = this.activityAgent(session);
    } catch {
      return { ok: false };
    }
    const now = this.now().getTime();
    if (helperId) this.activity.touchHelper(agent.id, helperId, now);
    let changed = false;
    for (const e of events) changed = this.activity.record(agent.id, e, now, agent.cwd) || changed;
    const sessionId = session.sessionId ?? null;
    const model = events.findLast((e) => e.kind === "model")?.model ?? modelFor?.(this.activity.modelOf(agent.id, sessionId)) ?? null;
    if (model?.id && model.label) changed = this.activity.setModel(agent.id, sessionId, model) || changed;
    const named = events.findLast((e) => e.kind === "session_name");
    if (named) changed = this.activity.setSessionName(agent.id, sessionId, typeof named.sessionName === "string" ? named.sessionName : null) || changed;
    if (sessionId && session.harness) for (const e of events) {
      if (e.kind === "effort" && e.effort) changed = this.efforts.report(session.harness, sessionId, e.effort, now) || changed;
    }
    // Seen at once by the next read; tool calls come several a second, and the office redraws at most a few times a second.
    if (changed) this.revision++;
    if (changed && !this.activityTimer) {
      this.activityTimer = setTimeout(() => {
        this.activityTimer = null;
        this.onChange("activity");
      }, 400);
      this.activityTimer.unref?.();
    }
    return { ok: true };
  }

  setEffort(agentId: string, level: unknown) {
    const agent = this.snapshot().agents.find((a) => a.id === agentId);
    const session = agent && this.join(this.inbox().tasks).find((a) => a.identity === agent.identity);
    if (!agent?.paneId || !session?.sessionId || !agent.capabilities?.changeEffort) throw new InboxError(409, "this agent has no session-only effort control");
    const result = this.efforts.request(agent.harness, session.sessionId, level, this.now().getTime());
    // Even if the integration disappears, a quiet office must redraw the unconfirmed failure.
    setTimeout(() => this.onChange("activity"), EFFORT_TIMEOUT_MS).unref();
    this.onChange("activity");
    return result;
  }

  /** The integration reports actual state and fetches only its own pending request. */
  pollEffort(session: SessionInput, report: EffortReport) {
    this.activityAgent(session);
    if (!session.harness || !session.sessionId) throw new InboxError(400, "effort control needs a session id and harness");
    this.report(session, [{ kind: "effort", effort: report }]);
    return { request: this.efforts.pending(session.harness, session.sessionId, this.now().getTime()) };
  }

  private activityOf(agentId: string, status: WorldAgent["status"]): Pick<WorldAgent, "doing" | "helpers"> {
    const { doing, helpers } = this.activity.of(agentId, this.now().getTime());
    // A tool line is only true while the agent works; herdr knows when it stopped.
    return { doing: status === "working" || status === "unknown" ? doing : null, helpers };
  }

  /** Activity and two-second effort polls need only the caller, not a drawing of the
   * whole office. Follow current presence (including duplicate identities and hidden
   * panes) and the persisted id: a harness switch can keep an id under a new identity.
   * First sightings and task-only callers still take the normal registration path. */
  private activityAgent(session: SessionInput): Pick<WorldAgent, "id" | "cwd"> {
    const live = this.join([]);
    const pane = session.paneId ?? live.find((a) => a.harness === session.harness && a.sessionId === session.sessionId)?.paneId;
    const agent = pane ? live.find((a) => a.paneId === pane) : undefined;
    if (agent) {
      const row = this.db.prepare("SELECT id FROM world_agents WHERE identity = ? AND removed = 0 AND ran_at IS NOT NULL")
        .get(agent.identity) as Row | undefined;
      if (row) return { id: str(row.id), cwd: agent.cwd };
    }
    return this.resolve(session);
  }

  /**
   * Which agent in the office a calling session is: by its herdr pane, by the session herdr
   * reports running, by harness and checkout, or by the inbox task it posted from.
   */
  resolve(session: SessionInput): WorldAgent {
    const state = this.state();
    const live = this.source?.live() ?? [];
    const pane = session.paneId ?? live.find((a) => a.harness === session.harness && a.sessionId === session.sessionId)?.paneId;
    const task = this.inbox().tasks.find((t) => t.binding.harness === session.harness && t.binding.sessionId === session.sessionId);
    const seated = pane ? state.agents.find((a) => a.paneId === pane) : undefined;
    // A pane a live agent holds is that agent's, even when the office does not seat it right now (a switch hides it):
    // the checkout's unnamed agent, or a task's, would make the caller someone else.
    const holder = !seated && pane ? live.find((a) => a.paneId === pane) : undefined;
    if (holder) throw new InboxError(409, `pane ${pane} is held by ${holder.name ?? holder.harness} but is not seated in the office right now: try again in a moment`);
    const desktop = !seated ? this.desktopSession(session) : null;
    const find = (office: WorldState) => seated
      ?? (desktop ? office.agents.find((a) => a.identity === desktopIdentity(desktop.harness, desktop.cwd, desktop.sessionId)) : undefined)
      ?? (session.harness && session.cwd ? office.agents.find((a) => a.identity === identityOf(session.harness!, session.cwd!, "")) : undefined)
      ?? (task ? office.agents.find((a) => a.taskIds.includes(task.id)) : undefined);
    let found = find(state);
    // A session known only by its task is on the floor while it calls, however old the task (OFFLINE_TASK_MS).
    if (task && !desktop && !found?.paneId) {
      const identity = found?.identity ?? identityOf(task.binding.harness, task.binding.cwd, task.binding.sessionId);
      if (this.call(identity) && !found) found = find(this.state());
    }
    if (!found) throw new InboxError(404, "the office does not know this session: run inside herdr, or post to the inbox first (a session outside herdr: inbox hello)", "unknown_session");
    if (desktop) this.spoke(desktop);
    return found;
  }

  /**
   * Sessions known only by their task that called the office (resolve), by identity: such a session stays on the
   * floor for OFFLINE_TASK_MS after its last call, however old its task. In memory: after a restart it is back on
   * its next call. True when this changes who is on the floor.
   */
  private called = new Map<string, number>();
  private call(identity: string): boolean {
    const now = this.now().getTime();
    for (const [id, at] of this.called) if (now - at >= OFFLINE_TASK_MS) this.called.delete(id);
    const fresh = !this.called.has(identity);
    this.called.set(identity, now);
    if (fresh) this.revision++;
    return fresh;
  }

  /** Every session outside herdr that said hello. */
  private desktopSessions(): Array<{ harness: Harness; sessionId: string; cwd: string; lastSpokeAt: string; listening: boolean }> {
    const now = this.now().getTime();
    return (this.db.prepare("SELECT harness, session_id, cwd, last_spoke_at, listener_seen_at FROM desktop_sessions ORDER BY registered_at").all() as Row[])
      .map((r) => ({ harness: str(r.harness) as Harness, sessionId: str(r.session_id), cwd: str(r.cwd), lastSpokeAt: str(r.last_spoke_at),
        listening: r.listener_seen_at != null && now - Date.parse(str(r.listener_seen_at)) < DESKTOP_LISTENER_FRESH_MS }));
  }

  /**
   * `POST /api/agent/messages`: the office messages waiting for a calling session outside herdr, claimed for it
   * (messages.ts `pending`). Collecting them live keeps a desktop session running in the office; a session herdr runs
   * gets nothing here, as its messages are typed into its pane.
   */
  collectMessages(session: SessionInput, mode: "live" | "boundary" | "pull"): PendingMessage[] {
    const agent = this.resolve(session);
    if (agent.paneId) return [];
    const desktop = mode === "live" ? this.desktopSession(session) : null;
    if (desktop) {
      this.db.prepare("UPDATE desktop_sessions SET listener_seen_at = ? WHERE harness = ? AND session_id = ?").run(this.now().toISOString(), desktop.harness, desktop.sessionId);
      if (!desktop.listening) this.onChange("world");
    }
    const state = this.snapshot();
    return this.messages.pending(state.agents.find((a) => a.id === agent.id) ?? agent, state);
  }

  /** `POST /api/agent/messages/ack`: the calling session settles a message it collected. */
  acknowledgeMessage(session: SessionInput, ref: string, error?: string): MessageAck {
    return this.messages.acknowledge(this.resolve(session), ref, error);
  }

  private desktopSession(session: SessionInput): { harness: Harness; sessionId: string; cwd: string; lastSpokeAt: string; listening: boolean } | null {
    if (!session.harness || !session.sessionId) return null;
    return this.desktopSessions().find((d) => d.harness === session.harness && d.sessionId === session.sessionId) ?? null;
  }

  /** Notes that a desktop session called the office now (at most every few seconds: hooks call often). */
  private spoke(d: { harness: Harness; sessionId: string; lastSpokeAt: string }): void {
    const now = this.now();
    if (now.getTime() - Date.parse(d.lastSpokeAt) < SPOKE_WRITE_MS) return;
    this.db.prepare("UPDATE desktop_sessions SET last_spoke_at = ? WHERE harness = ? AND session_id = ?").run(now.toISOString(), d.harness, d.sessionId);
  }

  /**
   * When an agent that is a desktop session (said hello, no herdr pane) last called the office; null for anyone else.
   * The office never starts, replaces or offers to replace such a session as a team's lead: it is idle between turns, not gone.
   */
  desktopSpoke(agent: Pick<WorldAgent, "identity" | "paneId">): string | null {
    if (agent.paneId) return null;
    return this.desktopSessions().find((d) => desktopIdentity(d.harness, d.cwd, d.sessionId) === agent.identity)?.lastSpokeAt ?? null;
  }

  /**
   * `POST /api/agent/hello`: makes a session outside herdr (a Claude Code desktop session) known to the office
   * without an inbox task. It is placed by the usual rules: one in a linked worktree joins or adopts that worktree's
   * project. A session herdr runs is left as it is. Any other is a desktop session: an agent of its own keyed by its
   * session id (never merged with a herdr agent or another desktop session in the same folder; its tasks are its own),
   * which stays known, and is never replaced as a lead, once its tasks are gone.
   */
  hello(session: SessionInput): { agentId: string; name: string; team: { id: string; name: string; path: string | null; branch: string | null } | null } {
    const me = this.helloAgent(session);
    const team = me.teamId ? this.snapshot().teams.find((t) => t.id === me.teamId) : undefined;
    return { agentId: me.id, name: me.name, team: team ? { id: team.id, name: team.name, path: team.path, branch: team.branch } : null };
  }

  private helloAgent(session: SessionInput): WorldAgent {
    if (!session.harness || !session.sessionId || !session.cwd || !isAbsolute(session.cwd)) {
      throw new InboxError(400, "hello needs the session's harness, session id and full working folder", "invalid_request");
    }
    if (!this.desktopSession(session)) {
      // A session herdr runs is already known by its pane; hello leaves it as it is.
      const live = this.source?.live() ?? [];
      if (session.paneId || live.some((a) => a.harness === session.harness && a.sessionId === session.sessionId)) return this.resolve(session);
      // Anyone else is a desktop session: an agent of its own, keyed by its session id, never one found by its folder,
      // which may be a herdr agent's or another desktop session's.
      const at = this.now().toISOString();
      this.db.prepare("INSERT INTO desktop_sessions (harness, session_id, cwd, registered_at, last_spoke_at) VALUES (?, ?, ?, ?, ?)")
        .run(session.harness, session.sessionId, session.cwd, at, at);
      // Saying hello is running again: someone you removed comes back, as one that runs in herdr does.
      this.db.prepare("UPDATE world_agents SET removed = 0 WHERE identity = ?").run(desktopIdentity(session.harness, session.cwd, session.sessionId));
      this.onChange("world");
    }
    return this.resolve(session);
  }

  /**
   * `POST /api/agent/team/create`: a project made by a session outside herdr, which leads it itself. The worktree and
   * branch are made as `createTeam` makes them (beside the main checkout of the caller's repository, a new branch from
   * the main checkout's branch, the same name rules); through herdr when it runs (a workspace opens there, with no
   * agent in it), else with git directly. The caller is registered as hello does and seated as lead. No lead is started,
   * and the office never replaces this one (leadwatch.ts).
   */
  async createDesktopTeam(session: SessionInput, input: { name: string; purpose?: string }): Promise<{ team: { id: string; name: string; path: string; branch: string } }> {
    const cwd = session.cwd;
    const checkout = cwd && isAbsolute(cwd) ? checkoutOf(cwd) : null;
    if (!checkout) throw new InboxError(400, `${cwd ?? "the session's folder"} is not in a git repository`, "not_a_repository");
    const name = this.teamName(input.name, null);
    const purpose = input.purpose?.trim() ?? "";
    const place = placeFor(checkout.repoRoot, name);
    if (!place) throw new InboxError(400, "start the project's name with a letter", "invalid_name");
    if (existsSync(place.path)) throw new InboxError(409, `${place.path} already exists`, "folder_exists");
    let branchTaken = false;
    try { git(checkout.repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${place.branch}`]); branchTaken = true; } catch { /* no such branch */ }
    if (branchTaken) throw new InboxError(409, `the branch ${place.branch} already exists in ${checkout.repoRoot}`, "branch_exists");
    const me = this.helloAgent(session);
    const base = checkoutOf(checkout.repoRoot)?.branch ?? null;
    let alsoOpened: string[] = [];
    if (this.source?.available()) {
      try {
        ({ alsoOpened = [] } = await this.source.createWorktree(checkout.repoRoot, { path: place.path, branch: place.branch, base, label: name }));
      } catch (err) {
        throw new InboxError(502, `herdr could not make the worktree: ${(err as Error).message}`);
      }
    } else {
      try {
        await gitWorktreeAdd(checkout.repoRoot, place.path, place.branch, base);
      } catch (err) {
        throw new InboxError(502, `git could not make the worktree: ${(err as Error).message}`);
      }
    }
    const team = this.insertTeam({ name, purpose, handsTo: null, path: checkoutOf(place.path)?.top ?? place.path, branch: place.branch, standing: false });
    for (const workspace of alsoOpened) this.recordWorkspace(workspace, team.id, checkout.repoRoot);
    atomic(this.db, () => {
      this.db.prepare("UPDATE world_agents SET role = 'member' WHERE team_id = ? AND id != ?").run(team.id, me.id);
      this.db.prepare("UPDATE world_agents SET team_id = ?, role = 'lead' WHERE id = ?").run(team.id, me.id);
    }, { onCommit: () => this.onChange("world") });
    return { team: { id: team.id, name: team.name, path: team.path!, branch: place.branch } };
  }

  /**
   * The office telling a project's lead something it saw, such as a headless browser left running.
   * False when the project has no lead to tell.
   */
  tellLead(teamId: string, text: string): boolean {
    const lead = this.snapshot().agents.find((a) => a.teamId === teamId && a.role === "lead");
    if (!lead) return false;
    this.messages.notice(lead.id, text);
    return true;
  }

  crewTree(): CrewTreeStore {
    if (!this.crew) throw new InboxError(404, "this service has no crew tree");
    return this.crew;
  }

  /**
   * What `inbox team` prints. `text` is everything, in reading order. `state` is what `inbox team` prints by default
   * (who the agent is, its team, its members, what waits for it, the pipeline line, the other teams, and where the rest
   * is); `brief` is the rest, which `inbox team --brief` prints: the role, merge instruction, crew guide and how to reach people.
   */
  brief(session: SessionInput): TeamBrief {
    const me = this.resolve(session);
    const state = this.snapshot();
    const agents = new Map(state.agents.map((a) => [a.id, a]));
    const teams = new Map(state.teams.map((t) => [t.id, t]));
    const team = me.teamId ? teams.get(me.teamId) ?? null : null;
    // The name herdr knows each running agent by, which `herdr agent prompt` and `inbox say` also take.
    const herdrNames = new Map((this.source?.live() ?? []).flatMap((l) => (l.name ? [[l.paneId, l.name] as const] : [])));
    const status = (a: WorldAgent) => {
      const holds = this.standingHolds(a);
      const waiting = holds.length ? this.messages.waitingFor(a.id) : 0;
      const standing = holds.length ? `, the standing ${holds.join(" and ")} session: do not close it${waiting ? `; ${waiting} ${waiting === 1 ? "message waits" : "messages wait"} for it` : ""}` : "";
      const herdr = a.paneId ? herdrNames.get(a.paneId) : undefined;
      const known = herdr && herdr.toLowerCase() !== a.name.toLowerCase() ? ` (herdr ${herdr})` : "";
      return `${a.name}${known}${a.role === "lead" ? " (lead)" : ""}: ${a.status}${a.doing ? `, ${a.doing}` : ""}${standing}`;
    };
    const lines: string[] = [];
    const current: string[] = [];
    const rest: string[] = [];
    const put = (into: string[], line: string) => { lines.push(line); into.push(line); };
    put(current, `You are ${me.name} (${me.harness}${me.cwd ? `, ${me.cwd}` : ""}).`);
    for (const stall of this.leadWatch.all().filter((st) => st.blockingAgentIds.includes(me.id))) {
      const minutes = (iso: string) => Math.floor((this.now().getTime() - Date.parse(iso)) / 60_000);
      if (stall.leadLastSpokeAt) {
        put(current, `${stall.teamName}'s lead ${stall.leadName ?? ""} works outside herdr (a desktop session) and last spoke to the office ${minutes(stall.leadLastSpokeAt)} min ago: what you are waiting on from it has waited ${minutes(stall.since)} min. It is not replaced; it answers when it next takes a turn.`);
        continue;
      }
      put(current, `${stall.teamName} has no lead online${stall.leadName ? ` (${stall.leadName} is offline)` : ""}: what you are waiting on from it has waited ${Math.floor((this.now().getTime() - Date.parse(stall.since)) / 60_000)} min. The founder has been asked to make someone there lead.`);
    }
    if (!team) {
      put(current, "You are not on a project: you work straight for the founder.");
    } else {
      const lead = state.agents.find((a) => a.teamId === team.id && a.role === "lead");
      put(current, team.standing ? `Team: ${team.name}, a standing team.` : `Project: ${team.name}, in the worktree ${team.path} (branch ${team.branch ?? "unknown"}).`);
      const part = team.standing
        ? me.role === "lead" ? `${this.leadStart(team, state.agents.filter((a) => a.teamId === team.id))}\n${STANDING_CREW_START} Choose each member's harness and model by the founder's crew guide: \`inbox crew\`.\nDivide the work among your crew and keep them moving, and while the founder has not answered, continue with what does not depend on it and only prepare a recommendation, since only their answer is approval.` : `${lead ? lead.name : "Its lead"} leads it and divides the work; take yours from them.`
        : me.role === "lead" ? `Your office name is ${me.name}. ${firstMate(this.leadStart(team, state.agents.filter((a) => a.teamId === team.id)))}` : `${lead ? lead.name : "Its first mate"} is its first mate: take your work from them and report back with \`inbox say ${lead?.name ?? "NAME"} "…"\`, not to the founder.`;
      put(rest, withInboxPath(part));
      // Its first line is the pipeline itself; the run and its steps follow, and `inbox pipeline status` shows them.
      const pipeline = this.pipelines.brief(team.id, me.id);
      const [pipelineLine = "", ...pipelineRest] = pipeline.split("\n");
      lines.push(pipeline);
      current.push(pipelineRest.length ? `${pipelineLine} Run and steps: ${inboxCommand("pipeline status")}` : pipelineLine);
      if (pipelineRest.length) rest.push(pipelineRest.join("\n"));
      // A lead has it in its role brief above; the crew is given it here.
      if (me.role !== "lead") {
        const merge = this.mergeStart(team, state.agents.filter((a) => a.teamId === team.id), false);
        if (merge) put(rest, withInboxPath(merge));
      }
      if (me.role === "lead" && !team.standing && this.crew) put(rest, this.crew.text());
      if (team.purpose) put(rest, `Purpose: ${team.purpose}`);
      put(current, `On it: ${state.agents.filter((a) => a.teamId === team.id && a.id !== me.id).map(status).join("; ") || "just you"}.`);
      const next = team.handsTo ? teams.get(team.handsTo) : null;
      put(rest, next ? withInboxPath(`Finished work goes to ${next.name}: inbox handoff "title" --summary "what was done, where, how to check it"`) : "Finished work is not handed to another team.");
    }
    const toReview = state.work.filter((w) => w.state === "in_review" && w.toTeamId === me.teamId);
    for (const w of toReview) {
      put(current, `To review: work ${w.id} "${w.title}" from ${agents.get(w.fromAgentId)?.name ?? "someone"}. Verdict: ${withInboxPath(`inbox review ${w.id} accept|changes --notes "…"`)}`);
    }
    for (const w of state.work.filter((x) => x.fromAgentId === me.id)) {
      const where = teams.get(w.toTeamId)?.name ?? "a disbanded team";
      put(current, `Your handoff ${w.id} "${w.title}" to ${where}: ${w.state === "in_review" ? "under review" : w.state === "accepted" ? "accepted" : `changes requested${w.notes ? ` (${w.notes})` : ""}`}.`);
    }
    const others = state.teams.filter((t) => t.id !== team?.id);
    if (others.length) put(current, `Other projects and teams: ${others.map((t) => `${t.name}${t.purpose ? ` (${t.purpose})` : ""}`).join("; ")}.`);
    put(rest, withInboxPath('Talk to anyone, agent or team, by name: inbox say NAME "text". Messages arrive in their terminal when they are free. Answer the founder with inbox say founder "text".'));
    current.push(withInboxPath("your brief: inbox team --brief · crew guide: inbox crew"));
    return { agentId: me.id, text: lines.join("\n"), state: current.join("\n"), brief: rest.join("\n") };
  }

  /**
   * Runs after anything changed: hands queued instructions to agents that have become free,
   * and announces a team that has just become blocked. The first run only takes note of how
   * things stand, so a restart does not re-announce every team that was already stuck.
   */
  react(): Promise<void> {
    // One reaction decides at a time: a change it makes while deciding (a notice, a claim) asks for one more pass
    // after this one, never a nested one. What it then awaits (typing into panes) runs on alongside later reactions,
    // each recipient guarded by its claim, so a pane that never answers holds up nobody else.
    if (this.deciding) {
      this.reactAgain = true;
      return Promise.resolve();
    }
    this.deciding = true;
    const passes: Promise<void>[] = [];
    try {
      for (let pass = 0; pass === 0 || this.reactAgain; pass++) {
        if (pass === MAX_REACTION_PASSES) {
          console.error(`office: still changing after ${MAX_REACTION_PASSES} reactions in a row; the next change reacts again`);
          break;
        }
        this.reactAgain = false;
        passes.push(this.reactOnce());
      }
    } finally {
      this.deciding = false;
      this.reactAgain = false;
    }
    return Promise.all(passes).then(() => {});
  }

  private deciding = false;
  private reactAgain = false;

  private async reactOnce(): Promise<void> {
    const state = this.state();
    // Taken before announcing: an announcement is a change, and the set must not be announced twice.
    const leads = [...this.newLeads];
    this.newLeads.clear();
    for (const id of leads) this.announceLead(id);
    this.paneNames.sync(state);
    const changed = this.unpresented.tick(state, this.now().getTime(), (lead, text) => { this.messages.notice(lead, text); });
    const stalled = this.leadWatch.tick(state);
    // A desktop session that stopped collecting live goes offline without any call: redraw when that set changes.
    const liveDesktops = this.desktopSessions().filter((d) => d.listening).map((d) => `${d.harness}\0${d.sessionId}`).join("\n");
    const presence = liveDesktops !== this.liveDesktops;
    this.liveDesktops = liveDesktops;
    let unlanded = false;
    try { unlanded = this.unlanded.tick(state, this.now().getTime()); } catch (err) { console.error(`unlanded work: ${(err as Error).message}`); }
    if (changed || stalled || unlanded || presence) this.onChange("activity"); // redraw only; do not recursively react
    const first = this.announced === null;
    const before = this.announced ?? new Map<string, TeamStatus>();
    this.announced = new Map(state.teams.map((t) => [t.id, t.status]));
    const agents = new Map(state.agents.map((a) => [a.id, a]));
    const notices = first ? [] : state.teams.filter((t) => t.status === "blocked" && before.get(t.id) !== "blocked");
    await Promise.all([
      ...notices.map((t) => this.source?.notify(`${t.name} is blocked`, `${whyStuck(t.blockedBy.flatMap((id) => agents.get(id) ?? []))}.`).catch(() => {})),
      this.messages.deliver(state),
    ]);
    // A long busy wait is not a stuck sender: let the first free reaction deliver before
    // observing what is STILL queued, using presence reconciled by the delivery guard.
    if (this.messages.watch(this.snapshot())) this.onChange("activity");
    await this.messages.founderNotices.dispatch(this.source ? (title, body) => this.source!.notify(title, body) : null);
  }

  /** Running agents and inbox tasks, joined on their session and merged per identity. */
  private join(tasks: InboxState["tasks"], waiting: ReadonlySet<string> = NONE): Joined[] {
    const live = this.source?.live() ?? [];
    const out = new Map<string, Joined>();
    const hidden = this.hiddenPanes();
    for (const a of live) {
      if (hidden.has(a.paneId)) continue;
      const base = liveIdentity(a);
      let identity = base;
      // Two unnamed agents in one checkout are two people.
      for (let n = 2; out.has(identity); n++) identity = `${base}#${n}`;
      out.set(identity, { identity, harness: a.harness, cwd: a.cwd, status: a.status, title: a.title, paneId: a.paneId, taskIds: [], sessionId: a.sessionId });
    }
    const desktops = this.desktopSessions();
    const desktopOf = new Map(desktops.map((d) => [`${d.harness}\0${d.sessionId}`, desktopIdentity(d.harness, d.cwd, d.sessionId)]));
    const now = this.now().getTime();
    const recent = new Date(now - OFFLINE_TASK_MS).toISOString();
    for (const task of tasks) {
      // The office's own decisions (a stalled team's lead) are asked by nobody in the office.
      if (task.parked || (task.binding.harness === LEAD_WATCH_SESSION.harness && task.binding.sessionId === LEAD_WATCH_SESSION.sessionId)) continue;
      const byPane = task.presence ? [...out.values()].find((a) => a.paneId === task.presence!.paneId) : undefined;
      const known = byPane ?? out.get(desktopOf.get(`${task.binding.harness}\0${task.binding.sessionId}`) ?? identityOf(task.binding.harness, task.binding.cwd, task.binding.sessionId));
      if (!known && task.updatedAt < recent && !waiting.has(task.id) && !((this.called.get(identityOf(task.binding.harness, task.binding.cwd, task.binding.sessionId)) ?? -Infinity) > now - OFFLINE_TASK_MS)) continue;
      // A desktop session's task is its own agent's, never that of a herdr agent in the same folder.
      const identity = byPane?.identity ?? desktopOf.get(`${task.binding.harness}\0${task.binding.sessionId}`) ?? identityOf(task.binding.harness, task.binding.cwd, task.binding.sessionId);
      const agent = out.get(identity);
      if (agent) agent.taskIds.push(task.id);
      else out.set(identity, { identity, harness: task.binding.harness, cwd: task.binding.cwd, status: "offline", title: null, paneId: null, taskIds: [task.id], sessionId: task.binding.sessionId });
    }
    // A desktop session is known by its hello, the way a task's session is by its task; herdr never sees it running.
    for (const d of desktops) {
      const identity = desktopIdentity(d.harness, d.cwd, d.sessionId);
      // Collecting its messages live, it is running (free between turns); otherwise it is offline until it next does.
      const status = d.listening ? "idle" : "offline";
      const known = out.get(identity);
      if (known) known.status = status;
      else out.set(identity, { identity, harness: d.harness, cwd: d.cwd, status, title: null, paneId: null, taskIds: [], sessionId: d.sessionId });
    }
    return [...out.values()];
  }

  private register(identity: string, known: Map<string, Row>, protectedIds: ReadonlySet<string>): Row {
    const start = parseInt(agentId(identity).slice(0, 8), 16) % NAMES.length;
    const { name, retired } = allocateName([...known.values()].map((r) => ({
      id: str(r.id), name: str(r.name), teamId: r.team_id ? str(r.team_id) : null,
      removed: Boolean(r.removed), lastSeenAt: str(r.last_seen_at),
    })), protectedIds, start, this.now().getTime());
    const at = this.now().toISOString();
    const row = { id: agentId(identity), identity, name, team_id: null, role: "member", first_seen_at: at, last_seen_at: at };
    // Retiring the old display name and giving it to the newcomer are one durable change.
    // Message senders remain agent ids, never names.
    atomic(this.db, () => {
      if (retired) this.db.prepare("UPDATE world_agents SET name = ? WHERE id = ?").run(retired.name, retired.id);
      this.db.prepare("INSERT INTO world_agents (id, identity, name, role, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(row.id, identity, name, row.role, at, at);
    });
    if (retired) for (const old of known.values()) if (old.id === retired.id) old.name = retired.name;
    return row;
  }

  /** The top of the checkout a folder is in, or the folder itself when git knows nothing of it. */
  private top(cwd: string): string {
    return this.checkout(cwd)?.top ?? cwd;
  }

  /** What git says about a folder, asked again once a worktree it was in is removed; its branch is read fresh, as a checkout can switch. */
  private checkout(cwd: string): Checkout | null {
    const known = this.checkouts.get(cwd);
    if (known === undefined || (known && !existsSync(known.top))) this.checkouts.set(cwd, checkoutOf(cwd));
    const checkout = this.checkouts.get(cwd)!;
    return checkout && { ...checkout, branch: currentBranch(checkout) };
  }

  /**
   * The teams, without projects whose worktree has gone: removed outside the office, the project is over.
   * A lane whose folder has gone is let go the same way; only the record goes.
   */
  teams(write = true): Team[] {
    const lanes = new Map<string, string[]>();
    for (const r of this.db.prepare("SELECT path, team_id FROM team_worktrees ORDER BY added_at, path").all() as Row[]) {
      if (!existsSync(str(r.path))) {
        if (write) this.db.prepare("DELETE FROM team_worktrees WHERE path = ?").run(str(r.path));
        continue;
      }
      lanes.set(str(r.team_id), [...(lanes.get(str(r.team_id)) ?? []), str(r.path)]);
    }
    const teams = (this.db.prepare("SELECT * FROM teams ORDER BY standing DESC, created_at, name").all() as Row[]).map((r): Team => ({
      id: str(r.id),
      name: str(r.name),
      purpose: str(r.purpose),
      handsTo: r.hands_to == null ? null : str(r.hands_to),
      path: r.path == null ? null : str(r.path),
      branch: r.branch == null ? null : str(r.branch),
      standing: Boolean(r.standing),
      worktrees: lanes.get(str(r.id)) ?? [],
      createdAt: str(r.created_at),
      leadRole: this.leadRoles.get(str(r.id)).text,
      leadRolePath: this.leadRoles.get(str(r.id)).path,
      mergeInstruction: this.mergeInstructions.get(str(r.id)).text,
      mergeInstructionPath: this.mergeInstructions.get(str(r.id)).path,
    }));
    const gone = teams.filter((t) => t.path && !existsSync(t.path));
    if (write) for (const t of gone) this.forget(t, { reason: "missing" });
    return teams.filter((t) => !gone.includes(t));
  }

  /**
   * A new project: its own worktree beside the repository's main checkout, on a new branch from
   * the branch the main checkout is on, with a first mate started there who runs the crew. A standing
   * team given a repository gets a lead started in that repository's main checkout (`startStanding`);
   * one without is only named.
   */
  async createTeam(input: { name?: string; purpose?: string; handsTo?: string | null; repository?: string; standing?: boolean }): Promise<Team> {
    const name = this.teamName(input.name, null);
    const purpose = input.purpose?.trim() ?? "";
    const handsTo = input.handsTo ? this.team(input.handsTo).id : null;
    if (input.standing && input.repository) return this.startStanding(name, purpose, handsTo, input.repository);
    if (input.standing) {
      const team = this.insertTeam({ name, purpose, handsTo, path: null, branch: null, standing: true });
      this.onChange("world");
      return team;
    }
    const repositories = this.snapshot().repositories;
    const repository = repositories.find((r) => r.root === input.repository) ?? (repositories.length === 1 && !input.repository ? repositories[0] : undefined) ?? this.mainCheckout(input.repository);
    if (!repository) throw new InboxError(400, "pick the repository the project works in");
    if (!this.source?.available()) throw new InboxError(409, "a project gets its worktree and lead through herdr, and herdr is not running");
    const place = placeFor(repository.root, name);
    if (!place) throw new InboxError(400, "start the project's name with a letter");
    if (existsSync(place.path)) throw new InboxError(409, `${place.path} already exists`);
    const base = checkoutOf(repository.root)?.branch ?? null;
    let paneId: string;
    let alsoOpened: string[] = [];
    try {
      ({ paneId, alsoOpened = [] } = await this.source.createWorktree(repository.root, { path: place.path, branch: place.branch, base, label: name }));
    } catch (err) {
      throw new InboxError(502, `herdr could not make the worktree: ${(err as Error).message}`);
    }
    const team = this.insertTeam({ name, purpose, handsTo, path: checkoutOf(place.path)?.top ?? place.path, branch: place.branch, standing: false });
    this.db.prepare("UPDATE teams SET lead_pane = ? WHERE id = ?").run(paneId, team.id);
    for (const workspace of alsoOpened) this.recordWorkspace(workspace, team.id, repository.root);
    this.onChange("world");
    const next = handsTo ? this.team(handsTo).name : null;
    const brief = [
      `You run the project "${name}", working in this worktree (branch ${place.branch}, from ${base ?? "the main checkout"}).`,
      purpose ? `The project: ${purpose}` : "",
      firstMate(this.leadStart(team)),
      this.pipelines.brief(team.id),
      withInboxPath('`inbox team` shows your office name, your crew and what waits for you, and `inbox team --brief` this brief again; `inbox say NAME "text"` reaches anyone in the office.'),
      next ? withInboxPath(`When the work is done, hand it to ${next} for review: inbox handoff "title" --summary "what was done, where, how to check it".`) : "",
    ].filter(Boolean).join(" ");
    // The lead starts with only its brief, so herdr sees it ready for input; its first task follows as a prompt.
    // What it runs on is the crew tree's lead choice under the founder's switch; both harnesses take the brief as an appended system prompt.
    const lead = this.crew?.lead() ?? FIRST_MATE_CHOICE;
    const harness = lead.harness as Harness;
    try {
      await this.source.startAgent(paneId, `lead-${place.slug}`.slice(0, 32).replace(/-+$/, ""), harness, [...startFlags(lead), ...briefFlags(harness, place.path, brief)]);
    } catch (err) {
      // herdr gave up waiting for it to look ready, but it may be running all the same: then the project is started.
      await this.source.refresh?.().catch(() => {});
      if (!this.source.live().some((a) => a.paneId === paneId && a.harness === harness)) {
        throw new InboxError(502, `The worktree ${team.path} is made, but no first mate is running in it (herdr: ${(err as Error).message}). Start one there in herdr, or finish the project.`);
      }
    }
    if (purpose) await this.kickoff(team, paneId, `Start on the project: ${purpose}`);
    return team;
  }

  /**
   * A new lead's first task, typed once herdr sees it ready. One that cannot take it now, such as
   * a lead stopped at a question, gets it as your message instead, typed once it is free.
   */
  private async kickoff(team: Team, paneId: string, text: string): Promise<void> {
    try {
      await this.source!.prompt(paneId, text);
      return;
    } catch (err) {
      await this.source!.refresh?.().catch(() => {});
      const lead = this.state().agents.find((a) => a.paneId === paneId);
      if (!lead) throw new InboxError(502, `${team.name}'s first mate is starting but could not be given its first task (herdr: ${(err as Error).message}). Tell it in the office.`);
      this.messages.tell(lead.id, { text });
    }
  }

  /**
   * A standing team with a lead started the way a project's is (the crew tree's lead choice, the
   * inbox hook, its brief as appended system prompt, its purpose as first task), but in the
   * repository's main checkout, which it only reads: a new pane in that checkout's herdr workspace
   * when one is open, else a workspace of its own. It inherits the merge instruction of another
   * standing team in the same repository. Nothing is kept when herdr cannot open the pane or the
   * lead does not start: no team, and the pane it opened is closed.
   */
  private async startStanding(name: string, purpose: string, handsTo: string | null, root: string): Promise<Team> {
    const repository = this.snapshot().repositories.find((r) => r.root === root) ?? this.mainCheckout(root);
    if (!repository) throw new InboxError(400, "pick the repository the team's lead works in: a repository's main checkout");
    if (!this.source?.available()) throw new InboxError(409, "a standing team's lead starts through herdr, and herdr is not running");
    if (!this.source.openPane) throw new InboxError(409, "this herdr cannot open a pane for the team's lead");
    const base = checkoutOf(repository.root)?.branch ?? null;
    let paneId: string;
    try {
      paneId = await this.paneInCheckout(repository.root, `${name} lead`);
    } catch (err) {
      throw new InboxError(502, `herdr could not open a pane for the team's lead: ${(err as Error).message}`);
    }
    const merge = this.repositoryMerge(repository.root);
    const team = this.insertTeam({ name, purpose, handsTo, path: null, branch: null, standing: true });
    this.db.prepare("UPDATE teams SET lead_pane = ? WHERE id = ?").run(paneId, team.id);
    if (merge) this.mergeInstructions.set(team.id, merge);
    const started = this.team(team.id);
    this.onChange("world");
    const next = handsTo ? this.team(handsTo).name : null;
    const brief = [
      `You lead the standing team "${name}" from the repository's main checkout ${repository.root} (branch ${base ?? "unknown"}), which you only read.`,
      purpose ? `The team: ${purpose}` : "",
      standingLead(this.leadStart(started, [{ cwd: repository.root, role: "lead" }])),
      this.pipelines.brief(team.id),
      withInboxPath('`inbox team` shows your office name, your crew and what waits for you, and `inbox team --brief` this brief again; `inbox say NAME "text"` reaches anyone in the office.'),
      next ? withInboxPath(`When the work is done, hand it to ${next} for review: inbox handoff "title" --summary "what was done, where, how to check it".`) : "",
    ].filter(Boolean).join(" ");
    const lead = this.crew?.lead() ?? FIRST_MATE_CHOICE;
    const harness = lead.harness as Harness;
    try {
      await this.source.startAgent(paneId, `lead-${projectSlug(name) || "team"}`.slice(0, 32).replace(/-+$/, ""), harness, [...startFlags(lead), ...briefFlags(harness, repository.root, brief)]);
    } catch (err) {
      await this.source.refresh?.().catch(() => {});
      if (!this.source.live().some((a) => a.paneId === paneId && a.harness === harness)) {
        this.forget(started, { reason: "deleted" });
        await this.source.closePane(paneId).catch(() => {});
        throw new InboxError(502, `${name} was not made: no lead started in ${repository.root} (herdr: ${(err as Error).message}).`);
      }
    }
    if (purpose) await this.kickoff(started, paneId, `Start on the team's work: ${purpose}`);
    return this.team(team.id);
  }

  /** A new pane in the herdr workspace of a main checkout, beside one of its panes; a workspace of its own when none is open. */
  private async paneInCheckout(root: string, label: string): Promise<string> {
    const source = this.source!;
    const workspace = (await source.workspaces?.().catch(() => null))?.find((w) => !w.linked && w.checkoutPath === root);
    const beside = workspace ? (await source.panes?.().catch(() => null))?.find((p) => p.workspaceId === workspace.workspaceId)?.paneId ?? null : null;
    return source.openPane!(root, beside, label);
  }

  /** The merge instruction another standing team in the repository has, for a new one there to inherit. */
  private repositoryMerge(root: string): { text: string; path: string } | null {
    const agents = this.snapshot().agents;
    for (const t of this.teams()) {
      if (!t.standing || (!t.mergeInstruction && !t.mergeInstructionPath)) continue;
      const cwds = [t.path, ...t.worktrees, ...agents.filter((a) => a.teamId === t.id).map((a) => a.cwd)];
      if (cwds.some((c) => c && this.checkout(c)?.repoRoot === root)) return { text: t.mergeInstruction ?? "", path: t.mergeInstructionPath ?? "" };
    }
    return null;
  }

  /**
   * `inbox pane --worktree SLUG`: a crew member's own worktree, made through herdr (as a project's is,
   * so a repository hook that refuses `git worktree add` by hand does not stop it) beside the
   * repository's main checkout, on a new branch from the branch of the caller's checkout. It becomes
   * one of the caller's team's worktrees, so whoever runs there is on the team, and its pane is returned.
   */
  async openWorktree(session: SessionInput, slug: unknown): Promise<{ paneId: string; path: string; branch: string; base: string | null }> {
    if (typeof slug !== "string" || !slug.trim()) throw new InboxError(400, "name the worktree: inbox pane --worktree <slug>");
    const me = this.resolve(session);
    if (!me.teamId) throw new InboxError(409, "you are on no team, so a worktree would be nobody's: ask the founder to put you on one");
    const checkout = me.cwd ? this.checkout(me.cwd) : null;
    if (!checkout) throw new InboxError(400, `${me.cwd ?? "your folder"} is not a git checkout`);
    const place = placeFor(checkout.repoRoot, slug);
    if (!place) throw new InboxError(400, "start the worktree's name with a letter");
    if (existsSync(place.path)) throw new InboxError(409, `${place.path} already exists: pick another name`);
    if (!this.source?.available()) throw new InboxError(409, "a worktree is made through herdr, and herdr is not running");
    const base = checkout.branch;
    let created: { paneId: string; alsoOpened?: string[] };
    try {
      created = await this.source.createWorktree(checkout.repoRoot, { path: place.path, branch: place.branch, base, label: place.slug });
    } catch (err) {
      throw new InboxError(502, `herdr could not make the worktree: ${(err as Error).message}`);
    }
    const path = checkoutOf(place.path)?.top ?? place.path;
    for (const workspace of created.alsoOpened ?? []) this.recordWorkspace(workspace, me.teamId, checkout.repoRoot);
    try {
      this.addWorktree(me.teamId, path);
    } catch (err) {
      throw new InboxError(409, `the worktree ${path} and its pane ${created.paneId} are made, but it is not your team's: ${(err as Error).message}`);
    }
    return { paneId: created.paneId, path, branch: place.branch, base };
  }

  private insertTeam(t: Omit<Team, "id" | "createdAt" | "worktrees" | "leadRole" | "leadRolePath" | "leadRoleProblem" | "mergeInstruction" | "mergeInstructionPath" | "mergeInstructionProblem">): Team {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO teams (id, name, purpose, hands_to, path, branch, standing, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, t.name, t.purpose, t.handsTo, t.path, t.branch, t.standing ? 1 : 0, this.now().toISOString());
    return this.team(id);
  }

  updateTeam(id: string, patch: { name?: string; purpose?: string; handsTo?: string | null; leadRole?: string; leadRolePath?: string; mergeInstruction?: string; mergeInstructionPath?: string }): Team {
    const team = this.team(id);
    const merge: Partial<{ text: string; path: string }> = {};
    if (patch.mergeInstruction !== undefined) {
      merge.text = patch.mergeInstruction.trim();
      if (merge.text.length > MERGE_TEXT_MAX_CHARS) throw new InboxError(400, `the merge instruction is at most ${MERGE_TEXT_MAX_CHARS} characters; put a longer one in a file in the repository and set its path`);
    }
    if (patch.mergeInstructionPath !== undefined) {
      merge.path = patch.mergeInstructionPath.trim();
      if (merge.path.length > MERGE_PATH_MAX_CHARS || /[\0\r\n]/.test(merge.path)) throw new InboxError(400, "the merge instruction file is one path, such as .claude/commands/worktree-sync.md");
    }
    const role: Partial<{ text: string; path: string }> = {};
    if (patch.leadRole !== undefined) {
      role.text = patch.leadRole.trim();
      if (role.text.length > ROLE_TEXT_MAX_CHARS) throw new InboxError(400, `the lead role is at most ${ROLE_TEXT_MAX_CHARS} characters; put a longer one in a file in the repository and set its path`);
    }
    if (patch.leadRolePath !== undefined) {
      role.path = patch.leadRolePath.trim();
      if (role.path.length > ROLE_PATH_MAX_CHARS || /[\0\r\n]/.test(role.path)) throw new InboxError(400, "the lead role file is one path, such as .claude/commands/mission-control.md");
    }
    const name = patch.name === undefined ? team.name : this.teamName(patch.name, id);
    if (patch.handsTo === id) throw new InboxError(400, "a team cannot hand its work to itself");
    if (patch.handsTo) this.team(patch.handsTo);
    this.db
      .prepare("UPDATE teams SET name = ?, purpose = ?, hands_to = ? WHERE id = ?")
      .run(name, patch.purpose === undefined ? team.purpose : patch.purpose.trim(), patch.handsTo === undefined ? team.handsTo : patch.handsTo, id);
    if (role.text !== undefined || role.path !== undefined) this.leadRoles.set(id, role);
    if (merge.text !== undefined || merge.path !== undefined) this.mergeInstructions.set(id, merge);
    this.onChange("world");
    return this.team(id);
  }

  /**
   * The worktrees a team owns and the ones it could own: the other linked worktrees of the
   * repositories it and its agents work in that no team owns yet.
   */
  worktrees(id: string): { worktrees: string[]; available: string[] } {
    const team = this.team(id);
    const owned = new Set(this.teams(false).flatMap((t) => [t.path, ...t.worktrees].filter((p): p is string => !!p)));
    const roots = new Set<string>();
    const cwds = [team.path, ...team.worktrees, ...this.snapshot().agents.filter((a) => a.teamId === id).map((a) => a.cwd)];
    for (const cwd of cwds) {
      const checkout = cwd ? this.checkout(cwd) : null;
      if (checkout) roots.add(checkout.repoRoot);
    }
    const available = [...roots].flatMap(linkedWorktrees).filter((p) => !owned.has(p)).sort();
    return { worktrees: team.worktrees, available };
  }

  /**
   * Gives a team another worktree of its repository (a lane): an agent working there is on it as
   * a member. Nothing on disk changes. Refused for a worktree another team owns: merge that
   * project instead, so its agents and history come along.
   */
  addWorktree(id: string, path: unknown): Team {
    const team = this.team(id);
    if (typeof path !== "string" || !isAbsolute(path)) throw new InboxError(400, "name the worktree by its full path");
    const checkout = checkoutOf(path);
    if (!checkout) throw new InboxError(400, `${path} is not a git checkout`);
    if (!checkout.linked) throw new InboxError(400, `${checkout.top} is the repository's main checkout, not a worktree`);
    const top = checkout.top;
    const owner = this.teams().find((t) => t.path === top || t.worktrees.includes(top));
    if (owner?.id === id) throw new InboxError(409, `${team.name} already works in ${top}`);
    if (owner) {
      throw new InboxError(409, owner.path === top
        ? `${top} is ${owner.name}'s own worktree. To make it ${team.name}'s, merge ${owner.name} into ${team.name} (Edit ${owner.name}, then Merge into…).`
        : `${top} is already one of ${owner.name}'s worktrees; remove it there first`);
    }
    const repo = this.repoOf(team);
    if (repo && repo !== checkout.repoRoot) throw new InboxError(409, `${top} is in another repository than ${team.name}'s (${repo})`);
    this.db.prepare("INSERT INTO team_worktrees (path, team_id, added_at) VALUES (?, ?, ?)").run(top, id, this.now().toISOString());
    this.onChange("world");
    return this.team(id);
  }

  /** Lets a team's lane go. Only the record goes: the folder, its branch and whoever works there are left as they are. */
  removeWorktree(id: string, path: unknown): Team {
    const team = this.team(id);
    if (typeof path !== "string" || !team.worktrees.includes(path)) {
      throw new InboxError(team.path === path ? 409 : 404, team.path === path ? `${path} is ${team.name}'s own worktree; finish the project to remove it` : `${team.name} has no worktree ${String(path)}`);
    }
    this.db.prepare("DELETE FROM team_worktrees WHERE path = ? AND team_id = ?").run(path, id);
    this.onChange("world");
    return this.team(id);
  }

  /**
   * Folds a project into another team: its worktree (and its lanes) become the target's lanes, its
   * agents join the target as members, and what was said to it, handed over by it or to it follows.
   * Then the project is forgotten. Unlike finishing, nothing on disk is touched: no worktree,
   * branch, pane or process. Refused while work waits for its review, or for a standing team whose
   * lanes would be left without a team.
   */
  mergeTeam(id: string, into: unknown): { ok: true; note: string; team: Team } {
    const source = this.team(id);
    if (typeof into !== "string" || !into) throw new InboxError(400, "pick the project or team to merge into");
    const target = this.team(into);
    if (target.id === source.id) throw new InboxError(400, `${source.name} cannot be merged into itself`);
    const waiting = this.db.prepare("SELECT title FROM work WHERE to_team_id = ? AND state = 'in_review'").all(id) as Row[];
    if (waiting.length) {
      throw new InboxError(409, `${source.name} still has work to review (${waiting.map((w) => `"${str(w.title)}"`).join(", ")}). Its agents would lose track of it: review it first, then merge.`);
    }
    if (source.standing && source.worktrees.length) {
      throw new InboxError(409, `${source.name} is a standing team with worktrees of its own (${source.worktrees.join(", ")}). Remove them from ${source.name} first, or add them to ${target.name}, so none is left without a team.`);
    }
    const moving = [source.path, ...source.worktrees].filter((p): p is string => !!p);
    const repo = this.repoOf(target);
    const elsewhere = repo ? moving.find((p) => { const c = this.checkout(p); return c && c.repoRoot !== repo; }) : undefined;
    if (elsewhere) throw new InboxError(409, `${elsewhere} is in another repository than ${target.name}'s (${repo}), so it cannot be one of its worktrees`);
    const members = this.state().agents.filter((a) => a.teamId === id).map((a) => a.name);
    const at = this.now().toISOString();
    atomic(this.db, () => {
      this.db.prepare("DELETE FROM team_worktrees WHERE team_id = ?").run(id);
      for (const p of moving) this.db.prepare("INSERT INTO team_worktrees (path, team_id, added_at) VALUES (?, ?, ?)").run(p, target.id, at);
      this.db.prepare("UPDATE world_agents SET team_id = ?, role = 'member' WHERE team_id = ?").run(target.id, id);
      this.db.prepare("UPDATE messages SET team_id = ? WHERE team_id = ?").run(target.id, id);
      this.db.prepare("UPDATE work SET from_team_id = ? WHERE from_team_id = ?").run(target.id, id);
      this.db.prepare("UPDATE work SET to_team_id = ? WHERE to_team_id = ?").run(target.id, id);
      this.db.prepare("UPDATE teams SET hands_to = NULL WHERE hands_to = ? AND id = ?").run(id, target.id);
      this.db.prepare("UPDATE teams SET hands_to = ? WHERE hands_to = ?").run(target.id, id);
      // Its runs stay its own, archived and listed in the target's Runs: never the target's to deliver.
      this.pipelines.archiveTeam(id, { reason: "merged", teamName: source.name, mergedInto: { teamId: target.id, teamName: target.name } });
      this.db.prepare("DELETE FROM teams WHERE id = ?").run(id);
    }, { onCommit: () => this.onChange("world") });
    const where = moving.length ? ` ${moving.map((p) => basename(p)).join(" and ")} ${moving.length === 1 ? "is" : "are"} now ${target.name}'s, left on disk as ${moving.length === 1 ? "it was" : "they were"}.` : "";
    const who = members.length ? ` ${members.join(", ")} ${members.length === 1 ? "joins" : "join"} ${target.name} as ${members.length === 1 ? "a member" : "members"}.` : "";
    return { ok: true, note: `${source.name} is merged into ${target.name}.${where}${who}`, team: this.team(target.id) };
  }

  /** The repository a team works in, from its worktree or its lanes; null for a standing team without lanes. */
  private repoOf(team: Team): string | null {
    for (const p of [team.path, ...team.worktrees]) {
      const checkout = p ? this.checkout(p) : null;
      if (checkout) return checkout.repoRoot;
    }
    return null;
  }

  /** Agents address teams by name, so two teams never share one. */
  private teamName(value: string | undefined, id: string | null): string {
    const name = value?.trim();
    if (!name) throw new InboxError(400, "a project needs a name");
    if (this.teams().some((t) => t.id !== id && t.name.toLowerCase() === name.toLowerCase())) throw new InboxError(409, `there is already a project or team called ${name}`, "name_taken");
    return name;
  }

  /**
   * Finishes a project: closes what is the project's in herdr and removes the worktree, and its
   * branch once that is merged (an unmerged branch is kept, so no commit is lost). It refuses
   * while someone is working there, and before closing anything while work has not landed:
   * anything uncommitted, or commits its integration branch lacks. Then the project's lead (or,
   * without one, whoever works in the worktree) is told to land it. `force` finishes past
   * unlanded commits only, keeping the branch; uncommitted changes always refuse. In herdr it
   * closes the panes the office knows are the team's (lead, crew, panes opened for them), every
   * pane working in the worktree, and the workspaces that leaves empty or that herdr opened
   * beside the worktree when the office made it (`finish-cleanup.ts`); the result and a
   * notice to the founder list what was closed and what was left. A standing team is
   * disbanded: its members go back to the lounge. Its lanes are never removed, only let go.
   */
  async deleteTeam(id: string, opts: { force?: boolean } = {}): Promise<{ ok: true; note: string; closed: string[]; left: string[] }> {
    const team = this.team(id);
    if (this.db.prepare("SELECT 1 FROM work WHERE to_team_id = ? AND state = 'in_review'").get(id)) {
      throw new InboxError(409, `${team.name} still has work under review`);
    }
    const checkout = team.path ? checkoutOf(team.path) : null;
    if (!checkout) {
      // Its worktree is gone, but the panes and workspace it had may not be.
      let cleanup: FinishCleanup | null = null;
      const nothing = { closed: [] as string[], left: [] as string[] };
      if (!team.standing && team.path) {
        if (this.source?.available()) {
          cleanup = await FinishCleanup.plan(this.source, this.finishScope(team, team.path, null));
          if (!cleanup.refusal) { await cleanup.closePanes().catch((err) => cleanup!.left.push(`its panes could not be closed: ${(err as Error).message}`)); await this.closeWorkspaces(team, cleanup); }
          else cleanup.left.push(`nothing was closed: ${cleanup.refusal}`);
        } else nothing.left.push("herdr is not running, so none of its panes or workspaces was looked at");
      }
      const done = cleanup ?? nothing;
      const result = { closed: done.closed, left: done.left };
      const detail = cleanup ? cleanup.summary() : result.left.length ? ` Left in herdr: ${result.left.join("; ")}.` : "";
      this.forget(team, { reason: "deleted" });
      const note = `${team.standing ? `${team.name} is disbanded.` : `${team.name} is finished; its worktree was already gone.`}${detail}`;
      if (!team.standing) this.tellFounder(team, note);
      return { ok: true, note, ...result };
    }
    const working = this.state().agents.filter((a) => a.teamId === id && a.status === "working");
    if (working.length) throw new InboxError(409, `${working.map((a) => a.name).join(" and ")} ${working.length === 1 ? "is" : "are"} still working on ${team.name}`);
    const inside = (cwd: string | null) => cwd === checkout.top || !!cwd?.startsWith(`${checkout.top}/`);
    const landing = landingRef(checkout.repoRoot, this.adapters.read(checkout.repoRoot, checkout.repoName).adapter?.integrationBranch ?? null);
    const changes = uncommitted(checkout.top);
    const ahead = notLanded(checkout.repoRoot, checkout.top, landing.ref);
    if (changes || (ahead && !opts.force)) this.refuseUnlanded(team, checkout, inside, landing.name, changes, ahead);
    if (!this.source?.available()) throw new InboxError(409, `herdr closes the project's agents and removes its worktree, and herdr is not running: nothing was closed or removed, and ${team.name}'s panes and workspaces stay as they are`);
    // The team's own worktree is the only folder whose panes are the team's by place; a main checkout is shared.
    const top = checkout.linked ? checkout.top : null;
    const cleanup = await FinishCleanup.plan(this.source, this.finishScope(team, top, checkout.repoRoot));
    if (cleanup.refusal) throw new InboxError(409, `${team.name} cannot be finished: ${cleanup.refusal}`);
    const inLane = (cwd: string | null) => team.worktrees.some((l) => cwd === l || !!cwd?.startsWith(`${l}/`));
    for (const a of this.state().agents.filter((x) => (top && inside(x.cwd)) || (x.teamId === id && !inLane(x.cwd))).filter((x) => x.paneId)) {
      const why = this.standingGuard(a);
      if (why) throw new InboxError(409, `${team.name} cannot be finished: ${why}`);
    }
    let stopped: string[] = [];
    try {
      await cleanup.closePanes();
      if (top) {
        // Whatever still runs there (a dev server outlives its pane) would keep writing into the folder being removed.
        const left = await processesIn(checkout.top);
        await stopProcesses(left);
        stopped = [...new Set(left.map((p) => p.command))];
        await this.source.removeWorktree(checkout.repoRoot, checkout.top);
      }
    } catch (err) {
      throw new InboxError(502, `herdr could not remove ${checkout.top}: ${(err as Error).message}`);
    }
    await this.closeWorkspaces(team, cleanup);
    const branch = team.branch ?? checkout.branch;
    // A branch with commits not on the integration branch stays, even when the main checkout has them.
    const deleted = top && branch && !ahead ? deleteMergedBranch(checkout.repoRoot, branch) : false;
    this.forget(team, { reason: "deleted" });
    const about = !branch || !top ? "" : deleted ? ` Branch ${branch} was merged and is deleted.`
      : ahead ? ` Branch ${branch} is kept: ${count(ahead, "commit is", "commits are")} not on ${landing.name} yet.` : ` Branch ${branch} is kept; its commits are on ${landing.name}.`;
    const also = stopped.length ? ` Stopped what was still running there: ${stopped.join(", ")}.` : "";
    const note = `${team.name} is finished and ${checkout.top} ${top ? "removed" : "kept (it is the repository's main checkout)"}.${also}${about}${cleanup.summary()}`;
    this.tellFounder(team, cleanup.onlyWorktree() ? `${team.name} is finished: ${top ? "its worktree removed" : "its folder kept"}${cleanup.closed.length ? `, ${count(cleanup.closed.length, "pane")} closed` : ""}.` : note);
    return { ok: true, note, closed: cleanup.closed, left: cleanup.left };
  }

  /** The records finishing `team` goes by: what the office knows is its own in herdr. */
  private finishScope(team: Team, top: string | null, repoRoot: string | null): FinishScope {
    const state = this.state();
    return {
      team: { id: team.id, name: team.name },
      top,
      repoRoot,
      lanes: team.worktrees,
      agents: state.agents.map((a) => ({ name: a.name, teamId: a.teamId, role: a.role, paneId: a.paneId, cwd: a.cwd })),
      teamNames: new Map(state.teams.map((t) => [t.id, t.name])),
      leadPane: (this.db.prepare("SELECT lead_pane FROM teams WHERE id = ?").get(team.id) as Row | undefined)?.lead_pane as string | null ?? null,
      openedPanes: (this.db.prepare("SELECT pane_id, team_id FROM pane_teams").all() as Row[]).map((r) => ({ paneId: str(r.pane_id), teamId: str(r.team_id) })),
      openedWorkspaces: (this.db.prepare("SELECT workspace_id, team_id, repo_root FROM office_workspaces").all() as Row[]).map((r) => ({ workspaceId: str(r.workspace_id), teamId: str(r.team_id), repoRoot: str(r.repo_root) })),
      ownPane: process.env.HERDR_PANE_ID || null,
    };
  }

  /** Closes the workspaces finishing leaves empty or that the office opened, then hands one still shared on to the repository's other projects. */
  private async closeWorkspaces(team: Team, cleanup: FinishCleanup): Promise<void> {
    const { handOn } = await cleanup.closeWorkspaces();
    for (const { workspaceId, repoRoot } of handOn) {
      for (const other of this.teams()) if (other.id !== team.id && !other.standing && this.repoOf(other) === repoRoot) this.recordWorkspace(workspaceId, other.id, repoRoot);
    }
  }

  private recordWorkspace(workspaceId: string, teamId: string, repoRoot: string): void {
    this.db.prepare("INSERT OR IGNORE INTO office_workspaces (workspace_id, team_id, repo_root, opened_at) VALUES (?, ?, ?, ?)").run(workspaceId, teamId, repoRoot, this.now().toISOString());
  }

  /** A line in the founder's messages saying what finishing closed and left, since the dialog that showed it is gone. */
  private tellFounder(team: Team, note: string): void {
    atomic(this.db, () => this.messages.founderNotices.record(`${team.name} is finished`, note, [], this.now().getTime()), { onCommit: () => this.onChange("world") });
  }

  /**
   * Refuses to finish a project whose work has not landed, after telling its lead (or, without
   * one, whoever works in its worktree) to land it: an ordinary office message, once per attempt,
   * and not again while the same one still waits to be delivered.
   */
  private refuseUnlanded(team: Team, checkout: Checkout, inside: (cwd: string | null) => boolean, landing: string, changes: number, ahead: number): never {
    const state = this.state();
    const lead = state.agents.find((a) => a.teamId === team.id && a.role === "lead");
    const told = lead ? [lead] : state.agents.filter((a) => inside(a.cwd));
    const them = changes + ahead === 1 ? "it" : "them";
    const unlanded = [changes ? `${count(changes, "uncommitted change")} in ${checkout.top}` : "", ahead ? `${count(ahead, "commit")} not on ${landing}` : ""].filter(Boolean).join(" and ");
    const notice = withInboxPath(`The founder wants to finish ${team.name}, but its work has not landed: ${unlanded}. `
      + `Commit and land ${them} on ${landing} the usual way (through the project's pipeline), then tell the founder it is ready to finish with \`inbox say founder\`.`);
    const pending = this.db.prepare(`SELECT 1 FROM messages m JOIN message_deliveries d ON d.message_id = m.id
      WHERE m.from_office = 1 AND m.text = ? AND d.agent_id = ? AND d.state IN ('queued', 'sending')`);
    for (const a of told) if (!pending.get(notice, a.id)) this.messages.notice(a.id, notice);
    const away = told.filter((a) => !a.paneId).length;
    const who = !told.length ? " No agent is there to tell."
      : ` ${told.map((a) => a.name).join(" and ")} ${told.length === 1 ? "was" : "were"} told to land ${them} on ${landing}${away === told.length ? " (offline: it waits for them)" : away ? " (it waits for whoever is offline)" : ""}.`;
    const why = changes ? `${unlanded}: commit and land ${them} first.` : `${unlanded}: land ${them} first, or finish anyway and keep the branch.`;
    throw new InboxError(409, `${team.name} is not finished: ${why}${who}`, changes ? "finish_uncommitted" : "finish_unlanded");
  }

  /**
   * Removes a team; anyone still on it goes back to the lounge with their name and face. Its
   * pipeline runs stay, archived: a team going (even a checkout seen missing) never erases history.
   */
  private forget(team: Team, why: { reason: "deleted" | "missing" }): void {
    const forget = () => {
      this.pipelines.archiveTeam(team.id, { reason: why.reason, teamName: team.name });
      this.db.prepare("UPDATE world_agents SET team_id = NULL, role = 'member' WHERE team_id = ?").run(team.id);
      this.db.prepare("DELETE FROM teams WHERE id = ?").run(team.id);
    };
    // teams() can be read inside another transaction: then this is a savepoint in it, announced after its commit.
    atomic(this.db, forget, { onCommit: () => this.onChange("world") });
  }

  /** Renames an agent, or seats it in a team. A team has at most one lead. */
  /**
   * `takeName`: making it the lead also folds in the lead it replaces, which must not be running:
   * it takes that lead's name and what was said to it, and the old record goes.
   */
  updateAgent(id: string, patch: { name?: string; teamId?: string | null; role?: string; takeName?: boolean }): WorldAgent {
    const row = this.db.prepare("SELECT * FROM world_agents WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new InboxError(404, `no agent ${id}`);
    if (patch.takeName) return this.takeOver(row);
    if (patch.name !== undefined && !patch.name.trim()) throw new InboxError(400, "an agent needs a name");
    if (patch.name?.trim().toLowerCase() === FOUNDER) throw new InboxError(400, `"${FOUNDER}" is how agents address you`);
    if (patch.name !== undefined && (this.db.prepare("SELECT id, name FROM world_agents WHERE id != ?").all(id) as Row[])
      .some((other) => str(other.name).toLowerCase() === patch.name!.trim().toLowerCase())) {
      throw new InboxError(409, `there is already an agent called ${patch.name.trim()}`);
    }
    if (patch.teamId) this.team(patch.teamId);
    if (patch.role !== undefined && patch.role !== "lead" && patch.role !== "member") throw new InboxError(400, `role must be lead or member`);
    const teamId = patch.teamId === undefined ? (row.team_id ? str(row.team_id) : null) : patch.teamId;
    const wasLead = row.role === "lead" && (row.team_id ? str(row.team_id) : null) === teamId;
    // Leaving a team drops the lead role with it.
    const role = !teamId ? "member" : patch.role ?? (patch.teamId !== undefined && patch.teamId !== row.team_id ? "member" : str(row.role));
    atomic(this.db, () => {
      if (role === "lead") this.db.prepare("UPDATE world_agents SET role = 'member' WHERE team_id = ? AND id != ?").run(teamId, id);
      this.db
        .prepare("UPDATE world_agents SET name = coalesce(?, name), team_id = ?, role = ? WHERE id = ?")
        .run(patch.name?.trim() ?? null, teamId, role, id);
    }, { onCommit: () => {
      // Someone made lead is told what a lead is told, once it is so, however the founder or the office made it so.
      if (role === "lead" && !wasLead) this.announceLead(id);
      this.onChange("world");
    } });
    return this.agent(id);
  }

  /**
   * Gives an agent a name only it may hold, a standing lane's (panenames.ts): whoever has it now,
   * running or a kept record, gets a newcomer's name instead, in the same durable change.
   */
  claimName(id: string, name: string): void {
    const rows = this.db.prepare("SELECT * FROM world_agents").all() as Row[];
    const records = rows.map((r) => ({ id: str(r.id), name: str(r.name), teamId: r.team_id ? str(r.team_id) : null, removed: Boolean(r.removed), lastSeenAt: str(r.last_seen_at) }));
    const kept = new Set(records.map((r) => r.id));
    atomic(this.db, () => {
      for (const other of rows.filter((r) => str(r.id) !== id && str(r.name).toLowerCase() === name.toLowerCase())) {
        const fresh = allocateName(records, kept, parseInt(str(other.id).slice(0, 8), 16) % NAMES.length, this.now().getTime()).name;
        records.push({ id: str(other.id), name: fresh, teamId: null, removed: false, lastSeenAt: "" });
        this.db.prepare("UPDATE world_agents SET name = ? WHERE id = ?").run(fresh, str(other.id));
      }
      this.db.prepare("UPDATE world_agents SET name = ? WHERE id = ?").run(name, id);
    }, { onCommit: () => this.onChange("world") });
  }

  private takeOver(row: Row): WorldAgent {
    const id = str(row.id);
    const agents = this.state().agents;
    const me = agents.find((a) => a.id === id);
    const teamId = row.team_id ? str(row.team_id) : null;
    if (!me || !teamId) throw new InboxError(409, "only someone on a project can take over its lead");
    const lead = agents.find((a) => a.teamId === teamId && a.role === "lead" && a.id !== id);
    if (!lead) throw new InboxError(409, `${me.name}'s project has no other lead whose name it could take`);
    if (lead.status !== "offline") throw new InboxError(409, `${lead.name} is running, so ${me.name} cannot take their place and name`);
    const fold = this.db.prepare("SELECT * FROM world_agents WHERE id = ?").get(lead.id) as Row;
    atomic(this.db, () => this.seat(row, teamId, fold), { onCommit: () => {
      this.announceLead(id);
      this.onChange("world");
    } });
    return this.agent(id);
  }

  /**
   * Takes someone nobody runs out of the office. What it said and handed over keeps it as the
   * sender; messages still waiting for it are dropped, after their senders are told. If it led a team, the team's longest-standing
   * running member leads it next. Refused while it runs, since herdr would bring it straight back.
   */
  removeAgent(id: string): void {
    const agent = this.agent(id);
    const held = this.standingGuard(agent);
    if (held) throw new InboxError(409, held);
    if (agent.paneId || agent.status !== "offline") {
      throw new InboxError(409, `${agent.name} is running in herdr. Close it there first; only someone nothing runs behind can be removed.`);
    }
    this.messages.removing(id, this.snapshot());
    atomic(this.db, () => {
      this.db.prepare("DELETE FROM message_deliveries WHERE agent_id = ? AND state != 'delivered'").run(id);
      this.db.prepare("UPDATE world_agents SET removed = 1, team_id = NULL, role = 'member' WHERE id = ?").run(id);
    }, { onCommit: () => this.onChange("world") });
  }

  /**
   * Why closing, removing or switching `agent` would cut a project's standing lane off, naming
   * what still waits for it; null when it holds none (a lane recovered onto a replacement is not its).
   */
  standingGuard(agent: WorldAgent): string | null {
    const holds = this.standingHolds(agent);
    if (!holds.length) return null;
    const waiting = this.messages.waitingFor(agent.id);
    return `${agent.name} is the standing ${holds.join(" and ")} session${waiting ? ` and ${waiting} ${waiting === 1 ? "message waits" : "messages wait"} for it` : ""}; recover the lane onto its replacement first (inbox lane recover)`;
  }

  /** One agent, reconciled first: it is what a change answers with, and a change may have just placed or appointed it. */
  agent(id: string): WorldAgent {
    const found = this.state().agents.find((a) => a.id === id);
    if (!found) throw new InboxError(404, `no agent ${id}`);
    return found;
  }

  private team(id: string): Team {
    const found = this.teams(false).find((t) => t.id === id);
    if (!found) throw new InboxError(404, `no team ${id}`);
    return found;
  }
}

/** Where a team stands: stuck when its lead is, or when someone is and nobody is still working. */
export function teamStatus(members: WorldAgent[]): { status: TeamStatus; blockedBy: string[] } {
  const stuck = members.filter((m) => m.status === "blocked" || m.waitingOnYou);
  const working = members.some((m) => m.status === "working" && !m.waitingOnYou);
  const leadStuck = stuck.some((m) => m.role === "lead");
  if (stuck.length && (leadStuck || !working)) return { status: "blocked", blockedBy: stuck.map((m) => m.id) };
  if (working) return { status: "working", blockedBy: [] };
  if (members.some((m) => m.status !== "offline")) return { status: "idle", blockedBy: [] };
  return { status: "offline", blockedBy: [] };
}

/** Who a running agent is. A lead's crew shares its checkout, so an agent herdr knows by name is that name in the checkout. */
export function liveIdentity(a: Pick<LiveAgent, "harness" | "cwd" | "sessionId" | "paneId" | "name">): string {
  return `${identityOf(a.harness, a.cwd, a.sessionId ?? a.paneId)}${a.name ? `@${a.name}` : ""}`;
}

/**
 * A desktop session's identity: its checkout, as anyone's, plus a tag from its session id, so it is never the agent herdr
 * runs in that folder or another desktop session there. The tag reads as a herdr name to `splitIdentity`, which keeps the cwd.
 */
function desktopIdentity(harness: Harness, cwd: string, sessionId: string): string {
  return `${identityOf(harness, cwd, sessionId)}@desktop-${agentId(`${harness}:${sessionId}`)}`;
}

function identityOf(harness: Harness, cwd: string | null, fallback: string): string {
  return `${harness}:${cwd ?? fallback}`;
}

function splitIdentity(identity: string): [Harness, string | null] {
  const at = identity.indexOf(":");
  const rest = identity.slice(at + 1).replace(/#\d+$/, "").replace(/@[a-z][a-z0-9_-]*$/, "");
  return [identity.slice(0, at) as Harness, rest.startsWith("/") ? rest : null];
}
