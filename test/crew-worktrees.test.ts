// Crew start in a worktree of their own by default (DESIGN, "Crew start in a worktree of their own by default"):
// `inbox pane` makes a crew worktree from where the team's work lands, hands it a dev server port when the
// repository declares one, and `inbox pane finish` / finishing the team takes worktree, branch and port back.
// `--shared` keeps the old shared pane. herdr is a fake here (and a stand-in script for the CLI's own split):
// no real pane or agent starts. Its `createWorktree` makes the worktree with git, as herdr does, and its
// `removeWorktree` removes one without --force, as herdr may. `herdr091` is a fake that behaves as herdr 0.9.1's own log
// shows it did when crew-1 and crew-2 were left half removed.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { parseAdapter } from "../src/server/adapter.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { freePort, notStartedBy, portBusy, processesIn, programName, removeWorktreeWithGit } from "../src/server/worktrees.ts";
import { git, gitTemplates, listenMade, noPresence, tempDir } from "./helpers.ts";

const run = promisify(execFile);

/** Four ports in a row that nothing listens on now, below the kernel's ephemeral range. */
async function freeRange(n = 4): Promise<[number, number]> {
  for (let from = 41_000 + (process.pid % 500) * 8; from < 48_000; from += n) {
    let all = true;
    for (let p = from; p < from + n && all; p++) all = !(await portBusy(p));
    if (all) return [from, from + n - 1];
  }
  throw new Error("no free port range");
}

const copyRepository = gitTemplates("crew-worktrees", (dir, adapter: object | null) => {
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", root);
  writeFileSync(join(root, "a.txt"), "a\n");
  writeFileSync(join(root, ".gitignore"), "node_modules/\n");
  if (adapter) writeFileSync(join(root, "orchestrator.json"), JSON.stringify(adapter));
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  git(root, "branch", "dev");
  git(root, "checkout", "-q", "dev");
  writeFileSync(join(root, "dev.txt"), "on dev\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "dev work");
  git(root, "checkout", "-q", "main");
});

/**
 * A repository whose main checkout `repo` is on `main`, with a `dev` branch one commit ahead (where work lands when
 * orchestrator.json says so) and `.gitignore` ignoring `node_modules/` as a folder, the way FysikLab's root does.
 */
function repository(t: TestContext, adapter: object | null = null) {
  const dir = tempDir(t, "crew-worktrees-");
  copyRepository(dir, adapter);
  return { dir, root: join(dir, "repo") };
}

/** An office with a fake herdr that is up unless `herdr` is false; it records the panes opened, with their environment. `herdr091` replaces it. */
function office(t: TestContext, herdr = true, custom: AgentSource | null = null) {
  const db = openDatabase(":memory:");
  const files = tempDir(t, "crew-worktrees-files-");
  const inbox = new Inbox(db, join(files, "files"), noPresence);
  let live: LiveAgent[] = [];
  let up = herdr;
  let paneFails: string | null = null;
  let onClose = () => {};
  let shells: Record<string, number[]> | null = null;
  let panes = 0;
  let roots = 0;
  const created: Array<{ path: string; base: string | null }> = [];
  const opened: Array<{ cwd: string; beside: string | null; env: Record<string, string> }> = [];
  const closed: string[] = [];
  const source: AgentSource = {
    available: () => up,
    live: () => live,
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      created.push({ path: place.path, base: place.base });
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: `w9:p${++roots}` };
    },
    openPane: async (cwd, beside, _label, env = {}) => {
      if (paneFails) throw new Error(paneFails);
      opened.push({ cwd, beside, env });
      return `w2:p${++panes}`;
    },
    startAgent: async () => {},
    closePane: async (paneId) => { closed.push(paneId); onClose(); },
    panes: async () => [],
    paneProcesses: async (paneId) => { if (!shells?.[paneId]) throw new Error("herdr cannot say"); return shells[paneId]; },
    workspaces: async () => [],
    closeWorkspace: async () => {},
    removeWorktree: async (repoRoot, path) => void git(repoRoot, "worktree", "remove", path),
  };
  const world = new World(db, custom ?? source, () => inbox.state(), undefined, undefined, { decisions: inbox });
  t.after(() => db.close());
  return {
    db, inbox, world, created, opened, closed,
    setLive: (next: LiveAgent[]) => void (live = next),
    herdr: (on: boolean) => void (up = on),
    failPane: (why: string | null) => void (paneFails = why),
    shellOf: (next: Record<string, number[]>) => void (shells = next),
    whenClosing: (act: () => void) => void (onClose = act),
  };
}

const desktop = (cwd: string, sessionId = "lead") => ({ harness: "claude" as const, sessionId, cwd });
const claude = (paneId: string, cwd: string, status: LiveAgent["status"] = "idle"): LiveAgent =>
  ({ paneId, harness: "claude", sessionId: `s-${paneId}`, cwd, status, title: null, name: null });
