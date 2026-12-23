// Starting a crew member in one call (agent-talk DESIGN §3.5, §7 step 10a): a lead names a task, the crew guide's rule
// for it and the files that are the member's own; the office makes the member's crew worktree (or, with `shared`, a pane
// in the lead's checkout), starts what the rule says now under the founder's switch, with the member's brief and, for a
// choice on talk v2, the office's tools, and types the task with its Writes line. herdr is a fake here: no real pane or
// agent starts. Its `createWorktree` makes the worktree with git, as herdr does.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { OFFICE_TAG_RULES } from "../src/server/leadrole.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { createAgentClient, createAgentRequest } from "../src/shared/agent-client.ts";
import type { CrewTree } from "../src/shared/crewtree.ts";
import { OFFICE_TOOLS, runTool } from "../src/shared/office-tools.ts";
import type { CrewReport, SessionInput, WorldAgent } from "../src/shared/types.ts";
import { git, gitTemplate, listenMade, noPresence, tempDir } from "./helpers.ts";

const desktop = (cwd: string, sessionId: string): SessionInput => ({ harness: "claude", sessionId, cwd });
const claude = (paneId: string, cwd: string): LiveAgent => ({ paneId, harness: "claude", sessionId: `s-${paneId}`, cwd, status: "idle", title: null, name: null });
const prompt = (args: string[]) => args[args.indexOf("--append-system-prompt") + 1] ?? "";
const TAG_RULE = OFFICE_TAG_RULES.split(";")[0]!;

const copyRepo = gitTemplate("crew-start", (dir) => {
  git(dir, "init", "-q", "-b", "main", "repo");
  git(join(dir, "repo"), "commit", "-q", "--allow-empty", "-m", "init");
});

/** A project Atlas led by a desktop session in the main checkout of a real repository, in an office with a fake herdr and a crew guide. */
async function office(t: TestContext) {
  const dir = tempDir(t, "crew-start-");
  copyRepo(dir);
  const root = join(dir, "repo");
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  let inOffice = false;
  const crew = new CrewTreeStore(dir, { piStore: join(dir, "none.json"), office: () => inOffice });
  let live: LiveAgent[] = [];
  let promptFails = false;
  let up = true;
  let roots = 0;
  let panes = 0;
  const started: Array<{ paneId: string; name: string; harness: string; args: string[] }> = [];
  const typed: Array<{ paneId: string; text: string }> = [];
  const opened: Array<{ cwd: string; beside: string | null }> = [];
  const closed: string[] = [];
  const creates: Array<{ repoRoot: string; path: string; branch: string; base: string | null | undefined }> = [];
  const cwdOf = new Map<string, string>();
  const source: AgentSource = {
    available: () => up,
    live: () => live,
    prompt: async (paneId, text) => {
      if (promptFails) throw new Error("the agent is stopped at a question");
      typed.push({ paneId, text });
    },
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      creates.push({ repoRoot, path: place.path, branch: place.branch, base: place.base });
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      const paneId = `w9:p${++roots}`;
      cwdOf.set(paneId, place.path);
      return { paneId };
    },
    openPane: async (cwd, beside) => {
      opened.push({ cwd, beside });
      const paneId = `w2:p${++panes}`;
      cwdOf.set(paneId, cwd);
      return paneId;
    },
    // herdr starts it, and it shows up in herdr's list in its pane.
    startAgent: async (paneId, name, harness, args) => {
      started.push({ paneId, name, harness, args });
      live = [...live, { ...claude(paneId, cwdOf.get(paneId) ?? root), name }];
    },
    closePane: async (paneId) => {
      closed.push(paneId);
      live = live.filter((a) => a.paneId !== paneId);
    },
    removeWorktree: async () => {},
    // A session the office runs itself (sessions in the office on): a handle for a pane, no herdr.
    openSession: (cwd) => {
      const paneId = `sdk:${String(++panes).padStart(16, "0")}`;
      cwdOf.set(paneId, cwd);
      return paneId;
    },
  };
  const world = new World(db, source, () => inbox.state(), undefined, undefined, { decisions: inbox, crew });
  const lead = desktop(root, "lead");
  const { team } = await world.createDesktopTeam(lead, { name: "Atlas" });
  const leadAgent = world.state().agents.find((a) => a.teamId === team.id && a.role === "lead")!;
  const leadName = leadAgent.name;
  const sent = (thread: string) => db.prepare("SELECT from_agent_id AS \"from\", from_office AS office FROM messages WHERE thread_id = ?").all(thread).map((r) => ({ ...r }));
  const save = (change: (tree: CrewTree) => CrewTree) => crew.save(change(structuredClone(crew.state().tree)));
  return { dir, root, db, inbox, world, crew, team, lead, leadName, leadId: leadAgent.id, sent, started, closed, creates, herdr: (on: boolean) => void (up = on), office: (on: boolean) => void (inOffice = on),
    status: (paneId: string, status: LiveAgent["status"]) => { live = live.map((a) => (a.paneId === paneId ? { ...a, status } : a)); }, typed, opened, save, failPrompt: (on: boolean) => void (promptFails = on) };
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
  // Started on v2, it reads v2 from the start: its task is typed so before its tools (inbox mcp) first say it.
  assert.equal(o.world.messages.talkOf(o.world.state().agents.find((a) => a.paneId === v2.paneId)!.id), 2);
  assert.deepEqual(o.world.snapshot().agents.filter((a) => a.talk === 2).map((a) => a.paneId), [v2.paneId], "the office shows it on v2 (GET /api/world), and only it");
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
  await refused(o.lead, { task: "x".repeat(8000), rule: "1", writes: ["a"] }, 413, /is 8011 characters; keep it to 8000 or fewer .*nothing was started/);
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

