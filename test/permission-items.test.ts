// Permission items (src/server/sdk/permission-items.ts, permission-render.ts): what an SDK session asks before a tool call
// becomes one Needs-you item per request, showing the command, the diff against the file on disk, or the MCP call; the
// founder's answer reaches claude once (Allow, Allow for this session only where claude offered it, Deny with a note); the
// item is withdrawn when moot; a request asked again after an office restart is the same item, and an answer already given
// is handed back rather than asked twice. Claude is the scripted stand-in; no process, no model.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { PermissionItems } from "../src/server/sdk/permission-items.ts";
import { renderAction, unifiedDiff } from "../src/server/sdk/permission-render.ts";
import { type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { type Processes, SdkSessions } from "../src/server/sdk/sessions.ts";
import { KEEPER_FILES } from "../src/keeper/protocol.ts";
import { InboxError } from "../src/server/errors.ts";
import { listenMade, tempOffice } from "./helpers.ts";
import { until } from "./keeper-helpers.ts";
import { answering, scriptedClaude } from "./scripted-claude.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const SUGGESTED: PermissionUpdate[] = [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }], behavior: "allow", destination: "session" }];

function folder(t: TestContext): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** One office: its database, the session records and items, and an SDK source over the scripted claude. */
function office(t: TestContext, db = openDatabase(":memory:"), root = folder(t), processes?: Processes) {
  const sessions = new SdkSessions(db, join(root, "sessions"), { processes });
  const items = new PermissionItems(db, { agentOf: (handle) => ({ id: "agent-ada", name: `Ada (${handle.length})` }) });
  let changes = 0;
  items.onChange = () => changes++;
  const claude = scriptedClaude(answering());
  const person: Person = { executable: "/nonexistent/claude", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules: RULES };
  const source = new SdkSource(sessions, { permissions: items, runtime: { person: async () => person, connect: async () => ({ detach: () => {} }), query: claude.query } });
  return { db, root, sessions, items, claude, source, changes: () => changes };
}

async function started(o: ReturnType<typeof office>) {
  const handle = o.source.open(o.root);
  await o.source.startAgent(handle, "Ada", "claude", []);
  return handle;
}

const code = (status: number, pattern: RegExp) => (err: unknown) => err instanceof InboxError && err.status === status && pattern.test(err.message);

test("a request claude asks is one item waiting, with the command and where it runs; it is answered once, and claude has it", async (t) => {
  const o = office(t);
  const handle = await started(o);
  const asked = o.claude.latest().ask("Bash", { command: "npm test -- --watch=false", description: "Run the tests" }, { title: "Claude wants to run npm test", suggestions: SUGGESTED });
  await until(() => o.items.list().length === 1, "the item");
  const [item] = o.items.list();
  assert.equal(item!.state, "waiting");
  assert.equal(item!.handle, handle);
  assert.deepEqual(item!.agent, { id: "agent-ada", name: `Ada (${handle.length})` }, "from the session's agent in the office");
  assert.deepEqual(item!.action, { kind: "command", command: "npm test -- --watch=false", description: "Run the tests", cwd: o.root });
  assert.equal(item!.title, "Claude wants to run npm test");
  assert.equal(item!.forSession, true, "claude suggested a rule, so Allow for this session is offered");
  assert.equal(o.source.live()[0]!.status, "blocked", "the agent waits on you");
  assert.ok(!JSON.stringify(item).includes(asked.requestId), "claude's request id is not served");

  const answered = o.source.answerPermission(item!.id, { answer: "allow" });
  assert.deepEqual(await asked.result, { behavior: "allow" });
  assert.equal(answered.state, "answered");
  assert.equal(answered.answer?.answer, "allow");
  assert.throws(() => o.source.answerPermission(item!.id, { answer: "deny" }), code(409, /already answered/), "a second answer changes nothing");
  assert.ok(o.changes() >= 2, "Needs you is redrawn as items come and go");
});

test("Allow for this session hands claude its own suggested rules, and is refused where it offered none; Deny carries the note", async (t) => {
  const o = office(t);
  await started(o);
  const at = o.claude.latest();
  const offered = at.ask("Bash", { command: "npm test" }, { suggestions: SUGGESTED });
  const plain = at.ask("Bash", { command: "rm -rf build" });
  const denied = at.ask("WebFetch", { url: "https://example.com", prompt: "read it" });
  await until(() => o.items.list().length === 3, "three items");
  const [first, second, third] = o.items.list();

  assert.throws(() => o.source.answerPermission(second!.id, { answer: "allow-session" }), code(400, /not offered/));
  assert.equal(o.items.get(second!.id)!.state, "waiting", "a refused answer leaves the item waiting");
  o.source.answerPermission(first!.id, { answer: "allow-session" });
  assert.deepEqual(await offered.result, { behavior: "allow", updatedPermissions: SUGGESTED });
  o.source.answerPermission(second!.id, { answer: "deny", note: "  Not the build folder: clean only dist.  " });
  assert.deepEqual(await plain.result, { behavior: "deny", message: "Not the build folder: clean only dist." });
  assert.equal(o.items.get(second!.id)!.answer?.note, "Not the build folder: clean only dist.");
  o.source.answerPermission(third!.id, { answer: "deny" });
  assert.equal(((await denied.result) as { message: string }).message, "The person denied this.", "no note: claude's plain refusal");
  assert.deepEqual(third!.action, { kind: "input", input: JSON.stringify({ url: "https://example.com", prompt: "read it" }, null, 2) });
});

test("an item is withdrawn when moot: the turn stopped, or the session ended; answering one then is refused", async (t) => {
  const o = office(t);
  const handle = await started(o);
  const at = o.claude.latest();
  const stopped = at.ask("Bash", { command: "sleep 100" });
  at.ask("Bash", { command: "make deploy" });
  await until(() => o.items.list().length === 2, "two items");
  const [first, second] = o.items.list();
  stopped.abort();
  await until(() => o.items.get(first!.id)!.state === "withdrawn", "the first withdrawn");
  assert.match(o.items.get(first!.id)!.withdrawnWhy ?? "", /No longer needed/);
  assert.throws(() => o.source.answerPermission(first!.id, { answer: "allow" }), code(409, /already withdrawn/));

  await o.source.closePane(handle);
  assert.equal(o.items.get(second!.id)!.state, "withdrawn", "nothing an ended session asked still waits");
  assert.deepEqual(o.items.list().filter((i) => i.state === "waiting"), []);
  assert.throws(() => o.source.answerPermission("perm-nope", { answer: "allow" }), code(404, /no such/));
});

test("a questionnaire is no item: it is refused at once; one put to the founder before that rule leaves when claude asks it again", async (t) => {
  const o = office(t);
  const handle = await started(o);
  const refused = await o.claude.latest().ask("AskUserQuestion", { questions: [] }).result;
  assert.equal(refused.behavior, "deny");
  assert.deepEqual(o.items.list(), []);
  assert.notEqual(o.source.live()[0]!.status, "blocked", "the agent waits on nobody");

  // As an earlier office left it: waiting in Needs you, and asked again on the reattach.
  o.items.asked(handle.slice("sdk:".length), o.root, { requestId: "req-old", toolUseId: "toolu_old", toolName: "AskUserQuestion", input: { questions: [] }, title: null, displayName: null, description: null, decisionReason: null, blockedPath: null, mcpServer: null, subagent: null, forSession: false });
  assert.equal(o.items.list()[0]!.state, "waiting");
  assert.equal((await o.claude.latest().ask("AskUserQuestion", { questions: [] }, { requestId: "req-old" }).result).behavior, "deny");
  assert.deepEqual(o.items.list().map((i) => [i.state, i.withdrawnWhy]), [["withdrawn", "The office no longer takes questionnaires: the agent was told to ask through the office"]]);
});

test("after an office restart, a request claude asks again is the same item; one already answered is answered again, not asked", async (t) => {
  const root = folder(t);
  const db = openDatabase(join(root, "office.sqlite"));
  t.after(() => db.close());
  const first = office(t, db, root);
  const handle = await started(first);
  const at = first.claude.latest();
  const waiting = at.ask("Edit", { file_path: join(root, "a.txt"), old_string: "x", new_string: "y" }, { requestId: "req-waiting" });
  const answered = at.ask("Bash", { command: "npm run build" }, { requestId: "req-answered" });
  await until(() => first.items.list().length === 2, "two items");
  const [still, given] = first.items.list();
  first.source.answerPermission(given!.id, { answer: "allow" });
  await answered.result;
  first.source.stop();
  void waiting;

  // The next office over the same database finds the session's keeper running (a pretend OS: the scripted claude stands in
  // for the one the keeper kept), reattaches, and claude redelivers what it still waits on, under the same request ids.
  const kept = first.sessions.folder(handle.slice(4));
  const START = "Wed Dec 16 15:00:00 2026";
  writeFileSync(join(kept, KEEPER_FILES.record), JSON.stringify({ v: 1, keeper: "1", token: "t", pid: 4242, pgid: 4242, start: START, socket: join(kept, KEEPER_FILES.socket), harness: null, exit: null }));
  const os: Processes = { start: (pid) => (pid === 4242 ? START : null), pgid: () => 4242, command: () => `node keeper.ts --dir ${kept}`, signal: () => assert.fail("nothing is signalled") };
  const second = office(t, db, root, os);
  await second.source.start();
  assert.deepEqual(second.source.live().map((l) => l.paneId), [handle], "reattached");
  const again = second.claude.latest().ask("Edit", { file_path: join(root, "a.txt"), old_string: "x", new_string: "y" }, { requestId: "req-waiting" });
  const replay = second.claude.latest().ask("Bash", { command: "npm run build" }, { requestId: "req-answered" });
  assert.deepEqual(await replay.result, { behavior: "allow" }, "the answer given before the restart, handed back");
  await until(() => second.source.live()[0]?.status === "blocked", "the redelivered ask");
  assert.equal(second.items.list().length, 2, "no second item for either request");
  assert.equal(second.items.get(still!.id)!.state, "waiting");
  second.source.answerPermission(still!.id, { answer: "deny", note: "Not now." });
  assert.deepEqual(await again.result, { behavior: "deny", message: "Not now." });
});

test("an edit's item shows the diff against the file as it is on disk; a write, a multi-edit and a missing text say what they are", (t) => {
  const root = folder(t);
  const file = join(root, "src", "app.ts");
  mkdirSync(join(root, "src"));
  writeFileSync(file, ["import x from 'x';", "", "export function total(a: number, b: number) {", "  return a + b;", "}", ""].join("\n"));

  const edit = renderAction("Edit", { file_path: file, old_string: "return a + b;", new_string: "return a + b + 0; // $& stays literal" }, root);
  assert.deepEqual(edit, {
    kind: "edit", path: "src/app.ts", truncated: false, note: null,
    diff: ["--- a/src/app.ts", "+++ b/src/app.ts", "@@ -1,5 +1,5 @@", " import x from 'x';", " ", " export function total(a: number, b: number) {", "-  return a + b;", "+  return a + b + 0; // $& stays literal", " }"].join("\n"),
  });
  const fresh = renderAction("Write", { file_path: join(root, "NEW.md"), content: "# New\n" }, root);
  assert.deepEqual(fresh, { kind: "edit", path: "NEW.md", diff: "--- a/NEW.md\n+++ b/NEW.md\n@@ -0,0 +1,1 @@\n+# New", truncated: false, note: "a new file" });
  const multi = renderAction("MultiEdit", { file_path: file, edits: [{ old_string: "x from 'x'", new_string: "y from 'y'" }, { old_string: "a + b", new_string: "b + a" }] }, root);
  assert.match((multi as { diff: string }).diff, /^-import x from 'x';\n\+import y from 'y';$/m);
  assert.match((multi as { diff: string }).diff, /^\+  return b \+ a;$/m);
  const missing = renderAction("Edit", { file_path: file, old_string: "not there", new_string: "here" }, root);
  assert.match((missing as { note: string }).note, /not in the file as it is now/);
  assert.match((missing as { diff: string }).diff, /^-not there\n\+here$/m);
  const outside = renderAction("Edit", { file_path: "/nonexistent/elsewhere.txt", old_string: "a", new_string: "b" }, root);
  assert.equal((outside as { path: string }).path, "/nonexistent/elsewhere.txt", "outside the session's folder: the full path");
  assert.match((outside as { diff: string }).diff, /^--- \/nonexistent\/elsewhere\.txt\n\+\+\+ \/nonexistent\/elsewhere\.txt\n/, "a full path without git's a/ and b/");
  // The same folder by another name (a symlink, as macOS's /var is /private/var): still inside.
  const alias = join(root, "..", `${basename(root)}-alias`);
  symlinkSync(root, alias);
  try {
    const viaAlias = renderAction("Edit", { file_path: join(alias, "src", "app.ts"), old_string: "a + b;", new_string: "a + b + 1;" }, root);
    assert.equal((viaAlias as { path: string }).path, "src/app.ts", "named through a symlink to the folder: from the folder");
  } finally {
    rmSync(alias);
  }

  writeFileSync(join(root, "blob.bin"), Buffer.from([1, 0, 2]));
  assert.deepEqual(renderAction("Write", { file_path: join(root, "blob.bin"), content: "x" }, root), { kind: "edit", path: "blob.bin", diff: "", truncated: false, note: "a binary file: no diff shown" });
  assert.deepEqual(renderAction("mcp__github__create_issue", { title: "Bug" }, root, { name: "github" }), { kind: "mcp", server: "github", tool: "create_issue", input: JSON.stringify({ title: "Bug" }, null, 2) });
  assert.equal(unifiedDiff("same", "a\n", "a\n").diff, "");
});

test("a card a driver brings (Codex sends the command or its own diff) is shown as given, and an answer of its own shape is kept for it", (t) => {
  const db = openDatabase(":memory:");
  const items = new PermissionItems(db);
  const rec1 = new SdkSessions(db, folder(t)).open({ harness: "codex", sessionId: null, cwd: "/w" }).id;
  const action = { kind: "edit" as const, path: "src/lens.ts", diff: "src/lens.ts\n@@ -1 +1 @@\n-a\n+b\n", truncated: false, note: null };
  const item = items.asked(rec1, "/w", {
    requestId: "turn-1/patch-1", toolUseId: "patch-1", toolName: "file change", input: { paths: ["/w/src/lens.ts"] }, title: null, displayName: null,
    description: null, decisionReason: null, blockedPath: null, mcpServer: null, subagent: null, forSession: true, action,
  });
  assert.deepEqual(item.action, action, "not rendered again from a tool name Claude would use");
  assert.equal(item.forSession, true);
  const kept = items.answers<"accept" | "decline">(rec1);
  kept.set("turn-1/patch-1", "accept");
  assert.equal(items.answers<string>(rec1).get("turn-1/patch-1"), "accept");
  db.close();
});

test("over HTTP: GET lists the items, POST answers one; bad answers are refused; a service with no SDK sessions says so", async (t) => {
  const o = office(t);
  await started(o);
  const asked = o.claude.latest().ask("Bash", { command: "npm test" });
  await until(() => o.items.list().length === 1, "the item");
  const { inbox } = tempOffice(t, { prefix: "permission-http" });
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, sdk: o.source, permissions: o.items }));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://localhost:${port}/api/permissions`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  const listed = (await (await fetch(base)).json()) as { id: string; state: string }[];
  assert.deepEqual(listed.map((i) => i.state), ["waiting"]);
  const id = listed[0]!.id;
  assert.equal((await post(`/${id}/answer`, { answer: "maybe" })).status, 400);
  assert.equal((await post(`/${id}/answer`, { answer: "allow-session" })).status, 400, "not offered for this request");
  assert.equal((await post("/perm-0000/answer", { answer: "allow" })).status, 404);
  const ok = await post(`/${id}/answer`, { answer: "deny", note: "Use the CI." });
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as { state: string }).state, "answered");
  assert.deepEqual(await asked.result, { behavior: "deny", message: "Use the CI." });
  assert.equal((await post(`/${id}/answer`, { answer: "allow" })).status, 409);

  const bare = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null }));
  t.after(() => new Promise<void>((resolve) => bare.server.close(() => resolve())));
  assert.equal((await fetch(`http://localhost:${bare.port}/api/permissions`)).status, 404);
});
