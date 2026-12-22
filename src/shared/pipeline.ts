// Vendor-neutral pipeline contract. The UI talks only to the office; repo paths are
// provenance labels, not instructions to branch on a harness or execute project code.
import type { SessionInput } from "./types.ts";

// Kept here so adapter and editor share one optional, vendor-neutral graph contract.
declare module "./types.ts" {
  interface ProjectAdapter { pipeline?: PipelineGraph | null }
}

export type PipelineValue = string | boolean;
export interface PipelineField {
  id: string;
  label: string;
  type: "enum" | "boolean";
  /** Required for enum fields, absent for boolean fields. */
  options?: string[];
}
export interface PipelineMatch { field: string; equals: PipelineValue }
export interface PipelineSet extends PipelineMatch { otherwise?: PipelineValue }
export interface PipelinePosition { x: number; y: number }
export type PipelineLayout = Record<string, PipelinePosition>;
/**
 * `pin` is written by the office, never by an agent: the record of the call (`start`, or `branch` with a candidate or
 * base) that pinned the run's current candidate. A step whose evidence is `["pin"]` is done by that call alone.
 */
export type PipelineEvidenceKind = "report" | "check" | "artifact" | "review" | "approval" | "pin";
export interface PipelineNode {
  id: string;
  label: string;
  kind: "step" | "condition" | "approval" | "delivery";
  /** Palette id, e.g. agent:.claude/agents/architecture-reviewer.md or builtin:check. */
  source?: string;
  /** Condition nodes select this declared field; outgoing ports are its values. */
  field?: string;
  /**
   * All named evidence kinds are required, not an any-of choice. `["pin"]` (alone, on a candidate-bound step without
   * `by`, `carry` or `command`): the step is done by the call that pins the candidate, for exactly that candidate.
   */
  evidence?: PipelineEvidenceKind[];
  /** Default candidate; conditions are intrinsically run-bound. Planning reports may opt in. */
  binding?: "run" | "candidate";
  /** Delivery boundary; only delivery nodes may set this. */
  delivery?: "handoff" | "review" | "dev";
  /** Human guidance only: the service NEVER runs this command. */
  instructions?: string;
  /**
   * Required command(s) of a node that needs `check` evidence. When set, the step completes only with
   * check evidence for exactly each named command (trimmed), exit code 0, recorded against the run's
   * current candidate by the agent-side `inbox pipeline check`. The service never runs them. A list
   * means every command is required. Absent: any check evidence with a command and exit code counts.
   */
  command?: string | string[];
  /**
   * Who may produce this step's evidence. `"crew"`: an agent other than the team's first mate, who only
   * delegates (founder's rule). The first mate's own evidence is refused and never counts; it assigns the
   * step to a crew member, who reports, and the first mate completes it by endorsing that report.
   * Absent: anyone on the team, as before. Steps only.
   */
  by?: "crew";
  /**
   * `"same-patch"`: this step judges only the change itself (a code or design review of the diff), so its
   * counted reports carry to a re-based candidate whose patch is identical (`git patch-id --verbatim` of the
   * whole base..candidate diff, with the same paths, statuses and modes). Only a step whose evidence is reports
   * alone may set it: checks, artifacts (captures, builds), cross-team reviews and approvals depend on the
   * merged tree or have their own rule. Absent: nothing carries, as before. Steps only.
   *
   * `"added-commits"`: on a re-pin or re-base to a new round where the old commits are unchanged and commits were only
   * added (`addedCommits`: each commit of old base..old head has the same patch identity as the commit at its place at the
   * start of new base..new head; the base may have moved), the step's counted reports carry to the new round as reported:
   * the first mate completes it again with `done`, and nothing is re-filed. Allowed where same-patch is (reports only).
   *
   * `"delta-review"`: a review step. In the same added-commits case its counted reports carry, and the step asks only for
   * a review of the added commits (`PipelineStep.delta`); `done` needs the carried report plus a report filed in the new
   * round. When no commit was added the step stays as its carried reports left it. Allowed where same-patch is.
   */
  carry?: "same-patch" | "added-commits" | "delta-review";
}
/** The commands a node requires, trimmed; empty when the node does not name one. */
export function requiredCommands(node: Pick<PipelineNode, "command">): string[] {
  return (Array.isArray(node.command) ? node.command : node.command === undefined ? [] : [node.command]).map(c => c.trim()).filter(Boolean);
}
/** How much of a check's output the CLI records and the service accepts: the end, where failures are. */
export const CHECK_OUTPUT_TAIL_MAX = 4000;
/** Names, prose and generic report/work sources do not identify planning unambiguously. */
export function nodeBinding(node: PipelineNode): "run" | "candidate" {
  return node.binding ?? (node.kind === "condition" ? "run" : "candidate");
}
export interface PipelineEdge {
  id: string;
  from: string;
  to: string;
  /** A condition's named output: enum option, or "true" / "false". */
  port?: string;
  /** Additional deterministic guard. No arbitrary scripts or model inference. */
  when?: PipelineMatch;
}
export interface PipelinePathRule {
  when?: PipelineMatch;
  /** Repository-relative prefixes; "file.ext" matches that exact file too. */
  prefixes: string[];
  /** If any changed path matches, this field must have this value. */
  require?: PipelineMatch;
  /**
   * If any changed path matches (minus `except`), this field takes this value, derived from the diff: the step it
   * activates is active without a selection. A lead's conflicting explicit selection is refused with `message`.
   * A rule that sets a field neither requires one nor bounds the paths.
   * `otherwise` (opt-in): when no `set` rule for the field has fired by this rule (this one included), the field takes
   * this value here, exactly as if a rule had set it ("Set by the changed paths (no rule matched)"). Allowed only on the
   * field's last `set` rule, once per field, and only for a field no `require`/`only` rule names (in `require` or `when`).
   */
  set?: PipelineSet;
  /** If true, ALL changed paths must match these prefixes when the rule applies. */
  only?: boolean;
  /**
   * Globs (`*`, `**`, `?`; matched against the repo-relative path) for paths this rule ignores, for both `require`
   * and `only`: e.g. co-located tests. A path matching any pattern neither triggers the rule nor breaks `only`.
   */
  except?: string[];
  message: string;
}
export interface PipelineGraph {
  version: 1;
  id: string;
  label: string;
  /** Each field must be read by a condition or guard in newly saved graphs. */
  fields: PipelineField[];
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  /** Every node must be reachable from this start, and reach a delivery. */
  entry: string;
  pathRules?: PipelinePathRule[];
  /**
   * Who may complete (`done`) a step. Omitted or `assignee` (the founder's decision, 2026-12-16): the crew member a step
   * is assigned to closes it with its evidence, except the plan (a run-bound step) and approvals, which stay the first
   * mate's; the first mate may complete or reopen any step. `lead`: only the first mate completes steps (the rule before).
   */
  closedBy?: "assignee" | "lead";
  /** Optional repo-default positions. Team layout remains a separate revision. */
  positions?: PipelineLayout;
}
/** Every modeled reader counts: branch conditions, edge guards and path-rule guards/requirements. */
export function referencedFieldIds(graph: Pick<PipelineGraph, "nodes" | "edges" | "pathRules">): Set<string> {
  const referenced = new Set(graph.nodes.filter(n => n.kind === "condition" && n.field).map(n => n.field!));
  for (const edge of graph.edges) if (edge.when) referenced.add(edge.when.field);
  for (const rule of graph.pathRules ?? []) {
    if (rule.when) referenced.add(rule.when.field);
    if (rule.require) referenced.add(rule.require.field);
  }
  return referenced;
}

