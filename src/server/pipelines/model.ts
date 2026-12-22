// Pure pipeline validation and activation. Nothing here executes repository instructions.
import type { PipelineField, PipelineGraph, PipelineLayout, PipelineMatch, PipelineNode, PipelinePathRule, PipelineSet, PipelineValue } from "../../shared/pipeline.ts";
import { nodeBinding, orphanFieldProblems } from "../../shared/pipeline.ts";
import { InboxError } from "../errors.ts";
import { requestFingerprint } from "../fingerprint.ts";

const bad = (message: string): never => { throw new InboxError(422, `pipeline: ${message}`, "pipeline_invalid"); };
const obj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) bad("expected an object");
  return v as Record<string, unknown>;
};
const id = (v: unknown): string => typeof v === "string" && /^[a-zA-Z][\w.-]{0,79}$/.test(v) ? v : bad("ids must start with a letter and contain at most 80 letters, digits, dashes, dots or underscores");
const text = (v: unknown): string => typeof v === "string" && v.trim() && v.length <= 4000 ? v : bad("expected non-empty text (at most 4000 characters)");
const arr = (v: unknown): unknown[] => Array.isArray(v) && v.length <= 250 ? v : bad("expected a list (at most 250 entries)");
/** A required check command: one line of at most 500 characters. A list names every command the step needs. */
function commandField(value: unknown, evidence: string[]): string | string[] {
  const one = (v: unknown): string => {
    if (typeof v !== "string" || !v.trim() || v.length > 500 || /[\r\n\0]/.test(v)) bad("a required command is one non-empty line of at most 500 characters");
    return (v as string).trim();
  };
  if (!evidence.includes("check")) bad("a required command belongs to a step that needs check evidence");
  if (!Array.isArray(value)) return one(value);
  const commands = arr(value).map(one);
  if (!commands.length || commands.length > 8 || new Set(commands).size !== commands.length) bad("a required command list names 1–8 distinct commands");
  return commands;
}
/** An `except` glob: repo-relative, at most 200 characters; `*`, `**` and `?` are the only wildcards. */
function globPattern(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) return bad("path rule except patterns must be non-empty strings");
  if (v.length > 200 || v.startsWith("/") || v.split("/").includes("..") || v.includes("\\") || v.includes("\0")) bad("path rule except patterns must be repo-relative globs of at most 200 characters");
  return v;
}
const globCache = new Map<string, RegExp>();
// Match a repo-relative, forward-slash path against a glob. `*` and `?` stay inside one path segment; `**` crosses
// segments, and `**/` also matches zero directories (so **/*.test.ts covers a top-level test file). Every other
// character is literal, including [ ] { }, so framework route folders such as app/[locale]/ match as written.
export function globMatches(pattern: string, path: string): boolean {
  let re = globCache.get(pattern);
  if (!re) {
    let source = "";
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i]!;
      if (c === "*") {
        let j = i; while (pattern[j + 1] === "*") j++;
        if (j > i) { // two or more stars
          if (pattern[j + 1] === "/") { source += "(?:.*/)?"; j++; } else source += ".*";
        } else source += "[^/]*";
        i = j;
      } else if (c === "?") source += "[^/]";
      else source += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    re = new RegExp(`^${source}$`); globCache.set(pattern, re);
  }
  return re.test(path);
}
export function validateLayout(input: unknown): PipelineLayout {
  const out: PipelineLayout = {};
  for (const [key, value] of Object.entries(obj(input))) {
    id(key); const p = obj(value);
    if (typeof p.x !== "number" || typeof p.y !== "number" || !Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > 1e6 || Math.abs(p.y) > 1e6) bad("positions must be finite, bounded coordinates");
    out[key] = { x: p.x as number, y: p.y as number };
  }
  if (Object.keys(out).length > 250) bad("too many positions");
  return out;
}
export function validateGraph(input: unknown, options: { allowUnreferencedFields?: boolean } = {}): PipelineGraph {
  const g = obj(input);
  if (g.version !== 1) bad("version must be 1");
  const fields = arr(g.fields).map(v => {
    const f = obj(v); const type = f.type;
    if (type !== "enum" && type !== "boolean") bad("field type must be enum or boolean");
    const options = type === "enum" ? arr(f.options).map(text) : undefined;
    if (options && (options.length < 2 || new Set(options).size !== options.length)) bad("enum fields need at least two distinct options");
    return { id: id(f.id), label: text(f.label), type: type as "enum" | "boolean", ...(options ? { options } : {}) };
  });
  const fieldMap = new Map(fields.map(f => [f.id, f]));
  if (fieldMap.size !== fields.length) bad("duplicate field");
  const match = (v: unknown): PipelineMatch => {
    const m = obj(v); const field = id(m.field); const f = fieldMap.get(field);
    if (!f || (f.type === "boolean" ? typeof m.equals !== "boolean" : !f.options!.includes(m.equals as string))) bad(`invalid match for ${field}`);
    return { field, equals: m.equals as PipelineValue };
  };
  const nodes = arr(g.nodes).map(v => {
    const n = obj(v); const kind = n.kind;
    if (!["step", "condition", "approval", "delivery"].includes(kind as string)) bad("unknown node kind");
    const evidence = n.evidence === undefined ? [] : arr(n.evidence).map(e => {
      if (!["report", "check", "artifact", "review", "approval", "pin"].includes(e as string)) bad("unknown evidence kind");
      return e as "report" | "check" | "artifact" | "review" | "approval" | "pin";
    });
    if (new Set(evidence).size !== evidence.length) bad("duplicate evidence requirement");
    if (n.binding !== undefined && n.binding !== "run" && n.binding !== "candidate") bad("binding must be run or candidate");
    if (n.binding === "run" && (kind === "approval" || kind === "delivery" || evidence.some(e => ["check", "review", "approval"].includes(e)))) bad("checks, reviews, approvals and delivery must remain candidate-bound");
    if (n.by !== undefined && (n.by !== "crew" || kind !== "step")) bad('"by" is "crew" and belongs to a step');
    // A pin step is done by the office's own record of the call that pinned the candidate: nothing else may be asked of it.
    if (evidence.includes("pin") && (kind !== "step" || evidence.length !== 1 || n.binding === "run" || n.by !== undefined || n.carry !== undefined || n.command !== undefined))
      bad('"pin" evidence is written by the office when start or branch pins the candidate: it stands alone on a candidate-bound step without by, carry or command');
    // Only what cannot change when the base moves under an identical patch: a judgment of the diff, in reports.
    if (n.carry !== undefined && (!["same-patch", "added-commits", "delta-review"].includes(n.carry as string) || kind !== "step" || !evidence.length || evidence.some(e => e !== "report") || n.command !== undefined))
      bad('"carry" is "same-patch", "added-commits" or "delta-review" and belongs to a step whose evidence is reports only: checks, artifacts, reviews and approvals depend on the merged tree or have their own rule');
    // A run-bound step keeps its evidence over a re-pin already; a carry would copy what still counts.
    if (n.carry !== undefined && n.carry !== "same-patch" && n.binding === "run") bad(`"carry": "${n.carry}" belongs to a candidate-bound step: a run-bound step is kept over a re-pin within its scope`);
    if (kind === "condition" && !fieldMap.has(n.field as string)) bad("condition needs a declared field");
    if (kind === "delivery" ? !["handoff", "review", "dev"].includes(n.delivery as string) : n.delivery !== undefined) bad("only delivery nodes may name a delivery boundary");
    if ((kind === "step" || kind === "approval") && (typeof n.source !== "string" || !n.source.trim())) bad("step/approval needs a palette source");
    if (kind === "approval" && !evidence.includes("approval")) evidence.push("approval");
    if (kind === "step" && !evidence.length) bad("steps need at least one evidence requirement");
    return { id: id(n.id), label: text(n.label), kind: kind as "step" | "condition" | "approval" | "delivery", evidence,
      ...(n.binding !== undefined ? { binding: n.binding as "run" | "candidate" } : {}),
      ...(n.source !== undefined ? { source: text(n.source) } : {}), ...(n.field !== undefined ? { field: id(n.field) } : {}),
      ...(kind === "delivery" ? { delivery: n.delivery as "handoff" | "review" | "dev" } : {}), ...(n.instructions !== undefined ? { instructions: text(n.instructions) } : {}),
      ...(n.by !== undefined ? { by: "crew" as const } : {}),
      ...(n.carry !== undefined ? { carry: n.carry as "same-patch" | "added-commits" | "delta-review" } : {}),
      ...(n.command !== undefined ? { command: commandField(n.command, evidence) } : {}) };
  });
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  if (!nodes.length || nodeMap.size !== nodes.length) bad("missing or duplicate nodes");
  const edges = arr(g.edges).map(v => {
    const e = obj(v); const from = id(e.from); const to = id(e.to); const parent = nodeMap.get(from);
    if (!parent || !nodeMap.has(to) || from === to) bad("edge has missing endpoints or points to itself");
    if (parent!.kind === "delivery") bad("delivery must be a terminal node");
    if (parent!.kind === "condition") {
      const f = fieldMap.get(parent!.field!)!; const ports = f.type === "boolean" ? ["true", "false"] : f.options!;
      if (!ports.includes(e.port as string)) bad("condition edges need a valid port");
    } else if (e.port !== undefined) bad("ports belong only to conditions");
    return { id: id(e.id), from, to, ...(e.port !== undefined ? { port: String(e.port) } : {}), ...(e.when !== undefined ? { when: match(e.when) } : {}) };
  });
  if (new Set(edges.map(e => e.id)).size !== edges.length) bad("duplicate edge id");
  const entry = id(g.entry);
  if (!nodeMap.has(entry) || edges.some(e => e.to === entry)) bad("entry must be a root node");
  for (const n of nodes.filter(n => n.kind === "condition")) {
    const f = fieldMap.get(n.field!)!;
    for (const port of f.type === "boolean" ? ["true", "false"] : f.options!) if (!edges.some(e => e.from === n.id && e.port === port && !e.when)) bad(`condition ${n.id} has no unconditional ${port} branch`);
  }
  if (g.closedBy !== undefined && g.closedBy !== "assignee" && g.closedBy !== "lead") bad('"closedBy" is "assignee" (the crew member a step is assigned to completes it) or "lead" (only the first mate does)');
  const graph: PipelineGraph = { version: 1, id: id(g.id), label: text(g.label), fields, nodes, edges, entry,
    ...(g.closedBy !== undefined ? { closedBy: g.closedBy as "assignee" | "lead" } : {}),
    ...(g.positions !== undefined ? { positions: validateLayout(g.positions) } : {}) };
  if (graph.positions && Object.keys(graph.positions).some(k => !nodeMap.has(k))) bad("layout references a missing node");
  if (g.pathRules !== undefined) graph.pathRules = arr(g.pathRules).map(v => {
    const r = obj(v); const prefixes = arr(r.prefixes).map(text);
    if (!prefixes.length || prefixes.some(p => p.startsWith("/") || p.split("/").includes("..") || p.includes("\\") || p.includes("\0"))) bad("path prefixes must be repo-relative");
    if (r.only !== undefined && typeof r.only !== "boolean") bad("only must be boolean");
    if (!r.only && r.require === undefined && r.set === undefined) bad("path rule needs only, require or set");
    const set: PipelineSet | undefined = r.set === undefined ? undefined : match(r.set);
    const otherwise = r.set === undefined ? undefined : obj(r.set).otherwise;
    if (set && otherwise !== undefined) {
      const f = fieldMap.get(set.field)!;
      if (f.type === "boolean" ? typeof otherwise !== "boolean" : !f.options!.includes(otherwise as string)) bad(`invalid otherwise for ${set.field}`);
      set.otherwise = otherwise as PipelineValue;
    }
    if (set && (r.only || r.require !== undefined)) bad("a path rule that sets a field neither requires one nor sets only: give it a rule of its own");
    if (set && r.when !== undefined && obj(r.when).field === set.field) bad(`a path rule cannot both read and set ${set.field}`);
    const except = r.except === undefined ? undefined : arr(r.except).map(globPattern);
    if (except && !except.length) bad("path rule except needs at least one glob pattern; omit it to exclude nothing");
    return { prefixes, message: text(r.message), ...(except ? { except } : {}), ...(r.when !== undefined ? { when: match(r.when) } : {}), ...(r.require !== undefined ? { require: match(r.require) } : {}), ...(set ? { set } : {}), ...(r.only !== undefined ? { only: r.only as boolean } : {}) };
  });
  for (const [i, rule] of (graph.pathRules ?? []).entries()) {
    if (rule.set?.otherwise === undefined) continue;
    const field = rule.set.field; const rules = graph.pathRules!;
    if (rules.some((r, j) => j > i && r.set?.field === field)) bad(`otherwise for ${field} belongs on its last set rule: a later rule could fire after the default was taken`);
    if (rules.some(r => !r.set && (r.require?.field === field || r.when?.field === field))) bad(`otherwise for ${field} needs a field only set rules decide: a require or only rule names it`);
  }
  if (!options.allowUnreferencedFields) {
    const details = orphanFieldProblems(graph);
    if (details.length) throw Object.assign(new InboxError(422, `pipeline: ${details.map(d => `${d.path}: ${d.message}`).join("; ")}`, "pipeline_invalid"), { details });
  }
  topological(graph);
  const reachable = new Set([entry]);
  for (const n of topological(graph)) if (reachable.has(n)) for (const e of edges.filter(e => e.from === n)) reachable.add(e.to);
  if (reachable.size !== nodes.length) bad("all nodes must be reachable from entry");
  const finishes = new Set(nodes.filter(n => n.kind === "delivery").map(n => n.id));
  for (const n of topological(graph).reverse()) if (edges.some(e => e.from === n && finishes.has(e.to))) finishes.add(n);
  if (finishes.size !== nodes.length) bad("all nodes must lead to a delivery");
  return graph;
}
export function topological(g: PipelineGraph): string[] {
  const result: string[] = []; const remaining = new Set(g.nodes.map(n => n.id));
  while (remaining.size) {
    const ready = [...remaining].filter(n => !g.edges.some(e => e.to === n && remaining.has(e.from)));
    if (!ready.length) bad("cycles are not allowed");
    ready.forEach(n => { remaining.delete(n); result.push(n); });
  }
  return result;
}
export function policyHash(g: PipelineGraph): string { const { positions: _positions, ...policy } = g; return requestFingerprint(policy); }
/** How a field is chosen, as `select` takes it: `visible=true|false`, `kind=fix|new-lesson`. */
const choices = (f: PipelineField): string => `${f.id}=${f.type === "boolean" ? "true|false" : f.options!.join("|")}`;
export function selected(g: PipelineGraph, values: Record<string, PipelineValue>): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(values)) if (!g.fields.some(f => f.id === key)) problems.push(`unknown selection ${key}${g.fields.length ? `: the fields are ${g.fields.map(f => f.id).join(", ")}` : ""}`);
  const required = new Set<string>(); const active = new Set([g.entry]);
  for (const key of topological(g)) {
    if (!active.has(key)) continue;
    const node = g.nodes.find(n => n.id === key)!;
    if (node.kind === "condition") required.add(node.field!);
    for (const edge of g.edges.filter(e => e.from === key)) {
      // An unresolved condition stops here; inactive ports do not read their guards.
      if (node.kind === "condition" && String(values[node.field!]) !== edge.port) continue;
      if (edge.when) {
        required.add(edge.when.field);
        if (values[edge.when.field] !== edge.when.equals) continue;
      }
      active.add(edge.to);
    }
  }
  // Path rules are graph-wide readers, not tied to an inactive node.
  for (const rule of g.pathRules ?? []) {
    if (rule.when) { required.add(rule.when.field); if (values[rule.when.field] !== rule.when.equals) continue; }
    if (rule.require) required.add(rule.require.field);
  }
  for (const f of g.fields) if ((required.has(f.id) || Object.hasOwn(values, f.id)) && (f.type === "boolean" ? typeof values[f.id] !== "boolean" : !f.options!.includes(values[f.id] as string))) problems.push(`select ${f.label}: ${choices(f)}`);
  return problems;
}
export function activation(g: PipelineGraph, values: Record<string, PipelineValue>): { active: Set<string>; edges: Set<string> } {
  const active = new Set([g.entry]); const edges = new Set<string>();
  for (const id of topological(g)) {
    if (!active.has(id)) continue;
    const node = g.nodes.find(n => n.id === id)!;
    for (const e of g.edges.filter(e => e.from === id)) {
      if (node.kind === "condition" && String(values[node.field!]) !== e.port) continue;
      if (e.when && values[e.when.field] !== e.when.equals) continue;
      edges.add(e.id); active.add(e.to);
    }
  }
  return { active, edges };
}
const underPrefix = (path: string, prefix: string) => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
/** The changed paths a rule reads: a path matching an `except` glob does not count for it, whether it requires, bounds or sets. */
const counted = (rule: PipelinePathRule, paths: string[]) => rule.except?.length ? paths.filter(p => !rule.except!.some(glob => globMatches(glob, p))) : paths;
const touches = (rule: PipelinePathRule, paths: string[]) => counted(rule, paths).some(p => rule.prefixes.some(prefix => underPrefix(p, prefix)));
/** A field's value as text, for messages: an enum option, or true/false. */
/** The message of a value a `set` rule's `otherwise` gave because no rule for its field matched the changed paths. */
export const NO_RULE_MATCHED = "no rule matched";
const shown = (g: PipelineGraph, field: string, value: PipelineValue) => `${g.fields.find(f => f.id === field)?.label ?? field} = ${String(value)}`;
export type Derivation = {
  /** The lead's selections with every value the diff set added: what activation, selection and path guards read. */
  values: Record<string, PipelineValue>;
  /** Values set by the changed paths that the lead did not select, each with the message of the rule that set it. */
  derived: Array<{ field: string; equals: PipelineValue; message: string; unmatched?: true }>;
  /** Explicit selections that differ from what a rule sets but activate every step it would (and more): they stand. */
  kept: Array<{ field: string; selected: PipelineValue; derived: PipelineValue; message: string }>;
  /** Refusals: an explicit selection that would activate fewer steps than the value the diff sets, or rules that disagree. */
  conflicts: string[];
};
/** Each active node's prerequisites: the nodes it reaches back to over active edges (what a node-scoped review gate collects). */
export function prerequisites(g: PipelineGraph, values: Record<string, PipelineValue>): Map<string, Set<string>> {
  const { active, edges } = activation(g, values); const before = new Map<string, Set<string>>();
  for (const id of topological(g)) {
    if (!active.has(id)) continue;
    const mine = new Set<string>();
    for (const e of g.edges) if (e.to === id && edges.has(e.id)) { mine.add(e.from); for (const p of before.get(e.from) ?? []) mine.add(p); }
    before.set(id, mine);
  }
  return before;
}
/**
 * Where `values` is less strict than `narrower`, in words; empty when it is at least as strict: every node `narrower`
 * activates is active, with at least the same prerequisites over active edges (a node-scoped review gate collects them that
 * way), and exactly the same delivery boundaries are active (an extra boundary, such as dev beside handoff, is a new way to
 * deliver, not more work).
 */
