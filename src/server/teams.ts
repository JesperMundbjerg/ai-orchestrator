// What a team does: a project made through herdr (its worktree, its first mate, its first task), a standing team's lead, a
// session outside herdr that makes its own project, a crew member's worktree, a team's lanes, folding one team into another,
// and finishing a project (what is closed, removed and kept). The records are teamstore.ts; who is on a team is the roster.

import type { DatabaseSync } from "node:sqlite";
import { atomic } from "./store/atomic.ts";
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute } from "node:path";
import type { CrewStarted, CrewWorktree, CrewWorktreeMade, FinishedProjectView, Harness, HeldProgram, ReviveResult, SessionInput, Team } from "../shared/types.ts";
import { parseWrites } from "../shared/surface.ts";
import type { CrewChoice } from "../shared/crewtree.ts";
import { CrewWrites } from "./crewwrites.ts";
import { carriedEffort, startFlags, type CrewTreeStore } from "./crewtree.ts";
import { talkFlags, talkOf } from "./talkflags.ts";
import { withInboxPath } from "./inboxtext.ts";
import { InboxError } from "./errors.ts";
import { rethrowPending } from "./gitcache.ts";
import { projectSlug } from "../shared/slug.ts";
import { MERGE_PATH_MAX_CHARS, MERGE_TEXT_MAX_CHARS } from "./unlanded-merge.ts";
import { ROLE_PATH_MAX_CHARS, ROLE_TEXT_MAX_CHARS } from "./leadrole.ts";
import { FinishCleanup, type FinishScope } from "./finish-cleanup.ts";
import { FinishPrograms } from "./finish-programs.ts";
import { describeHeld, heldWords } from "./held-programs.ts";
import { branchExists, branchNotLanded, checkedOutAt, checkoutOf, checkoutsIn, crewSlug, deleteLandedBranch, deleteMergedBranch, deleteUntouchedBranch, devUrl, freePlace, freePort, git, gitfileRepo, isProjectsFolder, linkedWorktrees, listsWorktree, notLanded, placeFor, portBusy, refName, removeCrewFolder, removeWorktreeWithGit, uncommitted, unlockStaleClaude, untrack, WorktreeLocked, type Checkout, type FreePlace } from "./worktrees.ts";
import type { AgentSource, CutSession } from "./agent-source.ts";
import { checkSecrets, keepIgnored, keptText, muchKept, type Kept, type Leaving } from "./leftovers.ts";
import { SdkPreview } from "./sdk/preview.ts";
import type { KnownProgram, LeftoverSession } from "./sdk/sdk-source.ts";
import { FIRST_MATE_CHOICE, briefArgument, briefFlags, crewMemberBrief, firstMate, resumeFlags, standingLead, type Briefs } from "./briefs.ts";
import { MAX_TEXT, type Messages } from "./messages.ts";
import type { Pipelines } from "./pipelines/store.ts";
import type { Repositories } from "./repositories.ts";
import type { Roster } from "./roster.ts";
import { MISSING_GRACE_MS, within, type TeamStore } from "./teamstore.ts";
import { splitIdentity } from "./identity.ts";
import type { WorldAgent, WorldState } from "../shared/types.ts";
import type { DesktopSession } from "./desktop.ts";
import type { FinishedProject, FinishedRecords, FinishedSession } from "./records/finished.ts";
import type { Transcripts } from "./records/transcripts.ts";
import { crewRevivedNote, handoffNote, landedSince, projectCommits, revivedNote, type RevivedPlace } from "./records/revive.ts";

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));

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

/** Whether an agent's identity (`harness:folder@name`) is in `folder` or below it, whatever its session's name is. */
const inFolder = (identity: string, folder: string) => {
  const rest = identity.slice(identity.indexOf(":") + 1);
  return rest.startsWith(folder) && ["", "/", "@", "#"].includes(rest.slice(folder.length, folder.length + 1));
};

const NOTHING_CLOSED = "Nothing was closed or removed.";

/** "1 commit", "2 commits"; `plural` for other forms ("1 commit is", "2 commits are"). */
const count = (n: number, one: string, plural = `${one}s`) => `${n} ${n === 1 ? one : plural}`;

/**
 * Of the commits `tip` has that `ref` lacks by history, how many have no copy on `ref` by patch (`git cherry`'s `+`): a commit
 * replayed onto it (rebased or cherry-picked, the same patch under another id) has landed. Both are read in the main checkout
 * `repoRoot`, where a landing ref such as `HEAD` means its branch. A merge has no patch of its own and always counts. Null
 * when git cannot say; inside a decision (gitcache.ts) a fact still being read is thrown, never taken as "cannot say".
 * Crew finish and the unlanded watch (unlanded.ts) count by it.
 */
export function unlandedPatches(repoRoot: string, tip: string, ref: string): number | null {
  try {
    const target = git(repoRoot, ["rev-parse", "--verify", `${ref}^{commit}`]);
    const from = git(repoRoot, ["rev-parse", "--verify", `${tip}^{commit}`]);
    return Number(git(repoRoot, ["rev-list", "--count", "--right-only", "--cherry-pick", `${target}...${from}`]));
  } catch (err) {
    rethrowPending(err);
    return null;
  }
}

/** `byHistory` commits not on `ref`, split by patch: those still to land, and those replayed onto it already. All unlanded when git cannot say. */
export function byPatch(repoRoot: string, tip: string | null, ref: string, byHistory: number): { ahead: number; replayed: number } {
  if (!byHistory) return { ahead: 0, replayed: 0 };
  const left = tip ? unlandedPatches(repoRoot, tip, ref) : null;
  return left === null ? { ahead: byHistory, replayed: 0 } : { ahead: left, replayed: byHistory - left };
}
/** Processes as a finish refusal names them: each command with its pid. */
const describeProcesses = (running: Array<{ pid: number; command: string }>) => [...new Set(running.map((p) => `${p.command} (pid ${p.pid})`))].join(", ");

interface Found {
  folder: string;
  running: KnownProgram[];
}

/** The founder's own finish of a project: they are shown what holds it back, and `stop` is what they pressed to stop of it. */
interface Press {
  stop: Array<{ pid: number; start: string }> | null;
}

/** What holds a finish back in `folder`, and who can stop it: an agent who works on, or whoever started it. */
function stillRuns(running: KnownProgram[], folder: string, programs: FinishPrograms, still = ""): string {
  const them = (n: number) => (n === 1 ? "it" : "them");
  const runs = (some: KnownProgram[]) => `${describeProcesses(some)} ${still}${some.length === 1 ? "runs" : "run"} in ${folder}`;
  const strangers = running.filter((p) => !p.owner);
  const by = new Map<string, KnownProgram[]>();
  for (const p of running) if (p.owner) by.set(programs.who(p)!, [...(by.get(programs.who(p)!) ?? []), p]);
  return [
    ...[...by].map(([who, some]) => `${runs(some)}, started by ${who}, who still works for the office: ask ${who} to stop ${them(some.length)}`),
    ...(strangers.length ? [`${runs(strangers)}, which the office did not start and does not stop: stop ${them(strangers.length)}, or ask whoever works there to (a terminal or a dev server, say)`] : []),
  ].join("; and ");
}

/** What removing one crew worktree takes, read before anything is closed (`Teams.crewPlan`). */
interface CrewPlan {
  path: string;
  /** The folder to remove: its checkout's top, or the folder an earlier removal left (`leftover`); null when it is already gone. */
  top: string | null;
  repoRoot: string | null;
  branch: string | null;
  landing: { ref: string; name: string } | null;
  /** The commit the folder holds, which every file left in it after git lets it go must match before it is deleted. */
  head: string | null;
  /** A folder an earlier removal stopped part way through: git no longer lists it, and only its files are left. */
  leftover: boolean;
  /** Whether it has a crew worktree record (`team_worktrees`); a leftover found by its name may have none. */
  recorded: boolean;
  /** Uncommitted changes, and commits its landing branch lacks by patch: one replayed onto it already (rebased or cherry-picked, `git cherry`'s `-`) has landed. */
  changes: number;
  ahead: number;
  /** Commits its landing branch lacks by history whose patch is on it already: landed, and not in `ahead`. */
  replayed: number;
  devPort: number | null;
  /** Why it must stay, with the error code; null when it can go. */
  refusal: { text: string; code: string } | null;
  /** The ignored files moved out of it before it went (leftovers.ts), once it is removed. */
  kept?: Kept | null;
}

export interface TeamsDeps {
  source: AgentSource | null;
  now: () => Date;
  repos: Repositories;
  teams: TeamStore;
  roster: Roster;
  briefs: Briefs;
  pipelines: Pipelines;
  messages: Messages;
  /** The founder's crew tree: what a new lead runs on. */
  crew: CrewTreeStore | null;
  /** The office reconciled first, and as it stands. */
  state: () => WorldState;
  snapshot: () => WorldState;
  /** Whatever changed in the office. */
  onChange: (reason: string) => void;
  /** What finishing a project keeps so it can be revived (records/finished.ts); none in a test that does not need it. */
  finished?: FinishedRecords;
  /** Sessions outside herdr that said hello, for the finish records. */
  desktops?: () => DesktopSession[];
  /** The office's transcript copies, which a revive restores a lead's conversation from (records/transcripts.ts). */
  transcripts?: Transcripts | null;
  /** Starts a cut session of the office's own again, asked by its lead, with every check a login makes (sdk/move.ts bringBack). */
  bringBack?: (handle: string) => Promise<string>;
  /** Whether a process on this Mac has a Claude conversation (sdk/restart-mark.ts): asked when herdr cannot say what its terminals run. */
  conversationRuns?: (sessionId: string, cwd: string) => Promise<"runs" | "no" | { unsure: string }>;
  /** Where what git ignores in a removed worktree is kept (leftovers.ts); without it a worktree with any is not removed. */
  leftovers?: string | null;
}

/** A crew member whose session was cut and not started again: its agent's record, offline and so maybe not listed. */
interface CutMember {
  session: CutSession;
  id: string;
  name: string;
}

/** What moving a crew member to another team answers (`Teams.moveCrew`): who moved, with which crew worktree, from where to where, and who was told. */
export interface CrewMoved {
  ok: true;
  note: string;
  /** Who works in the crew worktree and moved with it: its member, or none while nobody runs there. */
  members: string[];
  worktree: string;
  branch: string | null;
  devPort: number | null;
  from: { id: string; name: string };
  to: { id: string; name: string };
  /** Who the office told, in one line each: the member and the leads, but never whoever asked for the move. */
  told: string[];
}

/** What `crew_revive` answers: who is back, where, and whether the office runs it. */
export interface CrewRevived {
  ok: true;
  name: string;
  inOffice: boolean;
  path: string;
  branch: string | null;
  note: string;
}

export class Teams {
  private db: DatabaseSync;
  private source: AgentSource | null;
  private now: () => Date;
  private repos: Repositories;
  private store: TeamStore;
  private roster: Roster;
  private briefs: Briefs;
  private pipelines: Pipelines;
  private messages: Messages;
  private crew: CrewTreeStore | null;
  private state: () => WorldState;
  private snapshot: () => WorldState;
  private onChange: (reason: string) => void;
  private finished: FinishedRecords | null;
  private desktops: () => DesktopSession[];
  private transcripts: Transcripts | null;
  private crewWrites: CrewWrites;
  private bringBack: TeamsDeps["bringBack"];
  private conversationRuns: TeamsDeps["conversationRuns"];
  private leftovers: string | null;
  /** The finishes under way: the folders each removes, and the team when it goes too. No session starts there (`finishing`). */
  private readonly finishes = new Set<{ folders: string[]; teamId: string | null }>();

  constructor(db: DatabaseSync, deps: TeamsDeps) {
    this.db = db;
    this.source = deps.source;
    this.now = deps.now;
    this.repos = deps.repos;
    this.store = deps.teams;
    this.roster = deps.roster;
    this.briefs = deps.briefs;
    this.pipelines = deps.pipelines;
    this.messages = deps.messages;
    this.crew = deps.crew;
    this.state = deps.state;
    this.snapshot = deps.snapshot;
    this.onChange = deps.onChange;
    this.finished = deps.finished ?? null;
    this.desktops = deps.desktops ?? (() => []);
    this.transcripts = deps.transcripts ?? null;
    this.bringBack = deps.bringBack;
    this.conversationRuns = deps.conversationRuns;
    this.leftovers = deps.leftovers ?? null;
    this.crewWrites = new CrewWrites(db, deps.now);
  }

  /**
   * `POST /api/agent/team/create`: a project made by a session outside herdr, which leads it itself. The worktree and
   * branch are made as `createTeam` makes them (beside the main checkout of the caller's repository, a new branch from
   * the main checkout's branch, the same name rules); through herdr when it runs (a workspace opens there, with no
   * agent in it), else with git directly. The caller is registered as hello does and seated as lead. No lead is started,
   * and the office never replaces this one (leadwatch.ts).
   *
   * Why the lead is recorded at the main checkout, not its session's folder: a desktop lead never works in a checkout of
   * its own; it reads the main checkout and lands from it, and its session usually sits in a throwaway app worktree that
   * would otherwise be shown as where it leads (and adopted as a project of its own on its first call).
   * The team starts with the repository's merge instruction (`repositoryMerge`), so it can land without setup.
   */
  async createDesktopTeam(session: SessionInput, input: { name: string; purpose?: string }): Promise<{ team: { id: string; name: string; path: string; branch: string } }> {
    const cwd = session.cwd;
    const checkout = cwd && isAbsolute(cwd) ? checkoutOf(cwd) : null;
    if (!checkout) throw new InboxError(400, `${cwd ?? "the session's folder"} is not in a git repository`, "not_a_repository");
    const name = this.store.name(input.name, null);
    const purpose = input.purpose?.trim() ?? "";
    const place = this.placeForProject(checkout.repoRoot, name);
    const me = this.roster.helloAgent(session, checkout.repoRoot);
    const base = checkoutOf(checkout.repoRoot)?.branch ?? null;
    let alsoOpened: string[] = [];
    const team = await this.claiming(name, place.path, async () => {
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
      return this.store.insert({ name, purpose, handsTo: null, path: checkoutOf(place.path)?.top ?? place.path, branch: place.branch, standing: false });
    });
    for (const workspace of alsoOpened) this.recordWorkspace(workspace, team.id, checkout.repoRoot);
    const merge = this.repositoryMerge(checkout.repoRoot);
    atomic(this.db, () => {
      if (merge) this.store.mergeInstructions.set(team.id, merge);
      this.db.prepare("UPDATE world_agents SET role = 'member' WHERE team_id = ? AND id != ?").run(team.id, me.id);
      this.db.prepare("UPDATE world_agents SET team_id = ?, role = 'lead' WHERE id = ?").run(team.id, me.id);
    }, { onCommit: () => this.onChange("world") });
    return { team: { id: team.id, name: team.name, path: team.path!, branch: place.branch } };
  }

  /**
   * A new project: its own worktree beside the repository's main checkout, on a new branch from
   * the branch the main checkout is on, with a first mate started there who runs the crew. A standing
   * team given a repository gets a lead started in that repository's main checkout (`startStanding`);
   * one without is only named.
   */
  async createTeam(input: { name?: string; purpose?: string; handsTo?: string | null; repository?: string; standing?: boolean }): Promise<Team> {
    const name = this.store.name(input.name, null);
    const purpose = input.purpose?.trim() ?? "";
    const handsTo = input.handsTo ? this.store.team(input.handsTo).id : null;
    if (input.standing && input.repository) return this.startStanding(name, purpose, handsTo, input.repository);
    if (input.standing) {
      const team = this.store.insert({ name, purpose, handsTo, path: null, branch: null, standing: true });
      this.onChange("world");
      return team;
    }
    const repositories = this.snapshot().repositories;
    const repository = repositories.find((r) => r.root === input.repository) ?? (repositories.length === 1 && !input.repository ? repositories[0] : undefined) ?? this.repos.mainCheckout(input.repository);
    if (!repository) throw new InboxError(400, "pick the repository the project works in");
    // What it runs on is the crew tree's lead choice under the founder's switch, and its brief is worded for the talk protocol that choice starts on.
    const lead = this.crew?.lead() ?? FIRST_MATE_CHOICE;
    const harness = lead.harness as Harness;
    const talk = talkOf(lead);
    const openSession = this.leadInOffice(lead);
    const source = this.source;
    if (!source || (!openSession && !source.available())) throw new InboxError(409, "a project gets its worktree and lead through herdr, and herdr is not running");
    const place = this.placeForProject(repository.root, name);
    const base = checkoutOf(repository.root)?.branch ?? null;
    let paneId = "";
    let alsoOpened: string[] = [];
    const team = await this.claiming(name, place.path, async () => {
      if (openSession) {
        // Its lead runs in the office, so the worktree is made with no pane.
        try {
          await gitWorktreeAdd(repository.root, place.path, place.branch, base);
        } catch (err) {
          throw new InboxError(502, `git could not make the worktree: ${(err as Error).message}`);
        }
      } else {
        try {
          ({ paneId, alsoOpened = [] } = await source.createWorktree(repository.root, { path: place.path, branch: place.branch, base, label: name }));
        } catch (err) {
          throw new InboxError(502, `herdr could not make the worktree: ${(err as Error).message}`);
        }
      }
      return this.store.insert({ name, purpose, handsTo, path: checkoutOf(place.path)?.top ?? place.path, branch: place.branch, standing: false });
    });
    if (openSession) paneId = openSession(place.path, { seat: "lead", teamId: team.id, worktree: place.path });
    this.db.prepare("UPDATE teams SET lead_pane = ? WHERE id = ?").run(paneId, team.id);
    for (const workspace of alsoOpened) this.recordWorkspace(workspace, team.id, repository.root);
    this.onChange("world");
    const next = handsTo ? this.store.team(handsTo).name : null;
    const brief = [
      `You run the project "${name}", working in this worktree (branch ${place.branch}, from ${base ?? "the main checkout"}).`,
      this.leftBefore(repository.root, place.left, base),
      purpose ? `The project: ${purpose}` : "",
      firstMate(this.briefs.leadStart(team, [], talk), talk),
      this.pipelines.leadBrief(team.id, talk),
      ...this.leadTail(next, talk),
    ].filter(Boolean).join(" ");
    // The lead starts with only its brief, so herdr sees it ready for input; its first task follows as a prompt.
    // Both harnesses take the brief as an appended system prompt.
    try {
      await source.startAgent(paneId, `lead-${place.slug}`.slice(0, 32).replace(/-+$/, ""), harness, [...startFlags(lead), ...briefFlags(harness, place.path, brief, talk)]);
    } catch (err) {
      if (openSession) {
        // The office's own start says definitely whether it runs: one that failed has closed its record and left nothing running.
        await source.closePane(paneId).catch(() => {});
        throw new InboxError(502, `The worktree ${team.path} is made, but no first mate is running in it (the office could not start its session: ${(err as Error).message}). Finish the project, then start it again with New project.`);
      }
      // herdr gave up waiting for it to look ready, but it may be running all the same: then the project is started.
      await source.refresh?.().catch(() => {});
      if (!source.live().some((a) => a.paneId === paneId && a.harness === harness)) {
        throw new InboxError(502, `The worktree ${team.path} is made, but no first mate is running in it (herdr: ${(err as Error).message}). Finish the project, then start it again with New project.`);
      }
    }
    if (talk === 2) await this.readsV2(paneId);
    this.seatStarted(team.id, paneId);
    if (purpose) await this.kickoff(team, paneId, `Start on the project: ${purpose}`);
    return team;
  }

