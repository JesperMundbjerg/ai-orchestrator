// The crew tree: the decision tree a project's lead follows to pick each crew member's harness and
// model. The founder edits it; the leads read it and decide (no model sits in the middle). These
// are its types and its validation, shared by the service and the editor. What a harness, a model
// or an effort is comes from the catalog the service supplies, so nothing here names a vendor.

import { modelLabel } from "./models.ts";

export interface CrewChoice {
  harness: string;
  model: string;
  effort: string;
  /** 2: the session talks through the office's tools and reads typed office turns (talk protocol v2). Absent is today's. */
  talk?: 2;
  /**
   * "sdk": a crew member started on it (`crew_start`), or a new lead on the lead's choice, runs as a session the office
   * runs itself, with no terminal, while sessions in the office are turned on in Settings; else it runs in a terminal as
   * without it. Only on a harness the catalog marks `office`, and a lead's only with `talk: 2` (its seat talks only
   * through the office's tools). Absent is a terminal (herdr's pane).
   */
  backend?: "sdk";
}

export interface CrewRule {
  id: string;
  /** The task this rule covers, in the founder's words. */
  when: string;
  /** What to start. A rule with children may leave it out. */
  use?: CrewChoice;
  /** What to start instead when the founder switches `use`'s harness off; always on the other harness. Required beside `use`. */
  backup?: CrewChoice;
  why?: string;
  /** Questions that narrow this rule further; its own `use` applies when none of them fits. */
  children?: CrewRule[];
}

/** The founder's switch: "mixed" follows each rule's own choice; a harness id runs everything on that harness. */
export const MIXED = "mixed";

/** The project lead's own choice, picked like a rule's. */
export interface CrewLead {
  use: CrewChoice;
  backup: CrewChoice;
  why?: string;
}

export interface CrewTree {
  version: 1;
  /** "mixed", or the id of the one harness everything runs on while the other is switched off. */
  mode: string;
  rules: CrewRule[];
  fallback: CrewChoice & { backup: CrewChoice; why?: string };
  lead: CrewLead;
}

/** A model as the catalog lists it, with the founder's rule on its effort when there is one. */
export interface CrewModel {
  id: string;
  label: string;
  /** The highest effort it may run at, on any team (absent: none), with the full ids that rule holds for beside `id`. */
  effort?: { max: string; usual: string; ids: string[] };
}

/** What can be picked: harnesses with their models and efforts, as data for a generic editor. */
export interface CrewCatalog {
  harnesses: Array<{
    id: string;
    label: string;
    models: CrewModel[];
    efforts: string[];
    /** It can run as a session the office runs itself (a choice's `backend`). */
    office?: boolean;
    /** A lead can run on it there too, in its lead seat (`seats.ts`); a crew member's choice needs only `office`. */
    officeLead?: boolean;
  }>;
}

export const BUILTIN_PRESETS = [
  { id: "balanced", name: "Balanced", description: "Strong thinking for hard tasks, quick everyday models for the rest." },
  { id: "top-models", name: "Top models only", description: "Only Opus 5.6 and GPT-6 Astra, with the other as backup." },
  { id: "thrifty", name: "Thrifty", description: "Luna high for mechanical work; Sol and Sonnet for everything else." },
  { id: "codex-only", name: "Codex only", description: "Every main choice runs an OpenAI Codex model in Pi." },
  { id: "claude-only", name: "Claude only", description: "Every main choice runs in Claude Code." },
] as const;

export interface CrewPreset {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
}

/** Mode is global: selecting a preset never resets the founder's harness switch. */
export interface CrewGuideDocument {
  version: 2;
  mode: string;
  activePreset: string;
  copies: Array<{ id: string; name: string; tree: CrewTree }>;
}

export type CrewTreeUpdate = CrewTree
  | { action: "select"; presetId: string }
  | { action: "mode"; mode: string }
  | { action: "edit"; presetId: string; tree: CrewTree };

