// `inbox help COMMAND` and `inbox COMMAND --help`: the detail behind the short command list in `inbox --help`.

import { fileURLToPath } from "node:url";
import { LEASE_HELP } from "./lease.ts";
import { MILESTONE_LIMIT, MIN_CONSEQUENCE, SOFT_CAPS } from "../shared/decision.ts";

/** The improvement review's procedure, in this office's own checkout, so a lead in any repository can open it. */
export const REVIEW_DOC = fileURLToPath(new URL("../../docs/improvement-review.md", import.meta.url));

export const DETAIL: Record<string, string> = {
  "decide": `  inbox decide  "The question?" --request "…" --context "…" --option "Label: explanation" --option "…" --recommend "…"
  inbox decide  "The open question?" --request "…"        (no options: the founder answers in words)
      common: --request "what you need"  --context "…"  --screenshot FILE (repeat)  --video FILE (repeat)  --url URL (repeat)
              --caption "what it shows" (after a --screenshot, --video or --url)
              --key KEY (resubmitting a key revises that item)  --task "task name"  --nonblocking | --blocking
              --json FILE|-   (a full SubmitInput item; flags override)

  The founder answers from the card alone: they have not read your notes, your brief or the code. Write so
  someone who knows the product but not your work can choose. Use plain words; define a term the first time
  or leave it out. No file paths, commit hashes, run or item ids, or team jargon in the title, request or
  options (the office warns you about the ones it can spot).

    title      the question itself.
    --request  what you need, and what happens if nobody answers.
    --context  what the founder needs to know to choose, in a few plain sentences that state four things so the founder can judge
               whether it is worth it: what the change is, why, the gain (with numbers where you have them: today's
               figure and the expected one) and the architecture (does it make the product simpler, or add risk).
               Labelling them What / Why / Gain / Architecture is fine. It is shown open on the card, above the options.
    --option   "Label: explanation". The explanation, at least ${MIN_CONSEQUENCE} characters, says what changes, what the
               founder gets, what it costs or risks, and whether it can be undone. Shorter is refused.
    --recommend  your pick and why, starting with its label.

    inbox decide "Should the tutor cover the slider or push it aside?" \\
      --request "I need this to finish the isotope step. Until you answer I'll keep it docked." \\
      --context "What: tutor overlays the stage, or the stage narrows beside it. Why: on a laptop the overlay hides the slider students must drag. Gain: the slider stays visible at laptop size; today 3 of 5 test students missed it. Architecture: docked is simpler (less layout code); overlay keeps a risk of covering other controls." \\
      --option "Overlay: the tutor sits over the right third of the lesson. Nothing moves, but the slider is hidden while the tutor talks. Easy to switch later." \\
      --option "Docked: the lesson narrows while the tutor talks, so everything stays visible. The lesson is a little smaller on a laptop. Easy to switch later." \\
      --recommend "Docked, because the lesson depends on the slider staying in view"

  Options are optional. Give two or more when the choice is between things you can name; give none
  for an open question that needs words. The founder then answers in a text box and you get
  "Answer: <their text>". One option is refused (that is not a choice), and --recommend needs options,
  since it picks one. Resubmit with the same --key to revise either kind.

    inbox decide "Which lesson should the demo open on?" --request "I need it to finish the landing page; until you answer I'll use the pendulum." --key comment:42

  The founder may take minutes or hours to answer, so after submitting keep working on whatever does not depend on it, and for a decide with a recommendation prepare that path but do nothing irreversible until they answer: the answer is the approval, never your recommendation. Check \`inbox replies\` when you next stop.

  A try answers as "Approved" (done, maybe with a note) or "Needs changes" (the note says what); a milestone as accepted or changes requested.

  --video copies MP4, WebM or MOV files up to 200 MB each; playback depends on browser codec support.
  --screenshot copies images, PDFs, Markdown or text up to 20 MB (and also accepts videos).
  Only explicitly attached regular files are copied; never dotfiles.

  Keep the title near ${SOFT_CAPS.title} characters and the request near ${SOFT_CAPS.request}; longer is accepted with a hint.`,
  "try": `  inbox try     "Title" --preview URL [--check "what to do and expect"] [--viewport phone] [--setup "…"]
  inbox try     "Title" --page "Label=URL" [--look "what to look at"] --page … [--check "…"]
      common: --request "what you need"  --context "…"  --screenshot FILE (repeat)  --video FILE (repeat)  --url URL (repeat)
              --key KEY (resubmitting a key revises that item)  --task "task name"  --nonblocking | --blocking
              --json FILE|-   (a full SubmitInput item; flags override)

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

  Keep the title near ${SOFT_CAPS.title} characters and the request near ${SOFT_CAPS.request}; longer is accepted with a hint.`,
  "milestone": `  inbox milestone "Title" --context "why, in a sentence or two" --fixed "what changed, in a sentence or two" --screenshot FILE
      common: --request "what you need"  --context "…"  --screenshot FILE (repeat)  --video FILE (repeat)  --url URL (repeat)
              --key KEY (resubmitting a key revises that item)  --task "task name"  --nonblocking | --blocking
              --marker pc-ID (repeat: a page comment of your team's it presents; no card)  --also "what no comment covers"
              --json FILE|-   (a full SubmitInput item; flags override)

  A fix that belongs to a page comment is shown by the comment, not by a card: name it with --marker.

  A milestone is read in seconds, so keep it short: the context says why (one or two sentences), --fixed says
  what was fixed or changed (one or two plain sentences), and the screenshots, pages or video carry everything else.
  Each is at most ${MILESTONE_LIMIT} characters, --fixed is required, and a longer one is refused: move detail into the
  screenshots or pages, or leave it out. For example:

    inbox milestone "Camera stations share one framing" \\
      --context "Stations framed the room differently, so the camera jumped between them." \\
      --fixed "Every station now moves the camera through the same framing function." \\
      --screenshot out/stations.png --page "Office=http://localhost:5173/world"

  The founder may take minutes or hours to answer, so after submitting keep working on whatever does not depend on it, and for a decide with a recommendation prepare that path but do nothing irreversible until they answer: the answer is the approval, never your recommendation. Check \`inbox replies\` when you next stop.

  A try answers as "Approved" (done, maybe with a note) or "Needs changes" (the note says what); a milestone as accepted or changes requested.
  A milestone with --marker is kept in the history and makes no card: the founder judges the comments. When it also shows
  work no comment covers, say what with --also: that makes a card for that work. With --run it always has a card.

  --video copies MP4, WebM or MOV files up to 200 MB each; playback depends on browser codec support.
  --screenshot copies images, PDFs, Markdown or text up to 20 MB (and also accepts videos).
  Only explicitly attached regular files are copied; never dotfiles.

  Keep the title near ${SOFT_CAPS.title} characters and the request near ${SOFT_CAPS.request}; longer is accepted with a hint.`,
  "replies": `  inbox activity "what you are doing now" [--next "next milestone"]
  inbox replies [--ack]          print answers waiting for this session
  inbox ack DELIVERY_ID           confirm you have received an answer (or an office message, by its delivery or message id)
  inbox messages [--ack] [--all | --last N]
                                  outside herdr: print office messages waiting for this session (a herdr pane has them typed in):
                                  the newest 5 in full, older ones still waiting as one line each; --all prints every one,
                                  --last N the newest N. --ack settles the ones printed in full
  inbox reply KEY "text" [--interim] [--settles]
                                  answer the founder on one of your items (key or id), where they wrote: the card shows it
                                  at once and the turn is theirs again. --interim: a progress line, your answer still owed.
                                  --settles (decide only): their words decided it, so its options are retired; refused for a
                                  try or milestone (their Accept is theirs to give) and for a pipeline approval
  inbox withdraw KEY | inbox resolve KEY`,
  "hook": `  inbox hook claude|codex         Claude Code or Codex command hook (SessionStart / UserPromptSubmit / Stop): answers, and outside
                                  herdr office messages, at the session's turn boundaries; the same hook command for all three events.
                                  Codex also tells the office its model. Silent, exit 0, when the office is not running
  inbox statusline                Claude Code statusline: tells the office the plan's 5-hour and weekly use, prints them
  inbox mcp                       the office's tools for this session as an MCP server on stdio (talk protocol v2): the harness starts
                                  it; the tools are your seat's (role and team features), each a call to the office. --handle H: the
                                  session the office runs as H, as the office starts it`,
  "team": `  inbox team                      who you are, your project, your part in it, what waits for you
  inbox hello                     outside herdr (a Claude Code desktop session): make this session known to the office, no task needed.
                                  Said in a team's worktree (its own or one of its checkouts), it puts you on that team as a member
  inbox team create NAME [--purpose "…"]
                                  outside herdr: a new project you lead yourself, in a worktree beside the main checkout of this
                                  repository on a new branch from its branch; no lead is started for it. You are shown at the main
                                  checkout, and the team starts with the repository's merge instruction. Prints the worktree's path
  inbox team checkout [NAME]      a crew worktree with no pane, for a desktop session to work in: as inbox pane makes one
                                  (folder <repository>-NAME, crew-N without a name, from where work lands, a dev server port when
                                  the repository declares one), to start the session in yourself; inbox pane finish NAME removes
                                  it, and finishing the project removes it with the project. Prints its path
  inbox team protocol             the office's lead protocol, as your team's lead is given it at every start before the team's own part
                                  (a standing team's with its standing part), and where that own part comes from. A team's own
                                  command can run this and then follow its own file
  inbox team role TEAM [--role "text"] [--role-file PATH]
                                  a team's own part of its lead role: shown, or set (an empty value clears it). The office gives it to the
                                  lead on every start after its own lead protocol, adding to it; the file (in the team's repository) is read afresh each time
  inbox team merge TEAM [--merge "text"] [--merge-file PATH]
                                  how a team lands work, e.g. "land <checkout> <sha>" or .claude/skills/worktree-sync/SKILL.md: shown, or set (an empty value
                                  clears it). Given to every lead and crew brief and to an agent that goes idle with work that never landed`,
  "unlanded": `  inbox unlanded                  the unlanded work the office watches or holds for your team: where, how much, how far it has told
  inbox unlanded hold "why" [--path DIR]
                                  for work that must not land yet (a snapshot that lands from elsewhere, say): hold the reminders for
                                  the worktree's state as it is now (default: your own worktree). The reason is shown in the team
                                  panel, and the lead is told it once if the state still waits after an hour; nobody is told more about
                                  it until a commit or an edit changes the state
  inbox unlanded release [--path DIR]
                                  end the hold: the reminders go on, their clocks starting again now
                                  (your own worktree, or any worktree of the team you lead)`,
  "crew": `  inbox crew                      the active crew preset and guide: which harness and model to start, under the founder's switch
  inbox crew start --rule N --writes "GLOB,GLOB" [--slug NAME | --shared] "task"
                                  start a member on the guide's rule N (or otherwise) as the guide says now, in the office or in
                                  herdr: a worktree of its own (--slug names it; --shared: your checkout instead), the member, and
                                  its task with the Writes line as your message, in one call; prints its name, handle or pane,
                                  worktree, model and the task's thread. inbox crew shows it as the Start line of a choice that
                                  runs in the office
  inbox crew finish NAME [--force]
                                  once a member's work has landed: end its session or close its pane, and remove its crew
                                  worktree, branch and port (as inbox pane finish); one in your checkout is only closed. A
                                  commit replayed onto the integration branch (rebased or cherry-picked, the same patch) has
                                  landed. --force finishes it with commits not landed, and keeps its branch. Files git
                                  ignores there are kept, as inbox pane finish keeps them
  inbox crew revive NAME          bring back a crew member of yours that a restart cut, or whose finish was refused after its
                                  session had ended, as it ran, with its own conversation; in a revived project, also a finished one
  inbox crew move NAME --to TEAM  move a member of your crew (its name or its crew worktree) to another team of the same repository,
                                  with its crew worktree and dev server port: its pane, conversation, branch and uncommitted work stay
                                  as they are; it reports to that team's lead from now on, and it and that lead are told`,
  "say": `  inbox say NAME "text"           message an agent, project, team or a project's lane by name; it arrives when they are free
  inbox say founder "text"        answer the founder in a sentence or two; shown beside you in the office
  inbox say --thread T "text"     answer on a thread: only those you talked with on it get it
      --fyi                       nobody needs to act on it: read with the next turn, or within 9 minutes; one quiet for over an hour is not
                                  started for it, and reads it when something else starts a turn
      --urgent                    a lead to its own crew: goes into a running turn, read when its tool calls end (not in a terminal);
                                  a lead's answer on a member's --thread does so without it`,
  "handoff": `  inbox handoff "Title" --summary "what was done, where, how to check it" [--to TEAM]
  inbox handoff --work ID --summary "what changed"      hand it over again after changes
  inbox review ID accept|changes --notes "…"            your team's verdict on work handed to it
      protected handoff/review: --run RUN [--round N --candidate SHA --node INTERNAL_REVIEW]
      milestone/try --run RUN binds the exact run candidate, not the lead's checkout`,
  "pipeline": `  inbox pipeline start [--base BASE --candidate SHA --checkout DIR --work ID --work-round N]
  inbox pipeline branch RUN [--select field=value (repeat)] --notes "why" [--candidate SHA]
  inbox pipeline branch RUN --base SHA [--candidate SHA] --notes "why" [--client-id ID]
  inbox pipeline abandon RUN --notes "why" [--client-id ID]
  inbox pipeline assign RUN NODE AGENT
  inbox pipeline report RUN NODE --report FILE [--screenshot FILE (repeat) --url URL (repeat)] --notes "result"
      --screenshot and --url add artifact evidence; each flag and its value are their own words (a list built in one
      $VAR is one word in zsh: use an array, "\${a[@]}"); a word past RUN NODE is refused, nothing sent
  inbox pipeline done RUN NODE [--report FILE --check "command" --exit-code 0] --notes "result"
      crew: complete the step assigned to you, with its evidence (the same rules as the first mate's). The plan (run-bound),
      approvals, another member's step, and every step in a workflow with "closedBy": "lead" stay the first mate's.
      first mate: complete any step, or endorse a crew report; start, branch, assign, reopen, abandon and delivery are yours
      crew with an active build or repair step (by crew, carry added-commits) may move the pin over the commits they added,
      with branch RUN --candidate HEAD --notes "why" in the checkout the run is pinned in: a clean checkout, and only
      ordinary commits on top of the pinned one (no amend, rebase or merge)
  inbox pipeline reopen RUN NODE --notes "why"            first mate: undo a completion; its crew must bring new evidence to close it again
  inbox pipeline check RUN NODE [--complete] [--notes "result"]
      for a step that names its required command(s): runs each in the run's candidate checkout (this process, never the office),
      records command, exit code, duration, the output's end and the candidate SHA, and submits it as a report (--complete: as
      done, by its assignee or the first mate, only if every command exits 0). Free-form --check evidence is refused for such a step.
      a failing check counts only as "fails as on base": first record the same command on the run's base
      with report|done ... --check "command" --exit-code N --on-base, then the candidate's run with the same N
  inbox pipeline status [RUN]
  inbox pipeline gate --operation push|pr|merge|land|publish --repo PATH --ref REF --candidate SHA --run RUN [--round N]
  inbox pipeline land RUN --candidate SHA (--rebased SHA --onto SHA [--checked "COMMAND"] | --deferred CLASS)
      a landing tool's report: it landed a copy of the run's candidate rebased onto onto (and ran COMMAND on it), or deferred (run-pinned, rebase-conflict, …);
      the office records a copy only when it is the same change, and delivers the run as it once it is on origin/dev and every step is done
  inbox pipeline telemetry [RUN] [--team TEAM --kind gate|integration|publication|lease|attempt --since ISO --limit N]
      read-only JSON: gate results (refusals too), re-base/re-pin/re-branch, publication pending/resolved, capture leases/attempts,
      founder decision waits, and coverageStartedAt (logged kinds before it are not measured)
  inbox pipeline telemetry log --kind lease --action grant|release|expire --lease ID --holder NAME [--run RUN --resource TEXT --at ISO]
  inbox pipeline telemetry log --kind attempt --attempt ID --outcome started|succeeded|failed|abandoned [--lease ID --run RUN --reason CODE --at ISO]
      report a capture lease or attempt; fire-and-forget: always exits 0 (warns on stderr), gives up after 2 s
  inbox pipeline install-hooks CHECKOUT [--dry-run] [--uninstall] [--delivery-mode office|autonomous]
      [--allow-main-push REPO]... [--disallow-main-push REPO]...    owner only: install this project's delivery guard;
      --allow-main-push lets this project's autonomous guard pass fast-forward pushes and merges to REPO's main/master
  inbox pipeline install-hooks CHECKOUT --status                  read-only: delivery mode and any repository exempt from the main/master refusal
  inbox pipeline waiver --repo PATH --ref dev --candidate SHA --reason "why"   ask the founder to allow exactly this commit to that branch once, without a run
      --json FILE supplies an operation payload (including structured evidence); --revision N is an optimistic lock
      --client-id ID makes a lost-response retry replay-safe. Gate is preflight, not a publication receipt.`,
  "agent": `  inbox agent model NAME MODEL    change the model a running Claude session in the office is on, without stopping it: from its
                                  next request on, a running turn's included, and kept when it is resumed or restarted. NAME is
                                  its office name or the name its session was started under; MODEL is a model id
                                  (claude-opus-5-6) or claude's own alias (opus). An agent in a terminal: /model there. To another harness: inbox switch.
                                  A session above the highest effort MODEL may run at comes down to it with the change`,
  "switch": `  inbox switch NAME [--to claude|pi] [--model M] [--effort E]
                                  move an agent to the other harness: it writes a handoff, a new session takes over its
                                  name, team, role and messages, and its old pane closes; the model follows the crew guide;
                                  an effort above the highest its model may run at (inbox crew says it) is refused
  inbox switch --all-from pi      the same for every running agent on that harness, one by one
  inbox switch NAME --no-handoff  the same, for an agent that cannot answer (its model is unavailable): the old session is not
                                  asked; the office writes a factual handoff (checkout, git state, old transcript, open items,
                                  waiting messages) itself. Works with --all-from too`,
  "lane": `  inbox lane [PROJECT LANE]       a project's standing lanes with an attach command: connected, disconnected, busy or unknown, and who holds them
  inbox lane recover PROJECT LANE --to NAME
                                  attach the lane to NAME's running session through the project's own attach command; it never
                                  renames anyone or changes a lead, and says exactly what a fresh check confirmed or why it was refused`,
  "server": `  inbox server status             your repository's own server, which the Mac runs (orchestrator.json mainServer, installed by the
                                  founder in Settings): running, starting, failing or stopped, why, and its log's last lines
  inbox server restart            a lead: stop it and have it started again; it may take up to half a minute. Never stop it by
                                  its process or port: launchd starts it again. The founder installs and removes it`,
  "surface-check": `  inbox surface-check --writes "GLOB,GLOB" --base SHA [--commit SHA]
                                  in the repository: the files changed from base to commit (default HEAD) outside a crew
                                  member's write surface; exits 1 when there are any. ** spans folders, * stays in one`,
  "pane": `  inbox pane [--worktree SLUG]    start a crew member's place: a worktree of its own beside the main checkout (folder
                                  <repository>-SLUG, branch worktree-SLUG; crew-1, crew-2, … without --worktree), made through
                                  herdr from where work lands (orchestrator.json's integrationBranch, origin/<it> when fetched,
                                  else the main checkout's branch; never fetched), made one of your team's, with a pane in it.
                                  When orchestrator.json has a devServer, the worktree is given a dev server port of its own, in
                                  the pane as its variable (devServer.env, default PORT). Prints the pane's id: P=$(inbox pane)
  inbox pane --shared [--cwd DIR] open a pane in your own checkout (or DIR), shared with you, instead, in your herdr tab (a grid:
                                  2x2 first, then it grows): P=$(inbox pane --shared)
  inbox pane finish SLUG [--force]
                                  once a crew worktree's work has landed: close its panes and its own workspace, remove it and
                                  its branch, and free its port. Refused while someone works there, while anything runs
                                  there that its own agents are not known to have started (what they left running is stopped),
                                  or while anything is uncommitted; commits not on the integration branch refuse
                                  too (one replayed onto it, the same patch, has landed), unless --force, which keeps the
                                  branch. Files git ignores there are moved, not deleted, to the office's team-leftovers
                                  folder, and the note says how many, how big and where; build output (node_modules, .next,
                                  dist, build, coverage, caches) goes with the folder. An .env file with a setting
                                  the main checkout's lacks or has otherwise refuses the finish, by the setting's name (the
                                  worktree's own dev server port does not count). A removal that stops part way says what is left
                                  and keeps the record: run it again to finish it, also for a half-removed folder whose record
                                  is gone (by its name)`,
  "cards": `  Cards: a reply, a question or a fix on a page comment may be a card that the page and the office both show.
  Images upload as --image always does; a video (MP4, MOV or WebM, at most 200 MB) is copied by the office from the
  path you give, which only a local call may name.

  inbox comment reply ID "what you found" --title "Finding: …" [--image FILE] [--video FILE] [--caption "text"]…
                                   a finding; each --caption names the --image or --video just before it
  inbox comment ask ID "What… Why… Gain… Architecture…" --option "Label: what happens" --option "…" [--recommend Label]
       [--title "…"] [--image FILE] [--video FILE] [--caption "text"]…
                                   2 to 6 options, each "Label: what happens"; the founder chooses one on the page or in
                                   the office, and it reaches you as the answer: "The founder chose: Label (what happens)",
                                   with their note if they wrote one
  inbox comment fixed ID --commit SHA --note "…" --title "Fixed: please check" [--image FILE] [--video FILE]
                                   "fixed, please check", with what to look at

  Plans: on a comment of kind "plan" (the page's "Plan this" markers) every reply and question of yours is a plan card:
  a reply is a plan to read, an ask with --option a plan to choose. There is no flag for it; a fix is never a plan.

  --title, --video and --caption make a reply a card; without them --image on a reply stays a plain image. Everywhere
  else --image makes a card too, and --option does on ask. A card carries at most 8 images and videos. --option and --recommend belong
  on ask.`,
  "session": `The session comes from CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID or HERDR_PANE_ID, or --harness/--session.
  --session must be the id the harness registered its session under, or the reply goes to a session nobody listens to:
    claude   the value of CLAUDE_CODE_SESSION_ID
    codex    the value of CODEX_THREAD_ID
    pi       the absolute path of the live session's .jsonl file, as herdr reports it; never the id in the file's header
  A daemon submitting for a Pi agent:  inbox --harness pi --session /Users/me/.pi/agent/sessions/--repo--/2026-09-30T10-00-00_ab12.jsonl decide "Title" --option "A" --option "B"
The service is INBOX_URL (default http://127.0.0.1:4870).`,
  lease: LEASE_HELP.trim(),
  "metrics": `  inbox metrics [--project SLUG|all] [--from DAY --to DAY] [--json]
                                  run metrics from the office's own records, for local days (default: the last 7 through
                                  today): each project's runs (filed under the team of the agent that ran them), active time
                                  by phase, checks, tokens (fresh apart from cache reads; runs whose records say none are
                                  counted, never summed as 0), landings (first-parent commits on its landing branch) and
                                  reverts, the founder's still-wrong returns and change requests, the captures (each hold
                                  once: waited, used, pictures, and whose fit no page comment), and the registry's metrics
                                  (land-min, land-tokens, check-share, … @project or @all); then all projects, and the office
                                  runs filed under no team. --json prints GET /api/metrics as it is
  inbox metrics --measure-trailers [--project SLUG|all] [--json]
                                  every Measure: trailer on each project's landing branch (Measure: <id>, baseline N
                                  (<window>), with Expect:/Revert-if: <id> <op> N), re-measured: the registry's value over
                                  the baseline window and as long again after the commit, its conditions, and one word
                                  (helped, worse, no change, too few, not due, unmeasured, unparsed). @all in a project's
                                  trailer is that project; FysikLab's own ids (gate-min, …) are named, no longer measured
  The improvement review that reads these runs only when the founder asks: inbox help improvement-review`,
  "improvement-review": `  The improvement review: how a lead investigates the office's efficiency and quality from its own records
  (inbox metrics, --measure-trailers, the landing branch) and presents at most three findings to the founder as one item.
  A lead runs it only when the founder asks for one in their own words: never on a schedule or as a step of anything
  else, and nothing in the office starts it. In this repository the founder can start it as /improvement-review SCOPE
  [question] (a project skill that sends you here). Read it in full before you start:
    ${REVIEW_DOC}`,
};

