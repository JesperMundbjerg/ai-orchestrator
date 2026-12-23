// The office's LaunchAgent (src/server/launchagent.ts): its file, the founder's install and removal from Settings, which only
// the live office offers, launchd's state read back, the person's search path for an office launchd starts, the power
// assertion while an agent works, and what restart-office does with launchd. A stand-in launchctl and a temp home: no test
// runs the real launchctl or writes to ~/Library.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInboxServer } from "../src/server/http.ts";
import {
  agentEnv, agentFile, anyWorking, atLogin, Awake, fromLaunchAgent, fullWakeIn, LABEL, LaunchAgent, mergeSearchPath, officePlist, plistArgs, powerIn, readShellPath, runPid, stableNode, switchedOff,
  type AwakeOptions, type Launchctl, type LaunchctlResult, type Power,
} from "../src/server/launchagent.ts";
import { FOUNDER_INTEGRATIONS, restartPlan } from "../scripts/restart-office.ts";
import { assertScratchEnvironment } from "../scripts/lib/scratch-office.ts";
import { listenMade, tempDir, tempOffice } from "./helpers.ts";

/** A launchctl that answers from `answers` by its first word and records every call. */
function fakeLaunchctl(answers: Record<string, LaunchctlResult | ((args: readonly string[]) => LaunchctlResult)> = {}) {
  const calls: string[][] = [];
  const launchctl: Launchctl = async (args) => {
    calls.push([...args]);
    const answer = answers[args[0]!];
    if (typeof answer === "function") return answer(args);
    return answer ?? { ok: false, output: "Could not find service", code: 113 };
  };
  return { launchctl, calls };
}

const PRINT = (pid: number | null) => ({ ok: true, output: `gui/501/${LABEL} = {\n\tstate = ${pid ? "running" : "not running"}\n\truns = 1\n${pid ? `\tpid = ${pid}\n` : ""}}`, code: 0 });

/** The live office as a temp home stands it in: the account's own HOME, its ~/.review-inbox, port 4870, the opt-in, macOS. */
function liveOffice(t: TestContext, over: Partial<ConstructorParameters<typeof LaunchAgent>[0]> = {}, answers: Parameters<typeof fakeLaunchctl>[0] = {}) {
  const home = tempDir(t, "launchagent-home");
  const fake = fakeLaunchctl(answers);
  const agent = new LaunchAgent({
    dataDir: join(home, ".review-inbox"), port: 4870, home, accountHome: home, uid: 501, pid: 4242, platform: "darwin",
    root: "/Users/me/review inbox", execPath: "/opt/homebrew/bin/node",
    env: { INBOX_LAUNCHAGENT: "1", HERDR_BIN_PATH: "/opt/herdr/bin/herdr", HERDR_SOCKET_PATH: "/tmp/herdr & co.sock", INBOX_PRESENCE_DISCOVERY: "1", GITHUB_TOKEN: "ghp_never", PATH: "/usr/bin" },
    launchctl: fake.launchctl, ...over,
  });
  return { home, agent, ...fake };
}

