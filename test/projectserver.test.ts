// A project's own server run by the Mac (src/server/projectserver.ts and its runner): the declaration in orchestrator.json,
// the job's file, the founder's install and removal, a lead's restart, what Settings is told, and the runner's own process.
// A stand-in launchctl and port check and a temp home; no test runs the real launchctl or writes to ~/Library.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAdapter } from "../src/server/adapter.ts";
import type { LaunchctlResult } from "../src/server/launchagent.ts";
import { portListeners, type Listener } from "../src/server/portholder.ts";
import { installedServer, ProjectServers, serverLabel, serverPlist } from "../src/server/projectserver.ts";
import { CappedLog, LOOKS, PortWatch } from "../src/server/projectserver-run.ts";
import { createInboxServer } from "../src/server/http.ts";
import type { World } from "../src/server/world.ts";
import { serverText } from "../src/cli/inbox.ts";
import type { MainServer, WorldAgent } from "../src/shared/types.ts";
import { listenMade, tempDir, tempOffice } from "./helpers.ts";

const RUNNER = fileURLToPath(new URL("../src/server/projectserver-run.ts", import.meta.url));
const refuses = (status: number, why: RegExp) => (e: Error & { status?: number }) => { assert.equal(e.status, status, e.message); assert.match(e.message, why); return true; };

test("mainServer: a folder in the main checkout, a one-line command, a port and its variable; anything else is reported", () => {
  const read = (mainServer: unknown) => parseAdapter(JSON.stringify({ project: "lab", mainServer }), "/repo", "lab");
  assert.deepEqual(read({ command: "npm run dev", port: 3000 }).adapter!.mainServer, { folder: "/repo", command: "npm run dev", port: 3000, env: "PORT" });
  assert.deepEqual(read({ folder: "app", command: "npm run dev", port: 3000, env: "LAB_PORT" }).adapter!.mainServer, { folder: "/repo/app", command: "npm run dev", port: 3000, env: "LAB_PORT" });
  assert.deepEqual(parseAdapter("{}", "/repo", "lab").adapter!.mainServer, undefined);
  for (const [bad, why] of [
    [{ port: 3000 }, /needs a command/], [{ command: "a\nb", port: 3000 }, /one line/], [{ command: "a", port: 80 }, /port must be/], [{ command: "a" }, /port must be/],
    [{ command: "a", port: 3000, folder: "../other" }, /inside the main checkout/], [{ command: "a", port: 3000, folder: "/etc" }, /inside the main checkout/],
    [{ command: "a", port: 3000, env: "PATH" }, /other than PATH/], ["npm run dev", /must be an object/],
  ] as const) {
    const { adapter, problems } = read(bad);
    assert.equal(adapter, null);
    assert.match(problems.join("; "), why);
  }
});

const UNSAFE = ["../../evil", "a/b", "..", ".hidden", "-x", "_x", "a b", "a\nb", "lab\n", "", "é"];
test("a project's name that could lead a path elsewhere is refused where it is declared, and again before any path is made", async (t) => {
  for (const project of UNSAFE) {
    const { adapter, problems } = parseAdapter(JSON.stringify({ project, mainServer: { command: "npm run dev", port: 3000 } }), "/repo", "lab");
    if (project.trim() === "lab") continue; // The reader trims it to a plain name.
    assert.equal(adapter, null, JSON.stringify(project));
    assert.match(problems.join("; "), /project must be/);
  }
  const o = office(t);
  mkdirSync(join(o.home, "Library", "LaunchAgents"), { recursive: true });
  const all = () => readdirSync(o.dir, { recursive: true }).sort();
  const before = all();
  for (const project of UNSAFE) {
    o.projects[0] = { ...o.projects[0]!, project };
    for (const action of ["install", "remove", "restart", "state"] as const) await assert.rejects(o.servers[action](project), refuses(400, /starts with a letter or digit/), `${action} ${JSON.stringify(project)}`);
  }
  assert.deepEqual([all(), o.calls], [before, []], "nothing is written and launchd is asked nothing");
  for (const project of ["lab", "Lab_2.x-y", "9"]) assert.equal(serverLabel(project), `local.review-inbox.server.${project}`);
  // A stray file with such a name does not stop the list.
  o.projects.length = 0;
  writeFileSync(join(o.home, "Library", "LaunchAgents", "local.review-inbox.server..x.plist"), "");
  assert.deepEqual(await o.servers.list(), []);
});

