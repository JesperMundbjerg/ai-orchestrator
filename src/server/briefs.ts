// What a lead and its crew are told: the first mate's brief and how it runs a crew, the Claude Code settings that run the
// inbox hook in a lead the office starts, a lead's start text (role, merge instruction), `inbox team`, and the notice sent to
// someone just made lead. The only place these are composed: a new project's system prompt, a takeover brief (switch.ts),
// `inbox team` and the lead announcement all take them from here.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { CrewWorktree, Harness, SessionInput, TalkSeat, Team, TeamBrief, TeamFeature, WorldAgent, WorldState } from "../shared/types.ts";
import { serviceUrl } from "../shared/agent-client.ts";
import { DEFAULT_LEAD, effortRule, type CrewChoice } from "../shared/crewtree.ts";
import { CLAUDE_MODELS, type CrewTreeStore } from "./crewtree.ts";
import { INBOX_BIN, inboxCommand } from "../shared/pipeline-cli.ts";
import { withInboxPath } from "./inboxtext.ts";
import { talkFlags, tomlString } from "./talkflags.ts";
import { OFFICE_RULES } from "../shared/office-tools.ts";
import { MIN_CONSEQUENCE } from "../shared/decision.ts";
import { DELEGATION_RULE, OFFICE_TAG_RULES, leadBrief, officePart, officePartV2, ownPartSources, roleFileProblem } from "./leadrole.ts";
import { mergeBrief, mergeFileProblem } from "./unlanded-merge.ts";
import type { AgentSource } from "./agent-source.ts";
import type { LeadWatch } from "./leadwatch.ts";
import { MAX_TEXT, type Messages } from "./messages.ts";
import type { Pipelines } from "./pipelines/store.ts";
import type { Repositories } from "./repositories.ts";
import type { TeamStore } from "./teamstore.ts";
import { devUrl } from "./worktrees.ts";

/** A first mate's model when the service has no crew tree: it plans, splits and supervises, which is the deep thinking. */
export const FIRST_MATE_CHOICE: CrewChoice = DEFAULT_LEAD.use;

/** A string as one shell word. */
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** Prose passed as an agent argument: herdr refuses shell words containing controls.
 * Keep word boundaries (including Unicode whitespace), strip other controls, and leave
 * quotes and Unicode intact: herdr, not this helper, does the shell quoting.
 */
export function briefArgument(text: string): string {
  return text.replace(/[\s\p{White_Space}]/gu, " ").replace(/\p{Cc}/gu, "").replace(/ +/g, " ").trim();
}

/**
 * What a project's lead is, in the sense of firstmate (github.com/kunchenguid/firstmate): the
 * founder's one contact for the project, who runs a crew rather than doing the work itself.
 * Mission Control's lead is different: it dispatches a queue of comments to standing lanes.
 */
const FIRST_MATE_INTRO = "You are the project's first mate: the founder's one contact for it.";
const STANDING_LEAD_INTRO = "You are the team's lead: the founder's one contact for it.";
/**
 * How a lead starts crew: each in a worktree of its own, off the branch the team's work lands on, so a finished fix lands
 * without waiting behind another member's commits (the founder's decision).
 * `shared` is the one difference: a project's first mate may still share its own worktree with a member on purpose; a
 * standing team's lead reads a main checkout that takes no edits.
 */