const branchExists = (root: string, branch: string) => { try { git(root, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`); return true; } catch { return false; } };
const crewOf = (o: ReturnType<typeof office>, teamId: string) => o.world.state().teams.find((x) => x.id === teamId)?.crewWorktrees ?? [];
const commit = (cwd: string, file: string) => { mkdirSync(dirname(join(cwd, file)), { recursive: true }); writeFileSync(join(cwd, file), `${file}\n`); git(cwd, "add", "."); git(cwd, "commit", "-qm", file); };

/** A project led by a desktop session in the main checkout, with a member working in the project's own worktree on a commit of its own. */
async function project(t: TestContext, adapter: object | null = null, herdr = true, custom: AgentSource | null = null) {
  const { dir, root } = repository(t, adapter);
  const o = office(t, herdr, custom);
  const { team } = await o.world.createDesktopTeam(desktop(root), { name: "Atlas" });
  commit(team.path, "project.txt");
  const mate = desktop(team.path, "mate");
  o.world.hello(mate);
  return { dir, root, o, team, mate };
}

test("inbox pane makes a crew worktree by default: crew-N, from where work lands, never the caller's checkout, and the team's", async (t) => {
  const { dir, root, o, team, mate } = await project(t);
  const made = await o.world.openWorktree(mate, undefined);
  const path = join(dir, "repo-crew-1");
  // No integrationBranch: work lands on the main checkout's branch, not on the member's project branch with its own commit.
  // herdr's first pane went to the project's own worktree, so the crew's is its second.
  assert.deepEqual(made, { paneId: "w9:p2", path, branch: "worktree-crew-1", base: "main", devServer: null }, "the pane herdr opened in it");
  assert.deepEqual(o.created.at(-1), { path, base: "main" }, "made through herdr, as --worktree always was");
  assert.equal(git(path, "rev-parse", "HEAD"), git(root, "rev-parse", "main"));
  assert.notEqual(git(path, "rev-parse", "HEAD"), git(team.path, "rev-parse", "HEAD"));
  assert.deepEqual(o.opened, [], "no port, so no second pane");
  assert.deepEqual(crewOf(o, team.id), [{ path, devPort: null }]);

  // The next one is crew-2; a folder or branch already there is passed over.
  assert.equal((await o.world.openWorktree(mate, undefined)).path, join(dir, "repo-crew-2"));
  mkdirSync(join(dir, "repo-crew-3"));
  git(root, "branch", "worktree-crew-4");
  assert.equal((await o.world.openWorktree(mate, undefined)).path, join(dir, "repo-crew-5"));

  // Whoever starts there is on the team as a member.
  const kepler = o.world.hello(desktop(path, "kepler"));
  assert.equal(kepler.team?.id, team.id);
  assert.equal(o.world.state().agents.find((a) => a.id === kepler.agentId)?.role, "member");
});

test("a crew worktree starts from the integration branch orchestrator.json names: origin's as last fetched, else the local one, and nothing is fetched", async (t) => {
  const { dir, root, o, mate } = await project(t, { integrationBranch: "dev" });
  const local = await o.world.openWorktree(mate, "local", { pane: false });
  assert.equal(local.base, "dev");
  assert.equal(git(local.path, "rev-parse", "HEAD"), git(root, "rev-parse", "dev"));

  // With origin/dev fetched, that is where work lands, even with the local dev ahead of it.
  const origin = join(dir, "origin.git");
  git(dir, "init", "-q", "--bare", origin);
  git(root, "remote", "add", "origin", origin);
  git(root, "push", "-q", "origin", "dev");
  git(root, "fetch", "-q", "origin");
  const fetched = git(root, "rev-parse", "refs/remotes/origin/dev");
  git(root, "checkout", "-q", "dev");
  commit(root, "local-only.txt");
  git(root, "checkout", "-q", "main");
  // Someone else lands on origin's dev after the last fetch.
  const other = join(dir, "other");
  git(dir, "clone", "-q", "-b", "dev", origin, other);
  commit(other, "landed-elsewhere.txt");
  git(other, "push", "-q", "origin", "dev");

  const made = await o.world.openWorktree(mate, "remote");
  assert.equal(made.base, "origin/dev");
  assert.deepEqual(o.created.at(-1), { path: made.path, base: "origin/dev" }, "herdr is given the base");
  assert.equal(git(made.path, "rev-parse", "HEAD"), fetched, "origin/dev as last fetched");
  assert.equal(git(root, "rev-parse", "refs/remotes/origin/dev"), fetched, "the office fetched nothing");
  assert.throws(() => git(made.path, "rev-parse", "--abbrev-ref", "@{upstream}"), /upstream/, "its branch tracks nothing, so a push never reaches dev");
  const checkout = await o.world.openWorktree(mate, "desk", { pane: false });
  assert.equal(git(checkout.path, "rev-parse", "HEAD"), fetched, "inbox team checkout starts there too, with git");
  assert.throws(() => git(checkout.path, "rev-parse", "--abbrev-ref", "@{upstream}"), /upstream/);
});

test("inbox pane --shared (and --cwd) opens a pane in the caller's checkout instead, through the CLI, and makes no worktree", async (t) => {
  const { dir, o, team } = await project(t);
  o.setLive([claude("w1:p1", team.path)]);
  const { server } = await listenMade((port) => createInboxServer(o.inbox, null, { port, staticDir: null, world: o.world }));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const log = join(dir, "herdr-args");
  const herdrBin = join(dir, "herdr");
  // A stand-in for the CLI's own herdr calls: it records each command and answers `pane layout` and `pane split`.
  writeFileSync(herdrBin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncase "$1 $2" in\n  "pane layout") echo '{"result":{"layout":{"panes":[{"pane_id":"w1:p1","rect":{"x":0,"y":0,"width":200,"height":50}}]}}}' ;;\n  "pane split") echo '{"result":{"pane":{"pane_id":"w1:p7"}}}' ;;\n  *) exit 1 ;;\nesac\n`);
  chmodSync(herdrBin, 0o755);
  const env = { PATH: process.env.PATH ?? "", HOME: tempDir(t, "crew-worktrees-home-"), SHELL: "/usr/bin/false", INBOX_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, HERDR_PANE_ID: "w1:p1", HERDR_BIN_PATH: herdrBin };
  const inbox = (...args: string[]) => run(process.execPath, [join(import.meta.dirname, "..", "bin", "inbox"), ...args], { cwd: team.path, env, encoding: "utf8" });
  const herdrSaw = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);

  const shared = await inbox("pane", "--shared");
  assert.equal(shared.stdout, "w1:p7\n");
  assert.match(herdrSaw().join("\n"), new RegExp(`^pane split w1:p1 .*--cwd ${team.path} `, "m"), "split in the caller's tab, in its own checkout");
  assert.deepEqual(crewOf(o, team.id), [], "no worktree");
  assert.equal((o.db.prepare("SELECT team_id FROM pane_teams WHERE pane_id = 'w1:p7'").get() as { team_id: string } | undefined)?.team_id, team.id, "the pane is the team's crew");

  // The default makes the worktree in the office, which opens its pane: the CLI asks herdr nothing itself.
  const before = herdrSaw().length;
  const made = await inbox("pane");
  assert.equal(made.stdout, "w9:p2\n", "the pane id alone on stdout, for P=$(inbox pane)");
  assert.match(made.stderr, new RegExp(`worktree ${join(dir, "repo-crew-1")} on branch worktree-crew-1 from main`));
  assert.match(made.stderr, /inbox pane finish crew-1/);
  assert.equal(herdrSaw().length, before);
  assert.deepEqual(crewOf(o, team.id).map((c) => c.path), [join(dir, "repo-crew-1")]);

  await assert.rejects(inbox("pane", "--worktree", "x", "--shared"), /pick one/);

  const finished = await inbox("pane", "finish", "crew-1");
  assert.match(finished.stdout, /crew-1 is finished: .*repo-crew-1 is removed/);
  assert.ok(!existsSync(join(dir, "repo-crew-1")));
  assert.deepEqual(crewOf(o, team.id), []);
});

