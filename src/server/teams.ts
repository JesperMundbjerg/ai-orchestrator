// What a team does: a project made through herdr (its worktree, its first mate, its first task), a standing team's lead, a
// session outside herdr that makes its own project, a crew member's worktree, a team's lanes, folding one team into another,
// and finishing a project (what is closed, removed and kept). The records are teamstore.ts; who is on a team is the roster.

import type { DatabaseSync } from "node:sqlite";
import { atomic } from "./store/atomic.ts";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import type { Harness, SessionInput, Team } from "../shared/types.ts";
import { startFlags, type CrewTreeStore } from "./crewtree.ts";
import { withInboxPath } from "./inboxtext.ts";
import { InboxError } from "./errors.ts";
import { projectSlug } from "../shared/slug.ts";
import { MERGE_PATH_MAX_CHARS, MERGE_TEXT_MAX_CHARS } from "./unlanded-merge.ts";
import { ROLE_PATH_MAX_CHARS, ROLE_TEXT_MAX_CHARS } from "./leadrole.ts";
import { FinishCleanup, type FinishScope } from "./finish-cleanup.ts";
import { checkoutOf, deleteMergedBranch, git, linkedWorktrees, notLanded, placeFor, processesIn, stopProcesses, uncommitted, type Checkout } from "./worktrees.ts";
import type { AgentSource } from "./agent-source.ts";
import { FIRST_MATE_CHOICE, briefFlags, firstMate, standingLead, type Briefs } from "./briefs.ts";
import type { Messages } from "./messages.ts";
import type { Pipelines } from "./pipelines/store.ts";
import type { Repositories } from "./repositories.ts";
import type { Roster } from "./roster.ts";
import { MISSING_GRACE_MS, type TeamStore } from "./teamstore.ts";
import type { WorldState } from "../shared/types.ts";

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

