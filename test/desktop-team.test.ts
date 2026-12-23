import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { LEAD_WATCH_SESSION } from "../src/server/leadwatch.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { stallDetail } from "../src/ui/stallText.ts";
import { git, listenMade, noPresence } from "./helpers.ts";

// A Claude Code desktop session (no herdr pane) says hello, makes a project it leads itself, and is never replaced as
// its lead while it is idle between turns.

const MINUTE = 60_000;

/** A temp folder with a repository whose main checkout `repo` is on `dev`, and a plain folder `plain`. */
function repository(t: { after: (fn: () => void) => void }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-team-")));
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "dev", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const plain = join(dir, "plain");
  execFileSync("mkdir", [plain]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, root, plain };
}

/** An office whose herdr is off unless `herdr` is set; it records every worktree and agent start asked of herdr. */
function office(t: { after: (fn: () => void) => void }, herdr = false) {
  const db = openDatabase(":memory:");
  let at = Date.parse("2026-11-09T09:00:00Z");
  const now = () => new Date(at);
  const files = mkdtempSync(join(tmpdir(), "desktop-team-files-"));
  const inbox = new Inbox(db, join(files, "files"), noPresence, now);
  const live: LiveAgent[] = [];
  const asked = { worktrees: [] as string[], starts: [] as string[] };
  const source: AgentSource = {
    available: () => herdr,
    live: () => live,
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      asked.worktrees.push(place.path);
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: "herdr-root" };
    },
    startAgent: async (paneId) => { asked.starts.push(paneId); },
    closePane: async () => {},
    removeWorktree: async () => {},
  };
  const world = new World(db, source, () => inbox.state(), now, undefined, { decisions: inbox });
  t.after(() => { db.close(); rmSync(files, { recursive: true, force: true }); });
  return { db, inbox, world, live, asked, pass: (minutes: number) => { at += minutes * MINUTE; } };
}

const desktop = (cwd: string, sessionId = "desk-1") => ({ harness: "claude" as const, sessionId, cwd });

test("hello makes a desktop session known without a task, and saying it again changes nothing", (t) => {
  const { root } = repository(t);
  const o = office(t);
  assert.throws(() => o.world.brief(desktop(root)), /does not know this session/);

  const first = o.world.hello(desktop(root));
  assert.equal(first.team, null, "a main checkout puts it on no project");
  assert.equal(o.inbox.state().tasks.length, 0, "no inbox task is made");
  assert.match(o.world.brief(desktop(root)).text, new RegExp(`You are ${first.name}`), "later calls resolve it");

  const again = o.world.hello(desktop(root));
  assert.deepEqual(again, first);
  assert.equal(o.world.state().agents.length, 1);
});

test("hello from a linked worktree joins that worktree's project, as anyone working there does", (t) => {
  const { dir, root } = repository(t);
  const o = office(t);
  const tree = join(dir, "repo-search");
  git(root, "worktree", "add", "-q", "-b", "worktree-search", tree);
  const me = o.world.hello(desktop(tree));
  assert.equal(me.team?.path, tree);
  assert.equal(me.team?.branch, "worktree-search");
});

test("with herdr off, team create makes the worktree and branch with git and seats the caller as lead; nothing is started", async (t) => {
  const { dir, root } = repository(t);
  const o = office(t);
  const { team } = await o.world.createDesktopTeam(desktop(root), { name: "Note search", purpose: "Search the notes" });
  assert.equal(team.path, join(dir, "repo-note-search"));
  assert.equal(team.branch, "worktree-note-search");
  assert.ok(existsSync(join(team.path, "a.txt")), "the worktree is checked out");
  assert.equal(git(team.path, "rev-parse", "--abbrev-ref", "HEAD"), "worktree-note-search");
  assert.equal(git(team.path, "rev-parse", "HEAD"), git(root, "rev-parse", "dev"), "branched from the main checkout's branch");
  assert.deepEqual(o.asked, { worktrees: [], starts: [] }, "herdr is not asked for anything");

  const state = o.world.state();
  const lead = state.agents.filter((a) => a.teamId === team.id);
  assert.deepEqual(lead.map((a) => [a.cwd, a.role]), [[root, "lead"]], "the caller, and only the caller, leads it");
  assert.equal(state.teams.find((x) => x.id === team.id)?.purpose, "Search the notes");
  assert.equal(o.world.hello(desktop(root)).team?.id, team.id, "hello now names its team");
});

