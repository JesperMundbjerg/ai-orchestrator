import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { Unlanded, type UnlandedDeps } from "../src/server/unlanded.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { withInboxPath } from "../src/server/inboxtext.ts";
import { inboxCommand } from "../src/shared/pipeline-cli.ts";
import { git } from "./helpers.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-03-01T10:00:00Z");

/**
 * A repository on `main` that lands work on `dev` (published to a bare origin), a project worktree
 * `repo-atoms` for the lead and a lane `repo-lane` where a crew member works, both from dev.
 */
function repository() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "unlanded-repo-")));
  const origin = join(dir, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ integrationBranch: "dev" }));
  mkdirSync(join(root, ".claude", "commands"), { recursive: true });
  writeFileSync(join(root, ".claude", "commands", "worktree-sync.md"), "Run `land <checkout> <sha>` from the main checkout.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  git(root, "branch", "dev");
  git(root, "remote", "add", "origin", origin);
  git(root, "push", "-q", "origin", "main", "dev");
  const atoms = join(dir, "repo-atoms");
  git(root, "worktree", "add", "-q", "-b", "worktree-atoms", atoms, "dev");
  const lane = join(dir, "repo-lane");
  git(root, "worktree", "add", "-q", "-b", "lane-b", lane, "dev");
  return { root, atoms, lane, origin };
}

type Status = LiveAgent["status"];

/** An office on a clock the test sets, whose herdr is faked: panes are what `setLive` says. */
function office(db: DatabaseSync = openDatabase(":memory:"), clock = { now: T0 }) {
  let live: LiveAgent[] = [];
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(mkdtempSync(join(tmpdir(), "unlanded-test-")), "files"), presence);
  const none = async () => { throw new Error("not used"); };
  const source: AgentSource = {
    available: () => true,
    live: () => live,
    prompt: async () => {},
    notify: async () => {},
    createWorktree: none,
    startAgent: none,
    closePane: async () => {},
    removeWorktree: none,
  };
  const world = new World(db, source, () => inbox.state(), () => new Date(clock.now));
  return { db, world, clock, setLive: (next: LiveAgent[]) => void (live = next), live: () => live };
}

const pane = (paneId: string, cwd: string, sessionId: string, status: Status = "idle"): LiveAgent =>
  ({ paneId, harness: "pi", sessionId, cwd, status, title: null, name: null });

/** The lead idles in the project's worktree; a crew member works in a lane. */
async function scene() {
  const repo = repository();
  const o = office();
  o.setLive([pane("p1", repo.atoms, "s1")]);
  const team = o.world.state().teams[0]!;
  o.world.addWorktree(team.id, repo.lane);
  o.setLive([pane("p1", repo.atoms, "s1"), pane("p2", repo.lane, "s2")]);
  const [a, b] = o.world.state().agents;
  const lead = a!.cwd === repo.atoms ? a! : b!;
  const crew = a!.cwd === repo.lane ? a! : b!;
  o.world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  o.world.updateAgent(crew.id, { teamId: team.id, role: "member" });
  const set = (status: Status, which: "p1" | "p2" = "p2") => o.setLive(o.live().map((l) => (l.paneId === which ? { ...l, status } : l)));
  /** Moves the clock and lets the office react, as its regular poll does. */
  const at = async (minutes: number) => { o.clock.now = T0 + minutes * MIN; await o.world.react(); };
  const said = (pattern: RegExp = /^Unlanded work: you/) => o.world.messages.list().filter((m) => m.fromOffice && pattern.test(m.text));
  const toFounder = () => o.world.messages.withFounder().filter((m) => m.toFounder && m.fromOffice && /left unlanded work/.test(m.text));
  return { ...repo, ...o, team, lead, crew, set, at, said, toFounder };
}

const ids = (m: { deliveries: Array<{ agentId: string }> }) => m.deliveries.map((d) => d.agentId);