/** launchd as this needs it: one job that runs under a new pid each time it is started, and a port the job listens on. */
function office(t: TestContext, over: Partial<ConstructorParameters<typeof ProjectServers>[0]> = {}) {
  const dir = tempDir(t, "projectserver");
  const root = join(dir, "repo"); const home = join(dir, "home");
  mkdirSync(join(root, "app"), { recursive: true });
  const calls: string[] = [];
  const mac = { loaded: false, pid: null as number | null, next: 100, exit: 0, off: false, up: true, slow: false, others: [] as Listener[] };
  const start = () => { mac.pid = mac.next++; };
  const launchctl = async (args: readonly string[]): Promise<LaunchctlResult> => {
    const verb = args[0]!;
    if (!verb.startsWith("print")) calls.push(args.join(" "));
    if (verb === "print-disabled") return { ok: true, output: mac.off ? `"${serverLabel("lab")}" => disabled` : "", code: 0 };
    if (verb === "bootstrap") { mac.loaded = true; start(); return { ok: true, output: "", code: 0 }; }
    if (!mac.loaded) return { ok: false, output: "Could not find service", code: 113 };
    if (verb === "bootout") { const go = () => { mac.loaded = false; mac.pid = null; }; if (mac.slow) setTimeout(go, 60); else go(); }
    if (verb === "kill") { mac.pid = null; setTimeout(start, 30); }
    if (verb === "kickstart") start();
    return { ok: true, output: `job = {\n${mac.pid ? `\tpid = ${mac.pid}\n` : ""}\tlast exit code = ${mac.exit}\n}`, code: 0 };
  };
  const server: MainServer = { folder: join(root, "app"), command: 'npm run dev -- --title "a & b"', port: 3000, env: "LAB_PORT" };
  const projects = [{ project: "lab", root, server }];
  const servers = new ProjectServers({
    dataDir: join(dir, "data"), home, uid: 501, execPath: "/node", runner: "/office/run.ts", refusal: () => null, projects: () => projects, launchctl,
    holders: async () => [...mac.others, ...(mac.pid && mac.up ? [{ pid: mac.pid + 1000, group: mac.pid, command: "node", folder: root }] : [])], pollMs: 5, answerMs: 1_000, ...over,
  });
  return { dir, root, home, servers, projects, server, mac, calls, file: join(home, "Library", "LaunchAgents", `${serverLabel("lab")}.plist`) };
}
const NODE: Listener = { pid: 77, group: 70, command: "node", folder: "/elsewhere" };

test("the job's file runs the declared command through the runner, at login and after any end with a pause, and holds no environment", (t) => {
  const { dir, server } = office(t);
  const text = serverPlist({ project: "lab", server, execPath: "/node", runner: "/office/run.ts", log: "/data/lab.log" });
  for (const part of ["<string>local.review-inbox.server.lab</string>", "<key>RunAtLoad</key>\n\t<true/>", "<key>KeepAlive</key>\n\t<true/>", "<key>ThrottleInterval</key>\n\t<integer>30</integer>",
    "<key>EnvironmentVariables</key>\n\t<dict>\n\t</dict>", "<string>--command=npm run dev -- --title &quot;a &amp; b&quot;</string>"]) assert.ok(text.includes(part), `the file holds ${part}`);
  assert.deepEqual(installedServer(text), { ...server, node: "/node", runner: "/office/run.ts" }, "read back as it was written");
  if (process.platform === "darwin") {
    writeFileSync(join(dir, "lint.plist"), text);
    assert.match(execFileSync("/usr/bin/plutil", ["-lint", join(dir, "lint.plist")], { encoding: "utf8" }), /OK/);
  }
});

