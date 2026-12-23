# Contributing to Review Inbox

Thanks for helping. Read the [README](README.md), [DESIGN](docs/DESIGN.md), [ARCHITECTURE](docs/ARCHITECTURE.md) and [Code of Conduct](CODE_OF_CONDUCT.md) first. The [API](docs/API.md) and [orchestration reference](docs/ORCHESTRATION.md) describe current integration contracts. Agents should also read [AGENTS](AGENTS.md).

## Set up

Use a git checkout on macOS or Linux, Git, npm and Node >=24.2.0; `.nvmrc` pins the CI baseline to 24.14.0. Windows and the Linux full office are not certified baselines. herdr and logged-in harnesses are not needed for ordinary unit tests or the isolated demo.

```sh
git clone https://github.com/JesperMundbjerg/review-inbox.git
cd review-inbox
npm ci
npm run typecheck
npm test
npm run build
```

Distribution is source-only with `private: true`; do not turn this into an npm publish workflow incidentally. Node executes the erasable TypeScript directly. Do not introduce enums, namespaces or parameter properties. Keep harness-specific behavior outside the UI and preserve the local, no-model-call service boundary.

## Required checks

While you work, `npm run test:changed` runs only the tests your changes can affect: everything changed since the merge base with `review-inbox` (or `main`), with uncommitted and untracked files. It follows imports and the files tests name by path, prints which tests each changed file picked, and runs the full suite, saying why, when it cannot tell (`package.json`, a file nothing names). `-- --list` only prints; `-- --base REV` compares with another commit. A test that finds a file some other way (a path put together at run time) is not picked, so it never replaces the full suite.

Before a PR, or before a commit lands, run all three checks above once on the final rebased tree. `npm test` runs the `node:test` behavior suite, not browser tests. Add a regression test for behavior changes, especially revision/delivery/ack semantics, identity, request guards and startup side effects. Change [DESIGN](docs/DESIGN.md) invariants only intentionally and explain the corresponding test.

CI runs typecheck, tests and build on macOS and Linux, for each push to `dev` and for a PR to `main`; no other branch is checked there. A passing build is not proof of browser behavior or live harness delivery. State the Node/OS versions, exact commands and actual results in your PR; distinguish a fake-session test from a real integration check. Review `npm audit`: the pinned Pi SDK currently carries a **dev-only transitive `brace-expansion` advisory**. Do not hide that release caveat or use `npm audit fix --force` without reviewing compatibility.

