# Third-party notices

Parts of this software are adapted from **infinitary**, commit `97945c37b100fcf16ac890f5acf8588dde02a199`, under the MIT License below. Each entry names our file, the source file it adapts and what was taken.

| Our file | Source (infinitary @ 97945c37) | Adapted |
|---|---|---|
| `src/shared/envelope.ts` (`neutralizeTags`) | `src/shared/servedFrame.ts` (`neutralizeFrameMarks`) | The rule that a body can never carry the frame's own boundary, and the count of what was neutralized; our boundary is a visible `<office` tag with its look-alikes, theirs an invisible mark |
| `src/shared/office-tools.ts` (`OfficeTool`, `runTool`) | `src/core/session/tools.ts` (`BoundTool`, `boundTool`, `ToolOutput`) | The shape of a tool bound to what it runs on (name, description, TypeBox parameters typing its run, a text result) and turning a validation failure into a result the model reads; our tools call the office's agent API and are picked by role and team feature |
| `src/server/records/transcripts.ts` (`Transcripts`: `mirror`, `stamp`, `sidecar`, the `<id>.served.jsonl` sidecar) | `src/core/storage/sessionRecordStore.ts` (`SessionRecordStore`) | The byte copy that only ever appends what the client added after checking the copy is still a prefix of the client's file (a 4 KB tail check), never splicing in a file that diverged; the sidecar beside each copy and its ordered appends; nothing deleting a copy. Ours copies asynchronously in chunks and keeps its state in the office database |
| `src/server/records/transcripts.ts` (`encodeClaudeProjectDir`, `locate`) | `src/core/claude/claudeTranscript.ts` (`encodeClaudeProjectDir`, `locateClaudeTranscript`) | Claude Code's folder name for a working folder, and finding a session's file by that folder first, then in every project folder |
| `src/server/records/finished.ts` (`FinishedSession.resumeToken`, `gather`) | `src/core/orchestrator/crewSession.ts` (`crewmateResume`, `crewmateResumeToken`, lines 167-196) | A resume token per harness kept with the agent it resumes, taken only from what the harness reported, never guessed |
| `src/server/records/revive.ts` (`revivedNote`, `handoffNote`) | `src/core/orchestrator/crewSessions.ts` (`carryRestart`, `recordRestart`, lines 353-420) | Saying to a restarted agent what happened, carrying what its earlier conversation knew when that conversation cannot be reopened; the wording is ours |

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