test("with herdr running, team create opens the worktree through herdr but starts no agent", async (t) => {
  const { dir, root } = repository(t);
  const o = office(t, true);
  const { team } = await o.world.createDesktopTeam(desktop(root), { name: "Atlas" });
  assert.deepEqual(o.asked, { worktrees: [join(dir, "repo-atlas")], starts: [] });
  assert.equal(o.world.state().agents.find((a) => a.teamId === team.id)?.role, "lead");
});

test("team create refuses a taken name and a folder outside any repository, and passes over a folder left there", async (t) => {
  const { dir, root, plain } = repository(t);
  const o = office(t);
  await o.world.createDesktopTeam(desktop(root), { name: "Atlas" });
  await assert.rejects(o.world.createDesktopTeam(desktop(root, "desk-2"), { name: "atlas" }), (e: { status: number; code: string }) => e.status === 409 && e.code === "name_taken");
  execFileSync("mkdir", [join(dir, "repo-orbit")]);
  await assert.rejects(o.world.createDesktopTeam(desktop(plain), { name: "Comet" }), (e: { status: number; code: string }) => e.status === 400 && e.code === "not_a_repository");
  assert.equal(o.world.state().teams.length, 1);
  const { team } = await o.world.createDesktopTeam(desktop(root, "desk-3"), { name: "Orbit" });
  assert.deepEqual([team.name, team.path, team.branch], ["Orbit", join(dir, "repo-orbit-2"), "worktree-orbit-2"]);
});

test("an idle desktop lead is never replaced: its stall offers nobody, asks the founder nothing and says when it last spoke", async (t) => {
  const { root } = repository(t);
  const o = office(t);
  const { team } = await o.world.createDesktopTeam(desktop(root), { name: "Atlas" });
  // A crew member runs in the project's worktree under herdr, and another project's agent runs in the main checkout beside the lead.
  o.live.push({ paneId: "p1", harness: "claude", sessionId: "crew-1", cwd: team.path, status: "idle", title: null, name: "crew" });
  o.live.push({ paneId: "p2", harness: "pi", sessionId: "other-1", cwd: root, status: "working", title: null, name: null });
  const crew = o.world.state().agents.find((a) => a.paneId === "p1")!;
  assert.deepEqual([crew.teamId, crew.role], [team.id, "member"]);

  const lead = o.world.state().agents.find((a) => a.teamId === team.id && a.role === "lead")!;
  assert.equal(lead.status, "offline", "herdr never sees a desktop session running");
  o.world.messages.say(crew, { to: lead.name, text: "Done with the parser." });
  o.pass(15);
  o.world.leadWatch.tick(o.world.state());

  const after = o.world.state();
  const stall = after.teams.find((x) => x.id === team.id)!.stalled!;
  assert.deepEqual(stall.candidates, [], "nobody is offered as a replacement");
  assert.equal(stall.leadLastSpokeAt, "2026-11-09T09:00:00.000Z");
  assert.equal(after.agents.find((a) => a.id === lead.id)?.role, "lead", "still the lead");
  assert.equal(after.agents.find((a) => a.id === crew.id)?.role, "member", "the running member is not made lead");
  const asked = o.inbox.state().items.filter((i) => o.inbox.task(i.taskId).binding.sessionId === LEAD_WATCH_SESSION.sessionId);
  assert.equal(asked.length, 0, "the founder is not asked to make someone else lead");
  assert.match(o.world.brief({ harness: "claude", sessionId: "crew-1", cwd: team.path, paneId: "p1" }).text, /last spoke to the office 15 min ago.*It is not replaced/);

  // Speaking again moves the time it last spoke.
  o.world.hello(desktop(root));
  o.pass(1);
  o.world.leadWatch.tick(o.world.state());
  assert.equal(o.world.state().teams.find((x) => x.id === team.id)!.stalled!.leadLastSpokeAt, "2026-11-09T09:15:00.000Z");
});

