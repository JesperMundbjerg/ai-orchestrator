// `inbox` — the agent protocol from any shell. An agent in any harness can submit review
// items, report activity and collect replies; the session is identified from the harness's
// environment (or the herdr pane) so no setup is needed per conversation.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { openPane } from "./pane.ts";
import { pipelineCommand, deliveryBinding, telemetryLogCommand } from "./pipeline.ts";
import { installHooksCommand } from "./pipeline-hooks.ts";
import { LEASE_HELP, leaseArgs, leaseCommand } from "./lease.ts";
import { acknowledge, call, createAgentClient, fetchReplies, formatReply, get, serviceUrl } from "../shared/agent-client.ts";
import { lengthHints, SOFT_CAPS } from "../shared/decision.ts";
import { parsePage } from "../shared/pages.ts";
import { projectRoot } from "../shared/project.ts";
import { AGENT_COMMENT_STATUSES, type PageComment } from "../shared/pagecomments.ts";
import { changedFiles, parseWrites, strayFiles } from "../shared/surface.ts";
import type { AgentSwitch, StandingLane, EvidenceInput, Item, ItemType, Message, Page, PendingReply, SessionInput, SubmitInput, SubmitResult, Team, TeamBrief, UnlandedAnswer, UnlandedWork, Work } from "../shared/types.ts";