export function weaker(g: PipelineGraph, values: Record<string, PipelineValue>, narrower: Record<string, PipelineValue>): string[] {
  const mine = prerequisites(g, values), theirs = prerequisites(g, narrower);
  const name = (id: string) => `${g.nodes.find(n => n.id === id)?.label ?? id} (${id})`;
  const found: string[] = [];
  for (const [id, needs] of theirs) {
    if (!mine.has(id)) { found.push(`${name(id)} would drop out`); continue; }
    const freed = [...needs].filter(p => !mine.get(id)!.has(p) && mine.has(p));
    if (freed.length) found.push(`${name(id)} would no longer wait for ${freed.map(name).join(", ")}`);
  }
  for (const n of g.nodes) if (n.kind === "delivery" && mine.has(n.id) && !theirs.has(n.id)) found.push(`${name(n.id)} would become a way to deliver`);
  return found;
}
const covers = (g: PipelineGraph, values: Record<string, PipelineValue>, narrower: Record<string, PipelineValue>) => !weaker(g, values, narrower).length;
/**
 * Whether a step's work is adding commits to the candidate, by the graph's own word and never by the step's name or source:
 * a crew step whose reports the graph lets stand over commits added on top (`carry: "added-commits"`, for a build or repair
 * log). A review never declares it (it declares `delta-review`), and a check or a step with artifacts cannot.
 */
