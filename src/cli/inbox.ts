// `inbox` — the agent protocol from any shell. An agent in any harness can submit review
// items, report activity and collect replies; the session is identified from the harness's
// environment (or the herdr pane) so no setup is needed per conversation.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { openPane } from "./pane.ts";
import { pipelineCommand, deliveryBinding, telemetryLogCommand, landReportCommand } from "./pipeline.ts";
import { installHooksCommand } from "./pipeline-hooks.ts";
import { detailFor, HELP, topicNames } from "./help.ts";
import { leaseArgs, leaseCommand } from "./lease.ts";
import { metricsCommand } from "./metrics.ts";
import { acknowledge, AGENT_WAIT_MS, call, createAgentClient, fetchReplies, formatReply, get, reachable, serviceUrl } from "../shared/agent-client.ts";
import { uploadMedia } from "../shared/card-media.ts";
import { lengthHints, shownLine } from "../shared/decision.ts";
import { modelLabel } from "../shared/models.ts";
import { parsePage } from "../shared/pages.ts";
import { limit } from "../shared/patience.ts";
import { projectRoot } from "../shared/project.ts";
import { AGENT_COMMENT_STATUSES, CARD_MEDIA_MAX, CARD_OPTIONS_MAX, isPlanKind, type PageComment, type PageCommentThread, type ThreadEntry } from "../shared/pagecomments.ts";
import { changedFiles, parseWrites, strayFiles } from "../shared/surface.ts";
import type { AgentSwitch, CrewStarted, CrewWorktreeMade, StandingLane, EvidenceInput, Item, ItemMessage, ItemType, Message, Page, PendingMessage, PendingReply, ProjectServerState, SessionInput, SubmitInput, SubmitResult, Team, TeamBrief, UnlandedAnswer, UnlandedWork, Work } from "../shared/types.ts";

/** The full rules for page comments, said once here; each comment message points to this. */
/** What a question to the page looks like: what, why, gain and architecture, each in a few words, as for decide. */
export const ASK_EXAMPLE = 'inbox comment ask ID "What: label the orbit in km or in Earth radii? Why: the comment says the number means nothing. Gain: readers can compare it with Earth. Architecture: no change, one string per language."';

export const COMMENT_HELP = `inbox comment — close the loop on a page comment the office gave you (a message headed [Page comment ID])

  inbox comment working ID        say you started on it, also on one sent back (it says working already)
  inbox comment fixed ID --commit SHA --note "how it was fixed" [--explain "the fuller how"] [--url URL]
  inbox comment declined ID --note "why" [--explain "more"]
  inbox comment answered ID --note "the answer" [--explain "more"]
  inbox comment ask ID "question" ask the page about it, stating what, why, gain and architecture, as for decide:
    ${ASK_EXAMPLE}
  inbox comment reply ID "text" [--image FILE]...  add to the comment's conversation; its status does not move
  inbox comment move ID --team NAME-OR-ID --note "why"  the lead hands one their team should not have to another team
  inbox comment show ID           its status and its whole conversation, oldest first
  inbox comment unread ID         newer word about it that you have not read, whole; exits 3 when there was some

${detailFor("cards")}

The rules:
  - Push the fix to the team's integration branch (such as origin/dev) first, then say it is fixed.
  - fixed needs --commit (the SHA you pushed) and --note (one plain line of at most 120 characters on what changed,
    in words the founder understands). One id per call, so each comment gets its own note and commit.
  - A fixed comment stays "working" until its commit is on the integration branch, and turns fixed by itself within
    seconds of the commit reaching it. If the team has no integration branch, it turns fixed at once.
  - --explain is the fuller explanation of how it was fixed (or why declined, or the answer at length), shown in the
    comment's conversation under the short --note; lists keep showing the note. Use it when one line is not enough.
  - --url is where to see the fix when that is not the page's own "Open to check" URL.
  - declined needs --note: say why it will not be fixed. A decline (and an answer) stays on the founder's page until he
    has read it: his OK closes it for good; if he disagrees, the same comment comes back to you (working, with his note).
  - answered needs --note, the answer itself, for a comment that asks a question and needs no change (no commit). The page
    shows it as the answer, not as fixed and not as an error. If the answer is still unclear, the founder sends the same
    comment back (working, with their note); answer it again.
  - ask puts a question to the page. The comment says "asked" until the page answers; the answer reaches you as a
    message on the same id, and the comment is working again.
  - Each comment is a conversation the founder reads on his page: every status, question, answer and verdict is an
    entry in it. He may reply on it; a reply reaches you as a message on the same id. reply answers him without
    closing anything.
  - The page that sent a comment is told of each status. It may edit or withdraw the comment: an edit or a
    withdrawal reaches you as a follow-up message on the same id; a withdrawal means stop work on it.
  - If the founder finds a fix still wrong, the same comment reopens (working) with their note; fix it again.
  - fixed is refused while newer word about the comment, the founder's or your lead's, waits unread for you. The refusal
    is that word, whole. Read it, and give the same command again if your work still answers it. A script that lands a
    comment's fix asks first with unread, before it lands.
  - A comment is closed once fixed, declined, answered or withdrawn; marking it differently then is refused. Only the
    team's lead can set a fixed one back, until the founder has judged it: inbox comment working ID --note "why". The
    founder reads the reason on the comment as the lead's word.
  - move is for a comment another team does the work on. Only the lead of the comment's team may; the new team's lead
    gets the comment, its conversation and your note, and from then on only that team replies, asks and marks. Not while
    it is held, closed, waiting for the founder's verdict or answer, or for a commit to land. The founder reads the note.`;

const OPTIONS = {
  option: { type: "string", multiple: true },
  purpose: { type: "string" },
  recommend: { type: "string" },
  request: { type: "string" },
  context: { type: "string" },
  fixed: { type: "string" },
  limitations: { type: "string" },
  check: { type: "string" },
  preview: { type: "string" },
  page: { type: "string", multiple: true },
  look: { type: "string", multiple: true },
  viewport: { type: "string" },
  setup: { type: "string" },
  screenshot: { type: "string", multiple: true },
  video: { type: "string", multiple: true },
  marker: { type: "string", multiple: true },
  also: { type: "string" },
  url: { type: "string", multiple: true },
  key: { type: "string" },
  task: { type: "string" },
  blocking: { type: "boolean" },
  nonblocking: { type: "boolean" },
  json: { type: "string" },
  next: { type: "string" },
  summary: { type: "string" },
  run: { type: "string" }, base: { type: "string" }, candidate: { type: "string" }, checkout: { type: "string" },
  revision: { type: "string" }, round: { type: "string" }, select: { type: "string", multiple: true },
  report: { type: "string", multiple: true }, "exit-code": { type: "string" }, "on-base": { type: "boolean" }, complete: { type: "boolean" }, "work-round": { type: "string" },
  "client-id": { type: "string" }, operation: { type: "string" }, repo: { type: "string" }, ref: { type: "string" },
  delivery: { type: "string" }, node: { type: "string" }, reason: { type: "string" }, team: { type: "string" }, kind: { type: "string" }, since: { type: "string" },
  to: { type: "string" },
  work: { type: "string" },
  cwd: { type: "string" },
  worktree: { type: "string" },
  shared: { type: "boolean" }, rule: { type: "string" }, slug: { type: "string" },
  force: { type: "boolean" },
  path: { type: "string" },
  notes: { type: "string" },
  note: { type: "string" },
  explain: { type: "string" },
  ack: { type: "boolean" },
  interim: { type: "boolean" },
  settles: { type: "boolean" },
  fyi: { type: "boolean" },
  urgent: { type: "boolean" },
  brief: { type: "boolean" },
  verbose: { type: "boolean" },
  thread: { type: "string" },
  harness: { type: "string" },
  model: { type: "string" },
  effort: { type: "string" },
  "all-from": { type: "string" }, "no-handoff": { type: "boolean" },
  role: { type: "string" }, "role-file": { type: "string" },
  merge: { type: "string" }, "merge-file": { type: "string" },
  session: { type: "string" },
  handle: { type: "string" },
  help: { type: "boolean", short: "h" },
  writes: { type: "string", multiple: true }, commit: { type: "string" },
  image: { type: "string", multiple: true },
  all: { type: "boolean" }, last: { type: "string" },
  title: { type: "string" }, caption: { type: "string", multiple: true },
} as const;