export interface CrewTreeState {
  tree: CrewTree;
  activePreset: string;
  presets: CrewPreset[];
  catalog: CrewCatalog;
  /** Where the tree is kept, for anyone who prefers to edit the file. */
  file: string;
  /** Said when the file on disk could not be used and the default is shown instead, or when a level in it was brought down. */
  problem: string | null;
}

export interface CrewProblem {
  /** Dotted path into the tree: "rules.0.children.1.when", "fallback.model". */
  path: string;
  message: string;
}

export const MAX_DEPTH = 4;
export const MAX_RULES = 60;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,80}$/;

/** Every effort a harness names, weakest first: what "above" means for a model's highest. */
const EFFORT_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** A model's name without what does not change which model it is: provider, context size, date, a dot for a dash. */
const bareModel = (id: string) => id.toLowerCase().split("/").pop()!.replace(/:.*$/, "").replace(/\[1m\]$/, "").replace(/-\d{8}$/, "").replaceAll(".", "-");

/** The rule on `model`'s effort, whether it is named by alias (`opus`) or full id, on any harness; null when it has none. */
export function effortLimit(models: readonly CrewModel[], model: string | null | undefined): { label: string; max: string; usual: string } | null {
  if (!model) return null;
  const bare = bareModel(model);
  const found = models.find((m) => m.effort && [m.id, ...m.effort.ids].some((id) => bareModel(id) === bare));
  return found ? { label: found.label, max: found.effort!.max, usual: found.effort!.usual } : null;
}

/** Whether `model` may run at `effort`: the one place that is decided, for the service and the UI. */
export function effortAllowed(models: readonly CrewModel[], model: string | null | undefined, effort: string): boolean {
  const limit = effortLimit(models, model);
  return !limit || EFFORT_ORDER.indexOf(effort) <= EFFORT_ORDER.indexOf(limit.max);
}

/** `effort` as `model` may run at it: brought down to its highest when above, else as it is. */
export function allowedEffort(models: readonly CrewModel[], model: string | null | undefined, effort: string): string {
  return effortAllowed(models, model, effort) ? effort : effortLimit(models, model)!.max;
}

/** Why a level someone asked for is refused, or null when it is not. */
export function effortRefusal(models: readonly CrewModel[], model: string | null | undefined, effort: string): string | null {
  if (effortAllowed(models, model, effort)) return null;
  const { label, max } = effortLimit(models, model)!;
  return `${label} runs at ${max} effort at most, on every team, so not at ${effort}: choose ${max} or lower`;
}

/** Every model of the catalog: a model with a rule on its effort keeps it on whichever harness runs it. */
export const catalogModels = (catalog: CrewCatalog): CrewModel[] => catalog.harnesses.flatMap((h) => h.models);

/** The levels to offer for a model on a harness. */
export const effortsFor = (catalog: CrewCatalog, harness: string, model: string): string[] =>
  (catalog.harnesses.find((h) => h.id === harness)?.efforts ?? []).filter((e) => effortAllowed(catalogModels(catalog), model, e));

/** A choice at a level its model may run at. */
export const withAllowedEffort = <C extends CrewChoice>(catalog: CrewCatalog, c: C): C => ({ ...c, effort: allowedEffort(catalogModels(catalog), c.model, c.effort) });

/**
 * A guide read from its file with every level above its model's highest brought down, and where: a file edited by hand, or
 * saved before the rule, keeps working. What is not a choice is left for validation to refuse.
 */
export function lowerGuideEfforts(input: unknown, catalog: CrewCatalog): { guide: unknown; lowered: string[] } {
  const models = catalogModels(catalog);
  const lowered = new Set<string>();
  const walk = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(walk);
    if (!x || typeof x !== "object") return x;
    const out: Record<string, unknown> = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]));
    if (typeof out.harness !== "string" || typeof out.model !== "string" || typeof out.effort !== "string") return out;
    // A word that is no level at all is validation's to refuse, not a level to bring down.
    if (!EFFORT_ORDER.includes(out.effort) || effortAllowed(models, out.model, out.effort)) return out;
    const { label, max } = effortLimit(models, out.model)!;
    lowered.add(`${label} from ${out.effort} to ${max}`);
    return { ...out, effort: max };
  };
  return { guide: walk(input), lowered: [...lowered] };
}