export const addsCommits = (n: PipelineNode): boolean => n.kind === "step" && n.by === "crew" && n.carry === "added-commits" && nodeBinding(n) === "candidate";
/**
 * One pass of the `set` rules in order. An explicit selection holds its field unless `wins(field)`, in which case the rule's
 * value replaces it (used only to build the world a differing selection is compared with). Nothing is judged here.
 */
function apply(g: PipelineGraph, selections: Record<string, PipelineValue>, paths: string[], wins: (field: string) => boolean) {
  const values = { ...selections }; const derived: Derivation["derived"] = []; const differing: Derivation["kept"] = []; const disagreements: Array<{ field: string; text: string }> = [];
  const fired = new Set<string>();
  for (const rule of g.pathRules ?? []) {
    if (!rule.set) continue;
    const fires = !(rule.when && values[rule.when.field] !== rule.when.equals) && touches(rule, paths);
    if (fires) fired.add(rule.set.field);
    // `otherwise`: the field's last set rule, and none for it fired on this diff: the default is set here, like any value.
    const unmatched = !fires && rule.set.otherwise !== undefined && !fired.has(rule.set.field);
    if (!fires && !unmatched) continue;
    const field = rule.set.field; const equals = unmatched ? rule.set.otherwise! : rule.set.equals;
    const message = unmatched ? NO_RULE_MATCHED : rule.message;
    if (Object.hasOwn(selections, field) && !wins(field)) {
      if (selections[field] !== equals) differing.push({ field, selected: selections[field]!, derived: equals, message });
      continue;
    }
    const earlier = derived.find(d => d.field === field);
    if (earlier && earlier.equals !== equals) {
      disagreements.push({ field, text: `path rules disagree for this diff: "${earlier.message}" sets ${shown(g, field, earlier.equals)} and "${message}" sets ${shown(g, field, equals)}. Select ${g.fields.find(f => f.id === field)?.label ?? field} explicitly with a value that activates every step either would; if no value does, abandon the run and fix the rules` });
      continue;
    }
    if (!earlier) derived.push({ field, equals, message, ...(unmatched ? { unmatched: true as const } : {}) });
    values[field] = equals;
  }
  return { values, derived: derived.filter(d => !Object.hasOwn(selections, d.field)), differing, disagreements };
}
/**
 * The one evaluator of `set` path rules, read by start, branch, Runs, status and the gate alike, all over the run's own
 * `candidate.changedPaths`. Rules apply in order, and a rule's `when` reads the selections and what EARLIER rules set
 * (never a later one). A rule whose (non-excepted) paths match sets its field. A derived value never weakens a run: the
 * lead's explicit selections that differ stand when their final values activate every node of the fully derived world
 * (every rule re-applied winning over every selection, so chained `when` rules fire and combinations count), each with at
 * least its prerequisites, and the same delivery boundaries (they are `kept`, and status names both); otherwise they are
 * refused, each blamed selection with its rule's message (its own world, it alone swapped, is not covered), or together. No match leaves the field as the
 * lead left it. Two rules that set different values for one diff are refused, naming both, until the lead selects a value
 * that activates every step either would.
 */
