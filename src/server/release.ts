// The Release button for the office's own code (DESIGN "Release is the founder's button"): how many commits wait on
// origin/dev that main lacks, what holds a release back, the open pull request's checks, and the press. A press starts
// one project, "Office release", whose lead runs the repository's release skill; once it exists, its lead is told to
// release the current dev head instead. Nothing here runs on a timer or at start: the remote is asked only while a page
// reads the view. Merging stays on GitHub.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AwaitingEntry } from "../shared/awaiting.ts";
import type { ReleaseChecks, ReleasePr, ReleasePressed, ReleaseView } from "../shared/release.ts";
import type { WorldAgent, WorldState } from "../shared/types.ts";
import { InboxError } from "./errors.ts";
import { checkoutOf } from "./worktrees.ts";
import { limit } from "../shared/patience.ts";

const run = promisify(execFile);

/** Never "Release to main", which is FysikLab's: the project is found by this name and the office's own repository. */
export const RELEASE_TEAM = "Office release";

export const RELEASE_BRIEF = [
  "Release this repository's dev branch. The founder pressed Release in the office.",
  "Run the release skill of this repository (.claude/skills/release/SKILL.md) on the current origin/dev head to open or update the pull request from main-pr to main.",
  "Then stay with it until its checks are green.",
  "Never merge the pull request and never push main: merging is the founder's button on GitHub.",
  "When a check fails, tell the lead of the team Agent office what failed (say to \"Agent office\"); once the fix is on dev, run the skill again and watch again.",
  "When every check is green, tell the founder in one sentence with the pull request's link, then wait for the next press.",
].join(" ");

export const RELEASE_AGAIN = "The founder pressed Release again. Run the release skill on the current origin/dev head to update the pull request (or open one), stay with it until its checks are green, and tell the founder in one sentence with the link.";

/** How long a read of the remote is trusted: however many pages look, GitHub is asked this often at most. */
export const REMOTE_TTL_MS = 30_000;
const COMMAND_MS = 15_000;
/** How far back on dev main's content is looked for. */
const DEV_DEPTH = 5000;

const DEV = "refs/remotes/origin/dev";
const MAIN = "refs/remotes/origin/main";

/** Runs the GitHub CLI in a folder and gives its stdout; a test gives its own. */
export type Gh = (args: string[], cwd: string) => Promise<string>;

const runGh: Gh = async (args, cwd) => (await run("gh", args, {
  cwd, timeout: limit(COMMAND_MS), maxBuffer: 8 * 1024 * 1024,
  env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
})).stdout;

/** What the release reads and does in the office. */
export interface ReleaseOffice {
  state(): Pick<WorldState, "teams" | "agents">;
  createTeam(input: { name: string; purpose: string; repository: string }): Promise<{ id: string }>;
  instruct(teamId: string, input: { text: string; clientId: string }): unknown;
  /** Page comments that await the founder (shared/awaiting.ts). */
  awaiting(): AwaitingEntry[];
  /** The repository a project that is over had; null when the office keeps no record of it. */
  finishedRepository(teamId: string): string | null;
}

/** What the remote said, and when it was asked. */
interface Remote {
  at: number;
  pr: ReleasePr | null;
  problem: string | null;
  /** The tree of main on GitHub: a merge there is seen without a fetch. Null when it could not be read. */
  mainTree: string | null;
}

/** One check of `gh pr list --json statusCheckRollup`: a check run or a status context. */
interface Check { status?: string; conclusion?: string | null; state?: string }

function checkState(c: Check): "pass" | "fail" | "running" {
  if (c.state !== undefined) return c.state === "SUCCESS" ? "pass" : c.state === "PENDING" || c.state === "EXPECTED" ? "running" : "fail";
  if (c.status !== "COMPLETED") return "running";
  return ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.conclusion ?? "") ? "pass" : "fail";
}

function readPr(out: string): ReleasePr | null {
  const [open] = JSON.parse(out) as Array<{ number: number; url: string; statusCheckRollup?: Check[] | null }>;
  if (!open) return null;
  const states = (open.statusCheckRollup ?? []).map(checkState);
  const running = states.filter((s) => s === "running").length;
  const failing = states.filter((s) => s === "fail").length;
  const checks: ReleaseChecks = failing ? "failing" : running ? "running" : states.length ? "green" : "none";
  return { number: open.number, url: open.url, checks, running, failing };
}