test("installing writes the one private file and starts it; a later change of the declaration is shown and does nothing until installed again; removing stops it and deletes the file", async (t) => {
  const o = office(t);
  assert.deepEqual((await o.servers.list()).map((s) => [s.project, s.status, s.installed, s.declared]), [["lab", "off", null, o.server]]);
  const on = await o.servers.install("lab");
  assert.deepEqual([on.status, on.installed, on.differs], ["running", o.server, []]);
  assert.equal(statSync(o.file).mode & 0o777, 0o600);
  assert.equal(readFileSync(o.file, "utf8"), on.plist, "the file is the one Settings showed");
  assert.deepEqual(o.calls, [`bootstrap gui/501 ${o.file}`]);

  o.projects[0] = { ...o.projects[0]!, server: { ...o.server, port: 3001 } };
  const changed = await o.servers.state("lab");
  assert.deepEqual([changed.status, changed.installed!.port, changed.differs], ["running", 3000, ["port: 3000 is installed, 3001 is declared now"]]);
  assert.match(readFileSync(o.file, "utf8"), /--port=3000/);
  o.mac.slow = true;
  assert.deepEqual((await o.servers.install("lab")).differs, []);
  assert.deepEqual(o.calls.slice(1), ["bootout gui/501/local.review-inbox.server.lab", `bootstrap gui/501 ${o.file}`], "the old one is let go, and waited for, first");

  // A project that no longer declares one can still be rid of it.
  o.projects.length = 0;
  assert.deepEqual((await o.servers.list()).map((s) => [s.project, s.declared, s.status]), [["lab", null, "running"]]);
  assert.equal(await o.servers.remove("lab"), null);
  assert.deepEqual([existsSync(o.file), o.mac.loaded], [false, false]);
  assert.ok(o.calls.every((c) => c.includes(o.file) || c.includes("local.review-inbox.server.lab")), "launchctl is only ever asked to act on this one job");
});