type Flags = ReturnType<typeof parseArgs<{ allowPositionals: true; options: typeof OPTIONS }>>["values"];
let flags: Flags = {};
/** The flags in the order given, so each --look belongs to the --page before it. */
type FlagOrder = Array<{ name: string; value: string | undefined }>;
let order: FlagOrder = [];
const flagOrder = (tokens: ReturnType<typeof parseArgs<{ allowPositionals: true; options: typeof OPTIONS; tokens: true }>>["tokens"]): FlagOrder =>
  tokens.flatMap((t) => (t.kind === "option" ? [{ name: t.name, value: t.value }] : []));

function session(): SessionInput {
  const cwd = process.cwd();
  if (flags.harness && flags.session) return { harness: flags.harness as SessionInput["harness"], sessionId: flags.session, cwd };
  if (process.env.CLAUDE_CODE_SESSION_ID) return { harness: "claude", sessionId: process.env.CLAUDE_CODE_SESSION_ID, cwd };
  if (process.env.CODEX_THREAD_ID) return { harness: "codex", sessionId: process.env.CODEX_THREAD_ID, cwd };
  if (process.env.HERDR_PANE_ID) return { paneId: process.env.HERDR_PANE_ID, cwd };
  // Pi's bash tool gives its commands the session's file: a Pi the office runs itself has no pane to go by.
  if (process.env.PI_SESSION_FILE) return { harness: "pi", sessionId: process.env.PI_SESSION_FILE, cwd };
  throw new Error("cannot tell which agent session this is: run inside Claude Code, Codex, Pi or a herdr pane, or pass --harness and --session");
}

/**
 * What `inbox pane` and `inbox team checkout` say of the crew worktree they made: where, on what branch from what, and its
 * dev server port (in the pane's environment when `pane`; otherwise to be given on the command line).
 */
export function crewWorktreeText(made: CrewWorktreeMade, pane: boolean): string {
  const dev = made.devServer;
  const port = !dev ? "" : `; its dev server's port is ${dev.port}${pane ? ` (${dev.env}=${dev.port} in its pane)` : ` (start it with ${dev.env}=${dev.port})`}${dev.command ? `, started with ${dev.command}` : ""}, at ${dev.url}`;
  return `worktree ${made.path} on branch ${made.branch}${made.base ? ` from ${made.base}` : ""}, one of your team's${port}; inbox pane finish ${made.branch.replace(/^worktree-/, "")} removes it once its work has landed`;
}

/**
 * What `inbox crew start` says of the member it started: its name, where it runs (a session in the office, `sdk:<record
 * id>`, or a herdr pane), on what, in which worktree, and the thread its task went on.
 */
export function crewStartedText(s: CrewStarted): string {
  const where = s.paneId.startsWith("sdk:") ? `as a session in the office (handle ${s.paneId})` : `in herdr (pane ${s.paneId})`;
  const tools = s.talk === 2 ? ", with the office's tools" : "";
  const place = s.worktree ? crewWorktreeText(s.worktree, !s.paneId.startsWith("sdk:")) : "your own checkout, shared with you";
  return [
    `Started ${s.name} ${where}: ${s.model}, ${s.effort} effort, in ${s.harness}${tools}.`,
    `It works in ${place}.`,
    `Its task went as your message on thread ${s.thread}, with its Writes line, delivered once it is ready: no herdr agent prompt.`,
    `inbox say ${s.name} reaches it; once its work has landed, inbox crew finish ${s.name}.`,
  ].join("\n");
}

/** What `inbox team` prints: the state by default, the role and crew body with --brief. A service that does not split the brief gives all of it. */
export function teamText(brief: TeamBrief, wantBrief: boolean): string {
  if (wantBrief) return brief.brief ?? brief.text;
  return brief.state ?? brief.text;
}

/** The answer to `inbox say`: one short line, with the long explanation of a queued message only under --verbose. */
export function sayAnswer(message: Pick<Message, "toFounder" | "deliveries" | "fyi" | "urgent">, to: string, verbose: boolean): string {
  if (message.toFounder && message.deliveries.length) return `Sent on ${to}, and shown to the founder.`;
  if (message.toFounder) return verbose ? "Shown to the founder: it shows in your panel in the office." : "Shown to the founder.";
  const offline = [...new Set(message.deliveries.flatMap((d) => d.offline ?? []))];
  if (offline.length) {
    const queued = `Queued: ${offline.join(" and ")} ${offline.length === 1 ? "is" : "are"} offline.`;
    return verbose ? `${queued} It waits until they are back. If it holds you up for long, the founder is asked to make someone else lead, unless the lead works from a desktop session, which is never replaced.` : queued;
  }
  const waits = message.deliveries.flatMap((d) => d.waits ?? []);
  if (waits.length) return `Sent to ${to}. ${waits.map((w) => `${w}.`).join(" ")}`;
  if (message.urgent) return `Sent to ${to}, urgent: a running turn reads it when its current tool calls end.`;
  if (message.fyi) return `Sent to ${to}, to read with their next turn: within 9 minutes, or, once they have been quiet for an hour, when something else starts one.`;
  const sent = `Sent to ${to}.`;
  return verbose ? `${sent} It is typed into their terminal once they are free (${message.deliveries.length} ${message.deliveries.length === 1 ? "agent" : "agents"}).` : sent;
}

/** What an agent does while the founder has not answered: other work goes on, and a recommendation is only prepared, never taken as their answer. */
export function whileWaiting(type: ItemType, recommended: boolean): string {
  const prepare = type === "decide" && recommended ? ", and prepare your recommended path without doing anything irreversible until they answer" : "";
  return `Keep going with any work that does not depend on the answer${prepare}; check \`inbox replies\` when you next stop.`;
}

async function submit(type: ItemType, title: string | undefined): Promise<void> {
  const base = flags.json ? (JSON.parse(readFileSync(flags.json === "-" ? 0 : flags.json, "utf8")) as Partial<SubmitInput["item"]>) : {};
  const itemTitle = title ?? base.title;
  if (!itemTitle) throw new Error(`inbox ${type} needs a title`);
  const evidence: EvidenceInput[] = [...(base.evidence ?? []), ...attachmentsFrom(order)];
  const context = [flags.context ?? base.context, flags.limitations && `Known limitations: ${flags.limitations}`].filter(Boolean).join("\n\n");
  const item: SubmitInput["item"] = {
    ...base,
    type,
    title: itemTitle,
    key: flags.key ?? base.key,
    request: flags.request ?? base.request,
    context: context || undefined,
    fixed: flags.fixed ?? base.fixed,
    recommendation: flags.recommend ?? base.recommendation,
    options: flags.option ?? base.options,
    check: flags.check ?? base.check,
    preview: flags.preview || ((flags.viewport || flags.setup) && flags.page)
      ? { url: flags.preview, viewport: (flags.viewport as "phone" | "desktop" | undefined) ?? null, setup: flags.setup ?? "" }
      : base.preview,
    pages: flags.page ? pagesFrom(order) : base.pages,
    blocking: flags.blocking ? true : flags.nonblocking ? false : base.blocking,
    evidence,
    markers: flags.marker ?? base.markers,
    also: flags.also ?? base.also,
  };
  const s = session();
  const result = await call<SubmitResult>("/api/agent/items", {
    session: s,
    project: projectRoot(s.cwd ?? process.cwd()),
    task: flags.task ? { title: flags.task } : undefined,
    ...(flags.run ? { pipeline: { runId: flags.run } } : {}),
    item,
  });
  for (const hint of lengthHints(item)) console.error(`inbox: hint: ${hint}`);
  for (const warning of result.warnings ?? []) console.error(`inbox: warning: ${warning}`);
  console.log(result.changed ? `Submitted "${itemTitle}" (revision ${result.revision}, item ${result.itemId}).` : `No change: "${itemTitle}" is already in the inbox as revision ${result.revision}.`);
  if (result.shown) console.log(shownLine(result.shown));
  else if (result.changed) console.log(whileWaiting(type, Boolean(item.recommendation && item.options?.length)));
}

/**
 * --screenshot FILE, --video FILE and --url URL in the order given, each with the --caption that follows it: the caption
 * shows under the attachment on the founder's card. Files come before links, as they always have.
 */