test("each crew worktree is handed its own dev server port, passed to its pane and shown in inbox team; a port in use or held is passed over", async (t) => {
  const range = await freeRange(4);
  const devServer = { ports: range, env: "SIM_DEV_PORT", command: "npm run dev" };
  const { o, team, mate } = await project(t, { devServer, preview: { base: "http://localhost:3000" } });
  // Something already listens on the first port (a lane's dev server started by hand).
  const squatter: Server = createServer();
  await new Promise<void>((done) => squatter.listen(range[0], "127.0.0.1", done));
  t.after(() => void squatter.close());

  // Two at once never get the same port.
  const [one, two] = await Promise.all([o.world.openWorktree(mate, undefined), o.world.openWorktree(mate, undefined)]);
  const ports = [one.devServer!.port, two.devServer!.port].sort();
  assert.deepEqual(ports, [range[0] + 1, range[0] + 2]);
  assert.deepEqual(one.devServer, { port: one.devServer!.port, env: "SIM_DEV_PORT", url: `http://localhost:${one.devServer!.port}`, command: "npm run dev" });
  // herdr's worktree create takes no environment: the crew's pane is split from the one it opened, with the port, and that one closed.
  assert.deepEqual(o.opened.map((p) => p.env).sort((a, b) => a.SIM_DEV_PORT!.localeCompare(b.SIM_DEV_PORT!)), ports.map((p) => ({ SIM_DEV_PORT: String(p) })), "each pane is given its port");
  assert.deepEqual(o.opened.map((p) => p.beside).sort(), ["w9:p2", "w9:p3"]);
  assert.deepEqual([one.paneId, two.paneId].sort(), ["w2:p1", "w2:p2"]);
  assert.deepEqual([...o.closed].sort(), ["w9:p2", "w9:p3"]);
  assert.deepEqual(crewOf(o, team.id).map((c) => c.devPort).sort(), ports);
  // The database holds one worktree per port.
  assert.throws(() => o.db.prepare("UPDATE team_worktrees SET dev_port = ? WHERE path = ?").run(one.devServer!.port, two.path), /UNIQUE/);

  // inbox team: the lead sees each crew worktree with its port; the member working in one sees its own.
  assert.match(o.world.brief(desktop(team.path.replace(/-atlas$/, ""))).state ?? "", new RegExp(`Crew worktrees: repo-crew-\\d \\(.*dev server port ${ports[0]} \\(SIM_DEV_PORT=${ports[0]}, npm run dev; http://localhost:${ports[0]}\\)\\)`));
  o.world.hello(desktop(one.path, "kepler"));
  assert.match(o.world.brief(desktop(one.path, "kepler")).state ?? "", new RegExp(`Your worktree: ${one.path}, your own, dev server port ${one.devServer!.port} `));

  // The last free port goes to a third; a fourth finds none and nothing is made.
  const three = await o.world.openWorktree(mate, undefined, { pane: false });
  assert.equal(three.devServer!.port, range[1]);
  await assert.rejects(o.world.openWorktree(mate, "four", { pane: false }), (e: { status: number; code: string }) => e.status === 409 && e.code === "no_dev_port");
  assert.ok(!existsSync(join(team.path, "..", "repo-four")));
  assert.equal(branchExists(team.path, "worktree-four"), false);
});

test("a worktree's port is freed when it goes: finished, removed on the Edit form, or with its team", async (t) => {
  const range = await freeRange(4);
  const { root, o, team, mate } = await project(t, { devServer: { ports: range } });
  const a = await o.world.openWorktree(mate, "a", { pane: false });
  const b = await o.world.openWorktree(mate, "b", { pane: false });
  assert.deepEqual([a.devServer?.env, a.devServer?.port, b.devServer?.port], ["PORT", range[0], range[0] + 1]);

  await o.world.finishWorktree(mate, "a");
  assert.deepEqual(crewOf(o, team.id).map((c) => c.devPort), [range[0] + 1]);
  assert.equal((await o.world.openWorktree(mate, "c", { pane: false })).devServer?.port, range[0], "its port is handed out again");

  o.world.removeWorktree(team.id, b.path);
  assert.ok(existsSync(b.path), "the Edit form only lets it go");
  assert.equal((await o.world.openWorktree(mate, "d", { pane: false })).devServer?.port, range[0] + 1);

  // The project's own branch has a commit of its own: Finish anyway, which keeps that branch.
  await o.world.deleteTeam(team.id, { force: true });
  assert.deepEqual(o.db.prepare("SELECT path, dev_port FROM team_worktrees").all(), [], "no port is held by a team that is gone");
  assert.ok(!existsSync(join(root, "..", "repo-c")) && !existsSync(join(root, "..", "repo-d")), "its crew worktrees went with it");
});

test("a pane that cannot open takes the new worktree back whole: folder, branch, record and port", async (t) => {
  const range = await freeRange(2);
  const { dir, root, o, team, mate } = await project(t, { devServer: { ports: range } });
  o.failPane("server_not_running");
  await assert.rejects(o.world.openWorktree(mate, "gone"), (e: { status: number; message: string }) => e.status === 502 && /nothing is left of it/.test(e.message));
  assert.ok(!existsSync(join(dir, "repo-gone")));
  assert.equal(branchExists(root, "worktree-gone"), false);
  assert.deepEqual(crewOf(o, team.id), []);
  o.failPane(null);
  assert.equal((await o.world.openWorktree(mate, "back")).devServer?.port, range[0]);

  o.herdr(false);
  await assert.rejects(o.world.openWorktree(mate, "nopane"), /herdr is not running: nothing was made/);
  assert.ok(!existsSync(join(dir, "repo-nopane")));
});

