// Moving a crew member to another team (`inbox crew move NAME --to TEAM`, `POST /api/agent/crew/move`; the founder's team
// choice on its card): the member goes with its crew worktree, in one transaction, and nothing on disk or in herdr is
// touched. herdr is a fake here (its `createWorktree` makes the worktree with git, as herdr does); no real pane or agent runs.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { createAgentClient } from "../src/shared/agent-client.ts";
import type { SessionInput, WorldAgent } from "../src/shared/types.ts";
import { git, gitTemplate, listenMade, noPresence, tempDir } from "./helpers.ts";

const BIN = fileURLToPath(new URL("../bin/inbox", import.meta.url));
const desktop = (cwd: string, sessionId: string): SessionInput => ({ harness: "claude", sessionId, cwd });
const claude = (paneId: string, cwd: string): LiveAgent => ({ paneId, harness: "claude", sessionId: `s-${paneId}`, cwd, status: "idle", title: null, name: null });
type Refused = Error & { status?: number; code?: string };

const copyRepos = gitTemplate("crew-move", (dir) => {
  for (const name of ["repo", "far"]) {
    git(dir, "init", "-q", "-b", "main", name);
    git(join(dir, name), "commit", "-q", "--allow-empty", "-m", "init");
  }
});

/**
 * Atlas and Visuals, two projects of one repository each led by a desktop session in its main checkout; Elsewhere, a
 * project of another repository; an office with a fake herdr and a crew guide. Each team lands its own way.
 */
async function office(t: TestContext) {
  const dir = tempDir(t, "crew-move-");
  copyRepos(dir);
  const root = join(dir, "repo");
  const far = join(dir, "far");
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const crew = new CrewTreeStore(dir, { piStore: join(dir, "none.json"), office: () => false });
  let live: LiveAgent[] = [];
  let roots = 0;
  const typed: Array<{ paneId: string; text: string }> = [];
  const closed: string[] = [];
  const cwdOf = new Map<string, string>();
  const source: AgentSource = {
    available: () => true,
    live: () => live,
    prompt: async (paneId, text) => { typed.push({ paneId, text }); },
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      const paneId = `w9:p${++roots}`;
      cwdOf.set(paneId, place.path);
      return { paneId };
    },
    openPane: async (cwd) => {
      const paneId = `w2:p${++roots}`;
      cwdOf.set(paneId, cwd);
      return paneId;
    },
    startAgent: async (paneId, name, harness) => { live = [...live, { ...claude(paneId, cwdOf.get(paneId) ?? root), harness, name }]; },
    closePane: async (paneId) => {
      closed.push(paneId);
      live = live.filter((a) => a.paneId !== paneId);
    },
    removeWorktree: async () => {},
  };
  const world = new World(db, source, () => inbox.state(), undefined, undefined, { decisions: inbox, crew });
  const lead = desktop(root, "atlas-lead");
  const visualsLead = desktop(root, "visuals-lead");
  const { team: atlas } = await world.createDesktopTeam(lead, { name: "Atlas" });
  const { team: visuals } = await world.createDesktopTeam(visualsLead, { name: "Visuals" });
  const { team: elsewhere } = await world.createDesktopTeam(desktop(far, "far-lead"), { name: "Elsewhere" });
  world.updateTeam(atlas.id, { mergeInstruction: "land-atlas <checkout> <sha>" });
  world.updateTeam(visuals.id, { mergeInstruction: "land-visuals <checkout> <sha>" });
  const leadOf = (teamId: string) => world.state().agents.find((a) => a.teamId === teamId && a.role === "lead")!;
  const notices = (agentId: string) => (db.prepare(`SELECT m.text FROM messages m JOIN message_deliveries d ON d.message_id = m.id
    WHERE m.from_office = 1 AND d.agent_id = ? ORDER BY m.rowid`).all(agentId) as Array<{ text: string }>).map((r) => r.text);
  return {
    dir, root, far, db, inbox, world, atlas, visuals, elsewhere, lead, visualsLead, leadOf, notices, typed, closed,
    agentIn: (paneId: string) => world.state().agents.find((a) => a.paneId === paneId)!,
    status: (paneId: string, status: LiveAgent["status"]) => { live = live.map((a) => (a.paneId === paneId ? { ...a, status } : a)); },
    /** The member stops running (its pane gone) and later runs again in the same pane. */
    stop: (paneId: string) => { const was = live.find((a) => a.paneId === paneId)!; live = live.filter((a) => a !== was); return () => { live = [...live, was]; }; },
    team: (id: string) => world.state().teams.find((x) => x.id === id)!,
  };
}