/** Why `gh` could not answer, in a line. */
function ghProblem(err: unknown): string {
  const e = err as { code?: string | number; killed?: boolean; stderr?: string; message?: string };
  if (e.code === "ENOENT") return "gh is not installed";
  if (e.killed) return "GitHub did not answer in time";
  const said = String(e.stderr || e.message || err);
  if (e.code === 4 || /gh auth login|not logged in|HTTP 401/i.test(said)) return "gh is not signed in";
  return said.split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 200) ?? "gh failed";
}

async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await run("git", args, { cwd, timeout: limit(COMMAND_MS), maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
  } catch {
    return null;
  }
}

/** The main checkout of the repository a folder is in, as the office names repositories; null outside git. */
const repositoryOf = (folder: string | null | undefined): string | null => (folder ? checkoutOf(folder)?.repoRoot ?? null : null);

export class Release {
  private office: ReleaseOffice;
  private codeRoot: string;
  private gh: Gh;
  private now: () => number;
  private remote: Remote | null = null;
  private reading: Promise<Remote> | null = null;
  /** The press being carried out: any other press meanwhile is this one. */
  private pressing: Promise<ReleasePressed> | null = null;
  /** Presses carried out, by request id, so a repeated request does nothing twice. */
  private pressed = new Map<string, ReleasePressed>();

  /** `codeRoot` is the folder the running office's code comes from. */
  constructor(office: ReleaseOffice, opts: { codeRoot: string; gh?: Gh; now?: () => number }) {
    this.office = office;
    this.codeRoot = opts.codeRoot;
    this.gh = opts.gh ?? runGh;
    this.now = opts.now ?? Date.now;
  }

  /** What the button shows. Asks GitHub when the last answer is older than REMOTE_TTL_MS; pages call it only while visible. */
  async view(): Promise<ReleaseView> {
    const root = repositoryOf(this.codeRoot);
    const hasDev = root ? await git(root, ["rev-parse", "--verify", "--quiet", DEV]) : null;
    return this.judge(root, hasDev ? await this.read(root!) : null);
  }

  /** Starts the release project, or tells its lead to release the current dev head. */
  press(requestId: string): Promise<ReleasePressed> {
    const done = this.pressed.get(requestId);
    if (done) return Promise.resolve(done);
    this.pressing ??= this.release(requestId).finally(() => { this.pressing = null; });
    return this.pressing.then((result) => {
      this.pressed.set(requestId, result);
      if (this.pressed.size > 100) this.pressed.delete(this.pressed.keys().next().value!);
      return result;
    });
  }

  private async release(requestId: string): Promise<ReleasePressed> {
    const root = repositoryOf(this.codeRoot);
    // A press asks GitHub nothing: it goes by what the page was last shown.
    const { blocked } = await this.judge(root, this.remote, true);
    if (blocked) throw new InboxError(409, blocked.detail);
    const team = this.releaseTeam(root!);
    if (!team) {
      await this.office.createTeam({ name: RELEASE_TEAM, purpose: RELEASE_BRIEF, repository: root! });
      return { started: true, note: `The project ${RELEASE_TEAM} is started: its lead releases dev.` };
    }
    if (!team.lead) throw new InboxError(409, `${RELEASE_TEAM} has no lead: finish that project, then press Release again`);
    this.office.instruct(team.id, { text: RELEASE_AGAIN, clientId: `release:${requestId}` });
    const note = team.lead.status === "offline"
      ? `${RELEASE_TEAM}'s lead is offline: it hears of this release when it is back.`
      : `${RELEASE_TEAM}'s lead is told to release the current dev.`;
    return { started: false, note };
  }

  /** The release project of this repository, by name and repository. Throws when the name is taken by another. */
  private releaseTeam(root: string): { id: string; lead: WorldAgent | null } | null {
    const { teams, agents } = this.office.state();
    const team = teams.find((t) => t.name.toLowerCase() === RELEASE_TEAM.toLowerCase());
    if (!team) return null;
    if (![team.path, ...team.worktrees].some((f) => repositoryOf(f) === root)) {
      throw new InboxError(409, `There is a project called ${RELEASE_TEAM} that is not this repository's, or whose folder the office cannot read: rename or finish it, then press Release`);
    }
    return { id: team.id, lead: agents.find((a) => a.teamId === team.id && a.role === "lead") ?? null };
  }

