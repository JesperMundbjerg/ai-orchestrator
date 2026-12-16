// What the permission card and the conversation view show (src/ui/permissions.ts, src/ui/conversation.ts): the words for
// a request, the answers offered, a diff's rows, each call with its result, and when Stop is offered: by capabilities only.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationEntry, PermissionItem } from "../src/shared/types.ts";
import { canStop, conversationRows } from "../src/ui/conversation.ts";
import { actionLine, answerChoices, diffRows, permissionTitle, settledText, waitingFor, waitingPermissions } from "../src/ui/permissions.ts";

function item(over: Partial<PermissionItem> = {}): PermissionItem {
  return {
    id: "perm-1", handle: "sdk:0123456789abcdef", agent: { id: "ada", name: "Ada" }, toolName: "Bash", title: null, displayName: null,
    description: null, decisionReason: null, blockedPath: null, subagent: null,
    action: { kind: "command", command: "npm test", description: null, cwd: "/w" }, forSession: false, state: "waiting", answer: null,
    withdrawnWhy: null, createdAt: "2026-12-16T10:00:00Z", updatedAt: "2026-12-16T10:00:00Z", ...over,
  };
}

test("a request reads as who asks and what it would do; the session's own sentence wins", () => {
  assert.equal(permissionTitle(item()), "Ada wants to use Bash");
  assert.equal(permissionTitle(item({ displayName: "Run a command" })), "Ada wants to use Run a command");
  assert.equal(permissionTitle(item({ title: "Claude wants to run npm test" })), "Claude wants to run npm test");
  assert.equal(permissionTitle(item({ agent: null, subagent: "reviewer" })), "An agent (its reviewer) wants to use Bash");
  assert.equal(actionLine({ kind: "command", command: "npm test\n  && npm run build", description: null, cwd: null }), "npm test …");
  assert.equal(actionLine({ kind: "edit", path: "src/a.ts", diff: "", truncated: false, note: null }), "src/a.ts");
  assert.equal(actionLine({ kind: "mcp", server: "github", tool: "create_issue", input: "{}" }), "github: create_issue");
  assert.ok(actionLine({ kind: "input", input: "x".repeat(400) }).endsWith("…"));
});

test("Allow for this session is offered only where the session suggested it; a settled request says what came of it", () => {
  assert.deepEqual(answerChoices(item()).map((c) => c.answer), ["allow", "deny"]);
  assert.deepEqual(answerChoices(item({ forSession: true })).map((c) => c.label), ["Allow", "Allow for this session", "Deny"]);
  const at = "2026-12-16T10:01:00Z";
  assert.equal(settledText(item({ state: "answered", answer: { answer: "allow", note: null, at } })), "Allowed");
  assert.equal(settledText(item({ state: "answered", answer: { answer: "allow-session", note: null, at } })), "Allowed for this session");
  assert.equal(settledText(item({ state: "answered", answer: { answer: "deny", note: "Use the CI.", at } })), "Denied: Use the CI.");
  assert.equal(settledText(item({ state: "answered", answer: { answer: "deny", note: null, at } })), "Denied");
  assert.equal(settledText(item({ state: "withdrawn", withdrawnWhy: "the session ended" })), "Withdrawn: the session ended");
});

test("only waiting requests wait on you, and an agent's own are its own", () => {
  const list = [item(), item({ id: "perm-2", state: "answered" }), item({ id: "perm-3", agent: { id: "sam", name: "Sam" } }), item({ id: "perm-4", agent: null })];
  assert.deepEqual(waitingPermissions(list).map((p) => p.id), ["perm-1", "perm-3", "perm-4"]);
  assert.deepEqual(waitingFor(list, "ada").map((p) => p.id), ["perm-1"]);
});

test("a diff's header is only what comes before its first hunk; a removed line that looks like a header is still removed", () => {
  const diff = "--- a/notes.md\n+++ b/notes.md\n@@ -1,3 +1,3 @@\n keep\n--- old rule\n+++ new rule\n";
  assert.deepEqual(diffRows(diff), [
    { kind: "file", text: "--- a/notes.md" },
    { kind: "file", text: "+++ b/notes.md" },
    { kind: "hunk", text: "@@ -1,3 +1,3 @@" },
    { kind: "context", text: " keep" },
    { kind: "remove", text: "--- old rule" },
    { kind: "add", text: "+++ new rule" },
  ]);
  assert.deepEqual(diffRows(""), []);
});

const entry = (key: string, kind: ConversationEntry["kind"], tool: string | null = null, text = key): ConversationEntry => ({ key, at: null, kind, text, tool, error: false, from: null });

test("each call carries its result; calls made together get theirs in order; a result with its call not shown stands alone", () => {
  const rows = conversationRows([
    entry("r0", "result", "Bash"),
    entry("p", "prompt"),
    entry("s", "say"),
    entry("t1", "tool", "Read"),
    entry("t2", "tool", "Bash"),
    entry("t3", "tool", "Read"),
    entry("r1", "result", "Read"),
    entry("r2", "result", "Bash"),
    entry("r3", "result", "Read"),
  ]);
  assert.deepEqual(rows.map((r) => (r.kind === "call" ? `${r.call?.key ?? "-"}>${r.result?.key ?? "-"}` : r.kind)), ["->r0", "prompt", "say", "t1>r1", "t2>r2", "t3>r3"]);
});

test("Stop is offered by the capability, while there is a turn to stop", () => {
  assert.equal(canStop({ status: "working", capabilities: { interrupt: true } }), true);
  assert.equal(canStop({ status: "blocked", capabilities: { interrupt: true } }), true, "waiting on what it asked");
  assert.equal(canStop({ status: "idle", capabilities: { interrupt: true } }), false);
  assert.equal(canStop({ status: "working", capabilities: {} }), false, "stopped in its terminal");
  assert.equal(canStop({ status: "working" }), false);
});
