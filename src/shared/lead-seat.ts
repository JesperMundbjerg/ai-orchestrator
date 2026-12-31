// A lead's seat (agent-talk DESIGN D5, §3.5, build step 14): what a lead's tool surface allows, decided by plain code in
// a PreToolUse hook, never by the model. Its tools are exactly the founder's lead rule (DELEGATION_RULE): it delegates
// everything, with six exceptions:
//   - read-only research by a subagent: only the office's `research` agent, whose own tools are Read, Grep and Glob;
//   - a tiny mechanical change: Edit (no Write), at most TINY_LINES lines a side, no replace_all, of a file in its own
//     checkout (links followed) and never its git metadata, whose config and hooks name commands git runs;
//   - notes: Write and Edit of .md files in its own team's folder, which the office names (server/teamnotes.ts);
//   - landing and the checks: Bash runs one listed command only (git for landing, the checks, and the team's own check
//     and land commands and leadCommands from its orchestrator.json), read as one program's words with quotes respected: no chaining,
//     pipes, redirection, substitution or expansion outside quotes;
//   - its repository's own server (orchestrator.json mainServer): what it does, and a restart, by two exact commands;
//     the office's surface-check of a crew member's commit; its repository's leases, which only their lead may set; and
//     handing one of its team's page comments to another team;
//   - looking at the repository and its other worktrees: git commands judged flag by flag so they only read (git-reads.ts).
// It is a role fence, not a sandbox: what a listed command runs is the repository's own (its package scripts, its hooks).
// The office's tools run as they are: their side effects are keyed on Claude's tool_use id, which `inbox mcp` reads
// from each call's `_meta` (src/cli/mcp.ts), so no input is rewritten here. `dontAsk` with `allowedTools` (the host,
// sdk/claude-options.ts) stays the outer wall; this hook also runs inside subagents.
// Ported from my own prototype (agent-talk proto/lead-seat.ts); the command reading and the edit check are adapted from
// infinitary (THIRD_PARTY_NOTICES.md).
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AgentDefinition, HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { GIT_READS, GIT_READS_SAID, gitRead } from "./git-reads.ts";
import { LEASE_RESOURCES } from "./leases.ts";
import { COMMENT_ID } from "./pagecomments.ts";
import { INBOX_BIN } from "./pipeline-cli.ts";
import type { ProjectAdapter } from "./types.ts";

/** The most lines a lead's own Edit may replace or write, a side. */
export const TINY_LINES = 12;

/** The one subagent a lead may use: it reads and reports, and has no tool that writes or runs anything. */
export const RESEARCH_AGENT: AgentDefinition = {
  description: "Read-only research for the lead: read code, docs, logs or a downloaded repository; check facts or policies. Reports findings; never edits or runs anything.",
  tools: ["Read", "Grep", "Glob"],
  prompt: "You research for your lead and only read. Answer with the findings, briefly, with file paths and line numbers.",
  model: "haiku",
};

/** Commands every lead may run: git for landing and for a tiny change, and the office's own checks. */
export const LEAD_COMMANDS: readonly string[] = [
  "git status", "git diff", "git log", "git show", "git fetch", "git add", "git commit", "git merge", "git rebase", "git push",
  "npm run typecheck", "npm test", "npm run build",
];

/**
 * The office's commands a lead may run, each exactly as it stands with nothing after it: the state of its repository's own
 * server, and a restart of it, which the office takes from that repository's lead only. By full path: a session need not
 * have `inbox` on its search path.
 */
export const LEAD_INBOX: readonly string[] = [`${INBOX_BIN} server status`, `${INBOX_BIN} server restart`];

/** The office's check of a commit against its crew member's Writes line, which a lead makes before it lands one: it reads, and takes arguments. */
export const SURFACE_CHECK = `${INBOX_BIN} surface-check`;

/**
 * A repository's leases as its lead runs them: a look, how many may hold one, how long, and taking one back. Never
 * acquire, release, leave or renew, since a lead renders nothing. Whether the caller leads that repository is the office's
 * to say (server/leases.ts), whatever `--repo` names.
 */
export const LEAD_LEASES: readonly string[] = ["status", "capacity", "limit", "revoke"].map((action) => `${INBOX_BIN} lease ${action}`);