/** The founder's rule as every lead is told it, from the same data the office holds to; "" when no model has one. */
export function effortRule(models: readonly CrewModel[]): string {
  return models.filter((m) => m.effort).map((m) =>
    `${m.label} runs on ${m.effort!.usual} effort in most cases, on ${m.effort!.max} when the work needs it, and never above ${m.effort!.max}: this holds for every agent on your team, those you start by hand and subagents included.`).join(" ");
}

/**
 * What the model picker offers for a choice: the catalog's models for its harness, and the chosen
 * model too when the catalog does not list it (a hand edit, or a model added since), so the
 * picker keeps it and shows it rather than blanking it.
 */
export function modelOptions(catalog: CrewCatalog, choice: CrewChoice): Array<{ id: string; label: string; listed: boolean }> {
  const listed = (catalog.harnesses.find((h) => h.id === choice.harness)?.models ?? []).map((m) => ({ ...m, listed: true }));
  if (!choice.model || listed.some((m) => m.id === choice.model)) return listed;
  return [{ id: choice.model, label: `${modelLabel(choice.model)} (not in the list)`, listed: false }, ...listed];
}

/**
 * What to start for a choice and its backup under the founder's switch: mixed takes the choice as
 * written; a harness takes whichever of the two runs on it (the choice itself when neither does).
 */
export function effectiveChoice(mode: string, use: CrewChoice, backup: CrewChoice | undefined): CrewChoice {
  if (mode === MIXED || use.harness === mode) return use;
  return backup && backup.harness === mode ? backup : use;
}

export const effectiveLead = (tree: Pick<CrewTree, "mode" | "lead">): CrewChoice => effectiveChoice(tree.mode, tree.lead.use, tree.lead.backup);

/**
 * A backup on the other harness for a choice, for a tree that has none yet: Opus and GPT-6 Astra
 * stand in for each other, Sonnet and GPT-6.1 Sol likewise, Haiku goes to the cheap tier's GPT-6 Luna
 * (at high, where Luna holds up), and whatever else falls to the everyday pair. Deterministic, so
 * an old file reads the same every time until it is saved.
 */
export function defaultBackup(c: CrewChoice): CrewChoice {
  const m = c.model.toLowerCase();
  if (c.harness === "claude") {
    if (m.includes("opus") || m.includes("fable")) return { harness: "pi", model: "openai-codex/gpt-6-astra", effort: "high" };
    if (m.includes("haiku")) return { harness: "pi", model: "openai-codex/gpt-6-luna", effort: "high" };
    return { harness: "pi", model: "openai-codex/gpt-6.1-sol", effort: "high" };
  }
  if (m.includes("astra")) return { harness: "claude", model: "opus", effort: "medium" };
  return { harness: "claude", model: "sonnet", effort: "high" };
}

/** The project lead's choice when a tree has none: Opus at medium effort, GPT-6 Astra as its backup. */
export const DEFAULT_LEAD: CrewLead = {
  use: { harness: "claude", model: "opus", effort: "medium" },
  backup: { harness: "pi", model: "openai-codex/gpt-6-astra", effort: "high" },
};

/**
 * An older tree made current: the mode, the lead and a backup beside every choice are filled in
 * where missing, and nothing else is touched. What is not a tree is returned as it is, for
 * validation to refuse.
 */
export function upgradeCrewTree(input: unknown): unknown {
  const t = input as Partial<CrewTree> | null;
  if (!t || typeof t !== "object" || Array.isArray(t)) return input;
  const isChoice = (c: unknown): c is CrewChoice => !!c && typeof c === "object" && typeof (c as CrewChoice).harness === "string" && typeof (c as CrewChoice).model === "string";
  const rule = (r: unknown): unknown => {
    const x = r as CrewRule | null;
    if (!x || typeof x !== "object") return r;
    return {
      ...x,
      ...(isChoice(x.use) && x.backup === undefined ? { backup: defaultBackup(x.use) } : {}),
      ...(Array.isArray(x.children) ? { children: x.children.map(rule) } : {}),
    };
  };
  const fb = t.fallback as CrewTree["fallback"] | undefined;
  return {
    ...t,
    mode: t.mode ?? MIXED,
    ...(Array.isArray(t.rules) ? { rules: t.rules.map(rule) } : {}),
    ...(isChoice(fb) && fb.backup === undefined ? { fallback: { ...fb, backup: defaultBackup(fb) } } : {}),
    lead: t.lead ?? structuredClone(DEFAULT_LEAD),
  };
}