/** Pure shared policy check; only fields nothing reads are orphaned. */
export function orphanFieldProblems(graph: Pick<PipelineGraph, "fields" | "nodes" | "edges" | "pathRules">): Array<{ path: string; message: string }> {
  const referenced = referencedFieldIds(graph);
  return graph.fields.flatMap((field, index) => referenced.has(field.id) ? [] : [{
    path: `fields.${index}.id`, message: `field ${field.id} (${field.label}) is not referenced by any condition or guard; remove it or reference it in the graph`,
  }]);
}

export interface PipelineDefinition {
  id: string;
  label: string;
  description: string;
  kind: "agent" | "skill" | "command" | "builtin";
  path: string | null;
  /** Content hash; null for built-ins. */
  hash: string | null;
}
/** GET /api/world/teams/:teamId/pipeline/palette */
export interface PipelinePalette {
  teamId: string;
  repoRoot: string | null;
  entries: PipelineDefinition[];
  problems: string[];
}
/** GET /api/world/teams/:teamId/pipeline. Also returned by both editor PUTs. */
export interface PipelineTeamView {
  teamId: string;
  repoRoot: string | null;
  source: "repo" | "team" | "none";
  graph: PipelineGraph | null;
  /** Optimistic lock for override / binding edits; NOT the layout revision. */
  revision: number;
  layoutRevision: number;
  /** Effective behavioral hash; dragging does not change it or invalidate a run. */
  policyHash: string | null;
  layout: PipelineLayout;
  problems: string[];
  /** Once adopted, removal/broken config fails closed until explicitly reset by the founder. */
  protected: boolean;
  runs: PipelineRun[];
}
/** PUT /api/world/teams/:teamId/pipeline. Null resets to repo inheritance. */
export interface PipelineOverrideInput {
  expectedRevision: number;
  graph: PipelineGraph | null;
  /** Optional explicit binding for an ambiguous standing team; canonicalized by the service. */
  repoRoot?: string;
}
/** PUT /api/world/teams/:teamId/pipeline/layout. Positions never freeze inheritance. */
export interface PipelineLayoutInput { expectedRevision: number; positions: PipelineLayout }