test("inbox pane finish refuses unlanded work, removes a landed worktree with its branch, keeps the branch with --force, and never follows a node_modules link", async (t) => {
  const { dir, root, o, team, mate } = await project(t, { integrationBranch: "dev" });
  const made = await o.world.openWorktree(mate, "fix", { pane: false });

  // Dependencies the way FysikLab's worktree setup shares them: a symlink to the main checkout's node_modules
  // (listed by git under a folder-only ignore rule), and an ignored real one.
  const shared = join(root, "node_modules");
  mkdirSync(join(shared, "lib"), { recursive: true });
  writeFileSync(join(shared, "lib", "index.js"), "keep me\n");
  symlinkSync(shared, join(made.path, "node_modules"), "dir");
  mkdirSync(join(made.path, "app", "node_modules"), { recursive: true });
  writeFileSync(join(made.path, "app", ".gitignore"), "/node_modules\n");
  git(made.path, "add", "app/.gitignore");
  git(made.path, "commit", "-qm", "ignore app deps");

  const refuses = (code: string) => (e: { status: number; code: string }) => e.status === 409 && e.code === code;
  // One commit not on dev yet.
  await assert.rejects(o.world.finishWorktree(mate, "fix"), refuses("finish_unlanded"));
  writeFileSync(join(made.path, "wip.txt"), "not committed\n");
  await assert.rejects(o.world.finishWorktree(mate, "fix", { force: true }), refuses("finish_uncommitted"), "--force never passes uncommitted work");
  git(made.path, "add", "wip.txt");
  git(made.path, "commit", "-qm", "wip");
  // Someone working there.
  o.setLive([claude("w1:p4", made.path, "working")]);
  await assert.rejects(o.world.finishWorktree(mate, "fix", { force: true }), refuses("finish_working"));
  o.setLive([]);

  // Land it on dev; now it finishes, its branch is deleted, the link is gone and what it pointed at is not.
  git(root, "checkout", "-q", "dev");
  git(root, "merge", "-q", "--ff-only", "worktree-fix");
  git(root, "checkout", "-q", "main");
  const done = await o.world.finishWorktree(mate, made.path);
  assert.match(done.note, /fix is finished: .*repo-fix is removed\. Branch worktree-fix is deleted: its commits are on dev\./);
  assert.ok(!existsSync(made.path));
  assert.equal(branchExists(root, "worktree-fix"), false);
  assert.equal(readFileSync(join(shared, "lib", "index.js"), "utf8"), "keep me\n", "the link's target is untouched");
  assert.deepEqual(crewOf(o, team.id), []);

  // --force finishes past unlanded commits and keeps the branch.
  const spike = await o.world.openWorktree(mate, "spike", { pane: false });
  commit(spike.path, "spike.txt");
  const forced = await o.world.finishWorktree(mate, "spike", { force: true });
  assert.match(forced.note, /Branch worktree-spike is kept: 1 commit is not on dev yet\./);
  assert.ok(!existsSync(spike.path));
  assert.ok(branchExists(root, "worktree-spike"));

  // A lane someone added is not the office's to remove; an unknown name lists the crew worktrees.
  const lane = join(dir, "repo-lane");
  git(root, "worktree", "add", "-q", "-b", "worktree-lane", lane);
  o.world.addWorktree(team.id, lane);
  await assert.rejects(o.world.finishWorktree(mate, "lane"), refuses("not_crew_worktree"));
  await assert.rejects(o.world.finishWorktree(mate, "nope"), (e: { status: number }) => e.status === 404);
  assert.ok(existsSync(lane));
});

test("finishing a crew worktree never stops what still runs in it, such as its dev server: it refuses and keeps worktree, branch and port", async (t) => {
  const range = await freeRange(2);
  const { root, o, team, mate } = await project(t, { devServer: { ports: range } });
  const made = await o.world.openWorktree(mate, "server", { pane: false });
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: made.path, stdio: "ignore" });
  const exited = new Promise((done) => server.once("exit", done));
  t.after(() => { if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL"); });

  await assert.rejects(o.world.finishWorktree(mate, "server"), (e: { status: number; code: string; message: string }) =>
    e.status === 409 && e.code === "finish_running" && new RegExp(`node \\(pid ${server.pid}\\) runs in .*which the office did not start and does not stop.*Nothing was closed or removed`).test(e.message));
  assert.equal(server.exitCode, null, "still running");
  assert.ok(existsSync(made.path) && branchExists(root, "worktree-server"));
  assert.deepEqual(crewOf(o, team.id), [{ path: made.path, devPort: range[0] }]);

  o.herdr(false);
  await assert.rejects(o.world.finishWorktree(mate, "server"), (e: { code: string; message: string }) => e.code === "finish_running"
    && new RegExp(`node \\(pid ${server.pid}\\) runs in .*which the office did not start and does not stop.*Nothing was closed or removed`).test(e.message));

  // Once the crew stops it, it finishes (here with git, herdr being off).
  server.kill("SIGTERM");
  await exited;
  const done = await o.world.finishWorktree(mate, "server");
  assert.match(done.note, /repo-server is removed, and its dev server port \d+ is free\./);
  assert.ok(!existsSync(made.path));
});

test("finishing the project refuses while a crew worktree holds unlanded work, then removes its crew worktrees with it", async (t) => {
  const { root, o, team, mate } = await project(t, { integrationBranch: "dev" });
  const crew = await o.world.openWorktree(mate, "side", { pane: false });
  // The project's own worktree has a commit of its own: land it first, so only the crew worktree holds anything.
  git(root, "checkout", "-q", "dev");
  git(root, "merge", "-q", "--no-edit", "worktree-atlas");
  git(root, "checkout", "-q", "main");
  commit(crew.path, "side.txt");

  await assert.rejects(o.world.deleteTeam(team.id), (e: { status: number; code: string; message: string }) =>
    e.status === 409 && e.code === "finish_unlanded" && e.message.includes(`1 commit in ${crew.path} not on dev`));
  assert.ok(existsSync(crew.path) && existsSync(team.path), "nothing was removed");

  git(root, "checkout", "-q", "dev");
  git(root, "merge", "-q", "--no-edit", "worktree-side");
  git(root, "checkout", "-q", "main");
  const done = await o.world.deleteTeam(team.id);
  assert.match(done.note, /Crew worktree repo-side: .*repo-side is removed\. Branch worktree-side is deleted/);
  assert.ok(!existsSync(crew.path) && !existsSync(team.path));
  assert.equal(branchExists(root, "worktree-side"), false);
});

test("a standing team disbanded removes its landed crew worktrees and keeps one holding unlanded work on disk, saying so", async (t) => {
  const { root } = repository(t, { integrationBranch: "dev" });
  const o = office(t);
  const team = await o.world.createTeam({ name: "Dispatch", standing: true });
  o.setLive([claude("w1:p1", root)]);
  // Put the agent in the main checkout on the team, as the founder does by dragging it there.
  const lead = o.world.state().agents.find((a) => a.paneId === "w1:p1")!;
  o.world.updateAgent(lead.id, { teamId: team.id });
  const landed = await o.world.openWorktree({ paneId: "w1:p1" }, "done", { pane: false });
  const open = await o.world.openWorktree({ paneId: "w1:p1" }, "open", { pane: false });
  commit(open.path, "open.txt");

  const done = await o.world.deleteTeam(team.id);
  assert.match(done.note, /Dispatch is disbanded\. Crew worktree repo-done: .*repo-done is removed/);
  assert.match(done.note, /Crew worktree repo-open is kept on disk and let go: 1 commit not on dev/);
  assert.ok(!existsSync(landed.path));
  assert.ok(existsSync(open.path) && branchExists(root, "worktree-open"));
  assert.deepEqual(o.db.prepare("SELECT path FROM team_worktrees").all(), []);
});

test("merging a project keeps its crew worktrees as crew worktrees, with their ports", async (t) => {
  const range = await freeRange(2);
  const { o, team, mate } = await project(t, { devServer: { ports: range } });
  const made = await o.world.openWorktree(mate, "kept", { pane: false });
  const target = await o.world.createTeam({ name: "Mission Control", standing: true });
  const { team: merged } = o.world.mergeTeam(team.id, target.id);
  assert.deepEqual(merged.crewWorktrees, [{ path: made.path, devPort: range[0] }]);
  assert.deepEqual(merged.worktrees.sort(), [made.path, team.path].sort());
});