const crewStart = (shared: string) => [
  "Start every crew member in a worktree of its own:",
  `\`P=$(${quote(INBOX_BIN)} pane)\` makes a new worktree beside the main checkout (folder <repository>-crew-N, branch worktree-crew-N; \`--worktree <slug>\` names it <repository>-<slug>, branch worktree-<slug>) from the branch your team's work lands on (the repository's integration branch, not your checkout's), adds it to your team, opens a pane there (never split panes yourself), gives it a dev server port of its own when the repository declares one (in that pane's environment; \`inbox team\` lists each worktree's port) and prints the pane's id;`,
  '`herdr agent start <name> --kind <kind> --pane "$P" -- <model>` starts a crew member in it (a unique lowercase name; `inbox say` reaches it by that name or its office name).',
  "Where `inbox crew` shows a choice's Start line as `inbox crew start`, that one command does all of this instead, in the office: the worktree (`--slug <name>` names it), the member, and its task.",
  "Each member lands its own commits from its worktree the way your team lands work, so a finished fix never waits behind another member's.",
  shared,
  "Never make a worktree with `git worktree add` or a harness's own worktree flag: the repository's hooks may refuse it, and the office would not know it is your team's.",
].join(" ");
const PROJECT_CREW_START = crewStart(`Only when a member must work in your own checkout with you, \`P=$(${quote(INBOX_BIN)} pane --shared)\` (or \`inbox crew start --shared\`) opens its pane in this worktree instead.`);
/** How a standing team's lead starts crew: each in a new worktree of its own, never in the main checkout it reads. */
export const STANDING_CREW_START = crewStart("Never start crew in the main checkout you read.");
const CREW_FILES = "Each member has its own worktree, but their work still lands on one branch: give each one files of its own, with a `Writes: <globs>` line in its task (for example `Writes: src/server/leases*.ts, test/lease*`), and before you have its work landed run `inbox surface-check --writes \"<the same globs>\" --base <sha it started from> --commit <its sha>` in the repository, which names every file changed outside them (exit 1); send each stray file back or to its owner.";
const crewBody = (start: string, files: string) => [
  "Split the work into tasks, start a crew member for each, supervise them to completion, check what they deliver, and report plain outcomes.",
  start,
  "Choose each member's harness, model and effort by the founder's crew guide, a decision tree they edit: `inbox crew` prints it with the exact start command for each choice. Read it before you start each member, not once, since it changes while you work: take the first rule whose \"when\" fits the task.",
  "Never any other kind or model: crew run only as Claude Code or Pi, which have the permissions set up. The crew guide also carries the founder's switch, which can turn one of the two off for a while (its subscription is running out): `inbox crew` says so, and shows only the commands that run on the other; never start the harness it says is switched off.",
  '`herdr agent prompt <name> "<task>"` gives a member herdr started its task; one `inbox crew start` started already has it, with its Writes line.',
  files,
  'Tell each crew member to report to you with `inbox say <your office name> "…"` when done or stuck, and not to ask the founder; their reports arrive in your terminal. Put the office-messages paragraph of your brief in each crew task once: crew the office did not start never get it otherwise.',
  "Ask for each report in six parts, so reports compare at a glance: Changed (files) / Why / Verified (commands with their result) / Left undone / Needs outside my surface / Questions.",
  "Do not answer acknowledgments or thanks, and tell your crew not to either; continue the work instead.",
  "When a member's work has landed, `inbox pane finish <slug>` closes its pane, removes the worktree and its branch and frees its port; it refuses while anything there has not landed or still runs once its pane is closed (have the member stop its dev server first: the office stops nothing it did not start). A member started with `--shared` has no worktree to finish: close its pane with `herdr pane close <pane id>`, or `inbox crew finish <name>`, which also ends one in the office. Done in herdr means a turn ended, not that it can go: never close one `inbox team` marks as a standing lane's session (recover the lane onto its replacement first, `inbox lane`), and see what still waits for it.",
  "Tell crew to close every browser they open: close its pages, `browser.close()` in a `finally`, one shared browser per task, and never leave a dev server's probe browser running; the office closes a headless browser left running (its script gone, or unused for 10 minutes) and tells you, and lists the ones still in use when they load the machine.",
  "Tell crew never to open a visible browser window: it makes the founder's screen jump to it. They use headless browsers (Playwright headless, which can still use the GPU with `--use-angle=metal`), and to show the founder a page they add it to the review inbox with `--page \"Label=URL\"`, never `open URL`; if a real window is unavoidable, `open -g URL` (macOS: in the background, without taking focus).",
  "Bring the founder only real decisions (`inbox decide`, asked as the lead protocol above says), and finished, checked increments they can look at (`inbox milestone`): present every visible step as soon as it is done, even if the project is not finished, with a milestone per visible step. Keep each milestone short: a very short context (`--context`: why, one or two sentences) and a very short `--fixed` (what changed, one or two sentences), each at most 280 characters, because longer is refused; then screenshots (`--screenshot`), pages to step through (`--page \"Label=URL\"`) or a video (`--video`) carry the rest. A page comment's fix shows itself: it needs no milestone. The office reminds you about commits you have not shown; if they are not ready, tell the founder why in one line with `inbox say founder`.",
  `The founder answers a decision from its card alone, without your notes: plain words, any term defined or left out, no file paths, commit hashes or ids; \`--request\` says what happens if nobody answers, and each option's explanation (at least ${MIN_CONSEQUENCE} characters, or it is refused) says what changes, what the founder gets, what it costs or risks, and whether it can be undone.`,
  "When the whole team is idle, present finished work, ask for what you need with `inbox decide`, or tell the founder what happens next with `inbox say founder`; the office checks after five idle minutes and reminds you once until someone works again.",
  'Answer each message from the founder in one or two sentences with `inbox say founder "…"`, and follow up the same way when the job is done or something new happens, such as a crew member finishing.',
  "After you submit a decision, try or milestone, keep your team working on whatever does not depend on the answer, and for a decision with a recommendation have that path prepared without anything irreversible, since only the founder's answer is approval; check `inbox replies` when you next stop.",
  "Ask a decision the way an engineer asks a colleague: the title is the question, the request says what you need and what happens if nobody answers, options read \"Label: consequence\", and the recommendation gives your pick and why; `inbox --help` has an example.",
].join(" ");
const FIRST_MATE_BODY = crewBody(PROJECT_CREW_START, CREW_FILES);
const STANDING_LEAD_BODY = crewBody(STANDING_CREW_START, CREW_FILES);
/**
 * A project's first mate brief: who it is, the founder's rule and its team's role (`lead`, from leadrole.ts), then how it
 * runs a crew. On talk v2 `lead` already says how (lead-protocol-v2.md) and its tools carry the commands, so nothing follows.
 */