const LEASE_FORMS = `${INBOX_BIN} lease status ${LEASE_RESOURCES.join("|")}, capacity ${LEASE_RESOURCES.join("|")} N, limit ${LEASE_RESOURCES.join("|")} --minutes N, or revoke ${LEASE_RESOURCES.join("|")} --reason "…" [--holder NAME], each also with --repo PATH or --json`;

/**
 * Whether the words after `lease` are one of those forms: every flag is on its action's list, given once and with its value, and
 * numbers are plain whole ones. `--session` and `--harness`, which would speak for another agent, are on none.
 */
function leaseForm([action, resource, ...rest]: readonly string[]): boolean {
  if (!(LEASE_RESOURCES as readonly string[]).includes(resource ?? "")) return false;
  const whole = (word: string | undefined) => /^[1-9][0-9]{0,3}$/.test(word ?? "");
  if (action === "capacity" && !whole(rest.shift())) return false;
  const own = action === "limit" ? ["--minutes"] : action === "revoke" ? ["--reason", "--holder"] : [];
  const given = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]!;
    if (given.has(flag)) return false;
    if (flag === "--json") { given.set(flag, ""); continue; }
    const value = rest[++i];
    if (![...own, "--repo"].includes(flag) || !value?.trim() || value.startsWith("-")) return false;
    given.set(flag, value);
  }
  return action === "limit" ? whole(given.get("--minutes")) : action !== "revoke" || given.has("--reason");
}

/**
 * Handing a page comment to another team, the one comment command a lead's shell runs: a lead whose tool server started
 * before the `comment` tool had it moves one with this. Whose comment it is stays the office's to say
 * (server/pagecomments.ts move).
 */
export const LEAD_MOVE = `${INBOX_BIN} comment move`;

const MOVE_FORM = `${LEAD_MOVE} ID --team NAME-OR-ID --note "why"`;

/** Whether the words after `comment move` are that form and nothing else: the comment, then its two flags once each. */
function moveForm([id, ...rest]: readonly string[]): boolean {
  if (!COMMENT_ID.test(id ?? "") || rest.length !== 4) return false;
  const flags = new Map([[rest[0], rest[1]], [rest[2], rest[3]]]);
  return ["--team", "--note"].every((flag) => { const value = flags.get(flag); return !!value?.trim() && !value.startsWith("-"); });
}

/** What the office itself lists for every lead's shell beyond git and the checks: what a session started before one was listed lacks. */
export const LEAD_OFFICE: readonly string[] = [...LEAD_INBOX, SURFACE_CHECK, ...LEAD_LEASES, LEAD_MOVE];

/**
 * What a lead's session has in its environment: git leaves out what it would only do by the way under a lock. A status
 * otherwise refreshes the worktree's index, and a crew member's commit there fails while that holds the lock.
 */
export const LEAD_ENV: Readonly<Record<string, string>> = { GIT_OPTIONAL_LOCKS: "0" };

/**
 * A lead's built-in tools: reads, the research subagent, a tiny Edit, the landing shell, and stopping a command that shell
 * runs in the background (claude's TaskStop reaches only what its own session started). Write is for its notes only.
 */
export const LEAD_TOOLS: readonly string[] = ["Read", "Grep", "Glob", "Agent", "Edit", "Write", "Bash", "TaskStop"];

/** The largest note a lead may write, in bytes. */
export const NOTE_BYTES = 200_000;

/** Outside quotes, what could run a second program, redirect, substitute or expand: a command holding one is refused. */
const SHELL_OPERATORS = ";&|<>()$`\\\n\r";

/**
 * The words of a command line that runs one program, or undefined when it would do more: a shell operator, an expansion
 * or a second line outside quotes. Single quotes keep everything; double quotes keep all but `$`, a backtick and a
 * backslash, which end the read. Globs, `~` and braces stay: as a git ref or a path they are only arguments.
 * Adapted from infinitary's `singleCommandWords` (src/core/policy/actionKinds.ts), whose task commands needed none of those.
 */
export function singleCommandWords(line: string): string[] | undefined {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: "'" | '"' | undefined;
  for (const char of line) {
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === "$" || char === "`" || char === "\\") return undefined;
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      continue;
    }
    if (char === " " || char === "\t") {
      if (started) words.push(word);
      word = "";
      started = false;
      continue;
    }
    if (SHELL_OPERATORS.includes(char)) return undefined;
    word += char;
    started = true;
  }
  if (quote) return undefined;
  if (started) words.push(word);
  return words.length > 0 ? words : undefined;
}

