// What a session was given at its start, as the office shows it: the project's rules file (AGENTS.md, else CLAUDE.md) and
// whether it is still the one on the project's shared branch, its skills, helpers and tools by name, and its start text.
// The words are made here, so the row's mark and the panel say the same.

/** `older`: an earlier version of the shared branch's file. `other`: one that branch never had, or none where it has one now. */
export type RulesState = "current" | "older" | "other" | "unknown";

/** What a restart would read, from the session's own folder: the current file, the one it has already, or another that is not current. */
export type RestartReads = "current" | "same" | "other";

/** A running session whose rules are not the current ones. The list holds only those: a current or unknown one has no mark. */
export interface RulesMark {
  agentId: string;
  state: "older" | "other";
  /** How many newer versions the shared branch has; null for `other`. */
  behind: number | null;
  /** When the version it has was committed (ISO), or null when the shared branch never had it. */
  writtenAt: string | null;
  /** The branch the current file is on, as the founder knows it. */
  branch: string;
  restart: RestartReads;
  /** The office can restart its session (Moves.again): one of its own, on Claude. */
  canRestart: boolean;
}

/** `POST /api/world/agents/:id/restart`: its session was started again on the same conversation. */
export interface AgentStartedAgain {
  agentId: string;
}

export interface GivenRules {
  state: RulesState;
  /** The file it read (`AGENTS.md`); null when it was given none, or when that is not known. */
  file: string | null;
  /** The commit its version came with on the shared branch, short. */
  version: string | null;
  writtenAt: string | null;
  behind: number | null;
  /** The shared branch, and when its version of now was committed. */
  branch: string | null;
  currentAt: string | null;
  restart: RestartReads | null;
  /** Why it is unknown. */
  why: string | null;
  text: string | null;
}

export interface GivenNames {
  names: Array<{ name: string; chars: number | null }>;
  /** The size of the whole list as it was sent, when that is known. */
  chars: number | null;
}

export interface AgentGiven {
  agentId: string;
  /** The office runs the session; it keeps nothing of one in a terminal. */
  inOffice: boolean;
  startedAt: string | null;
  folder: string | null;
  /** The branch its folder was on at the start, and is on now. */
  branchThen: string | null;
  branchNow: string | null;
  rules: GivenRules;
  /** Null: not known. */
  skills: GivenNames | null;
  helpers: GivenNames | null;
  tools: GivenNames | null;
  /** Tools it knows by name only, and loads when it needs one. */
  toolsLater: string[];
  /** The start text. `office`: only the part the office wrote, since claude's own record of the whole was not found. */
  start: { text: string; from: "claude" | "office" } | null;
  /** The first message of a conversation that began with this start. */
  first: string | null;
  /** The size of its conversation at its last reply, in tokens as claude counted them; null when that is not recorded. */
  conversationTokens: number | null;
  /** When it planned to wake itself, still ahead; null when its last lines show none, which does not say there is none. */
  wakesAt: string | null;
}

/** What a restart costs, in plain words. */
export function restartPrice(tokens: number | null, wakesAt: string | null = null): string {
  const size = tokens ? `, about ${(tokens < 1000 ? tokens : Math.round(tokens / 1000) * 1000).toLocaleString("en-GB")} tokens` : "";
  return `A restart makes it read its whole conversation again${size}, since nothing kept from before fits the new start text.${wakesAt ? ` It planned to wake itself at ${new Date(wakesAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}; a restart drops that.` : ""}`;
}

/** A rough count of tokens: four characters each. */
export function roughTokens(chars: number): string {
  const n = chars / 4;
  return `about ${(n < 100 ? Math.max(1, Math.round(n)) : Math.round(n / 100) * 100).toLocaleString("en-GB")} tokens`;
}

/** With the time: rules may change twice on one day. */
export function day(iso: string): string {
  const at = new Date(iso);
  return `${at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })} at ${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

type Said = Pick<RulesMark, "behind" | "writtenAt" | "branch" | "restart"> & { state: "older" | "other" };

const versions = (n: number | null): string => (n === 1 ? "1 version" : `${n} versions`);

/** How its rules differ from the current ones, in one sentence. */
export function rulesDiffer(m: Said): string {
  if (m.state === "other") return `It started with rules that are not a version on ${m.branch}.`;
  return `It started with ${m.writtenAt ? `the rules from ${day(m.writtenAt)}` : "older rules"}, ${versions(m.behind)} behind ${m.branch}.`;
}

/** What a restart would do about it. */
export function restartReads(reads: RestartReads): string {
  if (reads === "current") return "Its folder has the current rules, so a restart reads them.";
  if (reads === "same") return "Its folder has the same rules, so a restart does not help: the folder has to be brought up to date first.";
  return "Its folder does not have the current rules either, so a restart does not help: the folder has to be brought up to date first.";
}

/** The small mark on an agent's row. */
export function rulesMark(m: RulesMark): { label: string; title: string } {
  return { label: m.state === "older" ? "old rules" : "other rules", title: `${rulesDiffer(m)} ${restartReads(m.restart)}` };
}

/** Which version of the rules it has, and whether that is the current one. */
export function rulesText(rules: GivenRules): string {
  if (rules.state === "unknown") return `Not known. ${rules.why ?? ""}`.trim();
  const which = rules.version && rules.writtenAt ? `Version ${rules.version}, from ${day(rules.writtenAt)}` : null;
  if (rules.state === "current") return rules.file ? `${which ? `${which}. ` : ""}Current: the same as on ${rules.branch}.` : `None, as on ${rules.branch}.`;
  const now = rules.currentAt ? ` The current one is from ${day(rules.currentAt)}.` : "";
  const had = rules.state === "older" ? `${which}: ${versions(rules.behind)} behind ${rules.branch}.` : rules.file ? `Not a version on ${rules.branch}.` : "None at its start.";
  return `${had}${now} ${restartReads(rules.restart!)}`;
}