test("orchestrator.json's devServer: a port range and a variable name (PORT by default), or the adapter is withheld", () => {
  const read = (devServer: unknown) => parseAdapter(JSON.stringify({ devServer }), "/repo", "repo");
  assert.deepEqual(read({ ports: [3100, 3139] }).adapter?.devServer, { ports: [3100, 3139], env: "PORT", command: null });
  assert.deepEqual(read({ ports: [3100, 3100], env: "SIM_DEV_PORT", command: "npm run dev" }).adapter?.devServer, { ports: [3100, 3100], env: "SIM_DEV_PORT", command: "npm run dev" });
  for (const bad of [{ ports: [3139, 3100] }, { ports: [80, 90] }, { ports: [3100] }, { ports: [3100, 3101], env: "PATH" }, { ports: [3100, 3101], env: "not a name" }]) {
    const { adapter, problems } = read(bad);
    assert.equal(adapter, null, JSON.stringify(bad));
    assert.match(problems.join(" "), /devServer/);
  }
  assert.equal("devServer" in (parseAdapter("{}", "/repo", "repo").adapter ?? {}), false, "absent unless named");
});

test("freePort hands out the lowest port that is neither taken nor in use, and none when all are", async () => {
  assert.equal(await freePort([3000, 3003], (p) => p === 3000, async (p) => p === 3001), 3002);
  assert.equal(await freePort([3000, 3001], (p) => p === 3000, async () => true), null);
});

/**
 * herdr 0.9.1 as its own server log shows it finishing crew-1 and crew-2 (finish-fix): closing a workspace's last pane
 * closes the workspace in the same request, and `worktree remove` removes a worktree only through a workspace open on it,
 * so with none open it first runs `worktree open`, which makes one with a fresh shell in the folder. Its removal is git's
 * without --force, and a failed one leaves that workspace open. `log` says what happened, in order, and whether the folder
 * was still there when a workspace closed.
 */
function herdr091(lastPaneClosesWorkspace = true) {
  let workspaceNo = 0;
  let paneNo = 0;
  const workspaces = new Map<string, { label: string; checkoutPath: string; repoRoot: string }>();
  const panes: Array<{ paneId: string; workspaceId: string; cwd: string }> = [];
  const log: string[] = [];
  const open = (checkoutPath: string, repoRoot: string, label: string) => {
    const workspaceId = `w${++workspaceNo}`;
    workspaces.set(workspaceId, { label, checkoutPath, repoRoot });
    const pane = { paneId: `${workspaceId}:p${++paneNo}`, workspaceId, cwd: checkoutPath };
    panes.push(pane);
    return pane;
  };
  const close = (workspaceId: string, why: string) => {
    const w = workspaces.get(workspaceId);
    if (!w) throw new Error(`no workspace ${workspaceId}`);
    workspaces.delete(workspaceId);
    for (let i = panes.length - 1; i >= 0; i--) if (panes[i]!.workspaceId === workspaceId) panes.splice(i, 1);
    log.push(`workspace ${workspaceId} closed (${why}), its folder ${existsSync(w.checkoutPath) ? "still there" : "gone"}`);
  };
  const source: AgentSource = {
    available: () => true,
    live: () => [],
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      const pane = open(place.path, repoRoot, place.label);
      log.push(`worktree create ${pane.workspaceId}`);
      return { paneId: pane.paneId };
    },
    openPane: async (cwd, beside) => {
      const workspaceId = beside!.split(":")[0]!;
      const pane = { paneId: `${workspaceId}:p${++paneNo}`, workspaceId, cwd };
      panes.push(pane);
      return pane.paneId;
    },
    startAgent: async () => {},
    closePane: async (paneId) => {
      const at = panes.findIndex((p) => p.paneId === paneId);
      if (at < 0) throw new Error(`no pane ${paneId}`);
      const [pane] = panes.splice(at, 1);
      log.push(`pane ${paneId} closed`);
      if (lastPaneClosesWorkspace && !panes.some((p) => p.workspaceId === pane!.workspaceId)) close(pane!.workspaceId, "its last pane closed");
    },
    panes: async () => panes.map((p) => ({ paneId: p.paneId, workspaceId: p.workspaceId, tabId: null, cwd: p.cwd, foregroundCwd: null })),
    workspaces: async () => [...workspaces].map(([workspaceId, w]) => ({ workspaceId, label: w.label, paneCount: panes.filter((p) => p.workspaceId === workspaceId).length, checkoutPath: w.checkoutPath, repoRoot: w.repoRoot, linked: w.checkoutPath !== w.repoRoot })),
    closeWorkspace: async (workspaceId) => close(workspaceId, "workspace close"),
    removeWorktree: async (repoRoot, path) => {
      let workspaceId = [...workspaces].find(([, w]) => w.checkoutPath === path)?.[0];
      if (!workspaceId) {
        workspaceId = open(path, repoRoot, basename(path)).workspaceId;
        log.push(`worktree open ${workspaceId}, a fresh shell in the folder`);
      }
      log.push(`worktree remove ${workspaceId}`);
      git(repoRoot, "worktree", "remove", path);
      close(workspaceId, "worktree remove");
    },
  };
  return { source, log, workspaces, panes };
}

const listed = (root: string, path: string) => git(root, "worktree", "list", "--porcelain").split("\n").includes(`worktree ${path}`);