  /**
   * Where a new lead on `lead` runs: as a session the office runs itself, in its lead seat (seats.ts), when the crew guide's
   * lead choice says so on talk v2 (`backend`, followed while sessions in the office are on: CrewTreeStore.lead); gives
   * the office's own opener then. Otherwise undefined: herdr's pane, as without it.
   */
  private leadInOffice(lead: CrewChoice): AgentSource["openSession"] {
    if (lead.backend !== "sdk" || talkOf(lead) !== 2) return undefined;
    const open = this.source?.openSession?.bind(this.source);
    if (!open) throw new InboxError(409, "the guide's lead choice starts the lead as a session in the office, and this service runs none: nothing was made");
    return open;
  }

  /**
   * A lead started on talk v2 reads v2 from its start, as a crew member does, so nothing is typed to it in v1 before its
   * tools first say v2. One the office does not see yet, even after asking herdr again, reads v2 when its tools first say so.
   */
  private async readsV2(paneId: string): Promise<void> {
    let lead = this.state().agents.find((a) => a.paneId === paneId);
    if (!lead) {
      await this.source?.refresh?.().catch(() => {});
      lead = this.state().agents.find((a) => a.paneId === paneId);
    }
    if (lead) this.messages.setTalk(lead, 2);
  }

  /**
   * The end of a new lead's start brief: on v1, where `inbox team` and `inbox say` are and how finished work goes to the
   * team it hands to; on v2 its tools say the first, so only the handoff is left, by its tool.
   */
  private leadTail(next: string | null, talk: 1 | 2): string[] {
    if (talk === 2) return next ? [`When the work is done, hand it to ${next} for review (handoff).`] : [];
    return [
      withInboxPath('`inbox team` shows your office name, your crew and what waits for you, and `inbox team --brief` this brief again; `inbox say NAME "text"` reaches anyone in the office.'),
      next ? withInboxPath(`When the work is done, hand it to ${next} for review: inbox handoff "title" --summary "what was done, where, how to check it".`) : "",
    ];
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
      if (!lead) throw new InboxError(502, `${team.name}'s first mate is starting but could not be given its first task (${paneId.startsWith("sdk:") ? "the office" : "herdr"}: ${(err as Error).message}). Tell it in the office.`);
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
    const repository = this.snapshot().repositories.find((r) => r.root === root) ?? this.repos.mainCheckout(root);
    if (!repository) throw new InboxError(400, "pick the repository the team's lead works in: a repository's main checkout");
    const lead = this.crew?.lead() ?? FIRST_MATE_CHOICE;
    const harness = lead.harness as Harness;
    const talk = talkOf(lead);
    const openSession = this.leadInOffice(lead);
    const source = this.source;
    if (!openSession) {
      if (!source?.available()) throw new InboxError(409, "a standing team's lead starts through herdr, and herdr is not running");
      if (!source.openPane) throw new InboxError(409, "this herdr cannot open a pane for the team's lead");
    }
    const base = checkoutOf(repository.root)?.branch ?? null;
    let paneId = "";
    if (!openSession) {
      try {
        paneId = await this.paneInCheckout(repository.root, `${name} lead`);
      } catch (err) {
        throw new InboxError(502, `herdr could not open a pane for the team's lead: ${(err as Error).message}`);
      }
    }
    const merge = this.repositoryMerge(repository.root);
    const team = this.store.insert({ name, purpose, handsTo, path: null, branch: null, standing: true });
    // Its lead runs in the office, in the main checkout it only reads, with no pane.
    if (openSession) paneId = openSession(repository.root, { seat: "lead", teamId: team.id });
    this.db.prepare("UPDATE teams SET lead_pane = ? WHERE id = ?").run(paneId, team.id);
    if (merge) this.store.mergeInstructions.set(team.id, merge);
    const started = this.store.team(team.id);
    this.onChange("world");
    const next = handsTo ? this.store.team(handsTo).name : null;
    const brief = [
      `You lead the standing team "${name}" from the repository's main checkout ${repository.root} (branch ${base ?? "unknown"}), which you only read.`,
      purpose ? `The team: ${purpose}` : "",
      standingLead(this.briefs.leadStart(started, [{ cwd: repository.root, role: "lead" }], talk), talk),
      this.pipelines.leadBrief(team.id, talk),
      ...this.leadTail(next, talk),
    ].filter(Boolean).join(" ");
    try {
      await source!.startAgent(paneId, `lead-${projectSlug(name) || "team"}`.slice(0, 32).replace(/-+$/, ""), harness, [...startFlags(lead), ...briefFlags(harness, repository.root, brief, talk)]);
    } catch (err) {
      // The office's own start says definitely whether it runs; herdr may have given up waiting on one that runs all the same.
      if (!openSession) await source!.refresh?.().catch(() => {});
      if (openSession || !source!.live().some((a) => a.paneId === paneId && a.harness === harness)) {
        this.store.forget(started, { reason: "deleted" });
        await source!.closePane(paneId).catch(() => {});
        throw new InboxError(502, `${name} was not made: no lead started in ${repository.root} (${openSession ? "the office could not start its session" : "herdr"}: ${(err as Error).message}).`);
      }
    }
    if (talk === 2) await this.readsV2(paneId);
    if (purpose) await this.kickoff(started, paneId, `Start on the team's work: ${purpose}`);
    return this.store.team(team.id);
  }

  /** A new pane in the herdr workspace of a main checkout, beside one of its panes; a workspace of its own when none is open. */
  private async paneInCheckout(root: string, label: string): Promise<string> {
    const source = this.source!;
    const workspace = (await source.workspaces?.().catch(() => null))?.find((w) => !w.linked && w.checkoutPath === root);
    const beside = workspace ? (await source.panes?.().catch(() => null))?.find((p) => p.workspaceId === workspace.workspaceId)?.paneId ?? null : null;
    return source.openPane!(root, beside, label);
  }

  /**
   * Refuses to make anything at `path` while a team holds it missing (teamstore.ts): the folder may come back, and the
   * team's id, settings and lanes are kept for it. Finishing that team frees the path at once.
   */
  private refuseHeld(path: string): void {
    const held = this.store.owner(path);
    if (held) throw new InboxError(409, `${path} is ${held.name}'s folder, missing since ${held.missing?.find((m) => m.path === path)?.since ?? "a moment ago"}: ${held.name} keeps it for ${MISSING_GRACE_MS / 60_000} minutes and while its agents run. Finish ${held.name} to free it now, or pick another name.`, "folder_held");
  }

  /** The repository's merge instruction, as a standing team there has it: a new standing team or desktop project there inherits it. */
  private repositoryMerge(root: string): { text: string; path: string } | null {
    const agents = this.snapshot().agents;
    for (const t of this.store.teams()) {
      if (!t.standing || (!t.mergeInstruction && !t.mergeInstructionPath)) continue;
      const cwds = [t.path, ...t.worktrees, ...agents.filter((a) => a.teamId === t.id).map((a) => a.cwd)];
      if (cwds.some((c) => c && this.repos.checkout(c)?.repoRoot === root)) return { text: t.mergeInstruction ?? "", path: t.mergeInstructionPath ?? "" };
    }
    return null;
  }

  /**
   * Where a new project goes: beside the main checkout under its name, or numbered past a folder or branch left over from
   * before (freePlace). A place that is another project's own is refused, as a name too close to it.
   */
  private placeForProject(repoRoot: string, name: string): FreePlace {
    const own = placeFor(repoRoot, name);
    if (!own) throw new InboxError(400, "start the project's name with a letter", "invalid_name");
    if (existsSync(own.path) && this.store.owner(own.path)) throw new InboxError(409, `${own.path} already exists`, "folder_exists");
    this.refuseHeld(own.path);
    const place = this.freePlace(repoRoot, name);
    if (!place) throw new InboxError(409, `no free folder and branch for ${name} beside ${repoRoot}`, "place_taken");
    return place;
  }

  private freePlace(repoRoot: string, name: string): FreePlace | null {
    return freePlace(repoRoot, name, (path) => this.making.has(path) || !!this.store.owner(path));
  }

  /**
   * Holds a new project's name and folder while its worktree is made and until it is recorded: of two calls at once for
   * one name the second is refused, and two names never get one folder.
   */
  private async claiming(name: string, path: string, make: () => Promise<Team>): Promise<Team> {
    const key = name.toLowerCase();
    if (this.naming.has(key)) throw new InboxError(409, `${name} is being started right now`, "name_taken");
    this.naming.add(key);
    this.making.add(path);
    try {
      return await make();
    } finally {
      this.naming.delete(key);
      this.making.delete(path);
    }
  }

  /** For the lead's brief: the branches left from before under its project's name that hold commits not landed; empty without one. */
  private leftBefore(repoRoot: string, left: string[], base: string | null): string {
    const main = checkoutOf(repoRoot);
    const refs = [...new Set([...(main ? [this.repos.landing(main).ref] : []), base ?? "HEAD"])];
    const kept = left.flatMap((branch) => {
      // Landed when either has it: the branch the work lands on, or the main checkout's, which may be ahead of it.
      const n = Math.min(...refs.map((ref) => byPatch(repoRoot, branch, ref, branchNotLanded(repoRoot, branch, ref)).ahead));
      return n ? [`${branch} (${count(n, "commit")} not landed)`] : [];
    });
    return kept.length ? `Left from before under this name, and not part of your project: ${kept.join(", ")}; leave ${kept.length === 1 ? "that branch" : "those branches"} as ${kept.length === 1 ? "it is" : "they are"}.` : "";
  }

  /** Names of projects being made right now (`claiming`). */
  private naming = new Set<string>();
  /** Folders projects and crew worktrees are being made at, and ports being handed out, right now: no two at once pick the same. */
  private making = new Set<string>();
  private handing = new Set<number>();

  /**
   * A crew member's own worktree beside the repository's main checkout (`<repository>-<slug>`, branch `worktree-<slug>`;
   * `crew-N` when nobody named it), branched from where its work lands: the repository's integration branch as git last
   * fetched it (`origin/dev`, else the local `dev`), or the main checkout's branch when orchestrator.json names none, never
   * the caller's own checkout; its branch tracks nothing. It becomes one of the caller's team's crew worktrees, so whoever
   * works there is on the team (a desktop session once it says hello); `inbox pane finish` removes it and finishing the
   * project removes it with the project. When the repository declares a dev server, the worktree is handed a port of its
   * own (`freePort`), recorded with it and freed when its record goes.
   *
   * - `inbox pane` (`pane`): the crew start, made through herdr as a project's worktree is (so a repository hook that
   *   refuses `git worktree add` in a session does not stop it), with the pane herdr opens in it. herdr's `worktree create`
   *   takes no environment, so with a dev server port the crew's pane is split from that one with the port (as
   *   `devServer.env`, besides the working PATH) and the first one closed. herdr must be running, or nothing is made; a
   *   pane that cannot open takes the worktree back with it.
   * - `inbox team checkout`: made with git as a desktop team's is, with no pane; the lead starts a desktop session there itself.
   */
  async openWorktree(session: SessionInput, slug: unknown, how: { pane: boolean } = { pane: true }): Promise<CrewWorktreeMade> {
    const command = how.pane ? "inbox pane --worktree" : "inbox team checkout";
    if (slug != null && (typeof slug !== "string" || !slug.trim())) throw new InboxError(400, `name the worktree, or leave the name out for crew-N: ${command} <slug>`);
    const me = this.roster.resolve(session);
    if (!me.teamId) throw new InboxError(409, "you are on no team, so a worktree would be nobody's: ask the founder to put you on one");
    const checkout = me.cwd ? this.repos.checkout(me.cwd) : null;
    if (!checkout) throw new InboxError(400, `${me.cwd ?? "your folder"} is not a git checkout`, "not_a_repository");
    if (how.pane && !this.source?.available()) throw new InboxError(409, "a crew worktree with a pane is made through herdr, and herdr is not running: nothing was made (inbox team checkout makes one without a pane)");
    const name = typeof slug === "string" ? slug : crewSlug(checkout.repoRoot, (p) => this.making.has(p) || !!this.store.owner(p));
    const place = placeFor(checkout.repoRoot, name);
    if (!place) throw new InboxError(400, "start the worktree's name with a letter");
    if (existsSync(place.path) || this.making.has(place.path)) throw new InboxError(409, `${place.path} already exists: pick another name`, "folder_exists");
    this.refuseHeld(place.path);
    let branchTaken = false;
    try { git(checkout.repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${place.branch}`]); branchTaken = true; } catch { /* no such branch */ }
    if (branchTaken) throw new InboxError(409, `the branch ${place.branch} already exists in ${checkout.repoRoot}: pick another name`, "branch_exists");
    const landing = this.repos.landing(checkout);
    const base = refName(landing);
    const dev = this.repos.devServer(checkout);
    if (how.pane && dev && !this.source!.openPane) throw new InboxError(409, "this herdr cannot open a pane with an environment, so the crew worktree's dev server port could not reach it: nothing was made");
    this.making.add(place.path);
    let port: number | null = null;
    try {
      if (dev) {
        const held = this.db.prepare("SELECT 1 FROM team_worktrees WHERE dev_port = ?");
        port = await freePort(dev.ports, (p) => this.handing.has(p) || !!held.get(p), async (p) => {
          // Claimed while it is checked, so a make running alongside passes over it.
          this.handing.add(p);
          const busy = await portBusy(p);
          if (busy) this.handing.delete(p);
          return busy;
        });
        if (port === null) throw new InboxError(409, `every dev server port from ${dev.ports[0]} to ${dev.ports[1]} is held by a crew worktree or in use: finish one (${this.messages.talkOf(me.id) === 2 ? "crew_finish" : "inbox pane finish <slug>"}), or widen devServer.ports in orchestrator.json. Nothing was made.`, "no_dev_port");
      }
      let first: string | null = null;
      if (how.pane) {
        try {
          const created = await this.source!.createWorktree(checkout.repoRoot, { path: place.path, branch: place.branch, base, label: place.slug });
          first = created.paneId;
          for (const workspace of created.alsoOpened ?? []) this.recordWorkspace(workspace, me.teamId, checkout.repoRoot);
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
      untrack(checkout.repoRoot, place.branch);
      const path = checkoutOf(place.path)?.top ?? place.path;
      try {
        this.ownWorktree(me.teamId, path, { crew: true, devPort: port });
      } catch (err) {
        const undone = await this.undoCrewWorktree(checkout.repoRoot, path, place.branch, base);
        throw new InboxError(409, `the worktree could not be made your team's (${(err as Error).message}): ${undone}`);
      }
      let paneId = first;
      if (first && dev && port !== null) {
        try {
          paneId = await this.source!.openPane!(path, first, place.slug, { [dev.env]: String(port) });
        } catch (err) {
          // Nothing of anyone's is in it yet, so it is taken back whole: folder, branch, record and port.
          const undone = await this.undoCrewWorktree(checkout.repoRoot, path, place.branch, base);
          throw new InboxError(502, `herdr could not open the crew's pane with its dev server port (${(err as Error).message}): ${undone}`);
        }
        // The pane herdr's create opened has no port; an idle shell left beside the crew's, if herdr will not close it, harms nothing.
        await this.source!.closePane(first).catch(() => {});
      }
      if (paneId) this.roster.paneOpened(session, paneId);
      return { paneId, path, branch: place.branch, base, devServer: dev && port !== null ? { port, env: dev.env, url: devUrl(port, dev.previewBase), command: dev.command } : null };
    } finally {
      this.making.delete(place.path);
      if (port !== null) this.handing.delete(port);
    }
  }