const HELP = `inbox — send review items to the Review Inbox and collect the answers

  inbox decide  "The question?" --request "…" --option "Label: consequence" --option "…" --recommend "…"
  inbox decide  "The open question?" --request "…"        (no options: the founder answers in words)
  inbox try     "Title" --preview URL [--check "what to do and expect"] [--viewport phone] [--setup "…"]
  inbox try     "Title" --page "Label=URL" [--look "what to look at"] --page … [--check "…"]
  inbox milestone "Title" --context "why, in a sentence or two" --fixed "what changed, in a sentence or two" --screenshot FILE
      common: --request "what you need"  --context "…"  --screenshot FILE (repeat)  --video FILE (repeat)  --url URL (repeat)
              --key KEY (resubmitting a key revises that item)  --task "task name"  --nonblocking | --blocking
              --json FILE|-   (a full SubmitInput item; flags override)

  Write a decision the way an engineer asks a colleague, and state four things so the founder can judge
  whether it is worth it: what the change is, why, the gain (measured where you can: the baseline and how
  much it saves) and the architecture (does it simplify or complicate the code, and what new risks).
  The title is the question; --context carries those four, short and labelled (What / Why / Gain / Architecture);
  --request says what you need and what happens if nobody answers; the recommendation is your pick and why. For example:

    inbox decide "Should the tutor cover the slider or push it aside?" \\
      --request "I need this to finish the isotope step. Until you answer I'll keep it docked." \\
      --context "What: tutor overlays the stage or the stage narrows. Why: on a laptop the overlay hides the slider students must drag. Gain: slider visible at 1280px, hidden today (3 of 5 test students missed it). Architecture: docked drops the overlay positioning code (-40 lines); overlay keeps it and adds a z-index risk." \\
      --option "Overlay: tutor covers the right third; slider hidden while it talks" \\
      --option "Docked: the stage narrows; everything stays visible" \\
      --recommend "Docked, because the lesson depends on the slider staying in view"

  Options are optional. Give two or more when the choice is between things you can name; give none
  for an open question that needs words, such as a held question with no fixed answers. The founder
  then answers in a text box and you get "Answer: <their text>". One option is refused (that is not a
  choice), and --recommend needs options, since it picks one. Resubmit with the same --key to revise either kind.

    inbox decide "Which lesson should the demo open on?" --request "I need it to finish the landing page; until you answer I'll use the pendulum." --key comment:42

  A milestone is read in seconds, so keep it short: the context says why (one or two sentences), --fixed says
  what was fixed or changed (one or two plain sentences), and the screenshots, pages or video carry everything else.
  Each is at most 280 characters, --fixed is required, and a longer one is refused: move detail into the
  screenshots or pages, or leave it out. For example:

    inbox milestone "Camera stations share one framing" \\
      --context "Stations framed the room differently, so the camera jumped between them." \\
      --fixed "Every station now moves the camera through the same framing function." \\
      --screenshot out/stations.png --page "Office=http://localhost:5173/world"

  To show what you did in the app itself, line up the pages to go through in order: the founder
  sees each one live in a frame and presses Next. --page works on decide and milestone too.
  Use http://localhost:…: dev servers such as Next only answer on localhost, not 127.0.0.1.

    inbox try "Isotope simulation: new drag hint" \\
      --page "Step 1=http://localhost:3000/sim/isotopes?step=1" --look "The hint pulses under the slider" \\
      --page "Step 2=http://localhost:3000/sim/isotopes?step=2" --look "It is gone once you have dragged"

  The founder may take minutes or hours to answer, so after submitting keep working on whatever does not depend on it, and for a decide with a recommendation prepare that path but do nothing irreversible until they answer: the answer is the approval, never your recommendation. Check \`inbox replies\` when you next stop.

  A try answers as "Approved" (done, maybe with a note) or "Needs changes" (the note says what); a milestone as accepted or changes requested.

  --video copies MP4, WebM or MOV files up to 200 MB each; playback depends on browser codec support.
  --screenshot copies images, PDFs, Markdown or text up to 20 MB (and also accepts videos).
  Only explicitly attached regular files are copied; never dotfiles.

  Keep the title near ${SOFT_CAPS.title} characters and the request near ${SOFT_CAPS.request}; longer is accepted with a hint.

  inbox activity "what you are doing now" [--next "next milestone"]
  inbox replies [--ack]          print answers waiting for this session
  inbox ack DELIVERY_ID           confirm you have received an answer (or an office message, by its delivery or message id)
  inbox messages [--ack]          outside herdr: print office messages waiting for this session (a herdr pane has them typed in)
  inbox withdraw KEY | inbox resolve KEY
  inbox hook claude               Claude Code hook (Stop / UserPromptSubmit / SessionStart): answers, and outside herdr office messages
  inbox statusline                Claude Code statusline: tells the office the plan's 5-hour and weekly use, prints them

  The office (a project per worktree, run by its first mate; standing teams like Mission Control):
  inbox team                      who you are, your project, your part in it, what waits for you
  inbox hello                     outside herdr (a Claude Code desktop session): make this session known to the office, no task needed
  inbox team create NAME [--purpose "…"]
                                  outside herdr: a new project you lead yourself, in a worktree beside the main checkout of this
                                  repository on a new branch from its branch; no lead is started for it. Prints the worktree's path
  inbox team role TEAM [--role "text"] [--role-file PATH]
                                  a team's lead role: shown, or set (an empty value clears it). The office gives it, with the rule that
                                  a lead only delegates, to its lead on every start; the file (in the team's repository) is read afresh each time
  inbox team merge TEAM [--merge "text"] [--merge-file PATH]
                                  how a team lands work, e.g. "land <checkout> <sha>" or .claude/commands/worktree-sync.md: shown, or set (an empty value
                                  clears it). Given to every lead and crew brief and to an agent that goes idle with work that never landed
  inbox unlanded                  the unlanded work the office watches or holds for your team: where, how much, how far it has told
  inbox unlanded hold "why" [--path DIR]
                                  for work that must not land yet (a snapshot that lands from elsewhere, say): hold the reminders for
                                  the worktree's state as it is now (default: your own worktree). The founder is told the reason once as
                                  one notice line; nobody is told more about it until a commit or an edit changes the state
  inbox unlanded release [--path DIR]
                                  end the hold: the reminders go on, their clocks starting again now
                                  (your own worktree, or any worktree of the team you lead)
  inbox crew                      the active crew preset and guide: which harness and model to start, under the founder's switch
  inbox say NAME "text"           message an agent, project, team or a project's lane by name; it arrives when they are free
  inbox say founder "text"        answer the founder in a sentence or two; shown beside you in the office
  inbox handoff "Title" --summary "what was done, where, how to check it" [--to TEAM]
  inbox handoff --work ID --summary "what changed"      hand it over again after changes
  inbox review ID accept|changes --notes "…"            your team's verdict on work handed to it
      protected handoff/review: --run RUN [--round N --candidate SHA --node INTERNAL_REVIEW]
      milestone/try --run RUN binds the exact run candidate, not the lead's checkout
  inbox pipeline start [--base BASE --candidate SHA --checkout DIR --work ID --work-round N]
  inbox pipeline branch RUN [--select field=value (repeat)] --notes "why" [--candidate SHA]
  inbox pipeline branch RUN --base SHA [--candidate SHA] --notes "why" [--client-id ID]
  inbox pipeline abandon RUN --notes "why" [--client-id ID]
  inbox pipeline assign RUN NODE AGENT
  inbox pipeline report RUN NODE --report FILE --notes "result"
  inbox pipeline done RUN NODE [--report FILE --check "command" --exit-code 0] --notes "disposition"
  inbox pipeline check RUN NODE [--complete] [--notes "result"]
      for a step that names its required command(s): runs each in the run's candidate checkout (this process, never the office),
      records command, exit code, duration, the output's end and the candidate SHA, and submits it as a report (--complete: as
      the first mate's done, only if every command exits 0). Free-form --check evidence is refused for such a step.
      a failing check counts only as "fails as on base": first record the same command on the run's base
      with report|done ... --check "command" --exit-code N --on-base, then the candidate's run with the same N
  inbox pipeline status [RUN]
  inbox pipeline gate --operation push|pr|merge|land|publish --repo PATH --ref REF --candidate SHA --run RUN [--round N]
  inbox pipeline telemetry [RUN] [--team TEAM --kind gate|integration|publication|lease|attempt --since ISO --limit N]
      read-only JSON: gate results (refusals too), re-base/re-pin/re-branch, publication pending/resolved, capture leases/attempts,
      founder decision waits, and coverageStartedAt (logged kinds before it are not measured)
  inbox pipeline telemetry log --kind lease --action grant|release|expire --lease ID --holder NAME [--run RUN --resource TEXT --at ISO]
  inbox pipeline telemetry log --kind attempt --attempt ID --outcome started|succeeded|failed|abandoned [--lease ID --run RUN --reason CODE --at ISO]
      report a capture lease or attempt; fire-and-forget: always exits 0 (warns on stderr), gives up after 2 s
  inbox pipeline waiver --repo PATH --ref dev --candidate SHA --reason "why"   ask the founder to allow exactly this commit to that branch once, without a run
      --json FILE supplies an operation payload (including structured evidence); --revision N is an optimistic lock
      --client-id ID makes a lost-response retry replay-safe. Gate is preflight, not a publication receipt.
${LEASE_HELP}
  inbox switch NAME [--to claude|pi] [--model M] [--effort E]
                                  move an agent to the other harness: it writes a handoff, a new session takes over its
                                  name, team, role and messages, and its old pane closes; the model follows the crew guide
  inbox switch --all-from pi      the same for every running agent on that harness, one by one
  inbox switch NAME --no-handoff  the same, for an agent that cannot answer (its model is unavailable): the old session is not
                                  asked; the office writes a factual handoff (checkout, git state, old transcript, open items,
                                  waiting messages) itself. Works with --all-from too
  inbox lane [PROJECT LANE]       a project's standing lanes with an attach command: connected, disconnected, busy or unknown, and who holds them
  inbox lane recover PROJECT LANE --to NAME
                                  attach the lane to NAME's running session through the project's own attach command; it never
                                  renames anyone or changes a lead, and says exactly what a fresh check confirmed or why it was refused
  inbox comment                   how to close a page comment the office gave you: the full rules (also: inbox comment --help)
  inbox comment working|fixed|declined|ask|show ID ...
  inbox surface-check --writes "GLOB,GLOB" --base SHA [--commit SHA]
                                  in the repository: the files changed from base to commit (default HEAD) outside a crew
                                  member's write surface; exits 1 when there are any. ** spans folders, * stays in one
  inbox pane [--cwd DIR]          open a pane in your herdr tab (a grid: 2x2 first, then it grows) and print its id: P=$(inbox pane)
  inbox pane --worktree SLUG      make a new worktree for a crew member through herdr (folder <repository>-SLUG beside the main
                                  checkout, branch worktree-SLUG from your checkout's branch), add it to your team, and print
                                  the id of its pane: P=$(inbox pane --worktree cosmo-intro)

The session comes from CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID or HERDR_PANE_ID, or --harness/--session.
  --session must be the id the harness registered its session under, or the reply goes to a session nobody listens to:
    claude   the value of CLAUDE_CODE_SESSION_ID
    codex    the value of CODEX_THREAD_ID
    pi       the absolute path of the live session's .jsonl file, as herdr reports it; never the id in the file's header
  A daemon submitting for a Pi agent:  inbox --harness pi --session /Users/me/.pi/agent/sessions/--repo--/2026-09-30T10-00-00_ab12.jsonl decide "Title" --option "A" --option "B"
The service is INBOX_URL (default http://127.0.0.1:4870).`;