test("finishing a crew worktree closes its own workspace before its folder goes and removes it with git, never reopening it in herdr, Finder's .DS_Store and all", async (t) => {
  const range = await freeRange(2);
  const herdr = herdr091();
  const { root, o, team, mate } = await project(t, { devServer: { ports: range, env: "SIM_DEV_PORT" } }, true, herdr.source);
  const made = await o.world.openWorktree(mate, undefined);
  // The dev server port's pane was split from herdr's first one, which was closed: the crew's workspace holds the crew's pane.
  const own = made.paneId!.split(":")[0]!;
  assert.deepEqual(herdr.panes.filter((p) => p.workspaceId === own).map((p) => p.paneId), [made.paneId]);
  // A shell in that workspace that has wandered out of the folder, and Finder's metadata where it has shown folders.
  const wandered = await herdr.source.openPane!(root, made.paneId, "x");
  mkdirSync(join(made.path, "docs"));
  writeFileSync(join(made.path, ".DS_Store"), "finder\n");
  writeFileSync(join(made.path, "docs", ".DS_Store"), "finder\n");

  const done = await o.world.finishWorktree(mate, "crew-1");
  assert.match(done.note, /crew-1 is finished: .*repo-crew-1 is removed, and its dev server port \d+ is free\. Branch worktree-crew-1 is deleted/);
  assert.deepEqual(herdr.log.filter((l) => /worktree (open|remove)/.test(l)), [], "herdr was never asked to open or remove it");
  assert.deepEqual(herdr.log.filter((l) => l.startsWith(`workspace ${own} `)), [`workspace ${own} closed (its last pane closed), its folder still there`]);
  assert.ok(herdr.log.includes(`pane ${wandered} closed`), "every pane in the worktree's own workspace goes with it");
  assert.ok(!existsSync(made.path), ".DS_Store files went with the folder");
  assert.equal(listed(root, made.path), false);
  assert.equal(branchExists(root, "worktree-crew-1"), false);
  assert.deepEqual(crewOf(o, team.id), []);
  assert.deepEqual([...herdr.workspaces.values()].filter((w) => w.checkoutPath === made.path), []);

  // A herdr that keeps a workspace once its last pane is closed: it is closed by the office, still before the folder goes.
  const keeps = herdr091(false);
  const second = await project(t, null, true, keeps.source);
  const kept = await second.o.world.openWorktree(second.mate, "kept");
  const keptOwn = kept.paneId!.split(":")[0]!;
  await second.o.world.finishWorktree(second.mate, "kept");
  assert.deepEqual(keeps.log.filter((l) => l.startsWith(`workspace ${keptOwn} `)), [`workspace ${keptOwn} closed (workspace close), its folder still there`]);
  assert.ok(!existsSync(kept.path));
});

test("the crew-2 incident: a finish that herdr's worktree remove left half removed, with a fresh shell's workspace on it and its record, is completed by finishing again", async (t) => {
  const range = await freeRange(2);
  const herdr = herdr091();
  const { root, o, team, mate } = await project(t, { devServer: { ports: range } }, true, herdr.source);
  const made = await o.world.openWorktree(mate, undefined);
  commit(made.path, "space-app/page.txt");
  git(root, "merge", "-q", "--ff-only", "worktree-crew-1");
  mkdirSync(join(made.path, "node_modules", "lib"), { recursive: true });
  writeFileSync(join(made.path, "node_modules", "lib", "index.js"), "ignored\n");

  // The old order: the crew pane closed (and with it, in herdr, its workspace), then herdr's worktree remove, which opened the
  // worktree again with a fresh shell and stopped part way. A folder git cannot empty stands in for the .DS_Store Finder wrote.
  await herdr.source.closePane(made.paneId!);
  chmodSync(join(made.path, "space-app"), 0o555);
  t.after(() => { if (existsSync(join(made.path, "space-app"))) chmodSync(join(made.path, "space-app"), 0o755); });
  await assert.rejects(herdr.source.removeWorktree(root, made.path), /failed to delete/);
  assert.match(herdr.log.join("\n"), /worktree open (w\d+), a fresh shell in the folder\nworktree remove \1$/);
  assert.ok(existsSync(join(made.path, "space-app", "page.txt")), "half removed");
  assert.equal(listed(root, made.path), false, "and git no longer lists it");
  assert.equal(crewOf(o, team.id).length, 1, "its record is kept");
  const shell = herdr.panes.find((p) => p.cwd === made.path)!;
  assert.ok(shell, "the fresh shell's workspace is still open on it");
  chmodSync(join(made.path, "space-app"), 0o755);
  writeFileSync(join(made.path, ".DS_Store"), "finder\n");
  writeFileSync(join(made.path, "space-app", ".DS_Store"), "finder\n");

  const done = await o.world.finishWorktree(mate, "crew-1");
  assert.match(done.note, /repo-crew-1, which an earlier finish left half removed, is removed, and its dev server port \d+ is free\. Branch worktree-crew-1 is deleted: its commits are on main\./);
  assert.ok(done.closed.some((c) => c.includes(shell.paneId)), "the fresh shell was closed");
  assert.ok(!existsSync(made.path));
  assert.equal(branchExists(root, "worktree-crew-1"), false);
  assert.deepEqual(crewOf(o, team.id), []);
  assert.deepEqual(herdr.panes.filter((p) => p.cwd.startsWith(made.path)), []);
  assert.deepEqual([...herdr.workspaces.values()].filter((w) => w.checkoutPath === made.path), []);
});

