import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { PaneInfo, WorkspaceInfo } from "../src/server/finish-cleanup.ts";
import { encodeClaudeProjectDir, Transcripts } from "../src/server/records/transcripts.ts";
import { InboxError } from "../src/server/errors.ts";
import { AgentStartingError } from "../src/server/agent-starting.ts";
import { SeatUnsupportedError } from "../src/server/sdk/sdk-source.ts";
import { SdkPreview } from "../src/server/sdk/preview.ts";
import { officeToolsFlags } from "../src/server/talkflags.ts";
import { briefArgument } from "../src/server/briefs.ts";
import { leadPrefixV2 } from "../src/server/leadrole.ts";
import type { CrewTreeStore } from "../src/server/crewtree.ts";
import type { CrewChoice } from "../src/shared/crewtree.ts";
import { git, tempDir } from "./helpers.ts";

// Reviving a finished project (founder decision 10): a worktree from the landing branch's head, the lead's own
// conversation resumed when Claude or the office's copy still has it (the transcript put where Claude looks from the new
// worktree, `claude --resume <id>`), else a fresh lead with a handoff built from the records; the crew left to the lead.
// herdr is a fake; every transcript is a fake file in a temporary HOME.

const LEAD = "aa11bb22-cc33-4d44-8e55-ff6677889900";
const CREW = "bb22cc33-dd44-4e55-9f66-007788990011";

