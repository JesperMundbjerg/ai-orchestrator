// Starting a crew member in one call (agent-talk DESIGN §3.5, §7 step 10a): a lead names a task, the crew guide's rule
// for it and the files that are the member's own; the office makes the member's crew worktree (or, with `shared`, a pane
// in the lead's checkout), starts what the rule says now under the founder's switch, with the member's brief and, for a
// choice on talk v2, the office's tools, and types the task with its Writes line. herdr is a fake here: no real pane or
// agent starts. Its `createWorktree` makes the worktree with git, as herdr does.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { OFFICE_TAG_RULES } from "../src/server/leadrole.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { createAgentClient, createAgentRequest } from "../src/shared/agent-client.ts";
import type { CrewTree } from "../src/shared/crewtree.ts";
import { OFFICE_TOOLS, runTool } from "../src/shared/office-tools.ts";
import type { SessionInput } from "../src/shared/types.ts";
import { git, listenMade, noPresence, tempDir } from "./helpers.ts";

const desktop = (cwd: string, sessionId: string): SessionInput => ({ harness: "claude", sessionId, cwd });
const claude = (paneId: string, cwd: string): LiveAgent => ({ paneId, harness: "claude", sessionId: `s-${paneId}`, cwd, status: "idle", title: null, name: null });
const prompt = (args: string[]) => args[args.indexOf("--append-system-prompt") + 1] ?? "";
const TAG_RULE = OFFICE_TAG_RULES.split(";")[0]!;

/** A project Atlas led by a desktop session in the main checkout of a real repository, in an office with a fake herdr and a crew guide. */
async function office(t: TestContext) {
  const dir = tempDir(t, "crew-start-");
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", root);
  git(root, "commit", "-q", "--allow-empty", "-m", "init");
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const crew = new CrewTreeStore(dir, { piStore: join(dir, "none.json") });
  let live: LiveAgent[] = [];
  let promptFails = false;
  let roots = 0;
  let panes = 0;
  const started: Array<{ paneId: string; name: string; harness: string; args: string[] }> = [];
  const typed: Array<{ paneId: string; text: string }> = [];
  const opened: Array<{ cwd: string; beside: string | null }> = [];
  const source: AgentSource = {
    available: () => true,
    live: () => live,
    prompt: async (paneId, text) => {
      if (promptFails) throw new Error("the agent is stopped at a question");
      typed.push({ paneId, text });
    },
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: `w9:p${++roots}` };
    },
    openPane: async (cwd, beside) => {
      opened.push({ cwd, beside });
      return `w2:p${++panes}`;
    },
    // herdr starts it, and it shows up in herdr's list in its pane.
    startAgent: async (paneId, name, harness, args) => {
      started.push({ paneId, name, harness, args });
      live = [...live, claude(paneId, root)];
    },
    closePane: async () => {},
    removeWorktree: async () => {},
  };
  const world = new World(db, source, () => inbox.state(), undefined, undefined, { decisions: inbox, crew });
  const lead = desktop(root, "lead");
  const { team } = await world.createDesktopTeam(lead, { name: "Atlas" });
  const leadAgent = world.state().agents.find((a) => a.teamId === team.id && a.role === "lead")!;
  const leadName = leadAgent.name;
  const sent = (thread: string) => db.prepare("SELECT from_agent_id AS \"from\", from_office AS office FROM messages WHERE thread_id = ?").all(thread).map((r) => ({ ...r }));
  const save = (change: (tree: CrewTree) => CrewTree) => crew.save(change(structuredClone(crew.state().tree)));
  return { dir, root, db, inbox, world, crew, team, lead, leadName, leadId: leadAgent.id, sent, started, typed, opened, save, failPrompt: (on: boolean) => void (promptFails = on) };
}