test("the job's file runs the office from this checkout at login and after a failure, as an app, in the logged-in session, with only the office's settings", (t) => {
  const { home, agent } = liveOffice(t);
  const env = agentEnv({ INBOX_LAUNCHAGENT: "1", HERDR_BIN_PATH: "/opt/herdr/bin/herdr", HERDR_SOCKET_PATH: "/tmp/herdr & co.sock", GITHUB_TOKEN: "ghp_never", ANTHROPIC_API_KEY: "sk-never", PATH: "/usr/bin" }, { port: 4870, dataDir: join(home, ".review-inbox") });
  assert.deepEqual(env, {
    HERDR_BIN_PATH: "/opt/herdr/bin/herdr", HERDR_SOCKET_PATH: "/tmp/herdr & co.sock", INBOX_PORT: "4870", INBOX_DATA_DIR: join(home, ".review-inbox"),
    INBOX_LAUNCHAGENT: "1", INBOX_LAUNCHAGENT_RUN: LABEL,
  }, "named office settings only: no token, key or PATH of the installing office is written");
  const text = officePlist({ execPath: "/opt/homebrew/bin/node", root: "/Users/me/review <inbox>", log: join(home, ".review-inbox", "office.log"), env });
  for (const part of [
    `<key>Label</key>\n\t<string>${LABEL}</string>`,
    "<array>\n\t\t<string>/opt/homebrew/bin/node</string>\n\t\t<string>/Users/me/review &lt;inbox&gt;/src/server/main.ts</string>\n\t</array>",
    "<key>WorkingDirectory</key>\n\t<string>/Users/me/review &lt;inbox&gt;</string>",
    "<key>LimitLoadToSessionType</key>\n\t<string>Aqua</string>",
    "<key>RunAtLoad</key>\n\t<true/>",
    "<key>KeepAlive</key>\n\t<dict>\n\t\t<key>SuccessfulExit</key>\n\t\t<false/>\n\t</dict>",
    "<key>ProcessType</key>\n\t<string>Interactive</string>",
    `<key>StandardOutPath</key>\n\t<string>${join(home, ".review-inbox", "office.log")}</string>`,
    "<key>HERDR_SOCKET_PATH</key>\n\t\t<string>/tmp/herdr &amp; co.sock</string>",
    `<key>INBOX_LAUNCHAGENT_RUN</key>\n\t\t<string>${LABEL}</string>`,
  ]) assert.ok(text.includes(part), `the file holds ${part}`);
  assert.doesNotMatch(text, /ghp_never|sk-never|<key>PATH<\/key>/);
  if (process.platform === "darwin" && existsSync("/usr/bin/plutil")) {
    const file = join(home, "lint.plist");
    writeFileSync(file, text);
    assert.match(execFileSync("/usr/bin/plutil", ["-lint", file], { encoding: "utf8" }), /OK/, "a property list launchd can read");
  }
});

test("the file names node by the path a Homebrew upgrade keeps, only when that is this very node; an installed file that names one version is said to be older, and installing again writes it over without touching the running office", async (t) => {
  const brew = tempDir(t, "launchagent-brew");
  const version = (v: string) => join(brew, "Cellar", "node@24", v, "bin", "node");
  for (const v of ["24.21.0", "24.22.0"]) { mkdirSync(join(version(v), ".."), { recursive: true }); writeFileSync(version(v), v); }
  const kept = join(brew, "opt", "node@24", "bin", "node");
  assert.equal(stableNode(version("24.21.0")), version("24.21.0"), "no such path: as it is");
  mkdirSync(join(brew, "opt"));
  symlinkSync(join(brew, "Cellar", "node@24", "24.21.0"), join(brew, "opt", "node@24"));
  assert.equal(stableNode(version("24.21.0")), kept);
  assert.equal(stableNode(version("24.22.0")), version("24.22.0"), "another version stands there: as it is");
  assert.equal(stableNode("/usr/local/bin/node"), "/usr/local/bin/node");

  const { agent, calls } = liveOffice(t, { execPath: version("24.21.0"), pid: 4242 }, { print: PRINT(4242) });
  await agent.install();
  assert.equal(plistArgs(readFileSync(agent.file, "utf8"))[0], kept);
  assert.equal((await agent.state()).older, undefined);
  writeFileSync(agent.file, readFileSync(agent.file, "utf8").replace(kept, version("24.21.0")));
  assert.match((await agent.state()).older ?? "", /names one version of node .* a Homebrew upgrade can remove/);
  assert.equal((await agent.install()).older, undefined);
  writeFileSync(agent.file, readFileSync(agent.file, "utf8").replace(kept, version("24.20.0")));
  assert.match((await agent.state()).older ?? "", /names a node that is gone/);
  assert.deepEqual([...new Set(calls.map(([verb]) => verb))], ["print"], "launchd is only asked; the office it runs is neither stopped nor started");
  rmSync(brew, { recursive: true });
});

