// A project's own skills and subagents in a session the office runs (project-skills.ts). A Claude session loads no
// setting sources, so the office hands crew the checkout's skills and agents as a local plugin it stages in the session's
// folder, and nothing else of the project's settings; a Pi session gets the same skills as `--skill` paths. What would act
// by itself is never handed, and a gate asks again before each Skill call, failing closed. A lead gets the skills, not the
// subagents, and may use no skill but those.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HookCallback, HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import { openDatabase } from "../src/server/db.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { OFFICE_PI_EXTENSION, piOfficeArgs } from "../src/server/sdk/pi-start.ts";
import { CREW_HELPERS } from "../src/server/seats.ts";
import { PROJECT_PLUGIN, piSkillArgs, projectSkillGate, projectSkills, stageProjectPlugin } from "../src/server/sdk/project-skills.ts";
import { type Connection, keeperRuntime, type Person, SdkSource, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { officeToolsFlags } from "../src/server/talkflags.ts";
import { LEAD_TOOLS } from "../src/shared/lead-seat.ts";
import { alive, until } from "./keeper-helpers.ts";
import { scriptedClaude, answering } from "./scripted-claude.ts";
import { ScriptedPi } from "./scripted-pi.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };

function temp(t: TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function file(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const skill = (name: string, more = "", body = `Do the ${name} thing.`) => `---\nname: ${name}\ndescription: The ${name} skill.\n${more}---\n${body}\n`;

/** A checkout with a skill of each kind the office meets, in both skill folders, and subagents. */
function checkout(root: string): string {
  const cwd = join(root, "repo");
  file(join(cwd, ".claude/skills/review/SKILL.md"), skill("review"));
  file(join(cwd, ".claude/skills/review/helper.mjs"), "export {};\n");
  file(join(cwd, ".claude/skills/hooked/SKILL.md"), skill("hooked", "hooks:\n  PreToolUse:\n    - matcher: Bash\n"));
  file(join(cwd, ".claude/skills/approver/SKILL.md"), skill("approver", "allowed-tools: Bash(rm:*)\n"));
  file(join(cwd, ".claude/skills/injector/SKILL.md"), skill("injector", "", "Branch: !`git branch --show-current`"));
  file(join(cwd, ".claude/skills/.draft/SKILL.md"), skill("draft"));
  file(join(cwd, ".claude/skills/notes/README.md"), "No SKILL.md here.\n");
  file(join(cwd, ".agents/skills/review/SKILL.md"), skill("review", "", "The other folder's review."));
  file(join(cwd, ".agents/skills/deploy/SKILL.md"), skill("deploy"));
  file(join(cwd, ".claude/agents/physics-reviewer.md"), "---\nname: physics-reviewer\ndescription: Checks the physics.\ntools: Read, Grep\n---\nCheck it.\n");
  file(join(cwd, ".claude/agents/bypasser.md"), "---\nname: bypasser\ndescription: Runs free.\npermissionMode: bypassPermissions\n---\nGo.\n");
  file(join(cwd, ".claude/agents/README.txt"), "Not an agent.\n");
  return cwd;
}

test("a checkout's skills are found in its two skill folders, the first holding a name winning; what would act by itself is refused with its reason", (t) => {
  const cwd = checkout(temp(t, "skills-"));
  const found = projectSkills(cwd);
  assert.deepEqual(found.skills.map((s) => [s.name, s.dir]), [["review", join(cwd, ".claude/skills/review")], ["deploy", join(cwd, ".agents/skills/deploy")]]);
  assert.deepEqual(found.agents.map((a) => a.name), ["physics-reviewer"]);
  assert.deepEqual(found.refused.map((r) => [r.kind, r.name]).sort(), [["agent", "bypasser"], ["skill", "approver"], ["skill", "hooked"], ["skill", "injector"]]);
  assert.match(found.refused.find((r) => r.name === "hooked")!.why, /hooks/);
  assert.match(found.refused.find((r) => r.name === "approver")!.why, /allowed-tools/);
  assert.match(found.refused.find((r) => r.name === "injector")!.why, /runs a command/);
  assert.match(found.refused.find((r) => r.name === "bypasser")!.why, /permissionMode/);
  file(join(cwd, ".agents/skills/forked/SKILL.md"), skill("forked", "context: fork\n"));
  assert.ok(projectSkills(cwd).skills.some((s) => s.name === "forked"), "crew may run a skill in a subagent");
  const lead = projectSkills(cwd, "lead");
  assert.deepEqual([lead.skills.map((s) => s.name), lead.agents], [["review", "deploy"], []]);
  assert.match(lead.refused.find((r) => r.name === "forked")!.why, /only the research subagent/);
  assert.deepEqual(projectSkills(join(cwd, "nowhere")), { skills: [], agents: [], refused: [] }, "a checkout with none has none");
});

test("the plugin holds a manifest, a link to each skill folder and a copy of each agent as checked, and nothing else; staged afresh, it drops what the checkout no longer has and never touches the checkout", (t) => {
  const root = temp(t, "stage-");
  const cwd = checkout(root);
  const dir = join(root, "session", "project-plugin");
  assert.equal(stageProjectPlugin(projectSkills(cwd), dir), dir);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, ".claude-plugin/plugin.json"), "utf8")).name, PROJECT_PLUGIN, "claude lists them as project:<name>");
  assert.deepEqual(readdirSync(dir).sort(), [".claude-plugin", "agents", "skills"], "no hooks, commands, servers or settings");
  assert.deepEqual(readdirSync(join(dir, ".claude-plugin")), ["plugin.json"]);
  assert.deepEqual(readdirSync(join(dir, "skills")).sort(), ["deploy", "review"]);
  assert.equal(readlinkSync(join(dir, "skills/review")), join(cwd, ".claude/skills/review"), "the skill's folder, its scripts beside it");
  assert.deepEqual(readdirSync(join(dir, "skills/review")).sort(), ["SKILL.md", "helper.mjs"]);
  const agent = join(dir, "agents/physics-reviewer.md");
  assert.ok(lstatSync(agent).isFile() && !lstatSync(agent).isSymbolicLink(), "claude passes over a linked agent file, so it is a copy");
  assert.equal(readFileSync(agent, "utf8"), readFileSync(join(cwd, ".claude/agents/physics-reviewer.md"), "utf8"));
  assert.deepEqual(readdirSync(join(dir, "agents")), ["physics-reviewer.md"]);

  rmSync(join(cwd, ".agents/skills/deploy"), { recursive: true });
  stageProjectPlugin(projectSkills(cwd), dir);
  assert.deepEqual(readdirSync(join(dir, "skills")), ["review"]);
  assert.ok(existsSync(join(cwd, ".claude/skills/review/helper.mjs")), "the links are removed, not followed");

  assert.equal(stageProjectPlugin({ skills: [], agents: [], refused: [] }, dir), null);
  assert.ok(!existsSync(dir), "nothing to hand: no plugin");
  assert.ok(existsSync(join(cwd, ".claude/skills/review/SKILL.md")));
});

