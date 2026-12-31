// What a session was given at its start (src/server/agentgiven.ts): the rules it got, as the office wrote them down or as
// claude recorded them, against the project's shared branch; what a restart would read; and the panel's details. Real git
// repositories in temporary folders, claude the scripted stand-in, transcripts written here: no process, no model.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type GivenSession, Given, recordedStart, SharedRules, withoutSecrets } from "../src/server/agentgiven.ts";
import { AgentSources } from "../src/server/agent-sources.ts";
import { createInboxServer } from "../src/server/http.ts";
import { PermissionItems } from "../src/server/sdk/permission-items.ts";
import { projectInstructionsText } from "../src/server/sdk/project-instructions.ts";
import { type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { gitAsync } from "../src/server/worktrees.ts";
import { World } from "../src/server/world.ts";
import { restartReads, rulesMark, rulesText } from "../src/shared/agentgiven.ts";
import { fakeHerdr, listenMade, tempOffice } from "./helpers.ts";
import { answering, scriptedClaude } from "./scripted-claude.ts";

const SID = "6f1c2b9e-0d3a-4c51-9a7e-2b8f4d0e1a33";
const START = "2026-12-20T10:00:00.000Z";
const BEFORE = "2026-12-01T10:00:00.000Z";
const AFTER = "2026-12-20T10:00:05.000Z";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/** A project whose shared branch is `dev`, as orchestrator.json names it, with the rules' versions in order. */
function project(t: TestContext, versions: string[] = ["one\n", "two\n", "three\n"]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ag-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "dev");
  writeFileSync(join(repo, "orchestrator.json"), JSON.stringify({ project: "repo", integrationBranch: "dev" }));
  git(repo, "add", ".");
  const commit = (text: string) => {
    writeFileSync(join(repo, "AGENTS.md"), text);
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "rules");
  };
  versions.forEach(commit);
  return { root, repo, commit };
}

const prompt = (rules: string | null, extra = "You are on the search team.") => [
  "You are an agent.", "__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__", [extra, ...(rules === null ? [] : [projectInstructionsText({ path: "/x/AGENTS.md", content: rules })])].join("\n\n"),
];
const at = (timestamp: string, entry: object) => ({ timestamp, isSidechain: false, gitBranch: "feature", ...entry });
const snapshot = (timestamp: string, rules: string | null, more: object = {}) => at(timestamp, { type: "attachment", attachment: { type: "prompt_snapshot", systemPrompt: prompt(rules), ...more } });

