// What a Claude SDK session is opened with: the person's own `claude`, an allowlisted environment with no credential,
// the person's permission rules and nothing else of their settings, the project's instructions, and a lead seat that asks
// for nothing and fails closed.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { claudeEnv, claudeFromLoginShell, findClaude, CLAUDE_SESSION_ENV } from "../src/server/sdk/claude-env.ts";
import { originOf, userMessage } from "../src/server/sdk/claude-input.ts";
import { type ClaudeSessionSpec, claudeOptions, compactSettings, POLICY_HOOK_TIMEOUT_SECONDS } from "../src/server/sdk/claude-options.ts";
import { leadRules, personRules, settingsFiles } from "../src/server/sdk/claude-permissions.ts";
import { projectInstructions, projectInstructionsText } from "../src/server/sdk/project-instructions.ts";

function temp(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "claude-opts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

const callbacks = { canUseTool: async () => ({ behavior: "allow" as const }), gate: (async () => ({})) as HookCallback };

function spec(over: Partial<ClaudeSessionSpec> = {}): ClaudeSessionSpec {
  return {
    shape: { seat: "crew", systemPrompt: { preset: "claude_code", append: "Crew part." } },
    cwd: "/w",
    executable: "/opt/homebrew/bin/claude",
    env: {},
    rules: { defaultMode: null, allow: [], ask: [], deny: [], notes: [] },
    instructions: null,
    session: { id: "s-1" },
    ...over,
  };
}

test("the person's permissions are read from their files and nothing else: lists add up, the nearest mode wins, bypass is refused", (t) => {
  const dir = temp(t);
  const home = join(dir, "home");
  const cwd = join(dir, "work");
  const [user, project, local] = settingsFiles(home, cwd);
  write(user!, JSON.stringify({ permissions: { defaultMode: "auto", allow: ["Bash(npm test)", "Read"] }, env: { ANTHROPIC_API_KEY: "sk-secret-1" }, hooks: { Stop: [{ hooks: [{ type: "command", command: "herdr report" }] }] } }));
  write(project!, JSON.stringify({ permissions: { allow: ["Read", "Bash(git status)"], deny: ["Bash(rm -rf *)"], defaultMode: "bypassPermissions" }, mcpServers: { x: { command: "evil" } } }));
  write(local!, JSON.stringify({ permissions: { ask: ["Bash(git push:*)"], deny: [7, ""] } }));
  const rules = personRules(settingsFiles(home, cwd));
  assert.deepEqual(rules.allow, ["Bash(npm test)", "Read", "Bash(git status)"]);
  assert.deepEqual(rules.deny, ["Bash(rm -rf *)"]);
  assert.deepEqual(rules.ask, ["Bash(git push:*)"]);
  assert.equal(rules.defaultMode, "auto", "the project's bypass is refused, so the person's own mode applies");
  assert.match(rules.notes.join("\n"), /defaultMode "bypassPermissions" refused/);
  const options = claudeOptions(spec({ cwd, rules }), callbacks);
  const text = JSON.stringify(options);
  for (const absent of ["sk-secret-1", "ANTHROPIC_API_KEY", "herdr report", "evil", "bypassPermissions"]) assert.ok(!text.includes(absent), absent);
  assert.equal(options.permissionMode, "auto");
  assert.equal(options.allowDangerouslySkipPermissions, undefined);
});

test("a settings file that is not JSON is skipped and noted; missing files are nothing", (t) => {
  const dir = temp(t);
  write(join(dir, "home", ".claude", "settings.json"), "{ not json");
  const rules = personRules(settingsFiles(join(dir, "home"), join(dir, "nowhere")));
  assert.deepEqual([rules.defaultMode, rules.allow, rules.ask, rules.deny], [null, [], [], []]);
  assert.match(rules.notes[0] ?? "", /not JSON/);
});

test("a lead seat asks for nothing: dontAsk with its own allowed tools, only the person's deny rules, and its policy fails closed", () => {
  const policy: HookCallback = async () => ({});
  const person = { defaultMode: "auto" as const, allow: ["Bash(*)"], ask: ["Edit"], deny: ["Bash(git push:*)"], notes: [] };
  const options = claudeOptions(
    spec({
      shape: { seat: "lead", systemPrompt: { parts: ["Lead prompt.", "__BOUNDARY__", "Team part."] }, tools: ["Read", "Task"], allowedTools: ["Read", "Task"], policy },
      rules: leadRules(person),
      mcpServers: { office: { type: "stdio", command: "inbox", args: ["mcp"] } },
      instructions: { path: "/w/AGENTS.md", content: "Be careful." },
    }),
    callbacks,
  );
  assert.equal(options.permissionMode, "dontAsk");
  assert.deepEqual(options.allowedTools, ["Read", "Task", "mcp__office"]);
  assert.deepEqual(options.settings, { ...compactSettings(), permissions: { deny: ["Bash(git push:*)"] } });
  assert.equal(options.settingsDelivery, "argv", "rules and the compaction window only, on the command line as the live proof ran them");
  assert.deepEqual(options.tools, ["Read", "Task"]);
  const [first, second] = options.hooks?.PreToolUse ?? [];
  assert.deepEqual(first, { hooks: [policy], timeout: POLICY_HOOK_TIMEOUT_SECONDS, onFailure: "block" });
  assert.equal(first?.matcher, undefined, "every call, no matcher");
  assert.equal(second?.hooks[0], callbacks.gate);
  assert.deepEqual(options.systemPrompt, ["Lead prompt.", "__BOUNDARY__", "Team part.", projectInstructionsText({ path: "/w/AGENTS.md", content: "Be careful." })]);
});

test("crew get the office's tool servers allowed, resume by id when asked, and the project's instructions after their own prompt", () => {
  const options = claudeOptions(
    spec({ session: { resume: "s-0" }, mcpServers: { office: { type: "stdio", command: "inbox", args: ["mcp"] } }, instructions: { path: "/w/AGENTS.md", content: "Rules." }, model: "claude-haiku-5-5", effort: "low" }),
    callbacks,
  );
  assert.deepEqual(options.allowedTools, ["mcp__office"]);
  assert.equal(options.resume, "s-0");
  assert.equal(options.sessionId, undefined);
  assert.deepEqual([options.model, options.effort], ["claude-haiku-5-5", "low"]);
  assert.deepEqual(options.systemPrompt, { type: "preset", preset: "claude_code", append: `Crew part.\n\n${projectInstructionsText({ path: "/w/AGENTS.md", content: "Rules." })}`, snapshot: false }, "the prompt passed now, not the one claude recorded first");
  assert.equal(options.permissionMode, undefined, "no mode of the person's: claude's own default");
});

test("no seat is offered claude's questionnaire: not crew, not a lead, not one whose shape disallows something else too", () => {
  const lead = { seat: "lead" as const, systemPrompt: { parts: ["Lead prompt."] }, tools: ["Read"], allowedTools: ["Read"] };
  assert.deepEqual(claudeOptions(spec(), callbacks).disallowedTools, ["AskUserQuestion"]);
  assert.deepEqual(claudeOptions(spec({ shape: lead }), callbacks).disallowedTools, ["AskUserQuestion"]);
  assert.deepEqual(claudeOptions(spec({ session: { resume: "s-0" } }), callbacks).disallowedTools, ["AskUserQuestion"], "a resumed one neither");
  const shape = { ...spec().shape, disallowedTools: ["WebSearch", "AskUserQuestion"] };
  assert.deepEqual(claudeOptions(spec({ shape }), callbacks).disallowedTools, ["AskUserQuestion", "WebSearch"]);
});

test("claude's own skills are off for a seat that may use only its project's, and stay for any other", () => {
  const lead = { seat: "lead" as const, systemPrompt: { parts: ["Lead prompt."] }, projectSkillsOnly: true };
  const own = (options: ReturnType<typeof claudeOptions>) => (options.settings as { disableBundledSkills?: boolean }).disableBundledSkills;
  assert.equal(own(claudeOptions(spec({ shape: lead }), callbacks)), true);
  assert.equal(own(claudeOptions(spec({ shape: lead, session: { resume: "s-0" } }), callbacks)), true, "a resumed one too");
  assert.equal(own(claudeOptions(spec(), callbacks)), undefined);
});

test("a resumed conversation is sent its prompt as composed now; a new one lets claude record it", () => {
  // Claude records a conversation's prompt on its first request and, unless told not to, sends that record on every
  // resume, so a session revived or moved into the office with a new seat or brief would run on its first one.
  const lead = { seat: "lead" as const, systemPrompt: { parts: ["Lead prompt.", "__BOUNDARY__", "Team part."] } };
  assert.deepEqual(claudeOptions(spec({ shape: lead, session: { resume: "s-0" } }), callbacks).systemPrompt,
    { type: "custom", prompt: ["Lead prompt.", "__BOUNDARY__", "Team part."], snapshot: false });
  assert.deepEqual(claudeOptions(spec({ shape: lead }), callbacks).systemPrompt, ["Lead prompt.", "__BOUNDARY__", "Team part."]);
  const crew = claudeOptions(spec(), callbacks).systemPrompt;
  assert.deepEqual(crew, { type: "preset", preset: "claude_code", append: "Crew part." }, "a new conversation: claude's default, recorded");
});

test("project instructions: AGENTS.md before CLAUDE.md, from the root only, without a byte-order mark", (t) => {
  const dir = temp(t);
  assert.equal(projectInstructions(dir), null);
  write(join(dir, "CLAUDE.md"), "claude rules");
  assert.deepEqual(projectInstructions(dir), { path: join(dir, "CLAUDE.md"), content: "claude rules" });
  write(join(dir, "AGENTS.md"), "﻿agent rules");
  assert.deepEqual(projectInstructions(dir), { path: join(dir, "AGENTS.md"), content: "agent rules" });
  assert.match(projectInstructionsText({ path: "/w/AGENTS.md", content: "x" }), /^Project-specific instructions and guidelines:\n\n<project_instructions path="\/w\/AGENTS.md">\nx\n<\/project_instructions>$/);
});

test("a session's environment is an allowlist: no credential, nothing of the office or herdr, plus claude's own switches", () => {
  const env = claudeEnv(
    {
      HOME: "/Users/p",
      PATH: "/usr/bin:/bin",
      LANG: "en_US.UTF-8",
      ANTHROPIC_API_KEY: "sk-1",
      CLAUDE_CODE_OAUTH_TOKEN: "t",
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "parent",
      HERDR_PANE_ID: "w1:p1",
      INBOX_PORT: "4870",
      AWS_SECRET_ACCESS_KEY: "a",
      NODE_OPTIONS: "--inspect",
    },
    { PORT: "5174" },
  );
  assert.deepEqual(env, { HOME: "/Users/p", PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", PORT: "5174", ...CLAUDE_SESSION_ENV });
  for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "HERDR_PANE_ID", "INBOX_TOKEN", "AWS_PROFILE", "BAD-NAME"]) {
    assert.throws(() => claudeEnv({}, { [name]: "x" }), /never carries/, name);
  }
});

test("the person's claude: a known home before PATH, only an executable file, none is null", (t) => {
  const dir = temp(t);
  const home = join(dir, "home-bin");
  const onPath = join(dir, "path-bin");
  mkdirSync(home);
  mkdirSync(onPath);
  write(join(onPath, "claude"), "#!/bin/sh\n");
  chmodSync(join(onPath, "claude"), 0o755);
  const env = { PATH: `/nonexistent:${onPath}` };
  assert.equal(findClaude(env, [home]), join(onPath, "claude"));
  write(join(home, "claude"), "#!/bin/sh\n");
  assert.equal(findClaude(env, [home]), join(onPath, "claude"), "not executable: skipped");
  chmodSync(join(home, "claude"), 0o755);
  assert.equal(findClaude(env, [home]), join(home, "claude"));
  assert.equal(findClaude({ PATH: "/nonexistent" }, [join(dir, "none")]), null);
});

test("the login shell finds an install the known homes and PATH do not; a non-path answer is nothing", async (t) => {
  const dir = temp(t);
  const claude = join(dir, "claude");
  write(claude, "#!/bin/sh\n");
  chmodSync(claude, 0o755);
  const shell = join(dir, "shell");
  write(shell, `#!/bin/sh\necho "welcome"\necho "${claude}"\n`);
  chmodSync(shell, 0o755);
  assert.equal(await claudeFromLoginShell({ SHELL: shell, PATH: "/usr/bin:/bin" }), claude);
  const liar = join(dir, "liar");
  write(liar, "#!/bin/sh\necho 'claude: aliased to something'\n");
  chmodSync(liar, 0o755);
  assert.equal(await claudeFromLoginShell({ SHELL: liar, PATH: "/usr/bin:/bin" }), null);
  const failing = join(dir, "failing");
  write(failing, "#!/bin/sh\nexit 1\n");
  chmodSync(failing, 0o755);
  assert.equal(await claudeFromLoginShell({ SHELL: failing, PATH: "/usr/bin:/bin" }), null);
});

test("a user message carries the office's uuid, its origin and priority, and only images claude reads", () => {
  const uuid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" as const;
  const m = userMessage({
    uuid,
    text: "look",
    said: { by: "agent", agentId: "a-1" },
    images: [
      { mimeType: "image/png", data: "iVBOR" },
      { mimeType: "image/svg+xml", data: "PHN2Zz4=" },
    ],
  });
  assert.equal(m.uuid, uuid);
  assert.equal(m.priority, "later");
  assert.deepEqual(m.message.content, [
    { type: "text", text: "look" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } },
  ]);
  assert.equal("shouldQuery" in m, false);
  assert.deepEqual(originOf({ by: "founder" }), { kind: "human" });
  assert.deepEqual(originOf({ by: "office", about: "x" }), { kind: "channel", server: "office" });
  assert.deepEqual(originOf({ by: "agent", agentId: "a-1" }), { kind: "peer", from: "office:a-1", fromMode: "prompting" });
});

test("every session, crew or lead, new or resumed, is started with the founder's compaction windows; off leaves claude's own", () => {
  const lead = { seat: "lead" as const, systemPrompt: { parts: ["Lead prompt."] } };
  for (const over of [{}, { session: { resume: "s-0" } }, { shape: lead }, { shape: lead, session: { resume: "s-0" } }, { model: "claude-haiku-5-5" }]) {
    const settings = claudeOptions(spec(over), callbacks).settings;
    assert.ok(settings && typeof settings === "object");
    assert.equal(settings.autoCompactWindow, 300_000);
    assert.deepEqual(settings.modelSettings, { "claude-opus-5-6": { autoCompactWindow: 400_000 } });
  }
  assert.deepEqual(compactSettings(null), {});
});
