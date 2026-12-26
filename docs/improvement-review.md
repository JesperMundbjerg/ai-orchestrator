# Improvement review

**A lead runs this review only when the founder asks for one in their own words.** Never on a schedule, never as a step
of anything else (a landing, a handoff, a finished project, a reminder, a metric crossing a line), and never because
another agent asks. Nothing in the office starts it, and nothing in it starts itself again. `due` in the trailer output
means a change's after window has passed, so its verdict can be judged; it is not a signal to run.

It investigates how well and how cheaply the office's work goes, from the evidence the office already keeps, and presents
decisions without inventing measurements. It is analysis, not repair: it implements nothing, queues nothing and plans
nothing unless the founder asks for that afterwards.

Generalised from FysikLab's own improvement review (space-shuttle, 2026-12-15), which this one has since replaced there
too. This is a document a lead reads. The founder can also start it as `/improvement-review
SCOPE [question]`: a project skill in this repository only (`.claude/skills/improvement-review/SKILL.md`: Claude Code
finds it in a terminal here, and the office hands it to the crew sessions it runs here as `project:improvement-review`,
while a lead it runs keeps its seat's tools), which takes its arguments as the scope and question and sends the lead
here. Only the founder invokes it (`disable-model-invocation`); there are no settings, hooks or files for it in
`~/.claude`, `~/.pi` or `~/.codex`. `inbox help improvement-review` points here.

## Standing focus: from a comment to the founder seeing its fix

Every review measures this, whatever else its question asks, and looks for the change that shortens it most (the
founder's FysikLab review, 2026-12-21): when the founder makes a comment, they should see a fix as quickly as possible.
Per comment, each stage on its own:

1. **Comment → fixed:** from the comment being added to the fix being committed.
2. **Fixed → on dev:** to the landing that put that fix on the integration branch.
3. **On dev → seen:** to the founder seeing it there (opening its marker or its page, or giving his verdict).
4. **Seen → verdict:** to the founder's verdict on it (resolved, or still wrong and back to stage 1).

Give each stage and the whole, over the window, as the median and the tail (the 90th percentile and the slowest
comment), with how many comments each figure counts. A comment still open at the window's end counts at its age then, in
the stage it has reached: leaving it out would drop exactly the slow ones. A stage the records do not time stays
unknown, and the review says which.

The office measures these per round (the comment, and each time the founder sent it back still wrong) from its own
records: `inbox metrics` prints a `comment → visible` line per scope and team, `GET /api/metrics` gives `commentTiming`,
and the registry has `comment-min:<stage>@<scope>` (median), `comment-p90-min:<stage>@<scope>` and
`comment-max-min:<stage>@<scope>` for stage `fixed`, `waiting`, `working`, `on-dev`, `seen`, `verdict` and `whole` (comment to seen). Its
"seen" is the founder first opening the fix's marker or its page once the fix is on dev (the office's widget in his
browser reports it, never a browser under automation), or his verdict when that came first; for a FysikLab scope,
compare it with the dev reflog below, which says when his checkout moved. Every comment counts, agents' included:
FysikLab's founder editor and its agents both send namespaced request ids (`comment:`, `reply:`, `translation:` …
against `pr-review:` or none), so the office cannot tell which ones the founder wrote. Rounds fixed before the office
kept these times (2026-12-21) have on dev at their `fixedAt` and are seen only by a verdict; compute what matters there
by hand from the records below, say how, and do not add metrics or code as part of the review.

`waiting` and `working` split `fixed` at the team's first `inbox comment working` in the round. Rounds begun before the
office kept that mark, and rounds fixed without one, are unknown in both: give their number beside the medians. The mark
says when someone said they started, not that they worked from then on: someone may mark several comments at once and
then take them one by one, so the later ones' waiting reads as working. Time spent on the founder's answer to a question
falls in whichever part it was asked in. Early figures have more unknowns: agents were first asked to mark one sent back
on 2026-12-26, and a running lead reads its changed brief only when its session starts again.