function transcript(root: string, cwd: string, entries: object[]): string {
  const folder = join(root, ".claude", "projects", encodeClaudeProjectDir(cwd));
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${SID}.jsonl`);
  appendFileSync(path, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
  return path;
}

/** One session from before the office kept anything, known by claude's transcript alone. */
function old(root: string, cwd: string, extra: { harness?: "claude" | "pi"; shared?: SharedRules; waitMs?: number; changed?: () => void } = {}) {
  const folder = join(root, "session");
  mkdirSync(folder, { recursive: true });
  const session: GivenSession = { record: { id: "0123456789abcdef", harness: extra.harness ?? "claude", cwd, sessionId: SID, createdAt: START }, home: root, folder };
  const given = new Given({ session: (handle) => (handle === "sdk:x" ? session : null), waitMs: extra.waitMs ?? 30_000, shared: extra.shared, changed: extra.changed });
  return { given, folder, agent: { id: "a-1", paneId: "sdk:x", cwd } };
}

test("a session on an earlier version is marked, with how far behind it is; one on the current version is not", async (t) => {
  const { root, repo } = project(t);
  transcript(root, repo, [snapshot(AFTER, "one\n")]);
  const o = old(root, repo);
  const [mark] = await o.given.marks([o.agent]);
  assert.deepEqual([mark?.agentId, mark?.state, mark?.behind, mark?.branch, mark?.restart], ["a-1", "older", 2, "dev", "current"]);
  assert.match(rulesMark(mark!).title, /2 versions behind dev.*a restart reads them/);

  const b = project(t);
  transcript(b.root, b.repo, [snapshot(AFTER, "three\n")]);
  const current = old(b.root, b.repo);
  assert.deepEqual(await current.given.marks([current.agent]), []);
  assert.equal((await current.given.detail(current.agent)).rules.state, "current");
});

test("the current rules are the shared branch's as last fetched, not the main checkout's nor the folder's", async (t) => {
  const { root, repo, commit } = project(t, ["one\n"]);
  // origin/dev is ahead of the checkout, as after a fetch.
  commit("fetched\n");
  git(repo, "update-ref", "refs/remotes/origin/dev", "HEAD");
  git(repo, "reset", "-q", "--hard", "HEAD~1");
  transcript(root, repo, [snapshot(AFTER, "one\n")]);
  const o = old(root, repo);
  const [mark] = await o.given.marks([o.agent]);
  assert.equal(mark?.behind, 1);
  assert.equal(mark?.restart, "same", "its folder has the old file too");
  assert.match(restartReads(mark!.restart), /does not help/);
});

test("a folder on yet another version is said not to help either, and rules the branch never had are not called old", async (t) => {
  const { root, repo } = project(t);
  const tree = join(root, "tree");
  git(repo, "worktree", "add", "-q", "-b", "feature", tree, "HEAD~1");
  transcript(root, tree, [snapshot(AFTER, "my own\n")]);
  const o = old(root, tree);
  const [mark] = await o.given.marks([o.agent]);
  assert.deepEqual([mark?.state, mark?.behind, mark?.writtenAt, mark?.restart], ["other", null, null, "other"]);
  assert.equal(rulesMark(mark!).label, "other rules");
});

test("a conversation resumed at this start is judged by this start, never by an older one in the same transcript", async (t) => {
  const { root, repo } = project(t);
  const path = transcript(root, repo, [at(BEFORE, { type: "user", message: { content: "long ago" } }), snapshot(BEFORE, "one\n")]);
  const o = old(root, repo);
  assert.deepEqual(await o.given.marks([o.agent]), [], "nothing of this start yet: unknown, no mark");
  const unknown = (await o.given.detail(o.agent)).rules;
  assert.equal(unknown.state, "unknown");
  assert.match(rulesText(unknown), /^Not known/);

  appendFileSync(path, `${JSON.stringify(snapshot(AFTER, "two\n"))}\n${JSON.stringify(at(AFTER, { type: "user", message: { content: "go on" } }))}\n`);
  assert.equal((await o.given.marks([o.agent]))[0]?.behind, 1);
  const detail = await o.given.detail(o.agent);
  assert.equal(detail.rules.text, "two\n");
  assert.equal(detail.first, null, "the message after a resume is not the conversation's first");
});

test("a Pi session from before the office kept its start is unknown, and an agent in a terminal says why", async (t) => {
  const { root, repo } = project(t);
  const o = old(root, repo, { harness: "pi" });
  assert.deepEqual(await o.given.marks([o.agent]), []);
  assert.equal((await o.given.detail(o.agent)).rules.state, "unknown");
  const terminal = await o.given.detail({ id: "a-2", paneId: "p-1", cwd: repo });
  assert.equal(terminal.inOffice, false);
  assert.match(terminal.rules.why ?? "", /does not run its session/);
});

test("a look asks git nothing while the shared branch has not moved, and sees it when it does", async (t) => {
  const { root, repo, commit } = project(t);
  transcript(root, repo, [snapshot(AFTER, "three\n")]);
  let asked = 0;
  const o = old(root, repo, { shared: new SharedRules((...args) => (asked++, gitAsync(...args))) });
  assert.deepEqual(await o.given.marks([o.agent]), []);
  const first = asked;
  assert.ok(first > 0);
  for (let i = 0; i < 5; i++) await o.given.marks([o.agent, o.agent]);
  assert.equal(asked, first, "nothing changed, nothing asked");
  commit("four\n");
  assert.equal((await o.given.marks([o.agent]))[0]?.behind, 1);
});

test("a look that must wait answers at once with what it knows, and tells the office when the rest is there", async (t) => {
  const { root, repo } = project(t);
  transcript(root, repo, [snapshot(AFTER, "one\n")]);
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const told = new Promise<void>((resolve) => {
    const o = old(root, repo, { waitMs: 5, changed: resolve, shared: new SharedRules(async (...args) => (await gate, gitAsync(...args))) });
    void o.given.marks([o.agent]).then((marks) => { assert.deepEqual(marks, []); open(); });
  });
  await told;
});

test("the details are what claude recorded: names, sizes, the start text and first message, no account or environment record, no keys", async (t) => {
  const { root, repo } = project(t);
  transcript(root, repo, [
    { type: "session-owner", accountUuid: "acc-1" },
    at(AFTER, { type: "user", message: { content: "Do it. API_KEY=abcdef123456" } }),
    at(AFTER, { type: "attachment", attachment: { type: "environment", snapshot: { shell: "zsh-secret" } } }),
    at(AFTER, { type: "attachment", attachment: { type: "session_context", context: { userEmail: "someone@example.com" } } }),
    at(AFTER, { type: "attachment", attachment: { type: "deferred_tools_delta", addedNames: ["Monitor"] } }),
    at(AFTER, { type: "attachment", attachment: { type: "agent_listing_delta", addedTypes: ["Explore"], addedLines: ["- Explore: reads"] } }),
    at(AFTER, { type: "attachment", attachment: { type: "skill_listing", names: ["project:release", "run"], content: "x".repeat(400) } }),
    snapshot(AFTER, "one\n"),
    at(AFTER, { type: "assistant", message: { content: [] } }),
    snapshot(AFTER, "one\n", { tools: [{ name: "Bash", description: "runs" }] }),
  ]);
  const o = old(root, repo);
  const d = await o.given.detail(o.agent);
  assert.deepEqual([d.skills?.names.map((n) => n.name), d.skills?.chars], [["project:release", "run"], 400]);
  assert.deepEqual(d.helpers?.names, [{ name: "Explore", chars: 16 }]);
  assert.deepEqual(d.tools?.names.map((n) => n.name), ["Bash"]);
  assert.deepEqual(d.toolsLater, ["Monitor"]);
  assert.equal(d.branchThen, "feature");
  assert.equal(d.rules.file, "AGENTS.md");
  assert.equal(d.start?.from, "claude");
  assert.match(d.start!.text, /^You are an agent\.\n\nYou are on the search team\./);
  assert.equal(d.first, "Do it. API_KEY=[hidden]");
  assert.doesNotMatch(JSON.stringify(d), /acc-1|someone@example|zsh-secret|DYNAMIC_BOUNDARY|6f1c2b9e/);
});

test("keys and sign-in data in a text are hidden; ordinary words are not", () => {
  assert.equal(withoutSecrets(`use sk-ant-${"a1".repeat(12)} and Bearer ${"b2".repeat(12)}`), "use [hidden] and Bearer [hidden]");
  const plain = "Never share credentials. A token is a small piece of text; keep the key: short.";
  assert.equal(withoutSecrets(plain), plain);
});

test("lines far larger than one read, and one still being written, do not lose the start", async (t) => {
  const { root, repo } = project(t);
  const path = transcript(root, repo, [at(BEFORE, { type: "user", message: { content: "y".repeat(3_000_000) } }), snapshot(AFTER, "two\n")]);
  appendFileSync(path, '{"timestamp":"2026-12-20T10:00:09.000Z","type":"us');
  const r = await recordedStart(path, START);
  assert.ok(r.start?.includes("two\n"));
  assert.equal(r.resumed, true);
  assert.deepEqual((await recordedStart(path, START, r.from, r.resumed)).start, r.start, "and it is found again from where it was");
});

test("the office writes down what it hands a session as it starts, privately, and keeps to it when the file changes", async (t) => {
  const { root, repo, commit } = project(t, ["one\n"]);
  const { db, inbox } = tempOffice(t, { prefix: "agentgiven" });
  const nobody: Person = { executable: "/nonexistent/claude", env: { HOME: root, PATH: "/usr/bin:/bin", SOME_TOKEN: "s3cr3t-value" }, home: root, rules: { defaultMode: null, allow: [], ask: [], deny: [], notes: [] } };
  const sessions = new SdkSessions(db, join(root, "sessions"));
  const sdk = new SdkSource(sessions, { runtime: { person: async () => nobody, connect: async () => ({ detach: () => {} }), query: scriptedClaude(answering()).query } });
  t.after(() => sdk.stop());
  const handle = sdk.open(repo);
  await sdk.startAgent(handle, "Ada", "claude", ["--append-system-prompt", "You are on the search team."]);
  const file = join(sessions.folder(handle.slice(4)), "given.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(file, "utf8"), /s3cr3t/);

  const agent = { id: "a-1", paneId: handle, cwd: repo };
  const marks = async () => { for (;;) { const d = await sdk.given.detail(agent); if (d.rules.branch) return sdk.given.marks([agent]); } };
  assert.deepEqual(await marks(), []);
  commit("two\n");
  await sdk.given.detail(agent);
  assert.equal((await marks())[0]?.behind, 1);
  const d = await sdk.given.detail(agent);
  assert.deepEqual([d.rules.text, d.start, d.tools, d.branchThen], ["one\n", { text: "You are on the search team.", from: "office" }, null, "dev"]);

  // Over HTTP: the marks for any page of the office, the details only for the office's own page.
  const world = new World(db, new AgentSources(fakeHerdr().source, sdk), () => inbox.state());
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world, sdk, permissions: new PermissionItems(db, { agentOf: () => null }) }));
  t.after(() => server.close());
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/agent-given${path}`, { headers });
    return { status: res.status, body: await res.json() as any };
  };
  const [ada] = world.state().agents;
  const list = await get("");
  assert.deepEqual(list.body.map((m: { agentId: string; state: string }) => [m.agentId, m.state]), [[ada!.id, "older"]]);
  assert.equal((await get(`/${ada!.id}`)).status, 403);
  const page = await get(`/${ada!.id}`, { "sec-fetch-site": "same-origin" });
  assert.equal(page.body.rules.text, "one\n");
  assert.doesNotMatch(JSON.stringify([list.body, page.body]), new RegExp(sessions.get(handle.slice(4))!.sessionId!), "never the raw session id");
  assert.equal((await get("/nobody", { "sec-fetch-site": "same-origin" })).status, 404);
});