/** The full rules for page comments, said once here; each comment message points to this. */
export const COMMENT_HELP = `inbox comment — close the loop on a page comment the office gave you (a message headed [Page comment ID])

  inbox comment working ID        say you started on it
  inbox comment fixed ID --commit SHA --note "how it was fixed" [--url URL]
  inbox comment declined ID --note "why"
  inbox comment ask ID "question" ask the page about it (state what, why, gain and architecture, as for decide)
  inbox comment show ID           its status, kind, group, question, attempts and open URL

The rules:
  - Push the fix to the team's integration branch (such as origin/dev) first, then say it is fixed.
  - fixed needs --commit (the SHA you pushed) and --note (one plain line of at most 120 characters on what changed,
    in words the founder understands). One id per call, so each comment gets its own note and commit.
  - A fixed comment stays "working" until its commit is on the integration branch, and turns fixed by itself within
    seconds of the commit reaching it. If the team has no integration branch, it turns fixed at once.
  - --url is where to see the fix when that is not the page's own "Open to check" URL.
  - declined needs --note: say why it will not be fixed.
  - ask puts a question to the page. The comment says "asked" until the page answers; the answer reaches you as a
    message on the same id, and the comment is working again.
  - The page that sent a comment is told of each status. It may edit or withdraw the comment: an edit or a
    withdrawal reaches you as a follow-up message on the same id; a withdrawal means stop work on it.
  - If the founder finds a fix still wrong, the same comment reopens (working) with their note; fix it again.
  - A comment is closed once fixed, declined or withdrawn; marking it differently then is refused.`;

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
  path: { type: "string" },
  notes: { type: "string" },
  note: { type: "string" },
  ack: { type: "boolean" },
  harness: { type: "string" },
  model: { type: "string" },
  effort: { type: "string" },
  "all-from": { type: "string" }, "no-handoff": { type: "boolean" },
  role: { type: "string" }, "role-file": { type: "string" },
  merge: { type: "string" }, "merge-file": { type: "string" },
  session: { type: "string" },
  help: { type: "boolean", short: "h" },
  writes: { type: "string", multiple: true }, commit: { type: "string" },
} as const;