/** "1 commit", "2 commits"; `plural` for other forms ("1 commit is", "2 commits are"). */
const count = (n: number, one: string, plural = `${one}s`) => `${n} ${n === 1 ? one : plural}`;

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
    const place = placeFor(checkout.repoRoot, name);
    if (!place) throw new InboxError(400, "start the project's name with a letter", "invalid_name");
    if (existsSync(place.path)) throw new InboxError(409, `${place.path} already exists`, "folder_exists");
    this.refuseHeld(place.path);
    let branchTaken = false;
    try { git(checkout.repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${place.branch}`]); branchTaken = true; } catch { /* no such branch */ }
    if (branchTaken) throw new InboxError(409, `the branch ${place.branch} already exists in ${checkout.repoRoot}`, "branch_exists");
    const me = this.roster.helloAgent(session, checkout.repoRoot);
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
    const team = this.store.insert({ name, purpose, handsTo: null, path: checkoutOf(place.path)?.top ?? place.path, branch: place.branch, standing: false });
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
    if (!this.source?.available()) throw new InboxError(409, "a project gets its worktree and lead through herdr, and herdr is not running");
    const place = placeFor(repository.root, name);
    if (!place) throw new InboxError(400, "start the project's name with a letter");
    if (existsSync(place.path)) throw new InboxError(409, `${place.path} already exists`);
    this.refuseHeld(place.path);
    const base = checkoutOf(repository.root)?.branch ?? null;
    let paneId: string;
    let alsoOpened: string[] = [];
    try {
      ({ paneId, alsoOpened = [] } = await this.source.createWorktree(repository.root, { path: place.path, branch: place.branch, base, label: name }));
    } catch (err) {
      throw new InboxError(502, `herdr could not make the worktree: ${(err as Error).message}`);
    }
    const team = this.store.insert({ name, purpose, handsTo, path: checkoutOf(place.path)?.top ?? place.path, branch: place.branch, standing: false });
    this.db.prepare("UPDATE teams SET lead_pane = ? WHERE id = ?").run(paneId, team.id);
    for (const workspace of alsoOpened) this.recordWorkspace(workspace, team.id, repository.root);
    this.onChange("world");
    const next = handsTo ? this.store.team(handsTo).name : null;
    const brief = [
      `You run the project "${name}", working in this worktree (branch ${place.branch}, from ${base ?? "the main checkout"}).`,
      purpose ? `The project: ${purpose}` : "",
      firstMate(this.briefs.leadStart(team)),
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
    const repository = this.snapshot().repositories.find((r) => r.root === root) ?? this.repos.mainCheckout(root);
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
    const team = this.store.insert({ name, purpose, handsTo, path: null, branch: null, standing: true });
    this.db.prepare("UPDATE teams SET lead_pane = ? WHERE id = ?").run(paneId, team.id);
    if (merge) this.store.mergeInstructions.set(team.id, merge);
    const started = this.store.team(team.id);
    this.onChange("world");
    const next = handsTo ? this.store.team(handsTo).name : null;
    const brief = [
      `You lead the standing team "${name}" from the repository's main checkout ${repository.root} (branch ${base ?? "unknown"}), which you only read.`,
      purpose ? `The team: ${purpose}` : "",
      standingLead(this.briefs.leadStart(started, [{ cwd: repository.root, role: "lead" }])),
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
        this.store.forget(started, { reason: "deleted" });
        await this.source.closePane(paneId).catch(() => {});
        throw new InboxError(502, `${name} was not made: no lead started in ${repository.root} (herdr: ${(err as Error).message}).`);
      }
    }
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
   * A crew member's own worktree beside the repository's main checkout, on a new branch from the branch of the caller's
   * checkout. It becomes one of the caller's team's worktrees, so whoever works there is on the team (a desktop session
   * once it says hello). Finishing the project lets it go, as it does a lane; it never removes it.
   *
   * - `inbox pane --worktree SLUG` (`pane`): made through herdr, as a project's is, and its pane is returned for a crew
   *   member started there.
   * - `inbox team checkout SLUG`: made with git, as a desktop team's is, with no pane: the lead starts a desktop session
   *   there itself.
   */
  async openWorktree(session: SessionInput, slug: unknown, how: { pane: boolean } = { pane: true }): Promise<{ paneId: string | null; path: string; branch: string; base: string | null }> {
    const command = how.pane ? "inbox pane --worktree" : "inbox team checkout";
    if (typeof slug !== "string" || !slug.trim()) throw new InboxError(400, `name the worktree: ${command} <slug>`);
    const me = this.roster.resolve(session);
    if (!me.teamId) throw new InboxError(409, "you are on no team, so a worktree would be nobody's: ask the founder to put you on one");
    const checkout = me.cwd ? this.repos.checkout(me.cwd) : null;
    if (!checkout) throw new InboxError(400, `${me.cwd ?? "your folder"} is not a git checkout`);
    const place = placeFor(checkout.repoRoot, slug);
    if (!place) throw new InboxError(400, "start the worktree's name with a letter");
    if (existsSync(place.path)) throw new InboxError(409, `${place.path} already exists: pick another name`, "folder_exists");
    this.refuseHeld(place.path);
    const base = checkout.branch;
    let paneId: string | null = null;
    if (how.pane) {
      if (!this.source?.available()) throw new InboxError(409, "a worktree with a pane is made through herdr, and herdr is not running");
      try {
        const created = await this.source.createWorktree(checkout.repoRoot, { path: place.path, branch: place.branch, base, label: place.slug });
        paneId = created.paneId;
        for (const workspace of created.alsoOpened ?? []) this.recordWorkspace(workspace, me.teamId, checkout.repoRoot);
      } catch (err) {
        throw new InboxError(502, `herdr could not make the worktree: ${(err as Error).message}`);
      }
    } else {
      let branchTaken = false;
      try { git(checkout.repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${place.branch}`]); branchTaken = true; } catch { /* no such branch */ }
      if (branchTaken) throw new InboxError(409, `the branch ${place.branch} already exists in ${checkout.repoRoot}: pick another name`, "branch_exists");
      try {
        await gitWorktreeAdd(checkout.repoRoot, place.path, place.branch, base);
      } catch (err) {
        throw new InboxError(502, `git could not make the worktree: ${(err as Error).message}`);
      }
    }
    const path = checkoutOf(place.path)?.top ?? place.path;
    try {
      this.addWorktree(me.teamId, path);
    } catch (err) {
      throw new InboxError(409, `the worktree ${path}${paneId ? ` and its pane ${paneId}` : ""} are made, but it is not your team's: ${(err as Error).message}`);
    }
    return { paneId, path, branch: place.branch, base };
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
    this.db.prepare("INSERT INTO team_worktrees (path, team_id, added_at) VALUES (?, ?, ?)").run(top, id, this.now().toISOString());
    this.onChange("world");
    return this.store.team(id);
  }

  /** Lets a team's lane go. Only the record goes: the folder, its branch and whoever works there are left as they are. */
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
   */
  async deleteTeam(id: string, opts: { force?: boolean } = {}): Promise<{ ok: true; note: string; closed: string[]; left: string[] }> {
    const team = this.store.team(id);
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
      this.store.forget(team, { reason: "deleted" });
      // Nothing on disk is touched: not the folder if it comes back, nor its branch, whose commits git still has.
      const gone = team.missing?.some((m) => m.path === team.path) ? `its folder ${team.path} is missing, and nothing on disk was touched (its branch${team.branch ? ` ${team.branch}` : ""} is kept)` : "its worktree was already gone";
      const note = `${team.standing ? `${team.name} is disbanded.` : `${team.name} is finished; ${gone}.`}${detail}`;
      if (!team.standing) this.tellFounder(team, note);
      return { ok: true, note, ...result };
    }
    const working = this.state().agents.filter((a) => a.teamId === id && a.status === "working");
    if (working.length) throw new InboxError(409, `${working.map((a) => a.name).join(" and ")} ${working.length === 1 ? "is" : "are"} still working on ${team.name}`);
    const inside = (cwd: string | null) => cwd === checkout.top || !!cwd?.startsWith(`${checkout.top}/`);
    const landing = this.repos.landing(checkout);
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
      const why = this.roster.standingGuard(a);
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
    this.store.forget(team, { reason: "deleted" });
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
      for (const other of this.store.teams()) if (other.id !== team.id && !other.standing && this.repos.repoOf(other) === repoRoot) this.recordWorkspace(workspaceId, other.id, repoRoot);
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
}