  /**
   * A crew member a lead starts in one call (`crew_start`): in a crew worktree of its own (`openWorktree`, named `slug` or
   * crew-N), or with `shared` in a pane beside the lead's in the lead's own checkout (never a standing team's, whose main
   * checkout takes no edits). It runs on what the crew guide's rule numbered `rule` says now, under the founder's switch
   * (`CrewTreeStore.choice`), started with its brief (`crewMemberBrief`) and, for a choice on talk v2, the office's tools;
   * then it is typed its task with the Writes line of its own files, or sent it as a message when it cannot take it yet.
   * Only a team's lead starts its crew this way, since the member reports to the lead.
   */
  async startCrew(session: SessionInput, input: { task: string; rule: string; writes: string[]; slug?: string; shared?: boolean }): Promise<CrewStarted> {
    const me = this.roster.resolve(session);
    if (!me.teamId) throw new InboxError(409, "you are on no team, so a crew member would be nobody's: ask the founder to put you on one");
    const team = this.store.team(me.teamId);
    if (me.role !== "lead") throw new InboxError(403, `only ${team.name}'s lead starts its crew: ask your lead for a member`);
    if (!this.crew) throw new InboxError(404, "this service has no crew guide, so it cannot say what to start");
    if (!this.source) throw new InboxError(409, "crew are started through herdr, and herdr is not running: nothing was started");
    const task = input.task.trim();
    if (!task) throw new InboxError(400, "give the member its task");
    const writes = parseWrites(input.writes);
    if (!writes.length) throw new InboxError(400, "name the files that are this member's own, as globs (writes: [\"src/server/leases*.ts\", \"test/lease*\"]), so its work lands beside the others'");
    // Said before anything is made: refused after the start, the member would run with nothing to do.
    const given = `${task}\n\nWrites: ${writes.join(", ")}`;
    if (given.length > MAX_TEXT) throw new InboxError(413, `the task with its Writes line is ${given.length} characters; keep it to ${MAX_TEXT} or fewer and send the rest in a message once the member runs: nothing was started`, "task_too_long");
    if (input.shared && input.slug) throw new InboxError(400, "slug names a worktree of its own, and shared starts the member in your checkout: pick one");
    if (input.shared && team.standing) throw new InboxError(400, "a standing team's main checkout takes no edits: start the member in a worktree of its own (leave shared out)");
    const choice = this.crew.choice(input.rule);
    const harness = choice.harness as Harness;
    const talk = talkOf(choice);
    // The rule's choice runs as a session the office runs itself (its backend, followed while sessions in the office are
    // on): its worktree is made with no pane, and its handle stands in for one.
    const openSession = choice.backend === "sdk" ? this.source.openSession?.bind(this.source) : undefined;
    if (choice.backend === "sdk" && !openSession) throw new InboxError(409, "the guide's rule starts this member as a session in the office, and this service runs none: nothing was started");
    // A member herdr starts needs herdr running, checked before anything is made; one the office runs does not.
    if (!openSession && !this.source.available()) throw new InboxError(409, "crew are started through herdr, and herdr is not running: nothing was started");
    let worktree: CrewWorktreeMade | null = null;
    let paneId: string;
    let cwd: string;
    let name: string;
    if (input.shared) {
      if (!me.cwd || (!openSession && !this.source.openPane)) throw new InboxError(409, "this herdr cannot open a pane in your checkout: start the member in a worktree of its own (leave shared out)");
      name = this.freeAgentName("crew");
      cwd = me.cwd;
      paneId = openSession ? openSession(cwd, { teamId: team.id, harness })
        : await this.source.openPane!(cwd, me.paneId, name).catch((err: Error) => { throw new InboxError(502, `herdr could not open a pane in ${cwd}: ${err.message}`); });
      this.roster.paneOpened(session, paneId);
    } else {
      worktree = await this.openWorktree(session, input.slug, { pane: !openSession });
      cwd = worktree.path;
      if (openSession) {
        paneId = openSession(cwd, { teamId: team.id, worktree: cwd, harness });
        this.roster.paneOpened(session, paneId);
      } else paneId = worktree.paneId!;
      name = this.freeAgentName(worktree.branch.replace(/^worktree-/, ""));
    }
    // How the lead removes a worktree no member started in: its tool on talk v2, the CLI's word (`inbox crew finish`) on v1.
    const finish = `${this.messages.talkOf(me.id) === 2 ? "crew_finish" : "inbox crew finish"} ${name}`;
    try {
      await this.source.startAgent(paneId, name, harness, [...startFlags(choice), ...briefFlags(harness, cwd, crewMemberBrief(team.name, me.name, talk), talk)]);
    } catch (err) {
      if (openSession) {
        // The office's own start says definitely whether it runs: one that failed has closed its record and left nothing running.
        await this.source.closePane(paneId).catch(() => {});
        const left = worktree ? `the worktree ${worktree.path} is made, but no member is running in it: ${finish} removes it` : "no member was started in your checkout";
        throw new InboxError(502, `${left} (the office could not start its session: ${(err as Error).message})`);
      }
      // herdr gave up waiting for it to look ready, but it may be running all the same.
      await this.source.refresh?.().catch(() => {});
      if (!this.source.live().some((a) => a.paneId === paneId && a.harness === harness)) {
        const left = worktree ? `the worktree ${worktree.path} is made, but no member is running in it: ${finish} removes it` : `its pane ${paneId} is open, but no member is running in it`;
        throw new InboxError(502, `${left} (herdr: ${(err as Error).message})`);
      }
    }
    const member = await this.memberIn(paneId);
    // Started on v2 (its tools and brief), it reads v2 from now: its task is typed so even before its tools first say it.
    if (talk === 2) this.messages.setTalk(member, 2);
    // Kept with the commit its checkout is at now, so its done report's commit is checked against them (crewwrites.ts).
    this.crewWrites.record(member.id, writes, cwd);
    const thread = this.giveTask(me, member, given);
    return { name, paneId, harness, model: choice.model, effort: choice.effort, talk, worktree, thread };
  }

  /**
   * What a session the office runs itself in `cwd` gets beside its own environment: its crew worktree's dev server port,
   * under the name the repository gives it (orchestrator.json `devServer.env`), as herdr's pane is opened with it
   * (`openWorktree`). Empty anywhere else.
   */
  devEnv(cwd: string): Record<string, string> {
    const checkout = this.repos.checkout(cwd);
    if (!checkout) return {};
    const held = this.db.prepare("SELECT dev_port AS port FROM team_worktrees WHERE path = ? AND dev_port IS NOT NULL").get(checkout.top) as { port: number } | undefined;
    const dev = held ? this.repos.devServer(checkout) : null;
    return held && dev ? { [dev.env]: String(held.port) } : {};
  }

  /**
   * A lead finishes a crew member (`crew_finish`): one in a crew worktree as `finishWorktree` does, by its worktree or
   * its name; one working in the lead's own checkout (started `shared`) by closing its pane, which leaves its work in that
   * checkout for the team to land. Refused while it works, and never for a standing team, whose sessions are lanes. `force`
   * finishes a crew worktree whose commits have not all landed, keeping its branch, as `inbox pane finish --force` does. One
   * whose session was cut is finished the same way, found by its record since the office lists no offline crew: its
   * session's record ends with it, so nothing starts it again.
   */
  async finishCrew(session: SessionInput, member: string, opts: { force?: boolean } = {}): Promise<{ ok: true; note: string; closed: string[]; left: string[] }> {
    const me = this.roster.resolve(session);
    if (!me.teamId) throw new InboxError(409, "you are on no team, so no crew member is yours to finish");
    const team = this.store.team(me.teamId);
    if (me.role !== "lead") throw new InboxError(403, `only ${team.name}'s lead finishes its crew`);
    const wanted = member.trim();
    const state = this.state();
    // By its office name, or by the name herdr started it with, as crew_start gives it.
    const panes = new Set((this.source?.live() ?? []).filter((l) => l.name?.trim().toLowerCase() === wanted.toLowerCase()).map((l) => l.paneId));
    const them = state.agents.find((a) => a.teamId === team.id && a.id !== me.id && a.role !== "lead"
      && (a.name.toLowerCase() === wanted.toLowerCase() || (!!a.paneId && panes.has(a.paneId))));
    const top = (cwd: string | null) => (cwd ? checkoutOf(cwd)?.top ?? null : null);
    const crew = them && (team.crewWorktrees ?? []).find((c) => top(them.cwd) === c.path);
    if (crew) return this.finishWorktree(session, crew.path, opts);
    const cut = them?.paneId ? null : this.cutMember(team, wanted);
    if (cut) {
      const own = (team.crewWorktrees ?? []).find((c) => within(cut.session.cwd, c.path));
      if (own) return this.finishWorktree(session, own.path, opts);
      if (!(await this.source?.endCut?.(cut.session.handle, `${team.name}'s lead finished it`))) throw new InboxError(409, `${cut.name} is not finished: what is left of its session still runs, and the office could not end it`, "finish_running");
      this.onChange("world");
      return { ok: true, note: `${cut.name}, whose session a restart had cut, is closed: the office does not start it again.`, closed: [cut.session.handle], left: [] };
    }
    if (!them || !me.cwd || top(them.cwd) === null || top(them.cwd) !== top(me.cwd)) return this.finishWorktree(session, wanted, opts);
    if (team.standing) throw new InboxError(409, `${team.name} is a standing team: its sessions are lanes, never closed this way; recover a lane onto its replacement (lane_recover)`);
    if (them.status === "working") throw new InboxError(409, `${them.name} is working: finish it once its turn has ended and its work is committed`);
    if (!them.paneId) throw new InboxError(409, `the office sees no pane of ${them.name}'s to close`);
    const pane = them.paneId;
    if (this.source && !this.source.available() && this.source.inOffice?.(pane)) {
      await this.source.closePane(pane);
      return { ok: true, note: `${them.name}'s session in the office is ended. It worked in your checkout, so whatever it left there is yours to land.`, closed: [pane], left: [] };
    }
    if (!this.source?.available()) throw new InboxError(409, "herdr is not running, so the pane cannot be closed: nothing was closed");
    await this.source.closePane(pane).catch((err: Error) => { throw new InboxError(502, `herdr could not close ${them.name}'s pane ${pane}: ${err.message}`); });
    return { ok: true, note: `${them.name}'s pane ${pane} is closed. It worked in your checkout, so whatever it left there is yours to land.`, closed: [pane], left: [] };
  }

  /** A member of the team's crew whose session is cut, by its office name, the name it was started under or its crew worktree. */
  private cutMember(team: Team, wanted: string): CutMember | null {
    const key = wanted.trim().toLowerCase();
    if (!key) return null;
    const repoRoot = this.repos.repoOf(team);
    for (const session of this.source?.cutSessions?.() ?? []) {
      if (!session.agentId) continue;
      const row = this.db.prepare("SELECT id, name FROM world_agents WHERE id = ? AND team_id = ? AND role <> 'lead' AND removed = 0").get(session.agentId, team.id) as Row | undefined;
      if (!row) continue;
      const tree = session.worktree;
      const names = [str(row.name), session.name ?? "", ...(tree ? [tree, basename(tree)] : [])].map((n) => n.toLowerCase());
      if (names.includes(key) || (!!tree && !!repoRoot && placeFor(repoRoot, wanted.trim())?.path === tree)) return { session, id: str(row.id), name: str(row.name) };
    }
    return null;
  }

  /**
   * A lead moves one of its crew to another team (`inbox crew move NAME --to TEAM`, `POST /api/agent/crew/move`): the
   * member, named as `crew_finish` takes it (its office or herdr name, or its crew worktree), goes with its crew worktree
   * (`move`). Refused for someone not on the lead's team, a lead, and a member not in a crew worktree of its own (one
   * started shared works in the lead's checkout, which stays the team's).
   */
  moveCrew(session: SessionInput, member: string, to: string): CrewMoved {
    const me = this.roster.resolve(session);
    if (!me.teamId) throw new InboxError(409, "you are on no team, so no crew member is yours to move", "not_your_crew");
    const team = this.store.team(me.teamId);
    if (me.role !== "lead") throw new InboxError(403, `only ${team.name}'s lead moves its crew`, "not_lead");
    const wanted = member.trim();
    if (!wanted) throw new InboxError(400, "name the crew member: inbox crew move NAME --to TEAM");
    const state = this.state();
    const panes = new Set((this.source?.live() ?? []).filter((l) => l.name?.trim().toLowerCase() === wanted.toLowerCase()).map((l) => l.paneId));
    const them = state.agents.find((a) => a.name.toLowerCase() === wanted.toLowerCase())
      ?? state.agents.find((a) => !!a.paneId && panes.has(a.paneId));
    const teamName = (id: string | null) => (id ? state.teams.find((t) => t.id === id)?.name ?? "another team" : null);
    let crew: CrewWorktree | undefined;
    if (them) {
      if (them.id === me.id) throw new InboxError(409, `that is you: a lead is not moved, only its crew`, "lead_not_moved");
      if (them.role === "lead") throw new InboxError(409, `${them.name} leads ${teamName(them.teamId)}: a lead is not moved, only crew`, "lead_not_moved");
      if (them.teamId !== team.id) throw new InboxError(403, `${them.name} is not your crew: it is ${them.teamId ? `on ${teamName(them.teamId)}` : "on no team"}`, "not_your_crew");
      crew = (team.crewWorktrees ?? []).find((c) => within(them.cwd, c.path));
      if (!crew) {
        throw new InboxError(409, `${them.name} works in ${them.cwd ?? "no folder the office knows"}, not in a crew worktree of its own: only a member in a crew worktree moves, and it takes the worktree along (one started shared works in your checkout, which stays ${team.name}'s)`, "not_crew_worktree");
      }
    } else {
      const repoRoot = this.repos.repoOf(team) ?? (me.cwd ? this.repos.checkout(me.cwd)?.repoRoot : null) ?? null;
      const matches = (path: string) => path === wanted || basename(path) === wanted || (!!repoRoot && placeFor(repoRoot, wanted)?.path === path);
      crew = (team.crewWorktrees ?? []).find((c) => matches(c.path));
      const elsewhere = crew ? undefined : state.teams.find((t) => t.id !== team.id && (t.crewWorktrees ?? []).some((c) => matches(c.path)));
      if (elsewhere) throw new InboxError(403, `${wanted} is not your crew: it is ${elsewhere.name}'s crew worktree`, "not_your_crew");
      if (!crew) {
        const yours = state.agents.filter((a) => a.teamId === team.id && a.role !== "lead").map((a) => a.name);
        throw new InboxError(404, `${wanted} is not one of ${team.name}'s crew${yours.length ? `; they are ${yours.join(", ")}` : "; it has none"}`, "not_your_crew");
      }
    }
    return this.move(team, crew, this.teamNamed(to, state), state, me);
  }

  /**
   * The founder puts an agent on another team (its card's team, or a drag on the board): a crew member in a crew worktree
   * goes with the worktree (`move`), so a crew worktree and whoever works in it stay on one team. Null for anyone else, and
   * for no change, which the roster places as before.
   */
  foundersMove(agentId: string, to: string): CrewMoved | null {
    const state = this.state();
    const agent = state.agents.find((a) => a.id === agentId);
    if (!agent || agent.role === "lead") return null;
    const from = this.store.teams(false).find((t) => (t.crewWorktrees ?? []).some((c) => within(agent.cwd, c.path)));
    const crew = from?.crewWorktrees?.find((c) => within(agent.cwd, c.path));
    // Onto the team that holds its worktree already, the roster's placing it there is all there is to do.
    if (!from || !crew || from.id === to) return null;
    return this.move(from, crew, this.store.team(to), state, null, agent);
  }

  /** The team `to` names, by its id or its name (case ignored). */
  private teamNamed(to: string, state: WorldState): Team {
    const wanted = to.trim();
    if (!wanted) throw new InboxError(400, "name the team to move it to: --to TEAM", "unknown_team");
    const found = state.teams.find((t) => t.id === wanted) ?? state.teams.find((t) => t.name.toLowerCase() === wanted.toLowerCase());
    if (!found) throw new InboxError(404, `there is no team called ${wanted}; the teams are ${state.teams.map((t) => t.name).join(", ")}`, "unknown_team");
    return this.store.team(found.id);
  }

