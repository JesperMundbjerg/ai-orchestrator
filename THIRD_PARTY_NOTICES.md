# Third-party notices

Parts of this software are adapted from **infinitary**, commit `97945c37b100fcf16ac890f5acf8588dde02a199`, under the MIT License below. Each entry names our file, the source file it adapts and what was taken.

| Our file | Source (infinitary @ 97945c37) | Adapted |
|---|---|---|
| `src/shared/envelope.ts` (`neutralizeTags`) | `src/shared/servedFrame.ts` (`neutralizeFrameMarks`) | The rule that a body can never carry the frame's own boundary, and the count of what was neutralized; our boundary is a visible `<office` tag with its look-alikes, theirs an invisible mark |
| `src/shared/office-tools.ts` (`OfficeTool`, `runTool`) | `src/core/session/tools.ts` (`BoundTool`, `boundTool`, `ToolOutput`) | The shape of a tool bound to what it runs on (name, description, TypeBox parameters typing its run, a text result) and turning a validation failure into a result the model reads; our tools call the office's agent API and are picked by role and team feature |
| `src/server/records/transcripts.ts` (`Transcripts`: `mirror`, `stamp`, `sidecar`, the `<id>.served.jsonl` sidecar) | `src/core/storage/sessionRecordStore.ts` (`SessionRecordStore`) | The byte copy that only ever appends what the client added after checking the copy is still a prefix of the client's file (a 4 KB tail check), never splicing in a file that diverged; the sidecar beside each copy and its ordered appends; nothing deleting a copy. Ours copies asynchronously in chunks and keeps its state in the office database |
| `src/server/records/transcripts.ts` (`encodeClaudeProjectDir`, `locate`) | `src/core/claude/claudeTranscript.ts` (`encodeClaudeProjectDir`, `locateClaudeTranscript`) | Claude Code's folder name for a working folder, and finding a session's file by that folder first, then in every project folder |
| `src/server/records/finished.ts` (`FinishedSession.resumeToken`, `gather`) | `src/core/orchestrator/crewSession.ts` (`crewmateResume`, `crewmateResumeToken`, lines 167-196) | A resume token per harness kept with the agent it resumes, taken only from what the harness reported, never guessed |
| `src/server/talk-contract.ts` (`talkContractVersion`, `talkRevisionFiles`), `src/server/talk-revisions/README.md` | `src/core/prompts/contractVersion.ts`, `src/core/prompts/contract-revisions/README.md` | A contract version counted from one revision file per change, the README not counted, so concurrent changes merge without editing one line; files named by a slug and never deleted; each rule with one home. Ours starts at 2.0 and counts every file, with no written base |
| `test/talk-contract.test.ts` (`LINES`, `overLine`, `PROTECTED_INTENTS`, `intentsWithoutSentence`) | `tests/helpers/promptBudget.ts` (`overLine`), `tests/helpers/protectedSentences.ts` | Holding each seat's fixed part (prompt and tool list) under a line, failures named with their size and line; a list of protected intents a trim may never leave without a sentence, missing ones named. Ours measures characters with one line per seat, and adds the ledger from each v1 rule to its v2 home |
| `src/server/records/revive.ts` (`revivedNote`, `handoffNote`) | `src/core/orchestrator/crewSessions.ts` (`carryRestart`, `recordRestart`, lines 353-420) | Saying to a restarted agent what happened, carrying what its earlier conversation knew when that conversation cannot be reopened; the wording is ours |
| `src/server/sdk/claude-input.ts` | `src/core/claude/claudeQueryCore.ts` (`MessageQueue`, `userMessage`) | The push-to-pull input queue that ends a session's input when closed, and a user message stamped with its uuid and priority with images as content blocks |
| `src/server/sdk/claude-options.ts` | `src/core/claude/claudeSessionOptions.ts` (the rolling session's options, `sessionHooks`) | No setting sources and a strict server list, the coding preset with the role's text and the project's instructions appended, the replay flag for receipts, the PreToolUse hook layout with its timeouts, `mcp__<server>` as the allow rule for the app's own tools |
| `src/server/sdk/claude-env.ts` | `src/core/claude/claudeCli.ts` (`knownClaudeHomes`, `resolveClaudeExecutable`, `lookupThroughLoginShell`, `claudeEnvFor`) | Where an installed `claude` lives, checked before PATH, the login-shell lookup, and the credential variables a session never carries; ours starts from an allowlist instead of stripping |
| `src/server/sdk/claude-env.ts` (`CLAUDE_SESSION_ENV`) | `src/core/claude/claudeSessionOptions.ts` (`CLAUDE_SESSION_ENV`, `CLAUDE_ROLLING_ENV`) | No auto memory, no terminal title, the session state events the settle rule reads |
| `src/server/sdk/project-instructions.ts` | `src/core/session/projectResources.ts` (`PROJECT_INSTRUCTION_FILES`, `projectInstructions`), `src/core/claude/claudeProjectResources.ts` (`claudeProjectInstructionsText`) | AGENTS.md before CLAUDE.md from the working copy's root, without a byte-order mark, and the framing it is appended in |
| `src/server/sdk/claude-driver.ts` | `src/core/claude/claudeRollingSession.ts` (`interrupt`, `checkClient`, `applyEffort`, `close`, the settle rule, `abandon`), `src/core/claude/claudeSafeStop.ts` (`ClaudeSafeStop`) | An interrupt that ends the turn within a bound whatever the client does, effort changed live through the flag settings, the turn settled by claude's idle state (by its result without state events), ending input so the client exits on its own and closing it hard only after; the safe stop's gate refusing new calls while the calls already running finish (a subagent's inside its call) before the turn is cut |
| `test/scripted-claude.ts` | `tests/helpers/scriptedClaudeQuery.ts` (`scriptedClaudeQuery`) | A scripted stand-in for `query()` that hands the session's input to a script, emits the client's message shapes, ends or fails like a client exit, and counts interrupts and flag settings |
| `src/server/sdk/keeper-client.ts` | `src/core/claude/claudeClientProcess.ts` (`claudeClientSpawn`) | The SDK's spawn hook handing it a process object whose stdin, stdout, exit and error are carried over a socket to a process that outlives the host, rather than a child of the host |
| `src/shared/lead-seat.ts` (`singleCommandWords`, `editsInside`) | `src/core/policy/actionKinds.ts` (`singleCommandWords`, `editsInside`), `src/core/session/fencedReads.ts` (`outsideWorkingCopy`, `realOf`) | Reading a command line as one program's words with quotes respected (single quotes keep everything; double quotes end at `$`, a backtick or a backslash; an operator outside quotes refuses it), and an edit kept inside the working copy with links followed, a missing path resolved through its nearest existing ancestor, `~` refused whole and `.git` excluded; our refused set leaves globs, `~` and braces as arguments, since a lead's git refs need them |
| `src/server/sdk/claude-transcript.ts` | `src/core/claude/claudeTranscript.ts` (`locateClaudeTranscript`), `src/core/claude/session.ts` (resume only a session with a transcript) | Finding a session's transcript under the session's own home (the working folder's own project folder, then a scan of them all), and resuming by id only when that transcript exists |
| `src/server/sdk/pi-driver.ts` (`accountError`) | `src/shared/authFailure.ts` (`isAuthFailureMessage`), `src/shared/plainProblem.ts` (the spent-allowance rule ahead of the rate limit) | Which of Pi's errors are the person's sign-in: a 401 or 403 only where Pi's error shapes put a status, HTTP reason phrases, machine auth codes and Pi's own preflight texts, never a loose word; and the words of a spent allowance, read before a 429 is taken as a rate limit Pi retries |
| `src/server/sdk/pi-env.ts` | `src/core/claude/claudeCli.ts` (`knownClaudeHomes`, `lookupThroughLoginShell`, `claudeEnvFor`), through `claude-env.ts` | The same installed-program lookup and the same allowlisted environment with no credential variables, for the person's own `pi` |
| `src/server/metrics/readers.ts` (`claudeLine`, `claudeUsage`, `claudeChild`) | `src/core/observe/claudeTranscript.ts` (`parseClaudeTranscript`, `usageOf`, `toolUsesFromContent`, `toolResultsFromContent`) | Reading a Claude Code transcript a line at a time: one line per content block, a message's usage counted once by its id, `isApiErrorMessage` as the error channel, sidechain lines skipped, tool uses and results by id, and the usage field names; ours turns the lines into run events and keeps no text |
| `src/server/metrics/readers.ts` (`piLine`) | `src/core/observe/transcript.ts` (`sessionJsonl`, `timestampOf`), `src/core/pi/piEvents.ts` (`usageFromMessage`) | Pi's session file read by its `session` and `message` lines, a message's time from the line or the message, its role, and its usage as input, output, cache read and cache write |
| `src/server/pipelines/voice.ts` (`voiced`, `talking`, `action`) | `src/core/axi/appToolWords.ts` (`withAppToolWords`, `appToolWordsMode`, `appTool`) | Served words for an action chosen per reader and carried by the async call chain (`AsyncLocalStorage`), defaulting to the words every reader had before when no reader is chosen, so text built deep inside a request, or re-run in the background for it, names what that reader can do; ours chooses between a command and an office tool call by the actor's talk version |

## MIT License (infinitary)

```
MIT License

Copyright (c) 2026 Infinitary Labs, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
