import { nodeBinding, requiredCommands } from "../../shared/pipeline.ts";
import type { PipelineCarriedFrom, PipelineDefinition, PipelineEdge, PipelineEvidenceKind, PipelineGraph, PipelineLayout, PipelineNode, PipelineRun, PipelineStep } from "../../shared/pipeline.ts";

export function ports(graph: PipelineGraph, node: PipelineNode): string[] {
  if (node.kind !== "condition") return [];
  const field = graph.fields.find((f) => f.id === node.field);
  return field?.type === "boolean" ? ["true", "false"] : field?.options ?? [];
}

/** Advisory only. The office validates reachability, branch bypass and evidence authoritatively. */
export function graphWarnings(graph: PipelineGraph): string[] {
  const warnings: string[] = [];
  const ids = new Set(graph.nodes.map((n) => n.id));
  if (ids.size !== graph.nodes.length) warnings.push("Step ids must be unique.");
  if (!ids.has(graph.entry)) warnings.push("Choose an entry step that exists in the graph.");
  const incoming = new Map([...ids].map((id) => [id, 0]));
  const outgoing = new Map([...ids].map((id) => [id, [] as string[]]));
  for (const edge of graph.edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      warnings.push(`Dangling connection ${edge.id}: a step is missing.`);
      continue;
    }
    const source = graph.nodes.find((n) => n.id === edge.from)!;
    if (source.kind === "condition" && !ports(graph, source).includes(edge.port ?? "")) warnings.push(`Connection ${edge.id} needs a valid branch on ${source.label}.`);
    incoming.set(edge.to, incoming.get(edge.to)! + 1);
    outgoing.get(edge.from)!.push(edge.to);
  }
  const queue = [...ids].filter((id) => incoming.get(id) === 0);
  let visited = 0;
  for (let index = 0; index < queue.length; index++) {
    visited++;
    for (const target of outgoing.get(queue[index]!)!) {
      incoming.set(target, incoming.get(target)! - 1);
      if (!incoming.get(target)) queue.push(target);
    }
  }
  if (visited !== ids.size) warnings.push("Cycle detected. Repairs need new evidence, not a connection back to an earlier step.");
  for (const node of graph.nodes) if (node.kind === "condition" && !ports(graph, node).length) warnings.push(`${node.label} needs a declared condition field and branches.`);
  return warnings;
}

export function connect(graph: PipelineGraph, from: string, to: string, port?: string): PipelineGraph {
  if (graph.edges.some((e) => e.from === from && e.to === to && e.port === port)) return graph;
  const edge: PipelineEdge = { id: `e-${crypto.randomUUID()}`, from, to, ...(port ? { port } : {}) };
  return { ...graph, edges: [...graph.edges, edge] };
}

/** Conditions and deterministic guards can all read a field. */
function readsField(graph: PipelineGraph, field: string): boolean {
  return graph.nodes.some((node) => node.field === field)
    || graph.edges.some((edge) => edge.when?.field === field)
    || (graph.pathRules ?? []).some((rule) => rule.when?.field === field || rule.require?.field === field);
}

/** Remove incident edges/positions and only the deleted condition's unused field.
 * Other declared fields are untouched: the office owns policy validation. */
export function removeNode(graph: PipelineGraph, id: string): PipelineGraph {
  const deleted = graph.nodes.find((node) => node.id === id);
  const next = { ...graph, nodes: graph.nodes.filter((n) => n.id !== id), edges: graph.edges.filter((e) => e.from !== id && e.to !== id), entry: graph.entry === id ? "" : graph.entry,
    ...(graph.positions ? { positions: Object.fromEntries(Object.entries(graph.positions).filter(([key]) => key !== id)) } : {}) };
  if (deleted?.kind === "condition" && deleted.field && !readsField(next, deleted.field)) {
    next.fields = next.fields.filter((field) => field.id !== deleted.field);
  }
  return next;
}