`still-wrong-per-comment@<scope>` counts, per comment added in the window, the times the founder sent a **fix** on it back
as still wrong. A verdict on a round with no fix (an answer that was still unclear, a decline not accepted) is not a
failed fix and is not counted. A team no record names a project for (one forgotten before the office kept finished
projects) has its comments, and their timing, filed under the project whose repository holds its comments' fix commits,
when those found are all one project's. The page's origin does not count: projects share one.
Comments that stay unfiled are in no scope; `inbox metrics` says how many it left out.

Part of fixed → on dev is a pipeline run waiting for a rebase by hand: the registry's `rebase-wait-min@<scope>` (median)
and `rebase-wait-min-p90@<scope>` (90th percentile) time it, from the rebase ask to the run's rebased round, with how
many runs they count. The ask is the team lead's message telling the crew to rebase ("Dev moved: … Rebase …", the most
common: 60 of 86 asks in the week to 2026-12-21), a landing its tool deferred, or the gate's "Rebase first"; the
earliest since the run's last rebased round starts the wait.

Full test suites in the office's own repository (founder decision "Tests only", 2026-12-21) have two ids, for that scope
only. `suites-per-landing@ai-orchestrator` is how many ran per landed commit; `suite-overlap-h-per-day@ai-orchestrator`
is the hours a day with two or more running at once. They come from the agents' session transcripts, read on as the run
records are, and a suite that went through the queue has the queue log's exact times, so waiting is never counted as
running. The suite `npm run land` runs on its clean copy is in no transcript and is taken from the queue's log, once
each, from the first suite counted on; one killed before it ended has no line and is not counted. An agent's suite
without a line of the log has its call's times, less 50 s for a typecheck chained before it and 106 s for a build or
typecheck after it (their averages 2026-12-15..2026-12-21). The landing's suites were not counted before 2026-12-26:
figures read before then are of agents' suites alone, and so are the baselines, over 2026-12-19 07:00 to
2026-12-21 22:45: 2.5 (392 suites over 157 landings) and 2.36 h a day (6.3 h). What they do not see:

- a suite someone types in a terminal outside an agent's session (other than the landing's), and one a subagent runs;
- days before counting began, when the office first ran with it: a window reaching back further is measured from there,
  and one wholly before it is unmeasured, not zero;
- a background suite whose end nothing told, which is given a usual length (`known` = `assumed`), and one cut off while it
  waited in the background, which still counts by its call's times.

## What it takes

- **A scope:** one office project's slug (as `inbox metrics` names it) or `all`. Everything below uses that scope.
- **Optionally, a question** from the founder. With none, review recent efficiency, quality and repeated problems.

## The evidence

All of it is read only, and all of it is what the office or the project already records:

- `inbox metrics --measure-trailers --project SCOPE --json`: every `Measure:` trailer on the scope's landing branches,
  re-measured: the registry's value over the baseline window and over as long again after the commit, sample sizes, the
  `Expect:`/`Revert-if:` conditions and one verdict (`helped`, `worse`, `no change`, `too few`, `not due`, `unmeasured`,
  `unparsed`).
- `inbox metrics --project SCOPE --from DAY --to DAY --json` (`GET /api/metrics`): per project and team, runs, active
  time by phase (checks, apply, review, commit, wait, setup, model), checks per script, errors, tokens (fresh apart from
  cache reads), landings and reverts on the landing branch, the founder's still-wrong returns of fixes on page comments and
  change requests on items, the registry's metrics, and the office runs filed under no team and page comments filed under
  no project.
- The registry's ids (`src/server/metrics/registry.ts`), each ending `@all` or `@<project>`: `land-min`, `land-tokens`,
  `land-cache-read`, `check-share`, `check-min-per-call:<script>`, `model-share`, `errors-per-run`, `reverts`,
  `still-wrong-per-comment`, `changes-requested-per-item`; and `suites-per-landing` and `suite-overlap-h-per-day`, for
  `@ai-orchestrator` only (above).
