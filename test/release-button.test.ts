// The Release button: what waits on origin/dev, what holds a release back, the pull request read through a fake gh,
// and the press that makes one "Office release" project. With real git repositories; nothing reaches GitHub.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { createOffice } from "../src/server/office.ts";
import { Release, RELEASE_AGAIN, RELEASE_BRIEF, RELEASE_TEAM, type Gh, type ReleaseOffice } from "../src/server/release.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { AwaitingAction, AwaitingEntry } from "../src/shared/awaiting.ts";
import { git, tempDir } from "./helpers.ts";

/** The office's repository: a main checkout whose origin holds main and, with `dev`, a dev branch at the same commit. */
function repository(t: TestContext, { dev = true } = {}) {
  const dir = realpathSync(tempDir(t, "release"));
  const origin = join(dir, "origin.git"), root = join(dir, "office");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  const commit = (file: string, text = file) => { writeFileSync(join(root, file), `${text}\n`); git(root, "add", "."); git(root, "commit", "-qm", file); };
  commit("a.txt");
  git(root, "remote", "add", "origin", origin);
  git(root, "push", "-q", "origin", "main");
  if (dev) { git(root, "switch", "-qc", "dev"); git(root, "push", "-q", "origin", "dev"); }
  return {
    dir, origin, root,
    /** A change landed on origin/dev. */
    land: (file: string) => { commit(file); git(root, "push", "-q", "origin", "dev"); },
    /** GitHub takes what dev holds now into main as one commit of its own; the office has not fetched it. */
    squashOnGitHub: () => {
      const made = git(origin, "commit-tree", "dev^{tree}", "-p", "main", "-m", "release");
      git(origin, "update-ref", "refs/heads/main", made);
      return git(origin, "rev-parse", "main^{tree}");
    },
    fetch: () => git(root, "fetch", "-q", "origin"),
  };
}

/** A GitHub that answers as told and counts what it was asked. */
function fakeGh() {
  const state = { prs: [] as unknown[], tree: null as string | null, error: null as unknown, calls: [] as string[][] };
  const gh: Gh = async (args) => {
    state.calls.push(args);
    if (state.error) throw state.error;
    if (args[0] === "pr") return JSON.stringify(state.prs);
    if (state.tree) return `${state.tree}\n`;
    throw new Error("no such branch");
  };
  return { gh, state };
}

const nobody: ReleaseOffice = {
  state: () => ({ teams: [], agents: [] }),
  createTeam: async () => { throw new Error("not in this test"); },
  instruct: () => { throw new Error("not in this test"); },
  awaiting: () => [],
  finishedRepository: () => null,
};

function release(codeRoot: string, office: Partial<ReleaseOffice> = {}) {
  const github = fakeGh();
  let at = 1_000_000;
  const made = new Release({ ...nobody, ...office }, { codeRoot, gh: github.gh, now: () => at });
  return { release: made, github: github.state, later: (ms: number) => { at += ms; } };
}

const open = (checks: unknown[]) => [{ number: 7, url: "https://github.test/o/r/pull/7", statusCheckRollup: checks }];
const run = (status: string, conclusion: string | null = null) => ({ status, conclusion });

test("without origin/dev the button says so, and GitHub is not asked", async (t) => {
  const repo = repository(t, { dev: false });
  const f = release(repo.root);
  const view = await f.release.view();
  assert.equal(view.blocked?.label, "no dev branch yet");
  assert.match(view.blocked!.detail, /origin\/dev does not exist yet/);
  assert.deepEqual(f.github.calls, []);
  await assert.rejects(f.release.press("r1"), { status: 409, message: /origin\/dev does not exist yet/ });

  const bare = release(realpathSync(tempDir(t, "release-nogit")));
  assert.equal((await bare.release.view()).blocked?.label, "not a git checkout");
});

test("it counts what dev holds that main lacks, however main took it, from a worktree of the repository too", async (t) => {
  const repo = repository(t);
  const worktree = join(repo.dir, "office-worktree");
  git(repo.root, "worktree", "add", "-q", "--detach", worktree);
  const f = release(worktree);
  let view = await f.release.view();
  assert.deepEqual([view.waiting, view.blocked?.label], [0, "nothing waiting"]);

  repo.land("b.txt");
  repo.land("c.txt");
  f.later(30_000);
  view = await f.release.view();
  assert.deepEqual([view.waiting, view.blocked], [2, null]);

  // Merged on GitHub as a squash, and nothing fetched here: main's content as GitHub has it is what counts.
  f.github.tree = repo.squashOnGitHub();
  repo.land("d.txt");
  f.later(30_000);
  assert.equal((await f.release.view()).waiting, 1);

  // Without GitHub the fetched origin/main says the same.
  repo.fetch();
  f.github.tree = null;
  f.github.error = Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
  f.later(30_000);
  view = await f.release.view();
  assert.deepEqual([view.waiting, view.blocked, view.prProblem], [1, null, "gh is not installed"]);
});