test("an idle agent with uncommitted changes is told once, after fifteen minutes", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  await s.at(14);
  assert.equal(s.said().length, 0, "not before fifteen minutes of idleness");
  await s.at(15);
  const [nudge, ...more] = s.said();
  assert.equal(more.length, 0);
  assert.deepEqual(ids(nudge!), [s.crew.id], "only the agent whose checkout it is");
  assert.match(nudge!.text, /1 uncommitted file/);
  assert.ok(nudge!.text.includes(s.lane), "names the checkout");
  assert.match(nudge!.text, /branch lane-b/);
  assert.match(nudge!.text, /not on dev/);
  assert.match(nudge!.text, /the way your team lands work/, "without a merge instruction");
  await s.at(17);
  await s.at(19);
  assert.equal(s.said().length, 1, "never again for the same state");
});

test("a linked node_modules and Finder's .DS_Store are not unlanded work: the watch passes over them as finishing does, and over nothing else", async () => {
  const s = await scene();
  // The repository ignores neither, as one whose rule is node_modules/ (a folder) does not ignore a link.
  const deps = join(s.root, "..", "deps");
  mkdirSync(deps);
  writeFileSync(join(deps, "x.js"), "x\n");
  symlinkSync(deps, join(s.lane, "node_modules"));
  writeFileSync(join(s.lane, ".DS_Store"), "finder\n");
  assert.match(git(s.lane, "status", "--porcelain"), /^\?\? node_modules$/m, "git lists the link");
  await s.at(0);
  await s.at(30);
  assert.equal(s.said().length, 0, "never told about the link or Finder's file");
  assert.deepEqual(s.world.state().unlanded, [], "nor listed on the team panel");

  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(31);
  await s.at(36);
  const [nudge] = s.said();
  assert.ok(nudge, "real work beside them is told");
  assert.match(nudge!.text, /1 uncommitted file/, "and counted without them");

  const folder = await scene();
  mkdirSync(join(folder.lane, "node_modules"));
  writeFileSync(join(folder.lane, "node_modules", "x.js"), "x\n");
  await folder.at(0);
  await folder.at(15);
  assert.match(folder.said()[0]?.text ?? "", /1 uncommitted file/, "a node_modules folder that is not a link is not passed over");
});

test("an idle agent with commits not on the landing branch is told, even when the main checkout has them", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  git(s.lane, "add", ".");
  git(s.lane, "commit", "-qm", "b");
  // In the main checkout and the local dev, but not published on origin/dev: not landed.
  git(s.root, "branch", "-f", "dev", "lane-b");
  await s.at(0);
  await s.at(15);
  const [nudge] = s.said();
  assert.ok(nudge, "told");
  assert.match(nudge!.text, /1 commit not on dev/);
  assert.doesNotMatch(nudge!.text, /uncommitted/);
});

test("an agent that is working or has nothing unlanded is never told", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  s.set("working");
  await s.at(0);
  await s.at(90);
  assert.equal(s.said().length, 0, "working");
  s.set("idle");
  await s.at(91);
  await s.at(105);
  assert.equal(s.said().length, 0, "the idle clock started when it stopped working, not before");
  await s.at(106);
  assert.equal(s.said().length, 1, "fifteen minutes after it went idle");

  const clean = await scene();
  await clean.at(0);
  await clean.at(120);
  assert.equal(clean.said().length, 0, "nothing unlanded");
  assert.deepEqual(clean.world.state().unlanded, []);
});

test("an agent seen working restarts the idle clocks but is not told again about the same state", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  await s.at(15);
  assert.equal(s.said().length, 1);
  s.set("working");
  await s.at(17);
  s.set("idle");
  await s.at(18);
  await s.at(20);
  assert.equal(s.said().length, 1, "same state, same stage: said once");
  await s.at(22);
  assert.equal(s.said(/^Unlanded work on your team/).length, 0, "the lead's five minutes run from when it went idle again");
  await s.at(23);
  assert.equal(s.said(/^Unlanded work on your team/).length, 1);
});