export const firstMate = (lead: string, talk: 1 | 2 = 1) => talk === 2 ? `${FIRST_MATE_INTRO} ${lead}` : withInboxPath(`${FIRST_MATE_INTRO} ${lead}\n${FIRST_MATE_BODY}`);
/** A standing team's lead started by the office: the same, with each worker in a worktree of its own. */
export const standingLead = (lead: string, talk: 1 | 2 = 1) => talk === 2
  ? `${STANDING_LEAD_INTRO} ${lead}`
  : withInboxPath(`${STANDING_LEAD_INTRO} ${lead}\n${STANDING_LEAD_BODY}`);

/** How a crew member handles browsers: said to a member the office starts, as the lead's brief tells it to say to the others. */
const MEMBER_BROWSERS = [
  "Close every browser you open (its pages, `browser.close()` in a `finally`, one shared browser per task), and never leave a dev server's probe browser running.",
  "Never open a visible browser window: it takes over the founder's screen. Use headless browsers (Playwright; `--use-angle=metal` gives it the GPU), and give your lead the URL of a page the founder should see; if a real window is unavoidable, `open -g URL` (macOS: in the background).",
].join(" ");

/** Said once to crew here and to leads in their protocol, so nobody writes what the office tells by itself (pipelines/store.ts tellTurns). */
const TURNS_TOLD = "The office itself tells whose turn it is in a run and when the run is ready to land: do not write that.";

/**
 * What a crew member the office starts for its lead (`crew_start`) is told, as its appended system prompt: whose crew
 * it is on, that its task comes with the files that are its own, how it reports, and how it handles browsers. On talk
 * v2 it reports with the report tool, whose fields are the six parts, and the rules for office turns come with its
 * tools; on v1 it is told today's `inbox say` and the six parts, with the office-tag rules a lead would otherwise paste
 * into its task.
 */
export function crewMemberBrief(team: string, lead: string, talk: 1 | 2): string {
  const own = `You are a member of ${team}'s crew, led by ${lead}. Your task comes next, with a Writes line naming the files that are yours: change only those.`;
  if (talk === 2) return [own, `When you are done or stuck, report to ${lead} (report), never to the founder; name there what you need changed outside your files. Mark a message nobody needs to act on with fyi (say). ${TURNS_TOLD}`, MEMBER_BROWSERS].join(" ");
  return withInboxPath([
    own,
    `When you are done or stuck, report to ${lead} with \`inbox say ${lead} "…"\`, never to the founder, in six parts: Changed (files) / Why / Verified (commands with their result) / Left undone / Needs outside my surface / Questions. Add --fyi to a message nobody needs to act on. ${TURNS_TOLD}`,
    "Do not answer acknowledgments or thanks; continue the work instead.",
    MEMBER_BROWSERS,
    OFFICE_TAG_RULES,
  ].join(" "));
}

/**
 * Claude Code settings, for this session only, that run the inbox hook in a lead the office
 * starts, so the founder's answers reach it at its turn boundaries, and the inbox statusline, which
 * tells the office the plan's 5-hour and weekly use. Nothing is written to anyone's settings. The
 * hook is left out when the settings Claude Code reads there already run it (two hooks would hand
 * each reply over twice), and the statusline when they set one (the founder's own stays).
 * The appended system prompt is the session's brief, or for a session started without one (a switch)
 * the office-tag rules alone: once per session, surviving /compact, so each message need carry only its tag.
 */
