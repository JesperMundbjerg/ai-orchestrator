import type { DatabaseSync } from "node:sqlite";
import { atomic } from "../store/atomic.ts";
import { randomUUID, createHash } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, type Stats } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { PipelineAbandonInput, PipelineArchive, PipelineAssignInput, PipelineBranchInput, PipelineDoneInput, PipelineReopenInput, PipelineEvidence, PipelineEvidenceInput, PipelineEvidenceKind, PipelineGateInput, PipelineGateReason, PipelineGateResult, PipelineGraph, PipelineLayoutInput, PipelineOverrideInput, PipelineNode, PipelinePalette, PipelineProvenance, PipelineRebase, PipelineRebasedCopy, PipelineLandReportInput, PipelineReportInput, PipelineRun, PipelineStartInput, PipelineStartResult, PipelineStatus, PipelineStep, PipelineTeamView, PipelineTelemetryReport, PipelineValue } from "../../shared/pipeline.ts";
import { archivedText, CHECK_OUTPUT_TAIL_MAX, nodeBinding, requiredCommands } from "../../shared/pipeline.ts";
import { inboxCommand } from "../../shared/pipeline-cli.ts";
import { action, readerId, talking, voiced } from "./voice.ts";
import type { Team, WorldAgent, WorldState } from "../../shared/types.ts";
import { InboxError } from "../errors.ts";
import { isSdkHandle } from "../sdk/sdk-source.ts";
import { dataDir } from "../datadir.ts";
import { requestFingerprint } from "../fingerprint.ts";
import { TeamNotes } from "../teamnotes.ts";
import { noteRefused } from "../../shared/lead-seat.ts";
import { Adapters } from "../adapter.ts";
import { activation, addsCommits, derive, pathProblems, policyHash, selected, topological, validateGraph, validateLayout, weaker } from "./model.ts";
import { BUILTINS, discover, within } from "./discovery.ts";
import { addedCommits, candidateDrift, capture, commitsOnTop, committedFingerprint, git, holdsFolder, inRequest, inScope, isAncestor, laneCheckout, publishedBranch, repository, requirePublishedBase, sameCandidate, sameChange } from "./candidate.ts";
import { isGitPending, outsidePass, rethrowPending, speculating } from "../gitcache.ts";
import { founderDecision, presentedBy } from "./approval.ts";
import { PipelineTelemetry } from "./telemetry.ts";
import { notAssignee, sameSession, type Named } from "./assignee.ts";
import { packReceipt, unpackReceipt } from "./receipts.ts";