test("a removal that stops part way says what is left and keeps record, port and branch; a file left that is not on the branch is never deleted; finishing again completes it", async (t) => {
  const range = await freeRange(2);
  const herdr = herdr091();
  const { root, o, team, mate } = await project(t, { devServer: { ports: range } }, true, herdr.source);
  const made = await o.world.openWorktree(mate, "stuck");
  commit(made.path, "locked/inner.txt");
  git(root, "merge", "-q", "--ff-only", "worktree-stuck");
  const locked = join(made.path, "locked");
  chmodSync(locked, 0o555);
  t.after(() => { if (existsSync(locked)) chmodSync(locked, 0o755); });

  await assert.rejects(o.world.finishWorktree(mate, "stuck"), (e: { status: number; code: string; message: string }) => e.status === 502 && e.code === "finish_incomplete"
    && /repo-stuck is not removed: git stopped part way \(.*failed to delete.*\) and no longer lists it, and the rest could not be deleted .*: \d+ files? (is|are) left \(.*locked\/inner\.txt/.test(e.message)
    && /Its record, its dev server port \d+ and its branch are kept: inbox pane finish repo-stuck again finishes it once that is dealt with\./.test(e.message));
  assert.deepEqual(crewOf(o, team.id), [{ path: made.path, devPort: range[0] }]);
  assert.ok(branchExists(root, "worktree-stuck"));
  assert.equal(listed(root, made.path), false);

  // Something written into the half-removed folder since is not the branch's: it refuses, and deletes nothing.
  writeFileSync(join(made.path, "notes.txt"), "mine\n");
  o.world.messages.setTalk(o.world.resolve(mate), 2);
  await assert.rejects(o.world.finishWorktree(mate, "stuck"), (e: { code: string; message: string }) => e.code === "finish_incomplete"
    && /are kept: crew_finish repo-stuck again finishes it/.test(e.message) && !/\binbox /.test(e.message)
    && /1 file in it is not on refs\/heads\/worktree-stuck as it is \(notes\.txt\), so nothing more was removed/.test(e.message));
  assert.equal(readFileSync(join(made.path, "notes.txt"), "utf8"), "mine\n");

  rmSync(join(made.path, "notes.txt"));
  chmodSync(locked, 0o755);
  const done = await o.world.finishWorktree(mate, "stuck");
  assert.match(done.note, /repo-stuck, which an earlier finish left half removed, is removed, and its dev server port \d+ is free\. Branch worktree-stuck is deleted/);
  assert.ok(!existsSync(made.path));
  assert.deepEqual(crewOf(o, team.id), []);
});

test("a half-removed crew folder whose record is gone too (crew-1) is finished by its name; another repository's folder or a healthy worktree nobody recorded is not", async (t) => {
  const { dir, root, o, team, mate } = await project(t, null, false);
  const made = await o.world.openWorktree(mate, "crew-1", { pane: false });
  commit(made.path, "space-app/page.txt");
  // Half removed by git, then its record let go, as a second finish under the old code did.
  chmodSync(join(made.path, "space-app"), 0o555);
  t.after(() => { if (existsSync(join(made.path, "space-app"))) chmodSync(join(made.path, "space-app"), 0o755); });
  // git deletes in the disk's own order, so on Linux .git may be gone before the folder it fails on; the case here is the one where it is left.
  const gitfile = readFileSync(join(made.path, ".git"));
  assert.throws(() => git(root, "worktree", "remove", "--force", made.path), /failed to delete/);
  chmodSync(join(made.path, "space-app"), 0o755);
  writeFileSync(join(made.path, ".git"), gitfile);
  o.db.prepare("DELETE FROM team_worktrees WHERE path = ?").run(made.path);
  writeFileSync(join(made.path, ".DS_Store"), "finder\n");

  // A folder of the same shape whose .git names another repository, and a worktree git still lists, are not leftovers.
  const other = join(dir, "repo-other");
  mkdirSync(other);
  writeFileSync(join(other, ".git"), `gitdir: ${join(dir, "elsewhere", ".git", "worktrees", "repo-other")}\n`);
  await assert.rejects(o.world.finishWorktree(mate, "other"), (e: { status: number }) => e.status === 404);
  git(root, "worktree", "add", "-q", "-b", "worktree-healthy", join(dir, "repo-healthy"));
  await assert.rejects(o.world.finishWorktree(mate, "healthy"), (e: { status: number }) => e.status === 404);
  assert.ok(existsSync(other) && existsSync(join(dir, "repo-healthy")));

  // A file left there that someone changed since is not the branch's: nothing is deleted.
  writeFileSync(join(made.path, "space-app", "page.txt"), "edited\n");
  await assert.rejects(o.world.finishWorktree(mate, "crew-1"), (e: { code: string; message: string }) => e.code === "finish_incomplete"
    && /1 file in it is not on refs\/heads\/worktree-crew-1 as it is \(space-app\/page\.txt\)/.test(e.message) && /Its branch is kept/.test(e.message));
  assert.equal(readFileSync(join(made.path, "space-app", "page.txt"), "utf8"), "edited\n");
  writeFileSync(join(made.path, "space-app", "page.txt"), "space-app/page.txt\n");

  // Its commit has not landed: the folder goes (every file left is on its branch), and the branch is kept with the commit.
  const done = await o.world.finishWorktree(mate, "crew-1");
  assert.match(done.note, /crew-1 is finished: .*repo-crew-1, which an earlier finish left half removed, is removed\. Branch worktree-crew-1 is kept: 1 commit is not on main yet\./);
  assert.ok(!existsSync(made.path));
  assert.ok(branchExists(root, "worktree-crew-1"));
  assert.deepEqual(crewOf(o, team.id), []);
});

/** An lsof of the test's own, found first in PATH until the test ends. */
function lsofIs(t: TestContext, script: string): string {
  const bin = tempDir(t, "lsof-");
  writeFileSync(join(bin, "lsof"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => { process.env.PATH = path; });
  return join(bin, "lsof");
}

test("a process is named by its program: node on Linux, which lsof calls MainThread there; one whose file cannot be read keeps the word it had", async () => {
  assert.equal(await programName(7, "MainThread", async () => "/opt/node/bin/node"), "node");
  assert.equal(await programName(7, "MainThread", async () => "/opt/node/bin/node (deleted)"), "node", "replaced while it runs");
  assert.equal(await programName(7, "MainThread", async () => { throw new Error("EACCES"); }), "MainThread");
  assert.equal(await programName(7, "python3", async () => assert.fail("not asked")), "python3");
});

test("what runs in a folder is an answer or an error, never nothing because the office could not look", async (t) => {
  const unknown = (why: RegExp) => (e: { status: number; code: string; message: string }) => e.status === 503 && e.code === "processes_unknown" && why.test(e.message);
  const dir = realpathSync(tempDir(t, "looked-at-"));
  assert.deepEqual(await processesIn(dir), [], "the real one sees nothing there");
  await assert.rejects(processesIn(dir, join(dir, "no-such-lsof")), unknown(/ENOENT/), "missing");
  await assert.rejects(processesIn(dir, lsofIs(t, "exit 0")), unknown(/it said nothing/), "silent");
  await assert.rejects(processesIn(dir, lsofIs(t, "exit 1")), unknown(/it said nothing/), "silent, as when it could read no one");
  await assert.rejects(processesIn(dir, lsofIs(t, `printf 'p7\\ncnode\\nn${dir}\\n'; exec sleep 5`), 300), unknown(/did not finish in time/), "stopped part way, whatever it had said");
  assert.deepEqual(await processesIn(dir, lsofIs(t, `printf 'p7\\ncnode\\nn${dir}/app\\n'; exit 1`)), [{ pid: 7, command: "node" }], "exit 1 with an answer is an answer");
});

test("with herdr, what runs in a crew worktree outside the panes about to close refuses while everyone is still there; what a pane runs does not", async (t) => {
  const { root, o, team, mate } = await project(t);
  const made = await o.world.openWorktree(mate, "panes", { pane: false });
  git(root, "merge", "-q", "--ff-only", "worktree-atlas");
  const run = (command: string, args: string[]) => {
    const child = spawn(command, args, { cwd: made.path, stdio: ["ignore", "pipe", "ignore"], detached: true });
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    const end = async () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* ended */ } await exited; };
    t.after(end);
    return { pid: child.pid!, up: new Promise((up) => child.stdout!.once("data", up)), end };
  };
  const forever = "console.log(1); setInterval(() => {}, 1000)";
  // The pane's shell, with a server it started; and one nobody's pane has, as nohup leaves it.
  const shell = run("/bin/sh", ["-c", `"${process.execPath}" -e '${forever}'; true`]);
  const own = run(process.execPath, ["-e", forever]);
  await Promise.all([shell.up, own.up]);
  o.setLive([claude("w1:p8", made.path), claude("w1:p7", team.path!)]);
  o.shellOf({ "w1:p8": [shell.pid], "w1:p7": [] });
  o.whenClosing(() => { try { process.kill(-shell.pid, "SIGKILL"); } catch { /* closed before */ } });

  const names = (e: { code: string; message: string }) => e.code === "finish_running" && e.message.includes(`(pid ${own.pid}) runs in`) && !e.message.includes(`${shell.pid}`) && /: node \(pid \d+\) runs in .*Nothing was closed or removed/.test(e.message);
  await assert.rejects(o.world.finishWorktree(mate, "panes"), names);
  await assert.rejects(o.world.deleteTeam(team.id), names, "a project's crew worktree the same");
  assert.deepEqual(o.closed, []);
  assert.ok(existsSync(made.path) && existsSync(team.path!));

  await own.end();
  await o.world.finishWorktree(mate, "panes");
  assert.deepEqual(o.closed, ["w1:p8"], "what the pane ran went with it");
  assert.ok(!existsSync(made.path));
});