export function hookSettings(cwd: string, systemPrompt = withInboxPath(OFFICE_TAG_RULES)): string[] {
  const config = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const files = [join(config, "settings.json"), join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")]
    .flatMap((f) => (existsSync(f) ? [readFileSync(f, "utf8")] : []));
  const inbox = `INBOX_URL=${quote(serviceUrl())} ${quote(INBOX_BIN)}`;
  const hook = [{ hooks: [{ type: "command", command: `${inbox} hook claude` }] }];
  const settings = {
    ...(files.some((text) => /\bhook claude\b/.test(text)) ? {} : { hooks: { SessionStart: hook, UserPromptSubmit: hook, Stop: hook } }),
    ...(files.some((text) => /"statusLine"/.test(text)) ? {} : { statusLine: { type: "command", command: `${inbox} statusline` } }),
  };
  return [...(Object.keys(settings).length ? ["--settings", JSON.stringify(settings)] : []), "--append-system-prompt", systemPrompt];
}

/**
 * Claude's flags to resume conversation `id` under the brief this launch passes. Claude records a conversation's system
 * prompt on its first request and sends that record on every later request and resume, even when a later launch passes a
 * different appended prompt (`--system-prompt-snapshot`, on by default): resumed without `off`, a revived or moved session
 * would run on the brief it first started with and never read this one.
 */
export function resumeFlags(id: string): string[] {
  return ["--resume", id, "--system-prompt-snapshot", "off"];
}

/**
 * Start flags that carry a lead's brief: Claude takes it with its settings (hookSettings), Pi as its own appended system
 * prompt, Codex as its developer instructions (a config override: it has no appended prompt). A session started on talk
 * protocol v2 also gets the office's tools (`talkFlags`), and its brief drops today's tag rules: the tools say v2's once,
 * and its deliveries carry the `<office …>` tag. Codex shows no sign of giving its model a server's instructions
 * (codex-cli 0.156.1), so its v2 brief carries the office's rules itself. Codex's brief replaces any developer_instructions
 * in the person's own config.toml (DESIGN, Talk versions: known behaviour, kept).
 */
export function briefFlags(harness: Harness, cwd: string, brief: string, talk: 1 | 2 = 1): string[] {
  const v2 = withoutTagRules(briefArgument(brief));
  const argument = talk === 2 ? (harness === "codex" ? `${v2} ${briefArgument(OFFICE_RULES)}` : v2) : briefArgument(brief);
  const carried = harness === "claude" ? hookSettings(cwd, argument)
    : harness === "codex" ? ["-c", `developer_instructions=${tomlString(argument)}`] : ["--append-system-prompt", argument];
  return [...carried, ...talkFlags(harness, talk)];
}

/** A brief argument without today's tag rules, as written or with the inbox path. */
function withoutTagRules(argument: string): string {
  return [withInboxPath(OFFICE_TAG_RULES), OFFICE_TAG_RULES].map(briefArgument)
    .reduce((text, rule) => text.split(rule).join("").replace(/ {2,}/g, " ").trim(), argument);
}

export interface BriefsDeps {
  source: AgentSource | null;
  now: () => Date;
  repos: Repositories;
  teams: TeamStore;
  messages: Messages;
  pipelines: Pipelines;
  leadWatch: LeadWatch;
  crew: CrewTreeStore | null;
  standingHolds: (agent: WorldAgent) => string[];
  snapshot: () => WorldState;
  /** Who a calling session is in the office (the roster). */
  resolve: (session: SessionInput) => WorldAgent;
}

export class Briefs {
  private source: AgentSource | null;
  private now: () => Date;
  private repos: Repositories;
  private store: TeamStore;
  private messages: Messages;
  private pipelines: Pipelines;
  private leadWatch: LeadWatch;
  private crew: CrewTreeStore | null;
  private standingHolds: (agent: WorldAgent) => string[];
  private snapshot: () => WorldState;
  private resolve: (session: SessionInput) => WorldAgent;

  constructor(deps: BriefsDeps) {
    this.source = deps.source;
    this.now = deps.now;
    this.repos = deps.repos;
    this.store = deps.teams;
    this.messages = deps.messages;
    this.pipelines = deps.pipelines;
    this.leadWatch = deps.leadWatch;
    this.crew = deps.crew;
    this.standingHolds = deps.standingHolds;
    this.snapshot = deps.snapshot;
    this.resolve = deps.resolve;
  }

  /** The roots a team's lead role file is looked for in: git checkouts of the lead, the team and its lanes, then its other members. */
  roleRoots(team: Team, agents: ReadonlyArray<Pick<WorldAgent, "cwd" | "role">>): string[] {
    const lead = agents.find((a) => a.role === "lead");
    const cwds = [lead?.cwd, team.path, ...team.worktrees, ...agents.map((a) => a.cwd)];
    return [...new Set(cwds.flatMap((c) => (c ? [this.repos.checkout(c)?.top ?? []].flat() : [])))];
  }

  leadRoleProblem(team: Team, world: readonly WorldAgent[]): string | null {
    const setting = { text: team.leadRole ?? "", path: team.leadRolePath ?? "" };
    return setting.path ? roleFileProblem(setting, this.roleRoots(team, world.filter((a) => a.teamId === team.id))) : null;
  }

  mergeProblem(team: Team, world: readonly WorldAgent[]): string | null {
    const setting = { text: team.mergeInstruction ?? "", path: team.mergeInstructionPath ?? "" };
    return setting.path ? mergeFileProblem(setting, this.roleRoots(team, world.filter((a) => a.teamId === team.id))) : null;
  }

  /**
   * How to land work, for a brief: the team's merge instruction (text and file, read now) with the branch it
   * lands on when the team has one worktree to say it by. Empty when the team has none.
   */
  private mergeStart(team: Team, members: ReadonlyArray<Pick<WorldAgent, "cwd" | "role">>, lead: boolean): string {
    const setting = { text: team.mergeInstruction ?? "", path: team.mergeInstructionPath ?? "" };
    if (!setting.text && !setting.path) return "";
    const top = team.standing ? null : team.path && this.repos.checkout(team.path);
    return mergeBrief(team.name, setting, this.roleRoots(team, members), top ? this.repos.landing(top).name : null, lead);
  }

  /**
   * What a lead is told when it starts, for every start the office causes or sees: the founder's delegation rule,
   * the office's lead protocol (with its standing part for a standing team), then its team's own part (text and
   * role file, read now), which adds to the protocol, the founder's rule on a model's effort, and how the team lands work. The only place this is composed:
   * a new lead's system prompt, a takeover brief (switch.ts), `inbox team` and the notice sent to someone made lead
   * all take it from here.
   */
  leadStart(team: Team, members: ReadonlyArray<Pick<WorldAgent, "cwd" | "role">> = [], talk: 1 | 2 = 1): string {
    const own = { text: team.leadRole ?? "", path: team.leadRolePath ?? "" };
    return [leadBrief(team.name, team.standing, own, this.roleRoots(team, members), talk), effortRule(CLAUDE_MODELS), this.mergeStart(team, members, true)].filter(Boolean).join("\n");
  }

  /**
   * What `inbox team protocol` prints: the office's part of a lead's brief for the caller's team (a standing team's
   * with its standing part), and where the team's own part comes from, named rather than printed, so a team's own
   * command can run it and then follow its own file without reading that file twice. On no team, all of it.
   */
  protocol(me: Pick<WorldAgent, "role">, team: Team | null, leadName: string | null, talk: 1 | 2 = 1): string {
    const office = (standing: boolean) => (talk === 2 ? officePartV2(standing) : officePart(standing));
    if (!team) return withInboxPath([talk === 2 ? "You are on no team. A project's lead is given every part of this protocol but the last; a standing team's lead all of it." : "You are on no team. A project's lead is given the first part of this protocol; a standing team's lead both.", ...office(true)].join("\n"));
    const own = { text: team.leadRole ?? "", path: team.leadRolePath ?? "" };
    const whose = me.role === "lead" ? [] : [`You do not lead ${team.name}${leadName ? ` (${leadName} does)` : ""}: this is what its lead is told.`];
    return withInboxPath([...whose, ...office(team.standing), ownPartSources(team.name, own)].join("\n"));
  }

  /**
   * The same for an agent the office knows, or null when it does not lead a team. `cwd` is where its
   * new session runs when that is known better than the record (a takeover for a lead whose pane is gone).
   * It is worded for the talk protocol the agent reads now.
   */
  leadStartFor(agentId: string, cwd?: string | null, talk = this.messages.talkOf(agentId)): string | null {
    const state = this.snapshot();
    const agent = state.agents.find((a) => a.id === agentId);
    const team = agent?.role === "lead" && agent.teamId ? state.teams.find((t) => t.id === agent.teamId) : null;
    return team ? this.leadStart(team, [...(cwd ? [{ cwd, role: "lead" as const }] : []), ...state.agents.filter((a) => a.teamId === team.id)], talk) : null;
  }

  /** Tells someone just made lead what a lead is told (the office is not there to brief a session that is already running). */
  announceLead(agentId: string): void {
    // Only a team with a role of its own: the delegation rule and the office's lead protocol are in every `inbox team`, and
    // a notice for each lead the service appoints by itself would be noise.
    const team = this.snapshot().agents.find((a) => a.id === agentId)?.teamId;
    const set = team ? this.store.leadRoles.get(team) : null;
    const merge = team ? this.store.mergeInstructions.get(team) : null;
    if (!set?.text && !set?.path && !merge?.text && !merge?.path) return;
    const text = this.leadStartFor(agentId, null, 1);
    const v2 = this.leadStartFor(agentId, null, 2);
    if (!text || !v2) return;
    const notice = (said: string) => withInboxPath(`You are now the lead of your team. ${said}\nRun \`inbox team\` for your crew and what waits for you.`);
    // A message over MAX_TEXT is refused, and that lead would be told nothing. A team's own part that does not fit is left out
    // whole, never cut, and named with the command that prints it; so is the protocol, should it ever not fit alone.
    const { leadRole, leadRolePath, mergeInstruction, mergeInstructionPath, ...bare } = this.snapshot().teams.find((t) => t.id === team)!;
    const rest = (what: string) => `${what} too long for this message. Read it before you start: \`inbox team --brief\` prints it.`;
    const shorter = `${this.leadStart(bare)}\n${rest(`${bare.name}'s own part, which adds to the protocol above, is`)}`;
    const said = [text, shorter].find((t) => notice(t).length <= MAX_TEXT) ?? `${DELEGATION_RULE}\n${rest(`The office's lead protocol and ${bare.name}'s own part are`)}`;
    // Both briefs: it is typed in the talk version the agent reads when it is delivered, which may change before then.
    this.messages.notice(agentId, notice(said),
      { about: "lead", text: `You are now the lead of your team. ${v2}` });
  }

  /**
   * The team's crew worktrees for `inbox team`: for whoever works in one, its own (where, its dev server port and how to
   * start it); for the lead, each of them with who works there and its port, and how to finish one. Null when there is none
   * to say, so a team without crew worktrees reads as before.
   */
  private crewWorktreesLine(team: Team, me: WorldAgent, agents: readonly WorldAgent[], talk: 1 | 2 = 1): string | null {
    const crew = team.crewWorktrees ?? [];
    if (!crew.length) return null;
    const inside = (cwd: string | null | undefined, top: string) => !!cwd && (cwd === top || cwd.startsWith(`${top}/`));
    const server = (c: CrewWorktree) => {
      if (c.devPort === null) return "";
      const checkout = this.repos.checkout(c.path);
      const dev = checkout ? this.repos.devServer(checkout) : null;
      return `, dev server port ${c.devPort}${dev ? ` (${dev.env}=${c.devPort}${dev.command ? `, ${dev.command}` : ""}; ${devUrl(c.devPort, dev.previewBase)})` : ""}`;
    };
    const mine = crew.find((c) => inside(me.cwd, c.path));
    if (mine && me.role !== "lead") {
      return `Your worktree: ${mine.path}, your own${server(mine)}. Start your dev server there on that port, and open pages on it, never on another worktree's; ${mine.devPort === null ? "" : "it is in your pane's environment when the office opened your pane. "}Land your commits from here the way your team lands work.`;
    }
    if (me.role !== "lead") return null;
    const who = (c: CrewWorktree) => agents.filter((a) => a.teamId === team.id && inside(a.cwd, c.path)).map((a) => a.name).join(", ");
    const each = crew.map((c) => `${basename(c.path)} (${c.path}${who(c) ? `, ${who(c)}` : ", nobody there"}${server(c)})`);
    return `Crew worktrees: ${each.join("; ")}. Once one's work has landed: ${talk === 2 ? "crew_finish" : "inbox pane finish <slug>"}.`;
  }

  /**
   * What `inbox team` prints. `text` is everything, in reading order. `state` is what `inbox team` prints by default
   * (who the agent is, its team, its members, what waits for it, the pipeline line, the other teams, and where the rest
   * is); `brief` is the rest, which `inbox team --brief` prints: the role, merge instruction, crew guide and how to reach people;
   * `protocol` is what `inbox team protocol` prints (`protocol` above).
   */
  brief(session: SessionInput): TeamBrief {
    const me = this.resolve(session);
    const state = this.snapshot();
    const agents = new Map(state.agents.map((a) => [a.id, a]));
    const teams = new Map(state.teams.map((t) => [t.id, t]));
    const team = me.teamId ? teams.get(me.teamId) ?? null : null;
    // A session on talk v2 reads this through its team tool: tools, never commands.
    const talk = this.messages.talkOf(me.id);
    const v2 = talk === 2;
    // The name herdr knows each running agent by, which `herdr agent prompt` and `inbox say` also take.
    const herdrNames = new Map((this.source?.live() ?? []).flatMap((l) => (l.name ? [[l.paneId, l.name] as const] : [])));
    const status = (a: WorldAgent) => {
      const holds = this.standingHolds(a);
      const waiting = holds.length ? this.messages.waitingFor(a.id) : 0;
      const standing = holds.length ? `, the standing ${holds.join(" and ")} session: do not close it${waiting ? `; ${waiting} ${waiting === 1 ? "message waits" : "messages wait"} for it` : ""}` : "";
      const herdr = a.paneId ? herdrNames.get(a.paneId) : undefined;
      const known = herdr && herdr.toLowerCase() !== a.name.toLowerCase() ? ` (herdr ${herdr})` : "";
      return `${a.name}${known}${a.role === "lead" ? " (lead)" : ""}: ${a.stoppedWhy ? `stopped, ${a.stoppedWhy}` : `${a.status}${a.doing ? `, ${a.doing}` : ""}`}${standing}`;
    };
    const lines: string[] = [];
    const current: string[] = [];
    const rest: string[] = [];
    const put = (into: string[], line: string) => { lines.push(line); into.push(line); };
    put(current, `You are ${me.name} (${me.harness}${me.cwd ? `, ${me.cwd}` : ""}).`);
    for (const stall of this.leadWatch.all().filter((st) => st.blockingAgentIds.includes(me.id))) {
      const minutes = (iso: string) => Math.floor((this.now().getTime() - Date.parse(iso)) / 60_000);
      if (stall.leadLastSpokeAt) {
        put(current, `${stall.teamName}'s lead ${stall.leadName ?? ""} works outside herdr (a desktop session) and last spoke to the office ${minutes(stall.leadLastSpokeAt)} min ago: what you are waiting on from it has waited ${minutes(stall.since)} min. It is not replaced; it answers when it next takes a turn.`);
        continue;
      }
      put(current, `${stall.teamName} has no lead online${stall.leadName ? ` (${stall.leadName} is offline)` : ""}: what you are waiting on from it has waited ${Math.floor((this.now().getTime() - Date.parse(stall.since)) / 60_000)} min. The founder has been asked to make someone there lead.`);
    }
    if (!team) {
      put(current, "You are not on a project: you work straight for the founder.");
    } else {
      const lead = state.agents.find((a) => a.teamId === team.id && a.role === "lead");
      put(current, team.standing ? `Team: ${team.name}, a standing team.` : `Project: ${team.name}, in the worktree ${team.path} (branch ${team.branch ?? "unknown"}).`);
      const members = state.agents.filter((a) => a.teamId === team.id);
      const part = v2
        ? me.role === "lead" ? team.standing ? this.leadStart(team, members, 2) : `Your office name is ${me.name}. ${firstMate(this.leadStart(team, members, 2), 2)}`
          : `${lead ? lead.name : team.standing ? "Its lead" : "Its first mate"} leads it: take your work from them and report back to them (report), not to the founder.`
        : team.standing
        ? me.role === "lead" ? `${this.leadStart(team, state.agents.filter((a) => a.teamId === team.id))}\n${STANDING_CREW_START} Choose each member's harness and model by the founder's crew guide: \`inbox crew\`.\nDivide the work among your crew and keep them moving, and while the founder has not answered, continue with what does not depend on it and only prepare a recommendation, since only their answer is approval.` : `${lead ? lead.name : "Its lead"} leads it and divides the work; take yours from them.`
        : me.role === "lead" ? `Your office name is ${me.name}. ${firstMate(this.leadStart(team, state.agents.filter((a) => a.teamId === team.id)))}` : `${lead ? lead.name : "Its first mate"} is its first mate: take your work from them and report back with \`inbox say ${lead?.name ?? "NAME"} "…"\`, not to the founder.`;
      put(rest, v2 ? part : withInboxPath(part));
      // Its first line is the pipeline itself; the run and its steps follow, and `inbox pipeline status` shows them.
      const pipeline = this.pipelines.brief(team.id, me.id);
      const [pipelineLine = "", ...pipelineRest] = pipeline.split("\n");
      lines.push(pipeline);
      current.push(pipelineRest.length ? `${pipelineLine} Run and steps: ${v2 ? "pipeline_status" : inboxCommand("pipeline status")}` : pipelineLine);
      if (pipelineRest.length) rest.push(pipelineRest.join("\n"));
      // A lead has it in its role brief above; the crew is given it here.
      if (me.role !== "lead") {
        const merge = this.mergeStart(team, state.agents.filter((a) => a.teamId === team.id), false);
        if (merge) put(rest, withInboxPath(merge));
      }
      if (me.role === "lead" && !team.standing && this.crew) put(rest, this.crew.text({ tools: v2 }));
      if (team.purpose) put(rest, `Purpose: ${team.purpose}`);
      put(current, `On it: ${state.agents.filter((a) => a.teamId === team.id && a.id !== me.id).map(status).join("; ") || "just you"}.`);
      const crewLine = this.crewWorktreesLine(team, me, state.agents, talk);
      if (crewLine) put(current, v2 ? crewLine : withInboxPath(crewLine));
      const next = team.handsTo ? teams.get(team.handsTo) : null;
      put(rest, !next ? "Finished work is not handed to another team." : v2 ? `Finished work goes to ${next.name} (handoff).` : withInboxPath(`Finished work goes to ${next.name}: inbox handoff "title" --summary "what was done, where, how to check it"`));
    }
    const toReview = state.work.filter((w) => w.state === "in_review" && w.toTeamId === me.teamId);
    for (const w of toReview) {
      put(current, `To review: work ${w.id} "${w.title}" from ${agents.get(w.fromAgentId)?.name ?? "someone"}. Verdict: ${v2 ? "review" : withInboxPath(`inbox review ${w.id} accept|changes --notes "…"`)}`);
    }
    for (const w of state.work.filter((x) => x.fromAgentId === me.id)) {
      const where = teams.get(w.toTeamId)?.name ?? "a disbanded team";
      put(current, `Your handoff ${w.id} "${w.title}" to ${where}: ${w.state === "in_review" ? "under review" : w.state === "accepted" ? "accepted" : `changes requested${w.notes ? ` (${w.notes})` : ""}`}.`);
    }
    const others = state.teams.filter((t) => t.id !== team?.id);
    if (others.length) put(current, `Other projects and teams: ${others.map((t) => `${t.name}${t.purpose ? ` (${t.purpose})` : ""}`).join("; ")}.`);
    if (!v2) {
      put(rest, withInboxPath('Talk to anyone, agent or team, by name: inbox say NAME "text". Messages arrive in their terminal when they are free. Answer the founder with inbox say founder "text".'));
      current.push(withInboxPath("your brief: inbox team --brief · crew guide: inbox crew"));
    }
    const leadName = team ? state.agents.find((a) => a.teamId === team.id && a.role === "lead")?.name ?? null : null;
    return { agentId: me.id, text: lines.join("\n"), state: current.join("\n"), brief: rest.join("\n"), protocol: this.protocol(me, team, leadName, talk), talk: this.seat(me, team, state) };
  }

  /** Which office tools the agent gets (talk protocol v2): its role, and what its team has that some tools need. */
  private seat(me: WorldAgent, team: Team | null, state: WorldState): TalkSeat {
    if (!team) return { role: "lead", features: [] };
    const features: TeamFeature[] = [];
    const places = [team.path, ...team.worktrees, me.cwd].flatMap((p) => (p ? [this.repos.checkout(p) ?? []].flat() : []));
    if (places.some((c) => this.repos.devServer(c))) features.push("pages", "comments");
    if (team.handsTo || state.teams.some((t) => t.handsTo === team.id)) features.push("reviews");
    if (this.pipelines.teamView(team.id).protected) features.push("pipeline");
    if (team.standing) features.push("lanes");
    return { role: me.role === "lead" ? "lead" : "crew", features };
  }
}