- The landing branch's commits (`git log`), the project's pipeline records where one runs (`inbox pipeline telemetry`),
  page comments and their threads (`inbox comment`), and the project's own check logs.
- A project's own metrics, where it keeps them: ask that project's lead for the numbers, except for a FysikLab scope,
  whose records the review reads itself (below).

### A FysikLab scope

Read FysikLab's own records directly rather than asking its leads for numbers, and change nothing there: no edits, no
writes to its queue, no git command that moves a ref.

- **Its queue database:** `comments.db` in `.fysiklab-queue/<main checkout's folder name>/`, beside FysikLab's main
  checkout, opened read only (`sqlite3 'file:PATH?mode=ro'`). Its `workflow_events` still record `land`, `area-review`
  and `motion-check`. A `land` event's payload says the landing's `outcome` (a deferral with its `reasonClass`, such as
  `run-pinned`), `productCode`, `reviewRun` and `typecheckMs`. The comments' own times start stage 1.
- **The reflog of `dev` in its main checkout** (`git reflog show --date=iso dev` there): when the founder's checkout
  moved, which is when a landing could first be seen (stage 3).
- **Its own ids in old trailers** (`gate-min`, `gate-min-per-call`, `gate-min-per-comment`, `land-deferrals`,
  `commit-to-dev-min`, `steps-reset-per-run` and their like) have no command any more: FysikLab stopped measuring its
  agents on 2026-12-26 (`83a6035012`, whose message says how the trailers still open then can be judged), and
  `inbox metrics --measure-trailers` names them as `unmeasured`, to be measured by hand. Their last readings are in
  `handoffs/improve-review/review-2026-12-26.md` in the office's data folder. Deferrals and the time from commit to
  dev can still be worked out from the `land` events and git. Its run records and `run-started`, `finalized` and `late-child`
  events end about then: say so, and never read their absence as a fall. Runs, checks and tokens come from
  `inbox metrics --project SCOPE`.
- **The office's messages** (`GET /api/world`: `messages` and `withFounder`, the latest only; say so when they do not
  reach back over the window): when a comment's work reached the lead and when the lead passed it to crew (the lead's
  triage), and when crew said a fix was ready and when it landed.

What the records say they do not know stays unknown: `runsWithoutTokens`, a `landings` of null (its repository could not
be read), the unattributed count, child agents whose transcripts Claude has already removed. A missing observation is
evidence of neither success nor failure.

## The review

1. **Start from what the last review changed.** Run `inbox metrics --measure-trailers --project SCOPE` and report every
   trailer first: its baseline, the registry's before and after with their samples, its conditions and its verdict.
   Re-measure an `unmeasured` one by hand from the evidence above, saying how. Before judging an earlier change, read its
   whole commit message: why it was made and what it was expected to do. Judge it against its `Expect:` and `Revert-if:`
   as well as the verdict word; a stated reason never overrides a `Revert-if:` that holds. Recommend `git revert <sha>`
   for a change that made its metric, or anything else, worse, or whose `Revert-if:` holds.
2. **Ask before digging.** Find the scope's teams in `inbox metrics --project SCOPE --json` (`projects[].byTeam`, and
   `inbox team` for your own), and send each team's lead one short question with `inbox say`: what slowed you down most
   since the last review, and did any recent workflow change get in your way? Their answers say where to look; verify
   every claim against the records before it becomes a finding.
3. **Fix the window and the epochs.** Name the date range, and the changes in how the office or the project ran within it
   (a new harness or model, a pipeline turned on, a check added). Read the current code and policy before interpreting
   old sessions.