  /**
   * Moves a crew worktree, with whoever works in it, from one team to another in one transaction: its record (with its dev
   * server port) becomes the target's crew worktree, and its member the target's crew, so the target's lead messages,
   * finishes and sees it as crew, its brief names the target, its lead and how the target's work lands, and its reports go
   * to that lead. Nothing on disk or in herdr is touched: pane, conversation, worktree, branch and uncommitted work stay as
   * they are, and messages already on their way are still delivered. Its member and both leads are told in one line each
   * by the office, except whoever asked (`by`), who reads the answer. Refused for the same team, and for a target working
   * in another repository than the worktree's. A member's steps on its old team's runs stay assigned to it, and the old
   * lead is told they need someone else (only a run's own team completes its steps).
   */
  private move(from: Team, crew: CrewWorktree, target: Team, state: WorldState, by: WorldAgent | null, named?: WorldAgent): CrewMoved {
    const checkout = this.repos.checkout(crew.path);
    const branch = checkout?.branch ?? null;
    // Named as `inbox pane finish` takes it: the slug its branch was made from, else its folder.
    const slug = branch?.startsWith("worktree-") ? branch.slice("worktree-".length) : basename(crew.path);
    const here = state.agents.filter((a) => a.role !== "lead" && within(a.cwd, crew.path) && (a.teamId === from.id || a.id === named?.id));
    const who = here.map((a) => a.name).join(" and ") || `nobody (no one works in ${slug} now)`;
    if (target.id === from.id) throw new InboxError(409, `${here.length ? who : slug} is already on ${target.name}`, "same_team");
    const repo = checkout?.repoRoot ?? this.repos.repoOf(from);
    const theirLead = state.agents.find((a) => a.teamId === target.id && a.role === "lead") ?? null;
    const theirs = this.repos.repoOf(target) ?? (theirLead?.cwd ? this.repos.checkout(theirLead.cwd)?.repoRoot ?? null : null);
    if (repo && theirs && repo !== theirs) {
      throw new InboxError(409, `${slug} is a worktree of ${repo}, and ${target.name} works in ${theirs}: a crew worktree moves only to a team of its own repository`, "other_repository");
    }
    const ourLead = state.agents.find((a) => a.teamId === from.id && a.role === "lead") ?? null;
    const steps = this.openSteps(from.id, here);
    // Whoever is recorded there on the old team, shown or not (an offline member keeps its record), moves with it.
    const ids = new Set(here.map((a) => a.id));
    for (const r of this.db.prepare("SELECT id, identity FROM world_agents WHERE team_id = ? AND role <> 'lead'").all(from.id) as Row[]) {
      if (within(splitIdentity(str(r.identity))[1], crew.path)) ids.add(str(r.id));
    }
    atomic(this.db, () => {
      const moved = this.db.prepare("UPDATE team_worktrees SET team_id = ? WHERE path = ? AND team_id = ? AND crew = 1").run(target.id, crew.path, from.id).changes;
      if (!moved) throw new InboxError(409, `${slug} is no longer ${from.name}'s crew worktree: nothing was moved`, "not_your_crew");
      for (const id of ids) this.db.prepare("UPDATE world_agents SET team_id = ?, role = 'member' WHERE id = ? AND role <> 'lead'").run(target.id, id);
    }, { onCommit: () => this.onChange("world") });

    const mover = by ? by.name : "the founder";
    const led = theirLead ? `, led by ${theirLead.name}` : ", which has no lead yet";
    const told: string[] = [];
    const tell = (agent: WorldAgent | null, v1: string, v2 = v1) => {
      if (!agent || agent.id === by?.id || told.includes(agent.name)) return;
      this.messages.notice(agent.id, withInboxPath(v1), { about: "crew-move", text: v2 });
      told.push(agent.name);
    };
    const report = theirLead ? `Report to ${theirLead.name} from now on` : "Report to its lead once it has one";
    for (const a of here) {
      const line = `You are now on ${target.name}${led}: ${mover} moved you there with your crew worktree ${slug}, left as it is.`;
      tell(a, `${line} ${report}; \`inbox team\` shows your new team and how its work lands.`, `${line} ${report} (report).`);
    }
    tell(theirLead, `${who} joins your crew from ${from.name} with the crew worktree ${slug}${branch ? ` (branch ${branch})` : ""}, moved by ${mover}: yours to message, finish and land from now on.`);
    const stepsLine = steps.length ? ` Its open steps on your runs need someone else: ${steps.join(", ")}.` : "";
    tell(ourLead, `${who} is now on ${target.name}${led}, with its crew worktree ${slug}, moved by ${mover}: it reports there and is no longer yours to finish.${stepsLine}`);
    const port = crew.devPort !== null ? `, dev server port ${crew.devPort}` : "";
    const note = `${who} ${here.length > 1 ? "are" : "is"} now on ${target.name}${led}, with the crew worktree ${crew.path}${branch ? ` (branch ${branch}${port})` : port}: nothing on disk or in herdr changed, and ${here.length > 1 ? "their conversations go" : "its conversation goes"} on. Told: ${told.join(", ") || "nobody"}.${steps.length ? ` Steps on ${from.name}'s runs still assigned to ${here.length > 1 ? "them" : "it"}: ${steps.join(", ")}; only ${from.name}'s crew completes them.` : ""}`;
    return { ok: true, note, members: here.map((a) => a.name), worktree: crew.path, branch, devPort: crew.devPort, from: { id: from.id, name: from.name }, to: { id: target.id, name: target.name }, told };
  }

  /** The steps on `teamId`'s open runs assigned to any of `members` and not done yet, as "NODE (run ID)": read best effort, never failing a move. */
  private openSteps(teamId: string, members: WorldAgent[]): string[] {
    if (!members.length) return [];
    const ids = new Set(members.map((a) => a.id));
    try {
      return this.pipelines.list(teamId).filter((r) => r.teamId === teamId && r.state === "open" && !r.archived)
        .flatMap((r) => r.steps.filter((s) => s.assignedTo && ids.has(s.assignedTo) && s.state !== "done" && s.state !== "inactive").map((s) => `${s.nodeId} (run ${r.id.slice(0, 8)})`));
    } catch {
      return [];
    }
  }