function setup(t: TestContext) {
  const dir = tempDir(t, "revive");
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const atoms = join(dir, "repo-atoms");
  git(root, "worktree", "add", "-q", "-b", "worktree-atoms", atoms);
  writeFileSync(join(atoms, "b.txt"), "b\n");
  git(atoms, "add", ".");
  git(atoms, "commit", "-qm", "atoms work");
  git(root, "merge", "-q", "--ff-only", "worktree-atoms");

  const projects = join(dir, "home/.claude/projects");
  const transcript = (cwd: string, id: string) => join(projects, encodeClaudeProjectDir(cwd), `${id}.jsonl`);
  mkdirSync(join(projects, encodeClaudeProjectDir(atoms)), { recursive: true });
  writeFileSync(transcript(atoms, LEAD), `${JSON.stringify({ type: "user", uuid: "l1", message: { content: "plan the atoms ✓" } })}\n`);
  writeFileSync(transcript(atoms, CREW), `${JSON.stringify({ type: "user", uuid: "c1", message: { content: "build" } })}\n`);

  type Pane = { id: string; workspace: string; cwd: string; session?: string };
  const f = {
    available: true,
    /** What the Mac's processes say of a conversation, and the guide's lead choice (herdr's as without a guide). */
    runs: "no" as "runs" | "no" | { unsure: string },
    lead: null as CrewChoice | null,
    panes: [] as Pane[],
    workspaces: [{ id: "wA", label: "Atoms", checkoutPath: atoms, linked: true }],
    started: [] as Array<{ paneId: string; harness: string; args: string[] }>,
    prompts: [] as Array<{ paneId: string; text: string }>,
    made: 0,
    // The office's own sessions (SdkSource): how an open goes, what opened, and what runs.
    office: "ok" as "ok" | "unsupported" | "fails",
    opened: [] as Array<{ cwd: string; seat?: string; sessionId?: string }>,
    sessions: [] as LiveAgent[],
    ended: [] as string[],
  };
  const officeProjects = join(dir, "office-home/.claude/projects");
  const source: AgentSource = {
    available: () => f.available,
    live: () => [...f.panes.filter((p) => p.session).map((p): LiveAgent => ({ paneId: p.id, harness: "claude", sessionId: p.session!, cwd: p.cwd, status: "idle", title: null, name: null })), ...f.sessions],
    openSession: (cwd, place = {}) => {
      f.opened.push({ cwd, seat: place.seat, sessionId: place.sessionId });
      if (f.office === "unsupported" && place.seat === "lead") throw new SeatUnsupportedError("lead");
      return `sdk:${String(f.opened.length).padStart(16, "0")}`;
    },
    claudeProjects: async () => officeProjects,
    openPane: async (cwd, beside) => {
      const workspace = beside ? beside.split(":")[0]! : `wP${++f.made}`;
      const id = `${workspace}:p${f.panes.length + 10}`;
      f.panes.push({ id, workspace, cwd });
      return id;
    },
    prompt: async (paneId, text) => { f.prompts.push({ paneId, text }); },
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      const id = `wR${++f.made}`;
      f.workspaces.push({ id, label: place.label, checkoutPath: place.path, linked: true });
      f.panes.push({ id: `${id}:p1`, workspace: id, cwd: place.path });
      return { paneId: `${id}:p1`, alsoOpened: [] };
    },
    startAgent: async (paneId, name, harness, args) => {
      f.started.push({ paneId, harness, args });
      if (paneId.startsWith("sdk:")) {
        const opened = f.opened[Number(paneId.slice(4)) - 1]!;
        // As SdkSource: claude resumes only what it has a transcript for, under the session's own HOME.
        if (f.office === "fails" || (opened.sessionId && !existsSync(join(officeProjects, encodeClaudeProjectDir(opened.cwd), `${opened.sessionId}.jsonl`)))) throw new AgentStartingError("claude has no transcript of that conversation");
        f.sessions.push({ paneId, harness: "claude", sessionId: null, cwd: opened.cwd, status: "idle", title: null, name });
        return;
      }
      const pane = f.panes.find((p) => p.id === paneId)!;
      const resume = args.indexOf("--resume");
      pane.session = resume >= 0 ? args[resume + 1] : "cc000000-0000-4000-8000-000000000001";
    },
    closePane: async (paneId) => {
      if (paneId.startsWith("sdk:")) { f.ended.push(paneId); f.sessions = f.sessions.filter((x) => x.paneId !== paneId); return; }
      const pane = f.panes.find((p) => p.id === paneId);
      if (pane?.session) appendFileSync(transcript(atoms, pane.session), `${JSON.stringify({ type: "system", uuid: `end-${pane.session}` })}\n`);
      f.panes = f.panes.filter((p) => p.id !== paneId);
    },
    removeWorktree: async (repoRoot, path) => {
      git(repoRoot, "worktree", "remove", "--force", path);
      f.workspaces = f.workspaces.filter((w) => w.checkoutPath !== path);
    },
    panes: async () => f.panes.map((p): PaneInfo => ({ paneId: p.id, workspaceId: p.workspace, tabId: `${p.workspace}:t1`, cwd: p.cwd, foregroundCwd: p.cwd })),
    workspaces: async () => f.workspaces.map((w): WorkspaceInfo => ({ workspaceId: w.id, label: w.label, paneCount: f.panes.filter((p) => p.workspace === w.id).length, checkoutPath: w.checkoutPath, repoRoot: root, linked: w.linked })),
    closeWorkspace: async (id) => { f.workspaces = f.workspaces.filter((w) => w.id !== id); },
  };

  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(dir, "files"), presence);
  const transcripts = new Transcripts({ db, dir: join(dir, "data/transcripts"), claudeProjects: projects, log: () => {} });
  const world = new World(db, source, () => inbox.state(), undefined, undefined, {
    transcripts, conversationRuns: async () => f.runs, crew: { lead: () => f.lead ?? { harness: "claude", model: "opus", thinking: "high" } } as unknown as CrewTreeStore,
  });
  return { dir, db, root, atoms, f, world, transcripts, transcript, officeProjects };
}