export function attachmentsFrom(given: FlagOrder): EvidenceInput[] {
  const files: EvidenceInput[] = [];
  const links: EvidenceInput[] = [];
  let last: EvidenceInput | null = null;
  for (const f of given) {
    if (!f.value) continue;
    if (f.name === "screenshot" || f.name === "video") files.push(last = { path: resolve(f.value), ...(f.name === "video" ? { kind: "video" as const } : {}) });
    else if (f.name === "url") links.push(last = { url: f.value });
    else if (f.name === "caption") {
      if (!last || last.caption !== undefined) throw new Error("--caption names the --screenshot, --video or --url just before it");
      last.caption = f.value;
    }
  }
  return [...files, ...links];
}

/** --page "Label=URL" [--look "…"], repeated: each --look says what to look at on the page before it. */
export function pagesFrom(given: Array<{ name: string; value: string | undefined }>): Array<Partial<Page>> {
  const pages: Array<Partial<Page>> = [];
  for (const { name, value } of given) {
    if (name === "page" && value !== undefined) pages.push(parsePage(value));
    if (name === "look") {
      const last = pages.at(-1);
      if (!last) throw new Error('--look says what to look at on the page before it: --page "Label=URL" --look "…"');
      last.look = value;
    }
  }
  return pages;
}

/** How many of the waiting messages `inbox messages` prints in full by default: the newest ones. */
export const MESSAGES_SHOWN = 5;
/** At most this many older ones are listed by a line each. */
const OLDER_LISTED = 20;

/**
 * What `inbox messages` prints: the newest `last` waiting messages in full (oldest of them first), every one with --all;
 * older ones that still wait as one line each, so a backlog nobody acknowledged does not bury what is new.
 */
export function messagesView(pending: readonly PendingMessage[], options: { all: boolean; last: number }): { shown: PendingMessage[]; older: string[] } {
  const shown = options.all ? [...pending] : pending.slice(Math.max(0, pending.length - options.last));
  const rest = pending.slice(0, pending.length - shown.length);
  if (!rest.length) return { shown, older: [] };
  const line = (m: PendingMessage) => {
    const first = m.text.split("\n").find((l) => l.trim()) ?? "";
    return `  ${m.deliveryId} · ${m.fromName} · ${m.createdAt}: ${first.length > 90 ? `${first.slice(0, 89)}…` : first}`;
  };
  const listed = rest.slice(-OLDER_LISTED);
  return {
    shown,
    older: [
      `${rest.length} older ${rest.length === 1 ? "message waits" : "messages wait"}, not shown in full (inbox messages --all prints every one; inbox ack ID settles one you have read):`,
      ...(rest.length > listed.length ? [`  … and ${rest.length - listed.length} before these`] : []),
      ...listed.map(line),
    ],
  };
}

/** `inbox messages [--all | --last N] [--ack]`: what the office holds for a session outside herdr, as a pane would have had it typed. */
async function messages(): Promise<void> {
  const client = createAgentClient({ session: session(), writeTimeoutMs: limit(AGENT_WAIT_MS) });
  const last = flags.last === undefined ? MESSAGES_SHOWN : Number(flags.last);
  if (!Number.isSafeInteger(last) || last < 1) throw new Error(`--last takes a whole number of messages, such as --last 10, not "${flags.last}"`);
  const pending = await client.messages({ mode: "pull" });
  if (!pending.length) return console.log("No messages waiting.");
  const view = messagesView(pending, { all: !!flags.all, last });
  if (view.older.length) console.log(`${view.older.join("\n")}\n`);
  for (const m of view.shown) {
    console.log(m.prompt);
    if (flags.ack) await client.acknowledgeMessage({ deliveryId: m.deliveryId });
    else console.log(`(Confirm receipt: inbox ack ${m.deliveryId})`);
    console.log("");
  }
}

/** What answering on an item did, as `inbox reply` says it. */
function itemAnswer(message: ItemMessage): string {
  return message.settles ? "Answered on the item: their words decided it; its options are retired."
    : message.kind === "interim" ? "Progress line on the item; your answer is still owed." : "Answered on the item; the turn is the founder's.";
}

async function replies(): Promise<void> {
  const s = session();
  const pending = await fetchReplies(s, "pull");
  if (!pending.length) return console.log("No replies waiting.");
  for (const r of pending) {
    console.log(r.turn ?? formatReply(r));
    if (flags.ack) await acknowledge(s, r.deliveryId);
    else console.log(`(Confirm receipt: inbox ack ${r.deliveryId})`);
    console.log("");
  }
}

/**
 * `inbox switch`: asks the office to move an agent (or everyone on a harness) to the other harness,
 * then follows along, printing each step as it happens. Stopping this command does not stop the switch.
 */
