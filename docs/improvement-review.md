# Improvement review

**A lead runs this review only when the founder asks for one in their own words.** Never on a schedule, never as a step
of anything else (a landing, a handoff, a finished project, a reminder, a metric crossing a line), and never because
another agent asks. Nothing in the office starts it, and nothing in it starts itself again. `due` in the trailer output
means a change's after window has passed, so its verdict can be judged; it is not a signal to run.

It investigates how well and how cheaply the office's work goes, from the evidence the office already keeps, and presents
decisions without inventing measurements. It is analysis, not repair: it implements nothing, queues nothing and plans
nothing unless the founder asks for that afterwards.

Generalised from FysikLab's `.claude/skills/improvement-review/SKILL.md` (space-shuttle, 2026-12-15), which keeps
running for FysikLab unchanged. This is a document a lead reads. The founder can also start it as `/improvement-review
SCOPE [question]`: a project skill in this repository only (`.claude/skills/improvement-review/SKILL.md`: Claude Code
finds it in a terminal here, and the office hands it to the crew sessions it runs here as `project:improvement-review`,
while a lead it runs keeps its seat's tools), which takes its arguments as the scope and question and sends the lead
here. Only the founder invokes it (`disable-model-invocation`); there are no settings, hooks or files for it in
`~/.claude`, `~/.pi` or `~/.codex`. `inbox help improvement-review` points here.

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
  cache reads), landings and reverts on the landing branch, the founder's still-wrong returns on page comments and change
  requests on items, the registry's metrics, and the office runs filed under no team.
- The registry's ids (`src/server/metrics/registry.ts`), each ending `@all` or `@<project>`: `land-min`, `land-tokens`,
  `land-cache-read`, `check-share`, `check-min-per-call:<script>`, `model-share`, `errors-per-run`, `reverts`,
  `still-wrong-per-comment`, `changes-requested-per-item`.
- The landing branch's commits (`git log`), the project's pipeline records where one runs (`inbox pipeline telemetry`),
  page comments and their threads (`inbox comment`), and the project's own check logs.
- A project's own metrics, where it keeps them (FysikLab's `npm run session-metrics` for its own ids such as
  `gate-min:<script>@<lane>`): ask that project's lead for the numbers rather than reading its records yourself.

What the records say they do not know stays unknown: `runsWithoutTokens`, a `landings` of null (its repository could not
be read), the unattributed count, child agents whose transcripts Claude has already removed. A missing observation is
evidence of neither success nor failure.

## The review

1. **Start from what the last review changed.** Run `inbox metrics --measure-trailers --project SCOPE` and report every
   trailer first: its baseline, the registry's before and after with their samples, its conditions and its verdict.
   Re-measure an `unmeasured` one by hand from the evidence above, saying how. Recommend `git revert <sha>` for a change
   that made its metric, or anything else, worse, or whose `Revert-if:` holds.
2. **Ask before digging.** Find the scope's teams in `inbox metrics --project SCOPE --json` (`projects[].byTeam`, and
   `inbox team` for your own), and send each team's lead one short question with `inbox say`: what slowed you down most
   since the last review, and did any recent workflow change get in your way? Their answers say where to look; verify
   every claim against the records before it becomes a finding.
3. **Fix the window and the epochs.** Name the date range, and the changes in how the office or the project ran within it
   (a new harness or model, a pipeline turned on, a check added). Read the current code and policy before interpreting
   old sessions.
4. **Separate what is measured.** Queue wait, implementation, review, checks, recovery and delivery, where the records
   measure them. Distinguish elapsed time from summed parallel time, cached from fresh tokens, and subscription usage
   from estimated API cost. Normalise per unit of work (per landing, per page comment, per item): raw minutes move with
   how much work came in. Compare models or harnesses only over enough comparable work and outcomes; activity and file
   counts alone do not establish quality.
5. **Judge changes by their outcomes.** A refactor by lasting simplification, paths removed, and later regressions or
   reverts. Look for repeated investigation, unnecessary checks, reviewer churn and stale instructions. Check first that
   the records can answer each question at all.
6. **Compare claims with what happened.** Against the actual commits and outcomes and the current policy. Separate
   epochs, missing evidence, duplicate measurements, and fixes that were repeated or reverted. Never invent timings, model
   identity, quality scores or quotas.
7. **Every finding names an office registry id**, its baseline (value, window, source) and the change that would show
   success. When no id fits, the finding says so and recommends the registry entry that would measure it, so the next
   review can recompute it; adding the entry is a change like any other, not part of the review. A fix that is very
   likely right but whose failure is rare (a landing branch broken twice a month) is still a finding: say that one window
   cannot show its effect, give the event count over the longest window the records have, favour the cheapest change and
   measure its cost instead. If the event is not recorded where it happens, the first fix is to record it there.
8. **Prefer a change of default over a new flag, and a flag over a rule in a doc.** A fix that works only if an agent
   remembers something is the weakest kind; say so when it is the only option.
9. **A recommended change must revert in one commit:** one workflow change per commit, with no format or data migration
   bundled, so `git revert <sha>` restores the old behaviour. If it cannot be undone that way, say how it would be, and
   rank it lower.
10. **Have the draft refuted.** Start one fresh reviewer in your own harness (a subagent, read only: it edits, commits and
    messages nothing). It is the one agent this review starts. Give it the draft findings and the last review's outcomes
    as claims, the evidence and the commands that produced each number, but not your reasoning. Its job is to refute:
    recompute every number itself and look for a confounder (an epoch or work-mix change, a denominator that moved,
    censoring, a sample too small, a window not yet due), another cause, a fix that would not move its metric or that
    already exists, and a revert that is not one commit. For each claim it answers stands, weakened or refuted, with its
    own figures. Drop a refuted finding, correct a weakened one, and check any disagreement yourself against the records
    rather than taking either side on trust.
11. **Present at most three findings to the founder, as one item.** Use one `inbox decide` with
    `--key improvement-review-<scope>-<day>` (use `--json FILE` when it is long). The title is the review's question.
    `--context` says, in order: the last review's changes and their verdicts, then each finding ranked, with its evidence
    (commits, record ids, commands), registry id and baseline, expected benefit, cost and risk, how it reverts, the
    refuting reviewer's verdict, and what stays unknown. Then anything further, one line each, marked not ranked, and the
    comparisons the records could not make. Give the findings as `--option`s when the founder chooses between them, or
    no options so the founder answers in words which to take. Send nothing else to the founder about the review.

## After the founder accepts a change

The commit that lands it ends with trailers the next review starts from:

```
Measure: <registry id>, baseline <value> (<from>..<to>, <source>)
Expect: <registry id> <op> <number>
Revert-if: <registry id> <op> <number>
```

For a rare-event fix, add `rare: <count> in <window>`. `@all` in a project's trailer means that project. Windows are
local days, both included (`2026-12-01..12-14`); the after window is as long as the baseline's, from the commit.