test("the HTTP routes answer hello, team create and team checkout, with {error, code} for a taken name", async (t) => {
  const { root } = repository(t);
  const o = office(t);
  // The service checks the Host header against its own port, so find a free one first.
  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world }));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  const hello = await post("/api/agent/hello", { session: desktop(root) });
  assert.equal(hello.status, 200);
  assert.equal((await hello.json() as { team: unknown }).team, null);
  const made = await post("/api/agent/team/create", { session: desktop(root), name: "Atlas" });
  assert.equal(made.status, 200);
  assert.equal((await made.json() as { team: { branch: string } }).team.branch, "worktree-atlas");
  const taken = await post("/api/agent/team/create", { session: desktop(root), name: "Atlas" });
  assert.equal(taken.status, 409);
  assert.equal((await taken.json() as { code: string }).code, "name_taken");
  const checkout = await post("/api/agent/team/checkout", { session: desktop(root), slug: "atlas-crew" });
  assert.equal(checkout.status, 200);
  assert.deepEqual(Object.keys(await checkout.json() as object).sort(), ["base", "branch", "devServer", "path"], "no pane in the answer");
});

test("a desktop session in a herdr lead's folder is its own agent: never merged with it or with another desktop session there", (t) => {
  const { root } = repository(t);
  const o = office(t);
  // Samir: Mission Control's herdr lead (Claude Code, unnamed in herdr) in the main checkout.
  o.live.push({ paneId: "p-samir", harness: "claude", sessionId: "samir", cwd: root, status: "idle", title: null, name: null });
  const samir = o.world.state().agents.find((a) => a.paneId === "p-samir")!;

  const freja = o.world.hello(desktop(root, "freja"));
  const other = o.world.hello(desktop(root, "other-desk"));
  assert.notEqual(freja.agentId, samir.id, "Freja is not Samir");
  assert.notEqual(other.agentId, freja.agentId, "two desktop sessions in one folder are two agents");
  assert.deepEqual(o.world.hello(desktop(root, "freja")), freja, "hello stays idempotent");

  const state = o.world.state();
  assert.equal(state.agents.length, 3);
  const frejaAgent = state.agents.find((a) => a.id === freja.agentId)!;
  assert.deepEqual([frejaAgent.paneId, frejaAgent.cwd], [null, root]);
  assert.equal(state.agents.find((a) => a.id === samir.id)?.paneId, "p-samir", "Samir keeps his pane");
  assert.equal(o.world.resolve({ harness: "claude", sessionId: "samir", cwd: root }).id, samir.id);
  assert.equal(o.world.resolve(desktop(root, "freja")).id, freja.agentId);

  // A task Freja posts is hers, and a message to her is hers, never typed into Samir's pane.
  o.inbox.submit({ session: desktop(root, "freja"), project: { name: "Shuttle" }, task: { title: "Freja's work" }, item: { type: "milestone", title: "Step", fixed: "Done." } });
  assert.equal(o.world.state().agents.find((a) => a.id === freja.agentId)!.taskIds.length, 1);
  assert.equal(o.world.state().agents.find((a) => a.id === samir.id)!.taskIds.length, 0);
  const said = o.world.messages.say(o.world.state().agents.find((a) => a.id === samir.id)!, { to: freja.name, text: "Over to you." });
  assert.deepEqual(said.deliveries.map((d) => d.agentId), [freja.agentId]);
});