async function switchAgents(name: string | undefined): Promise<void> {
  const opts = { to: flags.to, model: flags.model, effort: flags.effort, ...(flags["no-handoff"] ? { handoff: false } : {}) };
  let ids: string[];
  if (flags["all-from"]) {
    const batch = await call<{ switches: AgentSwitch[]; skipped: Array<{ name: string; why: string }> }>("/api/world/switches/all-from", { from: flags["all-from"], ...opts });
    for (const s of batch.skipped) console.log(`${s.name}: not switched, ${s.why}.`);
    if (!batch.switches.length) throw new Error("nobody could be switched");
    console.log(`Switching ${batch.switches.map((s) => s.agentName).join(", ")} one by one.`);
    ids = batch.switches.map((s) => s.id);
  } else {
    if (!name) throw new Error("inbox switch needs the agent's name: inbox switch NAME [--to claude|pi], or --all-from HARNESS");
    const started = await call<AgentSwitch>("/api/world/switches", { agent: name, ...opts });
    console.log(`Switching ${started.agentName} to ${started.toLabel} (${started.model}, ${started.effort} effort).`);
    ids = [started.id];
  }
  const said = new Map<string, string>();
  let failed = 0;
  for (const id of ids) {
    for (;;) {
      const s = await get<AgentSwitch>(`/api/world/switches/${id}`);
      if (said.get(id) !== s.says) console.log(`${s.agentName}: ${s.says}`);
      said.set(id, s.says);
      if (s.step === "failed") failed++;
      if (s.step === "done" || s.step === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  if (failed) throw new Error(`${failed} of ${ids.length} not switched`);
}

const when = (iso: string) => new Date(iso).toISOString().slice(0, 16).replace("T", " ");

/** `inbox unlanded [hold "why" | release] [--path DIR]`: the unlanded-work watch for your team's worktrees. */
async function unlandedCommand(sub: string | undefined, reason: string | undefined): Promise<void> {
  const action = sub ?? "list";
  if (action !== "list" && action !== "hold" && action !== "release") throw new Error(`unknown unlanded command "${sub}": use inbox unlanded, inbox unlanded hold "why" or inbox unlanded release`);
  if (action === "hold" && !reason?.trim()) throw new Error('inbox unlanded hold needs the reason, in one line: inbox unlanded hold "why it must not land yet" [--path DIR]');
  const path = resolve(flags.path ?? process.cwd());
  const out = await call<UnlandedAnswer>("/api/agent/unlanded", { session: session(), action, ...(action === "hold" ? { reason } : {}), ...(action === "list" ? {} : { path }) });
  if (action === "hold") console.log(`On hold: ${out.checkout}\n  ${out.held?.reason}\nShown in the team panel and in inbox unlanded; your lead is told once if it still waits after an hour. Nobody is told more about this state until a commit or an edit changes it, or you run inbox unlanded release.`);
  if (action === "release") console.log(`Released: ${out.checkout}. The reminders go on, their clocks starting again now.`);
  const byCheckout = new Map<string, UnlandedWork[]>();
  for (const w of out.items) byCheckout.set(w.checkout, [...(byCheckout.get(w.checkout) ?? []), w]);
  if (!byCheckout.size) return action === "list" ? console.log("Nothing unlanded is watched or held for your team.") : undefined;
  const told = { watching: "being watched", agent: "agent told", lead: "lead told", founder: "founder told" } as const;
  console.log(action === "list" ? "Unlanded work watched or held for your team:" : "Unlanded work for your team now:");
  for (const [checkout, items] of byCheckout) {
    const w = items[0]!;
    const amount = [w.uncommitted ? `${w.uncommitted} uncommitted` : "", w.ahead ? `${w.ahead} ahead of ${w.landing}` : ""].filter(Boolean).join(", ");
    console.log(`  ${checkout}${w.branch ? ` (${w.branch})` : ""}: ${amount} — ${items.map((i) => i.agentName).join(", ")} — ${w.held ? `HELD by ${w.held.by} since ${when(w.held.at)}: ${w.held.reason}` : `since ${when(w.since)}, ${told[w.stage]}`}`);
  }
}

/** A team's lead role: shown, or set with --role "text" and/or --role-file PATH (an empty value clears it). */
async function teamRoleCommand(name: string | undefined): Promise<void> {
  if (!name) throw new Error('inbox team role needs the team: inbox team role TEAM [--role "text"] [--role-file .claude/skills/mission-control/SKILL.md]');
  const teams = (await get<{ teams: Team[] }>("/api/world")).teams;
  const team = teams.find((t) => t.name.toLowerCase() === name.toLowerCase() || t.id === name);
  if (!team) throw new Error(`no team ${name}${teams.length ? `; the teams are ${teams.map((t) => t.name).join(", ")}` : ""}`);
  const patch = { ...(flags.role !== undefined ? { leadRole: flags.role } : {}), ...(flags["role-file"] !== undefined ? { leadRolePath: flags["role-file"] } : {}) };
  let now: Team = team;
  if (Object.keys(patch).length) {
    const res = await fetch(reachable(`${serviceUrl()}/api/world/teams/${team.id}`), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch), signal: AbortSignal.timeout(5000) });
    const out = await res.json() as Team & { error?: string };
    if (!res.ok) throw new Error(out.error ?? `inbox answered ${res.status}`);
    now = out;
  }
  const read = (await get<{ teams: Team[] }>("/api/world")).teams.find((t) => t.id === team.id) ?? now;
  console.log(`${read.name}'s lead role:`);
  console.log(`  text: ${read.leadRole || "(none)"}`);
  console.log(`  file: ${read.leadRolePath || "(none)"}${read.leadRoleProblem ? `\n  problem: ${read.leadRoleProblem}` : ""}`);
}

/** A team's merge instruction: shown, or set with --merge "text" and/or --merge-file PATH (an empty value clears it). */
async function teamMergeCommand(name: string | undefined): Promise<void> {
  if (!name) throw new Error('inbox team merge needs the team: inbox team merge TEAM [--merge "land <checkout> <sha>"] [--merge-file .claude/skills/worktree-sync/SKILL.md]');
  const teams = (await get<{ teams: Team[] }>("/api/world")).teams;
  const team = teams.find((t) => t.name.toLowerCase() === name.toLowerCase() || t.id === name);
  if (!team) throw new Error(`no team ${name}${teams.length ? `; the teams are ${teams.map((t) => t.name).join(", ")}` : ""}`);
  const patch = { ...(flags.merge !== undefined ? { mergeInstruction: flags.merge } : {}), ...(flags["merge-file"] !== undefined ? { mergeInstructionPath: flags["merge-file"] } : {}) };
  let now: Team = team;
  if (Object.keys(patch).length) {
    const res = await fetch(reachable(`${serviceUrl()}/api/world/teams/${team.id}`), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch), signal: AbortSignal.timeout(5000) });
    const out = await res.json() as Team & { error?: string };
    if (!res.ok) throw new Error(out.error ?? `inbox answered ${res.status}`);
    now = out;
  }
  const read = (await get<{ teams: Team[] }>("/api/world")).teams.find((t) => t.id === team.id) ?? now;
  console.log(`${read.name}'s merge instruction:`);
  console.log(`  text: ${read.mergeInstruction || "(none)"}`);
  console.log(`  file: ${read.mergeInstructionPath || "(none)"}${read.mergeInstructionProblem ? `\n  problem: ${read.mergeInstructionProblem}` : ""}`);
}

/** One lane, as the founder reads it: its state, who holds it, and the last recovery. */
function laneLine(l: StandingLane): string {
  const who = l.registered ? `registered session ${l.registered.session}${l.registered.agentName ? ` (${l.registered.agentName}${l.registered.role === "lead" ? `, lead of ${l.registered.teamName}` : l.registered.teamName ? `, ${l.registered.teamName}` : ""})` : ""}` : "no registered session";
  const lines = [`${l.project}/${l.lane}: ${l.state}${l.reason ? ` — ${l.reason}` : ""}`, `  ${who}${l.companionPid ? `; companion pid ${l.companionPid}` : ""}${l.lastTurnAt ? `; last completed turn ${l.lastTurnAt}` : ""}`];
  if (l.recovery) {
    const r = l.recovery;
    const what = r.state === "attached" ? `attached at ${r.at}: a check since shows session ${r.session} connected in pane ${r.pane} with a fresh heartbeat` : r.state;
    lines.push(`  recovery onto ${r.agentName}: ${what}${r.reason ? ` — ${r.reason}` : ""}${r.log ? ` (log: ${r.log})` : ""}`);
  }
  if (l.state !== "connected") lines.push(l.candidates.length ? `  can be recovered onto: ${l.candidates.map((c) => `${c.name} (lead of ${c.teamName})`).join(", ")}` : "  no team lead runs in its checkout to recover it onto; who leads is the founder's choice");
  return lines.join("\n");
}

