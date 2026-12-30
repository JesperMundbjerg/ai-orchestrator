// What finishing a project closes in herdr, and what it leaves. The office closes only what its
// records say is the project's: the lead's pane, the crew it knows (`inbox pane` panes, agents
// placed on the team), every pane whose folder is the project's own worktree (about to be removed,
// so nothing can stay there), and the workspaces that go with them: one left empty, or the one
// herdr opened for the repository's main checkout when the office made the worktree. Anything
// else is left and said so. It never guesses: a plain shell in a shared main checkout that no
// record gives the team is the founder's. A crew worktree going has a workspace of its own, made for it with every pane in it:
// all of it closes before its folder is removed (`closeOwnWorkspaces`). Never `herdr server stop`, never `workspace close --group`.

import type { AgentSource } from "./agent-source.ts";

/** A pane herdr has, an agent's or a plain shell's. */
export interface PaneInfo {
  paneId: string;
  workspaceId: string;
  tabId: string | null;
  cwd: string | null;
  /** Where the process in front runs, which can differ from where the shell started. */
  foregroundCwd: string | null;
}

export interface WorkspaceInfo {
  workspaceId: string;
  label: string;
  paneCount: number;
  /** The checkout the workspace is open on, when it is a repository's. */
  checkoutPath: string | null;
  repoRoot: string | null;
  linked: boolean;
}

/** What the office knows of a team and its surroundings when it is finished. */
export interface FinishScope {
  team: { id: string; name: string };
  /** The project's own worktree, which is about to go; null when it is the shared main checkout (nothing in it is the team's by place alone). */
  top: string | null;
  /** The repository's main checkout. */
  repoRoot: string | null;
  /** The team's other worktrees (its lanes), which finishing never removes: whoever works there stays. */
  lanes: string[];
  agents: Array<{ name: string; teamId: string | null; role: string; paneId: string | null; cwd: string | null }>;
  teamNames: ReadonlyMap<string, string>;
  /** The pane the project's first mate was started in. */
  leadPane: string | null;
  /** Panes opened with `inbox pane`, by the team they were opened for. */
  openedPanes: ReadonlyArray<{ paneId: string; teamId: string }>;
  /** Workspaces herdr opened beside the project's worktree when the office made it, by team. */
  openedWorkspaces: ReadonlyArray<{ workspaceId: string; teamId: string; repoRoot: string }>;
  /** The pane the office itself runs in, when it runs in one. */
  ownPane: string | null;
  /**
   * The team's crew worktrees going with it (a project's finish): what runs in them is closed as what runs in `top` is,
   * and refuses the same way. They are not lanes, so nobody in them "stays".
   */
  alsoRemoved?: string[];
  /**
   * Finishing one crew worktree (`inbox pane finish`), not the team: only what works in `top` is closed. The lead's pane,
   * the team's other crew and the panes opened for it are not looked at.
   */
  worktreeOnly?: boolean;
  /**
   * herdr is not running, which is a normal state and never said by itself: only the office's own sessions are looked at and
   * closed. An agent still known in a terminal in one of the folders is named as left, or refuses when the folder goes.
   */
  officeOnly?: boolean;
}