export interface PipelineCandidate {
  checkout: string;
  repoRoot: string;
  base: string;
  head: string;
  tree: string;
  /** Intended changed paths, final blob ids/modes and deletions; independent of commit metadata. */
  fingerprint: string;
  /** Missing on legacy whole-tree snapshots; those are kept valid until an explicit re-base. */
  fingerprintVersion?: 2;
  changedPaths: string[];
  /** Previously reviewed paths kept in the bytes contract after a published base absorbs them. */
  fingerprintPaths?: string[];
}
export interface PipelineEvidenceInput {
  kind: PipelineEvidenceKind;
  summary: string;
  /** Explicit regular file, copied/hash-bound by the service; never a dot/private file. */
  path?: string;
  url?: string;
  /** Existing receiving-team verdict, bound to its exact round. */
  review?: { workId: string; round: number };
  /** Existing founder accept at exactly this item revision and run candidate. */
  approval?: { itemId: string; revision: number };
  /** Check evidence must include the command and exit status. */
  command?: string;
  exitCode?: number;
  /** Recorded by `inbox pipeline check`: how long the command ran, and the end of its combined output (at most CHECK_OUTPUT_TAIL_MAX characters). */
  durationMs?: number;
  outputTail?: string;
  /** Recorded by `inbox pipeline check`: the commit the command ran at. A node that names its command counts only evidence recorded at the run's current candidate. */
  candidate?: string;
  /**
   * A check run on the run's base, not the candidate. It records how the base behaves, so a
   * candidate check that fails the same way (same command, same exit code) can count as
   * "fails as on base". It never satisfies a required check by itself.
   */
  onBase?: boolean;
}
export interface PipelineEvidence extends PipelineEvidenceInput {
  id: string;
  byAgentId: string;
  /** Candidate bytes hash, or a run/scope identity token for run-bound evidence. */
  fingerprint: string;
  binding?: "run" | "candidate";
  round: number;
  createdAt: string;
  sha256?: string;
  /** Browser-safe URL for the copied, hash-bound evidence; never link storedPath. */
  fileUrl?: string;
  /** Stored attachment path outside worktrees; the original path is not read again. */
  storedPath?: string;
  /** For an onBase check: the base commit it was recorded against. */
  ranOn?: string;
  /**
   * Written by the office, never by an agent: this record is a copy, carried over a re-base because the change
   * is identical. It names the candidate, base, round and evidence record it came from and the patch identity.
   */
  carriedFrom?: PipelineCarriedFrom;
}
export interface PipelineCarriedFrom {
  head: string; base: string; patch: string; evidenceId: string; round?: number;
  /** Which declaration carried it; absent for `same-patch`. */
  mode?: "added-commits" | "delta-review";
  /** For a carry over added commits: the commits added on top of what was reported, `from..to` in the new range (for a delta review, what it still owes). */
  added?: { from: string; to: string; commits: number };
}
/** What a re-base carried over, or asked again, for the run's approvals or its `carry: "same-patch"` steps. */
export interface PipelineRebaseCarry {
  carried: boolean;
  from: string;
  onto: string;
  /** The round the carried evidence was recorded in. */
  fromRound?: number;
  text: string;
}
/**
 * A run's candidate as a landing tool rebased it and the office found it to be the same change: `commit`, made by
 * rebasing `candidate` onto `onto`, has the patch identity `candidate` has over the run's base. `checked`: the check the
 * landing tool said it ran on `commit` (such as `npm run typecheck`), when it named one.
 */
