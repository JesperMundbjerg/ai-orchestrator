# Project adapter: `orchestrator.json`

This is the **implemented adapter format**, not a migration plan. The adapter describes a repository to Review Inbox; it does not install a scheduler, comment store, check runner or landing service. See [API.md](API.md) for HTTP and [ARCHITECTURE.md](ARCHITECTURE.md) for identifier meanings.

## Location and loading

Put strict JSON (no comments or trailing commas) in `orchestrator.json` at the repository's **main checkout root**. Linked worktrees share that description. `src/server/adapter.ts` checks the file's modification time and size on reads and reparses changed files.

- Missing/unreadable-by-stat file: no adapter, no problems.
- Invalid JSON or known-field validation errors: the entire adapter is withheld; `Repository.adapter` is `null` and `adapterProblems` lists the problems.
- Unknown **top-level** keys: reported and ignored, without rejecting an otherwise valid adapter. Unknown nested keys are ignored without that warning.
- No environment interpolation, `envFile` loading, shell execution or project code import occurs. The one command the service runs is a lane's `attach` argv (below), never through a shell.

A fictional example:

```json
{
  "project": "garden-notes",
  "integrationBranch": "main",
  "preview": { "base": "http://localhost:3000" },
  "devServer": { "ports": [3100, 3139], "env": "PORT", "command": "npm run dev" },
  "comments": {
    "kinds": ["bug", "idea"],
    "anchor": ["page", "section"],
    "charter": "docs/review-charter.md",
    "leaseMinutes": 45
  },
  "decisions": { "maxQuestion": 400 },
  "checks": { "changed": "npm run test:changed", "full": "npm run typecheck && npm test" },
  "reviewers": { "perSlice": ["code-reviewer"], "cap": "once per slice" },
  "land": { "mode": "ff-only", "publish": "git push origin main" },
  "lanes": [
    { "name": "builder", "worktree": "../garden-notes-builder", "harness": "pi" },
    { "name": "reviewer", "agent": "review-session", "role": "review" }
  ]
}
```

## Fields and actual effects

Optional scalar fields generally accept omission or `null`; provided strings must be non-empty and are trimmed. Optional lists below default to `[]`; optional objects default to `null`. The normalized response includes nulls: do not assume absent values are omitted.