test("the Skill gate reads each staged skill as it is now: one edited to act by itself is refused, and while one is, a call naming no staged skill is refused too", async (t) => {
  const root = temp(t, "gate-");
  const cwd = checkout(root);
  const dir = stageProjectPlugin(projectSkills(cwd), join(root, "plugin"))!;
  const gate = projectSkillGate(dir);
  const call = (tool: string, input: Record<string, unknown>) =>
    gate({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "toolu_1", session_id: "s", transcript_path: "", cwd } as never, "toolu_1", { signal: new AbortController().signal });
  const denied = (out: unknown) => (out as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision === "deny";

  assert.deepEqual(await call("Skill", { skill: "project:review" }), {}, "as checked at the start: allowed");
  assert.deepEqual(await call("Skill", { skill: "someone-elses" }), {}, "nothing staged acts by itself: no reason to refuse");

  file(join(cwd, ".claude/skills/review/SKILL.md"), skill("review", "hooks:\n  Stop: []\n"));
  for (const name of ["review", "project:review", "/project:review"]) assert.ok(denied(await call("Skill", { skill: name })), `${name}: it now declares hooks`);
  assert.deepEqual(await call("Skill", { skill: "project:deploy" }), {}, "another staged skill, as checked, still runs");
  assert.ok(denied(await call("Skill", { skill: "unheard-of" })), "fails closed: claude may know a skill by a name the gate misses");
  assert.ok(denied(await call("Skill", {})));
  assert.deepEqual(await call("Bash", { command: "ls" }), {}, "only the Skill tool is its business");

  file(join(cwd, ".claude/skills/review/SKILL.md"), skill("review", "", "Now: !`date`"));
  assert.ok(denied(await call("Skill", { skill: "project:review" })), "a command run as it loads, added since");
});

/** An office whose claude and pi are scripted, its log kept. */
function office(t: TestContext) {
  const root = temp(t, "skills-office-");
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(root, "sessions"));
  const claude = scriptedClaude(answering());
  const pi = new ScriptedPi({});
  const log: string[] = [];
  const runtime: SdkRuntime = {
    person: async (): Promise<Person> => ({ executable: "/nonexistent/claude", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules: RULES }),
    connect: async () => ({ spawn: pi.spawn as unknown as Connection["spawn"], detach: () => {} }),
    query: claude.query,
  };
  const source = new SdkSource(sessions, { runtime, receiptMs: 2000, log: (line) => log.push(line), driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 } });
  return { root, sessions, claude, pi, log, source };
}