/**
 * The fully derived worlds: every rule re-applied, winning over every selection. Where rules disagree on a field the lead
 * selected (the lead settling it), there is one world per value a rule sets for it, and the lead must cover each; a
 * disagreement on a field the lead did not select has no world (null), so nothing covers it.
 */
function fullyDerived(g: PipelineGraph, selections: Record<string, PipelineValue>, paths: string[], forced: Record<string, PipelineValue> = {}): Array<Record<string, PipelineValue> | null> {
  const world = apply(g, { ...selections, ...forced }, paths, f => !Object.hasOwn(forced, f));
  const open = world.disagreements.find(d => !Object.hasOwn(forced, d.field));
  if (!open) return [world.values];
  if (!Object.hasOwn(selections, open.field)) return [null];
  const options = [...new Set((g.pathRules ?? []).filter(r => r.set?.field === open.field).map(r => r.set!.equals))];
  return options.flatMap(value => fullyDerived(g, selections, paths, { ...forced, [open.field]: value }));
}
export function derive(g: PipelineGraph, selections: Record<string, PipelineValue>, paths: string[]): Derivation {
  const base = apply(g, selections, paths, () => false);
  const judged = new Set(base.differing.map(d => d.field));
  const kept: Derivation["kept"] = []; const conflicts = base.disagreements.map(d => d.text);
  if (base.differing.length) {
    // The requirement: the lead's values cover the fully derived world, every rule winning over every selection (activation
    // is not monotone, so selections that pass one by one can still drop a step together).
    if (fullyDerived(g, selections, paths).every(world => world && covers(g, base.values, world))) kept.push(...base.differing);
    else {
      // Only to name the blame: a selection whose own world (it alone swapped, re-derived) is not covered.
      const blamed = base.differing.filter(d => {
        const world = apply(g, { ...selections, [d.field]: d.derived }, paths, f => !judged.has(f));
        return world.disagreements.some(x => !judged.has(x.field)) || !covers(g, base.values, world.values);
      });
      for (const d of blamed) conflicts.push(`${d.message} (the changed paths set ${shown(g, d.field, d.derived)}; the selection ${shown(g, d.field, d.selected)} would activate fewer steps or prerequisites, or other delivery boundaries, so it is refused: a derived value is never weakened)`);
      if (!blamed.length) conflicts.push(`the selections ${base.differing.map(d => shown(g, d.field, d.selected)).join(", ")} together would activate fewer steps or prerequisites, or other delivery boundaries, than the changed paths set (${base.differing.map(d => `${shown(g, d.field, d.derived)}: ${d.message}`).join("; ")}), so they are refused: a derived value is never weakened`);
    }
  }
  return { values: base.values, derived: base.derived, kept, conflicts };
}
/** Path-rule refusals for these selections and changed paths: `set` conflicts, then `require` and `only` judged against the derived values. */
export function pathProblems(g: PipelineGraph, selections: Record<string, PipelineValue>, paths: string[]): string[] {
  const { values, conflicts } = derive(g, selections, paths);
  return [...conflicts, ...(g.pathRules ?? []).filter(r => !r.when || values[r.when.field] === r.when.equals).filter(rule =>
    (rule.only && counted(rule, paths).some(p => !rule.prefixes.some(prefix => underPrefix(p, prefix)))) ||
      (rule.require && touches(rule, paths) && values[rule.require.field] !== rule.require.equals)).map(r => r.message)];
}