/** What `inbox server` says: how the server is, what is under way or went wrong, and its log's end when it does not run. */
export function serverText(s: ProjectServerState): string {
  const runs = s.installed ?? s.declared;
  return [
    `The server of ${s.project}: ${s.status === "off" ? "not installed; the founder installs it in Settings" : s.status}${runs ? ` (\`${runs.command}\` in ${runs.folder}, port ${runs.port})` : ""}`,
    ...(s.busy ? [`Under way: ${s.busy}. Ask again with inbox server status.`] : []),
    ...(s.why ? [s.why] : []), ...(s.error ? [s.error] : []), ...(s.refused ? [`This office does not run it: ${s.refused}.`] : []),
    ...(s.differs.length ? ["Declared otherwise since it was installed; the founder installs again to change it:", ...s.differs.map((d) => `  ${d}`)] : []),
    ...(s.status === "off" ? [] : [`Log: ${s.logFile}`]), ...(s.status === "failing" ? s.log.map((line) => `  ${line}`) : []),
  ].join("\n");
}

/** `inbox lane [PROJECT LANE]` and `inbox lane recover PROJECT LANE --to NAME`. */
async function laneCommand(args: string[]): Promise<void> {
  if (args[0] === "recover") {
    const [, project, lane] = args;
    if (!project || !lane || !flags.to) throw new Error("inbox lane recover needs the project, the lane and who to attach it to: inbox lane recover PROJECT LANE --to NAME");
    const now = await call<StandingLane>(`/api/p/${project}/lanes/${lane}/check`, {}, 30_000);
    const target = now.candidates.find((c) => c.name.toLowerCase() === flags.to!.toLowerCase());
    if (!target) throw new Error(`${flags.to} is not a team lead running in ${now.worktree}${now.candidates.length ? `; who is: ${now.candidates.map((c) => c.name).join(", ")}` : ""}`);
    const after = await call<StandingLane>(`/api/p/${project}/lanes/${lane}/recover`, { agentId: target.agentId }, 180_000);
    console.log(laneLine(after));
    if (after.recovery?.state !== "attached") process.exitCode = 1;
    return;
  }
  const [project, lane] = args;
  const lanes = project && lane ? [await call<StandingLane>(`/api/p/${project}/lanes/${lane}/check`, {}, 30_000)] : (await get<StandingLane[]>("/api/lanes")).filter((l) => !project || l.project === project);
  console.log(lanes.length ? lanes.map(laneLine).join("\n") : "No standing lane declares an attach command.");
}

/** The harnesses `inbox hook` serves: their hook input and output agree on the three events it answers. */
export const TURN_HOOK_HARNESSES = ["claude", "codex"] as const;
type TurnHookHarness = (typeof TURN_HOOK_HARNESSES)[number];

/**
 * The turn-boundary hook (`inbox hook claude|codex`): hands queued replies to the session at its turn boundaries, outside
 * herdr also what is said to it in the office, and tells the office the model it runs. Claude Code and Codex give the same
 * stdin fields (session_id, cwd, hook_event_name; Codex adds model to every event) and read the same answers:
 * hookSpecificOutput.additionalContext on SessionStart and UserPromptSubmit, `decision: "block"` with the text as `reason`
 * on Stop, which continues the turn with it. Codex 0.156.1's own schemas for those events say so. A hook never fails its
 * harness: unreadable input, or an office that is not running, prints nothing and exits 0.
 */
async function turnHook(harness: TurnHookHarness): Promise<void> {
  let input: { hook_event_name?: string; session_id?: string; cwd?: string; model?: string; agent_id?: string };
  try {
    input = JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return;
  }
  if (!input || typeof input.session_id !== "string" || !input.session_id) return;
  // A helper's hook carries its parent's session id and its own agent_id (Codex documents it): its turn is not the session's.
  if (input.agent_id) return;
  const event = input.hook_event_name;
  const s: SessionInput = { harness, sessionId: input.session_id, cwd: input.cwd };
  const client = createAgentClient({ session: s });
  // A session says which model it runs. Claude Code's input is the office's Claude hook route's to read (the model, or
  // its transcript); Codex names the model on every event, so a /model change mid-session is heard at its next turn.
  if (harness === "claude" && event === "SessionStart") await call("/api/hooks/claude", input, 1500).catch(() => {});
  if (harness === "codex" && typeof input.model === "string" && input.model) {
    await client.events({ events: [{ kind: "model", model: { id: input.model, label: modelLabel(input.model) } }] }, { timeoutMs: 1500 }).catch(() => {});
  }
  let pending: PendingReply[];
  try {
    pending = await fetchReplies(s, "boundary");
  } catch {
    pending = []; // the inbox is not running or has no task for this session: stay out of the way
  }
  // Outside herdr nobody types the office's messages in: they come here too. A herdr pane has them typed, never both
  // (the office hands a herdr agent nothing here either).
  const said = process.env.HERDR_PANE_ID ? [] : await client.messages({ mode: "boundary" }).catch(() => []);
  if (!pending.length && !said.length) return;
  const text = [...pending.map((r) => r.turn ?? formatReply(r)), ...said.map((m) => m.prompt)].join("\n\n---\n\n");
  if (event === "Stop") process.stdout.write(JSON.stringify({ decision: "block", reason: text }));
  else if (event === "UserPromptSubmit" || event === "SessionStart") {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
  } else return;
  for (const r of pending) await acknowledge(s, r.deliveryId).catch(() => {});
  for (const m of said) await client.acknowledgeMessage({ deliveryId: m.deliveryId }).catch(() => {});
}

/**
 * Claude Code statusline: Claude Code hands it the plan's limits from the headers of the replies it
 * already gets, so the office learns them without asking anyone. Prints a short line; a statusline
 * must never fail, so an office that is not running is only left out.
 */
async function statusline(): Promise<void> {
  type Window = { used_percentage?: number; resets_at?: number | string };
  let input: { model?: { display_name?: string }; rate_limits?: { five_hour?: Window | null; seven_day?: Window | null } | null } = {};
  try {
    input = JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    // nothing readable: print what can be printed
  }
  const limits = [
    ["five_hour", "5h", input.rate_limits?.five_hour],
    ["week", "week", input.rate_limits?.seven_day],
  ].flatMap(([window, short, w]) => {
    const used = (w as Window | null | undefined)?.used_percentage;
    return typeof used === "number" ? [{ window: window as string, short: short as string, usedPercent: used, resetsAt: (w as Window).resets_at ?? null }] : [];
  });
  if (limits.length) await call("/api/agent/usage", { provider: "claude", limits: limits.map(({ short, ...l }) => l) }, 1000).catch(() => {});
  console.log([input.model?.display_name, ...limits.map((l) => `${l.short} ${Math.round(l.usedPercent)}%`)].filter(Boolean).join(" · "));
}

async function main(argv: string[]): Promise<void> {
  if (argv[0] === "pipeline" && argv[1] === "install-hooks") return installHooksCommand(argv.slice(2));
  // A landing tool's report on a run's candidate: its flags are its own.
  if (argv[0] === "pipeline" && argv[1] === "land") return landReportCommand(argv.slice(2), (harness, sessionId) => { flags = { harness, session: sessionId } as Flags; return session(); });
  // Fire-and-forget: parsed on its own so no flag, session or office problem ever fails the caller.
  if (argv[0] === "pipeline" && argv[1] === "telemetry" && argv[2] === "log") return telemetryLogCommand(argv.slice(3), (harness, sessionId) => { flags = { harness, session: sessionId } as Flags; return session(); });
  // Its flags are its own (--json is a switch here, a file elsewhere), and it needs no session.
  if (argv[0] === "metrics" && !argv.includes("--help") && !argv.includes("-h")) return metricsCommand(argv.slice(1));
  const lease = leaseArgs(argv);
  if (lease) return leaseCommand(lease, (harness, sessionId) => { flags = { harness, session: sessionId } as Flags; return session(); });
  const parsed = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS, tokens: true });
  flags = parsed.values;
  order = flagOrder(parsed.tokens);
  const [command, arg] = parsed.positionals;
  if (command === "comment" && (flags.help || !arg)) return console.log(COMMENT_HELP);
  // `inbox help`: the command list; `inbox help COMMAND` and `inbox COMMAND --help`: that command's detail.
  const topic = command === "help" ? arg : flags.help ? command : undefined;
  if (topic === "comment") return console.log(COMMENT_HELP);
  if (topic) {
    const detail = detailFor(topic);
    if (!detail) throw new Error(`no help for "${topic}": ${topicNames().join(", ")}`);
    return console.log(detail);
  }
  if (!command || command === "help" || flags.help) return console.log(HELP);
  switch (command) {
    case "decide":
    case "try":
    case "milestone":
      return submit(command, arg);
    case "activity": {
      await call("/api/agent/activity", { session: session(), activity: arg, nextMilestone: flags.next });
      return console.log("Activity updated.");
    }
    case "replies":
      return replies();
    case "messages":
      return messages();
    case "ack": {
      if (!arg) throw new Error("inbox ack needs a delivery id");
      const s = session();
      // A message's delivery id is `<messageId>:<agentId>`; anything else is a reply's first, then a message id.
      if (arg.includes(":")) await createAgentClient({ session: s }).acknowledgeMessage({ deliveryId: arg });
      else await acknowledge(s, arg).catch(async (err: unknown) => {
        await createAgentClient({ session: s }).acknowledgeMessage({ deliveryId: arg }).catch(() => { throw err; });
      });
      return console.log("Acknowledged.");
    }
    case "withdraw":
    case "resolve": {
      if (!arg) throw new Error(`inbox ${command} needs an item key or id`);
      const item = await call<Item>(`/api/agent/${command}`, { session: session(), item: arg });
      return console.log(`"${item.title}" is ${item.state}.`);
    }
    case "reply": {
      const text = parsed.positionals[2];
      if (!arg || !text?.trim()) throw new Error('inbox reply needs the item key and your answer: inbox reply KEY "text" [--interim] [--settles]');
      const message = await call<ItemMessage>("/api/agent/item-reply", {
        session: session(), item: arg, text, clientId: flags["client-id"] ?? randomUUID(), interim: flags.interim === true, settles: flags.settles === true,
      });
      return console.log(itemAnswer(message));
    }
    case "unlanded":
      return unlandedCommand(arg, parsed.positionals[2]);
    case "pipeline":
      return pipelineCommand(parsed.positionals.slice(1), flags, session());
    case "hello": {
      const me = await call<{ agentId: string; name: string; team: { name: string; path: string | null } | null }>("/api/agent/hello", { session: session() });
      return console.log(`You are ${me.name} in the office${me.team ? `, on ${me.team.name}${me.team.path ? ` (${me.team.path})` : ""}` : ""}.`);
    }
    case "team":
      if (arg === "create") {
        const name = parsed.positionals[2];
        if (!name) throw new Error('inbox team create needs the project\'s name: inbox team create NAME [--purpose "…"]');
        const { team } = await call<{ team: { name: string; path: string; branch: string } }>("/api/agent/team/create", { session: session(), name, purpose: flags.purpose }, 60_000);
        console.error(`inbox: ${team.name}, on branch ${team.branch}, led by you; its worktree:`);
        return console.log(team.path);
      }
      if (arg === "checkout") {
        const slug = parsed.positionals[2];
        const made = await call<CrewWorktreeMade>("/api/agent/team/checkout", { session: session(), ...(slug ? { slug } : {}) }, 60_000);
        console.error(`inbox: ${crewWorktreeText(made, false)}; whoever says inbox hello there joins your team:`);
        return console.log(made.path);
      }
      if (arg === "role") return teamRoleCommand(parsed.positionals[2]);
      if (arg === "protocol") {
        const { protocol } = await call<TeamBrief>("/api/agent/team", { session: session() });
        if (!protocol) throw new Error("the office running here does not give its lead protocol yet; inbox team --brief prints the whole brief with it");
        return console.log(protocol);
      }
      if (arg === "merge") return teamMergeCommand(parsed.positionals[2]);
      return console.log(teamText(await call<TeamBrief>("/api/agent/team", { session: session() }), flags.brief === true));
    case "crew":
      if (arg === "revive") {
        const member = parsed.positionals[2];
        if (!member || parsed.positionals.length > 3) throw new Error("inbox crew revive needs the finished member's name: inbox crew revive NAME");
        return console.log((await call<{ note: string }>("/api/agent/crew/revive", { session: session(), member }, 120_000)).note);
      }
      if (arg === "move") {
        const member = parsed.positionals[2];
        if (!member || parsed.positionals.length > 3 || !flags.to) throw new Error("inbox crew move needs the member and the team: inbox crew move NAME --to TEAM");
        return console.log((await call<{ note: string }>("/api/agent/crew/move", { session: session(), member, to: flags.to })).note);
      }
      if (arg === "start") {
        // The crew guide's rule, run as it says now: in the office or in herdr (Teams.startCrew); worktree, member and task in one call.
        const task = parsed.positionals[2];
        const writes = parseWrites(flags.writes ?? []);
        if (!task || parsed.positionals.length > 3 || !flags.rule || !writes.length) throw new Error('inbox crew start needs the rule, the member\'s files and its task: inbox crew start --rule N --writes "GLOB,GLOB" [--slug NAME | --shared] "task"');
        if (flags.slug && flags.shared) throw new Error("--slug names a worktree of its own, and --shared starts the member in your checkout: pick one");
        const started = await call<CrewStarted>("/api/agent/crew/start", { session: session(), task, rule: flags.rule, writes, ...(flags.slug ? { slug: flags.slug } : {}), ...(flags.shared ? { shared: true } : {}) }, 120_000);
        return console.log(crewStartedText(started));
      }
      if (arg === "finish") {
        const member = parsed.positionals[2];
        if (!member || parsed.positionals.length > 3) throw new Error("inbox crew finish needs the member: inbox crew finish NAME [--force] (its name or its crew worktree)");
        return console.log((await call<{ note: string }>("/api/agent/crew/finish", { session: session(), member, ...(flags.force === true ? { force: true } : {}) }, 120_000)).note);
      }
      if (arg) throw new Error("inbox crew takes no word but start, finish, revive and move: inbox crew, inbox crew start --rule N --writes GLOBS \"task\", inbox crew finish NAME [--force], inbox crew revive NAME, inbox crew move NAME --to TEAM");
      return console.log((await call<{ text: string }>("/api/agent/crew", { session: session() })).text);
    case "say": {
      if (flags.thread) {
        const [, text] = parsed.positionals;
        if (!text || parsed.positionals.length > 2) throw new Error('inbox say --thread needs the thread and only the text: inbox say --thread T "text"');
        const message = await call<Message | ItemMessage>("/api/agent/say", { session: session(), thread: flags.thread, text, ...(flags.fyi ? { fyi: true } : {}), ...(flags.urgent ? { urgent: true } : {}), clientId: randomUUID() });
        // A founder item's thread (talk v2) is answered on the item.
        console.log("itemId" in message ? itemAnswer(message) : sayAnswer(message, `thread ${flags.thread}`, flags.verbose === true));
        return;
      }
      const [, to, text] = parsed.positionals;
      if (!to || !text) throw new Error('inbox say needs a name and the text: inbox say NAME "text"');
      const message = await call<Message>("/api/agent/say", { session: session(), to, text, ...(flags.fyi ? { fyi: true } : {}), ...(flags.urgent ? { urgent: true } : {}), clientId: randomUUID() });
      console.log(sayAnswer(message, to, flags.verbose === true));
      return;
    }
    case "handoff": {
      const s = session(); const pipeline = await deliveryBinding(s, flags.run, "handoff", flags);
      const { work } = await call<{ work: Work }>("/api/agent/handoff", { session: s, title: arg, summary: flags.summary, to: flags.to, work: flags.work, clientId: flags["client-id"] ?? randomUUID(), pipeline });
      return console.log(`Handed over as work ${work.id} (round ${work.round}). The verdict arrives as a message; \`inbox team\` shows where it stands.`);
    }
    case "review": {
      const verdict = parsed.positionals[2];
      if (!arg || !verdict) throw new Error('inbox review needs the work id and a verdict: inbox review ID accept|changes --notes "…"');
      const s = session(); const pipeline = await deliveryBinding(s, flags.run, "review", flags);
      const { work } = await call<{ work: Work }>("/api/agent/review", { session: s, work: arg, verdict, notes: flags.notes, pipeline, round: flags["work-round"] ? Number(flags["work-round"]) : undefined, clientId: flags["client-id"] ?? randomUUID() });
      return console.log(`Work ${work.id} is ${work.state === "accepted" ? "accepted" : "sent back with your notes"}; whoever handed it over is told.`);
    }
    case "agent": {
      const [, , name, model, ...rest] = parsed.positionals;
      if (arg !== "model" || !name || !model || rest.length) throw new Error("inbox agent model needs the agent and the model: inbox agent model NAME MODEL, such as inbox agent model Ada claude-opus-5-6");
      const done = await call<{ agentName: string; model: string; was: string | null; effort?: string }>("/api/world/agent-model", { agent: name, model }, 45_000);
      return console.log(`${done.agentName} runs on ${done.model} from its next request on, a running turn's included (was ${done.was ?? "claude's default"}). A resume or restart keeps it.${done.effort ? ` Its effort came down to ${done.effort}, the highest that model may run at.` : ""}`);
    }
    case "switch":
      return switchAgents(arg);
    case "server": {
      if ((arg !== "status" && arg !== "restart") || parsed.positionals.length > 2) throw new Error("inbox server takes status or restart: inbox server status, inbox server restart");
      const state = await call<ProjectServerState>("/api/agent/server", { session: session(), action: arg }, 30_000);
      return console.log(serverText(state));
    }
    case "lane":
      return laneCommand(parsed.positionals.slice(1));
    case "comment":
      return commentCommand(arg, parsed.positionals[2], parsed.positionals[3]);
    case "surface-check":
      return surfaceCheck();
    case "mcp":
      // Loaded only here: the MCP SDK is not needed by any other command.
      // A session the office runs is named by its handle, which the office gives its tool server (sdk-source.ts boundServer).
      return (await import("./mcp.ts")).serveMcp(flags.handle ? { paneId: flags.handle, cwd: process.cwd() } : session());
    case "pane": {
      if (arg === "finish") {
        const which = parsed.positionals[2];
        if (!which) throw new Error("inbox pane finish needs the crew worktree: inbox pane finish <slug> [--force]");
        const done = await call<{ note: string }>("/api/agent/worktree/finish", { session: session(), worktree: which, force: flags.force === true }, 120_000);
        return console.log(done.note);
      }
      if (arg) throw new Error(`inbox pane takes no word but finish: inbox pane [--worktree SLUG | --shared | --cwd DIR], inbox pane finish <slug>`);
      if (flags.shared || flags.cwd !== undefined) {
        if (flags.worktree !== undefined) throw new Error("--worktree makes a worktree of its own, and --shared or --cwd opens a pane in a folder that is there: pick one");
        const paneId = await openPane(resolve(flags.cwd ?? process.cwd()));
        // The agent that starts there joins the caller's team even outside its worktree. Opening the pane has worked, so this only warns.
        await call("/api/agent/pane", { session: session(), paneId }).catch((err: Error) => console.error(`inbox: the pane is open, but the office was not told whose crew it is for: ${err.message}`));
        return console.log(paneId);
      }
      // The crew start: a worktree of the crew member's own, off the integration branch, with its pane beside yours; the pane id alone goes to stdout for P=$(…).
      const made = await call<CrewWorktreeMade>("/api/agent/worktree", { session: session(), ...(flags.worktree ? { slug: flags.worktree } : {}) }, 60_000);
      console.error(`inbox: ${crewWorktreeText(made, true)}; its pane:`);
      return console.log(made.paneId);
    }
    case "hook":
      if (!(TURN_HOOK_HARNESSES as readonly string[]).includes(arg ?? "")) throw new Error(`supported hooks: ${TURN_HOOK_HARNESSES.join(", ")}`);
      return turnHook(arg as TurnHookHarness);
    case "statusline":
      return statusline();
    default:
      throw new Error(`unknown command "${command}"\n\n${HELP}`);
  }
}