test("a port something else has is refused by name, and nothing is written; the office's own port and a folder led out of the checkout are refused", async (t) => {
  const o = office(t);
  o.mac.others = [NODE];
  await assert.rejects(o.servers.install("lab"), refuses(409, /port 3000 is taken by node \(pid 77\) in \/elsewhere/));
  assert.deepEqual([existsSync(o.file), o.calls], [false, []]);
  assert.deepEqual((await o.servers.state("lab")).heldBy, { pid: 77, command: "node", folder: "/elsewhere" });
  o.mac.others = [];
  o.projects[0] = { ...o.projects[0]!, server: { ...o.server, port: 4870 } };
  await assert.rejects(o.servers.install("lab"), refuses(409, /the office's own/));
  symlinkSync(o.dir, join(o.root, "out"));
  o.projects[0] = { ...o.projects[0]!, server: { ...o.server, folder: join(o.root, "out") } };
  await assert.rejects(o.servers.install("lab"), refuses(409, /leads out of the main checkout/));
  await assert.rejects(o.servers.install("nobody"), refuses(404, /declares no mainServer/));
  await assert.rejects(o.servers.restart("lab"), refuses(409, /the founder installs it/));
});

test("what Settings is told: starting, a port taken after it was installed, a command that fails, switched off, and its log's last lines", async (t) => {
  const o = office(t);
  await o.servers.install("lab");
  o.mac.up = false;
  assert.equal((await o.servers.state("lab")).status, "starting");
  o.mac.pid = null; o.mac.exit = 75; o.mac.others = [NODE];
  const taken = await o.servers.state("lab");
  assert.deepEqual([taken.status, taken.heldBy!.pid], ["failing", 77]);
  assert.match(taken.why!, /Port 3000 is taken by node \(pid 77\) in \/elsewhere\. It tries again every 30 seconds/);
  o.mac.others = []; o.mac.exit = 1;
  mkdirSync(join(o.dir, "data", "servers"), { recursive: true });
  writeFileSync(join(o.dir, "data", "servers", "lab.log"), `${"old line\n".repeat(5000)}\x1b[31mCannot find module next\x1b[0m\n`);
  const failing = await o.servers.state("lab");
  assert.equal(failing.status, "failing");
  assert.match(failing.why!, /exit code 1/);
  assert.deepEqual([failing.log.length, failing.log.at(-1)], [12, "Cannot find module next"]);
  o.mac.loaded = false; o.mac.off = true;
  const off = await o.servers.state("lab");
  assert.equal(off.status, "stopped");
  assert.match(off.why!, /switched off in Login Items/);
  await assert.rejects(o.servers.restart("lab"), refuses(409, /switched off in Login Items/));
});

test("a restart is a stop launchd answers with a new start, never a hard kill; one waiting for its next try is started, one launchd lost is loaded", async (t) => {
  const o = office(t);
  await o.servers.install("lab");
  o.calls.length = 0;
  assert.equal((await o.servers.restart("lab")).status, "running");
  o.mac.pid = null;
  await o.servers.restart("lab").catch(() => {});
  o.mac.loaded = false; o.mac.pid = null;
  await o.servers.restart("lab");
  assert.deepEqual(o.calls, ["kill SIGTERM gui/501/local.review-inbox.server.lab", "kickstart gui/501/local.review-inbox.server.lab", `bootstrap gui/501 ${o.file}`]);
});

test("one thing at a time: while one is under way another is refused, the answer says what is under way, and a later failure is kept and shown", async (t) => {
  const o = office(t, { answerMs: 10 });
  await o.servers.install("lab");
  o.mac.slow = true;
  const again = o.servers.install("lab");
  await assert.rejects(o.servers.restart("lab"), refuses(409, /busy with this server \(install\)/));
  await assert.rejects(o.servers.remove("lab"), refuses(409, /busy with this server \(install\)/));
  assert.equal((await again).busy, "install");
  o.mac.others = [NODE]; // taken in the moment between the old one and the new
  while ((await o.servers.state("lab")).busy) await new Promise((r) => setTimeout(r, 5));
  assert.match((await o.servers.state("lab")).error!, /install did not work: .*port 3000 is taken by node/);
});

test("an office that is not the live one installs, removes and restarts nothing, and asks launchd nothing", async (t) => {
  const o = office(t, { refusal: () => "this office does not listen on the live port, 4870" });
  for (const act of ["install", "remove", "restart"] as const) await assert.rejects(o.servers[act]("lab"), refuses(409, /live port/));
  const [state] = await o.servers.list();
  assert.deepEqual([state!.refused, state!.status], ["this office does not listen on the live port, 4870", "off"]);
  assert.deepEqual(o.calls, []);
});

const listening = (port: number, host?: string) => new Promise<Server | null>((done, fail) => {
  const s = createServer();
  s.once("error", (e: NodeJS.ErrnoException) => e.code === "EADDRINUSE" ? done(null) : fail(e)).listen(port, host, () => done(s));
});
/**
 * Asked on every address and then on 127.0.0.1 too: macOS gives out for every address a port that someone holds on 127.0.0.1
 * only. One after the other, since Linux refuses the second while the first is held, even by the same process.
 */
async function freePort(): Promise<number> {
  for (;;) {
    const every = (await listening(0))!;
    const { port } = every.address() as { port: number };
    await new Promise((done) => every.close(done));
    const local = await listening(port, "127.0.0.1");
    if (local) { await new Promise((done) => local.close(done)); return port; }
  }
}
let runs = 0;
/** The runner as launchd starts it: leading its own process group. Each start has a log of its own. */
function runner(t: TestContext, dir: string, command: string, port: number, stopMs?: number, lookMs?: number) {
  const log = join(dir, `server-${++runs}.log`);
  const child = spawn(process.execPath, [RUNNER, `--folder=${dir}`, `--command=${command}`, `--port=${port}`, "--env=LAB_PORT", `--log=${log}`, ...(stopMs ? [`--stop-ms=${stopMs}`] : []), ...(lookMs ? [`--look-ms=${lookMs}`] : [])], { detached: true, stdio: "ignore", env: { HOME: dir, SHELL: "/bin/sh", PATH: "/usr/bin:/bin" } });
  const ended = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
  t.after(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* it ended */ } });
  return { child, ended, port, text: () => existsSync(log) ? readFileSync(log, "utf8") : "" };
}
/**
 * The runner on a free port, once its log shows `ready`. Nothing holds the port between freePort and the server, so one that
 * something else took meanwhile is tried again with another. A runner that ends first fails at once, with what it wrote.
 */
