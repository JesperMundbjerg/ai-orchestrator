// A lead's seat (agent-talk D5, §3.5, build step 14): the tools of a lead the office runs are exactly the founder's lead
// rule, decided by plain code in a PreToolUse hook (src/shared/lead-seat.ts), never by the model. Its prompt is in parts
// (seats.ts): what every lead is told, the same bytes for every team, then the SDK's cache boundary, then the team's
// part. The host runs a lead record in that seat only on talk v2, and registers its policy again when it reattaches.
// Claude is the scripted stand-in (and the fake claude through a real keeper for the restart): no model.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { briefFlags, firstMate, standingLead } from "../src/server/briefs.ts";
import { openDatabase } from "../src/server/db.ts";
import { leadBrief, leadPrefixV2 } from "../src/server/leadrole.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { keeperRuntime, type Person, SdkSource, SeatUnsupportedError } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { DYNAMIC_BOUNDARY, leadPrompt } from "../src/server/seats.ts";
import { officeToolsFlags } from "../src/server/talkflags.ts";
import { LEAD_TOOLS, RESEARCH_AGENT, TINY_LINES, editsInside, leadHook, leadPolicy, teamCommands } from "../src/shared/lead-seat.ts";
import { OFFICE_TOOLS } from "../src/shared/office-tools.ts";
import { git } from "./helpers.ts";
import { alive, until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";
import { answering, scriptedClaude } from "./scripted-claude.ts";

/** A lead's checkout for the pure policy: a real folder, since an edit's path is checked with links followed. */
const CHECKOUT = realpathSync(mkdtempSync(join(tmpdir(), "lead-co-")));
mkdirSync(join(CHECKOUT, ".git"));
writeFileSync(join(CHECKOUT, ".git", "config"), "[core]\n");
writeFileSync(join(CHECKOUT, "a.ts"), "a\n");
symlinkSync(tmpdir(), join(CHECKOUT, "out"));
process.on("exit", () => rmSync(CHECKOUT, { recursive: true, force: true }));
const inside = join(CHECKOUT, "a.ts");
const allowed = (tool: string, input: Record<string, unknown>, extra?: string[]) => leadPolicy(tool, input, CHECKOUT, extra).allow;

test("a lead's subagent is only the read-only research agent, its own edit is tiny, and it writes no new file", () => {
  assert.equal(allowed("Agent", { subagent_type: "research", prompt: "find X" }), true);
  assert.equal(allowed("Agent", { subagent_type: "general-purpose", prompt: "write X" }), false);
  assert.equal(allowed("Task", { prompt: "no type" }), false);
  assert.deepEqual(RESEARCH_AGENT.tools, ["Read", "Grep", "Glob"], "the research agent has no tool that writes or runs");

  const few = Array.from({ length: TINY_LINES }, (_, i) => `line ${i}`).join("\n");
  assert.equal(allowed("Edit", { file_path: inside, old_string: few, new_string: few }), true, `${TINY_LINES} lines a side`);
  assert.equal(allowed("Edit", { file_path: inside, old_string: "a", new_string: `${few}\nmore` }), false);
  assert.equal(allowed("Edit", { file_path: inside, old_string: `${few}\nmore`, new_string: "" }), false, "a large deletion too");
  assert.equal(allowed("Edit", { file_path: inside, old_string: "a", new_string: "b", replace_all: true }), false);
  for (const tool of ["Write", "MultiEdit", "NotebookEdit"]) assert.equal(allowed(tool, { file_path: inside, content: "a" }), false, tool);
  assert.match((leadPolicy("Write", {}, CHECKOUT) as { reason: string }).reason, /Delegate it/, "the refusal says what to do instead");
  assert.equal(allowed("Read", { file_path: "/etc/hosts" }), true, "it reads anywhere: handoffs, other checkouts");
});

test("a lead edits only files in its own checkout, links followed, and never its git metadata, whose config names commands git runs", () => {
  const edit = (file_path: unknown) => allowed("Edit", { file_path, old_string: "a", new_string: "b" });
  assert.equal(edit(inside), true);
  assert.equal(edit("a.ts"), true, "a path relative to its checkout");
  assert.equal(edit(join(CHECKOUT, "src", "new.ts")), true, "inside, even before it exists");
  for (const out of ["/etc/hosts", join(CHECKOUT, "..", "x.ts"), "../x.ts", "~/.zshrc", join(CHECKOUT, ".git", "config"), ".git/config", join(CHECKOUT, "out", "x.ts"), join(CHECKOUT, "out", "new", "x.ts"), undefined]) {
    assert.equal(edit(out), false, String(out));
  }
  assert.match((leadPolicy("Edit", { file_path: "/etc/hosts", old_string: "a", new_string: "b" }, CHECKOUT) as { reason: string }).reason, /own checkout/);
  assert.equal(editsInside(CHECKOUT, join(CHECKOUT, "docs", "git.md")), true, "only a .git folder is metadata");
});

test("a lead's shell runs one listed command: git for landing, the checks and its team's own commands, never chained", () => {
  for (const ok of ["git status", "git merge --ff-only dev", "npm test", "npm run build", "git push origin dev", "npm run typecheck", "git  status"]) assert.equal(allowed("Bash", { command: ok }), true, ok);
  // Quotes are read as the shell reads them: an operator inside one is text, and git's refs and globs are arguments.
  for (const ok of [`git commit -m "Lead seats; part 2 | done & landed"`, "git commit -m 'it costs $5 (`not` run)'", "git diff HEAD~1", "git log @{u}..HEAD", "git add src/*.ts", `"git" status`]) {
    assert.equal(allowed("Bash", { command: ok }), true, ok);
  }
  const chained = ["git status && rm x", "npm test; curl x", "git log | sh", "echo $(id)", "git log `id`", "git diff > f", "git log --oneline\nrm -rf x", "npm test -- x\r\nrm x", "npm test & curl x",
    `git commit -m "$(rm x)"`, 'git commit -m "`id`"', "git log $HOME", "git log ${IFS}x", "git status (rm x)", "git status \\; rm x", "git log a\\ b", `git commit -m "open`, "FOO=1 git status"];
  for (const no of ["touch f", "rm -rf x", "npm testx", "gitx status", "bin/land dev", "/usr/bin/git status", "./git status", ...chained]) assert.equal(allowed("Bash", { command: no }), false, JSON.stringify(no));
  assert.equal(allowed("Bash", { command: "bin/land dev" }, ["bin/land"]), true, "a team's own command");
  assert.equal(allowed("Bash", { command: "bin/land dev; rm x" }, ["bin/land"]), false);

  assert.deepEqual(teamCommands({ checks: { changed: "npm run lint && npm test", full: "make check | tee log" }, land: { mode: "ff-only", publish: "git push origin main", setup: null } }),
    ["npm run lint", "git push origin main"], "a check split at &&, the office's own left out, a chained one dropped, land's publish kept");
  assert.deepEqual(teamCommands(null), []);
});

test("the office's tools run as called (their side effects are keyed on claude's tool_use id), and the hook decides only refusals", async () => {
  assert.deepEqual(leadPolicy("mcp__office__say", { thread: "t1", text: "hi" }, CHECKOUT), { allow: true }, "no input is rewritten");
  const hook = leadHook(CHECKOUT, ["bin/land"]);
  const ask = (tool_name: string, tool_input: Record<string, unknown>) =>
    hook({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/x", cwd: "/x" } as HookInput, "toolu_1", { signal: new AbortController().signal });
  assert.deepEqual(await ask("Bash", { command: "touch probe" }), {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "A lead runs only the checks and git for landing; delegate anything else." },
  });
  assert.deepEqual(await ask("Bash", { command: "bin/land dev" }), {}, "no decision: the seat's own rules (dontAsk, allowedTools) still decide");
  assert.deepEqual(await ask("mcp__office__say", { text: "hi" }), {});
  assert.equal(((await ask("Edit", { file_path: join(CHECKOUT, ".git", "config"), old_string: "a", new_string: "b" })) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision, "deny", "its checkout is the seat's");
});

test("what every lead is told is the same bytes for every team, before the cache boundary; the team's part follows it", async () => {
  assert.equal(DYNAMIC_BOUNDARY, (await import("@anthropic-ai/claude-agent-sdk")).SYSTEM_PROMPT_DYNAMIC_BOUNDARY, "the SDK's own marker");
  const prefix = leadPrefixV2();
  assert.ok(prefix?.startsWith("You lead: plan, split and hand every change"), "the founder's rule comes first");
  // As teams.ts composes a new lead's brief on talk v2.
  const briefs = {
    Orbit: `You run the project "Orbit", working in this worktree. ${firstMate(leadBrief("Orbit", false, { text: "Ship the orbit view.", path: "" }, [], 2), 2)} When the work is done, hand it to Docs for review (handoff).`,
    Atlas: `You run the project "Atlas", working in this worktree. ${firstMate(leadBrief("Atlas", false, { text: "", path: "" }, [], 2), 2)}`,
    Docs: `You lead the standing team "Docs" from the repository's main checkout. ${standingLead(leadBrief("Docs", true, { text: "Keep the docs true.", path: "" }, [], 2), 2)}`,
  };
  for (const [name, brief] of Object.entries(briefs)) {
    const parts = leadPrompt(brief);
    assert.equal(parts.length, 3, name);
    assert.equal(parts[0], prefix, `${name}: the shared prefix, byte for byte`);
    assert.equal(parts[1], DYNAMIC_BOUNDARY);
    assert.ok(parts[2]!.includes(`"${name}"`) && !parts[2]!.includes(prefix!.slice(0, 60)), `${name}: its own part after the boundary, the prefix said once`);
    const words = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");
    assert.equal(words(`${parts[0]} ${parts[2]}`).length, words(brief).length, `${name}: nothing of the brief is lost`);
  }
  assert.match(leadPrompt(briefs.Docs)[2]!, /## A standing team/, "a standing team's part is its team's, after the boundary");
  assert.deepEqual(leadPrompt("A brief the protocol changed under."), ["A brief the protocol changed under."], "no prefix found: whole, unshared");
  assert.deepEqual(leadPrompt(briefs.Atlas, null), [briefs.Atlas], "a protocol the office cannot read: whole");
});

/** A repository whose orchestrator.json declares checks and a land command, and an SDK host over the scripted claude. */
function office(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lead-seat-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  git(root, "init", "-q", "-b", "main", repo);
  writeFileSync(join(repo, "orchestrator.json"), JSON.stringify({ checks: { changed: "npm run lint && npm test" }, land: { publish: "git push origin main" } }));
  git(repo, "add", "orchestrator.json");
  git(repo, "commit", "-q", "-m", "init");
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  // The person allows rm and asks for edits to be accepted: neither widens a lead's seat; their deny narrows it.
  const rules = { defaultMode: "acceptEdits" as const, allow: ["Bash(rm:*)"], ask: [], deny: ["Bash(curl:*)"], notes: [] };
  const person = (): Person => ({ executable: "/nonexistent/claude", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules });
  const claude = scriptedClaude(answering());
  const sessions = new SdkSessions(db, join(root, "sessions"));
  const sdk = new SdkSource(sessions, {
    runtime: { person: async () => person(), connect: async () => ({ detach: () => {} }), query: claude.query },
    receiptMs: 2000,
    driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 },
    release: { releaseMs: 50, pollMs: 5 },
  });
  t.after(() => sdk.stop());
  return { repo, sessions, claude, sdk };
}

const BRIEF = `You run the project "Orbit". ${firstMate(leadBrief("Orbit", false, { text: "", path: "" }, [], 2), 2)}`;

test("a lead started in the office on talk v2 runs in its seat: its prompt parts, tools, research agent, dontAsk rules and policy hook", async (t) => {
  const o = office(t);
  const handle = o.sdk.open(o.repo, { seat: "lead" });
  // As a lead's start gives it: the brief on one line, beside the office's tools.
  await o.sdk.startAgent(handle, "lead-orbit", "claude", ["--model", "opus", ...briefFlags("claude", o.repo, BRIEF, 2)]);
  const options = o.claude.latest().options;
  const parts = options.systemPrompt as string[];
  assert.deepEqual([parts.length, parts[0], parts[1]], [3, leadPrefixV2(), DYNAMIC_BOUNDARY], "no coding preset: the shared prefix, with its own lines, then the boundary");
  assert.match(parts[2]!, /^You run the project "Orbit"\. You are the project's first mate/, "then the team's part");
  assert.deepEqual(options.tools, LEAD_TOOLS);
  assert.deepEqual(Object.keys(options.agents ?? {}), ["research"]);
  assert.equal(options.permissionMode, "dontAsk", "it is asked nothing: what is not allowed is refused");
  assert.deepEqual(options.settings, { permissions: { deny: ["Bash(curl:*)"] } }, "only the person's deny rules; their allow and mode never widen it");
  for (const rule of ["Read", "Grep", "Glob", "Agent", "Edit", "Bash(git status:*)", "Bash(npm test:*)", "Bash(npm run lint:*)", "Bash(git push origin main:*)", "mcp__office"]) {
    assert.ok(options.allowedTools?.includes(rule), rule);
  }
  for (const tool of OFFICE_TOOLS.filter((x) => x.roles.includes("lead"))) assert.ok(options.allowedTools?.includes(`mcp__office__${tool.name}`), tool.name);
  for (const rule of ["Bash", "Write", "Bash(rm:*)"]) assert.ok(!options.allowedTools?.includes(rule), `not ${rule}`);
  assert.deepEqual(options.mcpServers?.office?.type === "sdk" ? null : (options.mcpServers?.office as { args: string[] }).args, ["mcp", "--handle", handle]);

  const policy = options.hooks?.PreToolUse?.[0];
  assert.deepEqual([policy?.matcher, policy?.timeout, policy?.onFailure], [undefined, 30, "block"], "every tool, and a cut callback refuses the call");
  const ask = (command: string) => (policy!.hooks[0] as HookCallback)({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } } as HookInput, "toolu_1", { signal: new AbortController().signal });
  assert.equal(((await ask("touch probe")) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision, "deny");
  assert.deepEqual(await ask("npm run lint --fix"), {}, "the team's own check runs");
  const edit = (file_path: string) => (policy!.hooks[0] as HookCallback)({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path, old_string: "a", new_string: "b" } } as HookInput, "toolu_2", { signal: new AbortController().signal });
  assert.deepEqual(await edit(join(o.repo, "orchestrator.json")), {}, "an edit in the checkout it was started in");
  assert.equal(((await edit(join(dirname(o.repo), "elsewhere.ts"))) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision, "deny", "none outside it");
});

test("a lead in the office runs only on talk v2: started without the office's tools it is refused, and nothing runs", async (t) => {
  const o = office(t);
  const handle = o.sdk.open(o.repo, { seat: "lead" });
  await assert.rejects(o.sdk.startAgent(handle, "lead-orbit", "claude", ["--model", "opus", "--append-system-prompt", BRIEF]),
    (err: unknown) => err instanceof SeatUnsupportedError && err.code === "seat_unsupported" && /only on talk v2, with the office's tools/.test(err.message));
  assert.equal(o.sessions.get(handle.slice(4))!.state, "ended");
  assert.equal(o.claude.attachments.length, 0, "no claude was started");

  const crew = o.sdk.open(o.repo);
  await o.sdk.startAgent(crew, "Ada", "claude", ["--model", "opus", "--append-system-prompt", "Brief.", ...officeToolsFlags()]);
  const options = o.claude.latest().options;
  assert.deepEqual([options.systemPrompt, options.tools, options.agents, options.hooks?.PreToolUse?.length], [{ type: "preset", preset: "claude_code", append: "Brief." }, undefined, undefined, 1], "a crew member keeps the coding shape");
});

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null;
  } catch {
    return null;
  }
}

test("the office restarts: a lead's session is reattached with its policy registered again", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ls-")));
  const home = join(root, "h");
  const cwd = join(root, "w");
  mkdirSync(home);
  mkdirSync(cwd);
  const log = join(root, "claude.log");
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  const handles: string[] = [];
  t.after(() => {
    for (const h of handles) {
      const k = readKeeperRecord(sessions.folder(h.slice(4)));
      const harness = k?.harness;
      if (harness && alive(harness.pid) && harness.start === startOf(harness.pid)) process.kill(-harness.pgid, "SIGKILL");
      if (k && alive(k.pid) && k.start === startOf(k.pid)) process.kill(k.pid, "SIGKILL");
    }
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const person = async (): Promise<Person> => ({
    executable: FAKE_CLAUDE,
    env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: log },
    home,
    rules: { defaultMode: null, allow: [], ask: [], deny: [], notes: [] },
  });
  const office = () => new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
  const initializes = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { request?: string; hooks?: Record<string, number> }) : [])
    .filter((l) => l.request === "initialize");

  const first = office();
  const handle = first.open(cwd, { seat: "lead" });
  handles.push(handle);
  await first.startAgent(handle, "lead-orbit", "claude", ["--model", "claude-haiku-5-5", "--append-system-prompt", BRIEF, ...officeToolsFlags()]);
  assert.deepEqual(initializes().map((l) => l.hooks?.PreToolUse), [2], "its policy and the safe stop's gate");
  first.stop();

  const second = office();
  await second.start();
  assert.deepEqual(second.live().map((l) => l.paneId), [handle], "the same session");
  await until(() => initializes().length >= 2, "the new office to initialize again");
  assert.deepEqual(new Set(initializes().map((l) => l.hooks?.PreToolUse)), new Set([2]), "each initialize of the new office registers the policy with it, which answers it");
  await second.closePane(handle);
});