/** Checks a crew member's commit against the write surface its brief gave it; needs only git, not the office. */
function surfaceCheck(): void {
  const globs = parseWrites(flags.writes ?? []);
  if (!globs.length || !flags.base) throw new Error('inbox surface-check needs the write surface and the base: inbox surface-check --writes "GLOB,GLOB" --base SHA [--commit SHA]');
  const commit = flags.commit ?? "HEAD";
  // A word that starts with a dash would reach git as a flag, and one of git's writes a file.
  for (const [flag, value] of [["--base", flags.base], ["--commit", commit]] as const) if (value.startsWith("-")) throw new Error(`${flag} takes a commit, not "${value}"`);
  const diff = execFileSync("git", ["diff", "--name-status", "-z", "-M", `${flags.base}..${commit}`, "--"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const files = changedFiles(diff);
  const stray = strayFiles(files, globs);
  const range = `${flags.base}..${commit}`;
  if (!stray.length) return console.log(`All ${files.length} changed ${files.length === 1 ? "file is" : "files are"} inside the write surface (${globs.join(", ")}) in ${range}.`);
  const how: Record<string, string> = { A: "added", D: "deleted", M: "modified", T: "type changed" };
  console.log([
    `${stray.length} of ${files.length} changed ${files.length === 1 ? "file is" : "files are"} outside the write surface (${globs.join(", ")}) in ${range}:`,
    ...stray.map((f) => `  ${f.path} (${how[f.status] ?? f.status})`),
  ].join("\n"));
  process.exitCode = 1;
}

/** `inbox comment working|fixed|declined|answered|ask|reply|move|show ID`: closes the loop on a page comment, asks its page or replies on it; the page is told. */
async function commentCommand(sub: string | undefined, id: string | undefined, question: string | undefined): Promise<void> {
  if (!sub || !id) throw new Error(`inbox comment needs what and which: inbox comment working|fixed|declined|answered|ask|reply|move|show ID (the rules: inbox comment --help)`);
  if (sub === "show") {
    const thread = await get<PageCommentThread>(`/api/page-comments/${encodeURIComponent(id)}`);
    return console.log([commentLine(thread), ...threadLines(thread.entries)].join("\n"));
  }
  // Who marks it is recorded when this runs in an agent session; the founder may run it from any shell.
  let s: SessionInput | undefined;
  try { s = session(); } catch { s = undefined; }
  // In a herdr pane the pane says who this is even before herdr has seen the harness's session id; without it the office
  // falls back to the checkout, which a crew member may share with its lead (the entry would then name the lead).
  if (s && !s.paneId && process.env.HERDR_PANE_ID && !(flags.harness && flags.session)) s = { ...s, paneId: process.env.HERDR_PANE_ID };
  if (sub === "unread") {
    if (!s) return;
    const { unread } = await call<{ unread: string | null }>(`/api/page-comments/${encodeURIComponent(id)}/unread`, { session: s });
    if (!unread) return console.log(`Nothing unread about ${id}.`);
    console.log(`Newer word about ${id} that you had not read; what stands here is not sent again:\n\n${unread}`);
    // Its own code: a script must tell unread word from an office it could not ask (1).
    process.exitCode = 3;
    return;
  }
  if (sub === "move") {
    if (!flags.team?.trim() || !flags.note?.trim()) throw new Error(`say which team and why: inbox comment move ${id} --team NAME-OR-ID --note "why"`);
    if (!s) throw new Error("only the lead of the comment's team moves it: run it in your agent session");
    const out = await call<PageComment>(`/api/page-comments/${encodeURIComponent(id)}/move`, { team: flags.team, note: flags.note, session: s });
    return console.log(`${commentLine(out)}\nMoved to ${out.teamName || out.teamId}: ${out.status === "failed" ? "it could not be given to them" : out.messageId ? "its lead is told" : "it waits for someone to lead the team"}. It is theirs now; the page is told.`);
  }
  if (sub === "ask") {
    if (!question?.trim()) throw new Error(`say what to ask, stating what, why, gain and architecture, for example:\n  ${ASK_EXAMPLE.replace("ID", id)}`);
    const card = await commentCard("ask");
    const out = await call<PageComment>(`/api/page-comments/${encodeURIComponent(id)}/ask`, { question, ...(s ? { session: s } : {}), ...(card ? { card } : {}) });
    return console.log(`${commentLine(out)}\nThe page is asked${out.choices ? ` to choose (${out.choices.options.map((o) => `${o.id}: ${o.label}`).join(", ")})` : ""}; its answer reaches you as a message on ${out.id}.`);
  }
  if (sub === "reply") {
    const files = flags.image ?? [];
    if (!question?.trim() && !files.length && !flags.video?.length) throw new Error('say what to reply, or attach an image: inbox comment reply ID "text" [--image FILE]');
    if (!s) throw new Error("inbox comment reply speaks for an agent: run it in your agent session (the founder replies on the page or in the office)");
    const card = await commentCard("reply");
    const images = card ? [] : await uploadImages(files);
    const out = await call<PageComment>(`/api/page-comments/${encodeURIComponent(id)}/reply`, { text: question ?? "", ...(images.length ? { images } : {}), session: s, ...(card ? { card } : {}) });
    return console.log(`${commentLine(out)}\nYour ${isPlanKind(out.kind) ? "plan" : card ? "finding" : "reply"} is entry ${out.entryCount} of its conversation; the page shows it.`);
  }
  if (!(AGENT_COMMENT_STATUSES as readonly string[]).includes(sub)) throw new Error(`unknown comment status "${sub}": use working, fixed, declined, answered, ask, reply, move or show (the rules: inbox comment --help)`);
  if (sub === "declined" && !flags.note?.trim()) throw new Error(`say why it will not be fixed: inbox comment declined ${id} --note "why"`);
  if (sub === "answered" && !flags.note?.trim()) throw new Error(`give the answer: inbox comment answered ${id} --note "the answer"`);
  if (sub === "answered" && flags.commit) throw new Error(`an answer has no commit: inbox comment answered ${id} --note "the answer"`);
  if (sub === "fixed" && !flags.note?.trim()) throw new Error(`say how it was fixed, in a few words (at most 120 characters): inbox comment fixed ${id} --commit SHA --note "Packets now fly inside a faint cone toward Earth." (push the fix to the integration branch first; the rules: inbox comment --help)`);
  const url = flags.url?.at(-1);
  const card = await commentCard(sub === "fixed" ? "fix" : "status");
  const out = await call<PageComment>(`/api/page-comments/${encodeURIComponent(id)}/status`, { status: sub, note: flags.note, explain: flags.explain, url, commit: flags.commit, ...(s ? { session: s } : {}), ...(card ? { card } : {}) });
  if (sub === "fixed" && out.landing) {
    const short = out.landing.commit.slice(0, 10);
    return console.log(`${commentLine(out)}\nWaiting for ${out.landing.branch}: commit ${short} is not on origin/${out.landing.branch} yet, so the comment stays working. It turns fixed by itself within seconds of the commit reaching the branch; push it there if you have not.`);
  }
  if (sub === "fixed" && out.status === "fixed") return console.log(`${commentLine(out)}\n${fixedText(out)} The page that sent it is told.`);
  console.log(`${commentLine(out)}\nThe page that sent it is told.`);
}

/** What a fixed call says of where the fix is: the integration branch the office found its commit on, or that the team has none. */
export function fixedText(c: Pick<PageComment, "commit" | "fixedOn">): string {
  const commit = c.commit ? `commit ${c.commit.slice(0, 10)}` : "the fix";
  return c.fixedOn
    ? `Fixed: ${commit} is on origin/${c.fixedOn}, the team's integration branch.`
    : `Fixed at once: the team has no integration branch, so ${commit} was not checked against one.`;
}

/** What a comment command's card flags ask for (marker cards), before anything is uploaded. */
export interface CardFlags {
  title?: string;
  /** Each --image and --video in the order given, with the --caption that followed it. */
  media: Array<{ kind: "image" | "video"; file: string; caption?: string }>;
  options: string[];
  recommend?: string;
}
type CardCommand = "reply" | "ask" | "fix" | "status";

/**
 * The card the flags describe, or null when they describe none (a plain reply keeps --image as plain images). --title,
 * --video and --caption make a card; --option does on ask, and --image does on all but a reply, which has no other place for it. Misplaced flags are refused here, with the
 * command that would take them, before anything is uploaded; the office checks the card again. Whether a card is a plan
 * is the comment's kind, not a flag: a reply or ask on a comment of kind "plan" is a plan card.
 */
export function cardFlags(values: Flags, given: FlagOrder, command: CardCommand): CardFlags | null {
  const options = (values.option ?? []).filter((o) => o.trim());
  if (options.length && command !== "ask") throw new Error('options belong on a question: inbox comment ask ID "question" --option "Label: what happens" --option …');
  if (values.recommend !== undefined && !options.length) throw new Error('--recommend names one of the --option given to ask: inbox comment ask ID "question" --option "A: …" --option "B: …" --recommend A');
  if (options.length === 1) throw new Error("one option is not a choice: give 2 or more, or none");
  if (options.length > CARD_OPTIONS_MAX) throw new Error(`give at most ${CARD_OPTIONS_MAX} options, not ${options.length}`);
  const wanted = values.title !== undefined || !!values.video?.length || !!values.caption?.length || !!options.length || (command !== "reply" && !!values.image?.length);
  if (!wanted) return null;
  const media: CardFlags["media"] = [];
  for (const f of given) {
    if ((f.name === "image" || f.name === "video") && f.value) media.push({ kind: f.name, file: f.value });
    else if (f.name === "caption" && f.value !== undefined) {
      const last = media.at(-1);
      if (!last || last.caption !== undefined) throw new Error("each --caption names the --image or --video just before it");
      last.caption = f.value;
    }
  }
  if (media.length > CARD_MEDIA_MAX) throw new Error(`a card carries at most ${CARD_MEDIA_MAX} images and videos, not ${media.length}`);
  return { ...(values.title !== undefined ? { title: values.title } : {}), media, options, ...(values.recommend !== undefined ? { recommend: values.recommend } : {}) };
}

/** The card flags of a whole command line, as `inbox comment …` reads them (tests and checks: nothing is sent). */
export function cardFlagsFromArgs(argv: string[]): CardFlags | null {
  const parsed = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS, tokens: true });
  const [command, sub] = parsed.positionals;
  if (command !== "comment") throw new Error("not an inbox comment command");
  return cardFlags(parsed.values, flagOrder(parsed.tokens), sub === "ask" ? "ask" : sub === "reply" ? "reply" : sub === "fixed" ? "fix" : "status");
}