async function running(t: TestContext, dir: string, command: string, ready: RegExp, { stopMs, lookMs, pick = freePort }: { stopMs?: number; lookMs?: number; pick?: () => Promise<number> } = {}) {
  for (let tries = 1; ; tries++) {
    const run = runner(t, dir, command, await pick(), stopMs, lookMs);
    for (const end = Date.now() + 30_000; ;) {
      const over = run.child.exitCode !== null || run.child.signalCode !== null; // Asked before the log is read, so the log is whole.
      const text = run.text();
      if (ready.test(text)) return run;
      if (tries < 5 && (text.includes(`port ${run.port} is taken by`) || text.includes("EADDRINUSE"))) break;
      const wrote = `It wrote:\n${text || "(nothing)"}`;
      if (over) assert.fail(`the runner ended (${run.child.signalCode ?? `exit ${run.child.exitCode}`}) before its log showed ${ready}. ${wrote}`);
      if (Date.now() > end) assert.fail(`waited 30 s for the runner's log to show ${ready}. ${wrote}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    run.child.kill("SIGTERM");
    await run.ended;
  }
}

test("the runner gives the command the port and a usable path, and a stop ends all it started, a grandchild that is slow to close too, before it ends itself", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = tempDir(t, "projectserver-run");
  writeFileSync(join(dir, "serve.mjs"), `import { createServer } from "node:http"; import { writeFileSync } from "node:fs";
    createServer().listen(Number(process.env.LAB_PORT), () => console.log("up on", process.env.LAB_PORT, process.pid));
    process.on("SIGTERM", () => setTimeout(() => { writeFileSync("closed", "yes"); process.exit(0); }, 400));`);
  // The shell goes on to a second command, so node is its child, and the runner's grandchild.
  const run = await running(t, dir, "node serve.mjs; echo after", /up on \d+ \d+/);
  const [, port, pid] = /up on (\d+) (\d+)/.exec(run.text())!.map(Number) as [number, number, number];
  assert.equal(port, run.port);
  run.child.kill("SIGTERM");
  assert.equal(await run.ended, 0);
  assert.throws(() => process.kill(pid, 0), "nothing it started is left");
  assert.equal(existsSync(join(dir, "closed")), true, "it closed by itself");
  assert.match(run.text(), /told to stop\n[\s\S]*server: stopped\n/);
});

test("what will not end is killed, at any depth, and is gone before the runner ends", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = tempDir(t, "projectserver-run");
  // As a launcher that kills only its own child: the server is one level further down, and takes no stop.
  writeFileSync(join(dir, "deep.mjs"), `process.on("SIGTERM", () => {}); console.log("deep", process.pid); setInterval(() => {}, 1e6);`);
  writeFileSync(join(dir, "launch.mjs"), `import { spawn } from "node:child_process"; spawn("/bin/sh", ["-c", "node deep.mjs; true"], { stdio: "inherit" }); process.on("SIGTERM", () => process.exit(0));`);
  const run = await running(t, dir, "exec node launch.mjs", /deep \d+/, { stopMs: 500 });
  const deep = Number(/deep (\d+)/.exec(run.text())![1]);
  run.child.kill("SIGTERM");
  assert.equal(await run.ended, 0);
  assert.throws(() => process.kill(deep, 0), "nothing it started is left");
  assert.match(run.text(), /1 of its processes had to be killed/);
});

test("the runner names what has the port and ends without starting the command; a command's own end is the runner's", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = tempDir(t, "projectserver-run");
  const holder = createServer(); await new Promise<void>((done) => holder.listen(0, done));
  t.after(() => holder.close());
  const { port } = holder.address() as { port: number };
  const taken = runner(t, dir, "touch started", port);
  assert.equal(await taken.ended, 75);
  assert.match(taken.text(), new RegExp(`port ${port} is taken by node \\(pid ${process.pid}\\)`));
  assert.equal(existsSync(join(dir, "started")), false);
  const failed = await running(t, dir, "echo broken >&2; exit 3", /ended by itself/);
  assert.equal(await failed.ended, 3);
  assert.match(failed.text(), /broken\n[\s\S]*ended by itself \(exit 3\)/);
});

test("these tests' own free port is never one that someone holds on 127.0.0.1 only", async (t) => {
  // The Mac gives ports out in order, so the next ones are held and then asked past.
  const next = await freePort() + 3;
  const held = (await Promise.all([0, 1, 2, 3, 4].map((i) => listening(next + i, "127.0.0.1")))).filter((s) => s !== null);
  t.after(() => { for (const s of held) s.close(); });
  const ports = held.map((s) => (s.address() as { port: number }).port);
  for (let i = 0; i < 20; i++) assert.ok(!ports.includes(await freePort()));
});

test("these tests' own start: a port taken in between is tried again with another, and a runner that ended is not waited for but quoted", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = tempDir(t, "projectserver-run");
  const holder = createServer(); await new Promise<void>((done) => holder.listen(0, done));
  t.after(() => holder.close());
  const { port } = holder.address() as { port: number };
  const picked: number[] = [];
  const pick = async () => { picked.push(picked.length ? await freePort() : port); return picked.at(-1)!; };
  const run = await running(t, dir, "echo up; exec sleep 60", /^up$/m, { pick });
  assert.deepEqual([picked.length, run.port], [2, picked[1]]);
  run.child.kill("SIGTERM");
  assert.equal(await run.ended, 0);
  const from = Date.now();
  await assert.rejects(running(t, dir, "echo broken >&2; exit 3", /never/), /the runner ended \(exit 3\)[\s\S]*broken\n/);
  assert.ok(Date.now() - from < 25_000, "well before the 30 s are over");
});

test("a server that dies under a launcher that lives on is ended, to be started again; a start slower than all the looks is left alone", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = tempDir(t, "projectserver-run");
  writeFileSync(join(dir, "serve.mjs"), `import { createServer } from "node:http"; import { existsSync } from "node:fs";
    setTimeout(() => createServer().listen(Number(process.env.LAB_PORT), () => console.log("up")), 3000);
    setInterval(() => { if (existsSync("die")) process.exit(1); }, 20);`);
  writeFileSync(join(dir, "launch.mjs"), `import { spawn } from "node:child_process"; console.log("launcher", process.pid);
    spawn(process.execPath, ["serve.mjs"], { stdio: "inherit" }).on("exit", () => console.log("the server died")); setInterval(() => {}, 1e6);`);
  // It has to be seen listening once before its death means anything.
  const run = await running(t, dir, "exec node launch.mjs", /server: listening on port \d+/, { stopMs: 2_000, lookMs: 50 });
  assert.equal(run.child.exitCode, null);
  writeFileSync(join(dir, "die"), "");
  assert.equal(await run.ended, 69);
  assert.match(run.text(), /the server died\n[\s\S]*nothing of it has listened on port \d+ for 8 looks in a row[\s\S]*server: stopped\n/);
  assert.throws(() => process.kill(Number(/launcher (\d+)/.exec(run.text())![1]), 0), "the launcher is ended too");
});

test("only looks that finished count, in a row, and someone else on the port is not the server", () => {
  const own: Listener = { pid: 11, group: 10, command: "node", folder: null };
  const looks = (watch: PortWatch, found: Listener[] | null, times: number) => Array.from({ length: times }, () => watch.gone(found));
  const never = (all: boolean[]) => assert.ok(!all.includes(true));
  const watch = new PortWatch(10);
  never(looks(watch, [], 50)); never(looks(watch, [NODE], 50));
  never([watch.gone([NODE, own]), ...looks(watch, [], LOOKS - 1), watch.gone([own]), ...looks(watch, [], LOOKS - 1), ...looks(watch, null, 50)]);
  assert.equal(watch.gone([NODE]), true, "the last of the row, though someone else listens");
});

test("a look at the port that did not finish is not known, never nobody: an install is refused, and Settings doesn't say nothing answers", async (t) => {
  const dir = tempDir(t, "portholder");
  const as = (name: string, body: string) => { const file = join(dir, name); writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return file; };
  assert.deepEqual(await portListeners(3000, as("nobody", "exit 1")), []);
  assert.deepEqual(await portListeners(3000, as("some", "printf 'p7\\ng5\\ncnode\\n'; exit 1")), [{ pid: 7, group: 5, command: "node", folder: null }]);
  assert.equal(await portListeners(3000, as("broken", "echo cannot >&2; exit 1")), null);
  assert.equal(await portListeners(3000, as("slow", "printf 'p7\\n'; exec sleep 5"), 200), null);
  assert.equal(await portListeners(3000, join(dir, "missing")), null);
  if (process.platform === "darwin") {
    let found = await portListeners(await freePort());
    for (let i = 0; found?.length && i < 4; i++) found = await portListeners(await freePort()); // taken in between
    assert.deepEqual(found, [], "the real one, on a free port");
  }

  let known = false;
  const o = office(t, { holders: async () => known ? [] : null });
  await assert.rejects(o.servers.install("lab"), refuses(503, /too busy to say whether port 3000 is free/));
  assert.deepEqual([existsSync(o.file), o.calls], [false, []]);
  known = true; await o.servers.install("lab"); known = false;
  const state = await o.servers.state("lab");
  assert.equal(state.status, "starting"); assert.match(state.why!, /too busy to say whether it answers/);
});

test("the log keeps its limit: past it the file becomes the one before, and there are never more than the two", (t) => {
  const file = join(tempDir(t, "projectserver-log"), "logs", "lab.log");
  const log = new CappedLog(file, 100);
  for (let i = 0; i < 20; i++) log.write(`line ${i} ${"x".repeat(30)}\n`);
  assert.ok(statSync(file).size <= 100 && statSync(`${file}.1`).size <= 100);
  assert.match(readFileSync(file, "utf8"), /line 19/);
  new CappedLog(file, 100).write("after a restart\n");
  assert.match(readFileSync(file, "utf8"), /after a restart/);
});

test("Settings installs from the office's own page only; a lead asks for the server of the repository it works in, and only a lead restarts it", async (t) => {
  const dirs = { own: "" };
  const o = office(t, { rootOf: (folder) => folder === "/work/tree" ? dirs.own : "/another" });
  dirs.own = o.root;
  const actor = { cwd: "/work/tree", role: "lead", teamId: "t1" } as WorldAgent;
  const world = { resolve: () => actor, state: () => ({}), snapshot: () => ({}), reconcile: () => {}, invalidate: () => {}, react: async () => {}, onChange: () => {} } as unknown as World;
  const { inbox } = tempOffice(t);
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world, projectServers: o.servers }));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const ask = async (method: string, path: string, body?: object, origin?: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(origin ? { origin } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  const settings = "/api/settings/project-servers";
  const lead = (action: string) => ask("POST", "/api/agent/server", { session: { harness: "manual", sessionId: "s1", cwd: "/work/tree" }, action });
  for (const action of ["install", "remove", "restart"]) for (const origin of [undefined, "http://localhost:3000"]) {
    assert.equal((await ask("POST", `${settings}/lab`, { action }, origin)).status, 403, "neither an agent's own request nor another page's");
  }
  assert.match((await lead("restart")).body.error, /the founder installs it in Settings/);
  assert.equal((await lead("install")).status, 400, "a lead has no install");
  assert.deepEqual(o.calls, []);

  assert.equal((await ask("POST", `${settings}/lab`, { action: "install" }, `http://127.0.0.1:${port}`)).body.status, "running");
  assert.equal((await ask("GET", settings)).body[0].installed.port, 3000);
  const seen = (await lead("status")).body;
  assert.match(serverText(seen), /^The server of lab: running \(`npm run dev/);
  assert.equal((await lead("restart")).body.status, "running");
  assert.equal(o.calls.at(-1), "kill SIGTERM gui/501/local.review-inbox.server.lab");
  actor.role = "member";
  assert.deepEqual([(await lead("status")).status, (await lead("restart")).status], [200, 403]);
  actor.role = "lead"; actor.cwd = "/work/elsewhere";
  assert.equal((await lead("status")).status, 404, "another repository's server is not theirs to ask for");
});