test("on a team with a pipeline crew_start starts a member on talk v2 as on any team: with the office's tools and no command, in a worktree of its own or shared; it reads the pipeline in tools", async (t) => {
  const o = await office(t);
  const pipeline = { version: 1, id: "wave", label: "Checked delivery", entry: "checks", fields: [],
    nodes: [{ id: "checks", label: "Verify candidate", kind: "step", source: "builtin:check", evidence: ["check"] }, { id: "deliver", label: "Deliver", kind: "delivery", delivery: "dev" }],
    edges: [{ id: "finish", from: "checks", to: "deliver" }] };
  writeFileSync(join(o.root, "orchestrator.json"), JSON.stringify({ project: "atlas", integrationBranch: "main", pipeline }));
  o.save((tree) => ({ ...tree, rules: tree.rules.map((r) => r.id === "most-tasks" ? { ...r, use: { ...r.use!, talk: 2 } } : r) }));
  for (const shared of [false, true]) {
    const s = await o.world.startCrew(o.lead, { task: shared ? "Pair." : "Build.", rule: "3", writes: ["src/*"], ...(shared ? { shared: true } : {}) });
    assert.equal(s.talk, 2);
    const args = o.started.at(-1)!.args;
    assert.ok(args.includes("--mcp-config"), "the office's tools");
    assert.doesNotMatch(prompt(args), /\binbox\b/, "no inbox command in its brief");
    const member = o.world.state().agents.find((a) => a.paneId === s.paneId)!;
    assert.equal(o.world.messages.talkOf(member.id), 2);
    const read = o.world.pipelines.brief(o.team.id, member.id);
    assert.match(read, /No run is open: your first mate starts one\.\nTools: pipeline_status, pipeline_step \(report, done, check\); the gate runs/);
    assert.doesNotMatch(read, /\binbox\b|pipeline_run/);
  }
  const v1 = await o.world.startCrew(o.lead, { task: "Think.", rule: "1", writes: ["src/*"] });
  assert.equal(v1.talk, 1);
  assert.match(o.world.pipelines.brief(o.team.id, o.world.state().agents.find((a) => a.paneId === v1.paneId)!.id), /Commands: \S*inbox\S* pipeline/, "today's member reads today's commands");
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

/** Writes each file (path to its text) in a checkout and commits them all; the new commit's sha. */
function commit(cwd: string, files: Record<string, string>, message: string): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  }
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

const done = (commit: string | undefined, changed: string[] = ["src/lens.ts"]): CrewReport => ({ status: "done", changed, why: "The edges no longer chip.", verified: ["npm test: 12 pass"], ...(commit ? { commit } : {}) });

test("a done report's commit is checked against the member's writes: its first line says how many files are outside them, and the next names each", async (t) => {
  const o = await office(t);
  const s = await o.world.startCrew(o.lead, { task: "Make the lens grind evenly.", rule: "1", writes: ["src/lens*.ts", "test/lens*"] });
  const member = o.world.state().agents.find((a) => a.paneId === s.paneId)!;
  const tree = s.worktree!.path;
  const base = git(tree, "rev-parse", "HEAD");
  const report = (r: CrewReport, who: WorldAgent = member) => o.world.messages.report(who, r);

  const stray = commit(tree, { "src/lens.ts": "grind\n", "test/lens.test.ts": "ok\n", "docs/notes.md": "mine?\n" }, "lens");
  const first = report(done(stray, ["src/lens.ts", "test/lens.test.ts"]));
  const lines = first.text.split("\n");
  assert.equal(lines[0], `Report: done · commit ${stray} · office check: 1 of 3 changed files outside its writes`);
  assert.equal(lines[1], `Outside its writes (src/lens*.ts, test/lens*) in ${base.slice(0, 7)}..${stray.slice(0, 7)}: docs/notes.md (added). Send each back, or to its owner.`);
  assert.equal(lines[2], "Changed: src/lens.ts, test/lens.test.ts", "the files the member says it changed stay its own words");
  const range = `${base.slice(0, 7)}..${stray.slice(0, 7)}`;
  assert.deepEqual(first.report?.check, { writes: ["src/lens*.ts", "test/lens*"], range, changed: 3, stray: ["docs/notes.md (added)"] });
  assert.deepEqual(o.world.messages.list().find((m) => m.id === first.id)?.report?.check, first.report?.check, "stored with the report");

  // Its fix takes the stray file out again: from where it started, its work now changes only its own files.
  git(tree, "rm", "-q", "docs/notes.md");
  git(tree, "commit", "-q", "-m", "drop the notes");
  const clean = git(tree, "rev-parse", "HEAD");
  const second = report(done(clean));
  assert.equal(second.text.split("\n")[0], `Report: done · commit ${clean} · office check: 2 changed files, all inside its writes`);
  assert.ok(!second.text.includes("Outside its writes"));

  // The check is the office's: a member cannot hand one in, and only a done report is checked.
  const forged = report({ ...done(stray), check: { writes: ["**"], stray: [], changed: 3, range: "x" } });
  assert.deepEqual(forged.report?.check?.stray, ["docs/notes.md (added)"]);
  assert.equal(report({ ...done(stray), status: "progress", verified: [] }).report?.check, undefined);
  assert.equal(report({ ...done(undefined), status: "blocked", verified: [] }).report?.check, undefined);

  // What it cannot check it says, on the same first line.
  assert.equal(report(done(undefined)).text.split("\n")[0], "Report: done · office check not run: the report names no commit");
  assert.equal(report(done(undefined, [])).report?.check, undefined, "a done report with nothing changed and no commit has nothing to check");
  assert.equal(report(done("abcdef1")).text.split("\n")[0], "Report: done · commit abcdef1 · office check not run: its checkout has no commit abcdef1");
});

test("a member rebased onto its lead's newer work is checked from where it meets the lead's checkout; one started another way is not checked", async (t) => {
  const o = await office(t);
  const s = await o.world.startCrew(o.lead, { task: "Lens.", rule: "1", writes: ["src/lens*.ts"] });
  const member = o.world.state().agents.find((a) => a.paneId === s.paneId)!;
  const tree = s.worktree!.path;
  commit(tree, { "src/lens.ts": "grind\n" }, "lens");
  // Meanwhile the lead lands someone else's work, and the member rebases onto it.
  const landed = commit(o.root, { "docs/other.md": "theirs\n" }, "someone else's");
  git(tree, "rebase", "-q", "main");
  const rebased = git(tree, "rev-parse", "HEAD");
  const r = o.world.messages.report(member, done(rebased));
  assert.equal(r.text.split("\n")[0], `Report: done · commit ${rebased} · office check: 1 changed file, all inside its writes`, "the file the lead landed is not counted as the member's");
  assert.equal(r.report?.check?.range, `${landed.slice(0, 7)}..${rebased.slice(0, 7)}`);
  // A commit that does not hold where it started cannot be measured from there.
  const elsewhere = git(o.root, "commit-tree", "-m", "orphan", git(o.root, "rev-parse", "HEAD^{tree}"));
  assert.match(o.world.messages.report(member, done(elsewhere)).text.split("\n")[0]!, new RegExp(`office check not run: ${elsewhere.slice(0, 7)} does not contain \\w{7}, the commit it started from$`));

  // A member started in a shared pane is checked from the lead's commit when it started; one crew_start did not start, never.
  const shared = await o.world.startCrew(o.lead, { task: "Pair.", rule: "3", writes: ["src/grind.ts"], shared: true });
  const pair = o.world.state().agents.find((a) => a.paneId === shared.paneId)!;
  const sha = commit(o.root, { "src/grind.ts": "pair\n", "src/lens.ts": "theirs\n" }, "pair");
  assert.deepEqual(o.world.messages.report(pair, done(sha)).report?.check?.stray, ["src/lens.ts (added)"]);
  o.db.prepare("DELETE FROM crew_writes WHERE agent_id = ?").run(pair.id);
  assert.equal(o.world.messages.report(pair, done(sha)).report?.check, undefined);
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

test("crew_finish closes the pane of a member working in the lead's checkout, never while it works; a crew worktree's member is its worktree", async (t) => {
  const o = await office(t);
  const s = await o.world.startCrew(o.lead, { task: "Pair on the grinder.", rule: "3", writes: ["src/grind.ts"], shared: true });
  const mate = desktop(o.team.path!, "mate");
  o.world.hello(mate);
  await assert.rejects(o.world.finishCrew(mate, s.name), (err: Error & { status?: number }) => err.status === 403 && /only Atlas's lead finishes its crew/.test(err.message));
  o.status(s.paneId, "working");
  await assert.rejects(o.world.finishCrew(o.lead, s.name), (err: Error & { status?: number }) => err.status === 409 && /is working/.test(err.message));
  assert.deepEqual(o.closed, [], "nothing closed while it works");
  o.status(s.paneId, "idle");
  const done = await o.world.finishCrew(o.lead, s.name.toUpperCase());
  assert.deepEqual(o.closed, [s.paneId]);
  assert.deepEqual(done.closed, [s.paneId]);
  assert.match(done.note, /pane w2:p1 is closed\. It worked in your checkout, so whatever it left there is yours to land\./);

  // A member in a crew worktree of its own is finished as that worktree is: its name or its slug are the same.
  const own = await o.world.startCrew(o.lead, { task: "Grind.", rule: "3", writes: ["src/grind.ts"], slug: "grind" });
  o.status(own.paneId, "working");
  await assert.rejects(o.world.finishCrew(o.lead, own.name), (err: Error & { status?: number }) => err.status === 409 && /grind is not finished/.test(err.message), "finishWorktree's refusal, not a pane closed");
  assert.deepEqual(o.closed, [s.paneId]);
});

test("crew_start makes its worktree as inbox pane --worktree does, through herdr's create; crew_finish never stops what its member left running; without herdr nothing starts", async (t) => {
  const o = await office(t);
  // The same place and base as `inbox pane --worktree` (POST /api/agent/worktree), made by herdr, never by the office's own git.
  const pane = await o.world.openWorktree(o.lead, "by-hand");
  const s = await o.world.startCrew(o.lead, { task: "Grind.", rule: "1", writes: ["src/grind.ts"], slug: "grind" });
  assert.deepEqual(o.creates.slice(-2), [
    { repoRoot: o.root, path: join(o.dir, "repo-by-hand"), branch: "worktree-by-hand", base: pane.base },
    { repoRoot: o.root, path: join(o.dir, "repo-grind"), branch: "worktree-grind", base: pane.base },
  ]);
  assert.equal(s.worktree?.base, pane.base);
  assert.equal(git(o.root, "worktree", "list").split("\n").length, o.creates.length + 1, "every worktree but the main checkout came from herdr's create");

  // A dev server its member left running outlives the finish: the office closes the member's pane and stops nothing else.
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: s.worktree!.path, stdio: "ignore" });
  t.after(() => { server.kill(); });
  await new Promise((r) => setTimeout(r, 300));
  await assert.rejects(o.world.finishCrew(o.lead, s.name), (err: Error & { status?: number; code?: string }) =>
    err.status === 409 && err.code === "finish_running" && new RegExp(`node \\(pid ${server.pid}\\) still runs in .*which the office did not start and does not stop`).test(err.message));
  assert.doesNotThrow(() => process.kill(server.pid!, 0), "still running");
  assert.ok(existsSync(s.worktree!.path), "the worktree stays");

  // herdr not running: refused before anything, in a worktree of its own or shared.
  o.herdr(false);
  const before = { creates: o.creates.length, started: o.started.length };
  for (const shared of [false, true]) {
    await assert.rejects(o.world.startCrew(o.lead, { task: "Think.", rule: "1", writes: ["src/*"], ...(shared ? { shared } : {}) }),
      (err: Error & { status?: number }) => err.status === 409 && err.message === "crew are started through herdr, and herdr is not running: nothing was started");
  }
  assert.deepEqual({ creates: o.creates.length, started: o.started.length }, before);

  // A member the office runs itself needs no herdr: with herdr down, its rule's backend still starts it.
  o.office(true);
  o.save((tree) => ({ ...tree, rules: tree.rules.map((r, i) => (i === 0 ? { ...r, use: { ...r.use!, backend: "sdk" as const } } : r)) }));
  const inOffice = await o.world.startCrew(o.lead, { task: "Think.", rule: "1", writes: ["src/*"], shared: true });
  assert.match(inOffice.paneId, /^sdk:/);
  assert.equal(o.creates.length, before.creates, "herdr made nothing");
});

test("crew_finish over HTTP takes a member, and a standing team's lead gets lane tools over the lane routes", async (t) => {
  const o = await office(t);
  const s = await o.world.startCrew(o.lead, { task: "Pair.", rule: "3", writes: ["src/a.ts"], shared: true });
  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world })) as { server: Server; port: number };
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  const options = { baseUrl: `http://127.0.0.1:${port}`, session: o.lead };
  const context = { client: createAgentClient(options), request: createAgentRequest(options), session: o.lead, callId: "toolu_2" };
  const out = await runTool(OFFICE_TOOLS.find((x) => x.name === "crew_finish")!, { member: s.name }, context);
  assert.equal(out.isError === true, false, out.text);
  assert.match(JSON.parse(out.text).note, /is closed/);
  assert.deepEqual(o.closed, [s.paneId]);

  const lane = (over: Record<string, unknown> = {}) => ({ project: "atlas", lane: "einstein", repository: "/r", worktree: "/r-einstein", state: "disconnected", reason: "no heartbeat",
    checkedAt: null, registered: null, companionPid: null, lastTurnAt: null, candidates: [{ agentId: "a1", name: "Ada", teamName: "Atlas", role: "lead", harness: "claude" }], recovery: null, ...over });
  const calls: unknown[][] = [];
  const request = (async (method: string, path: string, body?: unknown) => {
    calls.push([method, path, body]);
    if (path === "/api/lanes") return [lane(), lane({ project: "other" })];
    if (path.endsWith("/recover")) return lane({ state: "connected", reason: null, registered: { session: "s1", pane: "p1", agentId: "a1", agentName: "Ada", teamName: "Atlas", role: "lead", running: true },
      recovery: { state: "attached", agentId: "a1", agentName: "Ada", session: "s1", pane: "p1", at: "now", reason: null, log: null } });
    return lane();
  }) as typeof context.request;
  const tool = (name: string) => OFFICE_TOOLS.find((x) => x.name === name)!;
  const status = await runTool(tool("lane_status"), { project: "atlas" }, { ...context, request });
  assert.deepEqual(JSON.parse(status.text), { lanes: [{ lane: "atlas/einstein", state: "disconnected", reason: "no heartbeat", recoverOnto: ["Ada"] }] });
  const wrong = await runTool(tool("lane_recover"), { project: "atlas", lane: "einstein", to: "Bo" }, { ...context, request });
  assert.equal(wrong.isError, true);
  assert.match(JSON.parse(wrong.text).refused, /Bo does not run in \/r-einstein; who does: Ada/);
  assert.ok(!calls.some((c) => String(c[1]).endsWith("/recover")), "nothing is attached onto a name that does not run there");
  const ok = await runTool(tool("lane_recover"), { project: "atlas", lane: "einstein", to: "ada" }, { ...context, request });
  assert.deepEqual(calls.at(-1), ["POST", "/api/p/atlas/lanes/einstein/recover", { agentId: "a1" }]);
  assert.deepEqual(JSON.parse(ok.text), { lane: "atlas/einstein", state: "connected", holder: "Ada", recovery: "attached onto Ada" }, "a connected lane names nobody to recover onto");
});