/** Uploads what the card flags name (images and videos alike become uploads) and returns the card to send. */
async function commentCard(command: CardCommand): Promise<Record<string, unknown> | null> {
  const card = cardFlags(flags, order, command);
  if (!card) return null;
  const media: Array<{ id: string; caption?: string }> = [];
  for (const m of card.media) {
    const id = await uploadMedia(call, { kind: m.kind, path: resolve(m.file) }, `--${m.kind} ${m.file}`);
    media.push({ id, ...(m.caption ? { caption: m.caption } : {}) });
  }
  return {
    ...(card.title !== undefined ? { title: card.title } : {}), ...(media.length ? { media } : {}),
    ...(card.options.length ? { options: card.options } : {}), ...(card.recommend ? { recommend: card.recommend } : {}),
  };
}

/** Uploads image files (PNG, JPEG, GIF or WebP; the office checks the bytes) and returns their upload ids, in order. */
async function uploadImages(files: string[]): Promise<string[]> {
  if (files.length > 8) throw new Error(`attach at most 8 images, not ${files.length}`);
  const ids: string[] = [];
  for (const file of files) ids.push(await uploadMedia(call, { kind: "image", path: resolve(file) }, `--image ${file}`));
  return ids;
}

/** What `inbox comment show` (and each status call) prints of a comment, earlier attempts and a release included. */
export function commentLine(c: PageComment): string {
  const where = c.page.title ?? c.page.url ?? "a page";
  return [
    `Comment ${c.id} to ${c.teamName || c.teamId}: ${c.status}${c.note ? ` (${c.note})` : ""}`,
    `  on ${where}`,
    c.state ? `  state: ${c.state}` : null,
    c.kind ? `  kind: ${c.kind}` : null,
    c.groupId ? `  group: ${c.groupId}` : null,
    c.question ? `  asked: ${c.question}` : null,
    c.answer ? `  answer: ${c.answer}` : null,
    c.followsUp ? `  follows up: ${c.followsUp}` : null,
    c.followUps.length ? `  followed up by: ${c.followUps.join(", ")}` : null,
    c.verification ? `  founder: ${c.verification === "verified" ? "verified" : "still wrong"}` : null,
    c.openUrl ? `  open: ${c.openUrl}` : null,
    c.commit ? `  commit: ${c.commit}` : null,
    ...c.history.map((h, i) => `  attempt ${i + 1}: sent back ${h.judgedAt}${h.commit ? `, commit ${h.commit.slice(0, 10)}` : ""}: still wrong${h.verdictNote ? ` (${h.verdictNote})` : ""}`),
    c.releasedWithout ? `  released without: ${c.releasedWithout.at}${c.releasedWithout.note ? ` (${c.releasedWithout.note})` : ""}` : null,
  ].filter(Boolean).join("\n");
}