export interface PipelineRebasedCopy { candidate: string; commit: string; onto: string; checked?: string }
export interface PipelineRebase {
  oldBase: string; newBase: string; notes: string; byAgentId: string; at: string;
  /** Set on the entry that records a delivery as a rebased copy: no re-base of the run, which stays at its round. */
  delivered?: PipelineRebasedCopy & { ref: string;
    /** The checks the run's steps counted, each run on the pinned candidate, not on `commit` (which only `checked` saw). */
    stepChecks: string[] };
  approval?: PipelineRebaseCarry & { items: { itemId: string; revision: number }[] };
  evidence?: PipelineRebaseCarry & { steps: { nodeId: string; evidenceIds: { from: string; to: string }[]; done: boolean }[] };
}
/**
 * One move of the run's pin on the same base (`pipeline branch RUN --candidate …`; a re-base is in `rebases`): who, from
 * and to which commit, the round it left the run in, and why.
 */
export interface PipelinePinMove {
  from: string; to: string; round: number; byAgentId: string; notes: string; at: string;
  /** Set when a crew member moved it, which only ever adds commits on top: how many. */
  commits?: number;
}
export interface PipelineStep {
  nodeId: string;
  state: "inactive" | "blocked" | "ready" | "reported" | "done" | "stale";
  assignedTo: string | null;
  /**
   * The harness session the assignee ran when assigned, as a sessionKey (a hash, never the session id).
   * A resumed session under a new agent id reports the step only when its live session has exactly this key.
   */
  assignedSession?: string | null;
  /** Who completed the step: the first mate, the crew member it is assigned to, or the office for a pin step. */
  completedBy: string | null;
  /**
   * The first mate's latest reopening of this step (`pipeline reopen`): who, when, why, and the evidence it held then.
   * While the step is open again, a crew member's `done` must bring evidence filed after it; the first mate's need not.
   */
  reopened?: { byAgentId: string; at: string; notes: string; completedBy: string; evidenceIds: string[] };
  evidence: PipelineEvidence[];
  notes: string;
  /** Why current evidence does not count, from the same evaluator the delivery gate uses. */
  problems?: string[];
  /** Counted checks that fail exactly as recorded on the base; shown as "fails as on base", never as a pass. */
  baselineFailures?: string[];
  /**
   * A delta review owed in `round` (`carry: "delta-review"`): the review carried from `fromRound` covers the candidate up
   * to `from`, and only `from..to` (`commits` added commits) is asked for. Ignored in any other round.
   */
  delta?: { from: string; to: string; commits: number; round: number; fromRound: number };
}
export interface PipelineRun {
  id: string;
  teamId: string;
  /** The current first mate, resolved afresh (a takeover inherits the run). */
  leadId: string | null;
  graph: PipelineGraph;
  policyHash: string;
  definitionHashes: Record<string, string | null>;
  revision: number;
  round: number;
  /** Monotonic selection-scope revision prevents old plans reviving after toggling back. */
  scopeRevision?: number;
  candidate: PipelineCandidate;
  selections: Record<string, PipelineValue>;
  rationale: string;
  steps: PipelineStep[];
  state: "open" | "delivered" | "abandoned";
  /** A dev run's delivery, observed rather than claimed: its exact candidate was on this published
   * branch ref (`refs/remotes/origin/dev`, or the local branch in a repository with no remotes) at `tip`,
   * or, with `rebased`, the copy a landing tool made of it by rebasing it, the same change, was. */
  landed?: { ref: string; tip: string; at: string; rebased?: PipelineRebasedCopy };
  /** Terminal closure, without deleting the candidate, graph or evidence. */
  abandonment?: { notes: string; byAgentId: string; at: string };
  /** Append-only re-base history, retained with evidence even after closure. */
  rebases?: PipelineRebase[];
  /** Append-only history of the pin's moves on one base, recorded from the version that let crew move it. */
  pins?: PipelinePinMove[];
  /** What this run put in front of the founder, and work it handed over, at which round and
   * selection scope. An approval or review verdict authorizes only that run, round, scope and
   * intended bytes. Runs recorded before this field rely on the binding's run and bytes alone. */
  provenance?: PipelineProvenance[];
  /** Its team is gone: finished/disbanded, merged into another, or its checkout went missing.
   * The run is kept as recorded and readable, but never edited, presented or delivered. */
  archived?: PipelineArchive;
  workId: string | null;
  workRound: number | null;
  createdAt: string;
  updatedAt: string;
}
export interface PipelineArchive {
  reason: "deleted" | "merged" | "missing";
  /** The team's name when it went, since its record is gone. */
  teamName: string;
  mergedInto?: { teamId: string; teamName: string };
  at: string;
}
export interface PipelineProvenance {
  kind: "approval" | "review";
  /** Item id for an approval, work id for a review. */
  id: string;
  /** Item revision for an approval, work round for a review. */
  revision: number;
  round: number;
  scopeRevision: number;
  fingerprint: string;
}
/** Why a run is archived, for the briefing, gate refusals and Runs alike. */
export function archivedText(archive: PipelineArchive): string {
  return archive.reason === "merged" ? `${archive.teamName} was merged into ${archive.mergedInto?.teamName ?? "another team"}`
    : archive.reason === "deleted" ? `${archive.teamName} was finished or disbanded` : `${archive.teamName} is gone (its checkout went missing)`;
}
export interface PipelineGateInput {
  runId: string;
  delivery: "handoff" | "review" | "dev";
  /** Repo-local hooks use these for protected Git delivery (release is not a v1 boundary). */
  operation?: "push" | "pr" | "merge" | "land" | "publish";
  repo?: string;
  ref?: string;
  /** Exact run round and immutable commit expected by the caller. */
  round: number;
  candidate: string;
  workId?: string;
  workRound?: number;
  /** An internal cross-team prerequisite handoff, not a final delivery. */
  nodeId?: string;
}
export interface PipelineGateResult {
  allowed: boolean;
  runId: string;
  round: number;
  candidate: string;
  reasons: string[];
  /** Required steps that count only because a check fails as on base; present even when allowed. */
  baselineFailures?: string[];
}
export interface PipelineStartInput {
  clientId: string;
  checkout?: string;
  base?: string;
  candidate?: string;
  /** A new review run may be bound to the receiving team's work round. */
  workId?: string;
  workRound?: number;
}
export interface PipelineBranchInput {
  runId: string;
  clientId: string;
  /** Required for ordinary branch edits; optional for replay-safe re-base commands. */
  expectedRevision?: number;
  /** Already published integration commit, ancestral to the checked-out candidate. */
  base?: string;
  selections: Record<string, PipelineValue>;
  rationale: string;
  /** Explicitly refresh intended bytes after implementation; old completions become stale. */
  candidate?: string;
}
/**
 * What a landing tool tells the office about a run's candidate it was asked to land (`POST /api/agent/pipeline/land`,
 * `inbox pipeline land`): it landed a copy rebased onto `onto` (`rebased`), or it deferred, for `reason` (its class).
 * A report authorizes nothing: the office records a rebased copy only once it has found it the same change itself.
 */