/** The commands that share another command's detail. */
const ALIASES: Record<string, string> = {
  activity: "replies", ack: "replies", messages: "replies", withdraw: "replies", resolve: "replies", reply: "replies",
  statusline: "hook", hello: "team", review: "handoff",
};

/** What `inbox --help` prints: one line per kind of command, about 800 characters; the detail is one command away. */
export const HELP = `inbox — review items and the office, from any shell. Detail: inbox help COMMAND (or inbox COMMAND --help)

  ask the founder  decide "Q?" --request … --option …   try "Title" --preview URL   milestone "Title" --context … --fixed … --screenshot FILE
  answers          replies [--ack]  ack ID  reply KEY "text"  messages  withdraw KEY  resolve KEY  activity "doing now"
  the office       team [--brief]  crew  hello  say NAME|founder "text"  handoff  review  unlanded  switch  lane  comment  cards  pane  metrics
  pipeline         pipeline start|branch|abandon|assign|report|done|reopen|check|status|gate|land|telemetry|waiver  lease  surface-check
  hooks            hook claude|codex  statusline

Session: CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID or HERDR_PANE_ID, or --harness H --session ID (inbox help session). Service: INBOX_URL.`;

/** The detail for one command (its name, or a command that shares its topic), or null when there is none. */
export function detailFor(command: string): string | null {
  const topic = ALIASES[command] ?? command;
  const text = DETAIL[topic];
  return text ? text.replace(/^\n+/, "") : null;
}

export const topicNames = (): string[] => [...new Set([...Object.keys(DETAIL), ...Object.keys(ALIASES), "comment"])].sort();