test("the pull request's checks read running, failing and green; GitHub is asked at most every 30 s, by all pages together", async (t) => {
  const repo = repository(t);
  repo.land("b.txt");
  const f = release(repo.root);
  f.github.prs = open([run("IN_PROGRESS"), run("COMPLETED", "SUCCESS"), { state: "PENDING" }]);
  const [one, two] = await Promise.all([f.release.view(), f.release.view()]);
  assert.deepEqual(one.pr, { number: 7, url: "https://github.test/o/r/pull/7", checks: "running", running: 2, failing: 0 });
  assert.deepEqual(two.pr, one.pr);
  assert.equal(f.github.calls.length, 2, "one list and one branch read for both");

  f.github.prs = open([run("COMPLETED", "FAILURE"), run("QUEUED"), { state: "SUCCESS" }]);
  f.later(29_999);
  assert.equal((await f.release.view()).pr?.checks, "running");
  assert.equal(f.github.calls.length, 2);
  f.later(1);
  assert.deepEqual([(await f.release.view()).pr?.checks, f.github.calls.length], ["failing", 4]);

  f.github.prs = open([run("COMPLETED", "SUCCESS"), run("COMPLETED", "SKIPPED"), { state: "SUCCESS" }]);
  f.later(30_000);
  assert.equal((await f.release.view()).pr?.checks, "green");
  f.github.prs = open([]);
  f.later(30_000);
  assert.equal((await f.release.view()).pr?.checks, "none");

  f.github.prs = { message: "Not Found" } as never;
  f.later(30_000);
  assert.ok((await f.release.view()).prProblem, "an answer that cannot be read is said, never thrown");

  f.github.error = Object.assign(new Error("Command failed"), { code: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login\n" });
  f.later(30_000);
  const out = await f.release.view();
  assert.deepEqual([out.pr, out.prProblem, out.blocked], [null, "gh is not signed in", null], "the button still works");
});

/** A real office world on a fake herdr, with a Release for the repository. */
function world(t: TestContext) {
  const repo = repository(t);
  repo.land("b.txt");
  const live: LiveAgent[] = [];
  const folders = new Map<string, string>();
  const briefs: string[] = [];
  const prompts: string[] = [];
  let panes = 0;
  const source: AgentSource = {
    available: () => true, live: () => live, prompt: async (_pane, text) => { prompts.push(text); }, notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      await new Promise((r) => setTimeout(r, 30));
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      const paneId = `w${++panes}:p1`;
      folders.set(paneId, place.path);
      return { paneId };
    },
    startAgent: async (paneId, name, harness, args) => {
      briefs.push(args[args.indexOf("--append-system-prompt") + 1]!);
      live.push({ paneId, harness, sessionId: paneId, cwd: folders.get(paneId)!, status: "working", title: null, name });
    },
    closePane: async () => {}, removeWorktree: async () => {},
  };
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const office = new World(db, source, () => ({ tasks: [], projects: [], items: [] }));
  const f = release(repo.root, {
    state: () => office.snapshot(),
    createTeam: (input) => office.createTeam(input),
    instruct: (teamId, input) => office.messages.instruct(teamId, input),
  });
  const projects = () => office.state().teams.filter((x) => x.name === RELEASE_TEAM);
  const told = () => office.state().withFounder.concat(office.state().messages).filter((m) => m.text === RELEASE_AGAIN).map((m) => m.id);
  return { ...f, repo, office, briefs, prompts, projects, told: () => new Set(told()).size };
}

test("two presses at once make one project; a repeated request does nothing; a later press tells its lead", async (t) => {
  const f = world(t);
  await f.office.createTeam({ name: "Release to main", purpose: "FysikLab's own.", repository: f.repo.root });
  const [first, second] = await Promise.all([f.release.press("r1"), f.release.press("r2")]);
  assert.deepEqual([first.started, second.started, f.projects().length], [true, true, 1]);
  assert.ok(f.briefs.at(-1)!.includes(RELEASE_BRIEF));
  assert.ok(f.prompts.at(-1)!.includes(RELEASE_BRIEF));
  assert.equal(f.briefs.length, 2);

  await f.release.press("r1");
  await f.release.press("r2");
  assert.equal(f.told(), 0, "the same request again is no new press");

  const again = await f.release.press("r3");
  assert.equal(again.started, false);
  await f.release.press("r3");
  assert.deepEqual([f.told(), f.projects().length, f.briefs.length], [1, 1, 2]);
  const lead = f.office.state().agents.find((a) => a.teamId === f.projects()[0]!.id && a.role === "lead")!;
  assert.ok(f.office.state().messages.concat(f.office.state().withFounder).some((m) => m.text === RELEASE_AGAIN && m.deliveries.some((d) => d.agentId === lead.id)));
});

test("a project of that name in another repository is not the release's", async (t) => {
  const f = world(t);
  const other = repository(t);
  await f.office.createTeam({ name: RELEASE_TEAM, purpose: "Another's.", repository: other.root });
  await assert.rejects(f.release.press("r1"), { status: 409, message: /not this repository's/ });
  assert.equal(f.told(), 0);
});

test("page comments about the office hold the release back; other repositories' do not", async (t) => {
  const repo = repository(t);
  repo.land("b.txt");
  const other = repository(t);
  const lane = join(repo.dir, "lane");
  git(repo.root, "worktree", "add", "-q", "--detach", lane);
  const team = (id: string, path: string | null) => ({ id, name: id, path, worktrees: [] as string[] });
  const entries: AwaitingEntry[] = [];
  const waits = (teamId: string, action: AwaitingAction) => entries.push({ comment: { teamId } as AwaitingEntry["comment"], action, since: "", releaseWithout: false, waitingOn: null });
  const f = release(repo.root, {
    state: () => ({
      teams: [team("office", lane), team("standing", null), team("elsewhere", other.root), team("empty", null)] as never,
      agents: [{ teamId: "standing", cwd: repo.root, role: "lead" }] as never,
    }),
    finishedRepository: (id) => (id === "finished" ? repo.root : null),
    awaiting: () => entries,
  });

  waits("elsewhere", "judge");
  assert.equal((await f.release.view()).blocked, null, "another project's comments are its own business");
  waits("empty", "judge");
  waits("gone", "answer");
  let view = await f.release.view();
  assert.deepEqual([view.blocked, view.unplaced], [null, 2], "a team whose repository cannot be told holds nothing back, and is counted");

  waits("office", "judge");
  waits("standing", "answer");
  waits("finished", "waiting");
  view = await f.release.view();
  assert.equal(view.blocked?.label, "1 to judge, 1 to answer, 1 being reworked");
  assert.equal(view.waiting, 1);
  await assert.rejects(f.release.press("r1"), { status: 409, message: /page comments about the office: 1 to judge/ });
});

test("the route shows the view to anyone and takes a press only from the office's own page", async (t) => {
  const repo = repository(t, { dev: false });
  const dir = join(repo.dir, "data");
  mkdirSync(dir);
  const github = fakeGh();
  const office = createOffice({
    dir, startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
    herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" }, claudeProjects: join(dir, "claude"),
    release: { codeRoot: repo.root, gh: github.gh }, log: () => {},
  });
  const server = createInboxServer(office.inbox, office.herdr, { ...office, port: 49999, staticDir: null });
  t.after(() => { server.close(); office.stop(); });
  const request = (method: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: { error?: string; blocked?: { label: string } } }>((resolve) => {
    const req = Object.assign(Readable.from([Buffer.from(method === "GET" ? "" : JSON.stringify({ requestId: "r1" }))]), {
      method, url: "/api/release", headers: { host: "localhost:49999", "content-type": "application/json", ...headers },
    }) as unknown as IncomingMessage;
    let status = 0;
    server.emit("request", req, { setHeader: () => {}, writeHead: (code: number) => { status = code; }, end: (body: string) => resolve({ status, body: JSON.parse(body) }) } as unknown as ServerResponse);
  });

  const view = await request("GET");
  assert.deepEqual([view.status, view.body.blocked?.label], [200, "no dev branch yet"]);
  for (const headers of [{}, { origin: "http://elsewhere.test" }] as Record<string, string>[]) {
    assert.equal((await request("POST", headers)).status, 403);
  }
  const pressed = await request("POST", { origin: "http://localhost:49999" });
  assert.deepEqual([pressed.status, pressed.body.error], [409, "origin/dev does not exist yet, so there is nothing to release"]);
  assert.deepEqual(github.state.calls, []);
});