export function positionsFor(graph: PipelineGraph, layout: PipelineLayout): PipelineLayout {
  return Object.fromEntries(graph.nodes.map((n, i) => [n.id, layout[n.id] ?? graph.positions?.[n.id] ?? { x: (i % 3) * 280, y: Math.floor(i / 3) * 180 }]));
}

/** A closed run's unfinished steps are not waiting for anyone: they say why they never will. */
export function stepState(step?: PipelineStep, run?: Pick<PipelineRun, "state" | "archived">): "waiting" | "done" | "stale" | "skipped" | "abandoned" | "archived" {
  if (step?.state === "inactive") return "skipped";
  if (step?.state === "done") return "done";
  if (run?.state === "abandoned") return "abandoned";
  if (run?.archived && run.state !== "delivered") return "archived";
  return step?.state === "stale" ? "stale" : "waiting";
}

/** Who may complete a run's steps, as the run ledger says it (graph `closedBy`; the founder's decision, 2026-12-16). */
export function closingRule(graph: Pick<PipelineRun["graph"], "closedBy">): string {
  return graph.closedBy === "lead" ? "This workflow keeps completing steps to the current first mate."
    : "A crew member completes the step assigned to it; the first mate completes the plan and approvals, may complete or reopen any step, and alone delivers.";
}
/** Who completed a step, or who reopened it and why while it is open again; null when neither applies. */
export function closureText(step: PipelineStep | undefined, run: Pick<PipelineRun, "leadId">): string | null {
  const who = (id: string) => `${id}${id === run.leadId ? " (first mate)" : ""}`;
  if (step?.completedBy) return `Completed by ${who(step.completedBy)}`;
  if (step?.reopened) return `Reopened by ${who(step.reopened.byAgentId)}: ${step.reopened.notes} (completed by ${who(step.reopened.completedBy)} before; its crew closes it again only with new evidence)`;
  return null;
}

/** Links are evidence, never executable protocols or arbitrary local paths. */
export function safeEvidenceUrl(value?: string): string | null {
  if (!value) return null;
  if (/^\/(?!\/)/.test(value) && !/[\\\u0000-\u0020]/.test(value)) return value;
  try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) ? url.href : null; } catch { return null; }
}

export function runSummary(run: PipelineRun): string {
  const active = run.steps.filter((step) => step.state !== "inactive");
  const done = active.filter((step) => step.state === "done").length;
  const stale = active.filter((step) => step.state === "stale").length;
  return `${done}/${active.length} done${stale ? ` · ${stale} stale` : ""}`;
}

export const builtins: PipelineDefinition[] = [
  { id: "builtin:work", label: "Assigned work", description: "A bounded crew task; crew only by default", kind: "builtin", path: null, hash: null },
  { id: "builtin:check", label: "Run a check", description: "Command, exit status and log", kind: "builtin", path: null, hash: null },
  { id: "builtin:condition", label: "Condition", description: "First mate selects a labelled branch", kind: "builtin", path: null, hash: null },
  { id: "builtin:founder-approval", label: "Founder approves", description: "Acceptance at the matching revision", kind: "builtin", path: null, hash: null },
  { id: "builtin:handoff", label: "Hand off to a team", description: "First mate hands work to its receiver", kind: "builtin", path: null, hash: null },
  { id: "builtin:deliver", label: "Deliver to dev", description: "Land pinned candidate and publish dev", kind: "builtin", path: null, hash: null },
];