test("the board's stall detail names a desktop lead's last word and offers no one to make lead", () => {
  const now = Date.parse("2026-11-09T10:00:00Z");
  const stall = { teamId: "a", teamName: "Atlas", leadId: "l", leadName: "Freja", since: "2026-11-09T09:40:00Z", waiting: 1, blocking: ["you"], blockingAgentIds: [], candidates: [] };
  assert.equal(stallDetail({ ...stall, leadLastSpokeAt: "2026-11-09T09:48:00Z" }, now), "Led from a desktop session, last spoke 12 min ago · 1 waiting, the oldest from 20 min ago");
  assert.doesNotMatch(stallDetail({ ...stall, leadLastSpokeAt: "2026-11-09T09:48:00Z" }, now), /make lead|Needs you/);
  assert.match(stallDetail(stall, now), /Freja is offline .* Nobody else is on it to make lead/);
});

test("team create from an app session's worktree records the lead at the main checkout, keeps its record, and adopts no project for that worktree", async (t) => {
  const { dir, root } = repository(t);
  const o = office(t);
  // The lead's app session sits in a throwaway worktree of its own, and said hello there before (which adopted it as a project).
  const sessionTree = join(dir, "repo-session");
  git(root, "worktree", "add", "-q", "-b", "claude/session", sessionTree);
  const before = o.world.hello(desktop(sessionTree, "lead-1"));
  assert.equal(before.team?.path, sessionTree, "hello there joined that worktree, as the office does for anyone working in one");

  const { team } = await o.world.createDesktopTeam(desktop(sessionTree, "lead-1"), { name: "Lesson modes" });
  const lead = o.world.state().agents.find((a) => a.teamId === team.id && a.role === "lead")!;
  assert.deepEqual([lead.id, lead.name, lead.cwd], [before.agentId, before.name, root], "the same agent, now shown where it leads and lands from");
  assert.equal(o.world.state().agents.length, 1, "no second agent for the session");
  assert.equal(o.world.hello(desktop(sessionTree, "lead-1")).team?.id, team.id, "a later hello from the session's folder keeps it there");

  // A fresh session that creates a team from its own worktree never adopts that worktree as a project.
  const freshTree = join(dir, "repo-fresh");
  git(root, "worktree", "add", "-q", "-b", "claude/fresh", freshTree);
  const other = await o.world.createDesktopTeam(desktop(freshTree, "lead-2"), { name: "Orbit" });
  assert.equal(o.world.state().teams.some((x) => x.path === freshTree), false);
  assert.equal(o.world.state().agents.find((a) => a.teamId === other.team.id)?.cwd, root);
});

test("a desktop team starts with the repository's merge instruction, and team merge still overrides it", async (t) => {
  const { dir, root } = repository(t);
  const o = office(t);
  const lane = join(dir, "repo-einstein");
  git(root, "worktree", "add", "-q", "-b", "worktree-einstein", lane);
  const control = await o.world.createTeam({ name: "Mission Control", standing: true });
  o.world.addWorktree(control.id, lane);
  o.world.updateTeam(control.id, { mergeInstruction: "Land finished work with: land <checkout> <sha>", mergeInstructionPath: ".claude/commands/worktree-sync.md" });

  const { team } = await o.world.createDesktopTeam(desktop(root), { name: "Atlas" });
  const made = o.world.state().teams.find((x) => x.id === team.id)!;
  assert.deepEqual([made.mergeInstruction, made.mergeInstructionPath], ["Land finished work with: land <checkout> <sha>", ".claude/commands/worktree-sync.md"]);
  o.world.updateTeam(team.id, { mergeInstruction: "land it by hand", mergeInstructionPath: "" });
  const now = o.world.state().teams.find((x) => x.id === team.id)!;
  assert.deepEqual([now.mergeInstruction, now.mergeInstructionPath], ["land it by hand", ""]);

  // A repository with no standing team that has one: the project starts with none, as before.
  const other = repository(t);
  const bare = await o.world.createDesktopTeam(desktop(other.root, "desk-2"), { name: "Comet" });
  assert.equal(o.world.state().teams.find((x) => x.id === bare.team.id)?.mergeInstruction, "");
});