/**
 * Whether a shell would make other words of `line` than `singleCommandWords` read from it, which matters where the seat
 * judges an office command by its words: braces or a glob outside quotes can add any word, `--session` to speak for
 * another agent among them; a `~`, `=` or `^` starting a word (a `~` after `=` or `:` too) is replaced, and after a `#`
 * starting one the shell reads nothing. Quoted, each is taken as it stands. `$'…'` needs no case here: a `$` outside
 * quotes is refused as an operator. Only for a line `singleCommandWords` took, whose quotes are closed. Git reads are
 * judged by their own rule (git-reads.ts), and the project's and landing commands run with any arguments.
 */
function shellExpands(line: string): boolean {
  return /[{}*?[]|(^|[ \t])[~=^#]|[=:]~/.test(line.replace(/'[^']*'|"[^"]*"/g, "Q"));
}

/** The real path of `path`, or of its nearest existing ancestor joined with the rest, so a new name under a link out is out. */
function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : resolve(realOf(parent), relative(parent, path));
  }
}

/**
 * Whether an edit of `path` (absolute, or relative to `cwd`) stays inside the checkout at `cwd`, links followed, and
 * outside its git metadata. A `~` path is refused whole: the tool expands it its own way. A linked worktree's metadata
 * lives in the main checkout's `.git`, outside it. Adapted from infinitary's `editsInside` and `outsideWorkingCopy`
 * (src/core/policy/actionKinds.ts, src/core/session/fencedReads.ts).
 */
export function editsInside(cwd: string, path: string): boolean {
  if (path === "~" || path.startsWith("~/") || path.startsWith(`~${sep}`)) return false;
  const root = realOf(resolve(cwd));
  const target = realOf(isAbsolute(path) ? path : resolve(cwd, path));
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  return !rel.split(sep).includes(".git");
}

/**
 * Why a lead may not write `path` as a note in `folder`, or null when it may. The path must be in the folder as it is
 * written, without `..`, and nothing from the folder down may be a link, a dangling one included (a write through it would
 * make its target): so the real path is the one that was read here, for a file not there yet too. The pipeline takes a
 * note as evidence by the same rule (pipelines/store.ts).
 */
export function noteRefused(folder: string, path: unknown): string | null {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) return "give the file's full path";
  if (path.split(sep).includes("..")) return "a path with .. is not taken";
  const real = join(realOf(dirname(folder)), basename(folder));
  const rel = [folder, real].map((f) => relative(f, path)).find((r) => r && r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r));
  if (!rel) return "this file is not in it";
  const parts = rel.split(sep);
  if (parts.some((p) => p.startsWith("."))) return "a hidden file or folder is not a note";
  if (!rel.endsWith(".md")) return "a note's name ends in .md";
  let at = real;
  for (const [i, part] of ["", ...parts].entries()) {
    at = join(at, part);
    let found;
    try {
      found = lstatSync(at);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null; // Nothing there, so nothing below it either.
      return "the office could not check this path";
    }
    if (found.isSymbolicLink()) return `${basename(at)} is a link`;
    if (i < parts.length ? !found.isDirectory() : !found.isFile() || found.nlink > 1) return `${basename(at)} is not an ordinary ${i < parts.length ? "folder" : "file"}`;
  }
  return null;
}

/** How large a note is after this Write or Edit, in bytes. */
function noteSize(tool: string, input: Record<string, unknown>): number {
  if (tool === "Write") return Buffer.byteLength(String(input.content ?? ""));
  let text = "";
  try { text = readFileSync(String(input.file_path), "utf8"); } catch { /* a new file */ }
  const old = String(input.old_string ?? "");
  const times = !old ? 1 : input.replace_all ? text.split(old).length - 1 : 1;
  return Buffer.byteLength(text) + times * (Buffer.byteLength(String(input.new_string ?? "")) - Buffer.byteLength(old));
}

/**
 * The team's own commands, from its orchestrator.json: each check (by tier), the land command's `publish` and `setup`,
 * and its `leadCommands` (which are neither a check nor landing), a check written as `a && b` split into its commands. One that would still chain is left out, since the
 * policy refuses it anyway.
 */