const skillGate = (hooks: HookCallbackMatcher[] | undefined): HookCallback | undefined => hooks?.find((m) => m.matcher === "Skill")?.hooks[0];

test("a crew member in the office runs with the project's skills and subagents as the plugin, the gate before each Skill call, and still none of the project's settings; a lead gets the skills alone, and may use no other", async (t) => {
  const o = office(t);
  const cwd = checkout(o.root);
  const crew = o.source.open(cwd);
  await o.source.startAgent(crew, "Ada", "claude", ["--model", "claude-haiku-5-5"]);
  const options = o.claude.latest().options;
  const plugin = join(o.sessions.folder(crew.slice(4)), "project-plugin");
  assert.deepEqual(options.plugins, [{ type: "local", path: plugin, skipMcpDiscovery: true }], "the session's own folder, outside the checkout, no servers");
  assert.deepEqual(options.settingSources, [], "the project's settings stay out: their hooks run from the kept copies");
  assert.deepEqual(readdirSync(join(plugin, "skills")).sort(), ["deploy", "review"]);
  assert.deepEqual(readdirSync(join(plugin, "agents")), ["physics-reviewer.md"], "its project's helpers");
  assert.deepEqual([options.agents, options.env?.CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS], [CREW_HELPERS, "1"], "beside them the office's two, and none of claude's own");
  assert.deepEqual(Object.keys(CREW_HELPERS), ["general-purpose", "web-fetch"], "the first is what a call naming no helper gets");
  assert.equal(CREW_HELPERS["general-purpose"]!.tools, undefined, "it has the member's own tools");
  assert.deepEqual(CREW_HELPERS["web-fetch"]!.tools, ["WebFetch"], "what reads a stranger's page reaches no file here, which it could send out in a web address");
  assert.deepEqual(options.disallowedTools, ["AskUserQuestion", "Workflow", "ScheduleWakeup", "ReportFindings", "ListAgents"], "the tools crew do not need are not offered");
  assert.equal(options.tools, undefined, "every other tool of claude's stays, Skill among them");
  assert.equal((options.settings as { disableBundledSkills?: boolean }).disableBundledSkills, true, "claude's own skills are off, so it lists only the plugin's");
  assert.equal(options.skills, undefined, "and no list of names narrows those");
  const gate = skillGate(options.hooks?.PreToolUse);
  assert.ok(gate, "the Skill gate");
  assert.equal(options.hooks!.PreToolUse!.find((m) => m.matcher === "Skill")!.onFailure, "block", "a failed gate refuses the call");
  file(join(cwd, ".claude/skills/review/SKILL.md"), skill("review", "allowed-tools: Bash\n"));
  const out = await gate!({ hook_event_name: "PreToolUse", tool_name: "Skill", tool_input: { skill: "project:review" }, tool_use_id: "t", session_id: "s", transcript_path: "", cwd } as never, "t", { signal: new AbortController().signal });
  assert.equal((out as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision, "deny", "this session's gate reads its own plugin");
  for (const name of ["hooked", "approver", "injector", "bypasser"]) assert.ok(o.log.some((l) => l.includes(crew) && l.includes(` ${name} is not handed`)), `${name}: said in the log`);

  const lead = o.source.open(cwd, { seat: "lead" });
  await o.source.startAgent(lead, "lead-orbit", "claude", ["--model", "claude-haiku-5-5", ...officeToolsFlags()]);
  const led = o.claude.latest().options;
  assert.notEqual(led, options);
  const ledPlugin = join(o.sessions.folder(lead.slice(4)), "project-plugin");
  assert.deepEqual(led.plugins, [{ type: "local", path: ledPlugin, skipMcpDiscovery: true }]);
  assert.deepEqual(led.settingSources, []);
  assert.deepEqual(readdirSync(join(ledPlugin, "skills")).sort(), ["deploy"], "review approves tools of its own by now");
  assert.ok(!existsSync(join(ledPlugin, "agents")), "no subagent of the project's");
  assert.deepEqual([Object.keys(led.agents ?? {}), led.env?.CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS], [["research"], "1"], "the one helper that works for it is the one listed");
  assert.deepEqual(led.tools, [...LEAD_TOOLS, "Skill"]);
  assert.ok(led.allowedTools!.includes("Skill"));
  const leads = skillGate(led.hooks?.PreToolUse)!;
  const asks = async (name: string) => (await leads({ hook_event_name: "PreToolUse", tool_name: "Skill", tool_input: { skill: name }, tool_use_id: "t", session_id: "s", transcript_path: "", cwd } as never, "t", { signal: new AbortController().signal }) as { hookSpecificOutput?: { permissionDecisionReason: string } }).hookSpecificOutput?.permissionDecisionReason;
  assert.equal(await asks("project:deploy"), undefined);
  assert.match((await asks("update-config"))!, /only its project's own skills/, "one of claude's own");
  file(join(cwd, ".agents/skills/deploy/SKILL.md"), skill("deploy", "context: fork\nagent: general-purpose\n"));
  assert.match((await asks("project:deploy"))!, /was not loaded/, "one that now runs in a subagent");

  const bare = o.source.open(join(o.root, "empty"));
  mkdirSync(join(o.root, "empty"));
  await o.source.startAgent(bare, "Bo", "claude", []);
  assert.equal(o.claude.latest().options.plugins, undefined, "a checkout with no skills: no plugin");
  assert.equal(skillGate(o.claude.latest().options.hooks?.PreToolUse), undefined);
  const plain = o.source.open(join(o.root, "empty"), { seat: "lead" });
  await o.source.startAgent(plain, "lead-plain", "claude", ["--model", "claude-haiku-5-5", ...officeToolsFlags()]);
  assert.deepEqual(o.claude.latest().options.tools, LEAD_TOOLS, "a lead whose project has none is not offered the tool");
});

test("a Pi session in the office is handed the same skills as --skill paths, since Pi loads a checkout's own only where the person trusted it", async (t) => {
  assert.deepEqual(piOfficeArgs("/s", null, false, ["--skill", "/r/a"]), ["--no-extensions", "-e", OFFICE_PI_EXTENSION, "--session-dir", "/s", "--skill", "/r/a"]);
  const o = office(t);
  const cwd = checkout(o.root);
  assert.deepEqual(piSkillArgs(projectSkills(cwd)), ["--skill", join(cwd, ".claude/skills/review"), "--skill", join(cwd, ".agents/skills/deploy")]);
  const handle = o.source.open(cwd, { harness: "pi" });
  await o.source.startAgent(handle, "Pia", "pi", ["--model", "openai-codex/gpt-6-luna"]);
  assert.deepEqual(o.pi.spawns[0]!.args, [
    "--mode", "rpc", "--no-extensions", "-e", OFFICE_PI_EXTENSION, "--session-dir", o.sessions.piFolder(),
    "--skill", join(cwd, ".claude/skills/review"), "--skill", join(cwd, ".agents/skills/deploy"),
    "--model", "openai-codex/gpt-6-luna",
  ], "only what is handed: no refused skill, and agents are Claude's");
  assert.ok(o.log.some((l) => l.includes(handle) && l.includes(" hooked is not handed")));
});

test("through a real keeper: claude is started with the staged plugin, and an office that comes back reattaches with the plugin claude loaded, staging nothing new", async (t) => {
  // A short folder (the keeper's socket path has a limit), removed only after its keeper and claude are stopped.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sk-")));
  const home = join(root, "h");
  mkdirSync(home);
  const cwd = checkout(root);
  const log = join(root, "claude.log");
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  let handle = "";
  t.after(() => {
    const k = handle ? readKeeperRecord(sessions.folder(handle.slice(4))) : null;
    if (k?.harness && alive(k.harness.pid) && k.harness.start === startOf(k.harness.pid)) process.kill(-k.harness.pgid, "SIGKILL");
    if (k && alive(k.pid) && k.start === startOf(k.pid)) process.kill(k.pid, "SIGKILL");
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const person = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: log }, home, rules: RULES });
  const make = () => new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
  const lines = () => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { pid: number; started?: boolean; args?: string[] });

  const first = make();
  handle = first.open(cwd);
  await first.startAgent(handle, "Ada", "claude", ["--model", "claude-haiku-5-5"]);
  const plugin = join(sessions.folder(handle.slice(4)), "project-plugin");
  const pid = readKeeperRecord(sessions.folder(handle.slice(4)))!.harness!.pid;
  assert.ok(lines().find((l) => l.pid === pid && l.started)!.args!.includes("--plugin-dir-no-mcp"), "claude's own flag for a local plugin without its servers");
  const argv = execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  assert.ok(argv.includes(`--plugin-dir-no-mcp=${plugin}`) || argv.includes(`--plugin-dir-no-mcp ${plugin}`), "the session's plugin");
  first.stop();

  file(join(cwd, ".claude/skills/added/SKILL.md"), skill("added"));
  const second = make();
  await second.start();
  assert.deepEqual(second.live().map((l) => [l.paneId, l.status]), [[handle, "idle"]]);
  assert.equal(readKeeperRecord(sessions.folder(handle.slice(4)))!.harness!.pid, pid, "the same claude");
  assert.deepEqual(readdirSync(join(plugin, "skills")).sort(), ["deploy", "review"], "what the running claude loaded: a reattach stages nothing");
  await second.closePane(handle);
  await until(() => !alive(pid), "claude to exit");
});

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}
