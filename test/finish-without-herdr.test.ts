// Finishing without herdr: a project, a crew worktree and a member in the lead's own checkout. The whole office is built as
// main.ts builds it, with no herdr there (/nonexistent), on real repositories, a real keeper and the fake claude (no model). The office
// ends its own sessions, stops what they left running, looks again and removes with git; a process nobody is known to have
// started is named and never stopped. Only
// what each test started is stopped, by the pid and start time it recorded.

import { type TestContext, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InboxError } from "../src/server/errors.ts";
import { createOffice, type Office } from "../src/server/office.ts";
import { keeperRuntime, type Person, type SdkRuntime } from "../src/server/sdk/sdk-source.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { notStartedBy } from "../src/server/worktrees.ts";
import type { CrewTree } from "../src/shared/crewtree.ts";
import { git } from "./helpers.ts";
import { alive, until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";

const NONE = { defaultMode: null, allow: [], ask: [], deny: [], notes: [] };
const startOf = (pid: number) => { try { return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null; } catch { return null; } };
const branch = (root: string, name: string) => { try { git(root, "rev-parse", "--verify", "--quiet", `refs/heads/${name}`); return true; } catch { return false; } };

/** A repository, and an office on it without herdr that can be stopped and started again on its data. */
async function scratch(t: TestContext) {
  const dir = realpathSync(mkdtempSync("/tmp/fw-")); // short, so a keeper's socket path fits
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", root);
  writeFileSync(join(root, ".gitignore"), "notes/\n.env\n");
  writeFileSync(join(root, ".env"), "KEY=main\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const home = join(dir, "h");
  for (const d of [".claude/projects", ".codex/sessions", ".pi/agent/sessions"]) mkdirSync(join(home, d), { recursive: true });
  const env = { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` };
  const person = async (): Promise<Person> => ({ executable: FAKE_CLAUDE, env, home, rules: NONE });
  const offices: Office[] = [];
  const handles = new Set<string>();
  const start = () => {
    let sessions!: SdkSessions;
    const runtime: SdkRuntime = { person, connect: (...args) => keeperRuntime(sessions, person).connect(...args) };
    const o = createOffice({
      dir: join(dir, "d"), startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
      herdr: { bin: "/nonexistent", socketPath: "/nonexistent" }, piStore: join(dir, "no-pi.json"), claudeProjects: join(home, ".claude/projects"),
      usageRoots: { claude: join(home, ".claude/projects"), codex: join(home, ".codex/sessions"), pi: join(home, ".pi/agent/sessions"), claudeJson: join(home, ".claude.json") },
      stallWatch: false, log: () => {}, sdkRuntime: runtime,
    });
    sessions = new SdkSessions(o.db, join(dir, "d", "sessions"));
    offices.push(o);
    return Object.assign(o, { sessions });
  };
  const stop = (o: Office) => { offices.splice(offices.indexOf(o), 1); o.sdk.stop(); o.stop(); };
  t.after(() => {
    for (const o of [...offices]) stop(o);
    for (const h of handles) {
      const k = readKeeperRecord(join(dir, "d", "sessions", h.slice(4)));
      if (k?.harness && alive(k.harness.pid) && k.harness.start === startOf(k.harness.pid)) process.kill(-k.harness.pgid, "SIGKILL");
      if (k && alive(k.pid) && k.start === startOf(k.pid)) process.kill(k.pid, "SIGKILL");
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const o = start();
  const lead = { harness: "claude" as const, sessionId: "lead", cwd: root };
  const { team } = await o.world.createDesktopTeam(lead, { name: "Atlas" });
  const mate = { ...lead, sessionId: "mate", cwd: team.path! };
  o.world.hello(mate);
  /** A session the office runs in `cwd`, which has had a turn and is idle; its processes are real. */
  const session = async (cwd: string, name: string) => {
    const handle = o.sdk.open(cwd, { teamId: team.id });
    handles.add(handle);
    await o.sdk.startAgent(handle, name, "claude", ["--model", "claude-haiku-5-5"]);
    await o.sdk.prompt(handle, "hi", { by: "founder" });
    await until(() => o.sdk.live().find((l) => l.paneId === handle)?.status === "idle", "its turn to end", 30_000);
    o.world.state();
    const keeper = readKeeperRecord(o.sessions.folder(handle.slice(4)))!;
    return { handle, id: handle.slice(4), runs: () => alive(keeper.pid) || alive(keeper.harness!.pid) };
  };
  const server = (cwd: string) => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd, stdio: "ignore" });
    const gone = new Promise<void>((done) => child.once("exit", () => done()));
    const end = async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await gone; };
    t.after(end);
    return { pid: child.pid!, runs: () => child.exitCode === null && child.signalCode === null, end };
  };
  return { dir, root, o, team, path: team.path!, lead, mate, track: (handle: string) => void handles.add(handle), session, server, start, stop };
}

const refused = (code: string, why: RegExp) => (e: { status: number; code: string; message: string }) => {
  assert.equal(e.code, code, e.message);
  assert.match(e.message, why);
  return true;
};
const never = () => new Promise<never>(() => {});

test("a project finishes without herdr: its open sessions end, what git ignores is kept, its worktrees and landed branches go, and it can be revived", async (t) => {
  const s = await scratch(t);
  assert.equal(s.o.herdr.available(), false);
  const made = await s.o.world.openWorktree(s.mate, "fix", { pane: false });
  const vera = await s.session(s.path, "Vera"), kepler = await s.session(made.path, "Kepler");
  mkdirSync(join(s.path, "notes"));
  writeFileSync(join(s.path, "notes", "idea.txt"), "only here\n");
  writeFileSync(join(s.path, ".env"), "KEY=main\n");

  const done = await s.o.world.deleteTeam(s.team.id);
  assert.ok(!vera.runs() && !kepler.runs(), "their keepers and claudes are gone");
  assert.ok(!existsSync(s.path) && !existsSync(made.path));
  assert.ok(!branch(s.root, s.team.branch!) && !branch(s.root, "worktree-fix"));
  assert.match(done.note, /Atlas is finished and .* removed/);
  assert.doesNotMatch(done.note, /herdr/, "nothing of the team's was in herdr, so it is not spoken of");
  const kept = join(s.dir, "d", "team-leftovers");
  assert.equal(readFileSync(join(kept, readdirSync(kept)[0]!, "files", "notes", "idea.txt"), "utf8"), "only here\n");
  const rows = s.o.db.prepare("SELECT backend, resume_token, copy_path FROM finished_sessions WHERE team_id = ? AND backend = 'sdk'").all(s.team.id);
  const ended = [vera, kepler].map((x) => s.o.sessions.get(x.id)!);
  assert.deepEqual(rows.map((r) => r.resume_token).sort(), ended.map((r) => r.sessionId).sort(), "each conversation is on the record");
  assert.ok(rows.every((r) => r.backend === "sdk" && r.copy_path && existsSync(String(r.copy_path))), "with a copy of its transcript");
});

test("a crew worktree and a member in the lead's own checkout finish without herdr", async (t) => {
  const s = await scratch(t);
  const made = await s.o.world.openWorktree(s.mate, "fix", { pane: false });
  const kepler = await s.session(made.path, "Kepler"), vera = await s.session(s.root, "Vera");
  s.o.world.paneOpened(s.lead, vera.handle); // as crew_start puts a member it starts in the lead's checkout on the team
  const name = (handle: string) => s.o.world.state().agents.find((a) => a.paneId === handle)!.name;

  const one = await s.o.world.finishCrew(s.lead, name(vera.handle));
  assert.match(one.note, /session in the office is ended\. It worked in your checkout/);
  assert.ok(!vera.runs() && kepler.runs() && existsSync(s.root), "only that session");
  const two = await s.o.world.finishCrew(s.lead, name(kepler.handle));
  assert.match(two.note, /fix is finished/);
  assert.ok(!kepler.runs() && !existsSync(made.path) && !branch(s.root, "worktree-fix"));
});

test("a process the office did not start is named and never stopped, and nothing is closed or removed", async (t) => {
  const s = await scratch(t);
  const made = await s.o.world.openWorktree(s.mate, "fix", { pane: false });
  const vera = await s.session(s.path, "Vera"), kepler = await s.session(made.path, "Kepler");
  const dev = s.server(made.path);
  const names = refused("finish_running", new RegExp(`node \\(pid ${dev.pid}\\) runs in .*repo-fix, which the office did not start and does not stop.*Nothing was closed or removed`));
  await assert.rejects(s.o.world.finishWorktree(s.mate, "fix"), names);
  await assert.rejects(s.o.world.deleteTeam(s.team.id), names, "in a crew worktree it holds the project back too");
  assert.ok(dev.runs() && vera.runs() && kepler.runs() && existsSync(s.path) && existsSync(made.path));

  await dev.end();
  // One that comes in while the sessions are being closed holds it back as well.
  const close = s.o.sdk.closePane.bind(s.o.sdk);
  let late: ReturnType<typeof s.server> | null = null;
  s.o.sdk.closePane = async (handle) => { await close(handle); late ??= s.server(s.path); };
  await assert.rejects(s.o.world.deleteTeam(s.team.id), refused("finish_running", /which the office did not start and does not stop.*its sessions are closed, and its worktree and branch are kept/));
  assert.ok(late!.runs() && existsSync(s.path) && s.o.world.state().teams.some((x) => x.id === s.team.id));
  await late!.end();
  await s.o.world.deleteTeam(s.team.id);
  assert.ok(!existsSync(s.path), "finishing again completes it");

  const chain = await notStartedBy([{ pid: process.pid, command: "node" }], [process.ppid]);
  assert.deepEqual(chain, [], "what one of the office's own sessions started is not a stranger");
});

/** Has `who` run `command` as its Bash does, in a shell that ends once the office has seen the program it leaves; returns that program's pid. */
async function leaves(s: Awaited<ReturnType<typeof scratch>>, o: Office, handle: string, command: (pidFile: string) => string): Promise<number> {
  const file = join(s.dir, `left-${handle.slice(4)}`);
  await o.sdk.prompt(handle, `shell ${command(`${file}.pid`)}; while [ ! -e ${file}.seen ]; do sleep 0.1; done`, { by: "founder" });
  const pid = () => (existsSync(`${file}.pid`) ? Number(readFileSync(`${file}.pid`, "utf8")) : 0);
  await until(() => pid() > 0 && !!o.db.prepare("SELECT 1 FROM session_programs WHERE pid = ?").get(pid()), "the office to see what the command left", 30_000);
  writeFileSync(`${file}.seen`, "");
  await until(() => o.sdk.live().find((l) => l.paneId === handle)?.status === "idle", "the turn to end", 30_000);
  return pid();
}
const FOREVER = `"${process.execPath}" -e "setInterval(() => {}, 1000)" >/dev/null 2>&1`;

test("a finish stops what its agents left running, though the shell is gone, the environment was emptied and the office restarted; a stranger's program holds it back and survives", async (t) => {
  const s = await scratch(t);
  const vera = await s.session(s.path, "Vera");
  // As a film check did on 28 December: a server in a session of its own with an empty environment, and what keeps the Mac awake for it.
  const awake = process.platform === "darwin" ? "/usr/bin/caffeinate -i -w $!" : `sh -c ${JSON.stringify(FOREVER)}`;
  const server = await leaves(s, s.o, vera.handle, (file) => `env -i perl -e "use POSIX; setsid(); exec @ARGV" ${FOREVER} & echo $! > ${file}; ${awake} >/dev/null 2>&1 & true`);
  t.after(() => { try { process.kill(server, "SIGKILL"); } catch { /* the finish stopped it */ } });
  assert.equal(execFileSync("ps", ["-p", String(server), "-o", "ppid="], { encoding: "utf8" }).trim(), "1", "nobody's child any more");

  s.stop(s.o);
  const o = s.start();
  await o.sdk.start();
  const stranger = s.server(s.path);
  await assert.rejects(o.world.deleteTeam(s.team.id), (e: { code: string; message: string }) => e.code === "finish_running"
    && e.message.includes(`(pid ${stranger.pid}) runs in`) && !e.message.includes(String(server)) && /Nothing was closed or removed/.test(e.message));
  assert.ok(alive(server) && stranger.runs() && vera.runs(), "nothing is stopped while anything holds it back");

  await stranger.end();
  const done = await o.world.deleteTeam(s.team.id);
  assert.match(done.note, /Stopped what was still running there: node.* \(\w+ had started (it|them)\)\./);
  assert.ok(!alive(server) && !existsSync(s.path));
});

test("a program in a crew worktree of an agent who works on holds its finish back by that agent's name, and goes with the project", async (t) => {
  const s = await scratch(t);
  const made = await s.o.world.openWorktree(s.mate, "fix", { pane: false });
  const vera = await s.session(s.path, "Vera");
  const name = s.o.world.state().agents.find((a) => a.paneId === vera.handle)!.name;
  const server = await leaves(s, s.o, vera.handle, (file) => `cd ${made.path}; ${FOREVER} & echo $! > ${file}`);
  t.after(() => { try { process.kill(server, "SIGKILL"); } catch { /* the finish stopped it */ } });
  await assert.rejects(s.o.world.finishWorktree(s.mate, "fix"), refused("finish_running", new RegExp(`node \\(pid ${server}\\) runs in .*started by ${name}, who still works for the office: ask ${name} to stop it.*Nothing was closed or removed`)));
  assert.ok(alive(server) && existsSync(made.path));

  await s.o.sdk.closePane(vera.handle);
  const done = await s.o.world.finishWorktree(s.mate, "fix");
  assert.match(done.note, /Stopped what was still running there: node/, "its session has ended, so nobody uses it");
  assert.ok(!alive(server) && !existsSync(made.path));
});

test("the founder's press stops exactly the programs they were shown: not one more, not one that belongs to an agent at work", async (t) => {
  const s = await scratch(t);
  const made = await s.o.world.openWorktree(s.mate, "fix", { pane: false });
  const one = s.server(s.path), two = s.server(made.path);
  const held = (stop?: Array<{ pid: number; start: string }>) => s.o.world.deleteTeam(s.team.id, stop ? { stop } : {}).then(() => assert.fail("it finished"), (e: InboxError) => {
    assert.equal(e.code, "finish_running", e.message);
    return e.held!;
  });
  const shown = await held();
  assert.deepEqual(shown.programs.map((p) => [p.pid, p.what, p.name, p.kept]), [[one.pid, "A program", "node", null], [two.pid, "A program", "node", null]], "in every folder it removes, at once");
  assert.ok(shown.untouched && Math.abs(Date.parse(shown.programs[0]!.since) - Date.now()) < 120_000);

  // Another came since: nothing is stopped, and the list is the new one. The same for a pid that is another process now.
  const three = s.server(s.path);
  assert.deepEqual((await held(shown.programs)).programs.map((p) => p.pid).sort(), [one.pid, two.pid, three.pid].sort());
  await three.end();
  await held([shown.programs[0]!, { ...shown.programs[1]!, start: "Mon Jan  1 00:00:00 2001" }]);
  assert.ok(one.runs() && two.runs());

  // A claude at work in someone's terminal, and what it started, are no press's to stop.
  const claude = join(s.dir, "claude");
  symlinkSync(process.execPath, claude);
  const agent = spawn(claude, ["-e", "setInterval(() => {}, 1000)"], { cwd: s.path, stdio: "ignore" });
  const gone = new Promise((done) => agent.once("exit", done));
  t.after(() => agent.kill("SIGKILL"));
  const withAgent = (await held()).programs;
  assert.match(withAgent.find((p) => p.pid === agent.pid)!.kept!, /an agent at work in a terminal/);
  await held(withAgent);
  assert.ok(one.runs() && two.runs() && agent.exitCode === null && agent.signalCode === null);
  agent.kill("SIGKILL");
  await gone;

  const done = await s.o.world.deleteTeam(s.team.id, { stop: (await held()).programs });
  assert.match(done.note, /Stopped what was still running there: node\./);
  assert.ok(!alive(one.pid) && !alive(two.pid) && !existsSync(s.path) && !existsSync(made.path));
});

test("without herdr, work written while a project is being finished stays: a file and a commit", async (t) => {
  const s = await scratch(t);
  await s.session(s.path, "Vera");
  const close = s.o.sdk.closePane.bind(s.o.sdk);
  s.o.sdk.closePane = async (handle) => { await close(handle); writeFileSync(join(s.path, "late.txt"), "late\n"); };
  await assert.rejects(s.o.world.deleteTeam(s.team.id), refused("finish_uncommitted", /1 uncommitted change came into .* while it was being finished/));
  assert.equal(readFileSync(join(s.path, "late.txt"), "utf8"), "late\n");

  rmSync(join(s.path, "late.txt"));
  s.o.sdk.closePane = async (handle) => { await close(handle); git(s.path, "commit", "-q", "--allow-empty", "-m", "late"); };
  await s.session(s.path, "Ada");
  await assert.rejects(s.o.world.deleteTeam(s.team.id), refused("finish_unlanded", /a commit came into/));
  assert.ok(existsSync(s.path) && branch(s.root, s.team.branch!));
});

test("without herdr, unlanded work, a differing .env and a locked worktree refuse before any session is closed", async (t) => {
  const s = await scratch(t);
  const vera = await s.session(s.path, "Vera");
  const stays = async (check: (e: never) => boolean) => {
    await assert.rejects(s.o.world.deleteTeam(s.team.id), check as never);
    assert.ok(vera.runs() && existsSync(s.path));
  };
  writeFileSync(join(s.path, "wip.txt"), "wip\n");
  await stays((e: { message: string }) => /uncommitted/.test(e.message));
  rmSync(join(s.path, "wip.txt"));
  writeFileSync(join(s.path, ".env"), "KEY=other\n");
  await stays((e: { message: string }) => /KEY/.test(e.message) && !/other/.test(e.message));
  rmSync(join(s.path, ".env"));
  git(s.root, "worktree", "lock", "--reason", "mine", s.path);
  await stays(refused("finish_locked", /locked \(mine\).*Nothing was closed or removed/));
  git(s.root, "worktree", "unlock", s.path);
  await s.o.world.deleteTeam(s.team.id);
  assert.ok(!existsSync(s.path));
});

for (const [when, at] of [["its sessions are closed", "closed"], ["its worktree is removed", "removed"]] as const) {
  test(`an office restarted in the middle of finishing without herdr, once ${when}, finishes it when asked again, with every conversation on the record`, async (t) => {
    const s = await scratch(t);
    const vera = await s.session(s.path, "Vera");
    const sessionId = s.o.sessions.get(vera.id)!.sessionId;
    let reached = false;
    if (at === "closed") {
      const close = s.o.sdk.closePane.bind(s.o.sdk);
      s.o.sdk.closePane = async (handle) => { await close(handle); reached = true; await never(); };
    } else s.o.transcripts.copy = async () => { reached = true; return never(); };
    void s.o.world.deleteTeam(s.team.id).catch(() => {});
    await until(() => reached, "the finish to get that far", 30_000);
    assert.equal(existsSync(s.path), at === "closed");
    s.stop(s.o);

    const next = s.start();
    await next.sdk.start();
    assert.ok(next.world.state().teams.some((x) => x.id === s.team.id), "the project is still there to finish");
    await next.world.deleteTeam(s.team.id);
    assert.ok(!existsSync(s.path) && !vera.runs());
    assert.ok(!next.world.state().teams.some((x) => x.id === s.team.id));
    const row = next.db.prepare("SELECT resume_token, copy_path FROM finished_sessions WHERE team_id = ? AND backend = 'sdk'").get(s.team.id);
    assert.equal(row?.resume_token, sessionId);
    assert.ok(existsSync(String(row?.copy_path)));
  });
}

/** The guide's lead choice (Claude, talk v2) runs in the office. */
function leadsInOffice(o: Office) {
  o.sdkPreview.set(true);
  const tree = structuredClone(o.world.crewTree().state().tree) as CrewTree;
  o.world.crewTree().save({ ...tree, lead: { ...tree.lead, use: { ...tree.lead.use!, harness: "claude", talk: 2, backend: "sdk" } } });
}

test("a new project where someone once worked is led by the lead the office starts, not by that old session", async (t) => {
  const s = await scratch(t);
  const old = s.o.world.state().agents.find((a) => a.cwd === s.path)!;
  await s.o.world.deleteTeam(s.team.id);
  leadsInOffice(s.o);
  const team = await s.o.world.createTeam({ name: "Atlas", repository: s.root });
  assert.equal(team.path, s.path, "the same folder");
  const on = s.o.world.state().agents.filter((a) => a.teamId === team.id);
  const lead = on.find((a) => a.paneId)!;
  s.track(lead.paneId!);
  assert.deepEqual(on.map((a) => [a.id, a.role]).sort(), [[lead.id, "lead"], [old.id, "member"]].sort());
  await s.o.world.deleteTeam(team.id);
  const told = s.o.db.prepare("SELECT text FROM messages WHERE from_office = 1 AND to_founder = 1 ORDER BY rowid DESC LIMIT 1").get()!.text;
  assert.equal(told, "Atlas is finished: its worktree removed, 1 session ended.", "its lead had no pane");
});

test("a finished project is revived without herdr: first with a fresh lead in the office, then, finished again, on that lead's own conversation", async (t) => {
  const s = await scratch(t);
  await s.o.world.deleteTeam(s.team.id);
  leadsInOffice(s.o);
  const lead = async (teamId: string) => {
    const a = s.o.world.state().agents.find((x) => x.teamId === teamId && x.role === "lead")!;
    s.track(a.paneId!);
    await until(() => s.o.sdk.live().find((l) => l.paneId === a.paneId)?.status === "idle", "its first turn to end", 30_000);
    return s.o.sessions.get(a.paneId!.slice(4))!;
  };

  const first = await s.o.world.revive(s.team.id);
  assert.equal(first.resumed, false);
  const fresh = await lead(first.team.id);
  assert.deepEqual([fresh.cwd, fresh.seat], [first.team.path, "lead"]);
  await s.o.world.deleteTeam(first.team.id);
  assert.ok(!existsSync(first.team.path!));

  const second = await s.o.world.revive(first.team.id);
  assert.equal(second.resumed, true, second.note);
  const back = await lead(second.team.id);
  assert.deepEqual([back.sessionId, back.cwd, back.id === fresh.id], [fresh.sessionId, second.team.path, false]);
  await s.o.world.deleteTeam(second.team.id);
});