interface Candidate { why: string; inside: boolean }

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class FinishCleanup {
  /** Set when something that is not the team's works in the folder being removed: nothing is closed then. */
  refusal: string | null = null;
  readonly closed: string[] = [];
  readonly left: string[] = [];
  /** The office's own sessions `closePanes` ended, with who each was. */
  readonly endedSessions: Array<{ handle: string; name: string }> = [];
  /** How many of the closed panes worked in the worktree being removed. */
  private closedInWorktree = 0;
  /** How many of `closed` were sessions the office ran itself: they had no pane. */
  private sessions = 0;
  private source: AgentSource;
  private scope: FinishScope;
  private candidates = new Map<string, Candidate>();
  private panes: PaneInfo[] | null = null;
  private touched = new Set<string>();

  private constructor(source: AgentSource, scope: FinishScope) {
    this.source = source;
    this.scope = scope;
  }

  private inside(cwd: string | null | undefined, top = this.scope.top): boolean {
    return !!top && !!cwd && (cwd === top || cwd.startsWith(`${top}/`));
  }

  /**
   * The crew worktrees going: the one `inbox pane finish` finishes, or those going with their team. Each has a herdr workspace
   * of its own, made for it with every pane in it (`inbox pane`), which is closed before its folder is removed
   * (`closeOwnWorkspaces`): herdr closes a workspace when its last pane closes, and `herdr worktree remove` would open a
   * new one (with a fresh shell in the folder) to remove it through.
   */
  private crewFolders(): string[] {
    return this.scope.worktreeOnly ? (this.scope.top ? [this.scope.top] : []) : this.scope.alsoRemoved ?? [];
  }

  /** Whether `cwd` is in a folder finishing removes: the team's own worktree or one of the crew worktrees going with it. */
  private removing(cwd: string | null | undefined): boolean {
    return this.inside(cwd) || (this.scope.alsoRemoved ?? []).some((p) => this.inside(cwd, p));
  }

  /** Works out, before anything is closed, which panes go and which are left. */
  static async plan(source: AgentSource, scope: FinishScope): Promise<FinishCleanup> {
    const c = new FinishCleanup(source, scope);
    await c.work();
    return c;
  }

  private async work(): Promise<void> {
    const { scope } = this;
    const own = (paneId: string) => this.source.inOffice?.(paneId) ?? false;
    const everyone = this.source.live();
    if (scope.officeOnly) {
      this.panes = [];
    } else if (this.source.panes) {
      try { this.panes = await this.source.panes(); } catch (err) { this.left.push(`herdr's pane list could not be read (${message(err)}), so plain shells were not looked for`); }
    } else this.left.push("herdr's pane list is not available here, so plain shells were not looked for");
    const live = scope.officeOnly ? everyone.filter((l) => own(l.paneId)) : everyone;
    const liveBy = new Map(live.map((l) => [l.paneId, l]));
    /** The team each pane is known to belong to, by the office's records. */
    const owner = new Map<string, string>();
    for (const a of scope.agents) if (a.paneId && a.teamId) owner.set(a.paneId, a.teamId);
    for (const o of scope.openedPanes) if (!owner.has(o.paneId)) owner.set(o.paneId, o.teamId);
    const exists = (paneId: string) => !this.panes || this.panes.some((p) => p.paneId === paneId) || liveBy.has(paneId);
    const strangers: string[] = [];
    const consider = (paneId: string, why: string, inside: boolean, who: string) => {
      if (this.candidates.has(paneId) || !exists(paneId)) return;
      const belongs = owner.get(paneId);
      if (paneId === scope.ownPane) {
        if (inside) strangers.push(`${who} is the office's own pane`);
        else this.left.push(`${who} (${paneId}) is the office's own pane`);
      } else if (belongs && belongs !== scope.team.id) {
        const team = scope.teamNames.get(belongs) ?? "another team";
        if (inside) strangers.push(`${who} belongs to ${team}`);
        else this.left.push(`${who} (${paneId}) belongs to ${team}`);
      } else this.candidates.set(paneId, { why, inside });
    };
    const agentName = (paneId: string) => scope.agents.find((a) => a.paneId === paneId)?.name ?? liveBy.get(paneId)?.name ?? "an agent";
    // One in a terminal there holds a removal back; with no repository nothing is removed, and it is only said.
    if (scope.officeOnly) for (const l of everyone) {
      if (own(l.paneId) || !this.removing(l.cwd)) continue;
      if (scope.repoRoot) strangers.push(`${agentName(l.paneId)} runs in a terminal, which cannot be closed while herdr is not running,`);
      else this.left.push(`${agentName(l.paneId)}, in a terminal the office cannot close now`);
    }
    // What runs in the folders going away.
    for (const l of live) if (this.removing(l.cwd)) consider(l.paneId, `${agentName(l.paneId)} working in the worktree`, true, agentName(l.paneId));
    for (const p of this.panes ?? []) if (this.removing(p.cwd) || this.removing(p.foregroundCwd)) consider(p.paneId, `a shell in the worktree`, true, `a shell`);
    // Whatever is open in a crew worktree's own workspace goes with it, wherever it has wandered.
    const ownSpaces = await this.ownWorkspaces();
    for (const p of this.panes ?? []) if (ownSpaces.some((w) => w.workspaceId === p.workspaceId)) consider(p.paneId, `a pane in the worktree's own workspace`, true, `a pane in its workspace`);
    // What the office knows is the team's, wherever it is; not when only one crew worktree goes.
    for (const a of scope.worktreeOnly ? [] : scope.agents) {
      if (!a.paneId || a.teamId !== scope.team.id) continue;
      const lane = scope.lanes.find((l) => this.inside(a.cwd, l));
      if (lane && exists(a.paneId) && !this.removing(a.cwd)) this.left.push(`${a.name} (${a.paneId}) works in the lane ${lane}, which stays`);
      else consider(a.paneId, `${a.name}, ${a.role === "lead" ? "the lead" : "crew"}`, this.removing(a.cwd), a.name);
    }
    if (scope.leadPane && !scope.worktreeOnly) consider(scope.leadPane, "the lead's pane", false, "the lead's pane");
    for (const o of scope.worktreeOnly ? [] : scope.openedPanes) if (o.teamId === scope.team.id) consider(o.paneId, "a pane opened for the crew", false, "a pane opened for the crew");
    if (strangers.length) this.refusal = `${strangers.join(" and ")} and works in ${[scope.top, ...(scope.alsoRemoved ?? [])].filter(Boolean).join(" or ")}, which ${scope.alsoRemoved?.length ? "are" : "is"} being removed${scope.officeOnly ? ". Nothing was closed or removed" : ""}`;
    else for (const paneId of this.candidates.keys()) this.touched.add(this.workspaceOf(paneId) ?? "");
    this.touched.delete("");
  }

  /** The workspaces herdr has open on a crew worktree going (`crewFolders`); none when herdr cannot list them. */
  private async ownWorkspaces(): Promise<WorkspaceInfo[]> {
    const folders = this.crewFolders();
    if (!folders.length || !this.source.workspaces || this.scope.officeOnly) return [];
    try {
      return (await this.source.workspaces()).filter((w) => !!w.checkoutPath && folders.includes(w.checkoutPath));
    } catch (err) {
      this.left.push(`herdr's workspace list could not be read (${message(err)}), so the crew worktree's own workspace was not looked for`);
      return [];
    }
  }

  /**
   * After `closePanes`, before a crew worktree's folder is removed: closes the workspace still open on it (one herdr kept,
   * or one opened on it since, such as by an earlier finish's `herdr worktree remove`). It was made for the worktree, so
   * nothing in it stays; a pane in it that is another team's or the office's own refused the finish in `plan`. Throws when
   * one cannot be closed, so the folder is not removed under it.
   */
  async closeOwnWorkspaces(): Promise<void> {
    if (!this.crewFolders().length || !this.source.workspaces || !this.source.closeWorkspace || this.scope.officeOnly) return;
    const folders = this.crewFolders();
    const open = (await this.source.workspaces()).filter((w) => !!w.checkoutPath && folders.includes(w.checkoutPath));
    for (const w of open) {
      await this.source.closeWorkspace(w.workspaceId);
      this.closed.push(`workspace ${w.label ? `"${w.label}" ` : ""}(${w.workspaceId}), the crew worktree's own`);
      this.closedInWorktree++;
    }
  }

  private workspaceOf(paneId: string): string | null {
    // A session the office runs itself (`sdk:<id>`) is in no herdr workspace.
    if (paneId.startsWith("sdk:")) return null;
    return this.panes?.find((p) => p.paneId === paneId)?.workspaceId ?? paneId.split(":")[0] ?? null;
  }

  /** What runs in the herdr panes `closePanes` will close (each pane's shell and what is in front in it); null when herdr cannot say for one. */
  async paneProcesses(): Promise<number[] | null> {
    const panes = [...this.candidates.keys()].filter((id) => !this.source.inOffice?.(id));
    if (!panes.length) return [];
    if (!this.source.paneProcesses) return null;
    try { return (await Promise.all(panes.map((id) => this.source.paneProcesses!(id)))).flat(); } catch { return null; }
  }

  /** Whether `closePanes` closes the pane or session `handle`. */
  closes(handle: string): boolean {
    return this.candidates.has(handle);
  }

  /** Closes the panes. One in the folder being removed must close (throws); another that cannot is left, said so. */
  async closePanes(): Promise<void> {
    for (const [paneId, c] of this.candidates) {
      const own = this.source.inOffice?.(paneId) ?? false;
      const name = own ? this.scope.agents.find((a) => a.paneId === paneId)?.name : undefined;
      try {
        await this.source.closePane(paneId);
        this.closed.push(`${c.why} (${paneId})`);
        if (name) this.endedSessions.push({ handle: paneId, name });
        if (c.inside) this.closedInWorktree++;
        if (own) this.sessions++;
      } catch (err) {
        if (c.inside) throw err;
        this.left.push(`${c.why} (${paneId}) could not be closed: ${message(err)}`);
      }
    }
  }

  /**
   * After the worktree is gone: the workspaces left empty by the closed panes, and the one herdr opened for the
   * main checkout when the office made this project (herdr refuses to close it while a sibling worktree workspace is open,
   * so it waits for the last project of the repository). Returns the workspaces handed on to the repository's other
   * projects. Nothing here throws: a workspace that stays is said in `left`.
   */
  async closeWorkspaces(): Promise<{ handOn: Array<{ workspaceId: string; repoRoot: string }> }> {
    const handOn: Array<{ workspaceId: string; repoRoot: string }> = [];
    const { scope } = this;
    if (scope.officeOnly) return { handOn };
    // The workspaces the office opened for the team go with the team, never with one crew worktree.
    const record = new Map(scope.worktreeOnly ? [] : scope.openedWorkspaces.filter((w) => w.teamId === scope.team.id).map((w) => [w.workspaceId, w.repoRoot]));
    const recorded = new Set(record.keys());
    if (!this.source.workspaces || !this.source.closeWorkspace) {
      if (recorded.size) this.left.push(`workspace ${[...recorded].join(", ")} opened by the office: this herdr cannot list or close workspaces`);
      return { handOn };
    }
    let workspaces: WorkspaceInfo[];
    let panes: PaneInfo[];
    try {
      workspaces = await this.source.workspaces();
      panes = this.source.panes ? await this.source.panes() : [];
    } catch (err) {
      this.left.push(`workspaces could not be read (${message(err)}), so none was closed`);
      return { handOn };
    }
    const live = new Map(this.source.live().map((l) => [l.paneId, l]));
    const ownWorkspace = panes.find((p) => p.paneId === scope.ownPane)?.workspaceId ?? null;
    const label = (w: WorkspaceInfo) => `${w.label ? `"${w.label}" ` : ""}(${w.workspaceId})`;
    const gone = new Set([scope.top, ...(scope.alsoRemoved ?? [])].filter((p): p is string => !!p));
    const siblingsOf = (repo: string) => workspaces.filter((w) => w.linked && w.repoRoot === repo && !gone.has(w.checkoutPath ?? ""));
    for (const w of workspaces) {
      // A removed worktree's own workspace went with it.
      if (w.checkoutPath && gone.has(w.checkoutPath)) continue;
      // A record counts only while the workspace is still the main checkout it was opened on: herdr may give an id to something else later.
      const opened = recorded.has(w.workspaceId) && !w.linked && w.checkoutPath === record.get(w.workspaceId);
      const mainOfRepo = !w.linked && !!w.checkoutPath && w.checkoutPath === scope.repoRoot;
      const emptied = this.touched.has(w.workspaceId);
      if (!opened && !emptied) {
        if (mainOfRepo && !scope.worktreeOnly) this.left.push(`workspace ${label(w)} on the main checkout is kept: the office did not open it for ${scope.team.name}, so it is the founder's`);
        continue;
      }
      const inside = panes.filter((p) => p.workspaceId === w.workspaceId);
      if (w.workspaceId === ownWorkspace) { this.left.push(`workspace ${label(w)} is kept: the office itself runs in it`); continue; }
      const others = inside.filter((p) => live.has(p.paneId) || this.ownerElsewhere(p.paneId));
      if (others.length) {
        this.left.push(`workspace ${label(w)} is kept: ${others.length === 1 ? "an agent or pane that is not" : "agents or panes that are not"} ${scope.team.name}'s still run${others.length === 1 ? "s" : ""} in it`);
        continue;
      }
      if (inside.length && !opened) {
        this.left.push(`workspace ${label(w)} is kept: ${inside.length} ${inside.length === 1 ? "pane is" : "panes are"} still open in it that the office did not open for ${scope.team.name}`);
        continue;
      }
      if (opened && siblingsOf(w.checkoutPath!).length) {
        this.left.push(`workspace ${label(w)} is kept: herdr groups it with the repository's other project workspaces, which are still open; it closes with the last one`);
        handOn.push({ workspaceId: w.workspaceId, repoRoot: w.checkoutPath! });
        continue;
      }
      try {
        await this.source.closeWorkspace(w.workspaceId);
        const shells = inside.map((p) => p.paneId);
        this.closed.push(opened
          ? `workspace ${label(w)}, opened by the office for ${scope.team.name}${shells.length ? ` (its ${shells.length === 1 ? "idle shell" : "idle shells"} ${shells.join(", ")} went with it)` : ""}`
          : `workspace ${label(w)}, left empty`);
      } catch (err) {
        this.left.push(`workspace ${label(w)} could not be closed: ${message(err)}`);
      }
    }
    return { handOn };
  }

  /** Whether the office's records give a pane to a team other than the one being finished (or to the office itself). */
  private ownerElsewhere(paneId: string): boolean {
    const { scope } = this;
    return paneId === scope.ownPane
      || scope.agents.some((a) => a.paneId === paneId && a.teamId && a.teamId !== scope.team.id)
      || scope.openedPanes.some((o) => o.paneId === paneId && o.teamId !== scope.team.id);
  }

  /** Whether nothing was done or left in herdr beyond the panes working in the worktree that went with it. */
  onlyWorktree(): boolean {
    return !this.left.length && this.closed.length === this.closedInWorktree;
  }

  /** What was closed, counted for the founder's one line: "1 session ended, 2 panes closed"; empty when nothing was. */
  counted(): string {
    const panes = this.closed.length - this.sessions;
    return [this.sessions ? `${this.sessions} ${this.sessions === 1 ? "session" : "sessions"} ended` : "", panes ? `${panes} ${panes === 1 ? "pane" : "panes"} closed` : ""].filter(Boolean).join(", ");
  }

  /** The sentence for the finish note and the founder's notice: what was closed in herdr and what was left. */
  summary(): string {
    const closed = this.closed.length ? ` Closed${this.scope.officeOnly ? "" : " in herdr"}: ${this.closed.join("; ")}.` : "";
    const left = this.left.length ? ` Left${this.scope.officeOnly ? "" : " in herdr"}: ${this.left.join("; ")}.` : "";
    return `${closed}${left}`;
  }
}