test("unlanded work still there five minutes after the nudge goes to the lead, and after an hour to the founder, once each", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  git(s.lane, "add", ".");
  git(s.lane, "commit", "-qm", "b");
  writeFileSync(join(s.lane, "c.txt"), "c\n");
  await s.at(0);
  await s.at(15);
  assert.equal(s.said().length, 1);
  await s.at(19);
  assert.equal(s.said(/^Unlanded work on your team/).length, 0, "not before five minutes after the nudge");
  await s.at(20);
  const [toLead, ...more] = s.said(/^Unlanded work on your team/);
  assert.equal(more.length, 0);
  assert.deepEqual(ids(toLead!), [s.lead.id]);
  assert.ok(toLead!.text.includes(s.crew.name), "names the agent");
  assert.ok(toLead!.text.includes(s.lane), "and the checkout");
  assert.match(toLead!.text, /1 uncommitted file and 1 commit not on dev/);
  assert.equal(s.toFounder().length, 0);
  await s.at(74);
  assert.equal(s.toFounder().length, 0, "the founder hears after an hour");
  await s.at(75);
  const [line, ...rest] = s.toFounder();
  assert.equal(rest.length, 0);
  assert.ok(!line!.text.includes("\n"), "one line");
  assert.ok(line!.text.includes(s.crew.name));
  assert.match(line!.text, /1 uncommitted file and 1 commit not on dev in repo-lane/);
  await s.at(200);
  assert.equal(s.said().length, 1);
  assert.equal(s.said(/^Unlanded work on your team/).length, 1);
  assert.equal(s.toFounder().length, 1, "never more than one message per stage per state");
  assert.equal(s.world.state().unlanded![0]!.stage, "founder");
});

test("any change to the state starts over: a new commit, landing it, cleaning it", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  await s.at(15);
  assert.equal(s.said().length, 1);
  // A new commit is a new state: its own nudge, 2 hours after the last, and the lead's clock starts over.
  git(s.lane, "add", ".");
  git(s.lane, "commit", "-qm", "b");
  await s.at(18);
  await s.at(20);
  assert.equal(s.said(/^Unlanded work on your team/).length, 0, "the old state's escalation does not carry over");
  await s.at(134);
  assert.equal(s.said().length, 1);
  await s.at(135);
  assert.equal(s.said().length, 2, "told about the new state");
  // More edits of an already dirty file are a change too.
  writeFileSync(join(s.lane, "b.txt"), "b changed\n");
  await s.at(150);
  await s.at(255);
  assert.equal(s.said().length, 3);
  // Landing it clears everything; the same files dirty again are a new episode.
  git(s.lane, "commit", "-qam", "more");
  git(s.lane, "push", "-q", "origin", "HEAD:refs/heads/dev");
  await s.at(260);
  assert.deepEqual(s.world.state().unlanded, [], "landed");
  writeFileSync(join(s.lane, "d.txt"), "d\n");
  await s.at(261);
  await s.at(375);
  assert.equal(s.said().length, 4);
});

test("what was said survives a restart: nothing is said twice, and escalation goes on", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  await s.at(15);
  assert.equal(s.said().length, 1);
  // The service restarts: a new office on the same database, which has to observe idleness afresh.
  const again = office(s.db, s.clock);
  again.setLive(s.live());
  const watch = async (minutes: number) => { s.clock.now = T0 + minutes * MIN; await again.world.react(); };
  await watch(16);
  await watch(20);
  assert.equal(again.world.messages.list().filter((m) => m.fromOffice && /^Unlanded work/.test(m.text)).length, 1, "no second nudge");
  await watch(21);
  assert.equal(again.world.messages.list().filter((m) => /^Unlanded work on your team/.test(m.text)).length, 1, "the lead, five minutes after the restart began watching");
  // A second restart repeats neither.
  const third = office(s.db, s.clock);
  third.setLive(s.live());
  s.clock.now = T0 + 22 * MIN;
  await third.world.react();
  assert.equal(third.world.messages.list().filter((m) => m.fromOffice && /Unlanded work/.test(m.text)).length, 2);
});