/** Old files become My guide without changing their rules or switch, or rewriting on read. */
export function upgradeCrewGuide(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  if ((input as { version?: unknown }).version === 2) return input;
  const tree = upgradeCrewTree(input) as CrewTree;
  return { version: 2, mode: tree.mode, activePreset: "my-guide", copies: [{ id: "my-guide", name: "My guide", tree }] };
}

/** Validate the persisted envelope as well as every saved copy, including inactive ones. */
export function validateCrewGuide(input: unknown, catalog: CrewCatalog): CrewProblem[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [{ path: "", message: "the guide must be an object" }];
  const d = input as Partial<CrewGuideDocument>;
  const problems: CrewProblem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });
  if (d.version !== 2) add("version", "version must be 2");
  if (![MIXED, ...catalog.harnesses.map((h) => h.id)].includes(d.mode!)) add("mode", "choose a known harness or mixed");
  if (!Array.isArray(d.copies) || d.copies.length > 100) return [...problems, { path: "copies", message: "copies must be a list of at most 100 guides" }];
  const ids = new Set<string>(BUILTIN_PRESETS.map((p) => p.id));
  d.copies.forEach((copy, i) => {
    const path = `copies.${i}`;
    if (!copy || typeof copy !== "object") { add(path, "a copy must be an object"); return; }
    if (typeof copy.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(copy.id) || ids.has(copy.id)) add(`${path}.id`, "use a unique lowercase slug, not a built-in id");
    else ids.add(copy.id);
    if (typeof copy.name !== "string" || !copy.name.trim() || copy.name.length > 100) add(`${path}.name`, "give the copy a name under 100 characters");
    if (copy.id === "my-guide" && copy.name !== "My guide") add(`${path}.name`, "keep the original as My guide");
    problems.push(...validateCrewTree(copy.tree, catalog).map((p) => ({ ...p, path: `${path}.tree.${p.path}` })));
  });
  if (!ids.has("my-guide")) add("copies", "keep My guide");
  if (typeof d.activePreset !== "string" || !ids.has(d.activePreset)) add("activePreset", "choose an existing preset or copy");
  return problems;
}

export function newRuleId(): string {
  return `rule-${Math.random().toString(36).slice(2, 8)}`;
}