type Flags = ReturnType<typeof parseArgs<{ allowPositionals: true; options: typeof OPTIONS }>>["values"];
let flags: Flags = {};
/** The flags in the order given, so each --look belongs to the --page before it. */
let order: Array<{ name: string; value: string | undefined }> = [];

function session(): SessionInput {
  const cwd = process.cwd();
  if (flags.harness && flags.session) return { harness: flags.harness as SessionInput["harness"], sessionId: flags.session, cwd };
  if (process.env.CLAUDE_CODE_SESSION_ID) return { harness: "claude", sessionId: process.env.CLAUDE_CODE_SESSION_ID, cwd };
  if (process.env.CODEX_THREAD_ID) return { harness: "codex", sessionId: process.env.CODEX_THREAD_ID, cwd };
  if (process.env.HERDR_PANE_ID) return { paneId: process.env.HERDR_PANE_ID, cwd };
  throw new Error("cannot tell which agent session this is: run inside Claude Code, Codex or a herdr pane, or pass --harness and --session");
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
  const evidence: EvidenceInput[] = [
    ...(base.evidence ?? []),
    ...order.filter((f) => f.name === "screenshot" || f.name === "video").map((f) => ({
      path: resolve(f.value!), ...(f.name === "video" ? { kind: "video" as const } : {}),
    })),
    ...(flags.url ?? []).map((url) => ({ url })),
  ];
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
  if (result.changed) console.log(whileWaiting(type, Boolean(item.recommendation && item.options?.length)));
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

/** `inbox messages`: what the office holds for a session outside herdr, as a pane would have had it typed. */
async function messages(): Promise<void> {
  const client = createAgentClient({ session: session() });
  const pending = await client.messages({ mode: "pull" });
  if (!pending.length) return console.log("No messages waiting.");
  for (const m of pending) {
    console.log(m.prompt);
    if (flags.ack) await client.acknowledgeMessage({ deliveryId: m.deliveryId });
    else console.log(`(Confirm receipt: inbox ack ${m.deliveryId})`);
    console.log("");
  }
}

async function replies(): Promise<void> {
  const s = session();
  const pending = await fetchReplies(s, "pull");
  if (!pending.length) return console.log("No replies waiting.");
  for (const r of pending) {
    console.log(formatReply(r));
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
  if (action === "hold") console.log(`On hold: ${out.checkout}\n  ${out.held?.reason}\nThe founder is told this once. Nobody is told more about this state until a commit or an edit changes it, or you run inbox unlanded release.`);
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
  if (!name) throw new Error('inbox team role needs the team: inbox team role TEAM [--role "text"] [--role-file .claude/commands/lead.md]');
  const teams = (await get<{ teams: Team[] }>("/api/world")).teams;
  const team = teams.find((t) => t.name.toLowerCase() === name.toLowerCase() || t.id === name);
  if (!team) throw new Error(`no team ${name}${teams.length ? `; the teams are ${teams.map((t) => t.name).join(", ")}` : ""}`);
  const patch = { ...(flags.role !== undefined ? { leadRole: flags.role } : {}), ...(flags["role-file"] !== undefined ? { leadRolePath: flags["role-file"] } : {}) };
  let now: Team = team;
  if (Object.keys(patch).length) {
    const res = await fetch(`${serviceUrl()}/api/world/teams/${team.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch), signal: AbortSignal.timeout(5000) });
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
  if (!name) throw new Error('inbox team merge needs the team: inbox team merge TEAM [--merge "land <checkout> <sha>"] [--merge-file .claude/commands/worktree-sync.md]');
  const teams = (await get<{ teams: Team[] }>("/api/world")).teams;
  const team = teams.find((t) => t.name.toLowerCase() === name.toLowerCase() || t.id === name);
  if (!team) throw new Error(`no team ${name}${teams.length ? `; the teams are ${teams.map((t) => t.name).join(", ")}` : ""}`);
  const patch = { ...(flags.merge !== undefined ? { mergeInstruction: flags.merge } : {}), ...(flags["merge-file"] !== undefined ? { mergeInstructionPath: flags["merge-file"] } : {}) };
  let now: Team = team;
  if (Object.keys(patch).length) {
    const res = await fetch(`${serviceUrl()}/api/world/teams/${team.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch), signal: AbortSignal.timeout(5000) });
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

/** Claude Code hook: hands queued replies to the session at its turn boundaries, and tells the office a new session's model. */
async function claudeHook(): Promise<void> {
  const input = JSON.parse(readFileSync(0, "utf8") || "{}") as { hook_event_name?: string; session_id?: string; cwd?: string };
  if (!input.session_id) return;
  const s: SessionInput = { harness: "claude", sessionId: input.session_id, cwd: input.cwd };
  // A starting session says which model it runs; the office hears it as it hears the HTTP hooks.
  if (input.hook_event_name === "SessionStart") await call("/api/hooks/claude", input, 1500).catch(() => {});
  let pending: PendingReply[];
  try {
    pending = await fetchReplies(s, "boundary");
  } catch {
    pending = []; // the inbox is not running or has no task for this session: stay out of the way
  }
  // Outside herdr nobody types the office's messages in: they come here too. A herdr pane has them typed, never both
  // (the office hands a herdr agent nothing here either).
  const client = createAgentClient({ session: s });
  const said = process.env.HERDR_PANE_ID ? [] : await client.messages({ mode: "boundary" }).catch(() => []);
  if (!pending.length && !said.length) return;
  const text = [...pending.map(formatReply), ...said.map((m) => m.prompt)].join("\n\n---\n\n");
  const event = input.hook_event_name;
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
  // Fire-and-forget: parsed on its own so no flag, session or office problem ever fails the caller.
  if (argv[0] === "pipeline" && argv[1] === "telemetry" && argv[2] === "log") return telemetryLogCommand(argv.slice(3), (harness, sessionId) => { flags = { harness, session: sessionId } as Flags; return session(); });
  const lease = leaseArgs(argv);
  if (lease) return leaseCommand(lease, (harness, sessionId) => { flags = { harness, session: sessionId } as Flags; return session(); });
  const parsed = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS, tokens: true });
  flags = parsed.values;
  order = parsed.tokens.flatMap((t) => (t.kind === "option" ? [{ name: t.name, value: t.value }] : []));
  const [command, arg] = parsed.positionals;
  if (command === "comment" && (flags.help || !arg)) return console.log(COMMENT_HELP);
  if (!command || flags.help) return console.log(HELP);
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
      if (arg === "role") return teamRoleCommand(parsed.positionals[2]);
      if (arg === "merge") return teamMergeCommand(parsed.positionals[2]);
      return console.log((await call<TeamBrief>("/api/agent/team", { session: session() })).text);
    case "crew":
      return console.log((await call<{ text: string }>("/api/agent/crew", { session: session() })).text);
    case "say": {
      const [, to, text] = parsed.positionals;
      if (!to || !text) throw new Error('inbox say needs a name and the text: inbox say NAME "text"');
      const message = await call<Message>("/api/agent/say", { session: session(), to, text, clientId: randomUUID() });
      if (message.toFounder) return console.log("Said to the founder: it shows in your panel in the office.");
      const offline = [...new Set(message.deliveries.flatMap((d) => d.offline ?? []))];
      if (offline.length) return console.log(`Queued for ${to}, but ${offline.join(" and ")} ${offline.length === 1 ? "is" : "are"} offline: it waits until they are back. If it holds you up for long, the founder is asked to make someone else lead, unless the lead works from a desktop session, which is never replaced.`);
      return console.log(`Sent to ${to}: it is typed into their terminal once they are free (${message.deliveries.length} ${message.deliveries.length === 1 ? "agent" : "agents"}).`);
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
    case "switch":
      return switchAgents(arg);
    case "lane":
      return laneCommand(parsed.positionals.slice(1));
    case "comment":
      return commentCommand(arg, parsed.positionals[2], parsed.positionals[3]);
    case "surface-check":
      return surfaceCheck();
    case "pane": {
      if (flags.worktree !== undefined) {
        // A crew member's own worktree, made by the office through herdr; the pane id alone goes to stdout for P=$(…).
        const made = await call<{ paneId: string; path: string; branch: string; base: string | null }>("/api/agent/worktree", { session: session(), slug: flags.worktree }, 40_000);
        console.error(`inbox: worktree ${made.path} on branch ${made.branch}${made.base ? ` from ${made.base}` : ""}, one of your team's; its pane:`);
        return console.log(made.paneId);
      }
      const paneId = await openPane(resolve(flags.cwd ?? process.cwd()));
      // The agent that starts there joins the caller's team even outside its worktree. Opening the pane has worked, so this only warns.
      await call("/api/agent/pane", { session: session(), paneId }).catch((err: Error) => console.error(`inbox: the pane is open, but the office was not told whose crew it is for: ${err.message}`));
      return console.log(paneId);
    }
    case "hook":
      if (arg !== "claude") throw new Error("supported hooks: claude");
      return claudeHook();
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

/** `inbox comment working|fixed|declined|ask|show ID`: closes the loop on a page comment, or asks its page; the page is told. */
async function commentCommand(sub: string | undefined, id: string | undefined, question: string | undefined): Promise<void> {
  if (!sub || !id) throw new Error(`inbox comment needs what and which: inbox comment working|fixed|declined|ask|show ID (the rules: inbox comment --help)`);
  if (sub === "show") return console.log(commentLine(await get<PageComment>(`/api/page-comments/${encodeURIComponent(id)}`)));
  // Who marks it is recorded when this runs in an agent session; the founder may run it from any shell.
  let s: SessionInput | undefined;
  try { s = session(); } catch { s = undefined; }
  if (sub === "ask") {
    if (!question?.trim()) throw new Error('say what to ask: inbox comment ask ID "question"');
    const out = await call<PageComment>(`/api/page-comments/${encodeURIComponent(id)}/ask`, { question, ...(s ? { session: s } : {}) });
    return console.log(`${commentLine(out)}\nThe page is asked; its answer reaches you as a message on ${out.id}.`);
  }
  if (!(AGENT_COMMENT_STATUSES as readonly string[]).includes(sub)) throw new Error(`unknown comment status "${sub}": use working, fixed, declined, ask or show (the rules: inbox comment --help)`);
  if (sub === "declined" && !flags.note?.trim()) throw new Error(`say why it will not be fixed: inbox comment declined ${id} --note "why"`);
  if (sub === "fixed" && !flags.note?.trim()) throw new Error(`say how it was fixed, in a few words (at most 120 characters): inbox comment fixed ${id} --commit SHA --note "Packets now fly inside a faint cone toward Earth." (push the fix to the integration branch first; the rules: inbox comment --help)`);
  const url = flags.url?.at(-1);
  const out = await call<PageComment>(`/api/page-comments/${encodeURIComponent(id)}/status`, { status: sub, note: flags.note, url, commit: flags.commit, ...(s ? { session: s } : {}) });
  if (sub === "fixed" && out.landing) {
    const short = out.landing.commit.slice(0, 10);
    return console.log(`${commentLine(out)}\nWaiting for ${out.landing.branch}: commit ${short} is not on origin/${out.landing.branch} yet, so the comment stays working. It turns fixed by itself within seconds of the commit reaching the branch; push it there if you have not.`);
  }
  if (sub === "fixed" && out.status === "fixed" && out.commit) return console.log(`${commentLine(out)}\nFixed: commit ${out.commit.slice(0, 10)} is on the team's integration branch (or the team has none). The page that sent it is told.`);
  console.log(`${commentLine(out)}\nThe page that sent it is told.`);
}

/** What `inbox comment show` (and each status call) prints of a comment, earlier attempts and a release included. */
export function commentLine(c: PageComment): string {
  const where = c.page.title ?? c.page.url ?? "a page";
  return [
    `Comment ${c.id} to ${c.teamName || c.teamId}: ${c.status}${c.note ? ` (${c.note})` : ""}`,
    `  on ${where}`,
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


export function run(argv = process.argv.slice(2)): void {
  main(argv).catch((err: Error) => {
    console.error(`inbox: ${err.message}`);
    process.exit(1);
  });
}
