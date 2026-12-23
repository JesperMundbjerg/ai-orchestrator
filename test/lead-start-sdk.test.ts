// A team's lead started as a session the office runs itself (agent-talk step 14, second part): the crew guide's lead choice
// with `backend: "sdk"`, which the guide takes only on talk v2, is followed while sessions in the office are turned on in
// Settings, and only then. A project's worktree is made with no pane and its lead's session starts there in its lead seat
// (seats.ts) with its brief and the office's tools; a standing team's lead starts so in the repository's main checkout. Off,
// the lead starts in herdr as before. herdr is a fake that makes worktrees with git; claude is the scripted stand-in.

import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { AgentSources } from "../src/server/agent-sources.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { openDatabase } from "../src/server/db.ts";
import { InboxError } from "../src/server/errors.ts";
import { Inbox } from "../src/server/inbox.ts";
import { leadPrefixV2 } from "../src/server/leadrole.ts";
import { type Person, SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { DYNAMIC_BOUNDARY } from "../src/server/seats.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { CrewTree } from "../src/shared/crewtree.ts";
import { LEAD_TOOLS } from "../src/shared/lead-seat.ts";
import { git, noPresence, tempDir } from "./helpers.ts";
import { answering, type ClaudeScript, scriptedClaude } from "./scripted-claude.ts";

const RULES = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };

function office(t: TestContext, script: ClaudeScript = answering()) {
  const dir = realpathSync(tempDir(t, "lead-sdk-"));
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", root);
  git(root, "commit", "-q", "--allow-empty", "-m", "init");

  let live: LiveAgent[] = [];
  let panes = 0;
  const herdrCalls: string[] = [];
  const herdr: AgentSource = {
    available: () => true,
    live: () => live,
    prompt: async (paneId, text) => { herdrCalls.push(`prompt ${paneId} ${text}`); },
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      herdrCalls.push(`createWorktree ${place.path}`);
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: `w9:p${++panes}` };
    },
    openPane: async (cwd) => { herdrCalls.push(`openPane ${cwd}`); return `w2:p${++panes}`; },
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
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sessions = new SdkSessions(db, join(dir, "s"));
  const person: Person = { executable: "/nonexistent/claude", env: { HOME: dir, PATH: "/usr/bin:/bin" }, home: dir, rules: RULES };
  let world!: World;
  const sdk = new SdkSource(sessions, {
    runtime: { person: async () => person, connect: async () => ({ detach: () => {} }), query: claude.query },
    receiptMs: 2000,
    driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 },
    release: { releaseMs: 20, pollMs: 5 },
    sessionEnv: (cwd) => world.devEnv(cwd),
  });
  t.after(() => sdk.stop());
  const preview = { on: false };
  const crew = new CrewTreeStore(dir, { piStore: join(dir, "none.json"), office: () => preview.on });
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  world = new World(db, new AgentSources(herdr, sdk), () => inbox.state(), undefined, undefined, { decisions: inbox, crew });
  /** The guide's lead choice (Claude) on talk v2, run in the office. */
  const leadInOffice = () => {
    const tree = structuredClone(crew.state().tree) as CrewTree;
    crew.save({ ...tree, lead: { ...tree.lead, use: { ...tree.lead.use!, harness: "claude", talk: 2, backend: "sdk" } } });
  };
  const leadOf = (teamId: string) => world.state().agents.find((a) => a.teamId === teamId && a.role === "lead");
  const said = () => claude.latest().inputs.map((m) => JSON.stringify(m.message.content)).join("\n");
  return { dir, root, world, sdk, sessions, claude, crew, preview, herdrCalls, leadInOffice, leadOf, said };
}

test("with sessions in the office off, the lead choice's backend changes nothing: a project's lead starts in herdr, on v2", async (t) => {
  const o = office(t);
  o.leadInOffice();
  const team = await o.world.createTeam({ name: "Orbit", purpose: "Grind the lens.", repository: o.root });
  assert.ok(o.herdrCalls.some((c) => c.startsWith("createWorktree ")), o.herdrCalls.join("; "));
  const lead = o.leadOf(team.id)!;
  assert.match(lead.paneId ?? "", /^w9:p\d+$/, "herdr's pane");
  assert.equal(o.claude.attachments.length, 0, "no session in the office");
  assert.equal(o.world.messages.talkOf(lead.id), 2, "the choice's talk is still followed");
});