/** Runs bin/inbox in `cwd` against the office, as the session given, with nothing of the test runner's own session. */
const cli = (base: string, cwd: string, args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
  const env: NodeJS.ProcessEnv = { ...process.env, INBOX_URL: base };
  for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "HERDR_PANE_ID", "PI_SESSION_FILE"]) delete env[k];
  execFile(process.execPath, [BIN, ...args], { env, cwd }, (err, stdout, stderr) => resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
});

test("inbox crew move takes a member with its crew worktree to another team: shown there, its new lead messages, sees and finishes it, the old lead cannot, and its brief, deliveries and reports follow; nothing on disk or in herdr changes", async (t) => {
  const o = await office(t);
  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world })) as { server: Server; port: number };
  t.after(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));
  const base = `http://127.0.0.1:${port}`;
  const s = await o.world.startCrew(o.lead, { task: "Grind the lens.", rule: "1", writes: ["src/lens.ts"], slug: "lens" });
  await o.world.react();
  const tree = s.worktree!.path;
  const member = o.agentIn(s.paneId);
  const [atlasLead, visualsLead] = [o.leadOf(o.atlas.id), o.leadOf(o.visuals.id)];
  writeFileSync(join(tree, "wip.txt"), "half done\n");
  // Said while it works, so still on its way when it moves.
  o.status(s.paneId, "working");
  o.world.messages.say(atlasLead, { to: member.name, text: "Also check the bevel." });

  const moved = await cli(base, o.root, ["crew", "move", "LENS", "--to", "visuals", "--harness", "claude", "--session", "atlas-lead"]);
  assert.equal(moved.code, 0, moved.out);
  assert.equal(moved.out.trim(), `${member.name} is now on Visuals, led by ${visualsLead.name}, with the crew worktree ${tree} (branch worktree-lens): nothing on disk or in herdr changed, and its conversation goes on. Told: ${member.name}, ${visualsLead.name}.`);

  // Shown on Visuals in the office, its crew worktree with it, and on Atlas no more.
  const now = o.world.snapshot();
  assert.equal(now.agents.find((a) => a.id === member.id)?.teamId, o.visuals.id);
  assert.equal(now.agents.find((a) => a.id === member.id)?.role, "member");
  assert.deepEqual(o.team(o.visuals.id).crewWorktrees, [{ path: tree, devPort: null }]);
  assert.deepEqual(o.team(o.atlas.id).crewWorktrees, []);
  // Nothing on disk or in herdr: its pane runs, its worktree, branch and uncommitted file are as they were.
  assert.deepEqual(o.closed, []);
  assert.equal(o.agentIn(s.paneId).id, member.id, "the same agent in the same pane");
  assert.equal(readFileSync(join(tree, "wip.txt"), "utf8"), "half done\n");
  assert.equal(git(tree, "rev-parse", "--abbrev-ref", "HEAD"), "worktree-lens");

  // Told by the office in one line each: the member and its new lead; the old lead asked, and read the answer.
  assert.deepEqual(o.notices(member.id), [`You are now on Visuals, led by ${visualsLead.name}: ${atlasLead.name} moved you there with your crew worktree lens, left as it is. Report to ${visualsLead.name} from now on; \`${o.notices(member.id)[0]!.match(/`(\S*inbox) team`/)![1]} team\` shows your new team and how its work lands.`]);
  assert.deepEqual(o.notices(visualsLead.id), [`${member.name} joins your crew from Atlas with the crew worktree lens (branch worktree-lens), moved by ${atlasLead.name}: yours to message, finish and land from now on.`]);
  assert.deepEqual(o.notices(atlasLead.id), []);

  // What was on its way is delivered, the old lead now another team's lead; the new lead's message is its lead's.
  o.status(s.paneId, "idle");
  await o.world.react();
  const toMember = () => o.typed.filter((x) => x.paneId === s.paneId).map((x) => x.text);
  assert.ok(toMember().some((x) => x.includes(`${atlasLead.name} (lead, Atlas), just now · not founder approval:\nAlso check the bevel.`)), toMember().join("\n---\n"));
  o.world.messages.say(visualsLead, { to: member.name, text: "Welcome aboard." });
  await o.world.react();
  assert.ok(toMember().some((x) => x.startsWith(`[office · ${visualsLead.name}, your lead (Visuals)`) && x.endsWith("Welcome aboard.")), toMember().join("\n---\n"));

  // Its brief names Visuals, its first mate and how Visuals lands; the new lead's lists it as crew.
  const brief = JSON.stringify(o.world.brief(desktop(tree, `s-${s.paneId}`)));
  assert.match(brief, /Project: Visuals/);
  assert.match(brief, new RegExp(`${visualsLead.name} is its first mate`));
  assert.match(brief, /land-visuals/);
  assert.doesNotMatch(brief, /land-atlas|Project: Atlas/);
  const onIt = (session: SessionInput) => JSON.stringify(o.world.brief(session)).match(/On it: [^"\\]*/)?.[0] ?? "";
  assert.equal(onIt(o.visualsLead), `On it: ${member.name} (herdr lens): idle.`);
  assert.doesNotMatch(onIt(o.lead), new RegExp(`\\b${member.name}\\b`));

  // Its report goes to its new lead, and only to it.
  const report = o.world.messages.report(o.agentIn(s.paneId), { status: "progress", changed: [], why: "Halfway through the grind.", verified: [] });
  assert.deepEqual(report.deliveries.map((d) => d.agentId), [visualsLead.id]);

  // The old lead cannot finish it; the new lead can, once its work is out of the way.
  await assert.rejects(o.world.finishCrew(o.lead, "lens"), (err: Refused) => err.status === 404 && err.code === "not_crew_worktree");
  await assert.rejects(o.world.finishCrew(o.visualsLead, "lens"), (err: Refused) => err.status === 409 && /uncommitted/.test(err.message), "its own crew's refusal: work not landed");
  rmSync(join(tree, "wip.txt"));
  const done = await o.world.finishCrew(o.visualsLead, "lens");
  assert.deepEqual([o.closed, done.closed.length], [[s.paneId], 1], "its pane closed by the new lead's finish");
  assert.ok(!existsSync(tree), "the new lead's finish removed it");
});