test("what a pane started is stopped when it outlives the pane its finish closes", async (t) => {
  const { o, mate } = await project(t);
  const made = await o.world.openWorktree(mate, "outlives", { pane: false });
  // The pane's shell, with a server in a session of its own that closing the pane does not end.
  const forever = "console.log(process.pid); setInterval(() => {}, 1000)";
  const shell = spawn("/bin/sh", ["-c", `perl -e 'use POSIX; setsid(); exec @ARGV' "${process.execPath}" -e "${forever}" & wait`], { cwd: made.path, stdio: ["ignore", "pipe", "ignore"], detached: true });
  const server = Number(await new Promise((up) => shell.stdout!.once("data", up)));
  const kill = (pid: number) => { try { process.kill(pid, "SIGKILL"); } catch { /* over */ } };
  t.after(() => { kill(-shell.pid!); kill(server); });
  o.setLive([claude("w1:p8", made.path)]);
  o.shellOf({ "w1:p8": [shell.pid!] });
  o.whenClosing(() => kill(-shell.pid!));
  const done = await o.world.finishWorktree(mate, "outlives");
  assert.match(done.note, /Stopped what was still running there: node\./);
  assert.throws(() => process.kill(server, 0), "it is gone");
  assert.ok(!existsSync(made.path));
});

test("the office's own git reading a crew worktree does not refuse its finish, nor does a process that is over", async (t) => {
  const { o, mate } = await project(t);
  const made = await o.world.openWorktree(mate, "reads", { pane: false });
  // A child of the office (this process), as its reads are, held open.
  const read = spawn("git", ["cat-file", "--batch"], { cwd: made.path, stdio: ["pipe", "ignore", "ignore"] });
  t.after(() => read.kill("SIGKILL"));
  for (let i = 0; !(await processesIn(made.path)).some((p) => p.command === "git"); i++) assert.ok(i < 50, "git runs there");
  o.setLive([claude("w1:p8", made.path)]);
  o.shellOf({ "w1:p8": [] });
  o.whenClosing(() => read.kill("SIGKILL"));
  await o.world.finishWorktree(mate, "reads");
  assert.ok(!existsSync(made.path));

  const over = spawn(process.execPath, ["-e", ""]);
  await new Promise((done) => over.once("exit", done));
  assert.deepEqual(await notStartedBy([{ pid: over.pid!, command: "node" }, { pid: process.pid, command: "node" }], []), [{ pid: process.pid, command: "node" }]);
});

test("an office that cannot see what runs there removes and closes nothing: a crew worktree, with herdr and without, and a project", async (t) => {
  const { root, o, team, mate } = await project(t);
  const made = await o.world.openWorktree(mate, "dark", { pane: false });
  git(root, "merge", "-q", "--ff-only", "worktree-atlas");
  lsofIs(t, "exit 1");
  const unknown = (e: { code: string }) => e.code === "processes_unknown";
  await assert.rejects(o.world.finishWorktree(mate, "dark"), unknown);
  o.herdr(false);
  await assert.rejects(o.world.finishWorktree(mate, "dark"), unknown);
  o.herdr(true);
  o.setLive([claude("w1:p7", team.path!)]);
  await assert.rejects(o.world.deleteTeam(team.id), unknown);
  assert.deepEqual(o.closed, [], "no pane was closed");
  assert.ok(existsSync(made.path) && existsSync(team.path!) && branchExists(root, "worktree-dark"));
  assert.equal(crewOf(o, team.id).length, 1, "its record stays");
});

test("work written while a crew worktree is being finished is never removed with it: a file, a commit, and a file git finds last", async (t) => {
  const { root, o, team, mate } = await project(t);
  const made = await o.world.openWorktree(mate, "late", { pane: false });
  o.setLive([claude("w1:p8", made.path)]);
  const late = join(made.path, "late.txt");
  o.whenClosing(() => { if (!existsSync(late)) writeFileSync(late, "written at the last moment\n"); });
  await assert.rejects(o.world.finishWorktree(mate, "late"), (e: { status: number; code: string; message: string }) => e.status === 409 && e.code === "finish_uncommitted"
    && /1 uncommitted change came into .*repo-late while it was being finished.*its worktree, branch and port are kept/.test(e.message));
  assert.equal(readFileSync(late, "utf8"), "written at the last moment\n");
  assert.equal(crewOf(o, team.id).length, 1);

  rmSync(late);
  let commits = 0;
  o.whenClosing(() => { if (!commits++) commit(made.path, "committed.txt"); });
  await assert.rejects(o.world.finishWorktree(mate, "late"), (e: { code: string; message: string }) => e.code === "finish_unlanded" && /a commit came into .*repo-late/.test(e.message));
  assert.ok(existsSync(join(made.path, "committed.txt")) && branchExists(root, "worktree-late"));

  // After the office's own second look only git is left to see it, and it refuses.
  writeFileSync(late, "later still\n");
  writeFileSync(join(made.path, ".DS_Store"), "finder\n");
  symlinkSync(join(root, "a.txt"), join(made.path, "node_modules"));
  await assert.rejects(removeWorktreeWithGit(root, made.path), /git found a file there that is not committed \(late\.txt\)/);
  assert.ok(existsSync(join(made.path, ".DS_Store")) && existsSync(join(made.path, "node_modules")), "a refused removal has changed nothing");
  assert.equal(readFileSync(late, "utf8"), "later still\n");
  rmSync(late);
  // Refused for something else than files, too: here a lock, as for submodules.
  git(root, "worktree", "lock", made.path);
  await assert.rejects(removeWorktreeWithGit(root, made.path), /locked/);
  assert.ok(existsSync(join(made.path, ".DS_Store")) && existsSync(join(made.path, "node_modules")));
  git(root, "worktree", "unlock", made.path);
  await removeWorktreeWithGit(root, made.path);
  assert.ok(!existsSync(made.path), "Finder's file and a dependency link do not hold it back");
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "a\n", "and the link's target is untouched");
});