test("team checkout gives a desktop team one more worktree with git, and a crew session that says hello there is a member anyone can message", async (t) => {
  const { dir, root } = repository(t);
  const o = office(t);
  const { team } = await o.world.createDesktopTeam(desktop(root, "lead"), { name: "Atlas" });

  const made = await o.world.openWorktree(desktop(root, "lead"), "atlas-video", { pane: false });
  assert.deepEqual(made, { paneId: null, path: join(dir, "repo-atlas-video"), branch: "worktree-atlas-video", base: "dev", devServer: null });
  assert.equal(git(made.path, "rev-parse", "HEAD"), git(root, "rev-parse", "dev"));
  assert.deepEqual(o.asked, { worktrees: [], starts: [] }, "no herdr pane");
  assert.deepEqual(o.world.state().teams.find((x) => x.id === team.id)?.worktrees, [made.path]);

  // Two crew: one in the team's own worktree, one in the new checkout. Each says hello and is on the team.
  const engine = o.world.hello(desktop(team.path, "crew-engine"));
  const video = o.world.hello(desktop(join(made.path), "crew-video"));
  assert.deepEqual([engine.team?.id, video.team?.id], [team.id, team.id]);
  const members = o.world.state().agents.filter((a) => a.teamId === team.id);
  assert.deepEqual(members.map((a) => a.role).sort(), ["lead", "member", "member"]);
  const lead = members.find((a) => a.role === "lead")!;
  const said = o.world.messages.say(lead, { to: video.name, text: "Rebase onto dev." });
  assert.deepEqual(said.deliveries.map((d) => d.agentId), [video.agentId]);

  await assert.rejects(o.world.openWorktree(desktop(root, "lead"), "atlas-video", { pane: false }), (e: { status: number; code: string }) => e.status === 409 && e.code === "folder_exists");
  await assert.rejects(o.world.openWorktree(desktop(join(dir, "plain-nobody"), "stranger"), "x", { pane: false }), (e: { status: number }) => e.status === 404);
});

test("a desktop session leaves the floor two weeks after it last called, as a task's session does; calling brings it back, and a lead keeps its desk", async (t) => {
  const { root, plain } = repository(t);
  const o = office(t);
  const DAY = 24 * 60;
  const ayse = o.world.hello(desktop(plain, "ayse"));
  const { team } = await o.world.createDesktopTeam(desktop(root, "lead"), { name: "Note search", purpose: "Search the notes" });
  const lead = o.world.resolve(desktop(root, "lead"));
  // Alonso runs in herdr: nothing about desktop sessions touches him.
  o.live.push({ paneId: "p-alonso", harness: "claude", sessionId: "alonso", cwd: plain, status: "working", title: null, name: "alonso" });
  o.pass(13 * DAY);
  const gael = o.world.hello(desktop(plain, "gael"));
  const floor = () => new Map(o.world.state().agents.map((a) => [a.id, a]));

  o.pass(DAY - 1);
  assert.ok(floor().has(ayse.agentId), "a minute short of two weeks unheard from: still on the floor");
  o.pass(1);
  const after = floor();
  assert.equal(after.has(ayse.agentId), false, "two weeks unheard from: Ayse leaves");
  assert.ok(after.has(gael.agentId), "Gael called a day ago and stays");
  assert.deepEqual([after.get(lead.id)?.teamId, after.get(lead.id)?.role], [team.id, "lead"], "a project's lead keeps its desk, never replaced");
  assert.equal(after.get(lead.id)?.status, "offline");
  assert.equal([...after.values()].find((a) => a.paneId === "p-alonso")?.status, "working", "a running agent stays");
  assert.equal((o.db.prepare("SELECT removed FROM world_agents WHERE id = ?").get(ayse.agentId) as { removed: number }).removed, 0, "leaving the floor is not being removed");

  // Calling the office is running again: the same agent, under the same name, is back for another two weeks.
  assert.match(o.world.brief(desktop(plain, "ayse")).text, new RegExp(`You are ${ayse.name}`));
  assert.equal(floor().get(ayse.agentId)?.name, ayse.name);
  o.pass(14 * DAY - 1);
  assert.ok(floor().has(ayse.agentId));
  assert.equal(floor().has(gael.agentId), false, "and Gael's two weeks are up meanwhile");
});