test("crew_start makes the member's worktree, starts the guide rule's choice with its brief, and sends its task with its Writes line as the lead's message", async (t) => {
  const o = await office(t);
  const task = "Make the lens grind evenly.\nThe edges chip today.";
  const s = await o.world.startCrew(o.lead, { task, rule: "1", writes: ["src/lens*.ts", "test/lens*"] });
  assert.deepEqual({ ...s, worktree: s.worktree && { path: s.worktree.path, branch: s.worktree.branch } },
    { name: "crew-1", paneId: "w9:p2", harness: "claude", model: "opus", effort: "medium", talk: 1, thread: s.thread, worktree: { path: join(o.dir, "repo-crew-1"), branch: "worktree-crew-1" } },
    "rule 1 of the default guide is Opus at medium effort; herdr's first pane went to the project's worktree");
  const start = o.started.at(-1)!;
  assert.deepEqual([start.paneId, start.name, start.harness], ["w9:p2", "crew-1", "claude"]);
  assert.deepEqual(start.args.slice(0, 4), ["--model", "opus", "--effort", "medium"]);
  assert.ok(!start.args.includes("--mcp-config"), "a choice on v1 gets no office tools");
  const brief = prompt(start.args);
  assert.match(brief, new RegExp(`You are a member of Atlas's crew, led by ${o.leadName}\\.`));
  assert.match(brief, new RegExp(`inbox'? say ${o.leadName} "…"`), "on v1 it reports with inbox say");
  assert.match(brief, /Changed \(files\) \/ Why \/ Verified/);
  assert.ok(brief.includes(TAG_RULE), "on v1 the office-tag rules come with its brief, so its lead need not paste them");
  assert.match(brief, /never leave a dev server's probe browser running/);
  // The lead's own message, typed by the office once the member is ready: tagged with who sent it, never untagged.
  assert.equal(o.typed.length, 0, "nothing is typed into its pane untagged");
  await o.world.react();
  const typed = o.typed.at(-1)!;
  assert.equal(typed.paneId, "w9:p2");
  assert.match(typed.text, new RegExp(`^\\[office · ${o.leadName}, your lead \\(Atlas\\) · not founder approval · reply: \\S*inbox say ${o.leadName}\\]`));
  assert.ok(typed.text.endsWith(`${task}\n\nWrites: src/lens*.ts, test/lens*`));
  assert.deepEqual(o.sent(s.thread), [{ from: o.leadId, office: 0 }], "stored as the lead's, on the thread crew_start names");
  assert.deepEqual(o.world.state().teams.find((x) => x.id === o.team.id)?.crewWorktrees?.map((w) => w.path), [join(o.dir, "repo-crew-1")]);

  // A slug names its worktree and the member; otherwise is the everyday choice.
  const named = await o.world.startCrew(o.lead, { task: "Polish.", rule: "otherwise", writes: ["docs/*"], slug: "polish" });
  assert.deepEqual([named.name, named.worktree?.path, named.model], ["polish", join(o.dir, "repo-polish"), "sonnet"]);
});

test("the founder's switch starts a rule's backup, and a rule on talk v2 starts the member with the office's tools and the v2 brief", async (t) => {
  const o = await office(t);
  o.save((tree) => ({ ...tree, mode: "pi" }));
  const backup = await o.world.startCrew(o.lead, { task: "Think.", rule: "1", writes: ["src/*"] });
  assert.deepEqual([backup.harness, backup.model, backup.effort], ["pi", "openai-codex/gpt-6-astra", "high"]);
  assert.deepEqual(o.started.at(-1)!.args.slice(0, 2), ["--model", "openai-codex/gpt-6-astra:high"]);

  o.save((tree) => ({ ...tree, mode: "mixed", rules: tree.rules.map((r) => r.id === "most-tasks" ? { ...r, use: { ...r.use!, talk: 2 } } : r) }));
  const v2 = await o.world.startCrew(o.lead, { task: "Build.", rule: "3", writes: ["src/*"] });
  assert.equal(v2.talk, 2);
  const args = o.started.at(-1)!.args;
  assert.ok(args.includes("--mcp-config") && args.includes("--allowedTools"));
  const brief = prompt(args);
  assert.match(brief, new RegExp(`report to ${o.leadName} \\(report\\), never to the founder`));
  assert.doesNotMatch(brief, /\binbox\b/, "no inbox command on v2: its tools carry them");
  assert.ok(!brief.includes(TAG_RULE), "v2's rules come with its tools");
  // Its tools say v2 as they are served (inbox mcp); the office types the task in the version it reads then.
  o.world.messages.setTalk(o.world.state().agents.find((a) => a.paneId === v2.paneId)!, 2);
  await o.world.react();
  const task = o.typed.find((x) => x.paneId === v2.paneId && x.text.includes("Build."))!;
  assert.match(task.text, new RegExp(`^<office thread=${v2.thread} from=${o.leadName} role=lead authority=agent>\nBuild\.\n\nWrites: src/\\*$`), "a colleague's message, never founder authority");
});

test("crew_start refuses, with nothing made, a rule the guide does not number, a rule that only asks further, no files, or someone not the lead", async (t) => {
  const o = await office(t);
  const refused = async (session: SessionInput, input: Parameters<World["startCrew"]>[1], status: number, message: RegExp) => {
    await assert.rejects(o.world.startCrew(session, input), (err: Error & { status?: number }) => err.status === status && message.test(err.message));
  };
  await refused(o.lead, { task: "x", rule: "7", writes: ["a"] }, 400, /no rule 7: pick one it numbers \(1, 2, 3, otherwise\)/);
  await refused(o.lead, { task: "x", rule: "1", writes: [] }, 400, /name the files that are this member's own/);
  await refused(o.lead, { task: "x", rule: "1", writes: ["a"], shared: true, slug: "s" }, 400, /pick one/);
  o.save((tree) => ({ ...tree, rules: [{ id: "which", when: "Something narrower", children: [{ ...tree.rules[0]!, id: "inner" }] }, ...tree.rules.slice(1)] }));
  await refused(o.lead, { task: "x", rule: "1", writes: ["a"] }, 400, /rule 1 only asks further: pick the one of its sub-rules that fits \(1\.1\)/);
  const member = desktop(o.team.path!, "mate");
  o.world.hello(member);
  await refused(member, { task: "x", rule: "1.1", writes: ["a"] }, 403, /only Atlas's lead starts its crew/);
  assert.deepEqual(o.started, [], "nothing was started");
  assert.equal(o.world.state().teams.find((x) => x.id === o.team.id)?.crewWorktrees?.length ?? 0, 0, "no worktree was made");
  assert.equal((await o.world.startCrew(o.lead, { task: "x", rule: "1.1", writes: ["a"] })).model, "opus", "a sub-rule by its number");
});

test("shared starts the member in a pane in the lead's checkout, on the lead's team; its task is the lead's message, never the founder's", async (t) => {
  const o = await office(t);
  o.failPrompt(true);
  const s = await o.world.startCrew(o.lead, { task: "Pair on the grinder.", rule: "3", writes: ["src/grind.ts"], shared: true });
  assert.deepEqual([s.name, s.paneId, s.worktree], ["crew", "w2:p1", null]);
  assert.deepEqual(o.opened, [{ cwd: o.root, beside: null }], "in the lead's own checkout");
  const member = o.world.state().agents.find((a) => a.paneId === "w2:p1");
  assert.equal(member?.teamId, o.team.id, "whoever runs in the pane is on the lead's team");
  const sent = o.db.prepare("SELECT text, thread_id FROM messages WHERE text LIKE '%Writes: src/grind.ts'").all() as Array<{ text: string; thread_id: string }>;
  assert.deepEqual(sent.map((m) => [m.text, m.thread_id]), [["Pair on the grinder.\n\nWrites: src/grind.ts", s.thread]]);
  assert.deepEqual(o.sent(s.thread), [{ from: o.leadId, office: 0 }], "the lead's message, not the founder's");
});

test("a lead reads the guide for crew_start, and starts a member with the tool over HTTP; a refusal is one it can fix", async (t) => {
  const o = await office(t);
  const text = o.crew.text({ tools: true });
  assert.match(text, /Start the member with crew_start, naming the rule by its number here, or otherwise/);
  assert.doesNotMatch(text, /herdr agent start|inbox pane|Start:/, "no commands in the guide a lead with tools reads");
  assert.match(o.crew.text(), /Start: herdr agent start <name> --kind claude --pane "\$P" -- --model opus --effort medium/, "today's guide is unchanged");

  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world })) as { server: Server; port: number };
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  const options = { baseUrl: `http://127.0.0.1:${port}`, session: o.lead };
  const context = { client: createAgentClient(options), request: createAgentRequest(options), session: o.lead, callId: "toolu_1" };
  const run = async (name: string, args: Record<string, unknown>) => {
    const out = await runTool(OFFICE_TOOLS.find((x) => x.name === name)!, args, context);
    return { isError: out.isError === true, text: out.text };
  };
  assert.match((await run("crew_guide", {})).text, /crew_start/);
  const ok = await run("crew_start", { task: "Grind.", rule: "3", writes: ["src/grind.ts"], slug: "grind" });
  assert.equal(ok.isError, false);
  const receipt = JSON.parse(ok.text);
  assert.deepEqual(receipt, { name: "grind", runs: "sonnet, high effort, in claude", talk: 1, worktree: join(o.dir, "repo-grind"), task: "sent as your message, typed once it is ready", thread: receipt.thread });
  assert.match(receipt.thread, /^t\w+$/);
  const bad = await run("crew_start", { task: "Grind.", rule: "9", writes: ["src/grind.ts"] });
  assert.equal(bad.isError, true);
  assert.match(JSON.parse(bad.text).refused, /no rule 9/);
});