test("on, a project's lead starts in the office in its seat: its worktree with no pane, its brief and the office's tools, v2, and its first task", async (t) => {
  const o = office(t);
  o.leadInOffice();
  o.preview.on = true;
  const team = await o.world.createTeam({ name: "Orbit", purpose: "Grind the lens.", repository: o.root });
  assert.deepEqual(o.herdrCalls, [], "herdr made nothing: no worktree, pane or agent");
  assert.ok(team.path && existsSync(team.path), "the worktree is made by git");
  assert.equal(git(team.path, "branch", "--show-current").trim(), team.branch);

  const lead = o.leadOf(team.id)!;
  assert.match(lead.paneId ?? "", /^sdk:[0-9a-f]{16}$/, "the team's lead is the office's session");
  assert.equal(lead.capabilities?.conversation, true);
  assert.equal(o.world.messages.talkOf(lead.id), 2, "it reads v2 from its start");

  const options = o.claude.latest().options;
  assert.equal(options.cwd, team.path);
  const parts = options.systemPrompt as string[];
  assert.deepEqual([parts[0], parts[1]], [leadPrefixV2(), DYNAMIC_BOUNDARY], "what every lead is told, then the cache boundary");
  assert.match(parts[2]!, /^You run the project "Orbit", working in this worktree/);
  assert.deepEqual(options.tools, LEAD_TOOLS);
  assert.equal(options.permissionMode, "dontAsk");
  assert.deepEqual((options.mcpServers?.office as { args: string[] }).args, ["mcp", "--handle", lead.paneId], "the office's tools, bound to it by its handle");

  await o.world.react();
  assert.match(o.said(), /Start on the project: Grind the lens\./, "its first task goes to the session");
});

test("on, a standing team's lead starts in the office in the main checkout it reads, in its seat on v2; herdr opens no pane", async (t) => {
  const o = office(t);
  o.leadInOffice();
  o.preview.on = true;
  const team = await o.world.createTeam({ name: "Docs", purpose: "Keep the docs true.", repository: o.root, standing: true });
  assert.deepEqual(o.herdrCalls, []);
  const lead = o.leadOf(team.id)!;
  assert.match(lead.paneId ?? "", /^sdk:/);
  assert.equal(o.world.messages.talkOf(lead.id), 2);
  const options = o.claude.latest().options;
  assert.equal(options.cwd, o.root);
  const parts = options.systemPrompt as string[];
  assert.equal(parts[0], leadPrefixV2(), "the same bytes as a project's lead");
  assert.match(parts[2]!, /^You lead the standing team "Docs"/);
  await o.world.react();
  assert.match(o.said(), /Start on the team's work: Keep the docs true\./);
});

test("a lead whose session does not start in the office is said, and nothing runs: a project keeps its worktree, a standing team is not made", async (t) => {
  const o = office(t, { init: "fail" });
  o.leadInOffice();
  o.preview.on = true;
  await assert.rejects(o.world.createTeam({ name: "Orbit", purpose: "Grind the lens.", repository: o.root }),
    (err: unknown) => err instanceof InboxError && err.status === 502 && /no first mate is running in it \(the office could not start its session.*Finish the project, then start it again with New project\./s.test(err.message));
  assert.equal(o.sessions.live().length, 0, "the office's record of it is closed");
  assert.ok(existsSync(join(o.dir, "repo-orbit")), "the worktree stays, for a lead started there or the project finished");

  await assert.rejects(o.world.createTeam({ name: "Docs", repository: o.root, standing: true }),
    (err: unknown) => err instanceof InboxError && err.status === 502 && /Docs was not made: .*the office could not start its session/.test(err.message));
  assert.ok(!o.world.state().teams.some((x) => x.name === "Docs"), "no team");
  assert.equal(o.sessions.live().length, 0);
  assert.deepEqual(o.herdrCalls, [], "and nothing in herdr");
});