test("only the live office offers it: a scratch office, another HOME or port, no opt-in or not a Mac is refused, writes nothing and asks launchd nothing", async (t) => {
  const cases: Array<[Partial<ConstructorParameters<typeof LaunchAgent>[0]>, RegExp]> = [
    [{ env: {} }, /not started with INBOX_LAUNCHAGENT=1/],
    [{ env: { INBOX_LAUNCHAGENT: "0" } }, /not started with INBOX_LAUNCHAGENT=1/],
    [{ accountHome: "/Users/someone-else" }, /another HOME than the account's own/],
    [{ port: 4871 }, /live port, 4870/],
    [{ platform: "linux" }, /only on macOS/],
  ];
  for (const [over, why] of cases) {
    const { agent, calls } = liveOffice(t, over);
    await assert.rejects(agent.install(), (e: Error & { status?: number }) => e.status === 409 && why.test(e.message));
    await assert.rejects(agent.remove(), (e: Error & { status?: number }) => e.status === 409 && why.test(e.message));
    assert.equal(existsSync(agent.file), false, "no file written");
    const state = await agent.state();
    assert.equal(state.offered, false);
    assert.match(state.refused ?? "", why);
    assert.deepEqual(calls, [], "launchd is never asked by an office that does not offer it");
  }
  // A scratch data folder: refused even with a LaunchAgent file in place, so a scratch office never reads or lets go the live job.
  const scratch = liveOffice(t, {}, { print: PRINT(999) });
  const other = new LaunchAgent({ dataDir: join(scratch.home, "scratch-data"), port: 4870, home: scratch.home, accountHome: scratch.home, uid: 501, platform: "darwin", env: { INBOX_LAUNCHAGENT: "1" }, launchctl: scratch.launchctl });
  mkdirSync(join(scratch.home, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(agentFile(scratch.home), "<plist/>");
  await assert.rejects(other.remove(), /data folder is not the live one/);
  assert.equal(existsSync(agentFile(scratch.home)), true, "the live file is left alone");
  assert.equal((await other.state()).installed, true);
  assert.deepEqual(scratch.calls, []);
});

test("the founder's install writes the one file, private, and loads nothing; launchd's state is read back: at the next login, switched off, or running this office", async (t) => {
  let disabled = "disabled services = {\n\t\"com.apple.Siri\" => enabled\n}";
  let job: LaunchctlResult = { ok: false, output: "Could not find service", code: 113 };
  const { agent, calls, home } = liveOffice(t, {}, { print: () => job, "print-disabled": () => ({ ok: true, output: disabled, code: 0 }) });
  assert.deepEqual(await agent.state(), {
    mac: true, offered: true, file: agentFile(home), installed: false, loaded: false, runsThis: false, switchedOff: false, awake: null,
  });
  assert.deepEqual(calls, [], "nothing installed and not started by launchd: launchd is not asked");

  const installed = await agent.install();
  assert.equal(statSync(agent.file).mode & 0o777, 0o600);
  assert.match(readFileSync(agent.file, "utf8"), /<string>\/opt\/homebrew\/bin\/node<\/string>\n\t\t<string>\/Users\/me\/review inbox\/src\/server\/main\.ts<\/string>/);
  assert.doesNotMatch(readFileSync(agent.file, "utf8"), /ghp_never/);
  assert.deepEqual([installed.installed, installed.loaded, installed.switchedOff, installed.runsThis], [true, false, false, false], "installed, to start at the next login");
  assert.deepEqual(calls.map((c) => c[0]), ["print", "print-disabled"], "install loaded nothing: it only read launchd's state back");
  assert.deepEqual(calls[0], ["print", `gui/501/${LABEL}`]);

  disabled = `disabled services = {\n\t"${LABEL}" => disabled\n}`;
  assert.equal((await agent.state()).switchedOff, true, "switched off in Login Items");
  assert.equal(switchedOff(`\t"${LABEL}" => true`), true, "an older macOS's word for it");
  assert.equal(switchedOff(`\t"${LABEL}.other" => disabled`), false);
  assert.equal(switchedOff(`\t"${LABEL}" => enabled`), false, "switched on again in Login Items");

  job = PRINT(4242);
  const running = await agent.state();
  assert.deepEqual([running.loaded, running.runsThis, running.switchedOff], [true, true, false], "launchd runs this office");
  job = PRINT(777);
  assert.deepEqual([(await agent.state()).loaded, (await agent.state()).runsThis], [true, false], "launchd holds it, another run");
  assert.equal(runPid(PRINT(null).output), null);
});

test("removing deletes the file; the job running this office stays loaded until it restarts, any other is let go, and one launchd keeps is said", async (t) => {
  const own = liveOffice(t, { startedByAgent: true }, { print: PRINT(4242) });
  await own.agent.install();
  const after = await own.agent.remove();
  assert.equal(existsSync(own.agent.file), false);
  assert.deepEqual(own.calls.filter((c) => c[0] === "bootout"), [], "not let go: that would stop the office answering");
  assert.deepEqual([after.installed, after.loaded, after.runsThis], [false, true, true], "removed; this office still runs under it");

  const other = liveOffice(t, {}, { print: PRINT(777), bootout: { ok: true, output: "", code: 0 } });
  await other.agent.install();
  await other.agent.remove();
  assert.deepEqual(other.calls.filter((c) => c[0] === "bootout"), [["bootout", `gui/501/${LABEL}`]]);

  const kept = liveOffice(t, {}, { print: PRINT(null), bootout: { ok: false, output: "Boot-out failed: 5: Input/output error", code: 5 } });
  await assert.rejects(kept.agent.remove(), (e: Error & { status?: number }) => e.status === 502 && /would not let the job go: Boot-out failed/.test(e.message));
});

test("over HTTP: Settings reads it; only a request from the office's own page installs or removes it", async (t) => {
  const { agent } = liveOffice(t, {}, { "print-disabled": { ok: true, output: "", code: 0 } });
  const { inbox } = tempOffice(t, { prefix: "launchagent-http" });
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, launchAgent: agent }));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://localhost:${port}`;
  const post = (body: unknown, origin?: string) => fetch(`${base}/api/settings/launchagent`, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });

  assert.equal(((await (await fetch(`${base}/api/settings/launchagent`)).json()) as { installed: boolean }).installed, false);
  const bare = await post({ on: true });
  assert.equal(bare.status, 403, "a request without the page's origin (an agent's curl) is refused");
  assert.match(((await bare.json()) as { error: string }).error, /only from Settings/);
  assert.equal(existsSync(agent.file), false);
  assert.equal((await post({ on: true }, "http://evil.example")).status, 403);
  assert.equal((await post({ on: "yes" }, base)).status, 400);
  const on = await post({ on: true }, base);
  assert.deepEqual([on.status, ((await on.json()) as { installed: boolean }).installed], [200, true]);
  assert.equal(existsSync(agent.file), true);
  const off = await post({ on: false }, base);
  assert.deepEqual([off.status, ((await off.json()) as { installed: boolean }).installed], [200, false]);

  const none = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null }));
  t.after(() => new Promise<void>((resolve) => none.server.close(() => resolve())));
  assert.equal((await fetch(`http://localhost:${none.port}/api/settings/launchagent`)).status, 404);
});