export type PipelineLandReportInput = { runId: string; candidate: string } & ({ outcome: "rebased"; rebased: string; onto: string; checked?: string } | { outcome: "deferred"; reason: string });
export interface PipelineAbandonInput {
  runId: string; clientId: string; notes: string;
}
export interface PipelineAssignInput {
  runId: string; clientId: string; expectedRevision: number; nodeId: string; agentId: string;
}
export interface PipelineReportInput {
  runId: string; clientId: string; expectedRevision: number; nodeId: string;
  evidence: PipelineEvidenceInput[]; notes: string;
}
/** POST /api/agent/pipeline/reopen: the first mate undoes a step's completion; its evidence stays, as history. */
export interface PipelineReopenInput {
  runId: string; clientId: string; expectedRevision: number; nodeId: string; notes: string;
}
export interface PipelineDoneInput extends PipelineReportInput {
  /** Existing crew reports to endorse; supplied evidence is added atomically. */
  evidenceIds?: string[];
}
/**
 * POST /api/agent/pipeline/start: the run. A start for the same team, checkout, base, candidate head and work
 * round as an open, unarchived run returns that run with `note` (never stored) instead of a second run.
 */
export type PipelineStartResult = PipelineRun & { note?: string };
/** POST /api/agent/pipeline/:start|branch|abandon|assign|done|report|status|gate */
export type PipelineAgentRequest<T> = T & { session: SessionInput };
export interface PipelineStatusInput { runId?: string }
export interface PipelineStatus {
  team: PipelineTeamView; run: PipelineRun | null; text: string;
  /**
   * For a crew member, while the run's checkout is not as it was pinned: how THEY get the pin moved (the command, when it
   * is theirs to move, else whom to ask and for which commit). Absent for the first mate, who re-pins as always.
   */
  repin?: string;
}