test("a move is refused, with nothing moved, for someone not the lead, someone not its crew, a lead, a member without a crew worktree of its own, another repository's team, its own team and a team that is not there", async (t) => {
  const o = await office(t);
  const s = await o.world.startCrew(o.lead, { task: "Grind.", rule: "1", writes: ["src/lens.ts"], slug: "lens" });
  const shared = await o.world.startCrew(o.lead, { task: "Pair.", rule: "3", writes: ["src/pair.ts"], shared: true });
  const theirs = await o.world.startCrew(o.visualsLead, { task: "Paint.", rule: "3", writes: ["src/paint.ts"], slug: "paint" });
  const mate = desktop(o.atlas.path, "mate");
  o.world.hello(mate);
  // A lane: a worktree someone added to Atlas, with a session working in it.
  const lane = join(o.dir, "repo-lane");
  git(o.root, "worktree", "add", "-q", "-b", "lane", lane);
  o.world.addWorktree(o.atlas.id, lane);
  const laner = o.world.hello(desktop(lane, "laner"));
  const [atlasLead, visualsLead] = [o.leadOf(o.atlas.id), o.leadOf(o.visuals.id)];
  const refused = (session: SessionInput, member: string, to: string, status: number, code: string, message: RegExp) =>
    assert.throws(() => o.world.moveCrew(session, member, to), (err: Refused) => err.status === status && err.code === code && message.test(err.message), `${member} --to ${to}`);

  refused(mate, "lens", "Visuals", 403, "not_lead", /only Atlas's lead moves its crew/);
  const painter = o.agentIn(theirs.paneId).name;
  refused(o.lead, painter, "Atlas", 403, "not_your_crew", new RegExp(`${painter} is not your crew: it is on Visuals`));
  refused(o.lead, "paint", "Atlas", 403, "not_your_crew", new RegExp(`${painter} is not your crew`));
  refused(o.lead, "repo-paint", "Atlas", 403, "not_your_crew", /repo-paint is not your crew: it is Visuals's crew worktree/);
  refused(o.lead, "nobody", "Visuals", 404, "not_your_crew", /nobody is not one of Atlas's crew; they are /);
  refused(o.lead, atlasLead.name, "Visuals", 409, "lead_not_moved", /that is you: a lead is not moved/);
  refused(o.lead, visualsLead.name, "Visuals", 409, "lead_not_moved", new RegExp(`${visualsLead.name} leads Visuals: a lead is not moved`));
  refused(o.lead, o.agentIn(shared.paneId).name, "Visuals", 409, "not_crew_worktree", /not in a crew worktree of its own/);
  refused(o.lead, laner.name, "Visuals", 409, "not_crew_worktree", new RegExp(`${laner.name} works in ${lane}, not in a crew worktree of its own`));
  refused(o.lead, "lens", "Elsewhere", 409, "other_repository", new RegExp(`lens is a worktree of ${o.root}, and Elsewhere works in ${o.far}`));
  refused(o.lead, "lens", "atlas", 409, "same_team", new RegExp(`${o.agentIn(s.paneId).name} is already on Atlas`));
  refused(o.lead, "lens", "Nowhere", 404, "unknown_team", /there is no team called Nowhere; the teams are Atlas, Visuals, Elsewhere/);

  assert.equal(o.agentIn(s.paneId).teamId, o.atlas.id);
  assert.deepEqual(o.team(o.atlas.id).crewWorktrees?.map((c) => c.path), [s.worktree!.path]);
  assert.deepEqual(o.team(o.visuals.id).crewWorktrees?.map((c) => c.path), [theirs.worktree!.path]);
  assert.deepEqual([...o.notices(atlasLead.id), ...o.notices(visualsLead.id)], [], "nobody told of a move that did not happen");

  // Through the agent protocol a refusal keeps its status and code.
  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world })) as { server: Server; port: number };
  t.after(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));
  const client = createAgentClient({ baseUrl: `http://127.0.0.1:${port}`, session: o.lead });
  await assert.rejects(client.crewMove({ member: "lens", to: "Elsewhere" }), (err: Refused) => err.status === 409 && err.code === "other_repository");
  const ok = await client.crewMove({ member: "lens", to: o.visuals.id });
  assert.deepEqual([ok.members, ok.from.name, ok.to.name, ok.worktree, ok.branch, ok.devPort], [[o.agentIn(s.paneId).name], "Atlas", "Visuals", s.worktree!.path, "worktree-lens", null], "the team by its id");
});