test("the main checkout is not watched", async () => {
  const s = await scene();
  writeFileSync(join(s.root, "scratch.txt"), "x\n");
  s.setLive([pane("p1", s.atoms, "s1"), pane("p2", s.lane, "s2"), pane("p3", s.root, "s3")]);
  await s.at(0);
  await s.at(30);
  assert.equal(s.said().length, 0);
  assert.deepEqual(s.world.state().unlanded, []);
});

test("an idle agent sharing a checkout with a working one is not told: the dirt may be theirs", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  s.setLive([pane("p1", s.atoms, "s1"), pane("p2", s.lane, "s2", "idle"), pane("p4", join(s.lane, "src"), "s4", "working")]);
  mkdirSync(join(s.lane, "src"), { recursive: true });
  await s.at(0);
  await s.at(30);
  assert.equal(s.said().length, 0);
});

test("the team's merge instruction, text and file, is in the nudge and in every brief", async () => {
  const s = await scene();
  s.world.updateTeam(s.team.id, { mergeInstruction: "Land with land <checkout> <sha>.", mergeInstructionPath: ".claude/commands/worktree-sync.md" });
  assert.equal(s.world.state().teams[0]!.mergeInstructionProblem, null);
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  await s.at(0);
  await s.at(15);
  const [nudge] = s.said();
  assert.match(nudge!.text, /merge instruction:\nLand with land <checkout> <sha>\./);
  assert.match(nudge!.text, /--- begin merge instruction ---\nRun `land <checkout> <sha>` from the main checkout\.\n--- end merge instruction ---/);
  assert.ok(!/the way your team lands work/.test(nudge!.text));

  const crew = s.world.brief({ harness: "pi", sessionId: "s2", cwd: s.lane });
  assert.match(crew.text, /When your work is done, land it on dev with .*merge instruction, then say it has landed:\nLand with land <checkout> <sha>\./);
  assert.match(crew.text, /Run `land <checkout> <sha>` from the main checkout\./);
  const lead = s.world.brief({ harness: "pi", sessionId: "s1", cwd: s.atoms });
  assert.match(lead.text, /When your work is done, land it on dev with .*merge instruction/);
  assert.match(lead.text, /Give it to every crew member you assign work/);
  assert.match(s.world.leadStartFor(s.lead.id)!, /Land with land <checkout> <sha>\./, "the takeover and made-lead brief");

  // Edited file reaches the next nudge; a missing file is said, not skipped.
  writeFileSync(join(s.atoms, ".claude-note"), "x");
  s.world.updateTeam(s.team.id, { mergeInstruction: "", mergeInstructionPath: "nope/missing.md" });
  assert.match(s.world.state().teams[0]!.mergeInstructionProblem!, /was not found/);
  assert.match(s.world.brief({ harness: "pi", sessionId: "s2", cwd: s.lane }).text, /could not give you .*merge file nope\/missing\.md/);
  s.world.updateTeam(s.team.id, { mergeInstruction: "", mergeInstructionPath: "" });
  assert.doesNotMatch(s.world.brief({ harness: "pi", sessionId: "s2", cwd: s.lane }).text, /merge instruction/, "no setting, no line in the brief");
  assert.throws(() => s.world.updateTeam(s.team.id, { mergeInstruction: "x".repeat(8001) }), /at most 8000 characters/);
  assert.throws(() => s.world.updateTeam(s.team.id, { mergeInstructionPath: "a\nb" }), /one path/);
});

test("the merge instruction file is delivered as written: commands in it are not given the CLI's path, those around it are", async () => {
  const s = await scene();
  const bin = inboxCommand("say").replace(/ say$/, "");
  assert.equal(withInboxPath("run inbox say x\n--- begin merge instruction ---\nrun inbox say y\n--- end merge instruction ---\nthen inbox say z"),
    `run ${bin} say x\n--- begin merge instruction ---\nrun inbox say y\n--- end merge instruction ---\nthen ${bin} say z`);
  for (const checkout of [s.atoms, s.lane]) writeFileSync(join(checkout, ".claude", "commands", "worktree-sync.md"), "Land with land <checkout> <sha>, then tell inbox say founder.\n");
  s.world.updateTeam(s.team.id, { mergeInstructionPath: ".claude/commands/worktree-sync.md" });
  const crew = s.world.brief({ harness: "pi", sessionId: "s2", cwd: s.lane }).text;
  assert.ok(crew.includes("Land with land <checkout> <sha>, then tell inbox say founder."), "the founder's file is as written");
  assert.ok(crew.includes(`${bin} say`), "the rest of the brief still names a runnable command");
  await s.at(0);
  await s.at(15);
  const nudge = s.said().find((m) => ids(m).includes(s.crew.id));
  assert.ok(nudge!.text.includes("then tell inbox say founder."), "the nudge delivers it as written too");
});

