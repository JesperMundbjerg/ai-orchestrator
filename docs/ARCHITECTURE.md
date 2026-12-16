# Architecture: the implemented office

Review Inbox is a local service, an HTTP client/CLI, harness integrations and two views of the same state (inbox/board and 3D office). There is no model-calling coordinator. This map describes the **current implementation**, not the extraction targets suggested by earlier reviews. Correctness rules live in [DESIGN.md](DESIGN.md); wire contracts in [API.md](API.md); repository metadata in [ORCHESTRATION.md](ORCHESTRATION.md).

```text
React UI ───────────────┐
inbox CLI / hooks ──────┼─ HTTP + global SSE ── createInboxServer ── ChangeBus (createOffice)
Pi extension ──────────┘                        │
                                        Inbox / World / controls
                                                │
                         SQLite / local files / git / optional herdr
```

## Module map and side-effect boundaries

| Location | Actual ownership |
|---|---|
| `src/server/main.ts` | Starts the service: `createOffice` on the data directory, `office.start()`, then the HTTP listener |
| `src/server/office.ts` | The composition root. `createOffice(config)` builds every service with its dependencies passed to its constructor, in one explicit order (a dependency built later is reached through a function called only once all exist); `connect()` points every service's announcement at a `ChangeBus` (many subscribers, typed `ChangeReason`s); its `begin()`, called from `start()`, reconciles once and schedules the first reaction; reactions are coalesced, one per event-loop turn; `Sweeps` is the 30 s sweep as named jobs, each in its own error boundary, timed and logged over budget, a sweep still running skipping the next; the `office` job starts a reaction and does not wait on its deliveries; the `database upkeep` job runs `PRAGMA optimize` and `incremental_vacuum` at the first sweep and then once a day, and `reclaimSpace` (right after `openDatabase`) makes the database incremental-auto-vacuum with one VACUUM the first time. `start()` starts the opted-in integrations and the sweep; nothing is started by construction |
| `src/server/startup-config.ts` | Independent opt-ins for authenticated Codex polling, continuous presence discovery and machine/browser cleanup |
| `src/server/http.ts` | Routing, unknown-input decoding, Host/Origin/media guards, errors, SSE, evidence/static serving. It subscribes the event stream to the office's `ChangeBus`; a server made without one (a test) gets its wiring from `office.ts` `connect()` |
| `src/shared/envelope.ts` | Talk protocol v2's envelope (pure): `Said` (the office's record of who said it), `envelopeFor` (authority from that record only, each kind with the authorities that may send it), the short `<office …>` tag line, `cleanBody` (a body never carries a tag, look-alikes included) and `FounderAnswer`. Nothing renders it until a session's talk version is v2 |
| `src/shared/agent-protocol.ts`, `src/server/request-validation.ts` | Executable agent request/response schemas and UI/control ingress schemas; syntax checks here, state/revision rules in services |
| `src/server/db.ts` | Opens the database: runs the versioned migrations it has not had (`PRAGMA user_version`, one transaction each) and refuses a newer schema; data directory; not interrupted-operation recovery |
| `src/server/schema/` | All DDL. `migrations.ts`: the one ordered, append-only `MIGRATIONS` list and the feature migrations in it; `legacy.ts`: the base tables and migration 1, adopting an unversioned database of any older shape. Services never create or alter tables |
| `src/server/fingerprint.ts` | `requestFingerprint`, the canonical request identity behind replay (pure) |
| `src/server/inbox.ts` | Session/repository/task binding, submission normalization and revision/evidence identity, answers, durable reply ownership, recovery and inbox projection. Owns use-case transactions and constructs Uploads |
| `src/server/store/atomic.ts` | The one transaction helper: `atomic(db, fn, { onCommit })` opens `BEGIN IMMEDIATE`, or a SAVEPOINT when nested, so a throw rolls back only its own level; observers (`onCommit`, `afterCommit`) run once after the outermost commit and are dropped on rollback. `speculate` is a savepoint that is always rolled back. Every service write transaction goes through it; only the migration runner in `db.ts` keeps its own |
| `src/server/errors.ts` | `InboxError`, the status-carrying refusal every service throws (re-exported from `inbox.ts` for one release), so importing it never pulls in the inbox |
| `src/server/uploads.ts`, `evidence.ts`, `review-excerpt.ts` | Uploads: images from the UI and a marker card's videos from a local path, each judged by its bytes, staged in `uploads/` and looked up by id (`media` says which kind); evidence HTTP range streaming (videos at `/uploads/:id` too); fail-closed source excerpt reading |
| `src/server/pagecomments.ts`; `src/shared/pagecomments.ts`, `awaiting.ts` | Page comments: the office's queue, delivery to the lead through Messages, the append-only thread (`page_comment_entries`) and its cards (`cleanCard`: the card's kind from the entry and the comment's kind; media must be uploads, asked of the office), choices and the choice replay rule, verdicts, landing. `shared/pagecomments.ts` holds the pure contract every side reads: statuses, `commentState`, card and theme types, `cleanTheme`, and the embed messages (`acceptEmbedMessage`); `awaiting.ts` is what awaits the founder |
| `src/server/world.ts` | The façade `http.ts`, `office.ts`, `switch.ts` and the tests use. It owns the memoised snapshot and its projection of agents and teams, what agents report (activity, model, session name, effort), the reaction that follows a change (`react`: lead announcements, blocked-team notices, deliveries, watchers; `announced` lives here) and the wiring of the modules below. Constructs Messages, Pipelines, Waivers, Unlanded, LeadWatch, Activity, Efforts and ReviewFallback |
| `src/server/roster.ts` | Who is in the office (the reconcile half of the world): identity joins, registration and revival, adopting worktrees, seats in opened panes, seating/appointing/folding leads (`newLeads`, taken by `react` through `takeNewLeads`), names, and `resolve` (which agent a calling session is) with `hello` |
| `src/server/teams.ts`, `teamstore.ts` | `teams.ts`: what a team does: create a project or standing team through herdr, a desktop session's own project, crew worktrees, lanes, merge, finish. `teamstore.ts`: the team records (read, insert, name, forget, adopt) with each team's lead role and merge instruction |
| `src/server/briefs.ts` | What a lead and its crew are told: the first mate and standing lead briefs, `hookSettings`/`briefFlags`, `leadStart`/`leadStartFor`, `inbox team` (`brief`) and the lead announcement (`announceLead`). The one place these are composed |
| `src/server/desktop.ts`, `repositories.ts`, `identity.ts`, `agent-source.ts` | `desktop.ts`: sessions outside herdr that said hello. `repositories.ts`: checkout/branch/landing facts from git and adapter files, repository discovery. `identity.ts`: identity strings (pure). `agent-source.ts`: the terminal multiplexer interface (types; re-exported by `world.ts`). The new modules never import `world.ts` |
| `src/server/worktrees.ts`, `src/shared/project.ts` | Git/checkout facts and local process/worktree helpers. `shared/project.ts` is Node-only despite its shared location |
| `src/server/adapter.ts`, `queue.ts` | Read-only adapter metadata and lane-to-agent joins; no comment store, scheduler or landing runner |
| `src/server/messages.ts` | Fixed recipient policy, threads (an answer reaches only those its sender talked with there), message/review-work transactions, replay fingerprints/results, guarded pane delivery/batching and interrupted-send recovery |
| `src/server/notices.ts`, `loops.ts`, `undelivered.ts`, `unpresented.ts`, `waiting.ts`, `stale.ts`, `agent-starting.ts` | Advisory notices and durable episode/cooldown latches; current idle/stale/startup observations and bounded retries (their parsing is in `upstream/`). These use the normal delivery path, not a second bus |
| `src/server/upstream/` | Parsers of upstream tool output (herdr refusals by error code first, message as fallback, including a missing pane and event stream, Pi screen, Claude paste framing); each returns an explicit `unknown` for an unrecognised shape, logged once. Contract tests against captured, version-labelled output: `test/upstream-contracts.test.ts`, `test/fixtures/upstream/` |
| `src/server/switch.ts` | Durable workflow/checkpoints around non-idempotent effects, replacement-pane visibility/held deliveries, identity takeover and recovery-required pauses |
| `src/server/activity.ts`, `effort.ts`, `models.ts` | Ephemeral tools/helpers/model/session-name observations, in-memory session-only effort control, local transcript model fallback |
| `src/server/review-fallback.ts` | Asynchronously cached git candidate lists and safe projector selection; display-only changes, no invented agent activity or model call |
| `src/server/crewtree.ts`, `crewtree.default.json`; `src/shared/crewtree.ts` | Authoritative crew-choice JSON, seed, validation and selection rules |
| `src/server/records/` | The office's own records of sessions. `transcripts.ts`: the byte copy of every Claude transcript the office knows of (`<data>/transcripts/`), appended at hook boundaries, a herdr session's exit and a 10-minute tick (the `transcripts` sweep job, not awaited), deleted only by an explicit purge (`holdings` and `purgeHoldings` behind `GET /api/transcripts` and `POST /api/transcripts/purge`, the founder's Transcript copies in Settings); `finished.ts`: what finishing a project keeps for a revive (`finished_projects`, `finished_sessions` with each agent's raw resume token and copy, `refs/office/finished/<team>` at the tip), gathered by `teams.ts` before the panes close and written with the team's removal; `revive.ts`: the first message to a revived project's lead, built from the records (`Teams.revive` resumes the lead with `claude --resume` after `Transcripts.restore` puts the transcript where Claude looks from the new worktree, else starts a fresh lead with a handoff). Raw session ids and paths never leave it |
| `src/server/usage.ts`, `codexaccount.ts`; `src/shared/usage.ts` | Local transcript/cache parsing, token attribution, persisted latest meter readings/pause notices, optional authenticated account read; no model inference |
| `src/server/herdr.ts`, `machine.ts` | Concrete terminal presence/prompt/focus/pane/worktree adapter; optional local process watcher and verified headless-main-process signalling |
| `src/keeper/` | The SDK backend's keeper (not wired in yet): one detached process per session that holds a harness's stdio across office restarts. `keeper.ts` is the process (spawn once, number stdout lines, keep the unacknowledged ones in memory and `out.jsonl`, token-checked unix socket, `end` with grace then the process group, exit report and pids with OS start times in `keeper.json`); `protocol.ts` the wire (JSON lines split on `\n` only). Both import only `node:` modules, so a running keeper never depends on the office's other code |
| `src/server/sdk/` | The SDK backend in the office (not wired in yet). `sessions.ts`: the session records (`sdk_sessions`, written before anything is spawned; the only place a raw harness session id is kept) and clean-up by record on start: a running keeper is kept for reattach, a harness that lost its keeper is ended and `cut`, a keeper folder with no live record is an orphan; a process is signalled only when its pid, OS start time and folder argument or process group match the record |
| `src/shared/types.ts`, pure shared rule modules | Public/domain DTOs and cross-client decisions, panes, page/review/slug/waiting rules. The shared directory is **not uniformly browser-safe** |
| `src/shared/agent-client.ts` | Node/environment-aware injectable typed HTTP client, structured transport errors, cancellation; no automatic mutating retries; `createAgentRequest` for routes with no named operation |
| `src/shared/office-tools.ts` | Talk protocol v2's tool catalogue as data: each office tool's roles, team feature, TypeBox schema and words, with a handler over the agent client; `toolsFor(role, features)`, and `runTool` answering what the model can fix as `{refused}`. Unused until a session's talk version is v2 |
| `src/cli/`, `bin/inbox` | Agent commands, hook/statusline plumbing and direct herdr pane creation (`pane.ts`); provider command handling is not entirely centralized in the server |
| `integrations/pi/` | Session registration, reports, actual receipt-correlated reply delivery/acknowledgement and effort control |
| `src/ui/api.ts`, components | HTTP transport and inbox/board interactions. Capability-based controls; no direct harness/provider calls |
| `src/ui/components/Card.tsx`, `Card.css`; `ItemDetail.tsx`, `Respond.tsx`, `MarkerCard.tsx`, `PageComments.tsx` | One card look. `Card.tsx` holds the parts every card is drawn with: `CardBadge` (the type pill, for items and marker cards), `CardMedia` (images and videos inline, an image enlarged in the top layer, a video through `VideoEvidence`) and `CardOptions` (options to choose, the recommended one marked, each saying it goes with your note; or settled, the chosen one marked); the whose-turn line is `Turn` (`ItemThread.tsx`). `ItemDetail`/`Respond` draw an item with them, `MarkerCard` a marker's card, and `PageComments` a comment's conversation with its one field (one conversation open at a time; the team panel's message box gives way while it is). In the office's dialogs a try or milestone's reply bar sits below the scrolling card, not over it (`ItemDetail`'s `replyBar`) |
| `src/ui/markerThread.ts`, `commentThread.ts` | A page comment's conversation as lines that may be cards (`markerLines`), whose move it waits on (`markerTurn`), which card shows a badge (`showsBadge`) and what the founder can do with the one field (`markerMoves`). Pure and shared by the office and the page's thread view, so both say and offer the same; tested without a browser |
| `src/ui/embed/` | What the office serves into other pages. `comment.html`/`comment.ts`/`comment.css`: the composer at `/embed/comment`; `thread.html`/`thread.ts`/`thread.css`: one comment's conversation as cards at `/embed/thread`, its own Vite entry; `base.css`: the theme tokens, plain controls and image thumbnails both share, nothing else; `actions.ts`: the actions both take on a host's own comments (same-origin requests, with the founder's attached images) and `applyTheme`; `images.ts`: the image rules (types, 10 MB, 8) and the browser's screen capture, also used by the office's own fields (`components/Attach.tsx`, the marker field in `PageComments.tsx`); `attach.ts`: pasted, dropped and 📷 images in both views without React; `bridge.ts`: the thread view's own messages with its page, 📷 and hide (`acceptBridgeMessage`); `loader.ts`: the plain script a page includes (`window.officeComment`), built to `embed/loader.js` |
| `src/shared/thread.ts`; `src/ui/turn.ts`, `itemThread.ts`, `draft.ts`, `components/ItemThread.tsx` | Item conversations. `threadOf`: whose move an item waits on, from its stored replies and the agent's item messages (pure; `state()` and `detail()` carry it). The UI words the whose-turn line from those facts and the owner's office status (no model), merges a card's thread with what is still being sent, and keeps an unsent draft per item in `localStorage` |
| `src/ui/world/`, `src/ui/talk/` | `world/`: lazy-loaded spatial rendering/animation (three.js in its own `three` chunk, the wilds loaded later still), pure layout/activity rules and panels; not all renderer-neutral behavior has been extracted. `talk/`: 2D message rows/forms/selectors and status lamps shared by the office panels and TeamBoard, with no three.js import |
| `src/ui/world/regions/` | The world's regions ([REGIONS](REGIONS.md)): each area past the office (the office hub, the ski mountain) is one module with bounds, a share of the terrain, a far mesh, Areas entries and a declared budget. `index.ts` (`WORLD`) is the registry: the one `height()`, chunk colours, snow and scenery in `wilds/land.ts`, the far meshes and the Areas menu (`areas.ts`) compose through it, asking only the regions whose bounds hold a chunk or point. Region definitions are pure and import no three.js (the land and far-mesh workers and the office chunk load them); their drawings are listed apart in `draw.ts`, imported only by the lazy wilds. `far.ts`/`farWorker.ts` build a region's far mesh off-thread. `mountain/` holds everything of the ski mountain (terrain, lift, skiing, drawing). `_template/` is a region to copy, not registered |

**Office reads write nothing of the office's own.** `World.reconcile()` is the one place observations become durable identity/placement/lead records (registration, last seen at most once a minute, revival, adoption of new worktrees, seats in opened panes, folded and appointed leads, pruning of missing worktree records); it runs from the coalesced reaction, once when the service starts, and from `World.state()` before a change that needs fresh identity (`resolve`, sending, switching). `World.snapshot()` is a pure, shared, frozen projection memoised until the database (`total_changes()`, `PRAGMA data_version`), presence, an announced change, a watcher's tick, a repository adapter file or a second's time moves; `/api/world`, lane queues, leases, page comments, unlanded work, pipelines and machine read it. The usage meters in the projection only read what is recorded: Claude Code's limit cache and the newest Codex rollout are read by the usage scan, never by `Usage.meters()`. What stays impure in a read: model fallback reads session files, and projector git enumeration is asynchronous/cached with bounded safe source-file reads for a slide.

The service classes mix rules, SQL and effects. Composition is in `office.ts`: no service has a dependency set after it is built (a dependency built later, such as the switches for the world, is passed as a function read only once both exist; `switchWiring`). What remains assigned is each service's single `onChange` slot, pointed at the bus once by `connect()`, and `AutoApprove` setting `inbox.onSubmitted` as it is built.

## Glossary

| Term | Meaning / wire names |
|---|---|
| **Repository** | Git common-directory identity groups all checkouts; inbox `Project`/`projects` and `Task.projectId` represent this grouping. `WorldAgent.project` is a display name; world `Repository` describes the main checkout |
| **Project team / worktree project** | A `Team` with `standing=false`, its own checkout (`path`, `branch`) and lead. It is not an inbox repository id |
| **Standing team** | A `Team` without an owned primary checkout; members may work anywhere, and it can own additional worktrees |
| **Project key** | Adapter `project` slug in `/api/p/:project`; not either UUID/id above |
| **Session task** | `Task`, addressed by `(harness, sessionId)`; memory/review context, not a schedulable unit |
| **Office agent** | Durable `world_agents` record derived from harness/checkout/provider name, preserved across identity takeover. Its id anchors messages and placement |
| **Office name** | Unique human-readable display name from the pool or a rename; not the herdr agent name or Pi session `/name` label |
| **Review item** | Versioned Decide/Try/Milestone request owned by a session task; founder answers it |
| **Review work** | `Work` handed between teams, with reviewing team, verdict and rounds; agents review it, not the founder inbox |
| **Reply delivery** | A founder answer to an item, with deliveryId and exact harness/session owner |
| **Message delivery** | One fixed office-agent recipient row for a message; guarded pane prompt, not agent reply polling |
| **Lane** | Either an additional team-owned worktree, or a declared adapter lane joined to an agent. Neither is a reply queue or a comment lease |
| **World** | Office projection plus its current service implementation; not a separate database or autonomous orchestrator |
| **Founder** | The local user role; reserved message target `founder`, not a personal identity |

## State lifetime and restart recovery

Commands/receipts need different treatment from observations/caches. The table records current behavior, including limitations.

| State | Authority/lifetime | Restart/recovery |
|---|---|---|
| Repositories, session tasks, items/revisions, replies, history/evidence metadata | Durable SQLite | Reopen preserves ids/revisions and stale checks; files are separate evidence assets |
| Agent identity, office names, placements, teams/worktree ownership, pane-team records | Durable SQLite | Reconciled against new observations; missing checkouts can release records, but never pipeline runs, which are archived with their team. Pane-team association expires after consumption or one day |
| Messages, fixed recipients, work rounds/verdicts and replay receipts/results | Durable SQLite; atomic use-case commits | Recipients do not change on retry. Work mutation and actionable message roll back together; exact replay returns original work-round result |
| Reply claim transport/owner | Durable before dispatch | Interrupted pane/legacy claims become failed/may-have-arrived, never automatically handed to an integration. Integration claims remain re-pollable with deliveryId deduplication |
| Message `sending` claim | Durable conditional claim | Marked failed/may-have-arrived at Messages construction; explicit Retry can duplicate receipt. Definite pre-submission inactive-agent refusal alone gets bounded startup requeue |
| Switch step, effect intent, pane identities, handoff path and brief state | Durable SQLite plus handoff file | Resume reconciles identifiable effects. Unknown opening/launch/brief outcomes pause visibly rather than replay; ordinary deliveries remain held until confirmed brief |
| Approve-all setting/count and auto-answer history | Durable SQLite | Off by default; restart keeps chosen rule and uses ordinary revision/answer/replay path, never automatically retries failed/uncertain delivery |
| Pending effort requests/results | **In-memory only, current limitation** | Disappear at restart along with reports. A running-process 30-second timeout is visible; restart does not preserve that promise |
| Crew tree | Authoritative `crew-tree.json` outside SQLite | Seeded once from default; saved JSON persists mode, rules and harness/model pairs |
| Activity, helpers, reported model/session name/capability/current effort | In-memory session-scoped observations | Re-report after restart/session replacement; tool line fades after 2 minutes, helpers after 30; idle clears turn activity |
| Usage limit readings and pause-notice latch | Durable SQLite | Latest readings retain age/reset semantics; optional sources refresh them |
| Transcript scan offsets/dedupe/hour buckets/token attribution | Rebuildable in-memory cache of local files | Rescan/catch up after restart; not a durable billing ledger. Partial local observations do not establish zero account use |
| Presence, sampled screen/stale-working evidence, team-blocked announcements | In memory | Observe afresh; never infer idle/working from old persisted timestamps alone |
| Reminder/watchdog/ack-loop cooldowns and notice latches | Durable SQLite | Latches and associated notices commit together; no repeat just because service restarted. Continuous-idle observation starts afresh |
| Headless process identity, idle/hot observations, since-start closed count | In memory; only if enabled | Restart begins a new observation interval/count; signalling rechecks actual process identity |
| Projector candidate lists/slide slot, adapter/git fact caches | Rebuildable caches | Cold projector shows idle until asynchronous list ready; safe source bytes are rechecked, not cached as trusted |
| UI camera/preferences/animations/wildlife | Page-local (some preferences localStorage) | No service correctness state; no persistent wildlife history |

Back up **the whole data directory**, not just `inbox.sqlite`: include SQLite consistently (stop the service or use a SQLite-aware backup, including WAL when needed), `files/`, `uploads/`, `crew-tree.json` and `handoffs/`. Default data directory is `~/.review-inbox`, overridden by `INBOX_DATA_DIR`; checkout/harness transcripts live elsewhere and are not copied by that backup. Schema migrations are storage-owned transactions; a newer database version is refused before modification. Never downgrade a backup by blindly opening it with an older checkout.

## Optional provider and integration matrix

herdr is the only concrete terminal provider shipped. Narrow behavior interfaces (`PresenceSource`, `AgentSource`, `SwitchSource`) exist, but provider replacement is not yet plug-and-play: wire presence fields still name herdr, World renders some herdr instructions and the CLI opens panes directly. UI behavior is capability-based, not vendor-command-based.

| Feature | Without herdr/discovery | With configured herdr |
|---|---|---|
| Submit/revise, evidence, founder answers, inbox/board | Works with explicit session identity | Same |
| Live integration / boundary hook / manual pull replies | Works, exact-session polling/ack | Same, preferred over terminal fallback |
| Tool/helper/model/session-name reports, session-only effort | Works when integration reports capabilities | Same |
| Office identities from submitted tasks, names/team records | Available, with unknown/offline presence | Adds agents that never submitted and observed status |
| Presence, Open conversation, stale-screen observation | Unknown/unavailable | Needs continuous discovery opt-in and usable socket/CLI |
| Office messages / handoffs / review messages | Stored; terminal deliveries wait | Guarded prompt to idle/done recipient with uptake confirmation |
| Idle-session fallback founder replies | Wait for integration/hook/pull | May be durably claimed and prompted, with uptake confirmation |
| Pane creation, project start/finish, harness switch | Cannot perform terminal/workspace effects | Explicit actions require herdr and installed/logged-in target harness; safety refusals still apply |
| Adapter lane read | Works from known agents; offline lanes still listed | Can join provider-observed agents |
| Usage from reports/local files | Available independently | Same |
| Authenticated Codex account meter | Off unless separately enabled | Still independent of herdr |
| Machine/headless-browser control | Absent unless separately enabled | Still independent of herdr |

The three startup settings default to **off**: `INBOX_PRESENCE_DISCOVERY`, `INBOX_CODEX_ACCOUNT_POLLING`, `INBOX_BROWSER_CLEANUP`. Each accepts `1/true` or `0/false` (case-insensitive); invalid values fail startup. The founder's restart script explicitly sets them on for the established office. These control background integrations, not a security sandbox: explicit pane/project/switch actions can still invoke herdr, and switch resume may refresh it. Core startup still scans local harness usage/session files and seeds the crew tree; disabling account polling does not disable those local observations. Machine-disabled startup constructs no watcher or process-control HTTP surface.

## Behavioral checks

- Revisions, stale answers and evidence: `test/inbox.test.ts`, `pages.test.ts`, `video.test.ts`.
- Validation/method/error/replay contract: `test/http-contract.test.ts`, `api-replay.test.ts`, `api-reference.test.ts`, `agent-client.test.ts`.
- Durable schema and interrupted claims: `test/db.test.ts`, `schema-upgrade.test.ts`, `typed-replies.test.ts`, `interrupted-delivery.test.ts`.
- Switch intent/result gaps and held brief: `test/switch-boundaries.test.ts`, `switch.test.ts`.
- Recipient/placement/lead/lane rules: `test/world.test.ts`, `pane-team.test.ts`, `queue.test.ts`, `all-leads.test.ts`.
- Advisory latches and machine controls: `test/loops.test.ts`, `undelivered.test.ts`, `unpresented.test.ts`, `machine.test.ts`, `startup-privacy.test.ts`.
- Observation/controls/display safety: `test/effort.test.ts`, `usage.test.ts`, `names.test.ts`, `review-fallback.test.ts`, `pi-delivery.test.ts`.

Run `npm run typecheck`, `npm test`, `npm run build` for the source-checkout baseline. Standalone browser scripts are separate checks, not included in `npm test`; use free ports, temporary HOME/data, and disabled herdr/account/process integrations. Mocked and browser tests are not evidence that arbitrary versions of real harnesses or herdr support the required operations.