test("an office launchd started takes the person's search path from their own shell and office.env's settings, under the environment's", async (t) => {
  const dir = tempDir(t, "launchagent-data");
  writeFileSync(join(dir, "office.env"), "HERDR_BIN_PATH=/from/office.env\nINBOX_PRESENCE_DISCOVERY=0\n# a comment\nexport HERDR_SOCKET_PATH='/tmp/h.sock'\n");
  const env: NodeJS.ProcessEnv = { HOME: "/Users/me", PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HERDR_BIN_PATH: "/from/the/agent" };
  const line = await atLogin(env, dir, async () => ({ source: "interactive", entries: ["/Users/me/.nvm/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"], misses: [] }));
  assert.equal(env.HERDR_BIN_PATH, "/from/the/agent", "the agent's file wins over office.env");
  assert.equal(env.HERDR_SOCKET_PATH, "/tmp/h.sock");
  assert.equal(env.INBOX_PRESENCE_DISCOVERY, "0");
  assert.equal(env.PATH, ["/usr/sbin", "/sbin", "/Users/me/.nvm/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/local/bin", "/Users/me/.local/bin", "/opt/local/bin"].join(":"));
  assert.match(line, /started by its LaunchAgent; children search the interactive path, 4 entries; 2 settings from office.env/);

  const missed: NodeJS.ProcessEnv = { HOME: "/Users/me", PATH: "/usr/bin:/bin" };
  const said = await atLogin(missed, join(dir, "none"), async () => ({ source: "process", entries: [], misses: ["interactive shell: timeout", "login shell: exit"] }));
  assert.equal(missed.PATH, "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:/Users/me/.local/bin:/opt/local/bin", "no shell answered: the installers' folders are still searched");
  assert.match(said, /the process path, 0 entries \(interactive shell: timeout; login shell: exit\); 0 settings/);
  assert.equal(mergeSearchPath(["/a", "/b"], "/x:/a:/y", ["/b", "/c"]), "/x:/y:/a:/b:/c", "the process path's own additions first, then the shell's order, then installers");

  // main.ts: launchd's mark is taken out of the environment either way; only an office launchd started asks the shell.
  const asked: string[] = [];
  const read = async () => { asked.push("shell"); return { source: "login" as const, entries: ["/opt/homebrew/bin"], misses: [] }; };
  const lines: string[] = [];
  const byHand: NodeJS.ProcessEnv = { PATH: "/usr/bin", INBOX_LAUNCHAGENT_RUN: "something-else" };
  assert.equal(await fromLaunchAgent(byHand, dir, (l) => lines.push(l), read), false);
  assert.deepEqual([byHand, asked, lines], [{ PATH: "/usr/bin" }, [], []], "started by hand: the environment is left as it was, with no mark");
  const byLaunchd: NodeJS.ProcessEnv = { HOME: "/Users/me", PATH: "/usr/bin", INBOX_LAUNCHAGENT_RUN: LABEL };
  assert.equal(await fromLaunchAgent(byLaunchd, dir, (l) => lines.push(l), read), true);
  assert.equal(byLaunchd.INBOX_LAUNCHAGENT_RUN, undefined, "no child inherits launchd's mark");
  assert.equal(byLaunchd.PATH, "/usr/bin:/opt/homebrew/bin:/usr/local/bin:/Users/me/.local/bin:/opt/local/bin");
  assert.deepEqual(asked, ["shell"]);
  assert.match(lines[0]!, /started by its LaunchAgent; children search the login path/);
});