test("the office lists agents with unlanded work for the team panel", async () => {
  const s = await scene();
  writeFileSync(join(s.lane, "b.txt"), "b\n");
  git(s.lane, "add", ".");
  git(s.lane, "commit", "-qm", "b");
  writeFileSync(join(s.lane, "c.txt"), "c\n");
  await s.at(1);
  assert.deepEqual(s.world.state().unlanded, [{
    agentId: s.crew.id, agentName: s.crew.name, teamId: s.team.id, checkout: s.lane, branch: "lane-b", landing: "dev",
    uncommitted: 1, ahead: 1, since: new Date(T0 + MIN).toISOString(), stage: "watching",
  }]);
  await s.at(16);
  assert.equal(s.world.state().unlanded![0]!.stage, "agent");
  assert.equal(s.world.state().unlanded![0]!.since, new Date(T0 + MIN).toISOString(), "since the state was first seen");
});

// The pieces the fake office cannot set up cheaply, with the watch driven directly.
function direct(over: Partial<UnlandedDeps> = {}) {
  const repo = repository();
  const db = openDatabase(":memory:");
  const told: Array<{ to: string; text: string; v2?: string }> = [];
  const founder: string[] = [];
  const agent = (id: string, status: WorldAgent["status"], extra: Partial<WorldAgent> = {}): WorldAgent =>
    ({ id, name: id.toUpperCase(), paneId: `p-${id}`, cwd: repo.lane, status, teamId: "t1", role: "member", waitingOnYou: false, ...extra }) as WorldAgent;
  let agents = [agent("ada", "idle"), agent("lee", "idle", { cwd: repo.atoms, role: "lead" })];
  const state = (): WorldState => ({ agents, teams: [{ id: "t1", name: "Atoms" }], unlanded: [] } as unknown as WorldState);
  const checkout = (cwd: string) => {
    const top = cwd.startsWith(repo.lane) ? repo.lane : cwd.startsWith(repo.atoms) ? repo.atoms : repo.root;
    return { top, repoName: "repo", repoRoot: repo.root, branch: "x", gitDir: join(repo.root, ".git", "worktrees", top === repo.lane ? "repo-lane" : "repo-atoms"), linked: top !== repo.root };
  };
  const deps: UnlandedDeps = {
    state,
    checkout,
    landing: () => ({ ref: "refs/remotes/origin/dev", name: "dev" }),
    merge: () => null,
    runs: () => [],
    switching: () => new Set(),
    tell: (to, text, v2) => void told.push({ to, text, ...(v2 ? { v2 } : {}) }),
    tellFounder: (text) => void founder.push(text),
    ...over,
  };
  writeFileSync(join(repo.lane, "b.txt"), "b\n");
  const watch = new Unlanded(db, deps);
  return { ...repo, db, deps, watch, told, founder, state, setAgents: (next: WorldAgent[]) => void (agents = next), agent, get agents() { return agents; } };
}

test("an open pipeline run is named in the nudge, with its next step", () => {
  const d = direct({ runs: () => [{ id: "run-7", head: "abcdef0123456789", next: "verify (ready)" }] });
  d.watch.tick(d.state(), T0);
  d.watch.tick(d.state(), T0 + 15 * MIN);
  const nudge = d.told.find((t) => t.to === "ada")!;
  assert.match(nudge.text, /Pipeline run run-7 \(candidate abcdef0; next step: verify \(ready\)\) is open with the candidate not delivered\./);
});

