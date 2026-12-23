// A crew member started as a session the office runs itself (sdk-host step 9b): a crew guide choice's `backend: "sdk"` is
// followed by crew_start while sessions in the office are turned on in Settings, and only then. The member's worktree is
// made with no pane, its session starts in it with the choice's model and effort and the member's brief, and its task is
// the lead's message, delivered to the session. Off, or on a choice the office cannot run, it starts in herdr as before.
// herdr is a fake that makes worktrees with git; the session is the scripted claude (no process, no model).

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { execFile } from "node:child_process";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInboxServer } from "../src/server/http.ts";
import { AgentSources } from "../src/server/agent-sources.ts";
import { CrewTreeStore, crewCatalog, startedChoice } from "../src/server/crewtree.ts";
import { firstMate, standingLead } from "../src/server/briefs.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { type Connection, type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { portBusy } from "../src/server/worktrees.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { validateCrewTree, type CrewChoice, type CrewTree } from "../src/shared/crewtree.ts";
import { git, gitTemplates, listenMade, noPresence, tempDir } from "./helpers.ts";
import { answering, scriptedClaude, type ClaudeScript } from "./scripted-claude.ts";
import { until } from "./keeper-helpers.ts";
import { ScriptedPi } from "./scripted-pi.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };

/** Four ports in a row nothing listens on now, below the kernel's ephemeral range. */
async function freeRange(n = 4): Promise<[number, number]> {
  for (let from = 43_000 + (process.pid % 500) * 8; from < 48_000; from += n) {
    let all = true;
    for (let p = from; p < from + n && all; p++) all = !(await portBusy(p));
    if (all) return [from, from + n - 1];
  }
  throw new Error("no free port range");
}

const copyRepo = gitTemplates("crew-sdk", (dir, adapter: object | null) => {
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", root);
  if (adapter) {
    writeFileSync(join(root, "orchestrator.json"), JSON.stringify(adapter));
    git(root, "add", ".");
  }
  git(root, "commit", "-q", "--allow-empty", "-m", "init");
});

async function office(t: TestContext, script: ClaudeScript = answering(), adapter?: object) {
  const dir = realpathSync(tempDir(t, "crew-sdk-"));
  copyRepo(dir, adapter ?? null);
  const root = join(dir, "repo");

  let live: LiveAgent[] = [];
  let roots = 0;
  const herdrCalls: string[] = [];
  const herdr: AgentSource = {
    available: () => true,
    live: () => live,
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      herdrCalls.push(`createWorktree ${place.path}`);
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: `w9:p${++roots}` };
    },
    openPane: async (cwd) => { herdrCalls.push(`openPane ${cwd}`); return `w2:p${++roots}`; },
    startAgent: async (paneId, name, harness) => {
      herdrCalls.push(`startAgent ${paneId} ${name}`);
      live = [...live, { paneId, harness, sessionId: `s-${paneId}`, cwd: null, status: "idle", title: null, name }];
    },
    closePane: async (paneId) => { live = live.filter((a) => a.paneId !== paneId); },
    panes: async () => [],
    workspaces: async () => [],
    closeWorkspace: async () => {},
    removeWorktree: async (repoRoot, path) => { git(repoRoot, "worktree", "remove", "--force", path); },
  };

  const claude = scriptedClaude(script);
  const pi = new ScriptedPi();
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(dir, "s"));
  const person: Person = { executable: "/nonexistent/claude", env: { HOME: dir, PATH: "/usr/bin:/bin" }, home: dir, rules: RULES };
  let world!: World;
  const sdk = new SdkSource(sessions, {
    // A Pi session runs the scripted Pi (the part of the keeper link's spawn a Pi driver uses); a Claude one the scripted query.
    runtime: { person: async () => person, connect: async (r) => ({ ...(r.harness === "pi" ? { spawn: pi.spawn as unknown as Connection["spawn"] } : {}), detach: () => {} }), query: claude.query },
    receiptMs: 2000,
    driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 },
    release: { releaseMs: 20, pollMs: 5 },
    // As office.ts wires it.
    sessionEnv: (cwd) => world.devEnv(cwd),
  });
  t.after(() => sdk.stop());
  const preview = { on: false };
  const crew = new CrewTreeStore(dir, { piStore: join(dir, "none.json"), office: () => preview.on });
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  world = new World(db, new AgentSources(herdr, sdk), () => inbox.state(), undefined, undefined, { decisions: inbox, crew });
  const lead = { harness: "claude" as const, sessionId: "lead", cwd: root };
  const { team } = await world.createDesktopTeam(lead, { name: "Atlas" });
  /** Rule 1 of the default guide (Opus, medium effort) run in the office. */
  const inOffice = (change: (c: CrewChoice) => CrewChoice = (c) => ({ ...c, backend: "sdk" })) =>
    crew.save(((tree: CrewTree) => ({ ...tree, rules: tree.rules.map((r, i) => (i === 0 ? { ...r, use: change(r.use!) } : r)) }))(structuredClone(crew.state().tree)));
  return { dir, root, world, sdk, sessions, claude, pi, crew, team, lead, preview, herdrCalls, inOffice, inbox };
}