test("the person's shell is asked with marks, so its greeting is not read; one that hangs or fails leaves no path", async (t) => {
  const dir = tempDir(t, "launchagent-shell");
  const shell = (name: string, body: string) => {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  const greets = shell("greets", 'echo "Welcome back"; PATH="/Users/me/.nvm/bin:/opt/homebrew/bin"; eval "$2"; echo bye');
  assert.deepEqual(await readShellPath({ SHELL: greets }, "interactive"), { entries: ["/Users/me/.nvm/bin", "/opt/homebrew/bin"] });
  assert.deepEqual(await readShellPath({ SHELL: shell("silent", "echo no marks here") }, "login"), { miss: "unparsable" });
  assert.deepEqual(await readShellPath({ SHELL: shell("fails", "exit 3") }, "login"), { miss: "exit" });
  const started = Date.now();
  assert.deepEqual(await readShellPath({ SHELL: shell("hangs", "sleep 30") }, "interactive", 200), { miss: "timeout" });
  assert.ok(Date.now() - started < 5_000, "a shell that hangs is cut at its limit");
});

/** A child process stand-in: what Awake started, and whether it was signalled. */
function fakeChild() {
  const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null as string | null, killed: [] as string[] });
  (child as unknown as { kill: (s: string) => boolean }).kill = (signal: string) => { child.killed.push(signal); return true; };
  return child;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settled = () => new Promise((r) => setImmediate(r));

