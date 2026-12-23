# Pipeline delivery hooks

Repo-local hooks are an explicitly installed **Git backstop**, not a security boundary against the checkout's owner. The default `office` delivery mode uses the office's deterministic gate. An owner can explicitly select `autonomous` mode: local ref safety without office delivery permission. Neither mode replaces repository ownership rules or release verification.

## Install, inspect, remove

```sh
inbox pipeline install-hooks /path/to/main-checkout --dry-run
inbox pipeline install-hooks /path/to/main-checkout
inbox pipeline install-hooks /path/to/main-checkout --uninstall
```

### Autonomous delivery (explicit opt-in)

```sh
inbox pipeline install-hooks /path/to/main-checkout --delivery-mode autonomous --dry-run
inbox pipeline install-hooks /path/to/main-checkout --delivery-mode autonomous
# Restore office-gated delivery:
inbox pipeline install-hooks /path/to/main-checkout --delivery-mode office
```

This sets `deliveryMode` in the existing local config/manifest. New installs default to `office`; reinstall preserves the selected mode unless explicitly changed. No database migration, service restart, run, lead role, waiver or per-PR approval ledger is involved. A shell environment variable cannot enable it.

In autonomous mode:
- Ordinary commits, normal fast-forward integration pushes, canonical land/publish and PR creation do not contact the office, even if stale run variables are present. PR creation may name a remote-only head or `--repo`; creating a PR does not merge it.
- Pushes and merges to `main`/`master`, and `gh pr merge`, remain refused (except ordinary fast-forward pushes and merges in a repository the owner exempted; see below). Shared integration ref deletion is refused. Git's pre-push checks the **actual remote old tip** for a fast-forward, independently of stale tracking refs; an unavailable old object fails closed (fetch and integrate first). Creating a new integration ref has no old tip to preserve.
- Tool preflight refuses forced shared-ref pushes and `--no-verify`. Unprotected disposable PR refs retain their existing force-push behavior; this does not relax a repository's rule that only `main-pr` may be force-pushed.
- Canonical land requires a candidate in the named checkout's HEAD ancestry, within the same Git common directory. The existing landing tool still owns safe integration, checkout preservation and successful-publication reporting. A diverged input may be integrated there; its resulting publication must fast-forward the remote integration ref.
- Policy-file changes follow the same local safety rules, not the office-mode lane waiver rules. Ownership, required tests, marker disposition, release pinning and founder-retained publication authority remain obligations; these hooks neither run those checks nor certify them.

### Main/master exemption for one repository (explicit opt-in, autonomous only)

```sh
inbox pipeline install-hooks /path/to/main-checkout --allow-main-push /path/to/other-repo --dry-run
inbox pipeline install-hooks /path/to/main-checkout --allow-main-push /path/to/other-repo
inbox pipeline install-hooks /path/to/main-checkout --status
# Take it back:
inbox pipeline install-hooks /path/to/main-checkout --disallow-main-push /path/to/other-repo
```