export function teamCommands(adapter: Pick<ProjectAdapter, "checks" | "land" | "leadCommands"> | null): string[] {
  if (!adapter) return [];
  const declared = [...Object.values(adapter.checks ?? {}), adapter.land?.publish, adapter.land?.setup];
  const out = declared.flatMap((c) => (typeof c === "string" ? c.split("&&") : [])).concat(adapter.leadCommands ?? []).map((c) => c.trim().replace(/\s+/g, " "));
  return [...new Set(out.filter((c) => c && singleCommandWords(c) && !LEAD_COMMANDS.includes(c)))];
}

/** The same commands as permission rules, for `allowedTools` under `dontAsk` (anything else is refused there too). */
export const leadBashRules = (extra: readonly string[] = []): string[] => [...[...LEAD_COMMANDS, ...GIT_READS, SURFACE_CHECK, ...LEAD_LEASES, LEAD_MOVE, ...extra].map((c) => `Bash(${c}:*)`), ...LEAD_INBOX.map((c) => `Bash(${c})`)];

/** Every tool a lead's seat names as allowed: its built-in tools with the shell narrowed to its commands, and the office's tools. */
export const leadAllowedTools = (officeTools: readonly string[], extra: readonly string[] = []): string[] =>
  [...new Set([...LEAD_TOOLS.filter((t) => t !== "Bash"), ...leadBashRules(extra), ...officeTools])];

/**
 * `startedWithout`: an office command (`LEAD_OFFICE`) this session's claude was started without, so its own allowed list lacks
 * it and the hook has to say yes.
 */
export type LeadVerdict = { allow: true; startedWithout?: string } | { allow: false; reason: string };

const lines = (s: unknown) => (typeof s === "string" && s.length ? s.split("\n").length : 0);

/** Whether `words` run `command` (a listed command's own words), with any arguments after. */
const runs = (words: readonly string[], command: string) => {
  const own = singleCommandWords(command) ?? [];
  return own.length > 0 && own.every((w, i) => words[i] === w);
};

/** Landing is the lead's: said with every refused command, since a lead told only to delegate handed its landing to crew. */
const LANDING = "Never hand landing to crew: only the run's lead can deliver.";

/** How a session gets what its claude was started without: only a claude started since has it, and nothing starts a running one again. */
const STARTED_ANEW = "An office restart does not change that. A lead started from now on has it, and so has this one once its claude starts again, as it does after a restart of the Mac. Until then tell the founder what waits for it.";

/** Said when what a session's claude was started with lacks a command it could run now. */
const STARTED_BEFORE = (what: string) => `This session started before ${what} allowed this command, and a session keeps the commands it started with. ${STARTED_ANEW}`;

/**
 * Why a command the seat does not list is refused, and what the lead can do about it. `now` reads the project's commands
 * as its orchestrator.json has them now: one listed there since the session started is still refused, because a session
 * keeps the commands it started with.
 */
function unlisted(words: readonly string[], extra: readonly string[], now: () => readonly string[]): string {
  if (now().some((c) => runs(words, c))) {
    return `${STARTED_BEFORE("its project's orchestrator.json")} ${LANDING}`;
  }
  const own = extra.length ? `and this project's own: ${extra.join(", ")}` : "and this project lists none of its own";
  return `A lead's seat runs only ${LEAD_COMMANDS.join(", ")}; ${GIT_READS_SAID}; ${LEAD_INBOX.join(" and ")}, with nothing after them; ${SURFACE_CHECK}; ${LEASE_FORMS}; ${MOVE_FORM}; ${own}. A project adds its land command as land.publish in orchestrator.json, and other commands for its lead under leadCommands there. Delegate other work. ${LANDING}`;
}

/**
 * The policy, as a pure function: a tool's name and input in, a verdict out. `cwd` is the lead's checkout, `extra` the
 * team's own commands as the session started with them. `now` reads them again, only to word a refusal: it never allows.
 * `lacks` is what the session's claude was started without, of what the office itself lists for a lead now: a `LEAD_OFFICE`
 * command, `git -C` for the reading git commands, or `Write`. `notes` is its team's folder as the office has it now, or null.
 */