/** An Awake on a made-up Mac: its power, its clock, and every caffeinate it started. */
function awakeOn(power: Power | null, options: AwakeOptions = {}) {
  const mac = { power, now: new Date(2026, 11, 23, 23, 0, 0).getTime() };
  const started: { flags: string[]; child: ReturnType<typeof fakeChild> }[] = [];
  const awake = new Awake({
    start: (flags) => { const child = fakeChild(); started.push({ flags, child }); return child as never; },
    power: async () => mac.power, now: () => mac.now, idleMs: 30, ...options,
  });
  return { mac, started, awake };
}

test("the office launchd runs keeps the Mac awake while an agent works, once, and lets it go when nobody has for a while", async () => {
  let asked = 0;
  const { awake, started } = awakeOn("mains", { power: async () => { asked += 1; return "mains"; } });
  awake.update(false);
  await settled();
  assert.equal(started.length, 0, "nobody works: nothing held");
  awake.update(true);
  awake.update(true);
  await settled();
  assert.equal(started.length, 1, "one assertion, however many agents work");
  assert.equal(asked, 1, "and the power is asked for once at a time");
  assert.equal(awake.holding(), "mains");
  awake.update(false);
  await wait(5);
  awake.update(true);
  await wait(50);
  assert.deepEqual(started[0]!.child.killed, [], "a pause shorter than the wait lets nothing go");
  awake.update(false);
  await wait(60);
  assert.deepEqual(started[0]!.child.killed, ["SIGTERM"], "let go: only the child it started is signalled");
  assert.equal(awake.holding(), null);
  awake.update(true);
  await settled();
  started[1]!.child.emit("exit", 0);
  assert.equal(awake.holding(), null, "one that ended by itself is not held");
  awake.update(true);
  await settled();
  assert.equal(started.length, 3, "and is started again while agents work");
  awake.stop();
  assert.deepEqual(started[2]!.child.killed, ["SIGTERM"]);
  awake.update(true);
  awake.stop();
  await settled();
  assert.equal(started.length, 3, "stopped while it asked for the power: nothing is started after");
});

test("on mains the Mac is held with -i -s, on battery with -i as before, and never anything that lights the screen; a changed source changes the lock with no moment without one", async () => {
  const { awake, mac, started } = awakeOn("battery", { everyMs: 10 });
  awake.begin();
  awake.update(true);
  await settled();
  assert.deepEqual(started.map((s) => s.flags), [["-i"]]);
  assert.equal(awake.holding(), "battery");
  mac.power = "mains";
  await wait(40);
  assert.deepEqual(started.map((s) => s.flags), [["-i"], ["-i", "-s"]], "plugged in: one new lock");
  assert.deepEqual(started.map((s) => s.child.killed), [["SIGTERM"], []]);
  started[0]!.child.emit("exit", 0);
  assert.equal(awake.holding(), "mains", "the old one's end lets nothing go");
  mac.power = null;
  await wait(40);
  assert.equal(started.length, 2, "a look that says nothing changes nothing held");
  mac.power = "battery";
  await wait(40);
  assert.deepEqual(started.at(-1)!.flags, ["-i"]);
  assert.equal(awake.holding(), "battery");
  awake.stop();
  const unknown = awakeOn(null);
  unknown.awake.update(true);
  await settled();
  assert.deepEqual(unknown.started.map((s) => s.flags), [["-i"]], "a Mac that does not say: as on battery");
  unknown.awake.stop();
  assert.equal(powerIn("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged;"), "mains");
  assert.equal(powerIn("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t80%; discharging;"), "battery");
  assert.equal(powerIn(""), null);
});