**One full suite at a time.** `npm test` (`scripts/test-full.ts`, `scripts/lib/test-slot.ts`) waits in one line for the whole machine, shared by every checkout, worktree and `git archive` copy, first come first served, and needs no office service. While it waits it says whose suite runs and since when, at once and every 30 seconds. Its exit code and output are those of `node --test`, with at most 7 test files at once. Ctrl-C leaves the line; a crashed or killed suite frees it by itself, and a wrapper killed alone keeps the slot until its suite has ended. A command that is cut off while it waits (agents' foreground commands are, at 10 minutes) loses its place, so agents run it in the background. A suite started inside a suite runs at once. On GitHub there is no line and no cap. The queue file and a log of each finished suite are in `~/.cache/review-inbox/test-slot/`; a line of `runs.jsonl` holds the checkout and three times, so the wait is `startedAt - queuedAt` and the run `endedAt - startedAt`. `check-min-per-call:test` in `inbox metrics` is the two together:

```sh
node -e 'const m=(a)=>a.sort((x,y)=>x-y)[a.length>>1];const r=require("fs").readFileSync(require("os").homedir()+"/.cache/review-inbox/test-slot/runs.jsonl","utf8").trim().split("\n").map(JSON.parse);const d=(a,b)=>r.map(x=>(Date.parse(x[b])-Date.parse(x[a]))/6e4);console.log(r.length,"suites; median wait",m(d("queuedAt","startedAt")).toFixed(1),"min, median run",m(d("startedAt","endedAt")).toFixed(1),"min")'
```

## Landing (maintainers)

`npm run land -- SHA [SHA ...]` lands exactly those commits on `review-inbox`, in that order, from any worktree of the repository. Run it in the background: the checks take a quarter of an hour. Its steps:

1. It takes the landing lock, one for the repository. A second landing waits, saying who holds it, at which step and since when, for at most 60 minutes. A killed landing keeps no lock.
2. It replays the commits onto `review-inbox` with author, date and message kept, touching no branch or worktree, and prints a range-diff. A conflict, a merge commit, a commit that changes nothing or an unlanded commit below that is not named (`--alone` allows it) stops it. `--writes "GLOB,GLOB"` first checks that the commits stay inside a write surface.
3. On a clean copy of the replayed commit it runs typecheck and build together, then `npm test` in its queue. What passed for a SHA is not run again.
4. It fast-forwards `review-inbox` by full SHA, only when the main checkout is clean and the branch has not moved; when it moved, it replays and checks again.
5. It pushes that SHA to `origin dev`, never forced, and asks the remote. The lock is free from here. It refuses `main` as a target. When origin has no `dev` yet, this push makes it on top of `origin main`, and stops when what landed does not stand on that commit.
6. It restarts the office, only when the running server or the built pages differ from what landed. It waits at most 30 minutes for quiet (no pipeline moved for 3 minutes, no land slot held) and then restarts at once. No agent is told: sessions keep running over a restart, and a message starts a turn in each of them (the founder, 23 Dec: "i see lots of 'Restarting the office in about 45 s…' everywhere, is this not a waste of tokens to tell every agent?"). The command's own output says when it restarts. An office that is down is started at once. A restart waits for no other landing's checks: it holds a second lock, on the main checkout, which a landing takes only for its fast-forward, so the office is never built from files that move.

The local `review-inbox` is what the office runs and `origin/dev` the same commits, published. `orchestrator.json` names `dev` as the integration branch, so the office compares unlanded work, a finish and page-comment fixes with `origin/dev`, as this clone last saw it (a push updates it). While origin has no `dev`, that is the main checkout's branch, as before. After a landing whose push failed, those commits count as not landed until `npm run land -- push`. A worktree whose `scripts/land.ts` is older than this rule still pushes to `main`: bring it up to `review-inbox` before landing from it.

It ends with **landed**, **pushed** and **live**, each yes or no with its reason, and exit code 0 only when all are yes. Live means the server and the pages: `restart-office -- --build` writes the commit into `dist/built-from.json`, and any other build of the main checkout removes that file, so its pages count as unknown.

- `npm run land` shows where things stand and changes nothing. `npm run land -- restart` and `npm run land -- push` do that step alone.
- `npm run land -- stop` ends a landing that has not reached its fast-forward; after that it refuses and says what is left.
- The landing runs apart from the command, so it goes on when the command is cut off; the same command joins it, or goes on where it ended.
- `--flaky TESTFILE` reruns that one file alone, once, when nothing else failed. The result names the test that failed first, and says so when the landing before needed it for the same file.
- Before code with a database migration lands, and again before the restart, it backs up the database and checks the copy; a backup that fails stops it. The records, logs and the last three backups are in `.git/land/`. The backups hold the whole inbox: never share them.

## Releasing (dev to main)

Landings go to `dev`; `main` moves only when the founder merges a release PR. `npm run release` (`scripts/release.ts`, `scripts/lib/release/`) does what has to be exact, and `.claude/skills/release/SKILL.md` says how the text is written.

- `npm run release` changes nothing: what `dev` has that `main` does not (commits, files by area, deletions), and the open PR with its checks. It fetches, so this clone's `origin/*` move.
- `npm run release -- open --body FILE --title "TEXT" [--dev SHA]` makes one commit with that dev commit's exact tree on top of `main`, pushes it to `main-pr` and opens the PR, or updates the open one. `main-pr` is the only branch that is ever forced, with a lease. When it holds the same release already, only the text is updated and the checks are not run again. A link in the text to a file the release does not have stops it.
- `npm run release -- checks` waits for the PR's checks and shows the end of a failed one's log.

What is new starts after the newest `dev` commit with the tree `main` was last released with, however that PR was merged. A change made on `main` alone stops a release until `dev` has the same change. No branch or checkout here is touched. It needs `gh`, signed in.

## Isolated UI testing

**Never start a scratch office on port 4870, in your real HOME/data directory, or against a live herdr session.** Changing `INBOX_DATA_DIR` alone does not prevent local harness session reads. Never run `restart-office` for tests: its defaults enable account polling, presence discovery and browser cleanup.

Scratch verification cleanup goes through `scripts/lib/scratch-office.ts` (tracked child group and reverified identity); never `pkill`/`killall`/`pgrep -f`.

For a fictional browser smoke check, after building, use:

```sh
npm run demo
```

It creates a temporary HOME/database, disables all three optional integrations and uses free loopback ports with a nonexistent herdr socket and a false executable. Open its printed URL, answer Lantern's decision, and verify the demo terminal receives it. Check the static ledger preview and planner evidence. Ctrl-C cleans up the servers and scratch data. No real project screenshots should appear.

For a custom scratch service, run from the checkout in a dedicated terminal:

```sh
SCRATCH=$(mktemp -d)
export HOME="$SCRATCH/home" INBOX_DATA_DIR="$SCRATCH/data"
mkdir -p "$HOME"
export HERDR_SOCKET_PATH=/nonexistent HERDR_BIN_PATH=/usr/bin/false
export INBOX_CODEX_ACCOUNT_POLLING=0 INBOX_PRESENCE_DISCOVERY=0 INBOX_BROWSER_CLEANUP=0
# Ask the OS for an available loopback port; startup may need a retry if it races another process.
export INBOX_PORT=$(node --input-type=module -e '
  import { createServer } from "node:net";
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => { if (p === 4870) process.exit(1); console.log(p); });
  });')
: "${INBOX_PORT:?No safe port selected}"
export INBOX_URL="http://127.0.0.1:$INBOX_PORT"
printf 'Scratch inbox: %s\nScratch directory: %s\n' "$INBOX_URL" "$SCRATCH"
node scripts/lib/scratch-office.ts
# After Ctrl-C (the helper stops only its verified child group), and after closing any browser you started:
rm -rf -- "$SCRATCH"
```

Use a browser URL at the printed port. In another terminal, explicitly copy the scratch environment (including HOME, URL and all isolation settings) before running CLI fixtures. Do not submit from an unconfigured agent pane. Keep browser automation headless, write artifacts into the scratch directory, and close browsers in `finally`; do not rely on automatic cleanup. This recipe serves the built UI; rebuild after UI changes. If using Vite, its configured port is 4871 and may fall forward; choose a free port explicitly for concurrent tests and keep its API target on the isolated `INBOX_PORT`.

`test/*.browser.mjs` scripts are additional developer diagnostics, **not** part of `npm test` and not reproducible from the lockfile alone: Playwright is not currently declared there. Use a separately installed Playwright/browser and the scripts' `PLAYWRIGHT_MODULE` override where supported; inspect each script's port, HOME and artifact settings before use. Do not imply those scripts ran merely because CI passed. A browser change needs a stated manual or automated check and neutral evidence.

## Browser limit (trial)

A trial on macOS: at most 4 scripts have a Playwright browser open at once, among the commands started through it.

```sh
node scripts/browser-limit.ts run -- node my-script.mjs   # the script as it is, its browsers under the limit
node scripts/browser-limit.ts status                      # who has a place, since when, and who waits
node scripts/browser-limit.ts measure 60                  # counts scripts, browsers, cores and waits for 60 seconds
node scripts/browser-limit.ts remove                      # takes it all away
```

- `run` points `PLAYWRIGHT_BROWSERS_PATH`, for that command only, at `~/.cache/review-inbox/browser-limit/`. A small launcher there waits for a place and then becomes the real browser. Playwright's own browser folder is only read.
- Places count scripts. A script's second browser, and a script started by one that has a place, open at once, so more than 4 browsers can be open.
- A wait is said at once and every minute. It counts against Playwright's launch limit (3 minutes by default), and `chromium.launch()` fails when that runs out.
- A browser is never stopped to make room. If the queue cannot be used, browsers start without the limit, and `run`, `status` and `measure` say so.
- Browsers started any other way, and the installed Chrome (`channel: "chrome"`), are not limited.

## Issues and pull requests

- Use the repository's Issues for non-sensitive bugs, with minimal **synthetic** reproduction steps, expected/actual behavior and toolchain versions. Vulnerabilities go privately via [SECURITY](SECURITY.md), not a public issue.
- Discuss significant API, schema, side-effect, dependency or architectural changes before implementation. Keep PRs focused and explain why the change is needed.
- Include behavior tests, required-check results, and relevant documentation updates. For UI changes, include neutral before/after screenshots or a short recording and the interaction you verified. State untested harnesses/platforms honestly.
- Respect module boundaries and concurrent ownership. Do not include unrelated reformatting, generated build output, other contributors' changes, or machine-specific configuration. Maintainers review correctness, privacy, compatibility and evidence; opening a PR is not a promise of merge or a release date.
- Describe schema/API/config compatibility changes, migration and rollback implications. Back up a stopped installation's whole data directory before upgrade testing; see the README's backup/deletion instructions and [CHANGELOG](CHANGELOG.md).

## Never share private data

Do not commit or attach real agent session files, auth files, access tokens, provider keys, cookies, local databases, office logs, handoffs or credential-bearing command output. Do not post real project paths, customer content, conversation text or screenshots containing private work. Use invented names, temporary paths and purpose-made demo evidence. Redact before upload, not after publication; a deleted issue or commit may remain recoverable. If a credential is exposed, revoke/rotate it and follow [SECURITY](SECURITY.md).

New demo/screenshot assets must have clear provenance and redistribution permission. Document them beside the files. Public exports should be independently scanned for secrets and private material; do not rewrite an active shared checkout's history as a publication shortcut.