/** Every choice of the guide, sub-rules, backups and the fallback included, on `backend: "sdk"`, as the founder's live guide is. */
function allInOffice(crew: CrewTreeStore) {
  const tree = structuredClone(crew.state().tree);
  const sdk = (c: CrewChoice): CrewChoice => ({ ...c, backend: "sdk" });
  tree.rules[0]!.children = [{ id: "ui", when: "UI design with taste", use: { harness: "claude", model: "opus", effort: "high" }, backup: { harness: "pi", model: "openai-codex/gpt-6-astra", effort: "high" } }];
  const each = (rules: CrewTree["rules"]): CrewTree["rules"] => rules.map((r) => ({ ...r, ...(r.use ? { use: sdk(r.use) } : {}), ...(r.backup ? { backup: sdk(r.backup) } : {}), ...(r.children ? { children: each(r.children) } : {}) }));
  crew.save({ ...tree, rules: each(tree.rules), fallback: { ...sdk(tree.fallback), ...(tree.fallback.backup ? { backup: sdk(tree.fallback.backup) } : {}) } });
}

const BIN = fileURLToPath(new URL("../bin/inbox", import.meta.url));

/** The office over HTTP, and bin/inbox run against it in the lead's checkout as the lead (a desktop session), with nothing of the test runner's own session. */
async function overHttp(t: TestContext, o: Awaited<ReturnType<typeof office>>) {
  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world })) as { server: Server; port: number };
  t.after(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));
  const env: NodeJS.ProcessEnv = { ...process.env, INBOX_URL: `http://127.0.0.1:${port}` };
  for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "HERDR_PANE_ID", "PI_SESSION_FILE"]) delete env[k];
  return (...args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
    execFile(process.execPath, [BIN, ...args, "--harness", "claude", "--session", o.lead.sessionId], { env, cwd: o.root }, (err, stdout, stderr) =>
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
  });
}

test("with sessions in the office off, a rule's backend changes nothing: the member starts in herdr, and the guide says nothing of the office", async (t) => {
  const o = await office(t);
  o.inOffice();
  assert.doesNotMatch(o.crew.text({ tools: true }), /in the office/);
  // Printed for a lead with no office tools: every choice keeps herdr's command, and the guide is as it was.
  const printed = o.crew.text();
  assert.doesNotMatch(printed, /in the office|inbox crew start/);
  assert.equal(printed.split("\n").filter((l) => l.includes("Use: ")).length + 1, printed.split("\n").filter((l) => l.includes("Start: herdr agent start <name>")).length);
  const s = await o.world.startCrew(o.lead, { task: "Grind the lens.", rule: "1", writes: ["src/lens*"] });
  assert.match(s.paneId, /^w9:p\d+$/, "herdr's pane");
  assert.ok(o.herdrCalls.some((c) => c.startsWith(`startAgent ${s.paneId} crew-1`)));
  assert.equal(o.claude.attachments.length, 0, "no session in the office");
});