  private async judge(root: string | null, remote: Remote | null, pressing = false): Promise<ReleaseView> {
    const view = (over: Partial<ReleaseView>): ReleaseView => ({ waiting: null, blocked: null, pr: remote?.pr ?? null, prProblem: remote?.problem ?? null, unplaced: 0, ...over });
    const no = (label: string, detail: string, over: Partial<ReleaseView> = {}) => view({ ...over, blocked: { label, detail } });
    if (!root) return no("not a git checkout", "The code the office runs is not a git checkout, so there is nothing to release");
    if (!await git(root, ["rev-parse", "--verify", "--quiet", DEV])) return no("no dev branch yet", "origin/dev does not exist yet, so there is nothing to release");
    const waiting = await this.count(root, remote?.mainTree ?? null);
    const comments = this.comments(root);
    const known = { waiting, unplaced: comments.unplaced };
    if (this.pressing && !pressing) return no("starting…", "A release is being started", known);
    if (comments.sentence) return no(comments.sentence, `Release waits for the page comments about the office: ${comments.sentence}`, known);
    if (waiting === null) return no("cannot count changes", "origin/main cannot be read here, so the office cannot tell what waits", known);
    if (!waiting) return no("nothing waiting", "Nothing waits for release: main has everything on origin/dev", known);
    return view(known);
  }

  /**
   * Commits on origin/dev since the latest one whose files are main's: however main took them (a merge, a squash, a
   * rebase), what it holds is not counted again. A main that holds something no commit on dev does is compared by history.
   */
  private async count(root: string, remoteTree: string | null): Promise<number | null> {
    const localTree = await git(root, ["rev-parse", "--verify", "--quiet", `${MAIN}^{tree}`]);
    const history = (await git(root, ["log", `--max-count=${DEV_DEPTH}`, "--format=%H %T", DEV]))?.split("\n") ?? [];
    const holding = (tree: string | null) => (tree ? history.find((line) => line.endsWith(` ${tree}`))?.split(" ")[0] : undefined);
    const from = holding(remoteTree) ?? holding(localTree) ?? (localTree ? MAIN : null);
    if (!from) return null;
    const n = await git(root, ["rev-list", "--count", "--no-merges", `${from}..${DEV}`]);
    return n === null ? null : Number(n);
  }

  /**
   * The awaiting list's comments about the office: those sent to a team that works in the office's repository, whose
   * fix would be part of a release. A team whose repository the office cannot tell is counted apart, never guessed.
   */
  private comments(root: string): { sentence: string; unplaced: number } {
    const entries = this.office.awaiting();
    if (!entries.length) return { sentence: "", unplaced: 0 };
    const { teams, agents } = this.office.state();
    const known = new Map<string, boolean | null>();
    const about = (teamId: string): boolean | null => {
      const team = teams.find((t) => t.id === teamId);
      const roots = team
        ? [team.path, ...team.worktrees, ...agents.filter((a) => a.teamId === teamId).map((a) => a.cwd)].map(repositoryOf).filter((r) => r !== null)
        : [this.office.finishedRepository(teamId)].filter((r) => r !== null);
      return roots.length ? roots.includes(root) : null;
    };
    const count = { judge: 0, answer: 0, waiting: 0 };
    let unplaced = 0;
    for (const { comment, action } of entries) {
      if (!known.has(comment.teamId)) known.set(comment.teamId, about(comment.teamId));
      const ours = known.get(comment.teamId);
      if (ours === null) unplaced++;
      else if (ours) count[action]++;
    }
    const sentence = [count.judge && `${count.judge} to judge`, count.answer && `${count.answer} to answer`, count.waiting && `${count.waiting} being reworked`]
      .filter(Boolean).join(", ");
    return { sentence, unplaced };
  }

  private read(root: string): Promise<Remote> {
    if (this.remote && this.now() - this.remote.at < REMOTE_TTL_MS) return Promise.resolve(this.remote);
    this.reading ??= this.ask(root).then((remote) => (this.remote = remote)).finally(() => { this.reading = null; });
    return this.reading;
  }

  private async ask(root: string): Promise<Remote> {
    const at = this.now();
    const [pr, mainTree] = await Promise.all([
      this.gh(["pr", "list", "--head", "main-pr", "--base", "main", "--state", "open", "--json", "number,url,statusCheckRollup"], root)
        .then((out) => ({ pr: readPr(out), problem: null })).catch((err: unknown) => ({ pr: null, problem: ghProblem(err) })),
      // Without it the count goes by origin/main as last fetched; the pull request's own read says what is wrong with gh.
      this.gh(["api", "repos/{owner}/{repo}/branches/main", "--jq", ".commit.commit.tree.sha"], root).then((out) => out.trim() || null, () => null),
    ]);
    return { at, ...pr, mainTree };
  }
}