/** A comment's conversation as `inbox comment show` prints it: one entry per line (more lines for a long one), who and what. */
export function threadLines(entries: ThreadEntry[]): string[] {
  if (!entries.length) return [];
  const what: Record<ThreadEntry["kind"], string> = {
    comment: "commented", "follow-up": "followed up", question: "asked", answer: "answered", reply: "replied",
    fix: "fixed", decline: "declined", verdict: "judged", withdraw: "withdrew", move: "moved",
  };
  return ["  conversation:", ...entries.map((e) => {
    const who = e.from === "founder" ? "founder" : e.by ?? "team";
    const facts = [
      e.verdict ? (e.verdict === "verified" ? "verified" : "still wrong") : null, e.commit && e.kind === "fix" ? `commit ${e.commit.slice(0, 10)}` : null,
      e.url ? `open ${e.url}` : null, e.ref ? `as ${e.ref}` : null, e.images.length ? `${e.images.length} image${e.images.length > 1 ? "s" : ""}` : null,
    ].filter(Boolean).join(", ");
    const c = e.card;
    const shown = c ? [
      c.type === "choice" && c.choice ? `chose ${c.choice.id} (${c.choice.label})` : `${c.type} card${c.title ? ` "${c.title}"` : ""}`,
      c.media.length ? c.media.map((m) => `${m.type} ${m.caption ?? m.id}`).join(", ") : null,
    ].filter(Boolean).join(", ") : null;
    const head = `    ${e.n}. ${e.at} ${who} ${what[e.kind]}${e.move ? ` it from ${e.move.from} to ${e.move.to}` : ""}${facts || shown ? ` (${[shown, facts].filter(Boolean).join(", ")})` : ""}${e.text ? `: ${e.text}` : ""}`;
    const options = c?.options.map((o) => `       ${o.id}) ${o.label}${c.recommend === o.id ? " (recommended)" : ""}${o.consequence ? `: ${o.consequence}` : ""}`) ?? [];
    return [e.explain ? `${head}\n       ${e.explain.replace(/\n/g, "\n       ")}` : head, ...options].join("\n");
  })];
}

export function run(argv = process.argv.slice(2)): void {
  main(argv).catch((err: Error) => {
    console.error(`inbox: ${err.message}`);
    process.exit(1);
  });
}