export function leadPolicy(tool: string, input: Record<string, unknown>, cwd: string, extra: readonly string[] = [], now: () => readonly string[] = () => [], lacks: readonly string[] = [], notes: string | null = null): LeadVerdict {
  if (tool === "Agent" || tool === "Task") {
    return input.subagent_type === "research" ? { allow: true }
      : { allow: false, reason: "Only the research subagent (read-only) works for a lead; delegate anything else to crew." };
  }
  const allowedNotes = notes ? ` It writes notes itself: .md files in its team's folder ${notes}, at most ${NOTE_BYTES / 1000} kB each` : "";
  // An edit in its own checkout is judged as one; any other is a note or nothing.
  if (tool === "Write" || (tool === "Edit" && !(typeof input.file_path === "string" && editsInside(cwd, input.file_path)))) {
    const what = tool === "Write" ? "A lead writes no new files." : "A lead edits only files in its own checkout, never its git metadata.";
    if (!notes) return { allow: false, reason: `${what} Delegate it.` };
    const why = noteRefused(notes, input.file_path) ?? (noteSize(tool, input) > NOTE_BYTES ? "this one would be larger" : null);
    if (why) return { allow: false, reason: `${what}${allowedNotes} (${why}). Delegate anything else.` };
    if (lacks.includes(tool)) {
      return { allow: false, reason: `This session started before leads could write notes, and a session keeps the tools it started with. ${STARTED_ANEW}` };
    }
    return { allow: true };
  }
  if (tool === "Edit") {
    if (input.replace_all) return { allow: false, reason: "A lead's change is tiny: no replace_all. Delegate it." };
    if (Math.max(lines(input.old_string), lines(input.new_string)) > TINY_LINES) {
      return { allow: false, reason: `A lead's change is tiny (at most ${TINY_LINES} lines a side). Delegate it.` };
    }
    return { allow: true };
  }
  if (tool === "MultiEdit" || tool === "NotebookEdit") return { allow: false, reason: "A lead writes no new files. Delegate it." };
  if (tool === "Bash") {
    const line = String(input.command ?? "").trim();
    const words = singleCommandWords(line);
    if (!words) return { allow: false, reason: "One command at a time, with no chaining, pipes, redirection, substitution or expansion outside quotes." };
    if ([...LEAD_COMMANDS, ...extra].some((c) => runs(words, c))) return { allow: true };
    const inbox = LEAD_INBOX.find((c) => runs(words, c) && words.length === singleCommandWords(c)!.length) ?? (runs(words, SURFACE_CHECK) ? SURFACE_CHECK : undefined);
    const lease = LEAD_LEASES.find((c) => runs(words, c));
    const move = runs(words, LEAD_MOVE) ? LEAD_MOVE : undefined;
    if ((inbox || lease || move) && shellExpands(line)) return { allow: false, reason: "Put that value in quotes: outside them the shell would make other words of it than the ones judged (braces, * ? [, or a ~, =, ^ or # starting a word). In plain quotes it is taken as it stands." };
    if (lease && !leaseForm(words.slice(2))) return { allow: false, reason: `A lead runs its repository's leases only as ${LEASE_FORMS}; numbers are whole.` };
    if (move && !moveForm(words.slice(3))) return { allow: false, reason: `A lead hands a page comment on only as ${MOVE_FORM}: the comment's id first, those two flags and no other, with the team and the note in quotes when they hold more than one word.` };
    const office = inbox ?? lease ?? move;
    if (office) return lacks.includes(office) ? { allow: true, startedWithout: office } : { allow: true };
    const read = gitRead(words, cwd);
    if (read?.allow && lacks.includes("git -C")) return { allow: false, reason: STARTED_BEFORE("the office") };
    return read ?? { allow: false, reason: unlisted(words, extra, now) };
  }
  return { allow: true };
}

/**
 * The policy as a PreToolUse hook: a refusal denies the call with its reason; anything else gives no decision, so the
 * seat's own rules (`dontAsk`, `allowedTools`) still decide. The one yes is for an office command listed since its claude was
 * started: under `dontAsk` a call a hook approves runs, while claude's deny and ask rules and any other hook's refusal still
 * win (its documentation: agent-sdk/permissions, hooks "PreToolUse decision control"). Registered with no matcher and to fail closed (the host).
 */
export function leadHook(cwd: string, extra: readonly string[] = [], now?: () => readonly string[], lacks?: readonly string[], notes: () => string | null = () => null): HookCallback {
  return async (hookInput) => {
    if (hookInput.hook_event_name !== "PreToolUse") return {};
    const v = leadPolicy(hookInput.tool_name, (hookInput.tool_input ?? {}) as Record<string, unknown>, cwd, extra, now, lacks, notes());
    if (v.allow && !v.startedWithout) return {};
    if (v.allow) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: `The office lists ${v.startedWithout} for every lead since this session started.` } };
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: v.reason } };
  };
}