test("the founder's team choice for a crew member takes its crew worktree along, and its member and both leads are told; anyone else is placed as before", async (t) => {
  const o = await office(t);
  const s = await o.world.startCrew(o.lead, { task: "Grind.", rule: "1", writes: ["src/lens.ts"], slug: "lens" });
  const member = o.agentIn(s.paneId);
  const [atlasLead, visualsLead] = [o.leadOf(o.atlas.id), o.leadOf(o.visuals.id)];

  const updated = o.world.updateAgent(member.id, { teamId: o.visuals.id });
  assert.equal(updated.teamId, o.visuals.id);
  assert.deepEqual(o.team(o.visuals.id).crewWorktrees?.map((c) => c.path), [s.worktree!.path], "the worktree went with it");
  assert.deepEqual(o.team(o.atlas.id).crewWorktrees, []);
  await o.world.react();
  assert.equal(o.agentIn(s.paneId).teamId, o.visuals.id, "and it stays there: the worktree and its member are on one team");
  assert.match(o.notices(member.id).join("\n"), /^You are now on Visuals, led by \S+: the founder moved you there with your crew worktree lens, left as it is\./);
  assert.deepEqual(o.notices(visualsLead.id), [`${member.name} joins your crew from Atlas with the crew worktree lens (branch worktree-lens), moved by the founder: yours to message, finish and land from now on.`]);
  assert.deepEqual(o.notices(atlasLead.id), [`${member.name} is now on Visuals, led by ${visualsLead.name}, with its crew worktree lens, moved by the founder: it reports there and is no longer yours to finish.`]);
  // Moving it back is a move too; a name change with it is still the roster's.
  const back = o.world.updateAgent(member.id, { teamId: o.atlas.id, name: "grinder" });
  assert.deepEqual([back.teamId, back.name], [o.atlas.id, "grinder"]);
  assert.deepEqual(o.team(o.atlas.id).crewWorktrees?.map((c) => c.path), [s.worktree!.path]);
  // Another repository's team is refused for it, with nothing changed.
  assert.throws(() => o.world.updateAgent(member.id, { teamId: o.elsewhere.id }), (err: Refused) => err.status === 409 && err.code === "other_repository");
  assert.equal(o.agentIn(s.paneId).teamId, o.atlas.id);

  // Someone outside a crew worktree (a member started shared) is placed by the roster as before: no worktree moves.
  const shared = await o.world.startCrew(o.lead, { task: "Pair.", rule: "3", writes: ["src/pair.ts"], shared: true });
  const pair = o.agentIn(shared.paneId);
  const told = o.notices(visualsLead.id).length;
  assert.equal(o.world.updateAgent(pair.id, { teamId: o.visuals.id }).teamId, o.visuals.id);
  assert.deepEqual(o.team(o.visuals.id).crewWorktrees, []);
  assert.equal(o.notices(visualsLead.id).length, told, "nobody told: nothing of a team's moved");
});