test("only an agent that works holds the Mac: one stopped at a usage limit, asking or free does not", () => {
  assert.equal(anyWorking([{ status: "blocked" }, { status: "idle" }, { status: "done" }, { status: "unknown" }]), false);
  assert.equal(anyWorking([{ status: "blocked" }, { status: "working" }]), true);
});

test("the night's record: when the lock was taken and let go, and each gap in time that means the Mac slept, with what was held during it", async (t) => {
  const log = join(tempDir(t, "awake"), "awake.log");
  const { awake, mac, started } = awakeOn("mains", { log, everyMs: 10, idleMs: 1 });
  const lines = () => readFileSync(log, "utf8").trimEnd().split("\n");
  const minutes = (n: number) => { mac.now += n * 60_000; };
  awake.begin();
  awake.update(true);
  await settled();
  minutes(1);
  await wait(30);
  awake.update(false);
  await wait(30);
  minutes(15);
  // Woken: an agent goes on before the office has looked at the time.
  awake.update(true);
  await settled();
  minutes(20);
  await wait(30);
  awake.stop();
  assert.equal(started.length, 2);
  assert.deepEqual(lines(), [
    "2026-12-23 23:00:00  office started",
    "2026-12-23 23:00:00  lock taken: -i -s, on mains",
    "2026-12-23 23:01:00  lock let go: nobody works",
    "2026-12-23 23:16:00  GAP 23:01:00 to 23:16:00 (15 min): the Mac slept, no lock held",
    "2026-12-23 23:16:00  lock taken: -i -s, on mains",
    "2026-12-23 23:36:00  GAP 23:16:00 to 23:36:00 (20 min): the Mac slept, though the lock was held (-i -s)",
    "2026-12-23 23:36:00  lock let go: the office stops",
    "2026-12-23 23:36:00  office stopped",
  ]);
  writeFileSync(log, `${Array.from({ length: 5_000 }, (_, i) => `line ${i}`).join("\n")}\n`);
  const next = awakeOn("mains", { log });
  next.awake.begin();
  next.awake.stop();
  assert.ok(lines().length <= 1_002, "it does not grow for ever");
  assert.ok(lines().includes("line 4999"), "the newest lines are the ones kept");
});

test("restart-office hands the office to launchd when the agent is installed, and lets a removed one's job go; the founder's script offers it, a scratch office never", () => {
  assert.deepEqual(restartPlan({ installed: false, loaded: false, listener: 100, jobPid: null }), { stopListener: true, bootout: false, bootstrap: false }, "never installed: as before");
  assert.deepEqual(restartPlan({ installed: true, loaded: false, listener: 100, jobPid: null }), { stopListener: true, bootout: false, bootstrap: true }, "installed, not loaded yet: the office started by hand stops and launchd starts the next");
  assert.deepEqual(restartPlan({ installed: true, loaded: true, listener: 100, jobPid: 100 }), { stopListener: false, bootout: true, bootstrap: true }, "launchd runs it: let go and loaded again, never signalled by pid (launchd would start it again)");
  assert.deepEqual(restartPlan({ installed: true, loaded: true, listener: 100, jobPid: null }), { stopListener: true, bootout: true, bootstrap: true });
  assert.deepEqual(restartPlan({ installed: false, loaded: true, listener: 100, jobPid: 100 }), { stopListener: false, bootout: true, bootstrap: false }, "removed while it ran the office: let go, then started as before");
  assert.deepEqual(restartPlan({ installed: true, loaded: false, listener: null, jobPid: null }), { stopListener: false, bootout: false, bootstrap: true });

  assert.equal(FOUNDER_INTEGRATIONS.INBOX_LAUNCHAGENT, "1", "the founder's office offers it in Settings; installing stays a click");
  const isolated = { INBOX_PORT: "4999", HOME: "/tmp/scratch-home", INBOX_DATA_DIR: "/tmp/scratch-home/data", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0", HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false" };
  assert.equal(assertScratchEnvironment(isolated), 4999);
  assert.equal(assertScratchEnvironment({ ...isolated, INBOX_LAUNCHAGENT: "0" }), 4999);
  assert.throws(() => assertScratchEnvironment({ ...isolated, INBOX_LAUNCHAGENT: "1" }), /INBOX_LAUNCHAGENT=0/);
  assert.throws(() => assertScratchEnvironment({ ...isolated, INBOX_LAUNCHAGENT_RUN: LABEL }), /INBOX_LAUNCHAGENT_RUN/);
});