/** A project with a lead and a crew member in herdr, finished. */
async function finished(s: ReturnType<typeof setup>) {
  const { atoms, f, world } = s;
  f.panes.push({ id: "wA:p1", workspace: "wA", cwd: atoms, session: LEAD }, { id: "wA:p2", workspace: "wA", cwd: atoms, session: CREW });
  const team = world.state().teams.find((x) => x.path === atoms)!;
  const lead = world.state().agents.find((a) => a.paneId === "wA:p1")!;
  const crew = world.state().agents.find((a) => a.paneId === "wA:p2")!;
  world.updateAgent(lead.id, { teamId: team.id, role: "lead" });
  world.updateAgent(crew.id, { teamId: team.id, role: "member" });
  await world.deleteTeam(team.id);
  assert.ok(!existsSync(atoms));
  return { team, lead, crew };
}

const refused = async (p: Promise<unknown>, status: number, code: string) => {
  await assert.rejects(p, (err: unknown) => err instanceof InboxError && err.status === status && err.code === code);
};

test("reviving resumes the lead's own conversation from the office's copy, in a worktree from the landing branch's head", async (t) => {
  const s = setup(t);
  const { root, atoms, f, world, transcript, transcripts } = s;
  const { team } = await finished(s);
  const copy = transcripts.get("claude", LEAD)!;
  // Claude cleaned its folder since: only the office's copy is left.
  rmSync(join(transcript(atoms, LEAD), ".."), { recursive: true, force: true });
  // Work landed on main after the finish.
  writeFileSync(join(root, "c.txt"), "c\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "landed later");

  const [view] = await world.finishedProjects();
  assert.deepEqual(view!.capabilities, { revive: true });
  assert.equal(view!.lead?.conversation, true, "the office's copy can bring it back");

  const result = await world.revive(team.id);
  assert.equal(result.resumed, true);
  const revived = result.team;
  assert.equal(revived.name, team.name, "its name again, free since it finished");
  assert.equal(revived.branch, "worktree-atoms");
  assert.equal(git(revived.path!, "rev-parse", "HEAD"), git(root, "rev-parse", "main"), "from the landing branch's head");

  // Route B: the copy is put where Claude looks from the new worktree, private, byte for byte.
  const restored = transcript(revived.path!, LEAD);
  assert.deepEqual(readFileSync(restored), readFileSync(copy.path));
  assert.equal(statSync(restored).mode & 0o777, 0o600);
  assert.ok(readFileSync(copy.path, "utf8").includes(`end-${LEAD}`), "with the lines written as its pane closed");

  const [start] = f.started;
  assert.equal(start!.harness, "claude");
  assert.deepEqual(start!.args.slice(0, 4), ["--resume", LEAD, "--system-prompt-snapshot", "off"], "its own conversation, on the prompt passed now, not the one claude recorded first");
  assert.ok(start!.args.includes("--append-system-prompt"), "with the brief as it is now");
  assert.equal(f.started.length, 1, "the crew are the lead's to start");

  const note = f.prompts.find((p) => p.paneId === start!.paneId)!.text;
  assert.match(note, /was finished on \d{4}-\d{2}-\d{2} and is revived now/);
  assert.match(note, /landed later/, "what landed since");
  assert.match(note, /Your crew then: .*\(claude/);
  assert.match(note, /inbox team --brief/);

  const [after] = await world.finishedProjects();
  assert.deepEqual(after!.revivedAs, { teamId: revived.id, name: revived.name });
  assert.equal(after!.capabilities.revive, false);
  await refused(world.revive(team.id), 409, "already_revived");
  for (const secret of [LEAD, CREW, copy.path]) assert.ok(!JSON.stringify(after).includes(secret), "the view keeps tokens and paths to itself");
});

test("a revived lead and crew member that ran Opus 5.6 above high come back at high, and it is said; another model keeps its level", async (t) => {
  const s = setup(t);
  const set = (id: string, model: string, effort: string) => s.db.prepare("UPDATE finished_sessions SET model = ?, effort = ? WHERE agent_id = ?").run(model, effort, id);
  const { team, lead, crew } = await finished(s);
  set(lead.id, "claude-opus-5-6", "xhigh");
  set(crew.id, "claude-opus-5-6", "max");
  const flags = () => { const a = s.f.started.at(-1)!.args; return [a[a.indexOf("--model") + 1], a[a.indexOf("--effort") + 1]]; };
  const result = await s.world.revive(team.id);
  assert.deepEqual(flags(), ["claude-opus-5-6", "high"]);
  assert.match(result.note, /its lead's conversation is resumed, at high effort, not xhigh as before \(Opus 5\.6 runs at high at most\)/);
  s.world.invalidate();
  const by = { harness: "claude" as const, sessionId: LEAD, paneId: s.f.started[0]!.paneId, cwd: result.team.path! };
  assert.match((await s.world.reviveCrew(by, crew.name)).note, /It runs at high effort, not max as before/);
  assert.deepEqual(flags(), ["claude-opus-5-6", "high"]);

  const other = setup(t);
  const done = await finished(other);
  other.db.prepare("UPDATE finished_sessions SET model = 'claude-fable-5-2', effort = 'xhigh' WHERE agent_id = ?").run(done.lead.id);
  assert.doesNotMatch((await other.world.revive(done.team.id)).note, /effort/);
  assert.ok(other.f.started[0]!.args.join(" ").includes("--model claude-fable-5-2 --effort xhigh"));
});

test("a lead whose transcript is gone starts fresh, with a handoff built from the records", async (t) => {
  const s = setup(t);
  const { atoms, f, world, transcript, transcripts } = s;
  const { team } = await finished(s);
  rmSync(join(transcript(atoms, LEAD), ".."), { recursive: true, force: true });
  await transcripts.purge("claude", LEAD);

  const [view] = await world.finishedProjects();
  assert.equal(view!.lead?.conversation, false);
  assert.equal(view!.capabilities.revive, true, "still revivable, without its conversation");

  const result = await world.revive(team.id);
  assert.equal(result.resumed, false);
  assert.match(result.note, /starts fresh/);
  const [start] = f.started;
  assert.ok(!start!.args.includes("--resume"));
  assert.ok(!existsSync(transcript(result.team.path!, LEAD)), "nothing is put back");
  const note = f.prompts.find((p) => p.paneId === start!.paneId)!.text;
  assert.match(note, /could not come back \(its transcript is gone, and the office has no copy of it\)/);
  assert.match(note, /atoms work/, "what the project did");
  assert.match(note, /Nothing landed on main since/);
});

test("a revive keeps an unlanded old branch and takes a free place beside it", async (t) => {
  const s = setup(t);
  const { root, world } = s;
  const { team } = await finished(s);
  git(root, "branch", "worktree-atoms", "HEAD~1"); // the branch is back, with other work
  const result = await world.revive(team.id);
  assert.notEqual(result.team.branch, "worktree-atoms");
  assert.equal(git(root, "rev-parse", "worktree-atoms"), git(root, "rev-parse", "main~1"), "untouched");
  const note = s.f.prompts[0]!.text;
  assert.match(note, /Your old branch worktree-atoms is kept as it was/);
});

test("without herdr a finished project says why it cannot be revived, and a revive is refused", async (t) => {
  const s = setup(t);
  const { team } = await finished(s);
  s.f.available = false;
  const [view] = await s.world.finishedProjects();
  assert.equal(view!.capabilities.revive, false);
  assert.match(view!.capabilities.reviveUnavailable ?? "", /herdr is not running, and sessions in the office are off/);
  await refused(s.world.revive(team.id), 409, "herdr_unavailable");
  // On, but nothing of its lead was kept and the guide starts leads in a terminal.
  new SdkPreview(s.db).set(true);
  s.db.prepare("UPDATE finished_sessions SET resume_token = NULL WHERE agent_id = ?").run((s.db.prepare("SELECT lead_agent_id AS id FROM finished_projects").get() as { id: string }).id);
  assert.match((await s.world.finishedProjects())[0]!.capabilities.reviveUnavailable ?? "", /was not kept, and the crew guide starts a fresh lead in a terminal/);
  await refused(s.world.revive(team.id), 409, "herdr_unavailable");
  assert.ok(!existsSync(s.atoms), "nothing was made");
  await refused(s.world.revive("nope"), 404, "not_found");
});

/** The finished lead ran as the office's own session; `preview` is the founder's switch for Claude sessions in the office. */
async function finishedInOffice(s: ReturnType<typeof setup>, preview: boolean) {
  const done = await finished(s);
  s.db.prepare("UPDATE finished_sessions SET backend = 'sdk' WHERE agent_id = ?").run(done.lead.id);
  new SdkPreview(s.db).set(preview);
  return done;
}

test("a lead that ran in the office is resumed as the office's own session, in its seat on v2, its transcript put where that session's claude reads", async (t) => {
  const s = setup(t);
  const { f, world, officeProjects, transcripts } = s;
  const { team } = await finishedInOffice(s, true);
  const result = await world.revive(team.id);
  assert.equal(result.resumed, true);
  assert.match(result.note, /conversation is resumed in the office/);
  const path = result.team.path!;
  assert.deepEqual(f.opened, [{ cwd: path, seat: "lead", sessionId: LEAD }], "opened on its own conversation, as a lead");
  assert.deepEqual(readFileSync(join(officeProjects, encodeClaudeProjectDir(path), `${LEAD}.jsonl`)), readFileSync(transcripts.get("claude", LEAD)!.path), "route B into the session's own projects folder");
  const [start] = f.started;
  assert.ok(start!.paneId.startsWith("sdk:"));
  assert.ok(!start!.args.includes("--resume") && !start!.args.includes("--settings"), "the session resumes by its record, and reports through its driver");
  assert.ok(start!.args.includes("--append-system-prompt"), "with the brief as it is now");
  assert.ok(officeToolsFlags().every((x) => start!.args.includes(x)), "and the office's tools: its seat talks only through them");
  const lead = world.state().agents.find((a) => a.paneId === start!.paneId)!;
  assert.equal(world.messages.talkOf(lead.id), 2, "it reads v2");
  assert.ok(start!.args[start!.args.indexOf("--append-system-prompt") + 1]!.includes(briefArgument(leadPrefixV2()!)), "its brief worded for v2: what every v2 lead is told");
  assert.ok(!f.panes.some((p) => p.cwd === path), "the pane herdr opened with the worktree is closed");
  assert.match(f.prompts.find((p) => p.paneId === start!.paneId)!.text, /is revived now/, "its note goes to the session");
});

test("while the office runs no lead seat, a lead that ran in the office comes back in a terminal, and says why", async (t) => {
  const s = setup(t);
  const { f, world } = s;
  f.office = "unsupported";
  const { team } = await finishedInOffice(s, true);
  const result = await world.revive(team.id);
  assert.equal(result.resumed, true);
  assert.match(result.note, /comes back in a terminal: an SDK session for a lead is not supported yet/);
  assert.deepEqual(f.started.map((x) => x.args.slice(0, 2)), [["--resume", LEAD]], "claude --resume in herdr's pane");
  assert.deepEqual(f.sessions, []);
});

test("a session the office cannot start leaves nothing running, and the lead comes back in a terminal", async (t) => {
  const s = setup(t);
  const { f, world } = s;
  f.office = "fails";
  const { team } = await finishedInOffice(s, true);
  const result = await world.revive(team.id);
  assert.equal(result.resumed, true);
  assert.equal(f.ended.length, 1, "the session it opened is closed");
  assert.deepEqual(f.sessions, []);
  assert.deepEqual(f.started.at(-1)!.args.slice(0, 2), ["--resume", LEAD]);
});

test("with Claude sessions in the office switched off, a lead that ran there comes back in a terminal", async (t) => {
  const s = setup(t);
  const { f, world } = s;
  const { team } = await finishedInOffice(s, false);
  const result = await world.revive(team.id);
  assert.equal(result.resumed, true);
  assert.deepEqual(f.opened, [], "no session is opened");
  assert.deepEqual(f.started.map((x) => x.args.slice(0, 2)), [["--resume", LEAD]]);
});

/** A revived project with its lead back in herdr; `crewIn` moves the finished crew member's folder into a crew worktree. */
async function revivedWithCrew(s: ReturnType<typeof setup>, opts: { crewIn?: string; preview?: boolean } = {}) {
  const done = await finished(s);
  if (opts.crewIn) s.db.prepare("UPDATE finished_sessions SET cwd = ?, branch = ? WHERE agent_id = ?").run(join(s.dir, `repo-${opts.crewIn}`), `worktree-${opts.crewIn}`, done.crew.id);
  new SdkPreview(s.db).set(opts.preview ?? false);
  const result = await s.world.revive(done.team.id);
  const leadPane = s.f.started[0]!.paneId;
  s.world.invalidate();
  const lead = { harness: "claude" as const, sessionId: LEAD, paneId: leadPane, cwd: result.team.path! };
  s.f.started.length = 0;
  s.f.prompts.length = 0;
  return { ...done, revived: result.team, lead };
}

test("the lead of a revived project brings back a crew member that worked beside it: its own conversation, in a pane in the lead's checkout", async (t) => {
  const s = setup(t);
  const { f, world, transcript } = s;
  const { crew, revived, lead } = await revivedWithCrew(s);
  const back = await world.reviveCrew(lead, crew.name);
  assert.equal(back.inOffice, false);
  assert.equal(back.branch, null, "it works in the lead's checkout, as it did");
  const [start] = f.started;
  assert.deepEqual(start!.args.slice(0, 4), ["--resume", CREW, "--system-prompt-snapshot", "off"], "its own conversation, on the brief passed now");
  assert.equal(f.panes.find((p) => p.id === start!.paneId)!.cwd, revived.path);
  assert.ok(existsSync(transcript(revived.path!, CREW)));
  const note = f.prompts.find((p) => p.paneId === start!.paneId)!.text;
  assert.match(note, new RegExp(`You were ${crew.name}, on the crew of Atoms`));
  assert.match(note, /beside your lead/);
  assert.ok(!note.includes(CREW), "no session id in the note");
  await refused(world.reviveCrew(lead, crew.name), 409, "already_back");
});

test("a crew member that had a crew worktree comes back in a fresh one under its old name", async (t) => {
  const s = setup(t);
  const { root, dir, f, world, transcript } = s;
  const { crew, lead } = await revivedWithCrew(s, { crewIn: "forge" });
  const back = await world.reviveCrew(lead, crew.name.toUpperCase());
  const forge = join(dir, "repo-forge");
  assert.equal(back.branch, "worktree-forge");
  assert.equal(git(forge, "rev-parse", "HEAD"), git(root, "rev-parse", "main"), "made from the landing branch, as crew_start makes it");
  assert.deepEqual(f.started[0]!.args.slice(0, 2), ["--resume", CREW]);
  assert.equal(f.panes.find((p) => p.id === f.started[0]!.paneId)!.cwd, forge);
  assert.ok(existsSync(transcript(back.path, CREW)), "route B into its new folder");
  assert.match(f.prompts[0]!.text, /Your old worktree is gone; you work now in a new crew worktree/);
  assert.ok((world.state().teams.find((x) => x.path === lead.cwd)?.crewWorktrees ?? []).some((c) => c.path === back.path || c.path === forge), "the team's crew worktree, finished as any");
});

test("with Claude sessions in the office on, a revived crew member runs as the office's own session", async (t) => {
  const s = setup(t);
  const { dir, f, world, officeProjects } = s;
  const { crew, lead } = await revivedWithCrew(s, { crewIn: "forge", preview: true });
  const panes = f.panes.length;
  const back = await world.reviveCrew(lead, crew.name);
  assert.equal(back.inOffice, true);
  assert.deepEqual(f.opened.at(-1), { cwd: back.path, seat: "crew", sessionId: CREW });
  assert.ok(existsSync(join(officeProjects, encodeClaudeProjectDir(back.path), `${CREW}.jsonl`)), "into the session's own projects folder");
  assert.ok(!f.started[0]!.args.includes("--resume") && !f.started[0]!.args.includes("--settings"));
  assert.equal(f.panes.length, panes, "no herdr pane for it");
  assert.ok(back.path.endsWith("repo-forge") && existsSync(join(dir, "repo-forge")));
  assert.match(f.prompts.find((p) => p.paneId.startsWith("sdk:"))!.text, /brought you back/);
});

test("a crew member is refused, with nothing made, when it is unknown or its conversation was not kept", async (t) => {
  const s = setup(t);
  const { dir, f, world, transcripts, transcript, atoms } = s;
  const { crew, lead } = await revivedWithCrew(s, { crewIn: "forge" });
  await assert.rejects(world.reviveCrew(lead, "nobody"), (err: unknown) => err instanceof InboxError && err.code === "not_finished_crew" && err.message.includes(crew.name));
  // Claude cleaned its folder, and the office's copy is gone too.
  rmSync(transcript(atoms, CREW), { force: true });
  rmSync(transcripts.get("claude", CREW)!.path, { force: true });
  await refused(world.reviveCrew(lead, crew.name), 409, "conversation_gone");
  assert.ok(!existsSync(join(dir, "repo-forge")), "no worktree was made");
  assert.deepEqual(f.started, []);
});

test("only the lead of a revived project brings back its crew", async (t) => {
  const s = setup(t);
  const { crew, lead } = await revivedWithCrew(s);
  await s.world.reviveCrew(lead, crew.name);
  const member = { harness: "claude" as const, sessionId: CREW, paneId: s.f.started[0]!.paneId };
  await assert.rejects(s.world.reviveCrew(member, crew.name), (err: unknown) => err instanceof InboxError && err.status === 403);
});

const IN_OFFICE = { harness: "claude", model: "opus", thinking: "high", talk: 2, backend: "sdk" } as unknown as CrewChoice;

test("without herdr a project is revived in the office: its worktree by git, and its lead's conversation there, also one that ran in a terminal", async (t) => {
  const s = setup(t);
  const { team } = await finished(s);
  new SdkPreview(s.db).set(true);
  s.f.available = false;
  assert.deepEqual((await s.world.finishedProjects())[0]!.capabilities, { revive: true });

  for (const runs of ["runs", { unsure: "a claude (pid 7) runs in its checkout" }] as const) {
    s.f.runs = runs;
    await refused(s.world.revive(team.id), 409, "session_running");
  }
  assert.ok(!existsSync(s.atoms) && !s.f.opened.length, "nothing was made while it may run elsewhere");

  s.f.runs = "no";
  const result = await s.world.revive(team.id);
  assert.match(result.note, /conversation is resumed in the office/);
  assert.equal(git(result.team.path!, "rev-parse", "HEAD"), git(s.root, "rev-parse", "main"));
  assert.deepEqual([s.f.made, s.f.panes], [0, []], "herdr was asked for nothing");
  assert.deepEqual(s.f.opened, [{ cwd: result.team.path!, seat: "lead", sessionId: LEAD }]);
  const lead = s.world.state().agents.find((a) => a.teamId === result.team.id && a.role === "lead");
  assert.equal(lead?.paneId, s.f.started[0]!.paneId);
  assert.match(s.f.prompts.at(-1)!.text, /is revived now/);
});

test("without herdr a lead's session that does not start is said, no fresh one takes its conversation's place, and it can be revived again", async (t) => {
  const s = setup(t);
  s.f.lead = IN_OFFICE;
  const { team } = await finished(s);
  new SdkPreview(s.db).set(true);
  s.f.available = false;
  s.f.office = "fails";
  await assert.rejects(s.world.revive(team.id), (e: InboxError) => e.status === 502 && /no lead is running in it \(the office could not start its session: .*Finish it, and Atoms can be revived again/.test(e.message));
  assert.equal(s.f.started.length, 1, "one try, on its conversation");
  assert.deepEqual(s.f.ended.length, 1, "and nothing left running");
  s.f.office = "ok";
  s.db.prepare("DELETE FROM teams").run();
  git(s.root, "worktree", "remove", "--force", s.atoms);
  assert.equal((await s.world.revive(team.id)).resumed, true);
});

for (const herdr of [true, false]) test(`a fresh lead starts in the office when the guide's lead choice runs there (herdr ${herdr ? "up" : "down"})`, async (t) => {
  const s = setup(t);
  s.f.lead = IN_OFFICE;
  const { team } = await finished(s);
  new SdkPreview(s.db).set(true);
  s.db.prepare("UPDATE finished_sessions SET resume_token = NULL").run();
  s.f.available = herdr;
  const result = await s.world.revive(team.id);
  assert.match(result.note, /starts fresh in the office with a handoff/);
  assert.deepEqual(s.f.opened.map((o) => [o.cwd, o.seat, o.sessionId]), [[result.team.path!, "lead", undefined]]);
  const [start] = s.f.started;
  assert.ok(officeToolsFlags().every((x) => start!.args.includes(x)));
  assert.ok(!s.f.panes.some((p) => p.cwd === result.team.path), "no pane is left");
  const lead = s.world.state().agents.find((a) => a.paneId === start!.paneId)!;
  assert.deepEqual([lead.role, lead.teamId, s.world.messages.talkOf(lead.id)], ["lead", result.team.id, 2]);
  assert.match(s.f.prompts.at(-1)!.text, /could not come back/);
});

test("a fresh lead that cannot start in the office starts in herdr's pane, and says why; without herdr nobody runs and it is said", async (t) => {
  const s = setup(t);
  s.f.lead = IN_OFFICE;
  s.f.office = "fails";
  const { team } = await finished(s);
  new SdkPreview(s.db).set(true);
  s.db.prepare("UPDATE finished_sessions SET resume_token = NULL").run();
  const result = await s.world.revive(team.id);
  assert.match(result.note, /could not start in the office \(.*\), so it runs in a terminal/);
  assert.ok(!s.f.started.at(-1)!.paneId.startsWith("sdk:"));
  s.db.prepare("DELETE FROM teams").run();
  s.f.available = false;
  await assert.rejects(s.world.revive(team.id), (e: InboxError) => e.status === 502 && /no lead is running in it \(the office could not start its session/.test(e.message));
});

test("without herdr a revived project's crew come back in the office, not while the conversation may run in a terminal, and not half made", async (t) => {
  const s = setup(t);
  const { crew, lead } = await revivedWithCrew(s, { crewIn: "lab", preview: true });
  s.f.available = false;
  s.f.runs = "runs";
  await refused(s.world.reviveCrew(lead, crew.name), 409, "already_back");
  s.f.runs = "no";
  s.f.office = "fails";
  await assert.rejects(s.world.reviveCrew(lead, crew.name), /the office could not start its session .*herdr is not running to open a terminal.*nothing is left of it/);
  assert.ok(!existsSync(join(s.dir, "repo-lab")));
  s.f.office = "ok";
  const back = await s.world.reviveCrew(lead, crew.name);
  assert.deepEqual([back.inOffice, back.path], [true, join(s.dir, "repo-lab")]);
});