test("an agent being switched to another harness is left alone", () => {
  let switching = new Set(["ada"]);
  const d = direct({ switching: () => switching });
  d.watch.tick(d.state(), T0);
  d.watch.tick(d.state(), T0 + 30 * MIN);
  assert.deepEqual(d.told, []);
  switching = new Set();
  d.watch.tick(d.state(), T0 + 31 * MIN);
  d.watch.tick(d.state(), T0 + 46 * MIN);
  assert.equal(d.told.length, 1);
});

test("the state is read again before anything is said: an agent that started working in the window is not told", () => {
  let fresh: WorldAgent[] | null = null;
  const d = direct({ state: () => ({ agents: fresh ?? d.agents, teams: [{ id: "t1", name: "Atoms" }], unlanded: [] }) as unknown as WorldState });
  d.watch.tick(d.state(), T0);
  fresh = [d.agent("ada", "working"), d.agent("lee", "idle", { cwd: d.atoms, role: "lead" })];
  d.watch.tick({ agents: d.agents, teams: [{ id: "t1", name: "Atoms" }], unlanded: [] } as unknown as WorldState, T0 + 15 * MIN);
  assert.deepEqual(d.told, [], "the polled state said idle, the fresh one said working");
  fresh = null;
  d.watch.tick(d.state(), T0 + 16 * MIN);
  assert.equal(d.told.length, 1, "told once it is idle again");
});

test("when the unlanded agent is the lead, only the founder is escalated to", () => {
  const d = direct();
  d.setAgents([d.agent("lee", "idle", { cwd: d.lane, role: "lead" }), d.agent("ada", "working", { cwd: d.atoms })]);
  d.watch.tick(d.state(), T0);
  d.watch.tick(d.state(), T0 + 15 * MIN);
  assert.deepEqual(d.told.map((t) => t.to), ["lee"]);
  assert.match(d.told[0]!.text, /inbox say founder/, "a lead says why to the founder");
  d.watch.tick(d.state(), T0 + 20 * MIN);
  assert.equal(d.told.length, 1, "nobody else to tell");
  d.watch.tick(d.state(), T0 + 75 * MIN);
  assert.equal(d.founder.length, 1);
  assert.doesNotMatch(d.founder[0]!, /was told/);
});