  /** A herdr agent name nobody in the office or herdr has: `base` itself, else `base-2`, `base-3`… (32 characters at most). */
  private freeAgentName(base: string): string {
    const taken = new Set([...this.state().agents.map((a) => a.name.toLowerCase()), ...this.source!.live().flatMap((a) => (a.name ? [a.name.toLowerCase()] : []))]);
    const stem = base.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 28).replace(/^-+|-+$/g, "") || "crew";
    for (let n = 1; ; n++) {
      const name = n === 1 ? stem : `${stem}-${n}`;
      if (!taken.has(name)) return name;
    }
  }

  /** The member herdr started in `paneId`, once the office sees it (asking herdr again once). */
  private async memberIn(paneId: string): Promise<WorldAgent> {
    let member = this.state().agents.find((a) => a.paneId === paneId);
    if (!member) {
      await this.source!.refresh?.().catch(() => {});
      member = this.state().agents.find((a) => a.paneId === paneId);
    }
    if (!member) throw new InboxError(502, `the member in pane ${paneId} is starting but the office does not see it yet: say its task to it (say) once it is in the office`);
    return member;
  }

  /**
   * A crew member's task, as its lead's own message: tagged with who sent it (never the founder's, never untagged), on a
   * thread the member's reports share, and typed by the office once the member is ready, in the talk version it reads.
   */
  private giveTask(lead: WorldAgent, member: WorldAgent, text: string): string {
    return this.messages.say(lead, { to: member.name, text }).thread!;
  }

  /** Takes back a crew worktree made a moment ago that cannot be used: its record (so its port), its folder and its untouched branch. */
  private async undoCrewWorktree(repoRoot: string, path: string, branch: string, start: string): Promise<string> {
    this.db.prepare("DELETE FROM team_worktrees WHERE path = ?").run(path);
    this.onChange("world");
    try {
      if (this.source?.available()) await this.source.removeWorktree(repoRoot, path);
      else await removeWorktreeWithGit(repoRoot, path);
    } catch (err) {
      return `the worktree ${path} stays, but is no longer your team's (it could not be removed: ${(err as Error).message})`;
    }
    const gone = deleteUntouchedBranch(repoRoot, branch, start);
    return `the worktree was removed again${gone ? "" : `, and its branch ${branch} kept`}: nothing is left of it`;
  }

  /** Whether a finish is closing the folder this agent works in, or its team: a restart would start its session there again. */
  finishing(agent: { cwd: string | null; teamId: string | null }): boolean {
    return [...this.finishes].some((f) => (!!f.teamId && f.teamId === agent.teamId) || f.folders.some((folder) => within(agent.cwd, folder)));
  }

  /**
   * Refuses a finish while someone in `folders`, or on the team going, is being restarted or switched: for some seconds no
   * session of theirs is there to close, and the next one would start in a folder that is gone. They may be listed nowhere
   * just then, so they are read by their records.
   */
  private refuseRestarting(name: string, folders: string[], teamId: string | null, stays = ` ${NOTHING_CLOSED}`): void {
    const held = this.messages.held();
    if (!held.size) return;
    const there = (this.db.prepare("SELECT id, name, team_id, identity FROM world_agents").all() as Row[])
      .filter((r) => held.has(str(r.id)) && ((!!teamId && str(r.team_id) === teamId) || folders.some((folder) => inFolder(str(r.identity), folder)))).map((r) => str(r.name));
    if (there.length) throw new InboxError(409, `${name} cannot be finished: ${there.join(" and ")} ${there.length === 1 ? "is" : "are"} being restarted or switched to another harness; finish it once that is done.${stays}`, "finish_working");
  }

  /** Runs a finish of `folders` (and of the team, when it goes): refused while someone there is being restarted, and none there is restarted until it is over. */
  private async asFinish<T>(name: string, folders: string[], teamId: string | null, run: () => Promise<T>): Promise<T> {
    this.refuseRestarting(name, folders, teamId);
    const finish = { folders, teamId };
    this.finishes.add(finish);
    try {
      return await run();
    } finally {
      this.finishes.delete(finish);
    }
  }

  /**
   * `inbox pane finish SLUG [--force]`: removes one of the caller's team's crew worktrees, the way finishing a project removes
   * its worktree. Refused while someone works there, and before anything is closed while its work has not landed:
   * anything uncommitted (always), or commits the integration branch lacks (unless `force`, which keeps the branch). Then
   * it closes the panes in it and the herdr workspace made for it, with every pane in it (by records and folder only: the
   * team's other panes stay), stops what its own agents left running there and refuses while anything else still runs
   * (finish-programs.ts), removes the folder with git (`removeCrewFolder`: ignored files such as node_modules and
   * Finder's .DS_Store go with it; a node_modules link is unlinked, its target never followed), deletes the branch when
   * every commit is on the integration branch, and lets the record go, which frees its dev server port. Before
   * anything is closed it also refuses while something runs there that it would not stop (`refuseForeign`), so its
   * member is still there to stop it. Refused later all the same, a member whose office session has ended can be brought
   * back (`crew revive`). Without herdr only the office's own sessions are closed.
   *
   * A removal that stops part way says what is left and keeps the record, branch and port; finishing it again completes it:
   * a folder git no longer lists is removed once all that is left in it is on the commit it held (`leftover`), and one whose
   * record is gone too is found by its name beside the team's repository (`strayCrewFolder`). A folder already gone lets
   * its record, git's entry and its landed branch go.
   * A lane someone added is refused: removing one only lets it go (the team's Edit form).
   */
  async finishWorktree(session: SessionInput, which: unknown, opts: { force?: boolean } = {}): Promise<{ ok: true; note: string; closed: string[]; left: string[] }> {
    if (typeof which !== "string" || !which.trim()) throw new InboxError(400, "name the crew worktree: inbox pane finish <slug>");
    const me = this.roster.resolve(session);
    if (!me.teamId) throw new InboxError(409, "you are on no team, so no crew worktree is yours to finish");
    const team = this.store.team(me.teamId);
    const repoRoot = this.repos.repoOf(team) ?? (me.cwd ? this.repos.checkout(me.cwd)?.repoRoot : null) ?? null;
    const wanted = which.trim();
    const matches = (path: string) => path === wanted || basename(path) === wanted || (!!repoRoot && placeFor(repoRoot, wanted)?.path === path);
    const crew = (team.crewWorktrees ?? []).find((c) => matches(c.path));
    let plan: CrewPlan;
    if (crew) plan = this.crewPlan(crew, !!opts.force, repoRoot);
    else {
      const lane = team.worktrees.find(matches);
      if (lane) throw new InboxError(409, `${lane} is a lane someone added to ${team.name}, not a crew worktree the office made: removing it only lets it go, on the team's Edit form`, "not_crew_worktree");
      const stray = repoRoot ? this.strayCrewFolder(wanted, repoRoot) : null;
      if (!stray) {
        const names = (team.crewWorktrees ?? []).map((c) => basename(c.path));
        throw new InboxError(404, `${wanted} is not one of ${team.name}'s crew worktrees${names.length ? `; they are ${names.join(", ")}` : "; it has none"}`, "not_crew_worktree");
      }
      plan = stray;
    }
    const name = basename(plan.path);
    if (plan.refusal) throw new InboxError(409, `${name} is not finished: ${plan.refusal.text}`, plan.refusal.code);
    return this.asFinish(name, [plan.path], null, () => this.finishCrewFolder(team, plan, name, this.messages.talkOf(me.id) === 2 ? "crew_finish" : "inbox pane finish"));
  }

  /** `finishWorktree` once its plan refuses nothing. */
  private async finishCrewFolder(team: Team, plan: CrewPlan, name: string, finish: string): Promise<{ ok: true; note: string; closed: string[]; left: string[] }> {
    if (plan.top && plan.repoRoot) await checkSecrets(this.leaving(plan.repoRoot, plan.top, plan.leftover ? plan.head : null));
    const cleanup = await this.cleanupFor({ ...this.finishScope(team, plan.path, plan.repoRoot), worktreeOnly: true });
    if (cleanup?.refusal) throw new InboxError(409, `${name} cannot be finished: ${cleanup.refusal}`);
    const programs = this.programsFor(cleanup);
    if (plan.top) await this.refuseForeign([plan.top], name, programs);
    try {
      return await this.closeAndRemove(team, plan, name, cleanup, programs, finish);
    } catch (err) {
      // Its sessions may have ended by now: while the worktree is whole they can come back, and only its lead asks for it.
      if (!cleanup?.endedSessions.length || !plan.repoRoot || !existsSync(plan.path) || !listsWorktree(plan.repoRoot, plan.path)) throw err;
      const back = cleanup.endedSessions.filter((s) => this.source?.endedAsCut?.(s.handle, `${name}'s finish was refused after its session had ended`)).map((s) => s.name);
      if (!back.length) throw err;
      this.onChange("world");
      const known = err instanceof InboxError ? err : null;
      throw new InboxError(known?.status ?? 502, `${(err as Error).message} ${back.join(" and ")}'s session has ended: crew_revive ${back.join(", ")} (\`inbox crew revive\`) brings it back in its conversation, and finishing again closes it for good.`, known?.code);
    }
  }

  /** The second half of `finishWorktree`, once nothing refused: closes what works in the worktree, then removes it. `finish` is how its caller finishes one. */
  private async closeAndRemove(team: Team, plan: CrewPlan, name: string, cleanup: FinishCleanup | null, programs: FinishPrograms, finish: string): Promise<{ ok: true; note: string; closed: string[]; left: string[] }> {
    let leftovers: string[] = [];
    this.refuseRestarting(name, [plan.path], null);
    try {
      await cleanup?.closePanes();
      // Its own workspace goes before its folder: herdr would otherwise open one on it, with a fresh shell, to remove it through.
      await cleanup?.closeOwnWorkspaces();
    } catch (err) {
      throw new InboxError(502, `a pane or the workspace of ${plan.path} could not be closed (${(err as Error).message}): nothing was removed`);
    }
    if (cleanup) leftovers = await this.releaseLeftovers(plan.path, name, cleanup.summary());
    let said: string;
    try {
      said = await this.removeCrew(plan, team.name, programs);
    } catch (err) {
      if (!(err instanceof InboxError) || err.code !== "finish_incomplete") throw err;
      const kept = plan.recorded ? `Its record${plan.devPort !== null ? `, its dev server port ${plan.devPort}` : ""} and its branch are kept` : "Its branch is kept";
      throw new InboxError(502, `${err.message}. ${kept}: ${finish} ${name} again finishes it once that is dealt with.${cleanup ? cleanup.summary() : ""}`, "finish_incomplete");
    }
    if (cleanup) await this.closeWorkspaces(team, cleanup);
    const ended = leftovers.length ? ` Ended in the office: ${leftovers.join("; ")}.` : "";
    const note = `${muchKept([plan.kept])}${name} is finished: ${said}${cleanup ? cleanup.summary() : ""}${ended}`;
    return { ok: true, note, closed: [...(cleanup?.closed ?? []), ...leftovers], left: cleanup?.left ?? [] };
  }

  /**
   * Ends the office's own sessions left running in a crew worktree being finished that it no longer runs (one a failed
   * reattach cut, its keeper and claude still there), by their records, before the folder goes; their records end. Returns
   * a line for each. Refuses (`finish_running`), with the worktree, branch and port kept, while one could not be ended:
   * its keeper or claude is not verifiably the one its record names, and the office stops nothing else.
   */
  private async releaseLeftovers(folder: string, name: string, summary: string): Promise<string[]> {
    const done = await this.source?.releaseIn?.(folder, "its crew worktree was finished");
    if (!done) return [];
    const agents = this.state().agents;
    const who = (s: LeftoverSession) => (s.agentId ? agents.find((a) => a.id === s.agentId)?.name : undefined) ?? s.name ?? "a session";
    if (done.left.length) {
      const names = done.left.map(who);
      throw new InboxError(409, `${name} is not finished: ${names.join(" and ")}'s session, which the office no longer runs, still runs in ${folder}, and the office could not verify its keeper or claude as the one its record names, so it stopped nothing. Its worktree, branch and port are kept.${summary}`, "finish_running");
    }
    return done.released.map((s) => `${who(s)}'s session, which the office no longer ran though its keeper and claude still did (${s.handle})`);
  }

  /**
   * A crew worktree's folder whose record is gone but whose removal stopped part way, named the way `inbox pane` names one
   * (slug, folder name or path) beside the team's repository: its `.git` file still names that repository, which no longer
   * lists it, and no team holds it. Null for anything else.
   */
  private strayCrewFolder(wanted: string, repoRoot: string): CrewPlan | null {
    const repoName = basename(repoRoot);
    const folder = isAbsolute(wanted) ? basename(wanted) : wanted;
    const place = placeFor(repoRoot, folder.startsWith(`${repoName}-`) ? folder.slice(repoName.length + 1) : folder);
    if (!place || (isAbsolute(wanted) && wanted !== place.path) || !existsSync(place.path)) return null;
    if (gitfileRepo(place.path) !== repoRoot) return null;
    if (this.store.teams().some((t) => t.path === place.path || t.worktrees.includes(place.path))) return null;
    const plan = this.leftoverPlan(place.path, repoRoot, null, false);
    return plan.leftover ? plan : null;
  }

  /**
   * What removing a crew worktree takes, read before anything is closed: its checkout, what has not landed, and why it must
   * stay (`refusal`): someone working there, anything uncommitted, or (unless `force`) commits not on its landing branch. A
   * worktree whose folder is already gone has nothing to refuse: only its record goes.
   */
  private crewPlan(crew: CrewWorktree, force: boolean, repoHint: string | null = null): CrewPlan {
    const checkout = checkoutOf(crew.path);
    if (!checkout || !checkout.linked || checkout.top !== crew.path) return this.leftoverPlan(crew.path, repoHint, crew.devPort, true);
    const inside = (cwd: string | null) => cwd === checkout.top || !!cwd?.startsWith(`${checkout.top}/`);
    const working = this.state().agents.filter((a) => inside(a.cwd) && a.status === "working");
    const landing = this.repos.landing(checkout);
    const changes = uncommitted(checkout.top, { dependencyLinks: true });
    let head: string | null = null;
    try { head = git(checkout.top, ["rev-parse", "HEAD"]); } catch { /* an unborn HEAD: nothing to compare a leftover with */ }
    const { ahead, replayed } = byPatch(checkout.repoRoot, head, landing.ref, notLanded(checkout.repoRoot, checkout.top, landing.ref));
    const plan: CrewPlan = { path: crew.path, top: checkout.top, repoRoot: checkout.repoRoot, branch: checkout.branch, landing, head, leftover: false, recorded: true, changes, ahead, replayed, devPort: crew.devPort, refusal: null };
    if (working.length) plan.refusal = { text: `${working.map((a) => a.name).join(" and ")} ${working.length === 1 ? "is" : "are"} still working in it`, code: "finish_working" };
    else if (changes) plan.refusal = { text: `${count(changes, "uncommitted change")} in ${checkout.top}: commit and land ${changes === 1 ? "it" : "them"} first. Nothing was closed or removed.`, code: "finish_uncommitted" };
    else if (ahead && !force) plan.refusal = { text: `${count(ahead, "commit")} not on ${landing.name}: land ${ahead === 1 ? "it" : "them"} first, or finish it anyway with --force and keep its branch. Nothing was closed or removed.`, code: "finish_unlanded" };
    return plan;
  }

  /** A worktree about to go, with the name its project gives the dev server port, as the check of its `.env*` files needs it. */
  private leaving(repoRoot: string, top: string, head: string | null = null): Leaving {
    const main = this.repos.checkout(repoRoot);
    return { repoRoot, top, head, portName: (main && this.repos.devServer(main)?.env) ?? null };
  }

  /**
   * A crew worktree's folder that is no checkout: gone (`top` null: its record, git's entry for it and its landed branch are
   * what is left to go), or left half removed by a removal git stopped part way (`leftover`: git no longer lists it, its
   * files are compared with its branch before they go). Its repository is the one its `.git` file names, else `repoHint`;
   * its branch is the one `inbox pane` gave it (`worktree-<slug>`) when that still exists. Refused while someone works
   * in it, or when git still lists a folder that it cannot read.
   */
  private leftoverPlan(path: string, repoHint: string | null, devPort: number | null, recorded: boolean): CrewPlan {
    const repoRoot = gitfileRepo(path) ?? repoHint;
    const plan: CrewPlan = { path, top: null, repoRoot, branch: null, landing: null, head: null, leftover: false, recorded, changes: 0, ahead: 0, replayed: 0, devPort, refusal: null };
    const main = repoRoot ? checkoutOf(repoRoot) : null;
    if (!repoRoot || !main) return plan;
    const landing = this.repos.landing(main);
    const folder = basename(path);
    const place = folder.startsWith(`${main.repoName}-`) ? placeFor(repoRoot, folder.slice(main.repoName.length + 1)) : null;
    plan.landing = landing;
    plan.branch = place && place.path === path && branchExists(repoRoot, place.branch) ? place.branch : null;
    if (plan.branch) Object.assign(plan, byPatch(repoRoot, `refs/heads/${plan.branch}`, landing.ref, branchNotLanded(repoRoot, plan.branch, landing.ref)));
    if (!existsSync(path)) return plan;
    if (listsWorktree(repoRoot, path)) {
      plan.refusal = { text: `git lists ${path} as a worktree of ${repoRoot}, but it cannot be read as one: nothing was closed or removed`, code: "finish_unreadable" };
      return plan;
    }
    plan.top = path;
    plan.leftover = true;
    plan.head = plan.branch ? `refs/heads/${plan.branch}` : landing.ref;
    const working = this.state().agents.filter((a) => (a.cwd === path || !!a.cwd?.startsWith(`${path}/`)) && a.status === "working");
    if (working.length) plan.refusal = { text: `${working.map((a) => a.name).join(" and ")} ${working.length === 1 ? "is" : "are"} still working in it`, code: "finish_working" };
    return plan;
  }

  /**
   * Removes a crew worktree whose plan refused nothing and whose panes and own workspace are closed: refuses
   * (`finish_running`) while anything still runs inside once what its own agents left there is stopped (`programs`); looks again for work written since the plan (`stillAsRead`); removes the folder with git, never
   * through herdr, which removes a worktree only through a workspace open on it and would open one (`removeCrewFolder`);
   * deletes the branch when every commit is on the landing branch; and lets the record go, freeing its port. Returns what
   * was done. A removal that stops part way throws `finish_incomplete`, saying what is left, with the record kept.
   */
  private async removeCrew(plan: CrewPlan, team: string, programs: FinishPrograms): Promise<string> {
    const free = () => {
      if (!plan.recorded) return;
      this.db.prepare("DELETE FROM team_worktrees WHERE path = ?").run(plan.path);
      this.onChange("world");
    };
    const port = plan.devPort !== null ? `, and its dev server port ${plan.devPort} is free` : "";
    if (!plan.top || !plan.repoRoot) {
      // git may still list it, its folder gone: that entry goes too, so its branch can.
      if (plan.repoRoot && listsWorktree(plan.repoRoot, plan.path)) await removeWorktreeWithGit(plan.repoRoot, plan.path).catch(() => {});
      free();
      return `its folder ${plan.path} was already gone, so only its record went${port}.${this.crewBranchFate(plan)}`;
    }
    const before = programs.stopped.length;
    const running = await programs.stop(plan.top);
    const found = [{ folder: plan.top, running }];
    if (running.length) throw this.runningThere("", found, await this.held(found, programs), programs, "still ", `Its worktree, branch and port are kept.${programs.said(before)}`, null);
    const stopped = programs.said(before);
    if (!plan.leftover) this.stillAsRead(plan.top, plan.head, { dependencyLinks: true }, "Its sessions are closed; its worktree, branch and port are kept.");
    let kept: Kept | null = null;
    try {
      kept = await keepIgnored(this.leaving(plan.repoRoot, plan.top, plan.leftover ? plan.head : null), this.leftovers, { team, branch: plan.branch, at: this.now() });
      await removeCrewFolder(plan.repoRoot, plan.top, plan.head ?? "HEAD");
    } catch (err) {
      if (err instanceof InboxError) throw err;
      throw new InboxError(502, `${plan.top} is not removed: ${(err as Error).message}${kept ? `. ${keptText(kept)}` : ""}`, "finish_incomplete");
    }
    plan.kept = kept;
    free();
    return `${plan.top}${plan.leftover ? ", which an earlier finish left half removed," : ""} is removed${port}.${stopped}${kept ? ` ${keptText(kept)}` : ""}${this.crewBranchFate(plan)}`;
  }

  /**
   * Deletes a removed crew worktree's branch when every commit is on its landing branch, by history or as a replayed copy of
   * the same patch, and says what became of it. One whose commits are only copies there is deleted once its tip is checked
   * again, and the note gives that tip, so it can be brought back.
   */
  private crewBranchFate(plan: CrewPlan): string {
    if (!plan.branch || !plan.repoRoot || !plan.landing) return "";
    if (plan.ahead) return ` Branch ${plan.branch} is kept: ${count(plan.ahead, "commit is", "commits are")} not on ${plan.landing.name} yet.`;
    if (deleteLandedBranch(plan.repoRoot, plan.branch, plan.landing.ref)) return ` Branch ${plan.branch} is deleted: its commits are on ${plan.landing.name}.`;
    const tip = plan.replayed ? this.deleteReplayedBranch(plan.repoRoot, plan.branch, plan.landing.ref) : null;
    return tip
      ? ` Branch ${plan.branch} is deleted: its ${plan.replayed === 1 ? "commit is" : `${plan.replayed} commits are`} on ${plan.landing.name} as ${plan.replayed === 1 ? "a replayed copy, the same patch" : "replayed copies, the same patches"}; its tip was ${tip} (git branch ${plan.branch} ${tip} brings it back).`
      : ` Branch ${plan.branch} is kept.`;
  }

  /** Deletes `branch` when, checked again now, every commit on it is on `ref` by patch; its tip's short id when it did. */
  private deleteReplayedBranch(repoRoot: string, branch: string, ref: string): string | null {
    try {
      const tip = git(repoRoot, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
      if (unlandedPatches(repoRoot, tip, ref) !== 0) return null;
      git(repoRoot, ["branch", "-D", branch]);
      return tip.slice(0, 12);
    } catch {
      return null;
    }
  }

  /**
   * The second look at a worktree about to go, once its sessions are closed and nothing runs there: a file or a
   * commit made since the finish first read it, refuses, and the worktree stays (`stays` says what is kept). git looks once more
   * as it removes it.
   */
  private stillAsRead(top: string, head: string | null, opts: { dependencyLinks?: boolean }, stays: string): void {
    const changes = uncommitted(top, opts);
    if (changes) throw new InboxError(409, `${count(changes, "uncommitted change")} came into ${top} while it was being finished: commit and land ${changes === 1 ? "it" : "them"} first. ${stays}`, "finish_uncommitted");
    let now: string | null = null;
    try { now = git(top, ["rev-parse", "HEAD"]); } catch { /* an unborn HEAD, as it may have been read before */ }
    if (now !== head) throw new InboxError(409, `a commit came into ${top} while it was being finished: finish it again, and it is judged with that commit. ${stays}`, "finish_unlanded");
  }

  /** What finishing closes: with herdr its panes and workspaces too, without it only the office's own sessions. Null in an office that sees no agents. */
  private async cleanupFor(scope: FinishScope): Promise<FinishCleanup | null> {
    return this.source ? FinishCleanup.plan(this.source, { ...scope, officeOnly: !this.source.available() }) : null;
  }

  /** What still runs in the folders a finish removes, and what of it the office may stop. */
  private programsFor(cleanup: FinishCleanup | null): FinishPrograms {
    return new FinishPrograms(this.source ?? undefined, cleanup, (id) => this.state().agents.find((a) => a.id === id)?.name);
  }

  /**
   * Before anything is closed, while whoever works there can still be asked: refuses while something runs in `folders` that
   * this finish does not stop (finish-programs.ts): one of an agent who works on, or one the office cannot say who started
   * (a terminal of someone's own), naming it. What its own agents started is stopped once they are closed.
   */
  private async refuseForeign(folders: string[], name: string, programs: FinishPrograms, press: Press | null = null): Promise<void> {
    const found: Found[] = [];
    for (const folder of folders) found.push({ folder, running: await programs.holdingBack(folder) });
    if (!found.some((f) => f.running.length)) return;
    const held = await this.held(found, programs);
    // The founder's press stops exactly what they were shown: anything else, or one it may not stop, shows them the list again.
    if (press?.stop && held?.every((p) => !p.kept && press.stop!.some((s) => s.pid === p.pid && s.start === p.start))) return programs.press(held);
    throw this.runningThere(`${name} cannot be finished: `, found, held, programs, "", "Nothing was closed or removed.", press ? true : null);
  }

  /** `found` in plain words; null when the Mac did not say what they are, which refuses all the same. */
  private held(found: Found[], programs: FinishPrograms): Promise<HeldProgram[] | null> {
    return describeHeld(found.flatMap(({ folder, running }) => running.map((program) => ({
      program, folder, agent: programs.who(program), devPort: this.devPortOf(folder),
    })))).catch(() => null);
  }

  private devPortOf(folder: string): number | null {
    const row = this.db.prepare("SELECT dev_port FROM team_worktrees WHERE path = ?").get(folder) as Row | undefined;
    return row?.dev_port == null ? null : Number(row.dev_port);
  }

  /** The refusal of a finish while something runs that it does not stop; for the founder (`untouched` given) with the list of it. */
  private runningThere(lead: string, found: Found[], held: HeldProgram[] | null, programs: FinishPrograms, still: string, stays: string, untouched: boolean | null): InboxError {
    const what = held?.length ? ` What runs: ${held.map(heldWords).join("; ")}.` : "";
    const said = found.filter((f) => f.running.length).map((f) => stillRuns(f.running, f.folder, programs, still)).join("; and ");
    const err = new InboxError(409, `${lead}${said}, then finish it again. ${stays}${what}`, "finish_running");
    if (held && untouched !== null) err.held = { programs: held, untouched };
    return err;
  }

  updateTeam(id: string, patch: { name?: string; purpose?: string; handsTo?: string | null; leadRole?: string; leadRolePath?: string; mergeInstruction?: string; mergeInstructionPath?: string }): Team {
    const team = this.store.team(id);
    const merge: Partial<{ text: string; path: string }> = {};
    if (patch.mergeInstruction !== undefined) {
      merge.text = patch.mergeInstruction.trim();
      if (merge.text.length > MERGE_TEXT_MAX_CHARS) throw new InboxError(400, `the merge instruction is at most ${MERGE_TEXT_MAX_CHARS} characters; put a longer one in a file in the repository and set its path`);
    }
    if (patch.mergeInstructionPath !== undefined) {
      merge.path = patch.mergeInstructionPath.trim();
      if (merge.path.length > MERGE_PATH_MAX_CHARS || /[\0\r\n]/.test(merge.path)) throw new InboxError(400, "the merge instruction file is one path, such as .claude/skills/worktree-sync/SKILL.md");
    }
    const role: Partial<{ text: string; path: string }> = {};
    if (patch.leadRole !== undefined) {
      role.text = patch.leadRole.trim();
      if (role.text.length > ROLE_TEXT_MAX_CHARS) throw new InboxError(400, `the lead role is at most ${ROLE_TEXT_MAX_CHARS} characters; put a longer one in a file in the repository and set its path`);
    }
    if (patch.leadRolePath !== undefined) {
      role.path = patch.leadRolePath.trim();
      if (role.path.length > ROLE_PATH_MAX_CHARS || /[\0\r\n]/.test(role.path)) throw new InboxError(400, "the lead role file is one path, such as .claude/skills/mission-control/SKILL.md");
    }
    const name = patch.name === undefined ? team.name : this.store.name(patch.name, id);
    if (patch.handsTo === id) throw new InboxError(400, "a team cannot hand its work to itself");
    if (patch.handsTo) this.store.team(patch.handsTo);
    this.db
      .prepare("UPDATE teams SET name = ?, purpose = ?, hands_to = ? WHERE id = ?")
      .run(name, patch.purpose === undefined ? team.purpose : patch.purpose.trim(), patch.handsTo === undefined ? team.handsTo : patch.handsTo, id);
    if (role.text !== undefined || role.path !== undefined) this.store.leadRoles.set(id, role);
    if (merge.text !== undefined || merge.path !== undefined) this.store.mergeInstructions.set(id, merge);
    this.onChange("world");
    return this.store.team(id);
  }

  /**
   * The worktrees a team owns and the ones it could own: the other linked worktrees of the
   * repositories it and its agents work in that no team owns yet.
   */
  worktrees(id: string): { worktrees: string[]; available: string[] } {
    const team = this.store.team(id);
    const owned = new Set(this.store.teams(false).flatMap((t) => [t.path, ...t.worktrees].filter((p): p is string => !!p)));
    const roots = new Set<string>();
    const cwds = [team.path, ...team.worktrees, ...this.snapshot().agents.filter((a) => a.teamId === id).map((a) => a.cwd)];
    for (const cwd of cwds) {
      const checkout = cwd ? this.repos.checkout(cwd) : null;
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
    return this.ownWorktree(id, path, { crew: false, devPort: null });
  }

  /** Records a worktree as the team's: a lane someone added, or a crew worktree the office made with its dev server port. */
  private ownWorktree(id: string, path: unknown, as: { crew: boolean; devPort: number | null }): Team {
    const team = this.store.team(id);
    if (typeof path !== "string" || !isAbsolute(path)) throw new InboxError(400, "name the worktree by its full path");
    const checkout = checkoutOf(path);
    if (!checkout) throw new InboxError(400, `${path} is not a git checkout`);
    if (!checkout.linked) throw new InboxError(400, `${checkout.top} is the repository's main checkout, not a worktree`);
    const top = checkout.top;
    const owner = this.store.teams().find((t) => t.path === top || t.worktrees.includes(top));
    if (owner?.id === id) throw new InboxError(409, `${team.name} already works in ${top}`);
    if (owner) {
      throw new InboxError(409, owner.path === top
        ? `${top} is ${owner.name}'s own worktree. To make it ${team.name}'s, merge ${owner.name} into ${team.name} (Edit ${owner.name}, then Merge into…).`
        : `${top} is already one of ${owner.name}'s worktrees; remove it there first`);
    }
    const repo = this.repos.repoOf(team);
    if (repo && repo !== checkout.repoRoot) throw new InboxError(409, `${top} is in another repository than ${team.name}'s (${repo})`);
    this.db.prepare("INSERT INTO team_worktrees (path, team_id, added_at, crew, dev_port) VALUES (?, ?, ?, ?, ?)").run(top, id, this.now().toISOString(), as.crew ? 1 : 0, as.devPort);
    this.onChange("world");
    return this.store.team(id);
  }

  /**
   * Lets a team's lane go. Only the record goes: the folder, its branch and whoever works there are left as they are. A crew
   * worktree let go this way frees its dev server port with its record; `inbox pane finish` is what removes one.
   */
  removeWorktree(id: string, path: unknown): Team {
    const team = this.store.team(id);
    if (typeof path !== "string" || !team.worktrees.includes(path)) {
      throw new InboxError(team.path === path ? 409 : 404, team.path === path ? `${path} is ${team.name}'s own worktree; finish the project to remove it` : `${team.name} has no worktree ${String(path)}`);
    }
    this.db.prepare("DELETE FROM team_worktrees WHERE path = ? AND team_id = ?").run(path, id);
    this.onChange("world");
    return this.store.team(id);
  }

  /**
   * Folds a project into another team: its worktree (and its lanes) become the target's lanes, its
   * agents join the target as members, and what was said to it, handed over by it or to it follows.
   * Then the project is forgotten. Unlike finishing, nothing on disk is touched: no worktree,
   * branch, pane or process. Refused while work waits for its review, or for a standing team whose
   * lanes would be left without a team.
   */
  mergeTeam(id: string, into: unknown): { ok: true; note: string; team: Team } {
    const source = this.store.team(id);
    if (typeof into !== "string" || !into) throw new InboxError(400, "pick the project or team to merge into");
    const target = this.store.team(into);
    if (target.id === source.id) throw new InboxError(400, `${source.name} cannot be merged into itself`);
    const waiting = this.db.prepare("SELECT title FROM work WHERE to_team_id = ? AND state = 'in_review'").all(id) as Row[];
    if (waiting.length) {
      throw new InboxError(409, `${source.name} still has work to review (${waiting.map((w) => `"${str(w.title)}"`).join(", ")}). Its agents would lose track of it: review it first, then merge.`);
    }
    if (source.standing && source.worktrees.length) {
      throw new InboxError(409, `${source.name} is a standing team with worktrees of its own (${source.worktrees.join(", ")}). Remove them from ${source.name} first, or add them to ${target.name}, so none is left without a team.`);
    }
    const moving = [source.path, ...source.worktrees].filter((p): p is string => !!p);
    const repo = this.repos.repoOf(target);
    const elsewhere = repo ? moving.find((p) => { const c = this.repos.checkout(p); return c && c.repoRoot !== repo; }) : undefined;
    if (elsewhere) throw new InboxError(409, `${elsewhere} is in another repository than ${target.name}'s (${repo}), so it cannot be one of its worktrees`);
    const members = this.state().agents.filter((a) => a.teamId === id).map((a) => a.name);
    const at = this.now().toISOString();
    atomic(this.db, () => {
      // Its lanes and crew worktrees move as they are, keeping their dev server ports; its own worktree becomes a lane.
      this.db.prepare("UPDATE team_worktrees SET team_id = ? WHERE team_id = ?").run(target.id, id);
      if (source.path) this.db.prepare("INSERT INTO team_worktrees (path, team_id, added_at) VALUES (?, ?, ?)").run(source.path, target.id, at);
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
    return { ok: true, note: `${source.name} is merged into ${target.name}.${where}${who}`, team: this.store.team(target.id) };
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
   *
   * Its crew worktrees (those the office made, `inbox pane`) go with it the way its own worktree does: anything unlanded in
   * one refuses the finish as its own would (`force` past unlanded commits, keeping that branch), what works in one is closed,
   * and each is removed with its branch once landed, freeing its port. A team going without a worktree of its own to remove
   * (a standing team disbanded, a project whose folder is gone) refuses nothing for them: each landed one is removed, and
   * one holding unlanded work is kept on disk and let go, said in the note.
   */
  async deleteTeam(id: string, opts: { force?: boolean; stop?: Array<{ pid: number; start: string }> } = {}): Promise<{ ok: true; note: string; closed: string[]; left: string[] }> {
    const team = this.store.team(id);
    if (this.db.prepare("SELECT 1 FROM work WHERE to_team_id = ? AND state = 'in_review'").get(id)) {
      throw new InboxError(409, `${team.name} still has work under review`);
    }
    const checkout = team.path ? checkoutOf(team.path) : null;
    if (!checkout) {
      // What a revive needs, read while the team's panes are still open (records/finished.ts); a standing team is not a project.
      const home = team.standing ? null : this.repositoryOfGone(team);
      const record = team.standing ? null : this.gatherFinished(team, home?.repoRoot ?? this.repos.repoOf(team), home ? this.repos.landing(home) : null, () => false);
      // Its crew worktrees whose work has landed go first, so their panes are closed by folder and not listed as staying.
      const crew = await this.removeLandedCrew(team);
      // Its worktree is gone, but the panes and workspace it had may not be.
      let cleanup: FinishCleanup | null = null;
      const nothing = { closed: [] as string[], left: [] as string[] };
      if (!team.standing && team.path) {
        cleanup = await this.cleanupFor({ ...this.finishScope(team, team.path, null), lanes: crew.kept });
        if (cleanup) {
          if (!cleanup.refusal) { await cleanup.closePanes().catch((err) => cleanup!.left.push(`its panes could not be closed: ${(err as Error).message}`)); await this.closeWorkspaces(team, cleanup); }
          else cleanup.left.push(`nothing was closed: ${cleanup.refusal}`);
        }
      }
      const done = cleanup ?? nothing;
      const result = { closed: [...crew.closed, ...done.closed], left: [...crew.left, ...done.left] };
      const detail = cleanup?.summary() ?? "";
      await this.keepFinished(record);
      const about = team.standing || !team.branch ? "" : ` ${this.finishBranchOfGone(home, team.branch)}`;
      atomic(this.db, () => { if (record) this.finished!.write(record); this.store.forget(team, { reason: "deleted" }); });
      // Nothing else on disk is touched: not the folder if it comes back, nor what git keeps of its worktree.
      const gone = team.missing?.some((m) => m.path === team.path) ? `its folder ${team.path} is missing` : "its worktree was already gone";
      const note = `${muchKept(crew.files)}${team.standing ? `${team.name} is disbanded.` : `${team.name} is finished; ${gone}.${about}`}${crew.said.map((x) => ` ${x}`).join("")}${detail}`;
      if (!team.standing) this.tellFounder(team, note);
      return { ok: true, note, ...result };
    }
    const going = [...(checkout.linked ? [checkout.top] : []), ...(team.crewWorktrees ?? []).map((c) => c.path)];
    const working = this.state().agents.filter((a) => a.teamId === id && a.status === "working");
    if (working.length) throw new InboxError(409, `${working.map((a) => a.name).join(" and ")} ${working.length === 1 ? "is" : "are"} still working on ${team.name}`);
    return this.asFinish(team.name, going, id, () => this.finishProject(team, checkout, going, opts));
  }

  /** `deleteTeam` for a team whose checkout is there; `going`: the folders that go with it. */
  private async finishProject(team: Team, checkout: Checkout, going: string[], opts: { force?: boolean; stop?: Array<{ pid: number; start: string }> }): Promise<{ ok: true; note: string; closed: string[]; left: string[] }> {
    const { id } = team;
    const crew = (team.crewWorktrees ?? []).map((c) => this.crewPlan(c, !!opts.force, checkout.repoRoot));
    const busy = crew.find((c) => c.refusal?.code === "finish_working");
    if (busy) throw new InboxError(409, `${team.name} cannot be finished: in ${busy.top}, ${busy.refusal!.text}`);
    const inside = (cwd: string | null) => cwd === checkout.top || !!cwd?.startsWith(`${checkout.top}/`);
    const crewTops = crew.flatMap((c) => (c.top ? [c.top] : []));
    const inCrew = (cwd: string | null) => crewTops.some((t) => cwd === t || !!cwd?.startsWith(`${t}/`));
    const landing = this.repos.landing(checkout);
    const changes = uncommitted(checkout.top);
    let head: string | null = null;
    try { head = git(checkout.top, ["rev-parse", "HEAD"]); } catch { /* an unborn HEAD */ }
    const ahead = notLanded(checkout.repoRoot, checkout.top, landing.ref);
    const crewUnlanded = crew.filter((c) => c.changes || (c.ahead && !opts.force));
    if (changes || (ahead && !opts.force) || crewUnlanded.length) this.refuseUnlanded(team, checkout, (cwd) => inside(cwd) || inCrew(cwd), landing.name, changes, ahead, crewUnlanded);
    for (const c of crew) if (c.top && c.repoRoot) await checkSecrets(this.leaving(c.repoRoot, c.top, c.leftover ? c.head : null));
    if (checkout.linked) await checkSecrets(this.leaving(checkout.repoRoot, checkout.top));
    // Without herdr the office ends its own sessions and git removes the worktree; what else runs there it never stops.
    const herdr = !!this.source?.available();
    // The team's own worktree and its crew worktrees are the only folders whose panes are the team's by place; a main checkout is shared.
    const top = checkout.linked ? checkout.top : null;
    const lanes = team.worktrees.filter((p) => !crew.some((c) => c.path === p));
    const cleanup = await this.cleanupFor({ ...this.finishScope(team, top, checkout.repoRoot), lanes, alsoRemoved: crewTops });
    if (!cleanup) throw new InboxError(409, `this office sees no agents, so it cannot close ${team.name}'s: nothing was closed or removed`);
    if (cleanup.refusal) throw new InboxError(409, `${team.name} cannot be finished: ${cleanup.refusal}`);
    const inLane = (cwd: string | null) => lanes.some((l) => cwd === l || !!cwd?.startsWith(`${l}/`));
    for (const a of this.state().agents.filter((x) => (top && inside(x.cwd)) || inCrew(x.cwd) || (x.teamId === id && !inLane(x.cwd))).filter((x) => x.paneId)) {
      const why = this.roster.standingGuard(a);
      if (why) throw new InboxError(409, `${team.name} cannot be finished: ${why}`);
    }
    // A worktree git keeps locked (Claude Code locks the ones it makes under .claude/worktrees) is refused before anything
    // closes while the session holding it runs; a lock whose session is gone is taken off.
    let unlocked = false;
    if (top) {
      try {
        unlocked = (await unlockStaleClaude(checkout.repoRoot, checkout.top)) === "unlocked";
      } catch (err) {
        if (err instanceof WorktreeLocked) throw new InboxError(409, `${team.name} cannot be finished: ${err.message}. Nothing was closed or removed.`, "finish_locked");
        throw new InboxError(502, `${team.name} cannot be finished: git could not take the lock off ${checkout.top} (${(err as Error).message}). Nothing was closed or removed.`);
      }
    }
    const programs = this.programsFor(cleanup);
    await this.refuseForeign([...(top ? [top] : []), ...crewTops], team.name, programs, { stop: opts.stop ?? null });
    // What a revive needs, read while the panes are still open (records/finished.ts).
    const record = this.gatherFinished(team, checkout.repoRoot, landing, (cwd) => inside(cwd) || inCrew(cwd));
    let stopped = "";
    let halfway: string | null = null;
    let kept: Kept | null = null;
    this.refuseRestarting(team.name, going, id);
    try {
      await cleanup.closePanes();
      // The crew worktrees' own workspaces go before their folders (removeCrew); one that stays is said, and its folder is still tried.
      await cleanup.closeOwnWorkspaces().catch((err) => cleanup.left.push(`a crew worktree's own workspace could not be closed: ${(err as Error).message}`));
      if (!herdr) for (const folder of [...(top ? [top] : []), ...crewTops]) await this.releaseLeftovers(folder, team.name, cleanup.summary());
      if (top) {
        const stays = `${team.name} is not finished: its ${herdr ? "panes" : "sessions"} are closed, and its worktree and branch are kept.`;
        const running = await programs.stop(checkout.top)
          .catch((err: Error) => { throw new InboxError(502, `${team.name} is not finished, though its ${herdr ? "panes" : "sessions"} are closed: ${err.message}. Its worktree is kept.${programs.said()}`, "finish_incomplete"); });
        const found = [{ folder: checkout.top, running }];
        if (running.length) throw this.runningThere("", found, await this.held(found, programs), programs, "still ", `${stays}${programs.said()}`, false);
        stopped = programs.said();
        if (!herdr) this.stillAsRead(checkout.top, head, {}, stays);
      }
      if (top) {
        kept = await keepIgnored(this.leaving(checkout.repoRoot, checkout.top), this.leftovers, { team: team.name, branch: checkout.branch, at: this.now() })
          .catch((err: Error) => { throw new InboxError(err instanceof InboxError ? err.status : 502, `${team.name} is not finished, though its ${herdr ? "panes" : "sessions"} are closed: ${err.message}`, err instanceof InboxError ? err.code : "finish_incomplete"); });
        halfway = await this.removeOwnWorktree(checkout).catch((err: Error) => { throw new Error(`${err.message}${kept ? `. ${keptText(kept)}` : ""}`); });
      }
    } catch (err) {
      if (err instanceof InboxError) throw err;
      throw new InboxError(502, `${herdr ? "herdr" : "git"} could not remove ${checkout.top}: ${(err as Error).message}`);
    }
    const crewSaid: string[] = [];
    for (const plan of crew) {
      // The project is gone by now: a crew worktree that cannot be removed is said and let go with it (its port freed).
      crewSaid.push(`Crew worktree ${basename(plan.path)}: ${await this.removeCrew(plan, team.name, programs).catch((err: Error) => `${err.message}; it is kept on disk and let go.`)}`);
    }
    await this.closeWorkspaces(team, cleanup);
    const branch = team.branch ?? checkout.branch;
    // Its sessions have ended: their transcripts are copied a last time, and the tip is kept under a ref before its branch may go.
    await this.keepFinished(record);
    // A branch with commits not on the integration branch stays, even when the main checkout has them.
    const deleted = top && branch && !ahead ? deleteMergedBranch(checkout.repoRoot, branch) : false;
    atomic(this.db, () => { if (record) this.finished!.write(record); this.store.forget(team, { reason: "deleted" }); });
    const about = !branch || !top ? "" : deleted ? ` Branch ${branch} was merged and is deleted.`
      : ahead ? ` Branch ${branch} is kept: ${count(ahead, "commit is", "commits are")} not on ${landing.name} yet.` : ` Branch ${branch} is kept; its commits are on ${landing.name}.`;
    const also = `${kept ? ` ${keptText(kept)}` : ""}${unlocked ? " Its stale lock from a Claude Code session that has ended was taken off." : ""}${halfway ? ` ${halfway}` : ""}${stopped}`;
    const much = muchKept([kept, ...crew.map((c) => c.kept)]);
    const note = `${much}${team.name} is finished and ${checkout.top} ${top ? "removed" : "kept (it is the repository's main checkout)"}.${also}${about}${crewSaid.map((x) => ` ${x}`).join("")}${cleanup.summary()}`;
    const crewShort = crew.length ? `, ${count(crew.length, "crew worktree")} removed` : "";
    this.tellFounder(team, cleanup.onlyWorktree() && !kept && !crew.some((c) => c.kept) ? `${team.name} is finished: ${top ? "its worktree removed" : "its folder kept"}${crewShort}${cleanup.counted() ? `, ${cleanup.counted()}` : ""}.` : note);
    return { ok: true, note, closed: cleanup.closed, left: cleanup.left };
  }

  /**
   * Removes a project's own worktree through herdr, or with git when herdr is not running (`removeCrewFolder`). git stops at the first entry it cannot delete (often a `.DS_Store`
   * Finder writes into a folder it shows while that folder is emptied: "Directory not empty") yet forgets the worktree;
   * such a folder is finished as a crew worktree's is (`removeCrewFolder`): everything left in it must be on the commit
   * it had checked out as it is, ignored, or a `.DS_Store`, else nothing more is removed and the error says what is left.
   * Returns what to say when it was finished that way, else null; throws herdr's error while git still lists it.
   */
  private async removeOwnWorktree(checkout: Checkout): Promise<string | null> {
    let head: string | null = null;
    try { head = git(checkout.top, ["rev-parse", "HEAD"]); } catch { /* an unborn HEAD: nothing to compare a leftover with */ }
    try {
      if (this.source?.available()) await this.source.removeWorktree(checkout.repoRoot, checkout.top);
      else if (head) await removeCrewFolder(checkout.repoRoot, checkout.top, head);
      else await removeWorktreeWithGit(checkout.repoRoot, checkout.top);
      return null;
    } catch (err) {
      if (!existsSync(checkout.top)) return null;
      if (listsWorktree(checkout.repoRoot, checkout.top) || !head) throw err;
      const said = (err as Error).message;
      try {
        await removeCrewFolder(checkout.repoRoot, checkout.top, head);
      } catch (left) {
        throw new Error(`it stopped part way (${said}); ${(left as Error).message}`);
      }
      return `git stopped part way through removing it (${said}); what was left was all on ${head.slice(0, 7)}, so the rest was removed.`;
    }
  }

  /**
   * A team going without a worktree of its own to remove (a standing team disbanded, a project whose folder is gone): each
   * crew worktree whose work has all landed is removed as `inbox pane finish` removes it; one holding anything unlanded, or
   * one that cannot be cleaned up now, is kept on disk (its record goes with the team, freeing its port). Refuses nothing.
   * `kept` are the folders left, which the team's cleanup then treats as lanes that stay.
   */
  private async removeLandedCrew(team: Team): Promise<{ said: string[]; closed: string[]; left: string[]; kept: string[]; files: Kept[] }> {
    const out = { files: [] as Kept[], said: [] as string[], closed: [] as string[], left: [] as string[], kept: team.worktrees.filter((p) => !(team.crewWorktrees ?? []).some((c) => c.path === p)) };
    for (const c of team.crewWorktrees ?? []) {
      const name = basename(c.path);
      const keep = (why: string) => { out.kept.push(c.path); out.said.push(`Crew worktree ${name} is kept on disk and let go: ${why}`); };
      const plan = this.crewPlan(c, false, this.repos.repoOf(team));
      const finish = { folders: [c.path], teamId: null };
      if (plan.refusal) { keep(plan.refusal.text.replace(/ Nothing was closed or removed\.$/, "").replace(/ first, or finish it anyway with --force and keep its branch\.$/, ".")); continue; }
      try {
        this.refuseRestarting(name, [c.path], null, "");
        this.finishes.add(finish);
        const cleanup = await this.cleanupFor({ ...this.finishScope(team, plan.path, plan.repoRoot), worktreeOnly: true });
        if (cleanup?.refusal) { keep(`${cleanup.refusal}.`); continue; }
        if (plan.top && plan.repoRoot) await checkSecrets(this.leaving(plan.repoRoot, plan.top, plan.leftover ? plan.head : null));
        const programs = this.programsFor(cleanup);
        if (plan.top) await this.refuseForeign([plan.top], name, programs);
        this.refuseRestarting(name, [c.path], null, "");
        await cleanup?.closePanes();
        await cleanup?.closeOwnWorkspaces();
        out.said.push(`Crew worktree ${name}: ${await this.removeCrew(plan, team.name, programs)}`);
        if (plan.kept) out.files.push(plan.kept);
        if (cleanup) { out.closed.push(...cleanup.closed); out.left.push(...cleanup.left); }
      } catch (err) {
        keep(`${(err as Error).message.replace(/\.$/, "")}.`);
      } finally {
        this.finishes.delete(finish);
      }
    }
    return out;
  }

  /**
   * A finishing project's record (records/finished.ts): everyone on the team and anyone working in its folders, with how
   * to resume each, read before anything closes. Null without the records (a test), or when reading them fails: a finish
   * never fails for its record.
   */
  private gatherFinished(team: Team, repoRoot: string | null, landing: { ref: string; name: string } | null, inFolders: (cwd: string | null) => boolean): FinishedProject | null {
    if (!this.finished) return null;
    try {
      const agents: WorldAgent[] = this.state().agents.filter((a) => a.teamId === team.id || inFolders(a.cwd));
      const live = this.source?.live() ?? [];
      return this.finished.gather({ team, agents, live, desktops: this.desktops(), repoRoot, landing, briefOf: (id) => this.briefs.leadStartFor(id) });
    } catch {
      return null;
    }
  }

  /**
   * The repository of a project whose worktree is gone, which its folder no longer tells: the one the office opened its
   * workspace for, or one that still lists its worktree; else the one its folder's name or place says. Null when that is
   * none, or several of them have its branch.
   */
  private repositoryOfGone(team: Team): Checkout | null {
    const path = team.path;
    if (!path) return null;
    const opened = (this.db.prepare("SELECT DISTINCT repo_root FROM office_workspaces WHERE team_id = ?").all(team.id) as Row[]).map((r) => str(r.repo_root));
    const known = this.snapshot().repositories.map((r) => r.root);
    const beside = isProjectsFolder(dirname(path)) ? checkoutsIn(dirname(path)).map((r) => r.root) : [];
    const roots = [...new Set([...opened, ...known, ...beside])].filter((root) => existsSync(root));
    const sure = roots.filter((root) => opened.includes(root) || listsWorktree(root, path));
    const named = roots.filter((root) => path.startsWith(`${root}/`) || path.startsWith(`${root}-`));
    const maybe = sure.length ? sure : named;
    const having = maybe.filter((root) => !!team.branch && branchExists(root, team.branch));
    const found = having.length ? having : maybe;
    return found.length === 1 ? checkoutOf(found[0]!) : null;
  }

  /**
   * What finishing does with the branch of a project whose worktree is gone, as a sentence: as any finish, it is deleted
   * once all its commits are on the landing branch, and kept while any is not. It is also kept while a checkout has it,
   * one git still lists though its folder is missing included: that folder may come back.
   */
  private finishBranchOfGone(home: Checkout | null, branch: string): string {
    if (!home) return `Branch ${branch} is left as it is: the office cannot tell which repository it is in.`;
    try {
      if (!branchExists(home.repoRoot, branch)) return `Branch ${branch} was already gone.`;
      const landing = this.repos.landing(home);
      if (branch === landing.name) return `Branch ${branch} is kept: it is the landing branch.`;
      const ahead = branchNotLanded(home.repoRoot, branch, landing.ref);
      if (ahead) return `Branch ${branch} is kept: ${count(ahead, "commit is", "commits are")} not on ${landing.name} yet.`;
      const at = checkedOutAt(home.repoRoot, branch);
      if (at) return `Branch ${branch} is kept: git has it checked out at ${at}${existsSync(at) ? "" : ", though that folder is missing"}.`;
      if (deleteLandedBranch(home.repoRoot, branch, landing.ref)) return `Branch ${branch} was merged and is deleted.`;
    } catch { /* said below: whatever git could not answer keeps the branch */ }
    return `Branch ${branch} is kept: git could not delete it.`;
  }

  /** Brings the record's transcript copies up to date and keeps its tip under `refs/office/finished/<team>`. */
  private async keepFinished(record: FinishedProject | null): Promise<void> {
    if (!record || !this.finished) return;
    await this.finished.copy(record).catch(() => {});
    this.finished.pin(record);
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
      for (const other of this.store.teams()) if (other.id !== team.id && !other.standing && this.repos.repoOf(other) === repoRoot) this.recordWorkspace(workspaceId, other.id, repoRoot);
    }
  }

  /**
   * `GET /api/finished`: finished projects, newest first, as anyone may see them: who ran each and whether their
   * conversations can come back, never a resume token or a transcript's path; and whether it can be revived now.
   */
  async finishedProjects(): Promise<FinishedProjectView[]> {
    if (!this.finished) return [];
    const teams = new Map(this.store.teams().map((t) => [t.id, t]));
    const out: FinishedProjectView[] = [];
    for (const id of this.finished.ids()) {
      const p = this.finished.project(id);
      if (!p) continue;
      const one = async (s: FinishedSession) => ({ name: s.name, harness: s.harness, conversation: await this.conversation(s) });
      const lead = p.sessions.find((s) => s.agentId === p.leadAgentId) ?? null;
      const revived = p.revivedTeamId ? teams.get(p.revivedTeamId) ?? null : null;
      const unavailable = await this.reviveRefusal(p, revived);
      out.push({
        teamId: p.teamId, name: p.name, purpose: p.purpose, path: p.path, branch: p.branch, landing: p.landing, finishedAt: p.finishedAt,
        lead: lead ? await one(lead) : null,
        crew: await Promise.all(p.sessions.filter((s) => s.agentId !== p.leadAgentId).map(one)),
        revivedAs: revived ? { teamId: revived.id, name: revived.name } : null,
        capabilities: unavailable ? { revive: false, reviveUnavailable: unavailable.text } : { revive: true },
      });
    }
    return out;
  }

  /** Whether a finished session's own conversation can be resumed: a Claude session the harness or the office's copy still has. */
  private async conversation(s: FinishedSession): Promise<boolean> {
    if (s.harness !== "claude" || !s.resumeToken || !this.transcripts) return false;
    return this.transcripts.restorable(s.resumeToken).catch(() => false);
  }

  /** Why a finished session's conversation cannot be resumed while herdr is silent, by the Mac's own processes; null when nobody has it, or herdr answers. */
  private async heldUnseen(s: FinishedSession): Promise<string | null> {
    if (this.source?.available()) return null;
    const runs = await (this.conversationRuns?.(s.resumeToken!, s.cwd ?? "") ?? Promise.resolve({ unsure: "this office cannot tell" }));
    if (runs === "no") return null;
    return runs === "runs" ? `${s.name}'s conversation is running in a terminal` : `herdr is not running, and the office cannot tell whether a terminal runs ${s.name}'s conversation (${runs.unsure})`;
  }

  /** The guide's lead choice when it runs in the office, with the office's opener; null when it starts in a terminal. */
  private freshInOffice(choice: CrewChoice): NonNullable<AgentSource["openSession"]> | null {
    return choice.backend === "sdk" && talkOf(choice) === 2 ? this.source?.openSession?.bind(this.source) ?? null : null;
  }

  /** Why a finished project cannot be revived now, or null when it can: without herdr its lead must be able to run in the office. */
  private async reviveRefusal(p: FinishedProject, revived: Team | null): Promise<{ status: number; text: string; code: string } | null> {
    if (revived) return { status: 409, text: `${p.name} is already revived as ${revived.name}`, code: "already_revived" };
    if (!p.repoRoot || !existsSync(p.repoRoot) || !checkoutOf(p.repoRoot)) return { status: 409, text: `its repository ${p.repoRoot ?? "(unknown)"} is gone`, code: "repository_gone" };
    if (this.source?.available()) return null;
    const no = (why: string) => ({ status: 409, text: `herdr is not running, and ${why}`, code: "herdr_unavailable" });
    if (!this.source?.openSession || !this.source.claudeProjects || !this.sessionsInOffice()) return no("sessions in the office are off, so its lead has nowhere to run");
    const lead = p.sessions.find((s) => s.agentId === p.leadAgentId);
    if (lead && await this.conversation(lead)) return null;
    return this.freshInOffice(this.crew?.lead() ?? FIRST_MATE_CHOICE) ? null : no("its lead's conversation was not kept, and the crew guide starts a fresh lead in a terminal");
  }

  /**
   * `POST /api/finished/:id/revive` (founder decision 10: "lead's conversation resumed; worktree from the landing
   * branch's head; crew on the lead's choice"). A new project with the finished one's name (numbered when taken) and
   * purpose, in a new worktree on a new branch from the landing branch's head, through herdr or, when herdr is not
   * running, with git and no pane: its lead then runs in the office, whichever it ran in before. Its lead is the finished
   * lead's own Claude conversation when the harness or the office's copy still has it: the transcript is put where
   * Claude looks from the new worktree (route B, `Transcripts.restore`) and `claude --resume <id>` runs in the pane, with
   * the current brief, and a note saying what happened since. Otherwise a fresh lead on the crew tree's lead choice gets
   * its brief and a handoff built from the records (records/revive.ts). The crew are not started: the note names them,
   * and the lead starts the ones it wants. The record is kept, marked with the team it came back as.
   */
  async revive(teamId: string): Promise<ReviveResult> {
    const p = this.finished?.project(teamId);
    if (!p) throw new InboxError(404, "no finished project with that id", "not_found");
    const live = p.revivedTeamId ? this.store.teams().find((t) => t.id === p.revivedTeamId) ?? null : null;
    const refusal = await this.reviveRefusal(p, live);
    if (refusal) throw new InboxError(refusal.status, `${p.name} cannot be revived: ${refusal.text}`, refusal.code);
    const lead = p.sessions.find((s) => s.agentId === p.leadAgentId) ?? null;
    const herdr = this.source!.available();
    // Without herdr, whether its conversation can come back is settled before anything is made.
    const kept = !!lead && !herdr && await this.conversation(lead);
    const elsewhere = kept ? await this.heldUnseen(lead) : null;
    if (elsewhere) throw new InboxError(409, `${p.name} cannot be revived: ${elsewhere}. Nothing was made.`, "session_running");
    const repoRoot = p.repoRoot!;
    const landing = p.landing ?? checkoutOf(repoRoot)?.branch ?? null;
    if (!landing) throw new InboxError(409, `${p.name} cannot be revived: its landing branch is not known and the main checkout is on no branch`, "landing_unknown");
    let startSha: string | null = null;
    try { startSha = git(repoRoot, ["rev-parse", "--verify", "--quiet", `${landing}^{commit}`]).trim() || null; } catch { /* not there */ }
    if (!startSha) throw new InboxError(409, `${p.name} cannot be revived: its landing branch ${landing} is gone`, "landing_gone");

    // Its name again, or numbered; a place whose folder and branch are both free.
    const taken = (n: string) => this.store.teams().some((t) => t.name.toLowerCase() === n.toLowerCase());
    let name = p.name;
    for (let n = 2; taken(name); n++) name = `${p.name} ${n}`;
    if (!projectSlug(name)) throw new InboxError(400, `${p.name} cannot be revived: its name has no letter to name a folder by`);
    const place = this.freePlace(repoRoot, name);
    if (!place) throw new InboxError(409, `${p.name} cannot be revived: no free folder and branch beside ${repoRoot}`, "place_taken");
    const keptBranch = p.branch && p.branch !== place.branch && branchExists(repoRoot, p.branch) ? p.branch : null;

    // The pane herdr opens with the worktree; none without herdr.
    let paneId = null as string | null;
    let alsoOpened: string[] = [];
    const team = await this.claiming(name, place.path, async () => {
      try {
        if (herdr) ({ paneId, alsoOpened = [] } = await this.source!.createWorktree(repoRoot, { path: place.path, branch: place.branch, base: landing, label: name }));
        else {
          await gitWorktreeAdd(repoRoot, place.path, place.branch, landing);
          untrack(repoRoot, place.branch);
        }
      } catch (err) {
        throw new InboxError(502, `${herdr ? "herdr" : "git"} could not make the worktree: ${(err as Error).message}`);
      }
      return this.store.insert({ name, purpose: p.purpose, handsTo: null, path: checkoutOf(place.path)?.top ?? place.path, branch: place.branch, standing: false });
    });
    const path = team.path!;
    atomic(this.db, () => {
      this.db.prepare("UPDATE teams SET lead_pane = ? WHERE id = ?").run(paneId, team.id);
      this.finished!.markRevived(p.teamId, team.id);
    });
    for (const workspace of alsoOpened) this.recordWorkspace(workspace, team.id, repoRoot);
    const merge = this.repositoryMerge(repoRoot);
    if (merge) this.store.mergeInstructions.set(team.id, merge);
    this.onChange("world");

    const where: RevivedPlace = { path, branch: place.branch, landing, startSha, keptBranch };
    // A resumed Claude conversation starts as today's (v1); a fresh lead on the crew tree's lead choice, in its talk protocol.
    const brief = (talk: 1 | 2) => [
      `You run the project "${name}", working in this worktree (branch ${place.branch}, from ${landing}). It is a finished project revived.`,
      p.purpose ? `The project: ${p.purpose}` : "",
      firstMate(this.briefs.leadStart(team, [], talk), talk),
      this.pipelines.leadBrief(team.id, talk),
      ...this.leadTail(null, talk),
    ].filter(Boolean).join(" ");

    // The lead's own conversation, when Claude can be given it in the new worktree.
    let why = "";
    let resumed = false;
    const cwd = (() => { try { return realpathSync(path); } catch { return path; } })();
    const slug = `lead-${place.slug}`.slice(0, 32).replace(/-+$/, "");
    // Its level then, brought down when its model may no longer run at it.
    const level = carriedEffort(lead?.model ?? null, lead?.effort ?? null);
    const flags = lead?.model && level.effort ? ["--model", lead.model, "--effort", level.effort] : startFlags(this.crew?.lead() ?? FIRST_MATE_CHOICE);
    let leadHandle = paneId;
    let office = "";
    /** Its lead runs in the office: the pane herdr opened with the worktree is not needed. */
    const inOffice = async (handle: string): Promise<void> => {
      leadHandle = handle;
      if (paneId) await this.source!.closePane(paneId).catch(() => {});
      this.db.prepare("UPDATE teams SET lead_pane = ? WHERE id = ?").run(handle, team.id);
      await this.readsV2(handle);
    };
    const nobody = (said: string) => new InboxError(502, `${name}'s worktree ${path} is made, but no lead is running in it (${said}). Finish it, and ${p.name} can be revived again.`);
    if (!lead) why = "no lead was recorded";
    else if (lead.harness !== "claude") why = `its lead ran on ${lead.harness}, which the office cannot resume yet`;
    else if (!lead.resumeToken) why = "the office never learned its session";
    else if (!this.transcripts) why = "the office keeps no transcripts here";
    else if (!herdr && !kept) why = "its transcript is gone, and the office has no copy of it";
    else {
      // A lead that ran as the office's own session comes back as one, while the office runs Claude sessions (the preview):
      // in its seat, which ran it on talk v2 (its only way to talk), so it is resumed on v2 with the office's tools.
      const back = (lead.backend === "sdk" || !paneId) && this.source!.openSession && this.source!.claudeProjects && this.sessionsInOffice()
        ? await this.resumeInOffice(lead.resumeToken, cwd, { teamId: team.id, worktree: path, seat: "lead" }, slug, [...flags, ...talkFlags("claude", 2)], brief(2)) : null;
      if (back?.handle) {
        resumed = true;
        await inOffice(back.handle);
      } else if (back?.held) why = `its conversation is running in the office already (${back.why})`;
      // Its conversation is kept, so a fresh lead does not take its place for a start that failed: it can be tried again.
      else if (!paneId) throw nobody(`the office could not start its session: ${back?.why ?? "sessions in the office were turned off meanwhile"}`);
      else {
        if (back?.why) office = ` It ran in the office and comes back in a terminal: ${back.why}.`;
        const restored = await this.transcripts.restore(lead.resumeToken, cwd).catch((err: Error) => (why = `its transcript could not be put back: ${err.message}`, "missing" as const));
        if (restored === "missing") why ||= "its transcript is gone, and the office has no copy of it";
        else resumed = true;
      }
    }
    const now = this.now();
    const landed = landedSince(repoRoot, p.tipSha ?? p.base, startSha);
    let note: string;
    try {
      if (resumed && leadHandle !== paneId) note = revivedNote(p, where, landed, now);
      else if (resumed) {
        await this.source!.startAgent(paneId!, slug, "claude", [...resumeFlags(lead!.resumeToken!), ...flags, ...briefFlags("claude", path, brief(1))]);
        note = revivedNote(p, where, landed, now);
      } else {
        const choice = this.crew?.lead() ?? FIRST_MATE_CHOICE;
        const harness = choice.harness as Harness;
        const args = [...startFlags(choice), ...briefFlags(harness, path, brief(talkOf(choice)), talkOf(choice))];
        // In the office when the guide's lead choice runs there, as a new project's lead does (startProject).
        const failed = await this.startFresh(choice, cwd, { teamId: team.id, worktree: path }, slug, args, inOffice);
        if (failed && !paneId) throw nobody(`the office could not start its session: ${failed}`);
        if (!leadHandle) throw nobody("the crew guide starts a fresh lead in a terminal, and herdr is not running");
        if (failed) office = ` It could not start in the office (${failed}), so it runs in a terminal.`;
        if (leadHandle === paneId) await this.source!.startAgent(paneId!, slug, harness, args);
        const names = new Map(this.state().agents.map((a) => [a.id, a.name]));
        for (const s of p.sessions) names.set(s.agentId, s.name);
        const said = this.messages.list().filter((m) => p.leadAgentId && (m.fromAgentId === p.leadAgentId || m.deliveries.some((d) => d.agentId === p.leadAgentId)));
        note = handoffNote(p, where, why, { landed, own: projectCommits(repoRoot, p.base, p.tipSha), messages: said, names: (id) => (id ? names.get(id) ?? "someone" : "the founder") }, now);
      }
    } catch (err) {
      if (!paneId) throw err;
      await this.source!.refresh?.().catch(() => {});
      if (!this.source!.live().some((a) => a.paneId === paneId)) throw nobody(`herdr: ${(err as Error).message}`);
      note = resumed ? revivedNote(p, where, landed, now) : `This project, ${p.name}, is revived; its lead's conversation could not come back (${why}).`;
    }
    this.seatStarted(team.id, leadHandle!);
    await this.kickoff(team, leadHandle!, note);
    const how = resumed ? `its lead's conversation is resumed${leadHandle !== paneId ? " in the office" : ""}${level.said ? `, ${level.said}` : ""}` : `its lead starts fresh${leadHandle !== paneId ? " in the office" : ""} with a handoff (${why})`;
    return { ok: true, team: this.store.team(team.id), resumed, note: `${p.name} is revived as ${name} in ${path} on ${place.branch}, from ${landing}; ${how}.${office}` };
  }

  /**
   * The lead the office just started for a new or revived project is its lead, also when someone who once worked in that folder (a desktop session
   * the office still lists) was appointed in the moments before it ran; that one stays on the team as a member.
   */
  private seatStarted(teamId: string, handle: string): void {
    const lead = this.state().agents.find((a) => a.paneId === handle);
    if (!lead || (lead.teamId === teamId && lead.role === "lead")) return;
    atomic(this.db, () => {
      this.db.prepare("UPDATE world_agents SET role = 'member' WHERE team_id = ? AND id != ?").run(teamId, lead.id);
      this.db.prepare("UPDATE world_agents SET team_id = ?, role = 'lead' WHERE id = ?").run(teamId, lead.id);
    }, { onCommit: () => this.onChange("world") });
  }

  /** A revived project's fresh lead started in the office when the guide's choice runs there (`started` hears its handle); why it did not start, leaving nothing running, else null. */
  private async startFresh(choice: CrewChoice, cwd: string, place: { teamId: string; worktree: string }, name: string, args: string[], started: (handle: string) => Promise<void>): Promise<string | null> {
    const open = this.freshInOffice(choice);
    if (!open) return null;
    let handle: string | null = null;
    try {
      handle = open(cwd, { ...place, seat: "lead" });
      await this.source!.startAgent(handle, name, choice.harness as Harness, args);
    } catch (err) {
      if (handle) await this.source!.closePane(handle).catch(() => {});
      return (err as Error).message;
    }
    await started(handle);
    return null;
  }

  /**
   * The lead of a revived project brings back one of its finished crew (`crew_revive`, founder decision 10: "crew on the
   * lead's choice"): that member's own Claude conversation, resumed by its recorded session id under its name (numbered
   * when taken). Where it worked decides where it comes back: in the project's own folder, beside the lead in its checkout;
   * in a crew worktree, in a fresh one made as crew_start makes it (its old one is gone with the finish). With the SDK
   * preview on it runs as the office's own session (a crew seat), else `claude --resume` in a herdr pane. Refused, with
   * nothing made, when the member did not run Claude, its transcript is gone (start a fresh member instead), or its
   * conversation already runs somewhere. Its first message is a note from the records.
   *
   * In any project, a member of the lead's own crew whose session a restart cut, or whose own finish was refused after its
   * session had ended (`finishWorktree`), comes back first: the same agent on its
   * conversation, in its own worktree, with every check a login makes (`bringBackCut`).
   */
  async reviveCrew(session: SessionInput, member: string): Promise<CrewRevived> {
    const me = this.roster.resolve(session);
    if (!me.teamId) throw new InboxError(409, "you are on no team, so no finished crew is yours to bring back");
    const team = this.store.team(me.teamId);
    if (me.role !== "lead") throw new InboxError(403, `only ${team.name}'s lead brings back its crew: ask your lead`);
    const cut = this.cutMember(team, member);
    if (cut) return this.bringBackCut(cut);
    const p = this.finished?.ids().map((id) => this.finished!.project(id)).find((x) => x?.revivedTeamId === team.id) ?? null;
    if (!p) {
      const key = member.trim().toLowerCase();
      const up = this.state().agents.find((a) => a.teamId === team.id && a.role !== "lead" && a.name.toLowerCase() === key && a.paneId);
      if (up) throw new InboxError(409, `${up.name} runs already`, "already_back");
      throw new InboxError(404, `${member.trim()} is not one of ${team.name}'s crew whose session was cut, and ${team.name} is not a revived project, so it has no finished crew to bring back: start a member with crew_start`, "not_revived");
    }
    const crew = p.sessions.filter((x) => x.agentId !== p.leadAgentId);
    const wanted = member.trim().toLowerCase();
    const s = crew.find((x) => x.name.toLowerCase() === wanted);
    if (!s) throw new InboxError(404, `${member.trim()} was not on ${p.name}'s crew${crew.length ? `; it had ${crew.map((x) => x.name).join(", ")}` : "; it had none"}`, "not_finished_crew");
    const fresh = "start a fresh member with crew_start and give it what it needs";
    if (s.harness !== "claude") throw new InboxError(409, `${s.name} ran on ${s.harness}, whose conversation the office cannot resume yet: ${fresh}`, "conversation_gone");
    if (!s.resumeToken || !this.transcripts || !(await this.transcripts.restorable(s.resumeToken))) {
      throw new InboxError(409, `${s.name}'s conversation was not kept (${!s.resumeToken ? "the office never learned its session" : "its transcript is gone, and the office has no copy of it"}): ${fresh}`, "conversation_gone");
    }
    if (!this.source) throw new InboxError(409, "crew are brought back through herdr, and herdr is not running: nothing was started");
    if (this.source.live().some((l) => l.sessionId === s.resumeToken)) throw new InboxError(409, `${s.name}'s conversation is already running in a terminal`, "already_back");
    const elsewhere = await this.heldUnseen(s);
    if (elsewhere) throw new InboxError(409, `${elsewhere}: nothing was made`, "already_back");

    const inOffice = this.sessionsInOffice() && !!this.source.openSession && !!this.source.claudeProjects;
    const shared = !!p.path && !!s.cwd && (s.cwd === p.path || s.cwd.startsWith(`${p.path}/`));
    if (shared && !me.cwd) throw new InboxError(409, `${s.name} worked in the project's own checkout, and the office does not know yours`);
    if (shared && !inOffice && !this.source.openPane) throw new InboxError(409, `${s.name} worked in the project's own checkout, and this herdr cannot open a pane in yours`);
    const name = this.freeAgentName(s.name);
    const level = carriedEffort(s.model, s.effort);
    const flags = s.model && level.effort ? ["--model", s.model, "--effort", level.effort] : s.model ? ["--model", s.model] : [];
    const brief = crewMemberBrief(team.name, me.name, 1);
    // Its old crew worktree's name again when it is free.
    const repoRoot = me.cwd ? this.repos.checkout(me.cwd)?.repoRoot ?? null : null;
    const old = s.branch?.replace(/^worktree-/, "") ?? null;
    const oldPlace = old && repoRoot ? placeFor(repoRoot, old) : null;
    const slug = oldPlace && !existsSync(oldPlace.path) && !branchExists(repoRoot!, oldPlace.branch) ? old! : undefined;
    const worktree = shared ? null : await this.openWorktree(session, slug, { pane: !inOffice });
    const cwd = (() => { const at = worktree?.path ?? me.cwd!; try { return realpathSync(at); } catch { return at; } })();
    const undo = async (why: string): Promise<never> => {
      const left = worktree ? ` ${await this.undoCrewWorktree(repoRoot!, worktree.path, worktree.branch, worktree.base ?? "HEAD")}.` : "";
      throw new InboxError(502, `${s.name} could not be brought back: ${why}.${left}`);
    };

    let handle: string | null = null;
    let office = "";
    if (inOffice) {
      const back = await this.resumeInOffice(s.resumeToken, cwd, { teamId: team.id, worktree: worktree?.path ?? null, seat: "crew" }, name, flags, brief);
      if (back.held) { await undo(`its conversation is running in the office already (${back.why})`); }
      handle = back.handle;
      if (!handle && !this.source.available()) await undo(`the office could not start its session (${back.why}), and herdr is not running to open a terminal`);
      if (!handle) office = ` It could not run in the office (${back.why}), so it runs in a terminal.`;
    }
    if (!handle) {
      let pane = worktree?.paneId ?? null;
      try {
        if (!pane && worktree) pane = await this.source.openPane!(cwd, null, name);
        if (!pane) pane = await this.source.openPane!(cwd, me.paneId, name);
      } catch (err) {
        await undo(`herdr could not open a pane for it (${(err as Error).message})`);
      }
      const restored = await this.transcripts.restore(s.resumeToken, cwd).catch(() => "missing" as const);
      if (restored === "missing") { await this.source.closePane(pane!).catch(() => {}); await undo("its transcript could not be put back"); }
      try {
        await this.source.startAgent(pane!, name, "claude", [...resumeFlags(s.resumeToken), ...flags, ...briefFlags("claude", cwd, brief)]);
      } catch (err) {
        await this.source.refresh?.().catch(() => {});
        if (!this.source.live().some((a) => a.paneId === pane)) {
          await this.source.closePane(pane!).catch(() => {});
          await undo(`herdr: ${(err as Error).message}`);
        }
      }
      handle = pane!;
    }
    // On the lead's team, as a member crew_start starts is.
    this.roster.paneOpened(session, handle);
    const landed = landedSince(repoRoot, p.tipSha ?? p.base, worktree?.base ? (() => { try { return git(repoRoot!, ["rev-parse", worktree.base!]).trim(); } catch { return null; } })() : null);
    const note = crewRevivedNote(p, s, { cwd, worktree: worktree ? { branch: worktree.branch, base: worktree.base } : null, lead: me.name }, landed, this.now());
    await this.source.prompt(handle, note).catch(async () => {
      await this.source!.refresh?.().catch(() => {});
      const them = this.state().agents.find((a) => a.paneId === handle);
      if (them) this.messages.tell(them.id, { text: note });
    });
    this.onChange("world");
    const where = handle.startsWith("sdk:") ? "in the office" : "in a terminal";
    return {
      ok: true, name, inOffice: handle.startsWith("sdk:"), path: cwd, branch: worktree?.branch ?? null,
      note: `${s.name} is back ${where} as ${name}, with its own conversation, ${worktree ? `in a new crew worktree ${cwd} on ${worktree.branch}` : `in your checkout ${cwd}`}; give it its task with say.${level.said ? ` It runs ${level.said}.` : ""}${office}`,
    };
  }

  /** A cut member started again as it ran, at its lead's asking. It is told nothing: what it does next is its lead's to say. */
  private async bringBackCut(cut: CutMember): Promise<CrewRevived> {
    if (!this.bringBack) throw new InboxError(409, "this office runs no sessions itself, so it has none to start again");
    try {
      await this.bringBack(cut.session.handle);
    } catch (err) {
      const why = (err as Error).message;
      throw new InboxError(err instanceof InboxError ? err.status : 502, `${cut.name} was not brought back: ${why}`, err instanceof InboxError ? err.code : undefined);
    }
    this.onChange("world");
    const path = cut.session.cwd;
    const branch = checkoutOf(path)?.branch ?? null;
    return { ok: true, name: cut.name, inOffice: true, path, branch, note: `${cut.name} is back in the office with its own conversation, in ${path}${branch ? ` on ${branch}` : ""}. It may have been cut during a turn, and it has been told nothing: say what it should do.` };
  }

  /** Whether the office runs Claude sessions itself: the founder's preview switch (sdk/preview.ts), off by default. */
  private sessionsInOffice(): boolean {
    return new SdkPreview(this.db).enabled();
  }

  /**
   * A finished session resumed as the office's own (sdk/sdk-source.ts): opened on its conversation, its transcript put where
   * that session's claude reads (its HOME's projects folder, route B), then started with its brief appended. Gives the
   * handle, or why it cannot run there, leaving nothing running: a seat the office does not run so (a lead's not on talk
   * v2), a conversation a session already holds, a transcript that is gone, or a start that fails.
   */
  private async resumeInOffice(sessionId: string, cwd: string, place: { teamId: string; worktree: string | null; seat: "lead" | "crew" }, name: string, flags: string[], brief: string): Promise<{ handle: string | null; why: string | null; held?: boolean }> {
    let handle: string;
    try {
      handle = this.source!.openSession!(cwd, { ...place, sessionId });
    } catch (err) {
      // A session that already runs on this conversation: nothing else may resume it, here or in a terminal.
      return { handle: null, why: (err as Error).message, held: err instanceof InboxError && err.code === "session_running" };
    }
    try {
      const restored = await this.transcripts!.restore(sessionId, cwd, await this.source!.claudeProjects!(cwd));
      if (restored === "missing") throw new Error("its transcript is gone, and the office has no copy of it");
      await this.source!.startAgent(handle, name, "claude", [...flags, "--append-system-prompt", briefArgument(brief)]);
      return { handle, why: null };
    } catch (err) {
      await this.source!.closePane(handle).catch(() => {});
      return { handle: null, why: (err as Error).message };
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
  private refuseUnlanded(team: Team, checkout: Checkout, inside: (cwd: string | null) => boolean, landing: string, changes: number, ahead: number, crew: CrewPlan[] = []): never {
    const state = this.state();
    const lead = state.agents.find((a) => a.teamId === team.id && a.role === "lead");
    const told = lead ? [lead] : state.agents.filter((a) => inside(a.cwd));
    // Its crew worktrees count as its own: what they hold is the project's work too.
    const crewChanges = crew.reduce((n, c) => n + c.changes, 0);
    const crewAhead = crew.reduce((n, c) => n + c.ahead, 0);
    changes += crewChanges;
    const them = changes + ahead + crewAhead === 1 ? "it" : "them";
    const unlanded = [
      changes - crewChanges ? `${count(changes - crewChanges, "uncommitted change")} in ${checkout.top}` : "",
      ahead ? `${count(ahead, "commit")} not on ${landing}` : "",
      ...crew.map((c) => [c.changes ? `${count(c.changes, "uncommitted change")} in ${c.top}` : "", c.ahead ? `${count(c.ahead, "commit")} in ${c.top} not on ${landing}` : ""].filter(Boolean).join(" and ")),
    ].filter(Boolean).join(" and ");
    const asked = `The founder wants to finish ${team.name}, but its work has not landed: ${unlanded}. `
      + `Commit and land ${them} on ${landing} the usual way (through the project's pipeline), then tell the founder it is ready to finish`;
    const notice = withInboxPath(`${asked} with \`inbox say founder\`.`);
    const pending = this.db.prepare(`SELECT 1 FROM messages m JOIN message_deliveries d ON d.message_id = m.id
      WHERE m.from_office = 1 AND m.text = ? AND d.agent_id = ? AND d.state IN ('queued', 'sending')`);
    for (const a of told) if (!pending.get(notice, a.id)) this.messages.notice(a.id, notice, { about: "finish", text: `${asked} (say).` });
    const away = told.filter((a) => !a.paneId).length;
    const who = !told.length ? " No agent is there to tell."
      : ` ${told.map((a) => a.name).join(" and ")} ${told.length === 1 ? "was" : "were"} told to land ${them} on ${landing}${away === told.length ? " (offline: it waits for them)" : away ? " (it waits for whoever is offline)" : ""}.`;
    const why = changes ? `${unlanded}: commit and land ${them} first.` : `${unlanded}: land ${them} first, or finish anyway and keep the branch.`;
    throw new InboxError(409, `${team.name} is not finished: ${why}${who}`, changes ? "finish_uncommitted" : "finish_unlanded");
  }
}