test("a member that is not running moves by its crew worktree's name, its record with it, and is on the new team when it runs again", async (t) => {
  const o = await office(t);
  const s = await o.world.startCrew(o.lead, { task: "Grind.", rule: "1", writes: ["src/lens.ts"], slug: "lens" });
  const member: WorldAgent = o.agentIn(s.paneId);
  const again = o.stop(s.paneId);
  await o.world.react();
  assert.ok(!o.world.state().agents.some((a) => a.id === member.id), "a project's member that stopped is not shown");
  const moved = o.world.moveCrew(o.lead, "lens", "Visuals");
  assert.deepEqual([moved.members, moved.told], [[], [o.leadOf(o.visuals.id).name]]);
  assert.match(moved.note, /^nobody \(no one works in lens now\) is now on Visuals/);
  again();
  await o.world.react();
  assert.equal(o.agentIn(s.paneId).id, member.id);
  assert.equal(o.agentIn(s.paneId).teamId, o.visuals.id, "its record moved with its worktree");
});

test("a standing team takes a crew member and gives it back like any team", async (t) => {
  const o = await office(t);
  const s = await o.world.startCrew(o.lead, { task: "Grind.", rule: "1", writes: ["src/lens.ts"], slug: "lens" });
  const member = o.agentIn(s.paneId);
  const standing = await o.world.createTeam({ name: "Harbour", standing: true });
  const moved = o.world.moveCrew(o.lead, member.name, "harbour");
  assert.deepEqual([moved.to.name, o.agentIn(s.paneId).teamId], ["Harbour", standing.id]);
  assert.match(moved.note, /is now on Harbour, which has no lead yet,/);
  assert.deepEqual(o.team(standing.id).crewWorktrees?.map((c) => c.path), [s.worktree!.path]);
  // From a standing team (no lead here, so the founder moves it).
  assert.equal(o.world.updateAgent(member.id, { teamId: o.visuals.id }).teamId, o.visuals.id);
  assert.deepEqual(o.team(standing.id).crewWorktrees, []);
  assert.deepEqual(o.team(o.visuals.id).crewWorktrees?.map((c) => c.path), [s.worktree!.path]);
});