| Field | Accepted value | Implemented use |
|---|---|---|
| `project` | Lowercase slug (letters, digits, dashes), default derived from repository name | Namespace for `GET /api/p/:project/queue`; not a repository UUID or team id |
| `integrationBranch` | String | Where work lands: crew worktrees are made from it, and finishing and the unlanded watch compare against it (`origin/<branch>` when that ref exists, else the local branch; never fetched; the main checkout's branch when absent). No landing operation |
| `preview.base` | String starting with an http(s) address | Descriptive metadata; a crew worktree's dev server address takes its scheme and host with the worktree's port; no preview server startup |
| `devServer.ports`, `devServer.env`, `devServer.command` | `[first, last]` integers 1024–65535; variable name, default `PORT`; string | Each crew worktree is handed a port of its own from the range, passed in `env` (below); `command` is only shown, never run |
| `mainServer.folder`, `mainServer.command`, `mainServer.port`, `mainServer.env` | Folder inside the main checkout, default `.`; one-line command, required; integer 1024–65535, required; variable name, default `PORT` | The main checkout's own server. Nothing runs until the founder installs it in Settings; then the Mac runs `command` in `folder` with the port in `env`, as its own LaunchAgent |
| `comments.kinds`, `comments.anchor` | Lists of non-empty strings | Metadata only; no comments API or anchor filtering |
| `comments.charter` | String | Metadata only; no file read or charter enforcement |
| `comments.leaseMinutes` | Positive integer | Metadata only; no lease runner |
| `decisions.maxQuestion` | Positive integer | Metadata only; does not impose an inbox question limit |
| `checks` | Object mapping arbitrary names to non-empty command strings. By habit `changed` is what agents run while they work (only what a change can affect) and `full` what runs once on the final commit before it lands | The office itself never runs them. They also decide what a lead's seat in the office may run: these commands, one written `a && b` as its two, and nothing else of the project's ([DESIGN](DESIGN.md)) |
| `reviewers.perSlice`, `reviewers.cap` | String list; string | Metadata only; does not start or enforce reviewers |
| `land.mode`, `land.publish`, `land.setup` | Strings | The office itself never runs them. `land.publish` and `land.setup` also decide what a lead's seat in the office may run, as `checks` do; a command added here reaches a lead at its next start. `land.mode` is metadata only |
| `leadCommands` | List of non-empty strings, each one plain command | Commands the project's lead may run in the office that are neither a check nor landing, such as one that takes a picture of a page; arguments may follow. One that would run more than one command (`&&`, a pipe, a redirection, an expansion) is left out and named in `adapterProblems`. The office itself never runs them and they do not count as checks in the measurements. A command added here reaches a lead at its next start. An office from before this field lists it as unknown and uses the rest |
| `lanes` | List of lane objects, default `[]` | Joins declared lanes to observed office agents and supports lane-name messaging; a lane's `attach` argv is run for status and explicit recovery (below) |
| `laneRouting.override`, `laneRouting.tracked` | Paths; `override` required when `laneRouting` is given | Opt-in: the office becomes the only writer of the untracked `override`, routing standing lanes there on the founder's switch and the Pi pause; `tracked` is only read (below) |

An empty `preview` object yields `null`. A lane requires `name`, unique case-insensitively. Its optional `worktree`, `agent`, `model`, `role` and `harness` are non-empty strings; `harness` must be `pi`, `claude`, `codex` or `manual`. Relative worktree paths resolve against the main checkout root; absolute paths stay absolute. These paths are descriptions, not requests to create or claim worktrees. `harness` and `model` supply offline display fallbacks, not launch instructions or match filters. Optional `attach` is a non-empty list of non-empty strings (argv, not a shell line).

## A crew worktree's dev server

With `devServer`, each crew worktree the office makes (`inbox pane`, `inbox team checkout`) is handed the lowest port of
`ports` that no other crew worktree holds and nothing is listening on now (the service tries to listen on it, on every
interface and on 127.0.0.1, and lets it go at once).
The port is kept with the worktree's record (`team_worktrees.dev_port`, unique) and freed when that record goes:
`inbox pane finish`, finishing the project, removing it on the Edit form, or its folder staying missing. The pane the
office opens there is given `<env>=<port>`; `inbox pane`, `inbox team checkout` and `inbox team` print the port, the
variable, `command` and the address (`preview.base` with the port, else `http://localhost:<port>`). The office never
starts or stops the dev server: whoever works there runs `command` on the port given, and stops it before the worktree
is finished (finishing stops what its own agents left running there, and is refused, `finish_running`, naming each command and pid, while anything else runs in its folder). The repository's dev server has to read its port from `env`: one that reads it only from
a file does not see it. With every port held or busy, making a crew worktree is refused (409 `no_dev_port`) and nothing
is made. Without `devServer`, crew worktrees get no port.
`devServer` is for crew worktrees only: the main checkout's one server is `mainServer`, and what was installed keeps
running as it was until it is installed again, whatever `orchestrator.json` says since.

## A standing lane's attach command

A lane may name its project's own command for its standing session as argv:

```json
{ "name": "dispatcher", "worktree": ".", "attach": ["node", "scripts/attach-lane.mjs", "dispatcher"] }
```

The service runs it with the lane's worktree (or the main checkout) as the working directory, `node` as the node running the service, and one of two suffixes:

| Mode | Appended | When | The command must not |
|---|---|---|---|
| status | `--status --json` | when the lane is read, at most every 30 s (timeout 20 s) | write, rename, signal or unclaim anything |
| recover | `--recover --pane PANE --session SESSION --json` | only on the founder's explicit Recover (timeout 120 s) | rename the agent or its pane, signal a process it has not verified as its own companion, or take work from a session still executing it |

Its **last stdout line** is one JSON object: `state`, `reason`, `registered: {session, pane} | null`, `companion: {pid, fresh, log} | null`, `progressAt` (the registered session's last completed turn, or null; shown as such, never as proof of work) and `changed` (recover: whether anything was written or started). The exit code must match `state`: `0` connected, `3` disconnected (the registered session is confirmed gone), `4` busy (the old session is working or blocked, or another recovery holds the lane), `5` unavailable (a transport error; nothing changed), `6` refused (wrong session, harness, checkout or lane, ambiguity, or a live owner it cannot verify; nothing changed), `7` failed (the companion did not become ready; the registration is left recoverable). Anything else, or JSON that disagrees with its exit code, is a transport error. Retrying a recovery that already succeeded must return `0` with `changed: false` and start nothing. With `attach`, the lane joins the office agent running the registered session, not `agent`; see [DESIGN](DESIGN.md) for what the office shows.

## Lane routing override

A project whose lanes' harness and model live in a tracked routing file can let the office override them in an untracked file:

```json
"laneRouting": { "override": "<git-common-dir>/fysiklab/lane-routing.json", "tracked": ".pi/fysiklab.json" }
```

`override` may start with `<git-common-dir>` (`git rev-parse --git-common-dir` in the main checkout); any other relative path, and `tracked`, resolve against the main checkout. The override must stay inside the main checkout or the git common directory. It has the tracked file's shape: top-level `runtimes`, `lanes`, `agents`, `nativeClaude`, where a key in the override wins and an absent key means the tracked default. The project reads both; the office never writes `tracked`. Without `laneRouting` the office writes nothing. The office writes only the keys it changes, keeps unknown keys and replaces the file atomically; a lane's runtime is written as `runtimes.L` and `lanes.L` together (`"pi"` + `"<provider>/<model>"`, or `"claude"` + `"claude-code/<model>"`). It writes on the founder's switch of a lane's agent, and when the office pauses or unpauses Pi; a write affects only the lane's next start. See [DESIGN](DESIGN.md) for the pause and how lifting it restores the earlier values.

## Lane matching

`src/server/queue.ts` matches lanes as follows:

1. With `worktree`, require the agent's resolved working directory to equal that path (not a recursive directory match).
2. With `agent`, additionally require an exact herdr agent name or reported Pi session name. It never substitutes another agent merely sharing the folder.
3. With only `worktree`, any agent there can match. With neither field, match the lane name against the herdr name exactly or the office display name case-insensitively.
4. Prefer a running match over an offline desk, then a working match, with display name as the tie-breaker.

Pi's session **name** is its `/name`/terminal-title label, reported per session in memory; it is not the absolute session-file **id** used to address replies. Office display names are another separate namespace.

`inbox say <lane> ...` resolves office names and teams first, then adapter lanes. If several repositories declare that lane name, the sender's repository selects it; ambiguity is refused.

## Queue response

`GET /api/p/garden-notes/queue` returns:

```json
{
  "project": "garden-notes",
  "lanes": [{
    "name": "builder", "role": null, "agentId": null, "agentName": null,
    "harness": "pi", "model": null, "state": "offline", "doing": null,
    "branch": null, "carrying": [], "why": "nobody runs in /work/garden-notes-builder"
  }],
  "counts": { "waiting": 0, "assigned": 0, "working": 0, "held": 0, "fixed": 0 },
  "held": [],
  "paused": false
}
```

The path in `why` reflects the resolved example checkout. Lane states are `working`, `blocked`, `idle` or `offline`; unknown/done presence maps to `idle`. **Only the lane observations are populated.** Counts are zero, `held` and `carrying` are empty, and `paused` is false. There is no queue mutation, comment/fix intake, assignment, lease, cursor or landing API. An unknown project key returns 404; a broken adapter recognized by repository name returns 422 with its problems.

Tests: `test/adapter.test.ts`, `test/queue.test.ts`.