test("on, crew_start makes the member's worktree with no pane, starts its session there on the rule's choice with its brief, and gives it the lead's task", async (t) => {
  const o = await office(t);
  o.inOffice();
  o.preview.on = true;
  assert.match(o.crew.text({ tools: true }), /1\. When: .*\n.*Opus 5\.6, medium effort, in Claude Code, as a session in the office \(no terminal\)/);
  // A lead with no office tools reads the same: the choice's Start line is `inbox crew start`, which follows the backend too.
  const printed = o.crew.text();
  assert.match(printed, /\n1\. When: .*\n   Use: Opus 5\.6, medium effort, in Claude Code, as a session in the office \(no terminal\)[^\n]*\n   Start: inbox crew start --rule 1 --writes "<its globs>" "<task>"\n/);
  assert.doesNotMatch(printed.split("\n1. When:")[1]!.split("\n2. When:")[0]!, /herdr agent start/, "no herdr command for it");
  assert.match(printed, /\nOtherwise: .*\n   Start: herdr agent start <name> --kind /, "a choice in herdr keeps herdr's command");
  assert.match(printed, /Start the member with the command shown, with `P=\$\(inbox pane\)`/);
  assert.match(printed, /A Start line that is `inbox crew start` starts the member as a session in the office in one call: .*, so no `inbox pane` or `herdr agent prompt` for it/);

  const s = await o.world.startCrew(o.lead, { task: "Grind the lens.", rule: "1", writes: ["src/lens*", "test/lens*"] });
  assert.match(s.paneId, /^sdk:[0-9a-f]{16}$/);
  assert.deepEqual([s.name, s.harness, s.model, s.effort, s.talk, s.worktree?.path, s.worktree?.paneId], ["crew-1", "claude", "opus", "medium", 1, join(o.dir, "repo-crew-1"), null]);
  assert.ok(existsSync(join(o.dir, "repo-crew-1")));
  assert.deepEqual(o.herdrCalls.filter((c) => !c.includes(o.team.path)), [], "herdr made nothing for it: no worktree, pane or agent");

  const options = o.claude.latest().options;
  assert.equal(options.cwd, join(o.dir, "repo-crew-1"));
  assert.equal(options.model, "opus");
  assert.equal(options.effort, "medium");
  assert.match(JSON.stringify(options.systemPrompt), /You are a member of Atlas's crew/);
  const member = o.world.state().agents.find((a) => a.paneId === s.paneId)!;
  assert.deepEqual([member.teamId, member.role], [o.team.id, "member"], "the team's member, reached by the name it was started with (crew-1)");
  assert.equal(member.capabilities?.conversation, true, "its conversation is in the office");

  // The task is the lead's own message, delivered to the session once it is ready.
  await o.world.react();
  const said = o.claude.latest().inputs.map((m) => JSON.stringify(m.message.content)).join("\n");
  assert.match(said, /Grind the lens\.\\n\\nWrites: src\/lens\*, test\/lens\*/);
  assert.match(said, /your lead \(Atlas\)/);

  // Finished as a crew member in a worktree is: its session ended, then its worktree removed.
  const done = await o.world.finishCrew(o.lead, "crew-1");
  assert.ok(done.closed.some((line) => line.includes(s.paneId)), done.closed.join("; "));
  assert.equal(o.sessions.get(s.paneId.slice(4))!.state, "ended");
  assert.ok(!existsSync(join(o.dir, "repo-crew-1")));
});

test("on, a shared member runs in the office in the lead's checkout with no pane opened", async (t) => {
  const o = await office(t);
  o.inOffice();
  o.preview.on = true;
  const s = await o.world.startCrew(o.lead, { task: "Pair with me.", rule: "1", writes: ["docs/*"], shared: true });
  assert.match(s.paneId, /^sdk:/);
  assert.equal(s.worktree, null);
  assert.equal(o.claude.latest().options.cwd, o.root, "the lead's own checkout");
  assert.ok(!o.herdrCalls.some((c) => c.startsWith("openPane")));
  assert.equal(o.world.state().agents.find((a) => a.paneId === s.paneId)?.teamId, o.team.id);
});

test("a call from inside a member in the office (the CLI sends claude's session id) is that member, in a worktree or in the lead's checkout; once it ends, it is not", async (t) => {
  const o = await office(t);
  o.inOffice();
  o.preview.on = true;
  const apart = await o.world.startCrew(o.lead, { task: "Grind the lens.", rule: "1", writes: ["src/lens*"] });
  const beside = await o.world.startCrew(o.lead, { task: "Pair with me.", rule: "1", writes: ["docs/*"], shared: true });
  const raw = (handle: string) => o.sdk.session(handle)!.sessionId!;
  for (const [s, cwd] of [[apart, join(o.dir, "repo-crew-1")], [beside, o.root]] as const) {
    const member = o.world.state().agents.find((a) => a.paneId === s.paneId)!;
    assert.equal(o.world.resolve({ harness: "claude", sessionId: raw(s.paneId), cwd }).id, member.id, `${s.name} (${cwd})`);
  }
  assert.throws(() => o.world.resolve({ harness: "codex", sessionId: raw(apart.paneId), cwd: join(o.dir, "repo-crew-1") }), /does not know this session/, "another harness's id is not it");

  const gone = raw(apart.paneId);
  await o.world.finishCrew(o.lead, apart.name);
  assert.throws(() => o.world.resolve({ harness: "claude", sessionId: gone, cwd: join(o.dir, "repo-crew-1") }), /does not know this session/);
});

test("a member in the office gets its crew worktree's dev server port, as herdr's pane does; one in the lead's checkout gets none", async (t) => {
  const range = await freeRange();
  const o = await office(t, answering(), { devServer: { ports: range, env: "SIM_DEV_PORT", command: "npm run dev" } });
  o.inOffice();
  o.preview.on = true;
  const s = await o.world.startCrew(o.lead, { task: "Serve the page.", rule: "1", writes: ["src/*"] });
  const port = s.worktree!.devServer!.port;
  assert.ok(port >= range[0] && port <= range[1]);
  const env = o.claude.latest().options.env!;
  assert.equal(env.SIM_DEV_PORT, String(port));
  assert.equal(env.HOME, o.dir, "beside the person's own environment");
  const shared = await o.world.startCrew(o.lead, { task: "Pair.", rule: "1", writes: ["docs/*"], shared: true });
  assert.equal(o.claude.latest().options.env!.SIM_DEV_PORT, undefined, `${shared.name} works in the lead's checkout, which holds no crew port`);
});

test("a session that does not start is said, with its worktree left for crew_finish and nothing running", async (t) => {
  const o = await office(t, { init: "fail" });
  o.inOffice();
  o.preview.on = true;
  await assert.rejects(o.world.startCrew(o.lead, { task: "Grind.", rule: "1", writes: ["src/*"] }), (e: { status: number; message: string }) =>
    e.status === 502 && e.message.includes(`the worktree ${join(o.dir, "repo-crew-1")} is made, but no member is running in it: inbox crew finish crew-1 removes it`) && /the office could not start its session/.test(e.message));
  assert.deepEqual(o.sdk.live(), []);
  assert.ok(!o.herdrCalls.some((c) => c.startsWith("startAgent")), "and nothing started in herdr instead");
  // A lead on talk v2 is named its tool instead of the CLI's word.
  o.world.messages.setTalk(o.world.resolve(o.lead), 2);
  await assert.rejects(o.world.startCrew(o.lead, { task: "Grind.", rule: "1", writes: ["src/*"] }), (e: { message: string }) =>
    e.message.includes(`the worktree ${join(o.dir, "repo-crew-2")} is made, but no member is running in it: crew_finish crew-2 removes it`));
});

test("the founder's switch to the other harness starts the rule's backup, which runs in herdr", async (t) => {
  const o = await office(t);
  o.inOffice();
  o.preview.on = true;
  o.crew.save({ ...structuredClone(o.crew.state().tree), mode: "pi" });
  const s = await o.world.startCrew(o.lead, { task: "Think.", rule: "1", writes: ["src/*"] });
  assert.deepEqual([s.harness, s.paneId.startsWith("w9:")], ["pi", true]);
  assert.equal(o.claude.attachments.length, 0);
});

test("on, a Pi rule's member runs in the office on the person's pi, from the flags herdr would give it, and gets the lead's task", async (t) => {
  const o = await office(t);
  const tree = structuredClone(o.crew.state().tree);
  o.crew.save({ ...tree, rules: tree.rules.map((r, i) => (i === 0 ? { ...r, use: { harness: "pi", model: "openai-codex/gpt-6-luna", effort: "high", backend: "sdk" }, backup: r.use! } : r)) });
  o.preview.on = true;
  const s = await o.world.startCrew(o.lead, { task: "Think it through.", rule: "1", writes: ["src/*"] });
  assert.equal(s.harness, "pi");
  assert.match(s.paneId, /^sdk:[0-9a-f]{16}$/);
  assert.ok(!o.herdrCalls.some((c) => c.startsWith("startAgent")), "nothing started in herdr");
  assert.equal(o.claude.attachments.length, 0, "not on claude");
  const args = o.pi.spawns[0]!.args;
  assert.equal(o.pi.spawns[0]!.cwd, join(o.dir, "repo-crew-1"));
  assert.deepEqual(args.slice(args.indexOf("--model"), args.indexOf("--model") + 2), ["--model", "openai-codex/gpt-6-luna:high"]);
  assert.match(args[args.indexOf("--append-system-prompt") + 1]!, /Atlas/, "the member's brief");
  assert.deepEqual(o.sdk.live().map((l) => [l.paneId, l.harness, l.status]), [[s.paneId, "pi", "idle"]]);
  const member = o.world.state().agents.find((a) => a.paneId === s.paneId)!;
  assert.deepEqual([member.teamId, member.role, member.capabilities?.conversation], [o.team.id, "member", true]);
  await o.world.react();
  await until(() => o.pi.commands("prompt").some((p) => /Think it through\.\n\nWrites: src\/\*/.test(String(p.message))), "the lead's task to reach Pi");
  assert.equal(o.sdk.handleOf("pi", o.pi.sessionFile), s.paneId, "the session's own calls, by its file, are this member");
});

test("the guide refuses a backend on a lead's choice without the office's tools, on a harness the office cannot run, or one it does not know; with the office's tools it is a choice", () => {
  const catalog = crewCatalog("/nonexistent/models.json");
  const tree = structuredClone(new CrewTreeStore("/nonexistent").state().tree) as CrewTree;
  assert.deepEqual(validateCrewTree({ ...tree, rules: tree.rules.map((r, i) => (i === 0 ? { ...r, use: { ...r.use!, backend: "sdk" } } : r)) }, catalog), [], "a crew member's Claude choice may run in the office");
  const problems = (change: (t: CrewTree) => CrewTree) => validateCrewTree(change(structuredClone(tree)), catalog).map((p) => `${p.path}: ${p.message}`);
  assert.deepEqual(problems((x) => ({ ...x, lead: { ...x.lead, use: { ...x.lead.use, backend: "sdk" } } })), ["lead.use.backend: a lead runs in the office only with the office's tools: set talk 2, or leave backend out"]);
  assert.deepEqual(problems((x) => ({ ...x, lead: { ...x.lead, use: { ...x.lead.use, talk: 2, backend: "sdk" } } })), [], "a lead's Claude choice on talk v2 may run in the office, in its seat");
  assert.deepEqual(problems((x) => ({ ...x, fallback: { ...x.fallback, backup: { ...x.fallback.backup, backend: "sdk" } } })), [], "a Pi choice may run in the office too");
  // A lead runs in the office only on a harness that seats a lead there: Pi runs crew members in the office, not leads.
  assert.deepEqual(problems((x) => ({ ...x, lead: { ...x.lead, backup: { ...x.lead.backup, talk: 2, backend: "sdk" } } })), ["lead.backup.backend: a lead on Pi runs only in a terminal so far: leave backend out"]);
  const piLead: CrewChoice = { harness: "pi", model: "openai-codex/gpt-6-luna", effort: "high", talk: 2, backend: "sdk" };
  assert.equal(startedChoice(piLead, catalog, true).backend, "sdk", "a crew member on it runs in the office");
  assert.equal(startedChoice(piLead, catalog, true, true).backend, undefined, "a lead on it starts in a terminal, whatever a hand-edited file says");
  assert.equal(startedChoice({ ...piLead, harness: "claude", model: "opus" }, catalog, true, true).backend, "sdk");
  const terminalOnly = { harnesses: catalog.harnesses.map((h) => (h.id === "pi" ? { ...h, office: false } : h)) };
  assert.deepEqual(validateCrewTree({ ...tree, fallback: { ...tree.fallback, backup: { ...tree.fallback.backup, backend: "sdk" } } }, terminalOnly).map((p) => `${p.path}: ${p.message}`),
    ["fallback.backup.backend: Pi runs only in a terminal so far: leave backend out"], "a harness the office cannot run");
  assert.deepEqual(problems((x) => ({ ...x, fallback: { ...x.fallback, talk: 2, backend: "sdk" } })), [], "on talk v2 too: the office gives the session its tools there");
  assert.deepEqual(problems((x) => ({ ...x, fallback: { ...x.fallback, backend: "cloud" as "sdk" } })), ["fallback.backend: backend is sdk (a session the office runs) or left out (a terminal)"]);
});

test("inbox crew start, the Start line the guide prints for a choice in the office, starts it there as printed: worktree, session and task in one call, no herdr; inbox crew finish ends it", async (t) => {
  const o = await office(t);
  o.inOffice();
  o.preview.on = true;
  const inbox = await overHttp(t, o);
  const guide = await inbox("crew");
  assert.equal(guide.code, 0, guide.out);
  const line = guide.out.split("\n").find((l) => l.startsWith("   Start: inbox crew start"))!;
  assert.equal(line, `   Start: inbox crew start --rule 1 --writes "<its globs>" "<task>"`);
  // Run as printed, its placeholders filled in, with the worktree named.
  const words = ["crew", "start", "--rule", "1", "--writes", "src/lens*,test/lens*", "--slug", "lens", "Grind the lens."];
  const started = await inbox(...words);
  assert.equal(started.code, 0, started.out);
  const member = o.world.state().agents.find((a) => a.name === "lens" || a.cwd === join(o.dir, "repo-lens"))!;
  const handle = member.paneId!;
  assert.match(handle, /^sdk:[0-9a-f]{16}$/);
  const lines = started.out.trim().split("\n");
  assert.equal(lines[0], `Started lens as a session in the office (handle ${handle}): opus, medium effort, in claude.`);
  assert.match(lines[1]!, new RegExp(`^It works in worktree ${join(o.dir, "repo-lens")} on branch worktree-lens from main, one of your team's; inbox pane finish lens removes it once its work has landed\\.$`));
  assert.match(lines[2]!, /^Its task went as your message on thread \S+, with its Writes line, delivered once it is ready: no herdr agent prompt\.$/);
  assert.equal(lines[3], "inbox say lens reaches it; once its work has landed, inbox crew finish lens.");
  assert.deepEqual([member.teamId, member.role], [o.team.id, "member"]);
  assert.deepEqual(o.herdrCalls.filter((c) => !c.includes(o.team.path)), [], "herdr made nothing for it");
  await o.world.react();
  const said = o.claude.latest().inputs.map((m) => JSON.stringify(m.message.content)).join("\n");
  assert.match(said, /Grind the lens\.\\n\\nWrites: src\/lens\*, test\/lens\*/, "its task, once, as the lead's message");

  const finished = await inbox("crew", "finish", "lens");
  assert.equal(finished.code, 0, finished.out);
  assert.equal(o.sessions.get(handle.slice(4))!.state, "ended");
  assert.ok(!existsSync(join(o.dir, "repo-lens")));
});

test("inbox crew start with sessions in the office off starts the same rule in herdr; --shared in the office runs in the lead's checkout and inbox crew finish ends it; a wrong call is refused before anything starts", async (t) => {
  const o = await office(t);
  o.inOffice();
  const inbox = await overHttp(t, o);
  const off = await inbox("crew", "start", "--rule", "1", "--writes", "src/a*", "Grind.");
  assert.equal(off.code, 0, off.out);
  assert.match(off.out, /^Started crew-1 in herdr \(pane w9:p\d+\): opus, medium effort, in claude\.\n/, "what the guide says now: herdr, with the preview off");
  assert.ok(o.herdrCalls.some((c) => c.startsWith("startAgent w9:p") && c.endsWith(" crew-1")));
  assert.equal(o.claude.attachments.length, 0);

  o.preview.on = true;
  const shared = await inbox("crew", "start", "--rule", "1", "--writes", "docs/*", "--shared", "Pair with me.");
  assert.equal(shared.code, 0, shared.out);
  const name = shared.out.match(/^Started (\S+) as a session in the office \(handle (sdk:[0-9a-f]+)\)/)!;
  assert.ok(name, shared.out);
  assert.match(shared.out, /\nIt works in your own checkout, shared with you\.\n/);
  assert.equal(o.claude.latest().options.cwd, o.root);
  const done = await inbox("crew", "finish", name[1]!);
  assert.equal(done.code, 0, done.out);
  assert.equal(o.sessions.get(name[2]!.slice(4))!.state, "ended");
  assert.ok(existsSync(o.root), "the lead's checkout stays");

  const before = o.world.state().agents.length;
  const refused = async (args: string[], message: RegExp) => {
    const r = await inbox("crew", "start", ...args);
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, message);
  };
  await refused(["--writes", "src/*", "Grind."], /inbox crew start needs the rule, the member's files and its task/);
  await refused(["--rule", "1", "Grind."], /inbox crew start needs the rule, the member's files and its task/);
  await refused(["--rule", "1", "--writes", "src/*"], /inbox crew start needs the rule, the member's files and its task/);
  await refused(["--rule", "1", "--writes", "src/*", "--slug", "x", "--shared", "Grind."], /--slug names a worktree of its own, and --shared starts the member in your checkout: pick one/);
  await refused(["--rule", "9", "--writes", "src/*", "Grind."], /the crew guide has no rule 9: pick one it numbers/);
  assert.equal(o.world.state().agents.length, before, "nothing started");
});

test("a v1 lead's brief is right for both starts: inbox crew start where the guide shows it, with its task given, and herdr agent prompt only for a member herdr started", () => {
  for (const [kind, brief] of [["first mate", firstMate("")], ["standing lead", standingLead("")]] as const) {
    assert.match(brief, /Where `inbox crew` shows a choice's Start line as `inbox crew start`, that one command does all of this instead, in the office: the worktree \(`--slug <name>` names it\), the member, and its task\./, kind);
    assert.match(brief, /`herdr agent prompt <name> "<task>"` gives a member herdr started its task; one `inbox crew start` started already has it, with its Writes line\./, kind);
    assert.doesNotMatch(brief, /gives it its task|start a crew member for each in herdr/, `${kind}: nothing says every member is herdr's or is prompted`);
    assert.match(brief, /`inbox crew finish <name>`, which also ends one in the office/, kind);
  }
  assert.match(firstMate(""), /\(or `inbox crew start --shared`\) opens its pane in this worktree instead/);
  assert.doesNotMatch(standingLead(""), /--shared`\)/, "a standing team's main checkout takes no member");
});

test("with every choice in the office, as the founder's guide is, every Start line is inbox crew start by its rule's number, and no herdr command or inbox pane is left; off, every one is herdr's again", async (t) => {
  const o = await office(t);
  allInOffice(o.crew);
  o.preview.on = true;
  const on = o.crew.text();
  const starts = on.split("\n").filter((l) => l.includes("Start: "));
  assert.deepEqual(starts.map((l) => l.trim()), ["1", "1.1", "2", "3", "otherwise"].map((n) => `Start: inbox crew start --rule ${n} --writes "<its globs>" "<task>"`));
  assert.match(starts[1]!, /^ {6}Start: /, "a sub-rule's beneath its rule");
  assert.doesNotMatch(on, /herdr agent start|P=\$\(inbox pane\)/);
  assert.match(on, /Each Start line here is `inbox crew start`, which starts the member as a session in the office in one call/);
  // Each printed rule is one inbox crew start takes, Pi's included, and it runs in the office.
  const pi = await o.world.startCrew(o.lead, { task: "Review.", rule: "2", writes: ["docs/*"] });
  assert.deepEqual([pi.harness, pi.paneId.startsWith("sdk:")], ["pi", true]);
  const sub = await o.world.startCrew(o.lead, { task: "Style it.", rule: "1.1", writes: ["src/ui/*"] });
  assert.deepEqual([sub.model, sub.effort, sub.paneId.startsWith("sdk:")], ["opus", "high", true]);

  o.preview.on = false;
  const off = o.crew.text();
  assert.doesNotMatch(off, /inbox crew start|in the office/);
  assert.equal((off.match(/Start: herdr agent start <name>/g) ?? []).length, 5);
  const herdr = await o.world.startCrew(o.lead, { task: "Build.", rule: "otherwise", writes: ["src/*"] });
  assert.match(herdr.paneId, /^w9:p\d+$/, "and the start follows: herdr");
});