export function nodeFromDefinition(definition: PipelineDefinition, id: string): PipelineNode {
  const base = { id, label: definition.label, source: definition.id };
  switch (definition.id) {
    case "builtin:condition": return { ...base, kind: "condition", field: `branch-${id}` };
    case "builtin:founder-approval": return { ...base, kind: "approval", evidence: ["approval"] };
    case "builtin:handoff": return { ...base, kind: "delivery", delivery: "handoff" };
    case "builtin:deliver": return { ...base, kind: "delivery", delivery: "dev" };
    case "builtin:review": return { ...base, kind: "delivery", delivery: "review" };
    // The first mate only delegates, so a new build/repair step starts as crew work; the inspector can widen it.
    case "builtin:work": return { ...base, kind: "step", evidence: ["report"], by: "crew" };
    default: return { ...base, kind: "step", evidence: [definition.id === "builtin:check" ? "check" : "report"] };
  }
}

/** The required-command input: one command per line. One line is saved as a string, several as a list, none as no field. */
export function commandText(node: Pick<PipelineNode, "command">): string { return requiredCommands(node).join("\n"); }
export function commandFromText(text: string): PipelineNode["command"] {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.length > 1 ? [...new Set(lines)] : lines[0];
}

/** The team view and the palette both report e.g. a missing checkout; show each problem once. */
export const mergeProblems = (...lists: (readonly string[] | undefined)[]): string[] => [...new Set(lists.flatMap((list) => list ?? []))];

/** How a carried record reads in the run ledger: by the declaration that carried it (`carriedFrom.mode`). */
export function carriedText(c: PipelineCarriedFrom): { label: string; title: string } {
  const range = c.added ? `${c.added.from.slice(0, 10)}..${c.added.to.slice(0, 10)}` : "";
  const commits = (n: number) => `${n} commit${n === 1 ? "" : "s"}`;
  const original = `Original record ${c.evidenceId}.`;
  if (c.mode === "added-commits" && c.added) return c.added.commits
    ? { label: `commits added ${range}`, title: `Carried by the office over a re-pin that only added ${commits(c.added.commits)} (${range}); the earlier commits are unchanged. Its assignee or the first mate completes the step again. ${original}` }
    : { label: "same commits, rebased", title: `Carried by the office over a re-base of the same commits; no commit was added. ${original}` };
  if (c.mode === "delta-review" && c.added) return c.added.commits
    ? { label: `delta review ${range}`, title: `The review carried by the office over added commits; only ${range} (${commits(c.added.commits)}) still needs review, with a delta report filed this round. ${original}` }
    : { label: "same commits, rebased", title: `The review carried by the office over a re-base of the same commits; nothing is left to review. ${original}` };
  return { label: "same change", title: `Carried by the office over a re-base: the change is identical (patch ${c.patch.slice(0, 12)}). ${original}` };
}

/** The carry declarations a node may make (graph validation's rule): a step whose evidence is reports alone; the cheap-round modes only candidate-bound. */
export function carryChoices(node: PipelineNode): NonNullable<PipelineNode["carry"]>[] {
  if (node.kind !== "step" || !node.evidence?.length || node.evidence.some((k) => k !== "report") || node.command !== undefined) return [];
  return nodeBinding(node) === "run" ? ["same-patch"] : ["same-patch", "added-commits", "delta-review"];
}

/**
 * The node after ticking or clearing one evidence kind. "pin" stands alone (the office writes it when the candidate is
 * pinned): ticking it clears every other kind, the crew rule, carry, command and run binding; ticking another kind drops it.
 * A carry the new evidence no longer allows is cleared, as is the command once check goes.
 */
export function withEvidence(node: PipelineNode, kind: PipelineEvidenceKind, checked: boolean): PipelineNode {
  if (checked && kind === "pin") return { ...node, evidence: ["pin"], by: undefined, carry: undefined, command: undefined, binding: undefined };
  const evidence = checked ? [...(node.evidence ?? []).filter((k) => k !== "pin" && k !== kind), kind] : (node.evidence ?? []).filter((k) => k !== kind);
  const next: PipelineNode = { ...node, evidence, ...(kind === "check" && !checked ? { command: undefined } : {}) };
  return next.carry !== undefined && !carryChoices(next).includes(next.carry) ? { ...next, carry: undefined } : next;
}