/** One gate refusal reason, as a stable code; `node` names the step it concerns, if any. */
export interface PipelineGateReason { code: string; node?: string }
/**
 * Read-only delivery telemetry. Kinds: `gate` (every pipeline gate result, refusals included),
 * `integration` (re-base, candidate re-pin, scope re-branch) and `publication` (a dev push/land/publish
 * allowed but not yet observed on the published branch, and how that resolved), and externally reported
 * capture `lease` and `attempt` events. Never authorizes anything.
 */
export interface PipelineTelemetryEvent {
  id: number;
  at: string;
  kind: "gate" | "integration" | "publication" | "lease" | "attempt" | "assignee";
  runId: string | null;
  teamId: string | null;
  detail: Record<string, unknown>;
}
/** How long one founder approval item bound to a run waited for the founder's Accept or Needs changes. */
export interface PipelineDecisionWait {
  runId: string;
  itemId: string;
  revision: number;
  type: string;
  blocking: boolean;
  /** The step whose evidence endorses this approval, or null while none does. */
  stepId: string | null;
  waitingSince: string;
  answeredAt: string | null;
  action: "accept" | "request_changes" | null;
  automatic: boolean;
  /** answeredAt − waitingSince; null while still waiting. */
  waitMs: number | null;
}
export interface PipelineTelemetryQuery { runId?: string; teamId?: string; kind?: PipelineTelemetryEvent["kind"]; since?: string; limit?: number }
export interface PipelineTelemetryView {
  /**
   * When this office first recorded telemetry (the `pipeline.telemetry.started` marker), or null if not
   * yet written. Logged kinds before it are not measured, never zero; decision waits are derived from
   * history and hold before it too.
   */
  coverageStartedAt: string | null;
  /** The schema version the marker was written with. */
  coverageSchemaVersion: number | null;
  /** The detail fields' version this office writes now. */
  schemaVersion: number;
  events: PipelineTelemetryEvent[];
  decisionWaits: PipelineDecisionWait[];
  dropped: number;
}
/** An externally reported capture lease event (`inbox pipeline telemetry log --kind lease`). */
export interface PipelineLeaseReport { kind: "lease"; action: "grant" | "release" | "expire"; lease: string; holder: string; run?: string; resource?: string; at?: string }
/** An externally reported capture attempt event (`inbox pipeline telemetry log --kind attempt`). */
export interface PipelineAttemptReport { kind: "attempt"; attempt: string; lease?: string; run?: string; outcome: "started" | "succeeded" | "failed" | "abandoned"; reason?: string; at?: string }
export type PipelineTelemetryReport = PipelineLeaseReport | PipelineAttemptReport;