const short = (sha = "") => sha.slice(0, 10);
/** A published ref as people say it: `origin/dev`, or `dev`. */
const branchName = (ref: string) => ref.replace(/^refs\/(remotes|heads)\//, "");
/**
 * The run's history line for a delivery as a rebased copy: both commits, why the steps done for the candidate count, and
 * which tree each check ran on: the steps' on the pinned candidate, the landing tool's (when it named one) on the copy.
 */
const rebasedText = (copy: PipelineRebasedCopy, ref: string, stepChecks: string[]) => `delivered as a rebased copy: ${branchName(ref)} holds ${short(copy.commit)}, which its landing tool made by rebasing the candidate ${short(copy.candidate)} onto ${short(copy.onto)}. The office found it the same change (the patch identity of ${short(copy.onto)}..${short(copy.commit)} is the candidate's over its base), so what was done for ${short(copy.candidate)} counts for the copy. ${stepChecks.length ? `The steps' checks (${stepChecks.join(", ")}) ran on the pinned candidate ${short(copy.candidate)}` : `No step ran a check`}; ${copy.checked ? `the landing tool's ${copy.checked} ran on the rebased commit ${short(copy.commit)}` : `the landing tool named no check of the rebased commit ${short(copy.commit)}`}`;
/** The checks the run's done steps count (their commands, else summaries): this round's, recorded for the pinned candidate. */
const checksOf = (run: PipelineRun) => [...new Set(run.steps.filter(s => s.state === "done").flatMap(s => s.evidence)
  .filter(e => e.kind === "check" && !e.onBase && e.round === run.round && (e.candidate ?? run.candidate.head) === run.candidate.head).map(e => e.command ?? e.summary))];
/** Where a run landed: its published branch ref and tip, and, when it landed as a rebased copy, that copy and who reported it. */
type Landed = { ref: string; tip: string; rebased?: PipelineRebasedCopy; reportedBy?: string };
/** A refusal thrown rather than returned, as a telemetry reason code. */
const thrownCode = (err: unknown): string => err instanceof InboxError ? err.code ?? `http_${err.status}` : "error";
/** How an agent re-pins a run to the checkout's committed work; named by absolute path, since a cold pane may lack `inbox` on its PATH. */
const repin = (runId: string) => action(`pipeline branch ${runId} --candidate HEAD --notes "why"`, `pipeline_run branch {run: ${runId}, candidate: HEAD, notes}`);
/** A crew member's own move of the pin. The command on either talk version: no tool of a crew seat moves it. */
const crewRepin = (runId: string) => inboxCommand(`pipeline branch ${runId} --candidate HEAD --notes "why"`);
/** Refused only because the checkout holds bytes no commit has: committing them is all that is missing. */
const UNCOMMITTED = "pipeline_pin_uncommitted";
const reportStep = (runId: string, nodeId: string, notes = `"result"`) => action(`pipeline report ${runId} ${nodeId} --report FILE --notes ${notes}`, `pipeline_step report {run: ${runId}, node: ${nodeId}, report_file, notes${notes === `"result"` ? "" : `: ${notes}`}}`);
const assignStep = (runId: string, nodeId: string) => action(`pipeline assign ${runId} ${nodeId} AGENT`, `pipeline_run assign {run: ${runId}, node: ${nodeId}, agent}`);
const quoted = (commands: string[]) => commands.map(c => `\`${c}\``).join(", ");
/**
 * Rebase first: a founder acceptance carried to a re-based candidate whose change is identical (`patchIdentity`)
 * names the candidate it came from in its provenance entry. Stored in the run snapshot beside the shared shape.
 */
type CarriedProvenance = PipelineProvenance & { carriedFrom?: string };
type Rebase = PipelineRebase;
/** A step's evidence as it stood before a re-base, and what of it may carry over an identical patch. */
type Accepted = { was: PipelineStep; node: PipelineNode; approvals: PipelineEvidence[] };
type Reported = { was: PipelineStep; node: PipelineNode; reports: PipelineEvidence[]; done: boolean };
/** What a re-pin carried over added commits (`carry: "added-commits"`), or why it carried nothing: for telemetry. */
type AddedCarry = { carried: boolean; fromRound: number; steps: { nodeId: string; records: number; done: boolean; delta?: { from: string; to: string; commits: number } }[]; added?: { from: string; to: string; commits: number }; why?: string };
/**
 * The integration branch a run captured at its start (orchestrator.json's `integrationBranch`, `dev` when unnamed), stored
 * in the run snapshot beside the shared shape. A run started before it was captured has none.
 */
type Captured = PipelineRun & { integrationBranch?: string };
/**
 * Whose turn the office has said it is, stored in the run snapshot beside the shared shape: by step (`LAND` for the
 * run's landing), who was told, at which round, and the message, which is taken back when the step closes before it is
 * typed. An entry stands for one opening of its step and goes when the step is no longer open. No `message`: the one
 * whose turn it is did it themselves, or it was open already when the office began to say so.
 */
type Told = PipelineRun & { told?: Record<string, { to: string; round: number; message?: string }> };
const LAND = "land:";
/** Added to what a view shows while some of its Git facts are still being read (gitcache.ts). */
const READING = "Some Git facts are still being read (the machine is busy): until they are, a step may show as stale or the repository as unavailable. Ask again in a few seconds.";
type Config = { team_id: string; repo_root: string | null; graph: string | null; layout: string; revision: number; layout_revision: number; protected: number; observed_hash: string | null };
export class Pipelines {
  private db: DatabaseSync;
  private world: () => WorldState;
  private givenEvidenceDir: string | undefined;
  private get evidenceDir(): string { return this.givenEvidenceDir ?? join(this.beside(), "pipeline-evidence"); }
  /** The data folder this database is in, so an office with a folder of its own keeps its files there too. */
  private beside(): string { const file = this.db.location(); return file ? dirname(file) : dataDir(); }
  /** A team's notes folder (teamnotes.ts), the one place under a hidden folder that evidence is taken from. */
  private notes: (teamId: string) => string | null;
  private now: () => Date;
  private changed: () => void;
  private adapters = new Adapters();
  /** Read-only delivery telemetry; never consulted by any decision here. */
  readonly telemetry: PipelineTelemetry;
  /**
   * Called inside the transaction that closes a dev-landed run (and again for runs already closed, by `reconcileLanded`),
   * so the receiving side can accept work the run was bound to. The work state and its messages are not this store's: it
   * only offers the delivered run. Returns whether it accepted anything; it must be idempotent.
   */
  private landedWork: (run: PipelineRun) => boolean;
  /** An agent's talk protocol version (Messages.talkOf): what its words for an action are (voice.ts). */
  private talkOf: (agentId: string) => 1 | 2;
  /** An office notice to one agent, sent inside the caller's transaction (Messages.notice). The first mate is told of a pin a crew member moved. `mark` "fyi": it starts no turn. */
  private notice: (agentId: string, text: string, mark?: "fyi") => { id: string } | void;
  /** Takes back a notice not typed yet (Messages.withdraw). */
  private withdraw: (messageId: string) => void;
  /** What the pass running now worked out (`pass`), or null between passes: the office's world, and how a reader gets a run's pin moved. */
  private seen: { state?: WorldState; repin?: Map<string, string | null> } | null = null;
  constructor(db: DatabaseSync, world: () => WorldState, options: { evidenceDir?: string; notes?: (teamId: string) => string | null; now?: () => Date; changed?: () => void; landedWork?: (run: PipelineRun) => boolean; talkOf?: (agentId: string) => 1 | 2; notice?: (agentId: string, text: string, mark?: "fyi") => { id: string } | void; withdraw?: (messageId: string) => void } = {}) {
    this.db = db; this.world = () => inScope("world", () => this.seen ? (this.seen.state ??= outsidePass(world)) : outsidePass(world)); this.givenEvidenceDir = options.evidenceDir;
    let notes: TeamNotes | undefined; this.notes = options.notes ?? ((teamId) => (notes ??= new TeamNotes(this.db, this.beside())).folder(teamId));
    this.now = options.now ?? (() => new Date()); this.changed = options.changed ?? (() => {}); this.landedWork = options.landedWork ?? (() => false);
    this.talkOf = options.talkOf ?? (() => 1); this.notice = options.notice ?? (() => {}); this.withdraw = options.withdraw ?? (() => {});
    this.telemetry = new PipelineTelemetry(db, this.now);
    // A decision re-run in the background only to find its Git facts (gitcache.ts) notes nothing.
    const note = this.telemetry.note.bind(this.telemetry);
    this.telemetry.note = (...args: Parameters<PipelineTelemetry["note"]>) => { if (!speculating()) note(...args); };
  }
  /** Answers `who` in their talk protocol's words (voice.ts); with no one named, in the words already chosen. */
  private as<T>(who: WorldAgent | string | undefined, fn: () => T): T {
    if (who === undefined) return fn();
    const id = typeof who === "string" ? who : who.id;
    return voiced(this.talkOf(id), fn, id);
  }
  /** A request that decides: Git facts read since it was first asked, or a retryable refusal (inRequest). */
  private decide<T>(question: unknown[], fn: () => T, memo = false): T {
    return inRequest(this.pass(fn), { decide: requestFingerprint(question), db: this.db, memo });
  }
  /** A request that shows: the last Git facts read, and a note while some are still being read (inRequest). */
  private show<T>(key: string, fn: () => T, options: { note?: (value: T) => T; wait?: boolean; memo?: boolean } = {}): T {
    return inRequest(this.pass(fn), { view: { key, ...(options.note ? { note: options.note } : {}), wait: options.wait ?? false, done: () => this.changed() }, db: this.db, memo: options.memo ?? true });
  }
  /**
   * One pass of a request (its background reruns each their own) works the office's world out once, however often it
   * asks. A decision runs in a transaction, where World.snapshot() never reuses a build (what it read may still roll
   * back), and each step's evidence asks who the first mate is: a done over 83 screenshots worked the office out some
   * 550 times and held it past the CLI's 5 s, every try (2026-12-20). Nothing a pass does changes the teams and agents
   * this store reads, and no other request runs while it does.
   */
  private pass<T>(fn: () => T): () => T {
    return () => {
      if (this.seen) return fn();
      this.seen = {};
      try { return fn(); } finally { this.seen = null; }
    };
  }
  private context(teamId: string): { team: Team; state: WorldState; lead: WorldAgent | null } {
    const state = this.world(); const team = state.teams.find(t => t.id === teamId);
    if (!team) throw new InboxError(404, "pipeline team no longer exists");
    return { team, state, lead: state.agents.find(a => a.teamId === teamId && a.role === "lead") ?? null };
  }
  private lead(actor: WorldAgent, teamId: string): void {
    if (this.context(teamId).lead?.id !== actor.id) throw new InboxError(403, "Only the current first mate can start a run, select branches, re-base or re-pin, assign or reopen steps, abandon a run or deliver; a crew member reports and completes only the step assigned to it, and moves the pin only over commits it added to a build or repair step. Ask your lead.", "pipeline_lead_required");
  }
  private config(teamId: string): Config {
    this.db.prepare("INSERT OR IGNORE INTO team_pipelines (team_id) VALUES (?)").run(teamId);
    return this.db.prepare("SELECT * FROM team_pipelines WHERE team_id = ?").get(teamId) as unknown as Config;
  }
  private binding(teamId: string, config: Config): { root: string | null; problems: string[] } {
    const { team, state, lead } = this.context(teamId);
    if (config.repo_root) { try { return { root: repository(config.repo_root).root, problems: [] }; } catch (err) { rethrowPending(err); return { root: config.repo_root, problems: ["Bound repository is unavailable."] }; } }
    const paths = team.path ? [team.path] : [...team.worktrees, ...(lead?.cwd ? [lead.cwd] : []), ...state.agents.filter(a => a.teamId === teamId && a.cwd).map(a => a.cwd!)];
    const roots = new Set<string>();
    for (const path of paths) try { roots.add(repository(path).root); } catch (err) { rethrowPending(err); /* disappearing/offline checkouts do not invent a binding */ }
    return roots.size === 1 ? { root: [...roots][0]!, problems: [] } : { root: null, problems: roots.size ? ["Team spans repositories; choose an explicit repository binding."] : ["Team has no available repository checkout."] };
  }
  teamView(teamId: string): PipelineTeamView {
    return this.show(`team:${teamId}`, () => inScope(`team:${teamId}`, () => this.readTeamView(teamId)), { note: (view) => ({ ...view, problems: [...view.problems, READING] }) });
  }
  private readTeamView(teamId: string): PipelineTeamView { return { ...this.readPolicy(teamId), runs: this.list(teamId) }; }
  /** The team's view without its runs, which cost several Git reads for every open one: all that starting a run and deciding a delivery need. */
  private policy(teamId: string): Omit<PipelineTeamView, "runs"> { return inScope(`policy:${teamId}`, () => this.readPolicy(teamId)); }
  private readPolicy(teamId: string): Omit<PipelineTeamView, "runs"> {
    this.context(teamId); const config = this.config(teamId); const binding = this.binding(teamId, config);
    const problems = [...binding.problems]; let graph: PipelineGraph | null = null;
    let source: PipelineTeamView["source"] = "none";
    // Compatibility is read-only: new saves still reject orphan fields.
    if (config.graph) { graph = validateGraph(JSON.parse(config.graph), { allowUnreferencedFields: true }); source = "team"; }
    else if (binding.root && !binding.problems.length) {
      const result = this.adapters.read(binding.root, basename(binding.root));
      problems.push(...result.problems);
      if (result.adapter?.pipeline) { graph = result.adapter.pipeline; source = "repo"; }
    }
    const hash = graph ? policyHash(graph) : null;
    // A previously observed default cannot silently disappear and turn delivery off.
    if (graph && (hash !== config.observed_hash || !config.protected)) {
      const bump = !config.graph && config.observed_hash !== null && hash !== config.observed_hash ? 1 : 0;
      this.db.prepare("UPDATE team_pipelines SET observed_hash = ?, protected = 1, revision = revision + ? WHERE team_id = ?").run(hash, bump, teamId);
      config.revision += bump;
    }
    const protectedTeam = Boolean(config.protected || graph);
    if (protectedTeam && !graph) problems.push(binding.root && this.fileInvalid(binding.root)
      ? `${basename(binding.root)}/orchestrator.json is invalid: open runs keep the workflow they started with, and a new run refuses until the file is repaired.`
      : "Protected pipeline is missing; founder must explicitly reset or repair it.");
    const palette = binding.root && !binding.problems.length ? discover(binding.root) : { entries: BUILTINS, problems: [] };
    problems.push(...palette.problems);
    if (graph) for (const n of graph.nodes) if (n.source && !palette.entries.some(d => d.id === n.source)) problems.push(`${n.label}: source ${n.source} is unavailable`);
    const layout = { ...(graph?.positions ?? {}), ...JSON.parse(config.layout) };
    return { teamId, repoRoot: binding.root, source, graph, revision: config.revision, layoutRevision: config.layout_revision, policyHash: hash, layout, problems: [...new Set(problems)], protected: protectedTeam };
  }
  palette(teamId: string): PipelinePalette { return this.show(`palette:${teamId}`, () => this.readPalette(teamId), { memo: false }); }
  private readPalette(teamId: string): PipelinePalette {
    // The team first, as the team view does: a config row for a team that does not exist would break its foreign key (a 500).
    this.context(teamId); const config = this.config(teamId); const b = this.binding(teamId, config);
    const result = b.root && !b.problems.length ? discover(b.root) : { entries: BUILTINS, problems: [] };
    return { teamId, repoRoot: b.root, entries: result.entries, problems: [...b.problems, ...result.problems] };
  }
  saveOverride(teamId: string, input: PipelineOverrideInput): PipelineTeamView {
    const graph = input.graph === null ? null : validateGraph(input.graph);
    return this.decide(["override", teamId, input], () => this.atomic(() => {
      this.context(teamId); const config = this.config(teamId);
      if (config.revision !== input.expectedRevision) throw new InboxError(409, "pipeline changed; reload before saving", "pipeline_revision_conflict");
      const repo = input.repoRoot ? repository(input.repoRoot).root : config.repo_root;
      this.db.prepare("UPDATE team_pipelines SET graph = ?, repo_root = ?, revision = revision + 1, protected = ?, observed_hash = ? WHERE team_id = ?")
        .run(graph ? JSON.stringify(graph) : null, repo, graph ? 1 : 0, graph ? policyHash(graph) : null, teamId);
      return this.teamView(teamId);
    }));
  }
  saveLayout(teamId: string, input: PipelineLayoutInput): PipelineTeamView {
    const positions = validateLayout(input.positions);
    return this.decide(["layout", teamId, input], () => this.atomic(() => {
      const view = this.teamView(teamId);
      if (view.layoutRevision !== input.expectedRevision) throw new InboxError(409, "pipeline layout changed; reload before saving", "pipeline_layout_conflict");
      if (!view.graph || Object.keys(positions).some(k => !view.graph!.nodes.some(n => n.id === k))) throw new InboxError(422, "layout references a missing node");
      this.db.prepare("UPDATE team_pipelines SET layout = ?, layout_revision = layout_revision + 1 WHERE team_id = ?").run(JSON.stringify(positions), teamId);
      return this.teamView(teamId);
    }));
  }
  private raw(id: string): PipelineRun {
    const row = this.db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get(id);
    if (!row) throw new InboxError(404, `no pipeline run ${id}`);
    return JSON.parse(String(row.snapshot)) as PipelineRun;
  }
  get(id: string): PipelineRun { return this.show(`run:${id}`, () => this.readRun(id), { memo: false }); }
  private readRun(id: string): PipelineRun {
    const run = this.raw(id);
    // A run whose team is gone is history: it keeps its last first mate and is projected from its
    // recorded evidence alone, as a delivered run is, since its checkout may be gone too.
    if (this.world().teams.some(t => t.id === run.teamId)) run.leadId = this.context(run.teamId).lead?.id ?? null;
    else run.archived ??= { reason: "missing", teamName: run.teamId, at: run.updatedAt };
    if (run.state === "abandoned") return run;
    const landed = this.landing(run);
    if (landed) {
      // The published commit holds exactly the pinned bytes, so the evidence is judged as fresh even though the checkout moved on.
      this.project(run, true);
      const open = run.steps.filter(s => s.state !== "inactive" && s.state !== "done" && run.graph.nodes.find(n => n.id === s.nodeId)?.kind !== "delivery");
      if (!open.length && !selected(run.graph, this.values(run)).length && !pathProblems(run.graph, run.selections, run.candidate.changedPaths).length) return this.deliver(run, landed);
    }
    const drift = run.state === "delivered" || run.archived ? null : candidateDrift(run.candidate);
    this.project(run, !drift, drift);
    const dev = landed && run.steps.find(s => run.graph.nodes.find(n => n.id === s.nodeId)?.delivery === "dev" && s.state !== "inactive");
    if (dev) dev.problems = [landed.rebased
      ? `a rebased copy ${short(landed.rebased.commit)} of candidate ${short(run.candidate.head)} is already on ${branchName(landed.ref)}, but this run's steps are not all done for the candidate. Finish them and the run is delivered as that copy, or abandon it, saying why.`
      : `candidate ${short(run.candidate.head)} is already on ${branchName(landed.ref)}, but this run's steps are not all done for it: it got there another way (a waiver or another run), or its evidence changed since. Abandon this run, saying which.`];
    return run;
  }
  /**
   * Where this open dev run's exact candidate already is on its published protected branch, or null:
   * its commit, holding exactly the pinned intended bytes, reachable from that branch. A gate allow or an
   * agent's word is never proof, since the push can still fail; only the published ref is.
   */
  private landing(run: PipelineRun): Landed | null {
    if (run.state !== "open" || run.archived || !this.devBoundary(run)) return null;
    const { repoRoot, base, head, fingerprint } = run.candidate;
    try {
      const branch = this.integrationBranch(run);
      const target = !branch || ["main", "master"].includes(branch) ? null : publishedBranch(repoRoot, branch, run.candidate.checkout);
      // A candidate with nothing past its base (a run pinned before its work) has delivered nothing.
      if (!target || isAncestor(repoRoot, head, base)) return null;
      let landed: Landed | null = isAncestor(repoRoot, head, target.tip) ? target : null;
      // Or a copy its landing tool rebased, which the office found to be the same change at this round, base and candidate.
      if (!landed) for (const copy of this.rebasedCopies(run)) {
        if (isAncestor(repoRoot, copy.commit, target.tip)) { landed = { ...target, rebased: { candidate: head, commit: copy.commit, onto: copy.onto, ...(copy.checked ? { checked: copy.checked } : {}) }, reportedBy: copy.agentId }; break; }
      }
      return landed && committedFingerprint(repoRoot, run.candidate) === fingerprint ? landed : null;
    } catch (err) { rethrowPending(err); return null; }
  }
  private devBoundary(run: PipelineRun): boolean {
    const { active } = activation(run.graph, this.values(run));
    return run.graph.nodes.some(n => n.kind === "delivery" && n.delivery === "dev" && active.has(n.id));
  }
  /** The rebased copies of this run's current candidate (round, base and candidate) the office recorded, newest first. */
  private rebasedCopies(run: PipelineRun): { commit: string; onto: string; checked: string | null; agentId: string }[] {
    return this.db.prepare(`SELECT rebased, onto, checked, agent_id FROM pipeline_land_reports WHERE run_id = ? AND round = ? AND base = ? AND candidate = ? AND outcome = 'rebased' ORDER BY id DESC`)
      .all(run.id, run.round, run.candidate.base, run.candidate.head).map(r => ({ commit: String(r.rebased), onto: String(r.onto), checked: r.checked == null ? null : String(r.checked), agentId: String(r.agent_id) }));
  }
  /** Closes a run whose candidate landed, unless it changed since it was read. */
  private deliver(seen: PipelineRun, landed: Landed): PipelineRun {
    const closed = this.atomic(() => {
      const run = this.raw(seen.id);
      if (run.state !== "open" || run.archived || run.revision !== seen.revision) return false;
      const at = this.now().toISOString();
      const { ref, tip, rebased } = landed;
      run.state = "delivered"; run.landed = { ref, tip, at, ...(rebased ? { rebased } : {}) }; run.revision++; run.updatedAt = at;
      this.tellTurns(run);
      // Delivered as a rebased copy: the run's history says so, naming both commits. The run keeps its round and base.
      if (rebased) {
        const stepChecks = checksOf(seen);
        (run.rebases ??= []).push({ oldBase: run.candidate.base, newBase: rebased.onto, notes: rebasedText(rebased, ref, stepChecks), byAgentId: landed.reportedBy ?? "office", at, delivered: { ...rebased, ref, stepChecks } });
      }
      this.db.prepare("UPDATE pipeline_runs SET snapshot = ? WHERE id = ?").run(JSON.stringify(run), run.id);
      this.db.prepare("INSERT INTO events (at, actor, task_id, item_id, kind, detail) VALUES (?, 'office', NULL, NULL, 'pipeline.landed', ?)")
        .run(at, JSON.stringify({ runId: run.id, round: run.round, candidate: run.candidate.head, ref, tip, ...(rebased ? { rebased: rebased.commit, onto: rebased.onto } : {}) }));
      // The landing and the acceptance of the work it was bound to are one commit; a failed acceptance never keeps a run open,
      // since `reconcileLanded` finds it again.
      this.acceptLanded(run);
      return true;
    });
    if (closed) this.telemetry.note("publication", seen.id, seen.teamId, { how: "landed", candidate: seen.candidate.head, ref: landed.ref, tip: landed.tip, ...(landed.rebased ? { rebased: landed.rebased.commit } : {}) });
    return this.get(seen.id);
  }
  private acceptLanded(run: PipelineRun): boolean {
    if (!run.workId || !run.workRound || !run.landed) return false;
    try { return atomic(this.db, () => this.landedWork(run)); }
    catch (err) { console.error(`office landed-work acceptance: ${err instanceof Error ? err.message : String(err)}`); return false; }
  }
  /**
   * Accepts the work of every run already delivered by a landing whose bound work is still in review, once each: a
   * run closed before landing accepted work, or whose acceptance failed. A run that never landed, or is unbound,
   * is never read. Idempotent; returns how many works it accepted.
   */
  reconcileLanded(): number {
    // Only runs whose work is still in review at the bound round are read, so runs whose work was settled long ago cost no write.
    // `state`, `landed`, `work_id` and `work_round` are generated from the snapshot (migration 32); the partial index reads no snapshot.
    const rows = this.db.prepare(`SELECT r.id FROM pipeline_runs r JOIN work w ON w.id = r.work_id AND w.round = r.work_round
      WHERE r.state = 'delivered' AND r.landed AND w.state = 'in_review'`).all();
    let accepted = 0;
    for (const row of rows) this.atomic(() => { if (this.acceptLanded(this.raw(String(row.id)))) accepted++; });
    return accepted;
  }
  /** Step states from the one evidence evaluator; `fresh` says whether candidate-bound evidence still describes the candidate. */
  private project(run: PipelineRun, fresh: boolean, drift: string | null = null): void {
    const values = this.values(run); const { active, edges } = activation(run.graph, values);
    for (const key of topological(run.graph)) {
      const step = run.steps.find(s => s.nodeId === key)!; const node = run.graph.nodes.find(n => n.id === key)!;
      if (!active.has(key)) { step.state = "inactive"; continue; }
      // The gate and done() judge evidence with this same evaluator, so Runs never shows done when delivery would refuse.
      const problem = (e: PipelineEvidence) => this.evidenceProblem(run, node, e, fresh);
      const unpinned = nodeBinding(node) === "candidate" && !fresh ? [`the checkout no longer matches the pinned candidate${drift ? ` (${drift})` : ""}; check the candidate out there again, or ${this.refresh(run)}`] : [];
      delete step.problems; delete step.baselineFailures;
      const failures = step.evidence.filter(e => e.kind === "check" && !e.onBase && e.exitCode !== 0 && !problem(e))
        .map(e => `\`${e.command?.trim()}\` exit ${e.exitCode} (base ${short(run.candidate.base)})`);
      if (failures.length) step.baselineFailures = [...new Set(failures)];
      const parents = run.graph.edges.filter(e => e.to === key && edges.has(e.id)).map(e => run.steps.find(s => s.nodeId === e.from)!);
      if (step.completedBy) {
        const problems = [...new Set([...unpinned, ...step.evidence.map(problem).filter((p): p is string => p !== null)])];
        // A pin step is done by the pin, but only once the steps before it are: it never lets a later step start early.
        const waiting = !problems.length && node.evidence?.includes("pin") && parents.some(p => p.state !== "done");
        step.state = problems.length ? "stale" : waiting ? "blocked" : "done"; if (problems.length) step.problems = problems; continue;
      }
      const currentEvidence = step.evidence.some(e => !problem(e));
      // Retained history is not an endorsable report, even after branch() clears completion.
      if (step.evidence.length && !currentEvidence) { step.state = "stale"; step.problems = [...new Set(step.evidence.map(problem).filter((p): p is string => p !== null))]; continue; }
      if (parents.some(p => p.state !== "done")) step.state = "blocked";
      else if (node.kind === "condition") step.state = Object.hasOwn(values, node.field!) ? "done" : "blocked";
      else if (node.kind === "delivery") step.state = run.state === "delivered" ? "done" : "ready";
      else step.state = currentEvidence ? "reported" : "ready";
    }
  }
  /** A team's own runs, and those of teams merged into it (archived, under their own team). */
  list(teamId: string): PipelineRun[] {
    return this.db.prepare("SELECT id FROM pipeline_runs WHERE ledger_team_id = ? ORDER BY created_at DESC LIMIT 30").all(teamId).map(r => this.get(String(r.id)));
  }
  private persist(run: PipelineRun, actor?: WorldAgent): PipelineRun {
    run.updatedAt = this.now().toISOString(); run.revision++;
    this.tellTurns(run, actor);
    this.db.prepare("INSERT INTO pipeline_runs (id, team_id, ledger_team_id, snapshot, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET snapshot = excluded.snapshot")
      .run(run.id, run.teamId, run.teamId, JSON.stringify(run), run.createdAt);
    return this.get(run.id);
  }
  /**
   * Says whose turn it is, in the transaction that opened it (the founder's "Do both", 22 Dec: about 15% of all messages
   * were agents handing a turn on): the assignee of each step that opened, the first mate for one nobody has, and the
   * first mate once when every step before the landing is done. Each opening once, whoever acted never of its own act,
   * and a message that still waits is taken back when its step closed or changed hands. A failure never undoes the change.
   */
  private tellTurns(run: Told, actor?: WorldAgent): void {
    const before = run.told;
    try {
      atomic(this.db, () => {
        const now = run.state === "open" && !run.archived ? this.turns(run) : new Map<string, { to: string; again: boolean }>();
        const stored = this.db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get(run.id);
        // A run from before the office said this: what was open already is not news.
        const told: NonNullable<Told["told"]> = structuredClone(before ?? (stored ? Object.fromEntries([...this.turns(JSON.parse(String(stored.snapshot)) as Told)].map(([key, turn]) => [key, { to: turn.to, round: run.round }])) : {}));
        for (const [key, entry] of Object.entries(told)) {
          const turn = now.get(key);
          if (turn && turn.to === entry.to && !(turn.again && entry.round < run.round)) continue;
          if (entry.message) this.withdraw(entry.message);
          delete told[key];
        }
        for (const [key, { to }] of now) {
          if (told[key]) continue;
          const message = to === actor?.id ? undefined : this.as(to, () => this.notice(to, this.turnText(run, key, to)))?.id;
          told[key] = { to, round: run.round, ...(message ? { message } : {}) };
        }
        run.told = told;
      });
    } catch (err) { rethrowPending(err); run.told = before; console.error(`office turn notice: ${err instanceof Error ? err.message : String(err)}`); }
  }
  /** Whose turn it is in a team's open runs pinned to exactly this commit in this checkout, as recorded when each turn opened (tellTurns); null when no run holds it. Reads no Git. */
  waitsFor(teamId: string, top: string, head: string): string[] | null {
    const open = this.db.prepare("SELECT snapshot FROM pipeline_runs WHERE team_id = ? AND state = 'open'").all(teamId).map(r => JSON.parse(String(r.snapshot)) as Told)
      .filter(r => !r.archived && r.candidate.head === head && (r.candidate.checkout === top || r.candidate.checkout.startsWith(`${top}/`)));
    return open.length ? [...new Set(open.flatMap(r => Object.values(r.told ?? {}).map(turn => turn.to)))] : null;
  }
  /**
   * The turns open in this run, by step. Judged on the recorded evidence alone: a checkout that is being edited for a moment
   * closes nothing. `again`: the step holds evidence from before, so a new round opens it anew for whoever has it.
   */
  private turns(run: Told): Map<string, { to: string; again: boolean }> {
    const seen = structuredClone(run); const open = new Map<string, { to: string; again: boolean }>();
    this.project(seen, true);
    const lead = this.leadOf(run); const { active, edges } = activation(run.graph, this.values(run));
    const kind = (id: string) => run.graph.nodes.find(n => n.id === id)!;
    for (const step of seen.steps) {
      const node = kind(step.nodeId);
      if (!active.has(node.id) || !["step", "approval"].includes(node.kind) || this.pinStep(run, node.id) || !["ready", "reported", "stale"].includes(step.state)) continue;
      if (run.graph.edges.some(e => e.to === node.id && edges.has(e.id) && seen.steps.find(s => s.nodeId === e.from)?.state !== "done")) continue;
      const to = step.assignedTo ?? lead;
      if (to) open.set(node.id, { to, again: step.state === "stale" });
    }
    const waits = seen.steps.some(s => s.state !== "inactive" && s.state !== "done" && kind(s.nodeId).kind !== "delivery");
    if (lead && !waits && seen.steps.some(s => s.state === "ready" && kind(s.nodeId).kind === "delivery") && !selected(run.graph, this.values(run)).length
      && !pathProblems(run.graph, run.selections, run.candidate.changedPaths).length) open.set(LAND, { to: lead, again: false });
    return open;
  }
  /** One line in the reader's own words: what is theirs now, in which run, and how to go on. */
  private turnText(run: PipelineRun, key: string, to: string): string {
    const at = `run ${run.id} (candidate ${short(run.candidate.head)}, round ${run.round})`;
    const look = action(`pipeline status ${run.id}`, `pipeline_status {run: ${run.id}}`);
    if (key === LAND) return `Ready to land: every step before the landing is done in ${at}. ${look}`;
    const step = run.steps.find(s => s.nodeId === key)!; const node = run.graph.nodes.find(n => n.id === key)!;
    const name = `${node.label} (${node.id})`;
    const reopened = step.reopened && !step.completedBy ? ` ${this.whoIs(step.reopened.byAgentId).name} reopened it: ${step.reopened.notes}` : "";
    if (step.assignedTo === to || node.by !== "crew") return `Your turn: ${name} is open in ${at}.${reopened} ${look}`;
    return `${name} is open in ${at}, and nobody has it: ${assignStep(run.id, key)}.${reopened}`;
  }
  /**
   * Called as a team goes, before its record is deleted. Its runs, files and bindings stay, marked
   * archived: readable, never authorizing. A merge lists them in the target's Runs, under their
   * original team, and never makes them the target's to continue.
   */
  archiveTeam(teamId: string, archive: Omit<PipelineArchive, "at">): void {
    const at = this.now().toISOString();
    this.atomic(() => {
      for (const row of this.db.prepare("SELECT id, snapshot FROM pipeline_runs WHERE team_id = ?").all(teamId)) {
        const run = JSON.parse(String(row.snapshot)) as PipelineRun;
        if (run.archived) continue;
        run.archived = { ...archive, at }; run.revision++; run.updatedAt = at;
        this.db.prepare("UPDATE pipeline_runs SET snapshot = ? WHERE id = ?").run(JSON.stringify(run), String(row.id));
      }
      if (archive.mergedInto) this.db.prepare("UPDATE pipeline_runs SET ledger_team_id = ? WHERE ledger_team_id = ?").run(archive.mergedInto.teamId, teamId);
    });
  }
  /** Refuses any change, presentation or delivery of a run whose team is gone. */
  private unarchived(run: PipelineRun): PipelineRun {
    const archived = run.archived ?? (this.world().teams.some(t => t.id === run.teamId) ? undefined : { reason: "missing" as const, teamName: run.teamId, at: run.updatedAt });
    if (archived) throw new InboxError(409, `pipeline run is archived: ${archivedText(archived)}. It stays readable but is never edited, presented or delivered; start a new run: ${action("pipeline start --base BASE --candidate HEAD", "pipeline_run start {base, candidate: HEAD}")}`, "pipeline_run_archived");
    return run;
  }
  private replay<T>(actor: WorldAgent, operation: string, input: { clientId: string }, fn: () => T): T {
    if (!input.clientId?.trim()) throw new InboxError(400, "pipeline mutation needs a clientId");
    const fingerprint = requestFingerprint([actor.id, operation, input]);
    return this.atomic(() => {
      const earlier = this.db.prepare("SELECT fingerprint, run_id, body FROM pipeline_requests WHERE client_id = ?").get(input.clientId);
      if (earlier) {
        if (earlier.fingerprint !== fingerprint) throw new InboxError(409, "clientId was used for another pipeline request", "replay_conflict");
        return unpackReceipt({ runId: earlier.run_id === null ? null : String(earlier.run_id), body: earlier.body as Uint8Array }, (id) => this.raw(id) as unknown as Record<string, unknown>) as T;
      }
      const result = fn();
      this.db.prepare("INSERT INTO events (at, actor, task_id, item_id, kind, detail) VALUES (?, 'agent', NULL, NULL, ?, ?)")
        .run(this.now().toISOString(), `pipeline.${operation}`, JSON.stringify({ agentId: actor.id, clientId: input.clientId, request: input }));
      // The receipt keeps the run id and revision and the answer less what the run keeps for good (receipts.ts).
      const run = typeof (result as { id?: unknown })?.id === "string" ? this.db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get((result as { id: string }).id) : undefined;
      const receipt = packReceipt(result, run ? JSON.parse(String(run.snapshot)) as Record<string, unknown> : null);
      this.db.prepare("INSERT INTO pipeline_requests (client_id, fingerprint, run_id, revision, body) VALUES (?, ?, ?, ?, ?)").run(input.clientId, fingerprint, receipt.runId, receipt.revision, receipt.body);
      return result;
    });
  }
  start(actor: WorldAgent, input: PipelineStartInput): PipelineStartResult {
    return this.as(actor, () => this.decide(["start", actor.id, input], () => this.replay(actor, "start", input, (): PipelineStartResult => {
      if (!actor.teamId) throw new InboxError(409, "join a team before starting a pipeline");
      this.lead(actor, actor.teamId);
      // Git facts are read one after another, each with a rerun of this decision (gitcache.ts), so on a loaded machine what
      // refuses on this checkout's own two reads comes before what reads every team folder and hashes the candidate.
      const asked = input.checkout ?? actor.cwd;
      if (asked) this.ownCheckout(actor.teamId, asked);
      const view = this.policy(actor.teamId);
      if (!view.graph || !view.repoRoot) throw new InboxError(409, `no usable pipeline; configure the team graph and repository first${view.problems.length ? ` (${view.problems.join("; ")})` : ""}`);
      // A run captures its integration branch here; an invalid file names none, so no new run starts on it.
      const adapter = this.adapters.read(view.repoRoot, basename(view.repoRoot));
      if (!adapter.adapter && adapter.problems.length) throw new InboxError(409, `repair orchestrator.json before starting a run: ${adapter.problems.join("; ")}`, "pipeline_adapter_invalid");
      const checkout = asked ?? view.repoRoot;
      if (!asked) this.ownCheckout(actor.teamId, checkout);
      if (repository(checkout).common !== repository(view.repoRoot).common) throw new InboxError(403, "candidate belongs to another repository");
      const candidate = capture(checkout, input.base ?? "HEAD", input.candidate ?? "HEAD");
      if (input.workId) this.checkWork(input.workId, input.workRound, actor.teamId, candidate.fingerprint);
      const definitions = Object.fromEntries(this.palette(actor.teamId).entries.map(d => [d.id, d.hash]));
      for (const node of view.graph.nodes) if (node.source && !Object.hasOwn(definitions, node.source)) {
        throw new InboxError(409, `source ${node.source} is unavailable; repair the workflow before starting a run`, "pipeline_source_unavailable");
      }
      // A retried start (a new clientId, a lost response) finds the run it already made: same team, checkout, base,
      // candidate commit and intended bytes, work round and workflow contract, still open and unarchived. Decided
      // inside this transaction, so concurrent retries make one run between them (BEGIN IMMEDIATE serializes writers).
      const same = this.sameStart(actor.teamId, candidate, input.workId ?? null, input.workRound ?? null, view.policyHash!, definitions);
      if (same) return { ...same, note: `already started: run ${same.id} is open for this checkout, base ${short(candidate.base)} and candidate ${short(candidate.head)}; continue it (${action(`pipeline status ${same.id}`, `pipeline_status {run: ${same.id}}`)}), or abandon it before starting another` };
      const at = this.now().toISOString();
      const run: Captured = { id: randomUUID(), teamId: actor.teamId, leadId: actor.id, graph: view.graph, policyHash: view.policyHash!, definitionHashes: definitions, revision: 0, round: 1, candidate,
        selections: {}, rationale: "", steps: view.graph.nodes.map(n => ({ nodeId: n.id, state: "inactive", assignedTo: null, completedBy: null, evidence: [], notes: "" })), state: "open", workId: input.workId ?? null, workRound: input.workRound ?? null, createdAt: at, updatedAt: at,
        integrationBranch: adapter.adapter?.integrationBranch ?? "dev" };
      this.pinned(run, actor, "start");
      return this.persist(run, actor);
    })));
  }
  /** Refuses a checkout no run may start in: a lane's, or one that is not this team's. It reads Git for the checkout itself, seldom for the team's folders. */
  private ownCheckout(teamId: string, checkout: string): void {
    const { top, root } = repository(checkout);
    const lane = laneCheckout(root, top);
    if (lane) throw new InboxError(409, `${lane}'s worktree is a lane checkout, which delivers outside office runs; start the run in the team's own checkout`, "pipeline_lane_checkout");
    const { team, state } = this.context(teamId);
    const owned = [team.path, ...team.worktrees, ...state.agents.filter(a => a.teamId === teamId).map(a => a.cwd)].filter((p): p is string => Boolean(p));
    if (!holdsFolder(top, owned)) throw new InboxError(403, "use a checkout owned by this team");
  }
  /**
   * The open, unarchived run of this team already started for exactly this checkout, base, candidate commit and intended
   * bytes, work round and workflow contract (policy and source hashes), or null. A changed workflow is a new run, not a retry.
   */
  private sameStart(teamId: string, candidate: PipelineRun["candidate"], workId: string | null, workRound: number | null, policy: string, definitions: Record<string, string | null>): PipelineRun | null {
    for (const row of this.db.prepare("SELECT snapshot FROM pipeline_runs WHERE team_id = ? AND state = 'open' ORDER BY created_at DESC").all(teamId)) {
      const run = JSON.parse(String(row.snapshot)) as PipelineRun;
      if (run.state === "open" && !run.archived && run.candidate.checkout === candidate.checkout && run.candidate.base === candidate.base
        && run.candidate.head === candidate.head && run.candidate.fingerprint === candidate.fingerprint && (run.workId ?? null) === workId && (run.workRound ?? null) === workRound
        && run.policyHash === policy && requestFingerprint(run.definitionHashes) === requestFingerprint(definitions)) {
        const now = this.get(run.id); // Reading it closes it when its candidate has landed; then this start is a new run.
        if (now.state === "open") return now;
      }
    }
    return null;
  }
  private editable(actor: WorldAgent, runId: string, expectedRevision: number | undefined, lead = true): PipelineRun {
    // A landed candidate closes its run before any edit could reopen or re-pin it.
    if (this.landing(this.raw(runId))) this.get(runId);
    const run = this.unarchived(this.raw(runId));
    if (lead) this.lead(actor, run.teamId);
    else if (actor.teamId !== run.teamId) throw new InboxError(403, "only this team's crew may report or complete its pipeline steps");
    if (run.state !== "open") throw new InboxError(409, `pipeline run is already ${run.state}`);
    if (expectedRevision !== undefined && run.revision !== expectedRevision) throw new InboxError(409, `run changed; refresh status before editing: ${action("pipeline status", "pipeline_status")}`, "pipeline_revision_conflict");
    return run;
  }
  branch(actor: WorldAgent, input: PipelineBranchInput): PipelineRun & { note?: string } { return this.as(actor, () => this.decide(["branch", actor.id, input], () => this.edit(actor, input))); }
  private edit(actor: WorldAgent, input: PipelineBranchInput): PipelineRun & { note?: string } {
    const asked = this.unarchived(this.raw(input.runId));
    // The team's crew may only move the pin over commits they added (crewPin); everything else here is the first mate's.
    const crew = actor.teamId === asked.teamId && this.context(asked.teamId).lead?.id !== actor.id;
    // Asked before the receipt is looked up: a former first mate may not retrieve an earlier re-base receipt.
    if (crew) this.crewAsks(actor, asked, input); else this.lead(actor, asked.teamId);
    let changed: { before: PipelineRun; after: PipelineRun; rebase: Rebase | null; added: AddedCarry | null } | null = null;
    const result = this.replay(actor, "branch", input, () => {
      if (!input.base && input.expectedRevision === undefined) throw new InboxError(400, "branch edit needs expectedRevision");
      const run = this.editable(actor, input.runId, input.expectedRevision, !crew);
      if (!input.rationale.trim()) throw new InboxError(400, crew ? "record what the added commits do" : "record why these branches apply");
      const moved = crew ? this.crewPin(actor, run, input.candidate) : null;
      if (crew && !moved) return { ...this.get(run.id), note: `already pinned at ${short(run.candidate.head)}, the commit checked out in ${run.candidate.checkout}: nothing to move` };
      const choices = { ...run.selections, ...input.selections };
      const prior = structuredClone(run); let rebase: Rebase | null = null;
      if (input.candidate || input.base) {
        // Publication can remove already-reviewed paths from base..HEAD without changing their
        // bytes. Keep those paths in the evidence contract, so real changes still invalidate it.
        const priorPaths = run.candidate.fingerprintPaths ?? (input.base && run.candidate.fingerprintVersion === 2 ? run.candidate.changedPaths : undefined);
        const next = moved?.next ?? capture(run.candidate.checkout, input.base ?? run.candidate.base, input.candidate ?? "HEAD", input.base ? 2 : run.candidate.fingerprintVersion ?? 1, priorPaths);
        if (input.base) {
          const branch = this.integrationBranch(run);
          if (!branch) throw new InboxError(422, `this run's integration branch is unknown while orchestrator.json is invalid: ${this.adapters.read(run.candidate.repoRoot, basename(run.candidate.repoRoot)).problems.join("; ")}`, "pipeline_branch_unknown");
          requirePublishedBase(next, branch);
          rebase = { oldBase: run.candidate.base, newBase: next.base, notes: input.rationale.trim(), byAgentId: actor.id, at: this.now().toISOString() };
          (run.rebases ??= []).push(rebase);
        }
        // New intended bytes are a new round: every candidate-bound completion is cleared. A run-bound step (planning) is
        // bound to the run and its selection scope, which new bytes alone do not change, so it keeps its completion; a
        // re-pin that re-scopes the run clears it below.
        if (next.fingerprint !== run.candidate.fingerprint) {
          run.round++;
          for (const s of run.steps) if (nodeBinding(run.graph.nodes.find(n => n.id === s.nodeId)!) !== "run") s.completedBy = null;
        }
        if (!rebase && (next.head !== run.candidate.head || next.fingerprint !== run.candidate.fingerprint)) (run.pins ??= []).push({ from: run.candidate.head, to: next.head, round: run.round, byAgentId: actor.id,
          notes: input.rationale.trim(), at: this.now().toISOString(), ...(moved ? { commits: moved.commits } : {}) });
        run.candidate = next;
      }
      // Selections are judged with what the (new) changed paths set, by the same evaluator the gate uses.
      const problems = selected(run.graph, this.values(run, choices));
      if (problems.length) throw new InboxError(422, problems.join("; "));
      const paths = pathProblems(run.graph, choices, run.candidate.changedPaths);
      if (paths.length) throw new InboxError(422, paths.join("; "), "pipeline_branch_conflict");
      // The scope is what activation reads: a value the diff sets or stops setting re-scopes the run like a selection.
      const rescoped = requestFingerprint(this.values(run, choices)) !== requestFingerprint(this.values(prior));
      if (rescoped) {
        run.scopeRevision = (run.scopeRevision ?? 0) + 1;
        // A pin step is done for the candidate, which a selection alone does not move.
        run.steps.forEach(s => { if (!this.pinStep(run, s.nodeId)) s.completedBy = null; });
      }
      if (input.candidate || input.base) this.pinned(run, actor, "branch");
      // A re-base that moved the run to a new round asks the founder again unless the change is identical.
      if (rebase && !rescoped && run.round !== prior.round && run.candidate.head !== prior.candidate.head) this.carryOver(prior, run, rebase);
      // Cheap rounds: a re-pin or re-base that only added commits carries what the graph declares for it.
      const added = !rescoped && run.round !== prior.round && run.candidate.head !== prior.candidate.head ? this.carryAdded(prior, run) : null;
      const before = this.raw(run.id);
      // The rationale is why the branches apply: the first mate's words, which a crew member's move leaves (its own are in `pins`).
      run.selections = choices; if (!crew) run.rationale = input.rationale;
      const after = this.persist(run, actor); changed = { before, after, rebase, added };
      if (moved) this.tellPinMoved(actor, prior, after, moved.commits);
      return after;
    });
    // Noted once the edit committed; a replayed request changed nothing and notes nothing.
    if (changed) this.integration(actor, changed);
    return result;
  }
  /** What of a branch call a crew member may ask at all: the pin, on this run, for a step that adds commits to it. */
  private crewAsks(actor: WorldAgent, run: PipelineRun, input: PipelineBranchInput): void {
    const theirs = input.base ? "re-base a run" : Object.keys(input.selections).length || !input.candidate ? "select a run's branches" : null;
    if (theirs) throw new InboxError(403, `Only the current first mate can ${theirs}: a crew member moves the pin alone, over commits it added, with --candidate HEAD and neither --base nor --select. Ask ${this.firstMate(run)}.`, "pipeline_lead_required");
    this.pinHolder(actor, run);
  }
  /** Refuses a crew member with no active step of this run that adds commits to its candidate (`addsCommits`, read from the graph). */
  private pinHolder(actor: WorldAgent, run: PipelineRun): void {
    const { active } = activation(run.graph, this.values(run));
    const adding = run.graph.nodes.filter(n => active.has(n.id) && addsCommits(n));
    if (adding.some(n => this.holds(actor, run.steps.find(s => s.nodeId === n.id)!))) return;
    throw new InboxError(403, `The pin is the first mate's to move, except for the crew member who holds a step that adds commits to the candidate (by crew, "carry": "added-commits"); ${adding.length
      ? `here that is ${adding.map(n => `${n.label} (${n.id})`).join(", ")}, and none is assigned to you, ${actor.name} (${actor.id})` : "this run has no such step active"}. ${this.askToPin(run)}.`, "pipeline_lead_required");
  }
  /** Whether a step is assigned to this agent, or to the very session it runs now under an earlier agent id. */
  private holds(actor: WorldAgent, step: PipelineStep): boolean {
    return step.assignedTo === actor.id || (step.assignedTo !== null && sameSession(this.sessionHeld(step), this.liveSessionOf(actor)));
  }
  /**
   * The candidate a crew member may move this run's pin to, with how many commits it adds; null when the pin is there
   * already; or a refusal naming the condition that fails. The pin is the first mate's word on what is delivered, and this
   * moves it only where nothing is decided: whoever holds a step that adds commits (`addsCommits`), working in the run's own
   * checkout with everything committed, has added ordinary commits on top of the pinned one, and the new paths leave every
   * active step standing. The same round, carry and approval rules follow as when the first mate re-pins (`edit`). The words
   * a crew member reads about a moved checkout ask this too (`howToRepin`), so they never offer what is then refused.
   */
  private crewPin(actor: WorldAgent, run: PipelineRun, candidate = "HEAD"): { next: PipelineRun["candidate"]; commits: number } | null {
    this.pinHolder(actor, run);
    const { checkout, base, head, fingerprint, fingerprintVersion, fingerprintPaths } = run.candidate;
    const refuse = (status: number, code: string, why: string, at?: string) => new InboxError(status, `${why}. ${this.askToPin(run, at)}.`, code);
    if (!actor.cwd || !holdsFolder(checkout, [actor.cwd])) throw refuse(409, "pipeline_pin_checkout", `This run is pinned in ${checkout}, and ${actor.cwd ? `you work in ${actor.cwd}` : "the office does not know which folder you work in"}: the pin would move to what is checked out there, not to your commits`);
    const next = capture(checkout, base, candidate, fingerprintVersion ?? 1, fingerprintPaths);
    if (next.head === head && next.fingerprint === fingerprint) return null;
    const loose = capture(checkout, next.head, next.head).changedPaths;
    if (loose.length) throw new InboxError(409, `${checkout} holds uncommitted or untracked files, which only the first mate may pin: ${loose.slice(0, 5).join(", ")}${loose.length > 5 ? ` and ${loose.length - 5} more` : ""}. Commit what belongs to your step (never sweep up unrelated changes), then move the pin with ${crewRepin(run.id)}.`, UNCOMMITTED);
    if (next.head === head) throw refuse(409, "pipeline_pin_no_commits", `The pin at ${short(head)} held uncommitted bytes that are no longer there, and no commit was added on top of it`, next.head);
    const added = commitsOnTop(checkout, head, next.head);
    if (!added) throw refuse(409, "pipeline_pin_rewritten", `${short(next.head)} does not build on the pinned ${short(head)}: commits were amended, rebased or dropped, or another branch is checked out`, next.head);
    if (added.merge) throw refuse(409, "pipeline_pin_merge", `${short(added.merge)}, added since the pinned ${short(head)}, is a merge: a crew member moves the pin over ordinary commits only`, next.head);
    const values = this.values({ ...run, candidate: next });
    const problems = [...selected(run.graph, values), ...pathProblems(run.graph, run.selections, next.changedPaths)];
    if (problems.length) throw refuse(422, "pipeline_branch_conflict", `The added commits need a branch choice, which is the first mate's: ${problems.join("; ")}`, next.head);
    const lost = weaker(run.graph, values, this.values(run));
    if (lost.length) throw refuse(409, "pipeline_pin_scope", `The added commits change what the run's paths ask for: ${lost.join("; ")}`, next.head);
    return { next, commits: added.commits };
  }
  /** The first mate as a crew member's refusal names them. */
  private firstMate(run: PipelineRun): string {
    const id = this.leadOf(run); const lead = id ? this.whoIs(id) : null;
    return lead ? `your first mate ${lead.name} (${lead.id})` : "this team's first mate";
  }
  /** Whom a crew member asks to move the pin, and to which commit: the one checked out where the run is pinned, by its full id. */
  private askToPin(run: PipelineRun, head?: string): string {
    let at = head;
    if (!at) try { at = git(run.candidate.checkout, ["rev-parse", "HEAD"]); } catch (err) { rethrowPending(err); /* the checkout is gone: the refusal says so */ }
    return `Ask ${this.firstMate(run)} to pin ${at ?? "the candidate again"}`;
  }
  /**
   * How a crew member gets this run's pin moved to what is checked out now: the command when `crewPin` would take it, what
   * to do first when only uncommitted bytes stand in the way, else whom to ask. Null for the first mate and for the
   * founder's own views, which read today's text. Worked out once per pass: a drifted run says it for every piece of evidence.
   */
  private howToRepin(run: PipelineRun): string | null {
    const id = readerId();
    if (id === undefined || run.state !== "open" || run.archived) return null;
    const known = this.seen ? this.seen.repin ??= new Map() : new Map<string, string | null>();
    const key = JSON.stringify([id, run.id, run.revision, run.candidate.head, run.candidate.fingerprint]);
    if (known.has(key)) return known.get(key)!;
    const reader = this.world().agents.find(a => a.id === id);
    let way: string | null = null;
    if (reader && reader.teamId === run.teamId && this.leadOf(run) !== id) {
      const ask = () => this.askToPin(run).replace(/^Ask/, "ask");
      try { way = this.crewPin(reader, run) ? `move the pin yourself: ${crewRepin(run.id)}` : ask(); }
      catch (err) {
        rethrowPending(err);
        way = err instanceof InboxError && err.code === UNCOMMITTED ? `commit your changes there first, then move the pin yourself: ${crewRepin(run.id)}` : ask();
      }
    }
    known.set(key, way);
    return way;
  }
  /** How this reader refreshes the pin, in a sentence: `own` is the first mate's text. */
  private refresh(run: PipelineRun, own = `refresh the pin: ${repin(run.id)}`): string { return this.howToRepin(run) ?? own; }
  /** One line to the first mate, in the transaction that moved the pin, so they are told exactly when it moved. They need not act on it, so it starts no turn. A notice that cannot be written never undoes the move. */
  private tellPinMoved(actor: WorldAgent, before: PipelineRun, after: PipelineRun, commits: number): void {
    const lead = this.leadOf(after);
    if (!lead) return;
    try {
      atomic(this.db, () => this.notice(lead, `${actor.name} (${actor.id}) moved the pin of run ${after.id} from ${short(before.candidate.head)} to ${short(after.candidate.head)}: ${commits} commit${commits === 1 ? "" : "s"} added, ${after.round === before.round ? `still round ${after.round}` : `now round ${after.round}`}.`, "fyi"));
    } catch (err) { console.error(`office pin notice: ${err instanceof Error ? err.message : String(err)}`); }
  }
  /**
   * Rebase first: what counted for the run's previous candidate carries to the re-based one only when the change is
   * identical (`patchIdentity` of old base..old candidate and new base..new candidate, computed once for both):
   * the founder's acceptances (carryApprovals) and the reports of steps that declare `carry: "same-patch"`
   * (carryReports). Checks, artifacts and every other candidate-bound step stay stale as the new round made them.
   */
  private carryOver(prior: PipelineRun, run: PipelineRun, rebase: Rebase): void {
    const accepted: Accepted[] = []; const reported: Reported[] = [];
    for (const was of prior.steps) {
      const node = prior.graph.nodes.find(n => n.id === was.nodeId)!;
      const approvals = was.evidence.filter(e => e.kind === "approval" && e.approval && this.currentEvidence(prior, node, e) && !this.provenanceProblem(prior, e));
      if (approvals.length) accepted.push({ was, node, approvals });
      // A run-bound step's evidence already counts over a re-base that keeps the run's scope (the only kind carried over): no copy.
      if (node.carry !== "same-patch" || node.kind !== "step" || nodeBinding(node) === "run") continue;
      // Only reports that counted for the old candidate, by the one evaluator Runs, done and the gate use.
      const counted = was.evidence.filter(e => !this.evidenceProblem(prior, node, e, true));
      const reports = counted.filter(e => e.kind === "report");
      if (reports.length) reported.push({ was, node, reports, done: Boolean(was.completedBy) && reports.length === was.evidence.length });
    }
    if (!accepted.length && !reported.length) return;
    const change = sameChange(prior.candidate.checkout, prior.candidate, run.candidate, run.candidate.checkout);
    if (accepted.length) this.carryApprovals(prior, run, rebase, accepted, change);
    if (reported.length) this.carryReports(prior, run, rebase, reported, change);
  }
  /**
   * A founder acceptance that counted for the run's previous candidate carries to the re-based one only when the
   * change is identical. A carried acceptance is a new evidence record and provenance entry naming where it came
   * from; the founder's decision on that item revision is still read live, so a later Needs changes or withdrawal
   * still revokes it. Any difference, or a comparison Git cannot make, carries nothing: the founder is asked again.
   * Either way the re-base records it.
   */
  private carryApprovals(prior: PipelineRun, run: PipelineRun, rebase: Rebase, accepted: Accepted[], { before, after, same: carried }: { before: string | null; after: string | null; same: boolean }): void {
    const from = prior.candidate.head, onto = run.candidate.base, at = this.now().toISOString();
    const items = [...new Map(accepted.flatMap(a => a.approvals).map(e => [`${e.approval!.itemId}@${e.approval!.revision}`, { itemId: e.approval!.itemId, revision: e.approval!.revision }])).values()];
    const text = carried ? `approval carried over from ${short(from)}: same change, rebased onto ${short(onto)}`
      : `approval asked again: the change differs from what the founder accepted at ${short(from)}${before && after ? "" : " (the two changes could not be compared)"}; present the rebased candidate ${short(run.candidate.head)}`;
    rebase.approval = { carried, from, onto, fromRound: prior.round, items, text };
    this.db.prepare("INSERT INTO events (at, actor, task_id, item_id, kind, detail) VALUES (?, 'office', NULL, NULL, ?, ?)")
      .run(at, carried ? "pipeline.approval.carried" : "pipeline.approval.reasked", JSON.stringify({ runId: run.id, round: run.round, from, to: run.candidate.head, oldBase: prior.candidate.base, base: onto, patch: { before, after }, items }));
    if (!carried) return;
    for (const item of items) {
      const entry: CarriedProvenance = { kind: "approval", id: item.itemId, revision: item.revision, round: run.round, scopeRevision: run.scopeRevision ?? 0, fingerprint: run.candidate.fingerprint, carriedFrom: from };
      (run.provenance ??= []).push(entry);
    }
    for (const { was, approvals } of accepted) {
      const step = run.steps.find(s => s.nodeId === was.nodeId)!;
      const copies = approvals.map((e): PipelineEvidence => ({ ...e, id: randomUUID(), summary: `${text} (${e.summary})`, fingerprint: run.candidate.fingerprint, round: run.round, createdAt: at,
        carriedFrom: { head: from, base: prior.candidate.base, patch: before!, evidenceId: e.id, round: prior.round } }));
      // A step the founder's acceptance alone completed stays complete; anything else it held must be done again.
      if (was.completedBy && was.evidence.every(e => approvals.includes(e))) { step.evidence = copies; step.completedBy = was.completedBy; }
      else step.evidence.push(...copies);
    }
  }
  /**
   * The reports of a step that declares `carry: "same-patch"` (a judgment of the diff alone, such as a code or design
   * review) carry to the re-based candidate only when the change is identical. Each is a new evidence record written
   * by the office, naming the candidate, base, round and record it came from; its attachment is the same stored,
   * hash-checked file. A step those reports alone completed stays complete. Nothing else carries: checks (bound to
   * the candidate commit), artifacts and builds describe the merged tree, which differs even when the patch does not.
   */
  private carryReports(prior: PipelineRun, run: PipelineRun, rebase: Rebase, reported: Reported[], { before, after, same: carried }: { before: string | null; after: string | null; same: boolean }): void {
    const from = prior.candidate.head, onto = run.candidate.base, at = this.now().toISOString();
    const names = reported.map(r => r.node.label).join(", ");
    const text = carried ? `reports carried over from round ${prior.round} (${short(from)}): same change, rebased onto ${short(onto)} (${names})`
      : `reports asked again: the change differs from what was reviewed at ${short(from)}${before && after ? "" : " (the two changes could not be compared)"} (${names})`;
    const steps: NonNullable<Rebase["evidence"]>["steps"] = [];
    if (carried) for (const { was, node, reports, done } of reported) {
      const step = run.steps.find(s => s.nodeId === was.nodeId)!;
      const copies = reports.map(e => this.copied(run, node, e, at, { head: from, base: prior.candidate.base, patch: before!, evidenceId: e.id, round: prior.round }));
      if (done) { step.evidence = copies; step.completedBy = was.completedBy; }
      else step.evidence.push(...copies);
      steps.push({ nodeId: node.id, evidenceIds: copies.map((c, i) => ({ from: reports[i]!.id, to: c.id })), done });
    }
    rebase.evidence = { carried, from, onto, fromRound: prior.round, steps, text };
    this.db.prepare("INSERT INTO events (at, actor, task_id, item_id, kind, detail) VALUES (?, 'office', NULL, NULL, ?, ?)")
      .run(at, carried ? "pipeline.evidence.carried" : "pipeline.evidence.reasked", JSON.stringify({ runId: run.id, round: run.round, fromRound: prior.round, from, to: run.candidate.head, oldBase: prior.candidate.base, base: onto, patch: { before, after },
        steps: carried ? steps : reported.map(r => ({ nodeId: r.node.id, evidenceIds: r.reports.map(e => ({ from: e.id })), done: false })) }));
  }
  /** A carried copy of a report: a new record written by the office, naming where it came from, in the run's current round. */
  private copied(run: PipelineRun, node: PipelineNode, e: PipelineEvidence, at: string, carriedFrom: NonNullable<PipelineEvidence["carriedFrom"]>): PipelineEvidence {
    const id = randomUUID();
    const copy: PipelineEvidence = { ...e, id, fingerprint: this.evidenceFingerprint(run, node), round: run.round, createdAt: at, carriedFrom };
    // The same stored file under the copy's id: evidenceFile still re-checks its hash on every read.
    if (e.storedPath && e.sha256) {
      this.db.prepare("INSERT INTO pipeline_files (id, run_id, file, sha256) VALUES (?, ?, ?, ?)").run(id, run.id, e.storedPath, e.sha256);
      copy.fileUrl = `/api/pipeline/evidence/${id}`;
    }
    return copy;
  }
  /**
   * Cheap rounds: on a re-pin or re-base to a new round (selections unchanged) where the old commits are unchanged and
   * commits were only added (`addedCommits`), the counted reports of each step that declares `carry: "added-commits"`
   * carry to the new round, as new records written by the office naming the round, candidate and record they came from
   * and the added range. With a commit added the step is reported, not done: the first mate completes it again with
   * `done`. With none added (a re-base of identical commits) a step those reports alone completed stays done. A rewritten,
   * dropped or merged commit, uncommitted bytes, or a comparison Git cannot make carries nothing. Checks, artifacts and
   * every step without the declaration are never carried.
   */
  private carryAdded(prior: PipelineRun, run: PipelineRun): AddedCarry | null {
    const reported: Reported[] = [];
    for (const was of prior.steps) {
      const node = prior.graph.nodes.find(n => n.id === was.nodeId)!;
      if (node.kind !== "step" || (node.carry !== "added-commits" && node.carry !== "delta-review")) continue;
      // Only reports that counted for the old candidate, by the one evaluator Runs, done and the gate use.
      const reports = was.evidence.filter(e => e.kind === "report" && !this.evidenceProblem(prior, node, e, true));
      // Done by these reports alone: every record that counted for the old candidate is one of them.
      const done = Boolean(was.completedBy) && was.evidence.every(e => reports.includes(e) || this.evidenceProblem(prior, node, e, true));
      if (reports.length) reported.push({ was, node, reports, done });
    }
    if (!reported.length) return null;
    const compared = addedCommits(run.candidate.checkout, prior.candidate, run.candidate);
    const from = prior.candidate.head, at = this.now().toISOString();
    const base = { runId: run.id, round: run.round, fromRound: prior.round, from, to: run.candidate.head, oldBase: prior.candidate.base, base: run.candidate.base };
    if ("why" in compared) {
      this.db.prepare("INSERT INTO events (at, actor, task_id, item_id, kind, detail) VALUES (?, 'office', NULL, NULL, 'pipeline.evidence.rewritten', ?)")
        .run(at, JSON.stringify({ ...base, why: compared.why, steps: reported.map(r => ({ nodeId: r.node.id, evidenceIds: r.reports.map(e => ({ from: e.id })) })) }));
      return { carried: false, fromRound: prior.round, steps: [], why: compared.why };
    }
    // A report on no commits (a run pinned before its work: base == head) covers none of what was added: an added-commits
    // step carries nothing. A delta review still carries, owing the whole new range.
    const uncovered = compared.old.length ? [] : reported.filter(r => r.node.carry === "added-commits");
    if (uncovered.length) {
      const why = `candidate ${short(from)} held no commits (pinned before its work): a report on no commits covers none of the commits added`;
      this.db.prepare("INSERT INTO events (at, actor, task_id, item_id, kind, detail) VALUES (?, 'office', NULL, NULL, 'pipeline.evidence.rewritten', ?)")
        .run(at, JSON.stringify({ ...base, why, steps: uncovered.map(r => ({ nodeId: r.node.id, evidenceIds: r.reports.map(e => ({ from: e.id })) })) }));
      if (uncovered.length === reported.length) return { carried: false, fromRound: prior.round, steps: [], why };
    }
    const added = { from: compared.old.length ? compared.next[compared.old.length - 1]! : run.candidate.base, to: run.candidate.head, commits: compared.next.length - compared.old.length };
    const patch = `commits:${compared.old.length}+${added.commits}`;
    const steps: AddedCarry["steps"] = []; const moved: { nodeId: string; mode: string; evidenceIds: { from: string; to: string }[]; done: boolean }[] = [];
    for (const { was, node, reports, done } of reported.filter(r => !uncovered.includes(r))) {
      const step = run.steps.find(s => s.nodeId === was.nodeId)!;
      // A delta review asks only for what its carried reports did not review: from where they reached (the old head, or the
      // start of a delta still owed in the old round) to the new head.
      const delta = node.carry === "delta-review" ? this.deltaRange(prior, was, compared, run) : null;
      if (node.carry === "delta-review" && !delta) continue;
      const mode = node.carry === "delta-review" ? "delta-review" as const : "added-commits" as const;
      const copies = reports.map(e => this.copied(run, node, e, at, { head: from, base: prior.candidate.base, patch, evidenceId: e.id, round: prior.round, mode, added: delta ?? added }));
      // Nothing new to log or review (no commit added, or none a delta still owes): a step its reports completed stays done,
      // as under same-patch. Anything added leaves it reported, or owing its delta.
      const kept = done && !(delta ?? added).commits;
      if (kept) { step.evidence = copies; step.completedBy = was.completedBy; }
      else step.evidence.push(...copies);
      if (delta?.commits) step.delta = { ...delta, round: run.round, fromRound: prior.round };
      steps.push({ nodeId: node.id, records: copies.length, done: kept, ...(delta ? { delta } : {}) }); moved.push({ nodeId: node.id, mode, evidenceIds: copies.map((c, i) => ({ from: reports[i]!.id, to: c.id })), done: kept });
    }
    this.db.prepare("INSERT INTO events (at, actor, task_id, item_id, kind, detail) VALUES (?, 'office', NULL, NULL, 'pipeline.evidence.added', ?)")
      .run(at, JSON.stringify({ ...base, added, steps: moved }));
    return { carried: true, fromRound: prior.round, steps, added };
  }
  /**
   * The range a delta review still owes in the new round, or null when it cannot be placed (nothing carries for the step).
   * The carried reports reach the old head when the step was done or owed no delta; while a delta from the old round was
   * still owed, they reach only that delta's start. That commit maps to the new commit at its place in the range.
   */
  private deltaRange(prior: PipelineRun, was: PipelineStep, compared: { old: string[]; next: string[] }, run: PipelineRun): { from: string; to: string; commits: number } | null {
    const owed = was.delta && was.delta.round === prior.round && !was.completedBy ? was.delta.from : null;
    const covered = owed === null ? compared.old.length : owed === prior.candidate.base ? 0 : compared.old.indexOf(owed) + 1;
    if (covered === 0 && owed !== null && owed !== prior.candidate.base) return null;
    return { from: covered ? compared.next[covered - 1]! : run.candidate.base, to: run.candidate.head, commits: compared.next.length - covered };
  }
  private integration(actor: WorldAgent, { before, after, rebase, added }: { before: PipelineRun; after: PipelineRun; rebase: Rebase | null; added: AddedCarry | null }): void {
    try {
      const changes = [...(after.candidate.base !== before.candidate.base ? ["rebase"] : []), ...(after.candidate.head !== before.candidate.head || after.candidate.fingerprint !== before.candidate.fingerprint ? ["repin"] : []),
        ...((after.scopeRevision ?? 0) !== (before.scopeRevision ?? 0) ? ["rebranch"] : [])];
      this.telemetry.note("integration", after.id, after.teamId, { agentId: actor.id, changes: changes.length ? changes : ["unchanged"], round: after.round, roundBumped: after.round !== before.round,
        scopeRevision: after.scopeRevision ?? 0, oldBase: before.candidate.base, newBase: after.candidate.base, oldHead: before.candidate.head, newHead: after.candidate.head,
        fields: Object.keys(after.selections).filter(k => after.selections[k] !== before.selections[k]),
        // What an identical patch carried over this re-base (or asked again), as the run's history records it.
        ...(rebase?.approval || rebase?.evidence ? { carried: {
          ...(rebase.approval ? { approval: { carried: rebase.approval.carried, fromRound: rebase.approval.fromRound, items: rebase.approval.items.length } } : {}),
          ...(rebase.evidence ? { evidence: { carried: rebase.evidence.carried, fromRound: rebase.evidence.fromRound, steps: rebase.evidence.steps.map(s => ({ nodeId: s.nodeId, records: s.evidenceIds.length, done: s.done })) } } : {}) } } : {}),
        // What a re-pin that only added commits carried (`carry: "added-commits"`), or why it carried nothing.
        ...(added ? { added } : {}) });
      if (after.candidate.head !== before.candidate.head) this.telemetry.note("publication", after.id, after.teamId, { how: "superseded", candidate: before.candidate.head });
    } catch { /* telemetry never fails an edit */ }
  }
  abandon(actor: WorldAgent, input: PipelineAbandonInput): PipelineRun { return this.as(actor, () => this.decide(["abandon", actor.id, input], () => this.close(actor, input))); }
  private close(actor: WorldAgent, input: PipelineAbandonInput): PipelineRun {
    // Even receipt retrieval is restricted to the team's current first mate.
    this.lead(actor, this.unarchived(this.raw(input.runId)).teamId);
    let closed = false;
    const result = this.replay(actor, "abandon", input, () => {
      const run = this.get(input.runId);
      this.lead(actor, run.teamId);
      if (run.state !== "open") throw new InboxError(409, `pipeline run is already ${run.state}`);
      if (!input.notes?.trim()) throw new InboxError(400, "record why this run will not be delivered");
      run.state = "abandoned";
      run.abandonment = { notes: input.notes.trim(), byAgentId: actor.id, at: this.now().toISOString() };
      closed = true; return this.persist(run, actor);
    });
    if (closed) this.telemetry.note("publication", result.id, result.teamId, { how: "abandoned" });
    return result;
  }
  assign(actor: WorldAgent, input: PipelineAssignInput): PipelineRun {
    return this.as(actor, () => this.decide(["assign", actor.id, input], () => this.replay(actor, "assign", input, () => {
      const run = this.editable(actor, input.runId, input.expectedRevision); const step = run.steps.find(s => s.nodeId === input.nodeId);
      if (!step) throw new InboxError(404, "no such pipeline step");
      if (!this.context(run.teamId).state.agents.some(a => a.id === input.agentId && a.teamId === run.teamId)) throw new InboxError(403, "assign a member of this team");
      step.assignedTo = input.agentId; step.assignedSession = this.sessionOf(input.agentId); return this.persist(run, actor);
    })));
  }
  /**
   * The first mate undoes a step's completion (one a crew member closed, or its own): the step is open again with its
   * evidence kept as history, and `reopened` says who, when, why and what it held. Its crew must bring new evidence to
   * close it again (record); the first mate may complete it as it stands.
   */
  reopen(actor: WorldAgent, input: PipelineReopenInput): PipelineRun {
    return this.as(actor, () => this.decide(["reopen", actor.id, input], () => this.replay(actor, "reopen", input, () => {
      const run = this.editable(actor, input.runId, input.expectedRevision);
      const step = run.steps.find(s => s.nodeId === input.nodeId); const node = run.graph.nodes.find(n => n.id === input.nodeId);
      if (!step || !node) throw new InboxError(404, "no such pipeline step");
      if (!["step", "approval"].includes(node.kind)) throw new InboxError(409, "conditions are selected again with branch; delivery is not a step to reopen");
      if (this.pinStep(run, node.id)) throw new InboxError(409, `${node.label} (${node.id}) is done by the pin itself; re-pin to do it again: ${repin(run.id)}`);
      if (!step.completedBy) throw new InboxError(409, `${node.label} (${node.id}) is not completed; there is nothing to reopen`, "pipeline_not_done");
      if (!input.notes?.trim()) throw new InboxError(400, "record why the step is reopened");
      step.reopened = { byAgentId: actor.id, at: this.now().toISOString(), notes: input.notes.trim(), completedBy: step.completedBy, evidenceIds: step.evidence.map(e => e.id) };
      step.completedBy = null; return this.persist(run, actor);
    })));
  }
  /**
   * Whether a crew member may complete this step at all (the founder's decision, 2026-12-16: "the crew could close its
   * own steps and leave me only the land"). Refused, with the first mate named: a workflow that keeps the old rule
   * (`closedBy: "lead"`), a pin step, an approval (the founder's, endorsed by the first mate) and the plan (run-bound).
   * Whose step it is (the assignee, or its resumed session) is judged after, as for a report.
   */
  private crewMayClose(run: PipelineRun, node: PipelineNode, leadId: string | null): void {
    const name = `${node.label} (${node.id})`;
    const why = run.graph.closedBy === "lead" ? `this workflow (${run.graph.label}) keeps completing steps to the first mate ("closedBy": "lead")`
      : node.evidence?.includes("pin") ? `${name} is done by the pin itself, never by a filing`
      : node.kind === "approval" || node.evidence?.includes("approval") ? `${name} endorses a founder approval, which only the first mate completes`
      : nodeBinding(node) === "run" ? `${name} is the run's plan (run-bound), which only the first mate completes`
      : null;
    if (!why) return;
    const lead = leadId ? this.whoIs(leadId) : null;
    throw new InboxError(403, `${why}. Report your evidence with ${reportStep(run.id, node.id)} and ${lead ? `your first mate ${lead.name} (${lead.id})` : "this team's first mate"} completes it.`, "pipeline_lead_required");
  }
  report(actor: WorldAgent, input: PipelineReportInput): PipelineRun { return this.as(actor, () => this.decide(["report", actor.id, input], () => this.record(actor, input, false))); }
  done(actor: WorldAgent, input: PipelineDoneInput): PipelineRun { return this.as(actor, () => this.decide(["done", actor.id, input], () => this.record(actor, input, true))); }
  private record(actor: WorldAgent, input: PipelineDoneInput, done: boolean): PipelineRun {
    const created: string[] = [];
    type Carry = { nodeId: string; from: string; to: string; recordedAt: "assignment" | "agent" };
    let carried = null as Carry | null;
    // A background rerun (gitcache.ts) keeps nothing: not its rows, which roll back, nor the files it copied.
    const discard = () => { for (const file of created) try { unlinkSync(file); } catch { /* already gone */ } };
    try { const recorded = this.replay(actor, done ? "done" : "report", input, () => {
      // Crew close their own steps (the founder's decision, 2026-12-16): who may complete is decided below, per step.
      const run = this.editable(actor, input.runId, input.expectedRevision, false);
      const live = this.get(run.id); const step = run.steps.find(s => s.nodeId === input.nodeId); const status = live.steps.find(s => s.nodeId === input.nodeId);
      const node = run.graph.nodes.find(n => n.id === input.nodeId);
      if (!step || !node || !status) throw new InboxError(404, "no such pipeline step");
      if (!["step", "approval"].includes(node.kind)) throw new InboxError(409, "conditions are selected with branch; delivery completes only at its boundary");
      const lead = actor.id === live.leadId;
      if (done && !lead) this.crewMayClose(run, node, live.leadId);
      const { edges } = activation(run.graph, this.values(run));
      const blocked = run.graph.edges.some(e => e.to === node.id && edges.has(e.id) && live.steps.find(s => s.nodeId === e.from)?.state !== "done");
      // Each refusal names the condition that failed: one generic line sent a lead hunting through the office code.
      const refuse = (why: string) => new InboxError(409, `step is inactive, blocked or candidate is stale: ${why}`, "pipeline_step_blocked");
      if (!["ready", "reported", "stale"].includes(status.state)) throw refuse(`${node.label} (${node.id}) is ${status.state}`);
      if (blocked) throw refuse(`${node.label} (${node.id}) waits on an active step before it that is not done`);
      const drift = nodeBinding(node) === "candidate" ? candidateDrift(run.candidate) : null;
      if (drift) throw refuse(`${drift}; check the candidate out there again, or ${this.refresh(run)}`);
      if (!lead && step.assignedTo !== actor.id) {
        // The same harness session under a new agent id (a resumed session, a new herdr name) is still the assignee:
        // only on an exact harness + session id match, never on name or checkout. The step moves to the new id.
        const held = this.sessionHeld(step);
        if (!step.assignedTo || !sameSession(held, this.liveSessionOf(actor))) throw this.as(live.leadId ?? undefined, () => notAssignee(run.id, node, actor, step.assignedTo ? this.whoIs(step.assignedTo) : null, live.leadId ? this.whoIs(live.leadId) : null, done ? "complete" : "report"));
        carried = { nodeId: node.id, from: step.assignedTo, to: actor.id, recordedAt: step.assignedSession ? "assignment" : "agent" };
        step.assignedTo = actor.id; step.assignedSession = held;
      }
      if (!input.notes?.trim()) throw new InboxError(400, "record the result or lead disposition");
      if (node.by === "crew" && actor.id === live.leadId && (input.evidence ?? []).length) throw new InboxError(403, `${node.label} (${node.id}) is crew work: the first mate delegates and does not build or repair, so evidence you submit for it is refused. ${this.crewHas(run, node.id) ?? `Hand it to a crew member (${assignStep(run.id, node.id)})`}; they report with ${reportStep(run.id, node.id)}${run.graph.closedBy === "lead" ? ", and you then complete it with done, endorsing their report" : " and complete it with done; you may also complete it by endorsing their report"}.`, "pipeline_crew_work");
      const additions = (input.evidence ?? []).map(e => this.evidence(actor, run, e, created, node));
      if (done) {
        const offered = [...step.evidence, ...additions];
        const ids = input.evidenceIds ?? step.evidence.filter(e => !this.evidenceProblem(run, node, e, true, offered)).map(e => e.id);
        if (ids.some(id => !step.evidence.some(e => e.id === id))) throw new InboxError(422, "evidence id does not belong to this step");
        const endorsed = [...step.evidence.filter(e => ids.includes(e.id)), ...additions];
        const invalid = endorsed.map(e => this.evidenceProblem(run, node, e, true, endorsed)).find(p => p !== null);
        if (invalid) throw new InboxError(409, `cannot endorse evidence that no longer counts: ${invalid}`, "pipeline_evidence_required");
        // A step that names its command is satisfied by that command, passing on the current candidate, and nothing else.
        for (const command of requiredCommands(node)) if (!endorsed.some(e => e.kind === "check" && !e.onBase && e.command?.trim() === command && e.exitCode === 0))
          throw new InboxError(409, `${node.label} (${node.id}) needs check evidence for \`${command}\` with exit 0 at candidate ${short(run.candidate.head)}; run ${this.checkCommand(run, node)}`, "pipeline_check_command");
        // A delta review: the carried review and a report filed this round on the added range, together.
        const delta = node.carry === "delta-review" && step.delta?.round === run.round ? step.delta : null;
        if (delta && (!endorsed.some(e => e.kind === "report" && e.carriedFrom?.mode === "delta-review") || !endorsed.some(e => e.kind === "report" && !e.carriedFrom)))
          throw new InboxError(409, `${node.label} (${node.id}) is a delta review: done needs the review carried from round ${delta.fromRound} and a report filed in this round on ${short(delta.from)}..${short(delta.to)} (${delta.commits} added commit${delta.commits === 1 ? "" : "s"}); ${this.deltaAsk(run, node.id, delta)}`, "pipeline_delta_review");
        // A base record only explains a candidate failure; the candidate itself must be checked.
        const missing = (node.evidence ?? []).filter(kind => !endorsed.some(e => e.kind === kind && !e.onBase));
        if (missing.length) throw new InboxError(409, `required evidence is missing or stale: ${this.missingEvidence(run, node, missing, offered, actor, lead)}`, "pipeline_evidence_required");
        // A step the first mate reopened is not closed again by its crew on the evidence it was reopened over.
        const reopened = step.reopened;
        if (!lead && reopened && !endorsed.some(e => !reopened.evidenceIds.includes(e.id)))
          throw new InboxError(409, `${node.label} (${node.id}) was reopened by ${this.whoIs(reopened.byAgentId).name} (${reopened.byAgentId}): ${reopened.notes}. Complete it with evidence filed since (${reportStep(run.id, node.id)} first, or attach it to done); only the first mate completes it as it stands.`, "pipeline_reopened");
        step.evidence = endorsed; step.completedBy = actor.id;
      } else step.evidence.push(...additions);
      step.notes = input.notes; return this.persist(run, actor);
    }); if (speculating()) discard();
    if (carried) this.telemetry.note("assignee", recorded.id, recorded.teamId, { how: "same-session", ...carried });
    return recorded; } catch (err) { for (const file of created) try { unlinkSync(file); } catch { /* transaction rolled back; cleanup only our copied files */ } throw err; }
  }
  /** The session a step was assigned to: as recorded at its assignment, else its assignee's as last seen. */
  private sessionHeld(step: PipelineStep): string | null {
    return step.assignedSession ?? (step.assignedTo ? this.sessionOf(step.assignedTo) : null);
  }
  /** The harness session key the office last saw an agent id run in a live pane (world_agent_sessions), or null. */
  private sessionOf(agentId: string): string | null {
    const row = this.db.prepare("SELECT session_key FROM world_agent_sessions WHERE agent_id = ?").get(agentId) as { session_key: string } | undefined;
    return row?.session_key ?? null;
  }
  /** The session an agent runs now: only a running agent has one, read after the world is looked at afresh. */
  private liveSessionOf(actor: WorldAgent): string | null {
    const now = this.world().agents.find(a => a.id === actor.id);
    return now?.paneId ? this.sessionOf(actor.id) : null;
  }
  /** An agent id as a refusal names it: from the office now, else its record (offline), else unknown. */
  private whoIs(id: string): Named {
    const now = this.world().agents.find(a => a.id === id);
    if (now) return { id, name: now.name, offline: now.status === "offline", known: true };
    const row = this.db.prepare("SELECT name FROM world_agents WHERE id = ?").get(id) as { name: string } | undefined;
    return { id, name: row?.name ?? id, offline: true, known: Boolean(row) };
  }
  /**
   * Who has a crew-only step, as its hints say it, or null when it still needs assigning: nobody has it, or its
   * assignee cannot do it (the first mate, who never builds or repairs, or someone no longer on the team).
   */
  private crewHas(run: PipelineRun, nodeId: string): string | null {
    const id = run.steps.find(s => s.nodeId === nodeId)?.assignedTo;
    if (!id || id === this.leadOf(run) || !this.world().agents.some(a => a.id === id && a.teamId === run.teamId)) return null;
    const { name, offline } = this.whoIs(id);
    return `${name} (${id}) has it${offline ? ", but is offline" : ""}`;
  }
  /** Whether this node is done by the pin itself (`evidence: ["pin"]`). */
  private pinStep(run: PipelineRun, nodeId: string): boolean {
    return run.graph.nodes.find(n => n.id === nodeId)?.evidence?.includes("pin") ?? false;
  }
  /**
   * The call that pinned the run's candidate (`start`, or `branch` with a candidate or base) completes every pin step
   * for exactly that candidate: the office's own record replaces what the step held. Nothing else ever writes one.
   */
  private pinned(run: PipelineRun, actor: WorldAgent, how: "start" | "branch"): void {
    const at = this.now().toISOString();
    for (const step of run.steps) if (this.pinStep(run, step.nodeId)) {
      step.evidence = [{ kind: "pin", summary: `pinned by ${how}: candidate ${short(run.candidate.head)} on base ${short(run.candidate.base)}`, id: randomUUID(), byAgentId: actor.id,
        fingerprint: run.candidate.fingerprint, round: run.round, createdAt: at, candidate: run.candidate.head }];
      step.completedBy = actor.id; step.notes = `Pinned ${short(run.candidate.head)} by ${how}.`;
    }
  }
  private siblings(run: PipelineRun, node: PipelineNode): PipelineEvidence[] {
    return run.steps.find(s => s.nodeId === node.id)?.evidence ?? [];
  }
  /**
   * The base record a failing candidate check matches: mechanical, never judged. The same trimmed
   * command, the same exit code, recorded on exactly this run's base in this step and round.
   */
  private baseline(run: PipelineRun, node: PipelineNode, check: PipelineEvidence, siblings: PipelineEvidence[]): PipelineEvidence | undefined {
    return siblings.find(b => b.kind === "check" && b.onBase && b.ranOn === run.candidate.base && b.command?.trim() === check.command?.trim()
      && b.exitCode === check.exitCode && this.currentEvidence(run, node, b));
  }
  private evidenceFingerprint(run: PipelineRun, node?: PipelineNode): string {
    return node && nodeBinding(node) === "run" ? requestFingerprint([run.id, run.scopeRevision ?? 0]) : run.candidate.fingerprint;
  }
  /**
   * Whether evidence was recorded for what the run is now. Candidate-bound: this round and these intended bytes.
   * Run-bound: this run and selection scope (its fingerprint), whatever the round: a re-pin that leaves the scope
   * unchanged cannot have changed a plan, and a re-scope moves `scopeRevision`, which never goes back.
   */
  private currentEvidence(run: PipelineRun, node: PipelineNode, evidence: PipelineEvidence): boolean {
    const binding = nodeBinding(node);
    return (evidence.binding ?? "candidate") === binding && (binding === "run" || evidence.round === run.round) && evidence.fingerprint === this.evidenceFingerprint(run, node);
  }
  /** The team's first mate now, or the last one recorded when the team is gone. */
  private leadOf(run: PipelineRun): string | null {
    return this.world().teams.some(t => t.id === run.teamId) ? this.context(run.teamId).lead?.id ?? null : run.leadId;
  }
  /** The CLI line that runs a node's required command(s) in the candidate's checkout and records the evidence. */
  /** Each kind of evidence a step still lacks: why the latest one filed does not count, if one was, and how to give it. */
  private missingEvidence(run: PipelineRun, node: PipelineNode, missing: PipelineEvidenceKind[], offered: PipelineEvidence[], actor: WorldAgent, lead: boolean): string {
    const done = `pipeline done ${run.id} ${node.id}`;
    // A first mate in its lead seat in the office runs no inbox command: evidence no tool takes is a crew member's to file, and the first mate completes on it.
    const seated = lead && !!actor.paneId && isSdkHandle(actor.paneId);
    const has = this.crewHas(run, node.id);
    const command = (flags: string, note = "") => seated
      ? `your office tools cannot file it, so ${has ? `ask the crew member who has the step (${has})` : `hand the step to a crew member (${assignStep(run.id, node.id)})`} to file it with ${inboxCommand(`pipeline report ${run.id} ${node.id} ${flags} --notes "result"`)}${note}, then complete the step with pipeline_step done {run: ${run.id}, node: ${node.id}, notes}`
      : `${inboxCommand(`${done} ${flags} --notes "result"`)}${note}`;
    const json = (evidence: string) => command("--json FILE", `, FILE holding {"evidence": [${evidence}]}`);
    const how: Record<PipelineEvidenceKind, () => string> = {
      report: () => action(`${done} --report FILE --notes "result"`, `pipeline_step done {run: ${run.id}, node: ${node.id}, report_file, notes}`),
      check: () => requiredCommands(node).length ? this.checkCommand(run, node) : command('--check "command" --exit-code 0'),
      artifact: () => command("--screenshot FILE", " (or --url URL)"),
      review: () => json('{"kind": "review", "summary": "…", "review": {"workId": "WORK", "round": N}}'),
      approval: () => json('{"kind": "approval", "summary": "…", "approval": {"itemId": "ITEM", "revision": N}}'),
      pin: () => repin(run.id),
    };
    // The first mate's own evidence never counts for crew work: it is told who files it, not how it would.
    const crews = lead && node.by === "crew" ? `; it is crew work: ${has ?? `hand it to a crew member (${assignStep(run.id, node.id)})`}` : null;
    return `${node.label} (${node.id}) needs ${missing.map(kind => {
      const filed = offered.findLast(e => e.kind === kind && !e.onBase);
      const why = filed ? this.evidenceProblem(run, node, filed, true, offered) : null;
      return `${kind} evidence${why ? ` (the latest does not count: ${why})` : ""}${crews === null ? `: ${how[kind]()}` : ""}`;
    }).join("; ")}${crews ?? ""}`;
  }
  private checkCommand(run: PipelineRun, node: PipelineNode): string { return action(`pipeline check ${run.id} ${node.id}`, `pipeline_step check {run: ${run.id}, node: ${node.id}}`); }
  /**
   * Why check evidence cannot count for a node that names its command(s), apart from its exit code, or null:
   * only a run of exactly that command on the run's current candidate, recorded by the agent-side CLI.
   * Nodes that name no command accept any check evidence, as before.
   */
  private commandProblem(run: PipelineRun, node: PipelineNode, evidence: PipelineEvidenceInput): string | null {
    const commands = requiredCommands(node);
    if (!commands.length || evidence.kind !== "check") return null;
    const rerun = `run ${this.checkCommand(run, node)}`;
    if (evidence.onBase) return `${node.label} (${node.id}) takes only a passing run of its required command ${quoted(commands)} on the candidate, not a base record; ${rerun}`;
    const command = evidence.command?.trim() ?? "";
    if (!commands.includes(command)) return `\`${command}\` is not ${node.label}'s (${node.id}) required command; it needs check evidence for ${quoted(commands)}; ${rerun}`;
    if (!evidence.candidate) return `\`${command}\` was not recorded against a candidate; ${node.label} (${node.id}) takes only the office CLI's own run of it; ${rerun}`;
    if (evidence.candidate !== run.candidate.head) return `\`${command}\` ran at ${short(evidence.candidate)}, not the run's current candidate ${short(run.candidate.head)}; ${rerun}`;
    return null;
  }
  /**
   * The one validity evaluator: why this evidence does not count now, or null. Runs (get), done()
   * and the gate all ask it. A closed run is history, so only an open run re-checks the founder's
   * decision, a review's provenance and attachments.
   */
  private evidenceProblem(run: PipelineRun, node: PipelineNode, evidence: PipelineEvidence, fresh: boolean, siblings = this.siblings(run, node)): string | null {
    if (nodeBinding(node) === "candidate" && !fresh) return `the checkout no longer matches the pinned candidate; ${this.refresh(run)}`;
    if (!this.currentEvidence(run, node, evidence)) return "recorded for an earlier round, selection scope or intended bytes";
    if (evidence.kind === "pin" && evidence.candidate !== run.candidate.head) return `pinned ${short(evidence.candidate)}, not the run's current candidate ${short(run.candidate.head)}; ${this.refresh(run, `${repin(run.id)} pins it`)}`;
    if (evidence.onBase && evidence.ranOn !== run.candidate.base) return `\`${evidence.command}\` was recorded on base ${short(evidence.ranOn)}, not this run's base ${short(run.candidate.base)}`;
    if (evidence.kind === "check" && requiredCommands(node).length) {
      const wrong = this.commandProblem(run, node, evidence);
      if (wrong) return wrong;
      if (evidence.exitCode !== 0) return `\`${evidence.command}\` exited ${evidence.exitCode} at candidate ${short(run.candidate.head)}; ${node.label} (${node.id}) needs exit 0 (no failure counts as on base here). Fix it and run ${this.checkCommand(run, node)}`;
    } else if (evidence.kind === "check" && !evidence.onBase && evidence.exitCode !== 0 && !this.baseline(run, node, evidence, siblings))
      return `\`${evidence.command}\` exited ${evidence.exitCode} on the candidate; a failing check counts only when the same command failed with exit ${evidence.exitCode} on base ${short(run.candidate.base)}`;
    if (run.state !== "open") return null;
    if (node.by === "crew" && evidence.byAgentId === this.leadOf(run)) {
      const has = this.crewHas(run, node.id);
      return `${node.label} (${node.id}) is crew work and this was recorded by the first mate, whose own evidence never counts for it; ${has ? `${has}, and must report it` : `a crew member must report it (${assignStep(run.id, node.id)})`}`;
    }
    const provenance = this.provenanceProblem(run, evidence);
    if (provenance) return provenance;
    if (evidence.storedPath) try { if (this.evidenceFile(evidence.id) !== evidence.storedPath) return "attachment changed"; } catch { return "attachment changed or is unavailable"; }
    return null;
  }
  /**
   * A founder acceptance or review verdict authorizes only the run that presented or handed over
   * that exact item revision or work round, at the round, selection scope and intended bytes it
   * was given for. Equal bytes from another run, repository or round never borrow it.
   */
  private provenanceProblem(run: PipelineRun, input: PipelineEvidenceInput): string | null {
    const scope = run.scopeRevision ?? 0;
    const given = (kind: "approval" | "review", id: string, revision: number) => run.provenance?.find(p => p.kind === kind && p.id === id && p.revision === revision);
    const earlier = (p: ReturnType<typeof given>) => p && (p.round !== run.round || p.scopeRevision !== scope || p.fingerprint !== run.candidate.fingerprint);
    if (input.kind === "approval" && input.approval) {
      const a = input.approval;
      const item = this.db.prepare("SELECT revision, type, state FROM items WHERE id = ?").get(a.itemId);
      if (!item) return "founder approval item no longer exists";
      if (!["try", "milestone"].includes(String(item.type))) return "only an accepted milestone or try-it request is a founder approval";
      if (item.state === "withdrawn") return "the founder approval item was withdrawn";
      if (item.revision !== a.revision) return `the founder approval item is now at revision ${item.revision}; revision ${a.revision} no longer counts`;
      const presented = presentedBy(this.db, a.itemId, a.revision);
      if (presented?.runId !== run.id) return "the founder accepted another run's presentation, not this run's";
      const p = given("approval", a.itemId, a.revision);
      // Rebase first: the office's own carry-over to this round, scope and bytes stands in for the presentation's bytes.
      const carried = run.provenance?.some((c: CarriedProvenance) => c.carriedFrom && c.kind === "approval" && c.id === a.itemId && c.revision === a.revision && c.round === run.round && c.scopeRevision === scope && c.fingerprint === run.candidate.fingerprint);
      if (!carried && (presented.fingerprint !== run.candidate.fingerprint || earlier(p))) return "the founder accepted an earlier round, selection scope or intended bytes; present the current candidate again";
      const decision = founderDecision(this.db, a.itemId, a.revision);
      if (!decision || decision.stale) return "the founder has not accepted this revision";
      if (decision.action !== "accept") return "the founder changed the decision to Needs changes";
      if (decision.automatic) return "required founder approval needs an explicit founder acceptance, not approve-all automation";
    }
    if (input.kind === "review" && input.review) {
      const r = input.review;
      const work = this.db.prepare("SELECT state, round FROM work WHERE id = ?").get(r.workId);
      if (!work || work.round !== r.round || work.state !== "accepted") return "review verdict is missing, not an acceptance or for an old work round";
      const binding = this.db.prepare("SELECT run_id, fingerprint FROM pipeline_work_bindings WHERE work_id = ? AND round = ?").get(r.workId, r.round);
      if (binding?.run_id !== run.id) return "this run did not hand over that work round; another run's review never counts";
      if (binding.fingerprint !== run.candidate.fingerprint || earlier(given("review", r.workId, r.round))) return "the review covered an earlier round, selection scope or intended bytes";
    }
    return null;
  }
  /** Records what an approval or review was given for, without an optimistic-lock bump. */
  private remember(runId: string, entry: PipelineProvenance): void {
    const run = this.raw(runId);
    (run.provenance ??= []).push(entry);
    this.db.prepare("UPDATE pipeline_runs SET snapshot = ? WHERE id = ?").run(JSON.stringify(run), runId);
  }
  private evidence(actor: WorldAgent, run: PipelineRun, input: PipelineEvidenceInput, created: string[], node?: PipelineNode): PipelineEvidence {
    if (input.kind === "pin") throw new InboxError(422, `pin evidence is written by the office when start or branch pins the candidate; ${this.refresh(run, `pin it with ${repin(run.id)}`)}`, "pipeline_pin_by_office");
    if (!input.summary?.trim() || !["report", "check", "artifact", "review", "approval"].includes(input.kind)) throw new InboxError(422, "evidence needs a kind and non-empty summary");
    if (node && nodeBinding(node) === "run" && !["report", "artifact"].includes(input.kind)) throw new InboxError(422, "run-bound planning accepts reports/artifacts only; checks, reviews and approvals need candidate binding");
    // A nonzero exit is recorded as-is; it counts only beside a base record of the same failure (evidenceProblem).
    if (input.kind === "check" && (!input.command?.trim() || !Number.isSafeInteger(input.exitCode))) throw new InboxError(409, "check evidence needs its command and exit code");
    if (input.onBase && input.kind !== "check") throw new InboxError(422, "only check evidence can be recorded on the base");
    if (node) { const wrong = this.commandProblem(run, node, input); if (wrong) throw new InboxError(409, wrong, "pipeline_check_command"); }
    if (input.kind === "review" && !input.review) throw new InboxError(422, "review evidence needs work id and round");
    if (input.kind === "approval" && !input.approval) throw new InboxError(422, "approval needs item id and revision");
    const provenance = this.provenanceProblem(run, input);
    if (provenance) throw new InboxError(409, provenance, "pipeline_evidence_provenance");
    const evidence: PipelineEvidence = { kind: input.kind, summary: input.summary, id: randomUUID(), byAgentId: actor.id, fingerprint: this.evidenceFingerprint(run, node), ...(node && nodeBinding(node) === "run" ? { binding: "run" as const } : {}), round: run.round, createdAt: this.now().toISOString(),
      ...(input.path ? { path: input.path } : {}), ...(input.url ? { url: input.url } : {}), ...(input.command ? { command: input.command, exitCode: input.exitCode } : {}),
      ...(input.candidate ? { candidate: input.candidate } : {}), ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}), ...(input.outputTail !== undefined ? { outputTail: input.outputTail.slice(-CHECK_OUTPUT_TAIL_MAX) } : {}), ...(input.onBase ? { onBase: true, ranOn: run.candidate.base } : {}),
      ...(input.review ? { review: input.review } : {}), ...(input.approval ? { approval: input.approval } : {}) };
    if (input.path) {
      // A path that is gone or cannot be read is the caller's mistake, refused by name before anything is copied or kept.
      const original = input.path; let file: string; let s: Stats;
      try { file = realpathSync(original); s = lstatSync(original); } catch (err) { throw unreadableEvidence(original, err); }
      const refused = evidenceRefused(original, file, s, this.notes(run.teamId));
      if (refused) throw new InboxError(422, `${original} is not taken as evidence: ${refused}`, "pipeline_evidence_file");
      let bytes: Buffer; try { bytes = readFileSync(file); } catch (err) { throw unreadableEvidence(original, err); }
      evidence.sha256 = createHash("sha256").update(bytes).digest("hex");
      mkdirSync(this.evidenceDir, { recursive: true }); const stored = join(this.evidenceDir, evidence.id + extname(file));
      copyFileSync(file, stored); created.push(stored); evidence.storedPath = stored; evidence.fileUrl = `/api/pipeline/evidence/${evidence.id}`;
      this.db.prepare("INSERT INTO pipeline_files (id, run_id, file, sha256) VALUES (?, ?, ?, ?)").run(evidence.id, run.id, stored, evidence.sha256);
    }
    if (input.url && !/^https?:\/\/[^/]+/.test(input.url)) throw new InboxError(422, "evidence URL must be http(s)");
    if (["report", "artifact"].includes(input.kind) && !input.path && !input.url) throw new InboxError(422, "report/artifact evidence needs an explicit file or URL");
    return evidence;
  }
  private checkWork(id: string, round: number | undefined, teamId: string, fingerprint?: string): void {
    // Reading a run whose candidate has landed closes it and accepts its work, so the team's open runs bound to this round are
    // read first: work a landing has settled is not in review, whether or not anyone read that run since.
    for (const row of this.db.prepare("SELECT id FROM pipeline_runs WHERE team_id = ? AND state = 'open' AND work_id = ? AND work_round = ?").all(teamId, id, round ?? null)) this.get(String(row.id));
    const row = this.db.prepare("SELECT round, to_team_id, state FROM work WHERE id = ?").get(id);
    if (!row || row.to_team_id !== teamId) throw new InboxError(403, "only the receiving team may bind its review run");
    if (row.round !== round || row.state !== "in_review") throw new InboxError(409, "stale review work round", "pipeline_stale_round");
    const binding = this.db.prepare("SELECT fingerprint FROM pipeline_work_bindings WHERE work_id = ? AND round = ?").get(id, round!);
    if (binding && fingerprint && binding.fingerprint !== fingerprint) throw new InboxError(409, "review candidate differs from the handed-over candidate", "pipeline_stale_candidate");
  }
  /** Every result is noted as telemetry, refusals included; the note never changes, delays or fails the result. */
  /**
   * What the run's landing tool did with its candidate (`POST /api/agent/pipeline/land`): it landed a copy rebased onto
   * `onto`, or it deferred. A report authorizes nothing. A rebased copy is recorded only when the office finds it the same
   * change as the candidate (`sameChange`, the rule a re-base's carry-over uses) at the run's round and base; the run is
   * then delivered as that copy once it is on the published integration branch and every step is done for the candidate
   * (`landing`). Anything else is refused and leaves the run as it was. A deferral is recorded, to time the rebase by hand.
   */
  landReport(actor: WorldAgent, input: PipelineLandReportInput): PipelineRun & { note: string } {
    return this.as(actor, () => this.decide(["land", actor.id, input], () => this.reportLand(actor, input)));
  }
  private reportLand(actor: WorldAgent, input: PipelineLandReportInput): PipelineRun & { note: string } {
    // A candidate already on the branch closes its run first.
    if (this.landing(this.raw(input.runId))) this.get(input.runId);
    const run = this.unarchived(this.raw(input.runId));
    if (actor.teamId !== run.teamId) throw new InboxError(403, "only this team's members report how its runs were landed");
    if (run.state !== "open") throw new InboxError(409, `pipeline run is already ${run.state}`, "run_closed");
    if (!this.devBoundary(run)) throw new InboxError(409, "this run has no active dev boundary, so nothing of it is landed", "no_boundary");
    const { base, head } = run.candidate;
    if (input.candidate !== head) throw new InboxError(409, `the landing was of ${short(input.candidate)}, but this run's candidate is ${short(head)} (round ${run.round}); nothing recorded`, "pipeline_stale_candidate");
    const at = this.now().toISOString();
    const row = (outcome: string, fields: { rebased?: string; onto?: string; patch?: string; checked?: string; reason?: string }) => this.atomic(() => this.db.prepare(`INSERT INTO pipeline_land_reports
      (run_id, round, base, candidate, outcome, rebased, onto, patch, checked, reason, agent_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(run.id, run.round, base, head, outcome, fields.rebased ?? null, fields.onto ?? null, fields.patch ?? null, fields.checked ?? null, fields.reason ?? null, actor.id, at));
    if (input.outcome === "deferred") {
      row("deferred", { reason: input.reason });
      return { ...this.get(run.id), note: `recorded: the landing of ${short(head)} was deferred (${input.reason}). The office times the rebase by hand from now until the run's rebased round.` };
    }
    const copy = this.copyOf(run, input.rebased, input.onto);
    if ("problem" in copy) {
      const onto = `origin/${this.integrationBranch(run) ?? "dev"}`;
      throw new InboxError(409, `not recorded: ${copy.problem}. The run is delivered only as its exact candidate, as before: rebase it onto ${onto}, move the run with ${action(`pipeline branch ${run.id} --base ${onto} --candidate HEAD --notes "rebased onto ${onto}"`, `pipeline_run branch {run: ${run.id}, base: ${onto}, candidate: HEAD, notes}`)} and do its stale steps again`, "pipeline_rebased_differs");
    }
    // Recorded once per copy: a repeated report of the same copy changes nothing.
    if (!this.rebasedCopies(run).some(c => c.commit === input.rebased && c.onto === input.onto)) row("rebased", { rebased: input.rebased, onto: input.onto, patch: copy.patch, ...(input.checked ? { checked: input.checked } : {}) });
    const after = this.get(run.id);
    const branch = this.integrationBranch(run) ?? "the integration branch";
    return { ...after, note: after.state === "delivered" && after.landed?.rebased
      ? `delivered as the rebased copy ${short(input.rebased)} of ${short(head)}: the same change, on ${branchName(after.landed.ref)}`
      : `recorded: ${short(input.rebased)} is the same change as the candidate ${short(head)}. The run is delivered as that copy once it is on origin/${branch} (or ${branch} with no remote) and every step is done for the candidate.` };
  }
  /** The patch identity a landing tool's rebased copy shares with the run's candidate, or why it is not that candidate's copy. */
  private copyOf(run: PipelineRun, commit: string, onto: string): { patch: string } | { problem: string } {
    const { repoRoot, base, head, fingerprint } = run.candidate;
    try {
      for (const sha of [commit, onto]) git(repoRoot, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
    } catch (err) { rethrowPending(err); return { problem: `${short(commit)} or ${short(onto)} is not a commit in ${repoRoot}` }; }
    try {
      if (isAncestor(repoRoot, head, base)) return { problem: `the candidate ${short(head)} has nothing past its base ${short(base)}` };
      if (committedFingerprint(repoRoot, run.candidate) !== fingerprint) return { problem: `the candidate ${short(head)} was pinned with uncommitted bytes, which no rebased commit carries` };
      if (commit === onto || !isAncestor(repoRoot, onto, commit)) return { problem: `${short(commit)} is not a commit on top of ${short(onto)}` };
      const change = sameChange(repoRoot, { base, head }, { base: onto, head: commit });
      if (change.same) return { patch: change.before! };
      return { problem: change.before && change.after
        ? `${short(commit)} is not the same change as the candidate: the patch identity of ${short(onto)}..${short(commit)} differs from that of ${short(base)}..${short(head)}`
        : `the office could not compare ${short(commit)} with the candidate (Git gave no patch identity), and an unknown is never the same` };
    } catch (err) { rethrowPending(err); return { problem: `Git could not read ${short(commit)} against the candidate ${short(head)}` }; }
  }
  gate(actor: WorldAgent, input: PipelineGateInput): PipelineGateResult { return this.as(actor, () => this.decide(["gate", actor.id, input], () => this.readGate(actor, input), true)); }
  private readGate(actor: WorldAgent, input: PipelineGateInput): PipelineGateResult {
    const codes: PipelineGateReason[] = [];
    try {
      const result = this.evaluate(actor, input, codes);
      this.noteGate(actor, input, result.allowed ? "allowed" : "refused", codes, result.reasons);
      return result;
    } catch (err) {
      // Git facts still being read are no decision: the retry is (gitcache.ts).
      if (!isGitPending(err)) this.noteGate(actor, input, "refused", [...codes, { code: thrownCode(err) }], [err instanceof Error ? err.message : String(err)]);
      throw err;
    }
  }
  private noteGate(actor: WorldAgent, input: Partial<PipelineGateInput>, outcome: "allowed" | "refused", codes: PipelineGateReason[], reasons: string[]): void {
    try {
      let teamId = actor.teamId ?? null;
      try { if (input.runId) teamId = this.raw(input.runId).teamId; } catch { /* an unknown run is still a refusal worth counting */ }
      const unique = [...new Map(codes.map(c => [JSON.stringify(c), c])).values()];
      this.telemetry.note("gate", input.runId ?? null, teamId, { agentId: actor.id, delivery: input.delivery ?? null, node: input.nodeId ?? null, operation: input.operation ?? null, ref: input.ref ?? null,
        round: input.round ?? null, candidate: input.candidate ?? null, outcome, reasons: unique, ...(outcome === "refused" ? { text: reasons.slice(0, 12).map(r => r.slice(0, 300)) } : {}) });
    } catch { /* telemetry never fails a gate */ }
  }
  private evaluate(actor: WorldAgent, input: PipelineGateInput, codes: PipelineGateReason[]): PipelineGateResult {
    const run = this.get(input.runId); const reasons: string[] = [];
    const refuse = (code: string, text: string, node?: string) => { reasons.push(text); codes.push(node ? { code, node } : { code }); };
    if (run.archived) { refuse("run_archived", `run is archived: ${archivedText(run.archived)}`); return { allowed: false, runId: run.id, round: run.round, candidate: run.candidate.head, reasons }; }
    this.lead(actor, run.teamId);
    if (run.state !== "open") refuse("run_closed", `run is already ${run.state}`);
    if (run.round !== input.round) refuse("stale_round", "stale run round");
    if (run.candidate.head !== input.candidate || !sameCandidate(run.candidate)) refuse("stale_candidate", "stale candidate");
    if (input.delivery === "dev") try {
      if (capture(run.candidate.checkout, run.candidate.head, run.candidate.head).changedPaths.length) refuse("uncommitted_candidate", `commit intended bytes and refresh the candidate pin before dev delivery (${repin(run.id)}); never sweep unrelated dirt`);
    } catch (err) { rethrowPending(err); refuse("candidate_unavailable", "committed dev candidate is unavailable"); }
    // Only a Git delivery would turn a behind candidate into another commit; a readiness preflight names no operation.
    if (input.delivery === "dev" && run.state === "open" && input.operation && ["land", "publish", "push"].includes(input.operation)) { const behind = this.behind(run); if (behind) refuse("candidate_behind", behind); }
    const view = this.policy(run.teamId);
    // The run decides by the graph it copied at start (run.graph): an invalid edit of its own repository's file does not stop it.
    // A pipeline missing for any other reason still does: no repository, the founder's reset (no longer protected), or a team
    // rebound to another repository, whatever that repository's file says.
    const ownFileInvalid = view.repoRoot === run.candidate.repoRoot && this.fileInvalid(run.candidate.repoRoot);
    if (!view.repoRoot || !view.protected || (!view.graph && !ownFileInvalid)) refuse("pipeline_unavailable", "protected pipeline or repository is unavailable");
    const values = this.values(run);
    for (const p of selected(run.graph, values)) refuse("selection_missing", p);
    for (const p of pathProblems(run.graph, run.selections, run.candidate.changedPaths)) refuse("path_scope", p);
    const { active, edges } = activation(run.graph, values);
    let required = new Set([...active].filter(id => run.graph.nodes.find(n => n.id === id)?.kind !== "delivery"));
    if (input.nodeId) {
      const node = run.graph.nodes.find(n => n.id === input.nodeId);
      if (!node || !active.has(node.id) || !node.evidence?.includes("review") || input.delivery !== "handoff") refuse("not_review_step", "not an active internal review step", input.nodeId);
      required = new Set<string>();
      const visit = (id: string) => { for (const e of run.graph.edges.filter(e => e.to === id && edges.has(e.id))) if (!required.has(e.from)) { required.add(e.from); visit(e.from); } };
      if (node) visit(node.id);
    } else if (!run.graph.nodes.some(n => n.kind === "delivery" && n.delivery === input.delivery && active.has(n.id))) refuse("no_boundary", `no active ${input.delivery} boundary`);
    // Step states come from get()'s evidence evaluator, the same one Runs shows; its reasons travel with the refusal.
    for (const step of run.steps) if (required.has(step.nodeId) && step.state !== "done") refuse(`step_${step.state}`, `${step.nodeId}: ${step.state}${step.problems?.length ? ` (${step.problems.join("; ")})` : ""}${this.needs(run, step.nodeId, step.state)}`, step.nodeId);
    const baselineFailures = run.steps.filter(s => required.has(s.nodeId) && s.state === "done" && s.baselineFailures?.length).map(s => `${s.nodeId}: fails as on base: ${s.baselineFailures!.join("; ")}`);
    // The graph and source versions are the contract captured at start. Updating a skill for
    // future runs must not invalidate completed work; candidate evidence is still checked above.
    if (input.delivery === "review") {
      if (!input.workId || run.workId !== input.workId || run.workRound !== input.workRound) refuse("work_round_mismatch", "review run is bound to another work round");
      else this.checkWork(input.workId, input.workRound, run.teamId, run.candidate.fingerprint);
    }
    if (input.operation) {
      if (input.delivery !== "dev" || !input.repo || !input.ref) refuse("operation_incomplete", "protected Git operation needs dev boundary, repository and ref");
      if (["pr", "merge"].includes(input.operation)) refuse("operation_unsupported", "v1 has no authorized release/PR/merge boundary");
      if (input.repo) try { if (repository(input.repo).common !== repository(run.candidate.repoRoot).common) refuse("operation_repo_mismatch", "operation repository does not match run"); } catch (err) { rethrowPending(err); refuse("operation_repo_unavailable", "operation repository unavailable"); }
      const branch = this.integrationBranch(run);
      const target = input.ref?.replace(/^refs\/heads\//, "").replace(/^origin\//, "");
      if (!branch) refuse("integration_branch_unknown", "this run's integration branch is unknown while orchestrator.json is invalid (the run started before runs captured it); repair the file");
      else if (target !== branch || target === "main" || target === "master") refuse("ref_not_protected", "ref is not the run repository's protected dev delivery branch");
    }
    return { allowed: !reasons.length, runId: run.id, round: run.round, candidate: run.candidate.head, reasons: [...new Set(reasons)], ...(baselineFailures.length ? { baselineFailures } : {}) };
  }
  /** The lead's selections plus what the run's changed paths set (`derive`, path rules with `set`): what activation reads. */
  private values(run: PipelineRun, selections = run.selections): Record<string, PipelineValue> {
    return derive(run.graph, selections, run.candidate.changedPaths).values;
  }
  /** Whether the repository's orchestrator.json exists but cannot be used. */
  private fileInvalid(root: string): boolean {
    const read = this.adapters.read(root, basename(root));
    return !read.adapter && read.problems.length > 0;
  }
  /**
   * The integration branch an existing run delivers to: the current orchestrator.json's when it is valid (`dev` when it
   * names none or there is no file), as before; while the file is invalid, the one the run captured at its start; null
   * when the file is invalid and the run captured none (started before runs captured it), so nothing guesses `dev`.
   */
  private integrationBranch(run: PipelineRun): string | null {
    const root = run.candidate.repoRoot;
    if (!this.fileInvalid(root)) return this.adapters.read(root, basename(root)).adapter?.integrationBranch ?? "dev";
    return (run as Captured).integrationBranch ?? null;
  }
  /**
   * Rebase first: why this dev run's candidate cannot land as itself, or null. A candidate that is neither on the
   * published integration branch nor a descendant of its tip can only get there as a new commit (a cherry-pick or
   * merge), which is never this run's exact candidate, so the run would never be delivered. Read from the local
   * remote-tracking ref as the landing rule reads it (no fetch); unknown is not a refusal, as the push still decides.
   */
  private behind(run: PipelineRun): string | null {
    const { repoRoot, checkout, head } = run.candidate;
    try {
      const branch = this.integrationBranch(run);
      const target = !branch || ["main", "master"].includes(branch) ? null : publishedBranch(repoRoot, branch, checkout);
      if (!target || isAncestor(repoRoot, target.tip, head) || isAncestor(repoRoot, head, target.tip)) return null;
      const remote = target.ref.startsWith("refs/remotes/"); const name = remote ? `origin/${branch}` : branch;
      const move = action(remote ? `pipeline branch ${run.id} --base ${name} --candidate HEAD --notes "rebased onto ${name}"` : `pipeline branch ${run.id} --candidate HEAD --notes "rebased onto ${name}"`,
        `pipeline_run branch {run: ${run.id}, ${remote ? `base: ${name}, ` : ""}candidate: HEAD, notes: "rebased onto ${name}"}`);
      return `candidate ${short(head)} is behind ${name} (now at ${short(target.tip)}): landing it would make a new commit (a cherry-pick or merge) that this run never sees as delivered, since a dev run is delivered only when its exact candidate is on ${name}. Rebase first: in ${checkout} run \`${remote ? `git fetch origin ${branch} && git rebase origin/${branch}` : `git rebase ${branch}`}\`, move this run to the rebased candidate with ${move}, then re-run its checks (${action(`pipeline status ${run.id}`, `pipeline_status {run: ${run.id}}`)} lists what is stale) and gate the new candidate before landing it. The founder's approval carries over only if the change is identical; otherwise present it again.`;
    } catch (err) { rethrowPending(err); return null; }
  }
  /**
   * An externally reported capture lease or attempt, recorded beside the reporting agent. A named
   * run must exist (its team is the row's team). No gate or edit ever reads these.
   */
  reportTelemetry(actor: WorldAgent, input: PipelineTelemetryReport & { session?: unknown }): { recorded: PipelineTelemetryReport["kind"] } {
    const { session: _session, kind, run, at, ...fields } = input;
    const teamId = run ? this.raw(run).teamId : null;
    this.telemetry.note(kind, run ?? null, teamId, { ...fields, ...(at ? { reportedAt: new Date(at).toISOString() } : {}), agentId: actor.id, agentTeamId: actor.teamId ?? null });
    this.telemetry.flush();
    return { recorded: kind };
  }
  /** Called INSIDE Messages' transaction. Ungoverned teams retain their existing behavior. */
  requireDelivery(actor: WorldAgent, delivery: "handoff" | "review", input?: PipelineGateInput): PipelineRun | null {
    return this.as(actor, () => this.decide(["deliver", delivery, actor.id, input ?? null], () => this.deliverable(actor, delivery, input)));
  }
  private deliverable(actor: WorldAgent, delivery: "handoff" | "review", input?: PipelineGateInput): PipelineRun | null {
    if (!actor.teamId) return null;
    const view = this.policy(actor.teamId);
    if (!view.protected) return null;
    // Refusals before the gate runs are gate results too; the gate notes its own.
    const before = (code: string, err: InboxError) => { this.noteGate(actor, { ...input, delivery }, "refused", [{ code }], [err.message]); return err; };
    try { this.lead(actor, actor.teamId); } catch (err) { throw err instanceof InboxError ? before(thrownCode(err), err) : err; }
    if (!input || input.delivery !== delivery) throw before("gate_required", new InboxError(409, "protected delivery needs a pipeline run, candidate and round", "pipeline_gate_required"));
    let run: PipelineRun;
    try { run = this.raw(input.runId); } catch (err) { throw err instanceof InboxError ? before(thrownCode(err), err) : err; }
    if (run.teamId !== actor.teamId) throw before("other_team_run", new InboxError(403, "this is another team's run"));
    const result = this.gate(actor, input);
    if (!result.allowed) throw new InboxError(409, `delivery refused: ${result.reasons.join("; ")}`, "pipeline_gate_blocked");
    return run;
  }
  delivered(run: PipelineRun, workId: string, workRound: number, internal = false): void {
    // The handing-over run owns this work round's receipt; the receiving team's accepting run never overwrites it.
    const handed = this.db.prepare("INSERT INTO pipeline_work_bindings (work_id, round, run_id, fingerprint) VALUES (?, ?, ?, ?) ON CONFLICT(work_id, round) DO NOTHING").run(workId, workRound, run.id, run.candidate.fingerprint);
    const entry = { kind: "review" as const, id: workId, revision: workRound, round: run.round, scopeRevision: run.scopeRevision ?? 0, fingerprint: run.candidate.fingerprint };
    if (!internal) { if (handed.changes) (run.provenance ??= []).push(entry); run.state = "delivered"; run.workId = workId; run.workRound = workRound; this.persist(run); }
    else if (handed.changes) this.remember(run.id, entry);
  }
  presentation(actor: WorldAgent, runId: string): string { return this.as(actor, () => this.decide(["present", actor.id, runId], () => this.presentable(actor, runId))); }
  private presentable(actor: WorldAgent, runId: string): string {
    const run = this.unarchived(this.get(runId)); this.lead(actor, run.teamId);
    if (run.state !== "open" || !sameCandidate(run.candidate)) throw new InboxError(409, "cannot present a stale or closed candidate");
    return `Pipeline snapshot: run ${run.id}, round ${run.round}, base ${run.candidate.base}, candidate ${run.candidate.head}, intended bytes ${run.candidate.fingerprint}.`;
  }
  evidenceFile(id: string): string {
    const row = this.db.prepare("SELECT file, sha256 FROM pipeline_files WHERE id = ?").get(id);
    if (!row || !within(this.evidenceDir, String(row.file))) throw new InboxError(404, "no pipeline evidence file");
    const file = String(row.file);
    if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink() || !within(realpathSync(this.evidenceDir), realpathSync(file)) || createHash("sha256").update(readFileSync(file)).digest("hex") !== row.sha256) throw new InboxError(409, "pipeline attachment changed or escaped storage");
    return file;
  }
  // Asked as the same question on every try: a submit refused git_pending rolls its item back, so the next try
  // binds a new item id, and a question keyed by it would be new each time, read nothing in time and never converge.
  bindItem(actor: WorldAgent, runId: string, itemId: string, revision: number): void { this.as(actor, () => this.decide(["bind", actor.id, runId], () => this.bind(actor, runId, itemId, revision))); }
  private bind(actor: WorldAgent, runId: string, itemId: string, revision: number): void {
    const run = this.unarchived(this.get(runId)); this.lead(actor, run.teamId);
    if (!sameCandidate(run.candidate)) throw new InboxError(409, "cannot present a stale candidate");
    const bound = this.db.prepare("INSERT INTO pipeline_item_bindings (item_id, revision, run_id, fingerprint) VALUES (?, ?, ?, ?) ON CONFLICT(item_id,revision) DO NOTHING").run(itemId, revision, run.id, run.candidate.fingerprint);
    if (bound.changes) this.remember(run.id, { kind: "approval", id: itemId, revision, round: run.round, scopeRevision: run.scopeRevision ?? 0, fingerprint: run.candidate.fingerprint });
  }
  status(actor: WorldAgent, runId?: string): PipelineStatus {
    return this.as(actor, () => this.show(`status:${actor.id}:${runId ?? ""}`, () => this.readStatus(actor, runId),
      { note: (status) => ({ ...status, team: { ...status.team, problems: [...status.team.problems, READING] }, text: `${READING}\n${status.text}` }), wait: true }));
  }
  private readStatus(actor: WorldAgent, runId?: string): PipelineStatus {
    if (!actor.teamId) throw new InboxError(409, "join a team to view its pipeline");
    const team = this.teamView(actor.teamId); const run = runId ? this.get(runId) : team.runs.find(r => r.state === "open" && !r.archived) ?? null;
    // An archived run belongs to no team any more; its record is readable, never actionable.
    if (run && run.teamId !== actor.teamId && !run.archived) throw new InboxError(403, "this run belongs to another team");
    const way = run?.state === "open" && !run.archived && candidateDrift(run.candidate) ? this.howToRepin(run) : null;
    return { team, run, text: this.brief(actor.teamId, actor.id, run), ...(way ? { repin: way } : {}) };
  }
  /** The pipeline part of a lead's start brief, before the office knows the lead as an agent: in the talk protocol it starts on. */
  leadBrief(teamId: string, talk: 1 | 2): string { return voiced(talk, () => this.brief(teamId)); }
  brief(teamId: string, actorId?: string, given?: PipelineRun | null): string {
    return this.as(actorId, () => this.show(`brief:${teamId}:${actorId ?? ""}:${given?.id ?? String(given)}`, () => this.readBrief(teamId, actorId, given), { note: (text) => `${text}\n${READING}` }));
  }
  private readBrief(teamId: string, actorId?: string, given?: PipelineRun | null): string {
    const view = this.teamView(teamId);
    if (!view.protected) return "Pipeline: no default or team override yet.";
    const run = given === undefined ? view.runs.find(r => r.state === "open" && !r.archived) ?? null : given;
    const leadCloses = (run ?? null)?.graph.closedBy === "lead" || (!run && view.graph?.closedBy === "lead");
    const isLead = actorId === undefined || this.context(teamId).lead?.id === actorId;
    const role = isLead
      ? (leadCloses ? "You own this pipeline: select branches, assign/start crew, collect evidence and mark steps done. Only you may deliver."
        : `You own this pipeline: plan, select branches, assign/start crew and deliver. Crew complete the steps assigned to them; you complete the plan and approvals, may complete any step, and reopen one with ${action("pipeline reopen RUN NODE --notes \"why\"", "pipeline_run reopen")}. Only you may deliver.`)
      : leadCloses ? `Do your assigned step and use ${action("pipeline report RUN NODE --report FILE --notes \"result\"", "pipeline_step report")}; only your first mate may complete steps or deliver.`
      : `Do your assigned step, then complete it with its evidence: ${action("pipeline done RUN NODE --report FILE --notes \"result\"", "pipeline_step done")} (or ${action("pipeline check RUN NODE --complete", "pipeline_step check with complete")} for a check). ${this.pinRole(run, actorId)}`;
    return [`Pipeline: ${view.graph?.label ?? "unavailable"} (${view.source}, policy ${view.policyHash?.slice(0, 12) ?? "missing"}). ${role}`,
      ...view.problems, ...(run && view.policyHash !== run.policyHash ? [`Run ${run.id} decides by the workflow it started with: ${run.graph.label}, policy ${run.policyHash.slice(0, 12)}.`] : []),
      ...(run ? [`Run ${run.id} (${run.state}${run.abandonment ? `: ${run.abandonment.notes}` : ""}${run.landed ? `: on ${branchName(run.landed.ref)} at ${short(run.landed.tip)}${run.landed.rebased ? `, as a rebased copy ${short(run.landed.rebased.commit)} of ${short(run.landed.rebased.candidate)} onto ${short(run.landed.rebased.onto)}` : ""}` : ""}${run.archived ? `; archived: ${archivedText(run.archived)}, never delivered from here` : ""}), revision ${run.revision}, round ${run.round}, base ${run.candidate.base}, candidate ${run.candidate.head}. Branches: ${JSON.stringify(run.selections)}.${this.derivedText(run)}`, ...(run.rebases ?? []).map((r: Rebase) => `Re-base ${r.oldBase} → ${r.newBase}: ${r.notes} (by ${r.byAgentId}, ${r.at}).${r.approval ? ` ${r.approval.text[0]!.toUpperCase()}${r.approval.text.slice(1)}.` : ""}${r.evidence ? ` ${r.evidence.text[0]!.toUpperCase()}${r.evidence.text.slice(1)}.` : ""}`), ...this.pinText(run), ...run.steps.filter(s => s.state !== "inactive").map(s => `${s.nodeId}: ${s.state} [${nodeBinding(run.graph.nodes.find(n => n.id === s.nodeId)!)}-bound]${s.assignedTo ? ` (${s.assignedTo})` : ""}; ${this.holding(run, s)}${s.state === "done" ? this.named(run, s.nodeId) : this.needs(run, s.nodeId, s.state)}${this.closure(run, s)}${s.baselineFailures?.length ? `; fails as on base, not a pass: ${s.baselineFailures.join("; ")}` : ""}`)] : [talking() === 2 && !isLead ? "No run is open: your first mate starts one." : `Start a bounded wave: ${action("pipeline start --base BASE --candidate HEAD", "pipeline_run start {base, candidate: HEAD}")}`]),
      `${talking() === 2 ? `Tools: pipeline_status, pipeline_step (report, done, check)${isLead ? ", pipeline_run (start, branch, assign, reopen, abandon)" : ""}; the gate runs by itself before a push or a landing` : `Commands: ${inboxCommand("pipeline start|branch|abandon|assign|done|reopen|report|check|status|gate")}`}. No model is called; a gate allow is preflight, never a publication receipt.`].join("\n");
  }
  /** What a crew member's briefing leaves to the first mate: the pin too, unless this reader holds a step that adds commits. */
  private pinRole(run: PipelineRun | null, actorId: string): string {
    const reader = run?.state === "open" && !run.archived ? this.world().agents.find(a => a.id === actorId && a.teamId === run.teamId) : undefined;
    let holds = false;
    if (run && reader) try { this.pinHolder(reader, run); holds = true; } catch (err) { rethrowPending(err); }
    return holds ? `Once you have committed on top of the pinned candidate, move the pin yourself: ${crewRepin(run!.id)}. The plan, approvals, branches, re-bases and delivery are your first mate's.`
      : "The plan, approvals, branches, re-pins and delivery are your first mate's.";
  }
  /** Who last moved the pin on this base, for the briefing; empty when nobody did. */
  private pinText(run: PipelineRun): string[] {
    const last = run.pins?.at(-1);
    return last ? [`Pin moved ${short(last.from)} → ${short(last.to)}${last.commits ? ` (${last.commits} commit${last.commits === 1 ? "" : "s"} added)` : ""}: ${last.notes} (by ${this.whoIs(last.byAgentId).name}, ${last.byAgentId}, ${last.at}).`] : [];
  }
  /** Values the run's changed paths set (path rules with `set`) and why, for the briefing; empty when none. */
  private derivedText(run: PipelineRun): string {
    const { derived, kept } = derive(run.graph, run.selections, run.candidate.changedPaths);
    const matched = derived.filter(d => !d.unmatched), unmatched = derived.filter(d => d.unmatched);
    return (matched.length ? ` Set by the changed paths: ${matched.map(d => `${d.field}=${JSON.stringify(d.equals)} (${d.message})`).join("; ")}.` : "")
      + (unmatched.length ? ` Set by the changed paths (no rule matched): ${unmatched.map(d => `${d.field}=${JSON.stringify(d.equals)}`).join("; ")}.` : "")
      + (kept.length ? ` Selected over the changed paths, activating at least as many steps: ${kept.map(k => `${k.field}=${JSON.stringify(k.selected)} (the changed paths set ${JSON.stringify(k.derived)}: ${k.message})`).join("; ")}.` : "");
  }
  /** What a step that names its command still needs, for refusals and the briefing; empty for any other step. */
  /** A step's line in status: the evidence kinds it needs, then those it holds, so a report missing a kind reads as missing (a report
   *  whose screenshots never arrived once read as complete because the line listed only the kinds needed). */
  private holding(run: PipelineRun, step: PipelineStep): string {
    const needed = run.graph.nodes.find(n => n.id === step.nodeId)?.evidence;
    if (!needed?.length) return "branch/boundary";
    const held = [...new Set(step.evidence.map(e => e.kind))];
    const missing = step.state === "done" ? [] : needed.filter(kind => !held.includes(kind as PipelineEvidence["kind"]));
    return `needs ${needed.join(", ")}; holds ${held.length ? held.join(", ") : "nothing"}${missing.length ? ` (no ${missing.join(" or ")} yet)` : ""}`;
  }
  private needs(run: PipelineRun, nodeId: string, state: string): string {
    const node = run.graph.nodes.find(n => n.id === nodeId); const commands = node ? requiredCommands(node) : [];
    // A pin step has no crew, carry or command (graph validation): the pin is all it needs.
    if (node?.evidence?.includes("pin")) return state === "blocked" ? "" : `; done by the pin itself: ${this.refresh(run, repin(run.id))}`;
    const leadCloses = run.graph.closedBy === "lead"; const has = node?.by === "crew" && state !== "reported" ? this.crewHas(run, nodeId) : null;
    const crew = node?.by !== "crew" || state === "reported" ? ""
      : has ? `; crew work: ${has}: they ${leadCloses ? "report it" : "report and complete it"} ${state === "blocked" ? "once the steps before it are done" : "next"}${leadCloses ? ", and the first mate then completes it" : ""}`
      : `; crew work: the first mate does not build or repair it, so assign a crew member (${assignStep(run.id, nodeId)}) who ${leadCloses ? "reports it" : "reports and completes it"}`;
    const carried = run.steps.find(s => s.nodeId === nodeId)?.evidence.find(e => e.round === run.round && e.carriedFrom?.mode === "added-commits")?.carriedFrom;
    const added = carried?.added && state === "reported" ? `; reports carried from round ${carried.round} (only commits were added: ${short(carried.added.from)}..${short(carried.added.to)}, ${carried.added.commits}): complete it with ${action(`pipeline done ${run.id} ${nodeId} --notes "…"`, `pipeline_step done {run: ${run.id}, node: ${nodeId}, notes}`)}` : "";
    const step = run.steps.find(s => s.nodeId === nodeId);
    const delta = node?.carry === "delta-review" && step?.delta?.round === run.round && state !== "done" ? `; delta review: ${this.deltaAsk(run, nodeId, step.delta)}` : "";
    return crew + added + delta + (node && commands.length ? `; requires check evidence for ${quoted(commands)} with exit 0 at candidate ${short(run.candidate.head)}: run ${this.checkCommand(run, node)}` : "");
  }
  /** What a delta review asks of its reviewer: only the added range, with the report command. */
  private deltaAsk(run: PipelineRun, nodeId: string, delta: NonNullable<PipelineStep["delta"]>): string {
    return `review only ${short(delta.from)}..${short(delta.to)} (${delta.commits} added commit${delta.commits === 1 ? "" : "s"}: \`git log -p ${delta.from}..${delta.to}\`), on top of the review carried from round ${delta.fromRound}, and report it with ${reportStep(run.id, nodeId, `"delta ${short(delta.from)}..${short(delta.to)}"`)}`;
  }
  /** Who completed a step, or who reopened it and why while it is open again; for the briefing. */
  private closure(run: PipelineRun, step: PipelineStep): string {
    const who = (id: string) => `${this.whoIs(id).name} (${id}${id === run.leadId ? ", first mate" : ""})`;
    if (step.completedBy) return `; completed by ${who(step.completedBy)}`;
    return step.reopened ? `; reopened by ${who(step.reopened.byAgentId)} (completed by ${who(step.reopened.completedBy)} before): ${step.reopened.notes}` : "";
  }
  private named(run: PipelineRun, nodeId: string): string {
    const node = run.graph.nodes.find(n => n.id === nodeId); const commands = node ? requiredCommands(node) : [];
    return `${node?.by === "crew" ? "; crew work" : ""}${commands.length ? `; required command${commands.length > 1 ? "s" : ""}: ${quoted(commands)}` : ""}`;
  }
  private atomic<T>(fn: () => T): T {
    return atomic(this.db, fn, { onCommit: this.announce });
  }
  /** One announcement per transaction, however many of this store's calls nest in it. */
  private readonly announce = () => {
    this.changed();
  };
}

const EVIDENCE_TYPES = [".md", ".txt", ".log", ".json", ".png", ".jpg", ".jpeg", ".webp", ".pdf"];
const EVIDENCE_MB = 20;
/**
 * Why a file is not taken as evidence, or null when it is. Nothing hidden is, by the file's real path, but for one place:
 * the notes folder of the run's own team, which lies under the office's hidden data folder and is all a lead in the
 * office can write in. There a .md file counts, by the rule a lead writes it by (`noteRefused`).
 */
function evidenceRefused(original: string, file: string, s: Stats, notes: string | null): string | null {
  if (s.isSymbolicLink()) return "it is a link; attach the file itself";
  if (!s.isFile()) return "it is not a regular file";
  if (s.size > EVIDENCE_MB * 1024 * 1024) return `it is larger than ${EVIDENCE_MB} MB`;
  if (!EVIDENCE_TYPES.includes(extname(file).toLowerCase())) return `its type is not one of ${EVIDENCE_TYPES.join(" ")}`;
  const hidden = file.split(/[\\/]/).find(part => part.startsWith("."));
  if (!hidden) return null;
  const why = notes ? noteRefused(notes, original) : "this team has none";
  return why && `it lies under ${hidden}, and of hidden folders only the team's own notes folder counts${notes ? `, ${notes}` : ""} (${why})`;
}
/** An evidence path that does not exist or cannot be read, refused with its name (422) rather than reaching the caller as an internal error. */
function unreadableEvidence(path: string, err: unknown): InboxError {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return new InboxError(422, `evidence file ${path} does not exist`, "pipeline_evidence_missing");
  return new InboxError(422, `evidence file ${path} cannot be read${typeof code === "string" ? ` (${code})` : ""}`, "pipeline_evidence_unreadable");
}