The guard that refuses an agent's push is the one installed in **the session's project**, not in the repository the command reaches: a session in a FysikLab worktree that runs `cd ~/projects/fysiklab-assets && git push origin main` (or `git -C … push origin main`) is stopped by FysikLab's own Claude/Codex/Pi hook, which follows `cd` and `git -C` into the other repository and applies its autonomous policy there. So the exemption is stored where that guard reads its policy: `mainPushRepos` in the installing checkout's local `.review-inbox-pipeline/config.json` (and the manifest's copy), as each exempted repository's main-checkout realpath. It names this machine's paths, so it is never written into a committed file. An office setting would not do: autonomous hooks never contact the office.

- Off by default; nothing is exempt until an owner names a repository. The value must be that repository's main checkout (not a subfolder or a linked worktree), and it needs `--delivery-mode autonomous` (installed or given): office mode gates main/master through the office and has no exemption. Reinstall keeps the list; `--disallow-main-push` removes an entry.
- In an exempted repository (any worktree or subfolder of it, found through its Git common dir), ordinary pushes and merges to `main`/`master` get the same checks as any shared integration ref: a single pinned fast-forward merge candidate; no `--force`/`-f`/`--force-with-lease`/`+refspec`, no deletion, no `--no-verify`, no `-c`/`--git-dir` context overrides; in a repository whose own pre-push is installed, a fast-forward of the actual remote tip. Without a pre-push there (a plain repository with no hooks) the remote's own refusal of a non-fast-forward push without force is the last check. `gh pr merge`, canonical land and publish to main/master stay refused.
- Every other repository, the installing project itself included unless it names itself, keeps the main/master refusal. For the Git pre-push backstop to honour an exemption, the repository must have hooks installed and name itself (`install-hooks <repo> --delivery-mode autonomous --allow-main-push <repo>`); its pre-push then judges `main` by the same rule.
- `--status` reads the install of the checkout's main checkout and prints the delivery mode and the main/master rule, naming every exempted repository; install output prints the same lines. Anything pushed to an exempted main lands unreviewed.

Install before the final release pin: regeneration can change tracked hook entrypoints. Inspect the dry-run, preserve unrelated edits, commit the intended generated changes and validate the actual final source. Do not hand-edit generated guards. The office-mode run/waiver rules below still apply when `deliveryMode` is absent or `office`; they are not additional autonomous delivery gates.

### Installed files

Installation creates (committed files first; **none of them names a machine or checkout path**, so they survive a node upgrade, another clone and another machine):

- A command `PreToolUse` entry in `.claude/settings.json`, merging existing settings and hooks. It is one line of POSIX sh: `root=${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null)}; l="$root/.claude/hooks/review-inbox-pipeline.sh"; [ -n "$root" ] && [ -f "$l" ] && exec sh "$l" claude; <fail closed>`.
- A command `PreToolUse` entry in `.codex/hooks.json`, merging existing hooks: the same line with `root=$(git rev-parse --show-toplevel 2>/dev/null)` and `exec sh "$l" codex` (Codex gives hooks no project variable, so its cwd names the checkout). Codex **0.156.1** supports this project source and the `hookSpecificOutput.permissionDecision: "deny"` / `permissionDecisionReason` response.
- **Fail closed when the launcher cannot be found.** A hook that exits 127 does not block, so the earlier commands (`sh "$(git rev-parse --show-toplevel)/…sh" codex`) let `git -C /repo push origin dev` through when the session's cwd was outside any work tree (the substitution was empty), and likewise for Claude with `CLAUDE_PROJECT_DIR` unset. The `<fail closed>` tail runs when there is no work tree or no launcher in it: it reads the hook payload from stdin and denies, with the same deny JSON as the launcher, a shell command that mentions `push`, `merge`, `land`, `publish` or `gh`; every other command and every non-shell tool gets `{}`, so a session that happens to `cd` outside the repository keeps working. It is the launcher's own matcher (one generator, `failClosed()` in `src/cli/pipeline-hooks.ts`), but with the fixed delivery words only: a project's own guarded command names are added by the launcher, which cannot be found without a root. A cwd inside some *other* repository has a work tree but no launcher, so it takes the same path. Reinstalling replaces the earlier commands in place.
- `.claude/hooks/review-inbox-pipeline.sh`, the POSIX launcher both commands run. It reads this machine's node from the main checkout's ignored `.review-inbox-pipeline/node` (PATH as the fallback) and starts the builtin-only `.claude/hooks/review-inbox-pipeline.mjs` beside it. A hook that cannot start does not block, so **without any node the launcher itself denies** every shell command that mentions `push`, `merge`, `land`, `publish`, `gh` or a guarded command (it cannot tell refs apart, so a feature push is refused too); editing, tests and local commits continue.
- `.pi/extensions/review-inbox-pipeline.ts`, returning `{ block: true, reason }` asynchronously from `tool_call`. The v2 extension has minimal local types, no SDK dependency, and imports the runner only at runtime through a plain string variable; TypeScript never resolves the ignored runner or its `.ts` extension.
- A Git `pre-push` hook at Git's effective hooks path, including `core.hooksPath`. An existing hook is renamed to `pre-push.review-inbox-original-<checkout-hash>`; its executable mode, arguments, stdin and exit status are preserved. The gate runs first; a denied push never invokes the old hook.
- `.review-inbox-pipeline/` in the main checkout: a builtin-only runner, the installed policy and this machine's inbox command and lane checkouts (`config.json`), the node to run (`node`), a `package.json` of `{"type":"module"}` (so Node runs the `.ts` runner without a `MODULE_TYPELESS_PACKAGE_JSON` warning on every hook call), the ownership manifest, and a `.gitignore` of `*`, so the directory ignores itself without a project `.gitignore` entry. Keep these files available; removing them does not grant permission.

**Worktrees share the main checkout's install.** Ignored files never reach a linked worktree, so the committed entrypoints find the runner, config and node at run time through the Git common dir (`git rev-parse --git-common-dir`, whose parent is the main checkout): the `.mjs` from its own location, the Pi extension from the session's `ctx.cwd`, the launcher from its own location. Install therefore runs only on the main checkout; pointed at a linked worktree it refuses before writing anything (an older worktree install can still be removed with `--uninstall`). A repository whose common dir is not a checkout's `.git` (bare, `--separate-git-dir`) is refused. Git's shared pre-push lives under the common dir, is never committed, and may name the checkout.

The committed entrypoints embed the installed protected-ref/command policy (never the inbox command or lane checkouts) and the same read-only boundary parser. With a missing/invalid runner or config (including fresh clones/CI where local metadata is ignored), they load without it: protected operations are refused with **“pipeline guard runner missing at …; reinstall pipeline hooks from the Review Inbox checkout: bin/inbox pipeline install-hooks <main checkout of this project>”**, while ordinary tools, feature pushes, editing, tests and local commits keep their existing behavior. No fallback contacts the office or authorizes a protected ref update. In autonomous mode, PR creation is not a protected ref update and remains ordinary work when the entrypoint can run; a missing Node/launcher still conservatively blocks delivery-looking commands. The Git backstop uses the same standalone entrypoint and preserves feature-only pushes when metadata is absent. Re-install upgrades owned v1 marker files/manifests to `review-inbox-pipeline-guard-v2`, replaces the old absolute-path harness command entries (v1's runner call and the first v2's entrypoint call) with the launcher commands, and preserves prior boundaries and the original Git-hook backup. The runner stays at `.review-inbox-pipeline/pipeline-hooks.ts` and still accepts v1's `<mode> <config>` arguments, so a worktree still on a commit with the old absolute commands keeps working until it picks up the new files. Re-trust changed commands and reload Pi afterward.

**Stable node path.** A Claude hook that fails to start is non-blocking, so a node path that disappears (for example Homebrew's versioned `/opt/homebrew/Cellar/node@24/24.21.0/bin/node` after an upgrade) silently disables the guard. The installer therefore records a non-versioned alias that resolves to the running node (`<prefix>/opt/<formula>/bin/node`, then `<prefix>/bin/node`, e.g. `/opt/homebrew/opt/node@24/bin/node`) in the ignored `.review-inbox-pipeline/node`, which the launcher and the pre-push wrapper read, and in the default inbox command. If no alias resolves to the running node it falls back to the running node and prints a warning; re-run `install-hooks` after upgrading node in that case (until then a missing recorded node falls back to PATH, and with no node at all delivery is denied). Re-install replaces our earlier entries whichever node path wrote them, so changing the node path never duplicates a hook.

**Generated files.** Every file the installer writes that can carry a comment starts with the guard marker plus a `GENERATED by the Review Inbox pipeline installer; do not edit. Regenerate with: …` line. In the committed files (the Pi extension, the `.mjs` entrypoint and the launcher) it says `inbox pipeline install-hooks <main checkout>`; in local files (the runner copy and the pre-push wrapper) it is the exact `<node> <inbox> pipeline install-hooks <repo>` command, and `config.json` and `manifest.json` carry that text in a `_generated` key. The settings/hooks JSON files are merged into files you own and have no comment syntax, so our entries are identified by their exact command instead.

No installation writes to `~/.claude`, `~/.pi` or `~/.codex`. Symlinked project configuration paths and malformed settings are refused before any writes. Re-install is idempotent; uninstall removes only our command entries, preserving hooks/settings added afterward. A pre-push hook edited after installation is left alone with a manual-resolution warning, never overwritten. Linked worktrees get the committed harness files through Git and share the main checkout's install and Git hook. Older per-worktree installs chained the shared backstop; uninstall those in reverse order (removing an inner installation is refused until outer hooks are restored). A configured external/shared hooks directory is affected explicitly, so inspect the dry-run first.

**Install before pinning a run or release.** In office mode, the dev gate refuses dirty/untracked candidate bytes. Commit the five committed hook files (`.claude/settings.json`, `.codex/hooks.json`, `.claude/hooks/review-inbox-pipeline.mjs`, `.claude/hooks/review-inbox-pipeline.sh`, `.pi/extensions/review-inbox-pipeline.ts`) before starting the candidate wave; `.review-inbox-pipeline/` ignores itself; do not sweep unrelated edits into a commit merely to pass the gate.

**Activation matters.** Restart/reload Claude and Pi, and trust the project's extensions. Codex's stable `hooks` feature must remain enabled; review/trust the installed project command in Codex's hooks UI. Installation does **not** bypass or persist hook trust. Changed hook commands need a fresh trust review. Do not claim harness enforcement while the project hook is untrusted/disabled. Scratch tests use a session-only hook-trust bypass for a known generated command, not a production setting.

## Boundaries and configuration

The defaults protect `dev`, `main`, `master`, and the adapter's `integrationBranch`. Additional refs and literal delivery commands live in the main checkout's `orchestrator.json`:

```json
{
  "integrationBranch": "dev",
  "pipelineHooks": {
    "protectedRefs": ["release"],
    "guardedCommands": [
      {
        "command": "node .claude/hooks/worktree-sync.mjs land",
        "operation": "land",
        "ref": "dev",
        "candidateArgument": 1
      },
      {
        "command": "node .claude/hooks/worktree-sync.mjs publish",
        "operation": "publish",
        "ref": "dev"
      }
    ]
  }
}
```

`candidateArgument` is a zero-based index **after** the command prefix: for `land CHECKOUT SHA`, index 1 pins SHA. Without it, publishing pins the target branch tip and other commands pin `HEAD`. Prefixes are literal argv, not executable configuration or regexes. A script path also matches its absolute spelling by basename. The FysikLab adapter (`project: "fysiklab"`) or a configured `land` object adds guards for `.claude/hooks/worktree-sync.mjs land/publish`, both directly executable and through `node`. FysikLab's remaining checks are `npm run check:changed`, `npm run check`, and `npm run gates`; the hooks do not invoke checks or retired delivery tooling. Other delivery scripts require explicit `guardedCommands` entries. The installer snapshots this configuration; re-install adds protection but never silently removes an already-installed boundary when configuration disappears or changes. Intentional policy removal requires uninstall/re-install.

Hooks guard literal `git push`, `gh pr create`, Git protected-branch merges, and configured delivery commands. They recognize compound commands, literal `cd`, `git -C`, and branch switches. A candidate SHA must be literal too: the hook reads the command before any shell runs it, so a SHA written as `$(git rev-parse HEAD)`, backticks or `$VAR` cannot be resolved and is refused, with a reason that says to run `git rev-parse HEAD` first and paste the full 40-character SHA. Protected Git merge preflight requires a single fast-forward candidate; squash, non-fast-forward and continued integration merges are refused locally. In office mode, the v1 office gate also refuses direct merge/PR operations (no authorized release boundary), so protected integration uses the canonical pinned landing procedure. In office mode, unresolved PR merges and cross-repository PR operations require the explicit release procedure rather than guessing the candidate or target. Ordinary feature-branch merges, pushes, editing, tests and local commits remain available.

### Office-mode authorization

In office mode, before protected delivery, the first mate names the run **in the guarded command itself**: prefix it with `INBOX_PIPELINE_RUN=<run>` (and, where the gate requires it, `INBOX_PIPELINE_ROUND=<n>`), for example `INBOX_PIPELINE_RUN=5cc68709 node .claude/hooks/worktree-sync.mjs land CHECKOUT SHA` or `INBOX_PIPELINE_RUN=5cc68709 git push origin HEAD:dev`. Claude, Codex and Pi tool hooks run in the harness's process environment, never the shell that will execute the command, so a variable exported earlier (or in another segment such as `export INBOX_PIPELINE_RUN=…; git push`) cannot reach them. The hook reads leading `NAME=value` assignments on each command segment, including after `env`; the run and round are bound **per boundary**, so a run named on one segment of a compound command is never applied to another. Values must be literal (a run id and a number); shell expansions such as `$RUN` are refused. The hook's own process environment is only a fallback, which is also how the Git `pre-push` hook gets the run: it inherits the environment of `git push` (`INBOX_PIPELINE_RUN=<run> git push …`). An inline run is never paired with a different run's `INBOX_PIPELINE_ROUND` from the process environment. A guarded land command also takes the run as its own argument, `land CHECKOUT SHA --run <run>` (or `--run=<run>`), for a lead in the office, who can put no variable in front: it means the same, and is refused when given twice or when it differs from the variable. With no run named anywhere the gate refuses and the hook adds the supported form to the reason. The harness supplies session identity; manual shells must supply identity accepted by the CLI. Each boundary invokes:

```sh
inbox pipeline gate --repo CHECKOUT --operation push --ref refs/heads/dev --candidate SHA \
  --run RUN --round ROUND --harness pi --session /absolute/session.jsonl
```

Operations distinguish `push`, `pr`, `merge`, `land` and `publish`; the office must bind the run to the repository, target ref and delivery kind. A dev run cannot authorize a main-release PR/merge. Missing runs, crew rather than the current lead, stale candidates/rounds and incomplete evidence are the office's refusals. Exit 0 is allow; every nonzero exit is refusal. Hooks preserve exit-1 reasons and append an office-restart instruction (so an outage reported as exit 1 is still clear); other nonzero exits, timeout or a missing executable also fail closed. A shell environment variable is never a bypass or cached authorization.

The pre-push hook checks **every protected remote ref in Git's actual stdin**, using that update's included candidate SHA (not merely `HEAD`). Protected deletion is refused. If canonical landing produces a different commit SHA, the nested push is deliberately refused until the run's owned candidate checkout is pinned to that actual landed SHA and refreshed with `inbox pipeline branch RUN --candidate SHA --notes "…"`. Unchanged intended bytes preserve existing receipts; expanded/changed bytes require revalidation. Retry publication-pending with `worktree-sync publish`, never by re-landing the wave. There is no blanket mapped-SHA exception. Feature-only pushes do not contact the office. Tool hooks are read-only preflight; the Git hook rechecks at publication. An allow response is **not delivery evidence** and does not record landing/publication success: canonical delivery tooling must check before modifying the integration branch and record successful publication afterward. This installer does not rewrite repository delivery scripts.

### When a dev run is delivered

A dev run closes by itself when its exact candidate is **published**, observed on the next read of the run (Runs, status, the gate, any edit); there is no watcher, and neither a gate allow nor an agent's report counts, since the push can still fail. On each read of an open, unarchived run with an active dev boundary, the office asks Git, read-only, in the run's repository:

- Is the candidate commit, or a rebased copy of it the office recorded (below), reachable from the published integration branch (`dev`, or the adapter's `integrationBranch`)? That is `refs/remotes/origin/dev`, which a push updates only on success; a local `dev` with unpushed merges does not count. In a repository with no remotes at all, the local `dev` is the published branch, except while the candidate's own checkout has `dev` checked out: commits there are its work, not a delivery.
- Does that commit hold exactly the pinned intended bytes? The fingerprint is recomputed from the commit's Git objects, so a pin that included uncommitted bytes never matches, and the check holds after the candidate checkout has moved on.
- Is everything the dev boundary requires done for that candidate (branch selections, path scope and every active step, judged by the same evidence evaluator as the gate, with the evidence counted as fresh because the published commit is the pinned one)?

Then the run becomes `delivered`, records `landed: { ref, tip, at }` (the ref and its tip when observed), the dev step reads done, and a `pipeline.landed` event is written. It is terminal, like a handoff delivery: no edit, re-pin, abandonment or second gate allow. Choices for the edge cases:

- **Only the current candidate counts.** A commit from an earlier round reaching dev does not close a re-pinned run, and a run pinned before its work (candidate not past its base) delivered nothing.
- **Reached dev another way** (a waiver, another run, a bypass) while this run's steps are not all done: the run stays open, and its dev step says the candidate is already on dev. The first mate abandons it with the reason; the office never turns an unfinished run into a delivery. If the run's own steps were all done for those exact bytes, it is delivered whoever pushed them.
- **Archived or abandoned runs** are kept as recorded and never close this way.

Tests: `test/pipeline-landing.test.ts`.

### Delivered as a rebased copy

When another fix lands first, the candidate is behind dev and the gate refuses it (`candidate_behind`). A landing tool may rebase it itself, in a throwaway checkout of the same repository, when the rebase is conflict-free, publish the copy, and tell the office (the founder's decision on card 1452e7ce, 2026-12-21):

```sh
inbox pipeline land RUN --candidate <pinned head> --rebased <the copy> --onto <what it was rebased onto> [--checked "npm run typecheck"]
inbox pipeline land RUN --candidate <pinned head> --deferred <class>   # it did not land, e.g. run-pinned, rebase-conflict
```

Full commit ids only, sent from a session of the run's team. The office then judges the copy itself and records it only if it is the **same change**: the run's current round, base and candidate, a candidate that holds its pinned bytes, a copy on top of `onto`, and `git patch-id --verbatim` of `onto..copy` (plus paths, statuses and modes) equal to that of `base..candidate`. That is the comparison a re-base by hand uses to carry the founder's approval over (`sameChange`), so the two never disagree. Anything else, such as a conflict resolved by an edit, a copy with no change left, a copy not on top of `onto`, or an older candidate, is refused, records nothing and leaves the run as it was: rebase by hand, `pipeline branch`, and do the stale steps again.

A recorded copy delivers the run once it is on the published branch and every step is done for the candidate. The round does not move, and the steps done for the candidate count for its copy as they stand, checks included, with the landing tool's own check of the merged tree (`--checked`) standing in for them. The run's history then shows a re-base entry “delivered as a rebased copy: origin/dev holds <copy>, which its landing tool made by rebasing the candidate <head> onto <onto>… The steps' checks (npm test) ran on the pinned candidate <head>; the landing tool's npm run typecheck ran on the rebased commit <copy>”, the run has `landed.rebased: {candidate, commit, onto}`, and the briefing says “delivered: on origin/dev at <copy>, as a rebased copy <copy> of <head> onto <onto>”. A copy recorded before it is published waits for it. A copy recorded for an earlier round delivers nothing.

A deferral changes nothing in the run. Like the gate's first `candidate_behind` refusal, or a lead's message telling the crew to rebase (“Dev moved: … Rebase before your next report”, which counts for each of the team's open runs), it starts the wait the office measures until the run's next re-base: `rebase-wait-min@<project>` (median minutes) and `rebase-wait-min-p90@<project>` (the tail), each with its count, in `inbox metrics`. That shows the rebase by hand that copies save.

Tests: `test/rebased-run.test.ts`.

## Lane delivery outside runs

This section applies to **office mode**; autonomous delivery does not use lane classification or landing receipts. First-mate-only delivery applies inside office pipeline runs. A repository's standing fix-comments lanes keep landing their own small fixes outside runs. The main checkout's adapter names which lanes may do that, by name from its `lanes[]`:

```json
{
  "lanes": [{ "name": "einstein", "worktree": "../space-shuttle-einstein" }, { "name": "mission-control", "worktree": "." }],
  "pipelineHooks": { "laneDelivery": { "lanes": ["einstein"], "policyPaths": ["space-app/scripts/workflow/**"] } }
}
```

**The candidate checkout decides the class, never a missing run variable.** For `land CHECKOUT SHA` (FysikLab's guarded land command has `checkoutArgument: 0`), for `git push` run in a checkout, and for Git's `pre-push` there, a checkout whose top-level realpath is exactly one declared lane's worktree is **lane** delivery. If no run is named and the commit is checked out there (an ancestor of that checkout's `HEAD`), it is allowed without asking the office, so lanes keep delivering during an office outage. Every other checkout, including the main checkout, other lanes, team checkouts, unresolvable paths and ambiguous configuration, asks the office exactly as before. With no run named, that is the founder's exact-SHA waiver gate. In-run crew who leave out `INBOX_PIPELINE_RUN` are therefore still refused.

- **The main checkout is never a lane.** Declaring it is an install error, so Mission Control delivers only through runs or waivers. A lane worktree in another repository, an unknown lane name and two lanes sharing one worktree are also install errors. A declared lane whose worktree does not exist on this machine is simply not a lane here.
- **A lane checkout never carries a run.** Naming a run there is refused, and the office refuses to start a run whose candidate checkout is a declared lane's worktree (409 `pipeline_lane_checkout`).
- **Policy paths need a waiver.** If the commit changes `orchestrator.json`, the installed guard files (`.review-inbox-pipeline/**`, `.claude/hooks/review-inbox-pipeline.mjs`, `.claude/hooks/review-inbox-pipeline.sh`, `.pi/extensions/review-inbox-pipeline.ts`, `.codex/hooks.json`) or a declared `policyPaths` entry (exact path, or a `dir/**` prefix), it is not lane delivery. The change is measured as `origin/<ref>...SHA`, or from the old remote value in `pre-push`, and when Git cannot say, the hook does not treat it as lane delivery. Such a commit goes to the office with no run named, where only a founder waiver for exactly that commit lets it through.
- **Publication follows the landing.** An allowed lane boundary writes `<git-common-dir>/review-inbox-pipeline/lane-landings/<sha>`, recording the lane and the ref. When the main checkout then pushes exactly that commit to that ref, whether through `worktree-sync`'s own push, `publish` or a manual `git push`, and no run is named, the push is allowed after the policy check is repeated. Any other commit without a run is refused unless a waiver covers it.

Reinstall takes lanes from the current adapter only, because a lane is a permission. Removing a declaration removes it, and policy paths only accumulate. A land boundary from an earlier install is replaced by the same boundary with its `checkoutArgument`, not duplicated. If the runner is missing, lanes are refused like every other protected delivery. This is advisory like the rest of these hooks ("trusted local agents only"). It stops an agent that misremembers which class it is in, not one that runs its commit from a lane's checkout or bypasses Git hooks. Tests: the lane cases in `test/pipeline-hooks.test.ts` and `test/pipelines.test.ts`.

## Re-base a wave after merging published integration work

```sh
inbox pipeline branch RUN --base SHA [--candidate SHA] --notes "Merged published dev; only our wave remains" --client-id rebase-wave-1
```

Only the team's **current first mate** may re-base an open run (a crew member may only [move the pin over commits it added](#moving-the-pin-yourself-crew)). The new base must already be reachable from a remote-tracking `dev` ref (or the adapter's `integrationBranch`) in the run repository, and must be an ancestor of the checked-out candidate. Fetch that branch and merge it into the team's checkout first. A local integration branch alone is not proof of publication; unpublished own work cannot be hidden as the base. The office does not fetch, merge or change Git refs. Omitted `--candidate` captures the checkout's current HEAD, including intended dirty/untracked bytes.

Changed paths and the intended-bytes fingerprint are recomputed against the new base **before** judging path guards. The fingerprint covers the wave's changed paths, final bytes/modes and deletions, not unrelated upstream bytes or commit metadata. Previously reviewed paths remain in the fingerprint when a published base absorbs them, while path guards use the actual remaining diff. Evidence is never rewritten to fit a new fingerprint. Unchanged reviewed bytes retain evidence and completions; changed/expanded scope starts a new round and leaves old evidence stale, exactly like a re-pin. Changed selections still clear completions. Legacy whole-tree snapshots stay readable; their first explicit re-base conservatively requires fresh evidence because their historical scoped bytes were not recorded separately.

Runs and the team briefing retain an append-only history with old/new base, reason, actor and time. Delivered or abandoned runs cannot be re-based. Keep `--client-id` before sending: exact retries return the original receipt after restart; changing caller/content conflicts. Base edits do not infer a revision from status, so retrying the same command/id is safe; an explicit `--revision` remains an optional optimistic lock. Re-base, history and replay receipt commit together, and an exact old receipt never authorizes delivery of a newer candidate.

### Reviews of an identical patch carry over

When the re-base moves the run to a new round and its change is identical (the same `git patch-id --verbatim` of the whole `base..candidate` diff, with the same paths, statuses and modes), the founder's acceptance carries over, and so do the reports of every step that declares `"carry": "same-patch"` in the graph. Nobody re-files a review with "patch-id identical" any more. Declare it only on steps that judge the diff alone, such as an architecture, code or design review:

```json
{ "id": "architecture", "label": "Architecture review of the diff", "kind": "step", "source": "agent:.claude/agents/architecture-reviewer.md", "evidence": ["report"], "carry": "same-patch" }
```

Only a step whose evidence is reports alone may declare it. Checks (with or without `command`), builds, visual captures and anything else that describes the merged tree are always done again, since that tree differs even when the patch is the same. A step whose reports alone completed it stays done; a report that was only reported stays reported, for its assignee or the first mate to complete. Each copy is a new record marked "Carried from round N · <old sha> · same change" in Runs, and the re-base history and briefing say "reports carried over from round N …" or "reports asked again: the change differs …". A run keeps the graph it started with, so the declaration applies to runs started after the graph has it.

### A build or repair log carries over added commits

Most new rounds are a repair commit added on top of commits that did not change. A report-only step such as a build or repair log can declare `"carry": "added-commits"`:

```json
{ "id": "build", "label": "Crew builds", "kind": "step", "source": "builtin:work", "evidence": ["report"], "by": "crew", "carry": "added-commits" }
```

Mind the trade-off: on a crew step, the carried log lets the step be completed (by its assignee or the first mate) over the added commits without anyone reporting on them. That suits a build or repair log; it does not suit a review, so declare `delta-review` on review steps instead.

On a re-pin (`inbox pipeline branch RUN --candidate HEAD`, by the first mate or by [the crew member who added the commits](#moving-the-pin-yourself-crew)) or re-base that starts a new round with the same selections, the office lists both ranges' commits, oldest first. If every commit of the old `base..head` has the same patch identity as the commit at its place at the start of the new `base..head` (the base may have moved, as in a clean rebase), and both pins hold only committed bytes, the step's counted reports are copied to the new round, marked with the round and the added range. The step is then **reported**: complete it with `inbox pipeline done RUN build --notes "…"`; nothing is re-filed. When no commit was added (a clean rebase of the same commits), a step its reports completed stays **done**. Status and the briefing say "reports carried from round N (only commits were added: X..Y, k)". A rewritten, dropped or reordered commit, a merge, an empty commit, uncommitted bytes, a run pinned before its work (no commits to have reported on), or a comparison Git cannot make carries nothing, and the event `pipeline.evidence.rewritten` says why. Only a candidate-bound step whose evidence is reports alone may declare it; checks, artifacts, visual captures, reviews and approvals never carry this way.

### A review of unchanged commits carries; only the added commits are reviewed

A review step (architecture, physics, specialists) can declare `"carry": "delta-review"`:

```json
{ "id": "architecture", "label": "Architecture review", "kind": "step", "source": "agent:.claude/agents/architecture-reviewer.md", "evidence": ["report"], "carry": "delta-review" }
```

On the same condition as `added-commits` above, its counted reports carry to the new round and the step asks only for a review of the added commits: `inbox pipeline status` and the briefing show `delta review: review only <from>..<to> (k added commits: git log -p <from>..<to>), on top of the review carried from round N`, with the report command, and the gate's refusal names the same range. `from` is the rebased copy of the old head (or, if a delta was still owed, of where it started), so nothing unreviewed is skipped. The reviewer files one report on that range; `done` needs the carried review and that report together (409 `pipeline_delta_review` otherwise). If no commit was added, the step stays as the carried review left it. If the commits were rewritten, or anything else fails the condition, nothing carries and the full review is asked as before. A step can declare one `carry`: `same-patch` (identical whole patch over a re-base) or one of these.

## Planning evidence binds to the run, not changing implementation bytes

A graph step may set `"binding": "run"` for a planning report or scope/assignment artifact. In the editor, select the step and choose **Evidence binding → Run · planning for this round and scope**. Omitted binding remains `candidate`; names such as `plan`, human instructions, `builtin:work` and generic reports are not reliable planning types and are never guessed. Conditions already describe declared run selections and are intrinsically run concepts. For example:

```json
{ "id": "plan", "label": "First mate plans bounded wave", "kind": "step", "source": "builtin:work", "evidence": ["report"], "binding": "run" }
```

Run-bound reports may be recorded/endorsed while implementation bytes are changing, without a candidate re-pin. They are tied to the run id and its monotonic selection scope, not to the round, so byte-only changes do not stale the plan, and neither does a re-pin or re-base to new bytes: the new round clears every candidate-bound completion, and a done plan stays done, the same record. A changed scope does stale it: a changed selection, or a re-pin whose changed paths make a path rule set a different value. Old planning evidence cannot be reused even if selections later toggle back. Assignments, evidence files, dependencies and replay rules are unchanged, and only the first mate completes the plan (see [Who completes a step](#who-completes-a-step)).

Checks, review verdicts, founder approvals and delivery remain candidate-bound; the gate still requires a fresh final candidate and every activated candidate-bound step's current evidence. Run binding is not permission to publish unfinished implementation. Runs and briefings show each step's binding. Graph and source-definition changes apply to new runs, not frozen existing snapshots. Editing or removing a skill cannot invalidate an active run; starting a new run requires its referenced sources to exist. Configure the planning step before starting the replacement wave.

Deliver a finished wave promptly: final checks, candidate pin, then land. Put optional cleanup in the next wave. After integrating a newer published base, check the integration as appropriate; unchanged reviewed bytes retain visual/review evidence without an administrative run restart. Genuine byte changes still require fresh evidence.

## Founder approvals and review receipts belong to one run

A founder acceptance authorizes only the run that presented it (`inbox submit` with the run), at the round, selection scope and intended bytes recorded when it was presented. A review verdict likewise counts only for the run that handed that work round over; the receiving team's accepting run never takes over the receipt. Matching bytes are not identity: an abandoned run's approval, another run in the same team, or another repository's run with identical final bytes are refused. A changed-bytes re-pin starts a new round, and an approval from an earlier round stays refused even if the bytes later change back; present the current candidate again. A changed selection scope also needs a fresh approval. Bindings recorded before provenance was kept still require the same run and bytes.

The approval is the founder's latest **decision** on that revision (Accept or Needs changes). A later message on the item neither grants nor withdraws it; **Withdraw approval** (Needs changes with a note) does, and a new Accept on the same revision restores it. Approve-all never answers a run-presented item; it stays in Needs you. An item auto-answered before this rule shows an explicit Accept the founder can still give.

Runs, `inbox pipeline done` and the gate use one evidence evaluator. A completed step whose evidence no longer counts is shown **stale** with the reason (the same text the gate refusal carries) and can be completed again in place with valid evidence; there is no green step that the gate refuses.

## Checks that fail as on base

A check normally counts with exit 0. When the run's base already fails a check, the candidate may count with the same failure, shown as **fails as on base** and never as a pass. Record the base first, in the same step and round, then the candidate:

```bash
inbox pipeline report RUN checks --check "npm test" --exit-code 1 --on-base --notes "npm test fails on base too"
inbox pipeline done RUN checks --check "npm test" --exit-code 1 --notes "Fails exactly as on base"
```

The office compares only what was recorded: the same trimmed command, the same exit code and a base record taken against exactly the run's `candidate.base`. It runs nothing. A base that passes while the candidate fails stays refused, and so does another command or exit code. A changed base needs a new base record, even when unchanged reviewed bytes retain the round; a changed-bytes re-pin also starts a new round. A base record alone never completes a step that requires a check. Runs marks the step and the check “fails as on base”, the briefing lists it, and the gate result carries `baselineFailures` even when it allows delivery.

## Checks that name their command

A check step normally takes any check evidence that carries a command and an exit code, so a step whose prose says “run `npm run typecheck`” is satisfied by any exit-0 check. A node with `check` evidence can instead name what it requires:

```json
{ "id": "typecheck", "label": "Typecheck", "kind": "step", "source": "builtin:check", "evidence": ["check"], "command": "npm run typecheck" }
```

`command` is one line of at most 500 characters, or a list of up to 8 (all required). The step then completes only with check evidence for exactly that command, exit 0, recorded at the run's current candidate commit. The agent runs it, never the office service:

```bash
/path/to/review-inbox/bin/inbox pipeline check RUN typecheck --notes "typecheck on the candidate"            # records a report
/path/to/review-inbox/bin/inbox pipeline check RUN typecheck --complete --notes "typecheck passes"        # its assignee or the first mate: also completes the step if every command exits 0
```

`inbox pipeline check` runs each declared command through the shell in the run's candidate checkout (which must be at the pinned commit; it stops after 30 minutes, not counting a wait in line for our `npm test` queue, which is left out of the duration too and said in the report), echoes the output to stderr, and submits command, exit code, duration, the last 4000 characters of output and the candidate SHA. A failing run is still recorded, but does not count and is never completed by `--complete`; the command exits nonzero. Free-form `--check "cmd" --exit-code 0` evidence is refused for such a step, with a message naming the command and the exact `inbox pipeline check` line. Re-pinning to another commit (even with identical bytes) makes the recorded run stale, so rerun it. “Fails as on base” does not apply to a step that names its command. Status, the briefing and gate refusals name the required command. Nodes without `command` are unchanged.

The service verifies command, exit code, candidate and round, not who typed the evidence: it never runs anything, so a hand-written payload with the same fields is accepted. This closes the “any exit-0 check” gap; it is not a sandbox.

## Pin steps are done by the pin

A bookkeeping step that only says "the final candidate is pinned" needs no filing. Declare its evidence as `["pin"]`:

```json
{ "id": "pin", "label": "Pin the final candidate", "kind": "step", "source": "builtin:work", "evidence": ["pin"] }
```

The call that pins the candidate (`inbox pipeline start`, or `inbox pipeline branch RUN --candidate HEAD` / `--base …`) completes it with the office's own `pin` record, naming exactly that commit, whoever made that call. It is done for that candidate only: once the checkout moves on without a re-pin it is stale like any candidate-bound step, and the next pin completes it again. Until the steps before it are done it shows as blocked, so the steps after it (the checks) still wait for the build and repairs. An agent cannot file a `pin` record. Graph validation allows `pin` only alone, on a candidate-bound step without `by`, `carry` or `command`. A run keeps the graph it started with, so the declaration applies to runs started after the graph has it.

## A run in flight survives an invalid edit of orchestrator.json

A run copies its graph, policy hash and source hashes at start, and from now also the repository's integration branch (`integrationBranch`, `dev` when unnamed). When the main checkout's `orchestrator.json` later fails validation (bad JSON, an invalid `pipeline`, a wrong `integrationBranch`), the team view has no graph and says `orchestrator.json is invalid: open runs keep the workflow they started with, and a new run refuses until the file is repaired.` Every open run still works from its own copy: `status` (which adds `Run … decides by the workflow it started with: …`), `report`, `done`, `check`, `branch` (including `--base`) and the gate decide exactly as before. `start` refuses (409) until the file is repaired. This holds only for the run's own repository while the team is still protected: after a founder reset (the team is no longer protected) or a rebind to another repository, an old run's gate refuses with `pipeline_unavailable` whatever the file says.

The integration branch an existing run uses: the current file's while it is valid (so a deliberate change still applies to runs in flight, as before); while it is invalid, the one the run captured at start. A run started before runs captured it has none: while the file is invalid its protected `push`/`land`/`publish` gate refuses with `integration_branch_unknown`, `branch --base` refuses with `pipeline_branch_unknown`, and landing is not detected; nothing guesses `dev`. A valid file whose only problems are ignored unknown keys no longer blocks `branch --base`.

## Path rules, and files they ignore

A graph's `pathRules` judge the run's changed paths (`candidate.changedPaths`) against repo-relative `prefixes` (a directory, or an exact file). A rule with `require` is flagged when any changed path is under a prefix while its field lacks the required value; `only: true` is flagged when any changed path is *outside* the prefixes. An optional `when` limits the rule to runs whose selection matches.

`except` is an optional list of glob patterns for paths the rule ignores, for both `require` and `only`: a path that matches any pattern neither triggers the rule nor breaks its bound. This keeps a co-located, test-only fix from needing a visual check:

```json
{
  "prefixes": ["space-app/app", "space-app/public", "space-app/messages"],
  "require": { "field": "visible", "equals": true },
  "except": ["**/*.test.mjs", "**/*.test.ts", "**/__tests__/**"],
  "message": "Routes/public assets/locales are user-visible: choose the visible branch"
}
```

Patterns match the whole repo-relative, forward-slash path, case-sensitively. `*` and `?` stay inside one path segment; `**` crosses segments, and `**/` also matches zero directories (`**/*.test.ts` covers `a.test.ts` and `x/y/a.test.ts`). Everything else is literal, including `[`, `]`, `{` and `}`, so `space-app/app/[locale]/` needs no escaping. A change that mixes an ignored test with a real route file is still flagged because the route file still counts. `except` must be a non-empty list of non-empty strings (at most 200 characters each; no leading `/`, `..` or `\`); anything else is refused with `pipeline_invalid`. Rules without `except` behave as before.

### Rules that set a field from the diff

A rule with `set` (the founder's decision "All four") derives a field's value from the change instead of demanding it: when any changed path is under its prefixes (minus `except`), the field takes that value, so the step its condition or guard activates is active without a selection.

```json
{ "prefixes": ["messages/da"], "set": { "field": "danish", "equals": true }, "message": "Danish files changed: the Danish review applies" }
```

- One evaluator (`derive` in `pipelines/model.ts`) reads the run's own `candidate.changedPaths`, so start, `branch`, Runs, `status` and the gate all see the same diff and the same values. Derived values are never written into the run's `selections`; they follow the diff, and a value the diff starts or stops setting re-scopes the run like a selection change.
- No match leaves the field as the lead left it (unset means the lead must still select it), unless the field's last `set` rule opts into a default with `otherwise`.
- **`otherwise` (opt-in default).** `{ "prefixes": ["lib"], "set": { "field": "shared", "equals": true, "otherwise": false }, "message": "Shared code changed: the cross-team review applies" }`: when no `set` rule for the field has fired on this diff by that rule, the field takes the `otherwise` value there, in rule order, exactly as if a rule had set it (same `derive`, a later rule's `when` sees it, a lead's differing selection is judged by the same fully derived world, so a stricter value stands and a weaker one is refused with the message `no rule matched`). So a `messages/da`-only change derives `shared=false` and the run starts without a manual selection; a `lib/` change derives `shared=true`. Status says `Set by the changed paths (no rule matched): shared=false.` It sits on the rule, not the field, because rules apply in order: the rule's position is where the default is set and which later rules read it; a field-level default would have no place in that order. Without `otherwise` nothing changes.
- **A derived value never weakens a run.** A lead's explicit selection that agrees stands. Selections that differ stand only when, judged after every rule has applied, the lead's values activate every step of the fully derived world (every rule re-applied, winning over every selection, so a later rule whose `when` reads a field fires as it would, and selections are judged together, since activation is not monotone: two that each pass alone can still drop a step together; where the lead settles two disagreeing rules, every value they set is such a world), each with at least the prerequisites it has over active edges (what a node-scoped review gate collects), and exactly the same delivery boundaries (dev beside handoff is a new way to deliver, not more work): status then says `Selected over the changed paths, activating at least as many steps: needsReview=true (the changed paths set false: <message>).` Anything else is refused: each selection whose own world (it alone swapped) is not covered with its rule's message, or else all of them together (`branch`: 422 `pipeline_branch_conflict`; gate: `path_scope`) with the rule's message and both values. So a `set needsReview=false` on `docs` and a `require needsReview=true` on `src` cannot deadlock a docs+src change: the lead selects `true`.
- Two `set` rules that set different values for the same diff are refused, naming both rules, until the lead selects a value that activates every step either would; if no value does, abandon the run and fix the rules.
- **Rule order:** rules apply in the order written, and a rule's `when` (and a later `require`) sees only what *earlier* `set` rules derived, never a later one's.
- A value the diff starts or stops setting re-scopes the run like a selection change, also when a re-pin or re-base changes it.
- `status` and the briefing say `Set by the changed paths: danish=true (<message>).`
- Validation: `set` names a declared field and a legal value (an enum option, or a boolean); a rule that sets a field has no `require` or `only` and does not read the field it sets in `when`. The field must still be read by a condition or guard. `otherwise` is a legal value for the field, appears only on the field's last `set` rule (so no rule can fire after the default was taken), and only for a field no `require` or `only` rule names (in `require` or `when`): a field only `set` rules decide.

## Who completes a step

The founder's decision (2026-12-16), on Mission Control's suggestion “The crew could close its own steps and leave me only the land”: “apply the other changes as suggested”. A FysikLab class 3 run had cost about 15 round trips with the lead, one per step. Now **the crew member a step is assigned to completes it**, with its evidence:

```bash
/path/to/review-inbox/bin/inbox pipeline assign RUN build CREW-MEMBER                    # first mate
/path/to/review-inbox/bin/inbox pipeline done RUN build --report FILE --notes "result"    # the crew member: files and completes
/path/to/review-inbox/bin/inbox pipeline check RUN typecheck --complete                   # a check step, the same way
```

- **Whose step.** Only the assignee (or its resumed session, exactly as for `report`); another member's step or an unassigned one is refused with who holds it and the `assign` line the first mate runs. The rule is the assignment rather than `by: "crew"`: assigning is how the first mate delegates a step, and `report` already required it. `by: "crew"` still says only whose evidence counts (never the first mate's own), so a crew step needs an assignee either way.
- **What stays the first mate's.** The plan (a run-bound step), approvals (the founder's acceptance, endorsed by the first mate), starting a run, selecting branches and conditions, re-bases and every re-pin but one (below), assigning, reopening, abandoning and delivery, and every waiver. A refused `done` names the first mate and the `report` line, so the crew member reports instead.
- **The evidence is as strict as before.** The same evaluator judges a crew member's `done` and the first mate's: intended bytes and round, the candidate binding, required artifacts and commands, fresh checks, delta reviews, provenance. Only who may close changed.
- **Recorded.** `completedBy` names who completed each step; `inbox pipeline status` says `completed by NAME (ID)` (with `first mate` for the lead) and Runs says “Completed by …”.
- **The first mate can still complete any step**, and can reopen one:

```bash
/path/to/review-inbox/bin/inbox pipeline reopen RUN build --notes "misses the empty-list case"   # first mate
```

  Reopening clears the completion and keeps the evidence as history; status and Runs show who reopened it, why, and who had completed it. The crew member then closes it again only with evidence filed since (a new `report`, or evidence attached to `done`); the first mate may complete it as it stands. A pin step is redone by re-pinning, not reopened. Steps after a reopened step keep their own completions: the gate still refuses delivery until every active step is done.

**Keeping the old rule.** A repository can keep completion with the first mate for its whole workflow:

```json
{ "version": 1, "id": "wave", "label": "Bounded delivery", "closedBy": "lead", "entry": "plan", "fields": [], "nodes": [], "edges": [] }
```

`closedBy` is `"assignee"` (the default when omitted) or `"lead"`. It is part of the policy, so a run keeps the rule it started with, and the editor keeps the field when it saves the graph.

## Crew-only steps

A step with `"by": "crew"` takes evidence only from an agent other than the team's first mate, who delegates and never builds or repairs. The first mate's own report, or evidence attached to its `done`, is refused with a message naming the crew member who has the step, or, while nobody has it, to assign one:

```bash
/path/to/review-inbox/bin/inbox pipeline assign RUN build CREW-MEMBER     # first mate
/path/to/review-inbox/bin/inbox pipeline done RUN build --report FILE --notes "result"     # the crew member: files and completes
/path/to/review-inbox/bin/inbox pipeline report RUN build --report FILE --notes "result"   # or only files it (with "closedBy": "lead", always) …
/path/to/review-inbox/bin/inbox pipeline done RUN build --notes "disposition"              # … and the first mate endorses their report
```

Graphs without `by` keep working as before. The pipeline editor offers “Evidence comes from: Crew only” on steps and defaults new Assigned-work steps to it.

### Moving the pin yourself (crew)

The founder, 2026-12-22: a crew member had committed a fix on top of the pinned candidate, every step then refused its report, and the refusal named a command only the first mate could run. So whoever builds may move the pin over its own added commits, from its shell and in the checkout the run is pinned in:

```bash
/path/to/review-inbox/bin/inbox pipeline branch RUN --candidate HEAD --notes "the empty-list case"
```

The office moves it only when all of this holds; each condition is refused on its own, saying which one failed:

| Condition | Otherwise |
|---|---|
| You are the assignee (or its resumed session) of an active step that adds commits to the candidate. The graph says which: `by: "crew"`, candidate-bound and `"carry": "added-commits"`, the declaration of a build or repair log. A review, a check or a crew step without it gives no say over the pin | 403 `pipeline_lead_required` |
| The call only moves the pin: `--candidate`, without `--base` or `--select` | 403 `pipeline_lead_required` |
| You work in the checkout the run is pinned in, or a folder of it (real paths are compared, so a link to it is it). Another worktree is another checkout, even one inside that folder | 409 `pipeline_pin_checkout` |
| The candidate is that checkout's own HEAD | 409 `pipeline_stale_candidate` |
| Nothing there is uncommitted or untracked | 409 `pipeline_pin_uncommitted` |
| The new commit builds on the pinned one: nothing amended, rebased or dropped | 409 `pipeline_pin_rewritten`, or `pipeline_pin_no_commits` when there is no new commit |
| No merge among the added commits | 409 `pipeline_pin_merge` |
| The added paths need no branch choice, and leave every active step active and waiting for what it waited for. Paths that add a step are fine | 422 `pipeline_branch_conflict`, 409 `pipeline_pin_scope` |

What follows is what follows the first mate's re-pin: changed bytes start a new round, declared build logs carry as reported, a delta review is asked about the added commits only, and a founder's approval of the earlier bytes no longer counts. The first mate's words on the run's branches stay as they were. When the pin is there already (another crew member moved it first), nothing changes and the answer says so.

The run keeps every move of its pin on the same base (`pins`: from, to, round, who, why, when, and for a crew member's how many commits); status and the briefing show the latest, and the first mate gets one office notice: who, the old and new commit, how many commits.

A text about a moved checkout names what its reader can do: the holder of such a step this command (after committing, when files are loose), other crew “ask your first mate NAME (ID) to pin <full commit>”, the first mate its own re-pin. An amend, a rebase, a merge, a new base or a branch choice is still the first mate's: ask for it with the full commit.

## On talk v2: the office's tools

A session on talk protocol v2 runs the pipeline through the office's tools, which carry the same calls as `inbox pipeline` to the same routes: `pipeline_status`; `pipeline_step` report, done or check (check runs the step's named commands where the session's tools are served, as `inbox pipeline check` does); and for the first mate `pipeline_run` start, branch, assign, reopen or abandon. The gate stays with the hooks: it runs by itself before a push or a landing.

Anyone starts on v2 on a team with a pipeline: its lead (in herdr or as a session the office runs), the members `crew_start` starts, and a session started by hand. A session's tools follow its seat, so one appointed first mate gets `pipeline_run`, and a team that gains a pipeline gives its sessions the pipeline tools.

What the office says about a run speaks its reader's protocol (`src/server/pipelines/voice.ts`): to a session on v2 its briefing, `pipeline_status` and every refusal name the tool call to make (`pipeline_step check {run: R, node: test}`, `pipeline_run assign {run: R, node: build, agent}`), never a command, and list only its seat's tools. One command is left: a crew seat has no tool that moves the pin, so the crew member who may move it reads the shell command above. To everyone else, the founder's own views included, they read exactly as before. A refusal that asks the first mate to act (“ask your first mate to reassign it to you: …”) is in the first mate's words, whoever reads it.

## Starting a run twice

`inbox pipeline start` is safe to retry. A start for the same checkout, base, candidate commit and intended bytes, work round and workflow as a run that is still open returns that run, printing `pipeline: already started: run … is open …` on stderr, instead of a second run, also when several retries arrive at once. Another base or candidate, a changed workflow, or a closed run starts a new run. To start afresh on the same candidate, abandon the open run first.

## Closing an undeliverable run

The team's **current first mate** can close an open wave that will not be delivered:

```sh
inbox pipeline abandon RUN --notes "Superseded by the replacement wave" --client-id close-wave-1
```

Notes are required. Crew and other teams' leads are refused, as is a delivered run. Closure is terminal: the run becomes `abandoned`, cannot be edited or presented, and every delivery gate refuses it even if its evidence was complete. Start a new run for replacement work; abandonment never authorizes delivery or removes pipeline protection.

The graph, candidate, branch rationale, assignments, step dispositions and copied evidence remain available for the record. Runs shows abandoned entries muted with their reason below open runs; automatic team briefings and status select only open runs. Use `inbox pipeline status RUN` to inspect a closed run explicitly.

Retain `--client-id` before sending. An exact retry with the same caller, run, notes and id returns the original closure receipt, including after restart; changed content or caller is a replay conflict. Abandonment has no revision precondition, so retrying with just the same command/id does not pick up a changed ledger revision. A new id cannot re-close or reopen an abandoned run. The run transition, audit event and replay receipt commit atomically; no Git or delivery action is performed.

## Run history outlives its team

Finishing or disbanding a team, merging it into another, or the office seeing its worktree gone never deletes a run, its copied evidence files or its item/work bindings (migration 10 removed the cascade from teams). The team's runs are marked **archived** with the reason, the team's name and the time, and are kept exactly as last recorded, whatever their state (open, delivered or abandoned): no freshness is recomputed against a checkout that may not exist. An archived run is readable (`inbox pipeline status RUN` from any team, its attachments by URL) but is never edited, re-based, abandoned, presented or delivered: mutations and presentation answer `409 pipeline_run_archived`, and the gate refuses it. Exact replays still return their original receipts, and the run they name still resolves. A merge keeps each run under its original team as provenance and lists it in the target's Runs; it is never the target's open wave, so the target's lead starts a new run. Runs shows archived entries muted with the reason, and an abandoned or archived run's unfinished steps read "abandoned"/"archived", not "waiting". Tests: `test/pipeline-history.test.ts`.

## Repairing without a run: the founder's exact-SHA waiver

In **office mode**, when a repair cannot go through a run (the team is blocked, or the pipeline itself is broken), ask the founder for a waiver for exactly that commit:

```sh
inbox pipeline waiver --repo CHECKOUT --ref dev --candidate SHA --reason "The Pi guard blocks every push; this one-line fix restores it." [--client-id ID]
```

The team's lead asks, or any member while the team has no lead online. The founder gets one inbox decision with the repository, branch, full commit id, its diff stat and diff against where `dev` points now (`origin/dev` when it exists, else the local `dev`), and your reason. Only their own **Allow this commit once** grants it: approve-all never answers it, and messages change nothing. Then deliver **without naming a run**: the hooks' `inbox pipeline gate` with no `--run` asks the waiver gate. It allows exactly that commit to exactly that branch in that repository, for one delivery, while `dev` has not moved since the diff was taken, and within 24 hours of the founder's choice. The first allowed boundary consumes it, and the rest of that same delivery (preflight then pre-push, or land then publish) passes for 15 minutes. If `dev` moves first, ask again. Runs lists waivers as waiting, granted, used, expired or refused. The rules and the data contract are in [DESIGN.md](DESIGN.md#exact-sha-repair-waiver).

## Telemetry: what the office records about delivery

`inbox pipeline telemetry [RUN] [--team TEAM --kind gate|integration|publication|lease|attempt --since ISO]` prints read-only JSON (`GET /api/pipeline/telemetry`; fields in [API](API.md#pipeline-telemetry-read-only)):

- **Gate results**: every pipeline gate answer, allowed or refused, with stable reason codes and the step concerned (`step_ready` on `checks`, `stale_candidate`, `pipeline_lead_required`, …), from hooks, the CLI and protected handoffs/reviews alike. A gate repeated with the same result within 10 minutes counts up `repeats` on one row.
- **Integration**: each committed `branch` edit, as `rebase`, `repin` and/or `rebranch` (changed selections), with old and new base/head and whether the round moved, and on a re-base what an identical patch carried over (`carried`: the approval and the `same-patch` steps' reports, with their source round).
- **Publication pending**: a gate allowed a dev push/land/publish for the candidate, but the office has not yet seen it on the published branch. It resolves as `landed` (with the wait), `superseded` (re-pinned) or `abandoned`. The office cannot see a failed push; an unresolved pending row is what that looks like.
- **Coverage start**: one `pipeline.telemetry.started` marker (with the schema version), written the first time an office runs with telemetry and kept. Before it, the logged kinds are *not measured*, not zero; decision waits are derived from history and hold before it too.
- **Decision waits**: for each founder approval a run presented, the time from that item revision to the founder's first Accept or Needs changes, and the step that endorses it.

The office has no capture slot of its own, so **capture leases and attempts are reported**: whoever grants a capture lease logs each grant/release and the capture tooling each attempt with `inbox pipeline telemetry log --kind lease|attempt …` (flags and schema in [API](API.md#pipeline-telemetry-read-only)). The CLI is fire-and-forget: 2 s at most, always exit 0, a warning on stderr when not recorded. Telemetry is never a gate: it is written after the request's transaction, a failing write is only counted, and no decision reads it (see [DESIGN](DESIGN.md)).

## Outages and limits

If the office/gate is unavailable, protected delivery fails closed with **“Restart the office and retry; editing, tests and local commits remain available.”** There is no cached green response, broad environment bypass, model call, or reasoning intermediary.

These are workflow guardrails. They do not stop an owner disabling hooks, `git push --no-verify`, shell aliases/indirection, unlisted delivery scripts, remote execution or another machine. **Codex app-server `command/exec` and `thread/shellCommand` are outside the model-tool `PreToolUse` dispatch**: do not claim those RPCs are blocked by the project command hook. Git's repo-local pre-push hook remains the backstop for their protected pushes, but an uninstrumented landing script can still mutate a local integration branch before pushing. Protect remote branches/required checks separately. The canonical landing path must be guarded and exercised before claiming the pilot is enforced.

## Scratch verification

`test/pipeline-hooks.test.ts` creates only temporary Git repos. It covers stable node selection, generated-file markers, node-path-independent replacement of earlier entries, per-boundary inline `INBOX_PIPELINE_RUN`/`ROUND` binding (including `env`, process-env fallback, no leakage between segments, and `git push` env reaching `pre-push`), settings merge safety, idempotence, v1-to-v2 upgrades, dry-run, uninstall with concurrent additions, hooks-path chaining/restoration, linked worktrees, protected-ref candidates, merge safety, landing-script indirection, and fail-closed behavior while ordinary work continues. The generated Pi extension is checked with FysikLab's `.pi/tsconfig.json` settings (`noEmit`, no `allowImportingTsExtensions`) and no runner; all three harness entrypoints and Git are exercised with missing/broken runners and missing/malformed configs. `test/pipeline-hooks-paths.test.ts` checks that the committed output names no home, Homebrew Cellar, node, office or checkout path; that from a lane worktree the Claude, Codex and Pi entrypoints and Git's pre-push all reach the main checkout's runner and config; that a missing runner, config or node fails closed with the reinstall command while tests and local commits continue; that install, uninstall and reinstall round-trip byte for byte; and that upgrading a FysikLab-shaped v1 install (absolute commands, hand-patched Pi extension, v1 wrapper) is clean, keeps its boundaries, and leaves an old worktree's v1 command working. These are deterministic scratch tests, not a live-harness certification.

**Real gate integration verified against office core `701651e`, 2026-10-02:** isolated temp HOME/data, a free loopback port (never 4870), no herdr, and all three machine-wide opt-ins set to 0. The installed runner called the real `inbox pipeline gate` through HTTP: an actual protected pre-push without a run was refused; completing the run's check enabled both the exact CLI preflight and the actual Git push to the scratch bare remote. Crew, missing evidence/run, stale SHA/bytes/round, another repository, main and release PR attempts were refused. Canonical land/publish tool-call preflights used the same gate. After stopping the scratch office, protected publication failed closed with restart guidance while a new feature-branch push still succeeded. The push left the run open: a gate allow is not a delivery receipt. No FysikLab checkout was modified or executed.

Manual verification (not part of `npm test` or CI):

```sh
node --test test/pipeline-hooks-codex.manual.ts
```

**Verified on installed Codex 0.156.1, 2026-10-02:** its real hook dispatcher consumed a loopback-only canned SSE transcript; the protected `exec_command` returned our unavailable-gate denial as its tool output and did not create even its semicolon-separated marker. No inference or external model service ran. The script uses temporary HOME/CODEX_HOME, an environment whitelist without API tokens/auth-file overrides, and session-only trust for the known scratch hook. It requires that version rather than silently asserting another version's behavior. No verification installs into FysikLab or the running office's checkout.