/** A tree's problems, each with where it is; none means it can be saved. `input` may be anything. */
export function validateCrewTree(input: unknown, catalog: CrewCatalog): CrewProblem[] {
  const problems: CrewProblem[] = [];
  const add = (path: string, message: string) => void problems.push({ path, message });
  const tree = input as Partial<CrewTree> | null;
  if (!tree || typeof tree !== "object" || Array.isArray(tree)) return [{ path: "", message: "the tree must be an object" }];
  if (tree.version !== 1) add("version", "version must be 1");
  const modes = [MIXED, ...catalog.harnesses.map((h) => h.id)];
  if (!modes.includes(tree.mode as string)) add("mode", `mode must be one of ${modes.join(", ")}`);
  const choice = (path: string, c: unknown, lead: boolean) => {
    const x = c as Partial<CrewChoice> | null;
    if (!x || typeof x !== "object") return add(path, "choose a harness, model and effort");
    const harness = catalog.harnesses.find((h) => h.id === x.harness);
    if (!harness) return add(`${path}.harness`, `harness must be one of ${catalog.harnesses.map((h) => h.id).join(", ")}`);
    if (typeof x.model !== "string" || !MODEL.test(x.model)) add(`${path}.model`, "pick a model (letters, digits, . _ / - only)");
    if (typeof x.effort !== "string" || !harness.efforts.includes(x.effort)) add(`${path}.effort`, `effort for ${harness.label} must be one of ${harness.efforts.join(", ")}`);
    else {
      const above = effortRefusal(catalogModels(catalog), typeof x.model === "string" ? x.model : null, x.effort);
      if (above) add(`${path}.effort`, above);
    }
    if (x.talk !== undefined && x.talk !== 2) add(`${path}.talk`, "talk is 2 (the office's tools) or left out");
    if (x.backend === undefined) return;
    if (x.backend !== "sdk") add(`${path}.backend`, "backend is sdk (a session the office runs) or left out (a terminal)");
    else if (lead && x.talk !== 2) add(`${path}.backend`, "a lead runs in the office only with the office's tools: set talk 2, or leave backend out");
    else if (!harness.office) add(`${path}.backend`, `${harness.label} runs only in a terminal so far: leave backend out`);
    else if (lead && !harness.officeLead) add(`${path}.backend`, `a lead on ${harness.label} runs only in a terminal so far: leave backend out`);
  };
  // A choice and the backup the switch turns to: each valid, and on different harnesses, so either switch position has one.
  const pair = (path: string, use: unknown, backupPath: string, backup: unknown, lead = false) => {
    choice(path, use, lead);
    if (backup === undefined || backup === null) return add(backupPath, "choose a backup on the other harness");
    choice(backupPath, backup, lead);
    const a = (use as Partial<CrewChoice> | null)?.harness;
    const b = (backup as Partial<CrewChoice> | null)?.harness;
    if (typeof a === "string" && a === b) add(`${backupPath}.harness`, "the backup must be on the other harness");
  };
  const seen = new Set<string>();
  let count = 0;
  const rule = (r: unknown, path: string, depth: number) => {
    const x = r as Partial<CrewRule> | null;
    if (!x || typeof x !== "object") return add(path, "a rule must be an object");
    if (++count > MAX_RULES) return add(path, `at most ${MAX_RULES} rules`);
    if (typeof x.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(x.id)) add(`${path}.id`, "id must be a lowercase slug");
    else if (seen.has(x.id)) add(`${path}.id`, `id "${x.id}" is used twice`);
    else seen.add(x.id);
    if (typeof x.when !== "string" || !x.when.trim()) add(`${path}.when`, "say when this rule applies");
    else if (x.when.length > 600) add(`${path}.when`, "keep it under 600 characters");
    if (x.why !== undefined && (typeof x.why !== "string" || x.why.length > 600)) add(`${path}.why`, "keep it under 600 characters");
    const kids = x.children;
    if (kids !== undefined && !Array.isArray(kids)) return add(`${path}.children`, "children must be a list");
    if (x.use !== undefined) pair(`${path}.use`, x.use, `${path}.backup`, x.backup);
    else if (x.backup !== undefined) add(`${path}.backup`, "a backup needs a choice of its own to stand in for");
    else if (!kids?.length) add(`${path}.use`, "choose a model, or add rules beneath this one");
    if (kids?.length && depth >= MAX_DEPTH) add(`${path}.children`, `rules nest at most ${MAX_DEPTH} deep`);
    else kids?.forEach((k, i) => rule(k, `${path}.children.${i}`, depth + 1));
  };
  if (!Array.isArray(tree.rules)) add("rules", "rules must be a list");
  else tree.rules.forEach((r, i) => rule(r, `rules.${i}`, 1));
  const fb = tree.fallback as { why?: unknown; backup?: unknown } | undefined;
  pair("fallback", tree.fallback, "fallback.backup", fb?.backup);
  if (fb && fb.why !== undefined && (typeof fb.why !== "string" || fb.why.length > 600)) add("fallback.why", "keep it under 600 characters");
  const lead = tree.lead as Partial<CrewLead> | undefined;
  if (!lead || typeof lead !== "object") add("lead", "choose what the project lead runs on");
  else {
    pair("lead.use", lead.use, "lead.backup", lead.backup, true);
    if (lead.why !== undefined && (typeof lead.why !== "string" || lead.why.length > 600)) add("lead.why", "keep it under 600 characters");
  }
  return problems;
}