test("a full wake is told from a short background one by what macOS says the Mac can do now, and null when it says nothing", () => {
  assert.equal(fullWakeIn("Current System Capabilities are: CPU Graphics Audio Network \nCurrent Power State: 4\n"), true);
  assert.equal(fullWakeIn("Current System Capabilities are: CPU Network \nCurrent Power State: 3\n"), false);
  assert.equal(fullWakeIn("pmset: unknown argument\n"), null);
});

test("how long the lock has held the Mac awake counts from when it was taken, and again from a sleep it did not stop", async () => {
  const { awake, mac } = awakeOn("mains", { everyMs: 60_000 });
  assert.equal(awake.heldMs(), 0);
  awake.begin();
  awake.update(true);
  await settled();
  for (let i = 0; i < 5; i++) { mac.now += 60_000; awake.heldMs(); }
  assert.equal(awake.heldMs(), 300_000);
  mac.now += 15 * 60_000;
  assert.equal(awake.heldMs(), 0, "the Mac slept");
  mac.now += 60_000;
  assert.equal(awake.heldMs(), 60_000);
  awake.stop();
  assert.equal(awake.heldMs(), 0);
});

test("a usage limit that resets soon holds the Mac awake on mains, never on battery, and work still holds it on both", async () => {
  const { awake, mac, started } = awakeOn("mains", { everyMs: 10 });
  awake.begin();
  awake.update(false, true);
  await settled();
  assert.deepEqual(started.map((s) => s.flags), [["-i", "-s"]]);
  mac.power = "battery";
  await wait(40);
  assert.equal(awake.holding(), null, "pulled off mains: let go");
  assert.deepEqual(started[0]!.child.killed, ["SIGTERM"]);
  assert.equal(started.length, 1);
  mac.power = null;
  await wait(40);
  assert.equal(started.length, 1, "nor when the Mac does not say what it runs on");
  awake.update(true, true);
  await settled();
  assert.deepEqual(started[1]!.flags, ["-i"], "work holds it on battery, as before");
  awake.update(false, true);
  await wait(40);
  assert.equal(awake.holding(), null, "the work over, waiting alone holds nothing there");
  mac.power = "mains";
  await wait(40);
  assert.equal(awake.holding(), "mains", "back on mains: held again");
  awake.update(false, false);
  await wait(60);
  assert.equal(awake.holding(), null, "nobody works or waits");
  awake.stop();
});

test("the night's record tells a lock held for work from one held only for a reset that is near, also when that changes under one lock", async (t) => {
  const log = join(tempDir(t, "awake-why"), "awake.log");
  const { awake } = awakeOn("mains", { log, everyMs: 60_000 });
  awake.begin();
  awake.update(true, true);
  await settled();
  awake.update(true, true);
  awake.update(false, true);
  awake.update(false, true);
  awake.update(true, true);
  awake.update(false, false);
  await wait(60);
  awake.update(false, true);
  await settled();
  awake.stop();
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").map((line) => line.slice(21)), [
    "office started", "lock taken: -i -s, on mains", "lock kept, for a usage limit that resets soon: nobody works", "lock kept: an agent works",
    "lock let go: nobody works", "lock taken: -i -s, on mains, for a usage limit that resets soon: nobody works", "lock let go: the office stops", "office stopped",
  ]);
});