test("an agent that waits on the founder's answer is not nagged, but its lead hears of the unlanded work after an hour, and the founder is not told", () => {
  const d = direct();
  d.setAgents([d.agent("ada", "idle", { waitingOnYou: true }), d.agent("lee", "idle", { cwd: d.atoms, role: "lead" })]);
  d.watch.tick(d.state(), T0);
  d.watch.tick(d.state(), T0 + 59 * MIN);
  assert.equal(d.told.length, 0, "not the agent, and not yet the lead");
  d.watch.tick(d.state(), T0 + 60 * MIN);
  assert.deepEqual(d.told.map((t) => t.to), ["lee"]);
  assert.match(d.told[0]!.text, /ADA has waited 60 minutes for the founder's answer with unlanded work\./);
  assert.match(d.told[0]!.text, /1 uncommitted file, not on dev/);
  d.watch.tick(d.state(), T0 + 300 * MIN);
  assert.equal(d.told.length, 1, "once");
  assert.deepEqual(d.founder, [], "the founder already holds them");
  // Answered and idle again: the agent is told as usual; the lead's stage for this state is already done.
  d.setAgents([d.agent("ada", "idle"), d.agent("lee", "idle", { cwd: d.atoms, role: "lead" })]);
  d.watch.tick(d.state(), T0 + 301 * MIN);
  d.watch.tick(d.state(), T0 + 316 * MIN);
  assert.deepEqual(d.told.map((t) => t.to), ["lee", "ada"]);
});

test("silent at 14 minutes, the agent at 15 and its lead at 20, also while a dev server it started runs on in its folder and never ends", (t) => {
  const d = direct();
  const server = spawn("/bin/sleep", ["600"], { cwd: d.lane, stdio: "ignore" });
  t.after(() => server.kill());
  d.setAgents([d.agent("ada", "idle"), d.agent("lee", "idle", { cwd: d.atoms, role: "lead" })]);
  const at = (minutes: number) => { d.watch.tick(d.state(), T0 + minutes * MIN); return d.told.map((t) => t.to); };
  assert.deepEqual([at(0), at(14)], [[], []]);
  assert.deepEqual([at(15), at(19)], [["ada"], ["ada"]]);
  assert.deepEqual([at(20), at(60)], [["ada", "lee"], ["ada", "lee"]]);
});

test("a lead on talk v2 is told with the unlanded tool, in a terminal with the command; crew, who have no such tool, read the command", () => {
  const d = direct();
  d.watch.tick(d.state(), T0);
  d.watch.tick(d.state(), T0 + 15 * MIN);
  const crew = d.told.find((t) => t.to === "ada")!;
  assert.match(crew.text, /inbox unlanded hold "why"/);
  assert.equal(crew.v2, undefined);

  d.watch.tick(d.state(), T0 + 21 * MIN);
  const lead = d.told.find((t) => t.to === "lee")!;
  assert.ok(lead.text.includes(`unlanded hold "why" --path ${d.lane}`));
  assert.ok(lead.v2!.endsWith(`Get it landed or find out why: say to ADA; or hold the reminders: unlanded {action: hold, path: ${d.lane}, why}.`), lead.v2);
  assert.doesNotMatch(lead.v2!, /\binbox /);

  // Held by the crew member: the lead hears the reason once after an hour, with the way to release it.
  d.watch.hold(d.agents[0]!, "waits for a review", undefined, T0 + 22 * MIN);
  d.watch.tick(d.state(), T0 + 83 * MIN);
  const held = d.told.at(-1)!;
  assert.equal(held.to, "lee");
  assert.ok(held.text.includes(`unlanded release --path ${d.lane}`));
  assert.ok(held.v2!.endsWith(`waits for a review\nNothing more is sent about this state. To have the reminders go on: unlanded {action: release, path: ${d.lane}}.`), held.v2);
  assert.doesNotMatch(held.v2!, /\binbox /);
});

/** Ada's commit, clean, with a run on it that waits for whoever `waits` names, null once there is none; `at` answers who has been told, in order. */
function withRun(waits: string[] | null) {
  const run = { waits };
  const d = direct({ waitsFor: (_team, _top, head) => (head === git(d.lane, "rev-parse", "HEAD") ? run.waits : null) });
  git(d.lane, "add", ".");
  git(d.lane, "commit", "-qm", "b");
  return { ...d, run, at: (minutes: number, watch = d.watch) => { watch.tick(d.state(), T0 + minutes * MIN); return d.told.map((t) => t.to); } };
}

test("while an open run holds exactly this commit and waits for someone else, nobody hears of it; once the run ends without landing the agent does, then its lead, and the founder an hour after", () => {
  const d = withRun(["rev"]);
  for (const m of [0, 15, 20, 75, 300]) assert.deepEqual(d.at(m), []);
  assert.equal(d.watch.list()[0]!.stage, "watching", "nobody has been told");
  assert.equal(d.founder.length, 0, "however long the run takes");
  // Held back over a restart too.
  const again = new Unlanded(d.db, d.deps);
  assert.deepEqual([d.at(310, again), d.at(330, again)], [[], []]);
  d.run.waits = null;
  assert.deepEqual(d.at(331, again), ["ada"]);
  assert.match(d.told[0]!.text, /holds 1 commit not on dev/);
  assert.deepEqual(d.at(335, again), ["ada"], "its lead five minutes after it, as ever");
  assert.deepEqual(d.at(336, again), ["ada", "lee"]);
  assert.match(d.told[1]!.text, /idle for 5 minutes since being told/);
  d.at(390, again);
  assert.equal(d.founder.length, 0);
  d.at(391, again);
  assert.equal(d.founder.length, 1);
  assert.match(d.founder[0]!, /for 60 minutes: .*; LEE was told/);
  assert.deepEqual(d.at(700, again), ["ada", "lee"]);
  assert.equal(d.founder.length, 1, "each once");
});

test("the founder is not told while a run holds the commit, also when it waits for the agent who was told; edits it does not hold reach them after their hour as ever", () => {
  const d = withRun(["ada"]);
  assert.deepEqual([d.at(0), d.at(15), d.at(75), d.at(200)], [[], ["ada"], ["ada"], ["ada"]]);
  assert.equal(d.founder.length, 0);
  d.run.waits = null;
  assert.deepEqual(d.at(201), ["ada", "lee"], "the lead's was held back, and the agent has had its minutes");
  d.at(260);
  assert.equal(d.founder.length, 0);
  d.at(261);
  assert.equal(d.founder.length, 1);
  const edited = withRun(["rev"]);
  writeFileSync(join(edited.lane, "c.txt"), "c\n");
  for (const m of [0, 15, 74]) edited.at(m);
  assert.equal(edited.founder.length, 0);
  edited.at(75);
  assert.equal(edited.founder.length, 1);
});

test("a run that ends because its commit landed leaves nothing to say", () => {
  const d = withRun(["rev"]);
  d.at(0); d.at(15);
  git(d.lane, "push", "-q", "origin", "HEAD:refs/heads/dev");
  d.run.waits = null;
  // Within the sample's 20 s, so the last sample still says it has not landed.
  d.watch.tick(d.state(), T0 + 15 * MIN + 5000);
  assert.deepEqual(d.at(16), []);
  assert.deepEqual(d.watch.list(), []);
});

test("a run that waits for the agent, or for its lead, holds back only the other's reminder; work the run does not hold is told as ever", () => {
  const own = withRun(["ada", "rev"]);
  assert.deepEqual([own.at(0), own.at(15), own.at(20)], [[], ["ada"], ["ada"]], "the run waits for ada, not for lee");
  const leads = withRun(["lee"]);
  assert.deepEqual([leads.at(0), leads.at(15), leads.at(20)], [[], [], ["lee"]]);
  assert.match(leads.told[0]!.text, /ADA has been idle for 20 minutes with unlanded work\./, "it was not told to land it");
  const edited = withRun(["rev"]);
  writeFileSync(join(edited.lane, "c.txt"), "c\n");
  assert.deepEqual([edited.at(0), edited.at(15), edited.at(20)], [[], ["ada"], ["ada", "lee"]]);
});

test("an agent is reminded at most once in 2 hours, whatever the state and the worktree; its lead and the founder hear when they always did, and the reminder comes after", () => {
  const d = direct();
  let cwd = d.lane;
  const at = (minutes: number) => {
    d.setAgents([d.agent("ada", "idle", { cwd }), d.agent("lee", "idle", { cwd: d.root, role: "lead" })]);
    d.watch.tick(d.state(), T0 + minutes * MIN);
    return d.told.map((t) => t.to);
  };
  assert.deepEqual([at(0), at(15), at(19)], [[], ["ada"], ["ada"]]);
  writeFileSync(join(d.atoms, "other.txt"), "o\n");
  cwd = d.atoms;
  assert.deepEqual([at(20), at(35), at(39)], [["ada"], ["ada"], ["ada"]], "another worktree, 20 minutes later");
  assert.deepEqual(at(40), ["ada", "lee"]);
  assert.match(d.told[1]!.text, /ADA has been idle for 20 minutes with unlanded work\. .*repo-atoms/);
  at(94);
  assert.equal(d.founder.length, 0);
  at(95);
  assert.equal(d.founder.length, 1);
  assert.match(d.founder[0]!, /LEE was told/);
  assert.deepEqual(at(134), ["ada", "lee"]);
  assert.deepEqual(at(135), ["ada", "lee", "ada"], "held back, not lost");
  assert.match(d.told[2]!.text, /repo-atoms/);
  assert.deepEqual(at(500), ["ada", "lee", "ada"]);
});