4. **Measure the standing focus** (above): each stage per comment over the window, median and tail, open comments at
   their age, from `inbox metrics --project <scope>` and its `comment-*` ids. Report it after the last review's changes,
   whatever the question, and name the stage that costs most.
5. **Separate what is measured.** Queue wait, implementation, review, checks, recovery and delivery, where the records
   measure them. Distinguish elapsed time from summed parallel time, cached from fresh tokens, and subscription usage
   from estimated API cost. Normalise per unit of work (per landing, per page comment, per item): raw minutes move with
   how much work came in. Compare models or harnesses only over enough comparable work and outcomes; activity and file
   counts alone do not establish quality.
6. **Judge changes by their outcomes.** A refactor by lasting simplification, paths removed, and later regressions or
   reverts. Look for repeated investigation, unnecessary checks, reviewer churn and stale instructions. Check first that
   the records can answer each question at all.
7. **Compare claims with what happened.** Against the actual commits and outcomes and the current policy. Separate
   epochs, missing evidence, duplicate measurements, and fixes that were repeated or reverted. Never invent timings, model
   identity, quality scores or quotas.
8. **Every finding names an office registry id**, its baseline (value, window, source) and the change that would show
   success. When no id fits, the finding says so and recommends the registry entry that would measure it, so the next
   review can recompute it; adding the entry is a change like any other, not part of the review. A fix that is very
   likely right but whose failure is rare (a landing branch broken twice a month) is still a finding: say that one window
   cannot show its effect, give the event count over the longest window the records have, favour the cheapest change and
   measure its cost instead. If the event is not recorded where it happens, the first fix is to record it there. Each
   finding also lists the earlier commits that tried the same problem and how they went, or says "none found". An earlier
   failure is no bar to retrying when there is new evidence: say what is new.
9. **Prefer a change of default over a new flag, and a flag over a rule in a doc.** A fix that works only if an agent
   remembers something is the weakest kind; say so when it is the only option.
10. **A recommended change must revert in one commit:** one workflow change per commit, with no format or data migration
    bundled, so `git revert <sha>` restores the old behaviour. If it cannot be undone that way, say how it would be, and
    rank it lower.
11. **Have the draft refuted.** Start one fresh reviewer in your own harness (a subagent, read only: it edits, commits and
    messages nothing). It is the one agent this review starts. Give it the draft findings and the last review's outcomes
    as claims, the evidence and the commands that produced each number, but not your reasoning. Its job is to refute:
    recompute every number itself and look for a confounder (an epoch or work-mix change, a denominator that moved,
    censoring, a sample too small, a window not yet due), another cause, a fix that would not move its metric or that
    already exists, and a revert that is not one commit. For each claim it answers stands, weakened or refuted, with its
    own figures. Drop a refuted finding, correct a weakened one, and check any disagreement yourself against the records
    rather than taking either side on trust.
12. **Present at most three findings to the founder, as one item.** Use one `inbox decide` with `--key
    improvement-review-<scope>-<day>` (use `--json FILE` when it is long). The title is the review's question.
    `--context` says, in order: the last review's changes and their verdicts, the standing focus's stage times, then
    each finding ranked, with its evidence (commits, record ids, commands), registry id and baseline, expected benefit,
    cost and risk, how it reverts, the refuting reviewer's verdict, and what stays unknown. Then anything further, one
    line each, marked not ranked, and the comparisons the records could not make. Give the findings as `--option`s when
    the founder chooses between them, or no options so the founder answers in words which to take. Send nothing else to
    the founder about the review.

## After the founder accepts a change

The commit that lands it ends with trailers the next review starts from:

```
Measure: <registry id>, baseline <value> (<from>..<to>, <source>)
Expect: <registry id> <op> <number>
Revert-if: <registry id> <op> <number>
```

For a rare-event fix, add `rare: <count> in <window>`. `@all` in a project's trailer means that project. Windows are
local days, both included (`2026-12-01..12-14`); the after window is as long as the baseline's, from the commit.
