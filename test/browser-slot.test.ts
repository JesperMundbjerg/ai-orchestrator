// The trial of at most 4 scripts with a browser open at once. No browser here: a small sh program stands in the real
// one's place, and the scripts start it as Playwright does (a group of its own, pipes on 3 and 4). The folder is a
// temporary one, never the machine's own.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BrowserQueue, PLACES, holders, processes, sample, setUp, takeAway, unlimited, type Process, type Table, type Ticket } from "../scripts/lib/browser-slot.ts";

const CLI = join(import.meta.dirname, "..", "scripts", "browser-limit.ts");
const SHELL = "chromium_headless_shell-1/chrome-headless-shell-mac-arm64/chrome-headless-shell";
const { NODE_TEST_CONTEXT: _, ...ENV } = process.env;

/** A trial with a stand-in browser that writes down its start, answers on fd 4 what it hears on fd 3, and ends on "exit N" or a closed pipe. */
function trial(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "browser-slot-")));
  const root = join(dir, "limit"); const source = join(dir, "real"); const opened = join(dir, "opened");
  const children: ChildProcess[] = []; const said: { stderr: string }[] = [];
  mkdirSync(dirname(join(source, SHELL)), { recursive: true });
  writeFileSync(opened, "");
  writeFileSync(join(source, SHELL), `#!/bin/sh\necho "$$ $*" >> '${opened}'\nwhile read -r line <&3; do case "$line" in exit*) exit "\${line#exit }";; *) echo "heard $line" >&4;; esac; done\n`);
  chmodSync(join(source, SHELL), 0o755);
  // A script: opens as many browsers as told, says each one's pid, then does what it is told on its input.
  const script = join(dir, "script.mjs");
  writeFileSync(script, `import { spawn } from "node:child_process"; import { createInterface } from "node:readline";
    const [name, count, child] = process.argv.slice(2); const open = [];
    const browser = (label) => { const p = spawn(process.env.PLAYWRIGHT_BROWSERS_PATH + ${JSON.stringify(`/${SHELL}`)}, [label, "two words", "$HOME"], { detached: true, stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"] });
      open.push(p); p.stdio[3].on("error", () => {}); console.log("launcher " + label + " " + p.pid);
      p.stdio[4].on("data", (d) => console.log(label + " " + String(d).trim())); p.on("exit", (code, signal) => console.log("ended " + label + " " + (code ?? signal))); };
    for (let i = 1; i <= Number(count); i++) browser(name + i);
    if (child) spawn(process.execPath, [process.argv[1], child, "1"], { stdio: ["pipe", "inherit", "inherit"] });
    const quit = (code) => { for (const p of open) p.stdio[3].end(); process.exit(code); };
    createInterface({ input: process.stdin }).on("close", () => quit(0)).on("line", (l) => { if (l === "open") browser(name + (open.length + 1)); else if (l.startsWith("quit")) quit(Number(l.slice(5))); else for (const p of open) p.stdio[3].write(l + "\\n"); });`);
  const run = (name: string, count = 1, child?: string) => {
    const p = spawn(process.execPath, [CLI, "run", "--", process.execPath, script, name, String(count), ...(child ? [child] : [])], { cwd: dir, env: { ...ENV, BROWSER_LIMIT_FOLDER: root, BROWSER_LIMIT_SOURCE: source }, stdio: ["pipe", "pipe", "pipe"] });
    children.push(p); p.stdin.on("error", () => {});
    const out = { stdout: "", stderr: "" }; said.push(out);
    p.stdout.on("data", (d) => { out.stdout += d; }); p.stderr.on("data", (d) => { out.stderr += d; });
    const exit = new Promise<number | string>((done) => p.on("exit", (c, s) => done(c ?? s!)));
    return { child: p, out, exit, tell: (line: string) => p.stdin.write(`${line}\n`), launcher: (label: string) => Number(new RegExp(`launcher ${label} (\\d+)`).exec(out.stdout)?.[1]) };
  };
  const names = () => readFileSync(opened, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ")[1]!);
  const until = async (what: string, ok: () => boolean) => { for (let i = 0; i < 1200; i++) { if (ok()) return; await delay(50); } assert.fail(`never: ${what}; opened ${names().join(" ")}; said ${said.map((x) => x.stderr).join(" | ")}`); };
  const queue = <T>(read: (q: BrowserQueue, table: Table) => T): T => { const q = new BrowserQueue(root); try { return read(q, processes()); } finally { q.close(); } };
  const waiting = () => queue((q, table) => q.tickets(table).filter((x) => x.started_at === null).length);
  /** Four scripts with a browser each: every place is taken. */
  const fill = async () => { const all = ["a", "b", "c", "d"].map((n) => run(n)); await until("four are open", () => names().length === PLACES); return all; };
  t.after(async () => {
    for (const c of children) c.stdin!.write("quit 0\n");
    await Promise.all(children.map((c) => (c.exitCode !== null || c.signalCode !== null ? null : new Promise((done) => { c.on("exit", done); setTimeout(() => c.kill("SIGKILL"), 5000).unref(); }))));
    // A stand-in that outlives its script is ended here.
    if (existsSync(join(root, "queue.sqlite"))) try { for (const x of queue((q, table) => q.tickets(table))) process.kill(x.browser, "SIGKILL"); } catch { /* ended, or the queue is broken on purpose */ }
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, root, source, opened, script, run, names, until, queue, waiting, fill };
}

test("the browser gets its arguments, pipes and pid through the launcher, and the script its exit code", async (t) => {
  const o = trial(t); const a = o.run("a");
  await o.until("it opens", () => o.names().length === 1);
  assert.equal(readFileSync(o.opened, "utf8"), `${a.launcher("a1")} a1 two words $HOME\n`);
  a.tell("hello");
  await o.until("it answers", () => a.out.stdout.includes("a1 heard hello"));
  a.tell("exit 7");
  await o.until("it ends", () => a.out.stdout.includes("ended a1 7"));
  a.tell("quit 3");
  assert.equal(await a.exit, 3);
  assert.equal(a.out.stderr, "", "a script that never waits hears nothing");
});

test("a fifth script waits and says so in its own output; a browser killed with -9 frees the place, first come first", async (t) => {
  const o = trial(t); const [a] = await o.fill();
  const e = o.run("e");
  await o.until("e waits", () => /waiting for a browser place/.test(e.out.stderr));
  const f = o.run("f");
  await o.until("f waits", () => /1 ahead of it/.test(f.out.stderr));
  assert.match(e.out.stderr, /script\.mjs in browser-slot-\S+ waits since \d\d:\d\d:\d\d \(\d+ s\), 0 ahead of it\. Open: (script\.mjs in \S+ since [^;]+; ){3}/);
  process.kill(a!.launcher("a1"), "SIGKILL");
  await o.until("e opens", () => o.names().includes("e1"));
  await o.until("e hears it", () => /has its place after/.test(e.out.stderr));
  assert.deepEqual([o.names().includes("f1"), o.waiting()], [false, 1]);
});

test("a script's second browser and a script it starts never wait, and use its one place", async (t) => {
  const o = trial(t); const [a] = await o.fill();
  a!.tell("open");
  await o.until("a's second opens", () => o.names().includes("a2"));
  for (const x of ["a", "b", "c", "d"]) assert.ok(o.names().includes(`${x}1`));
  assert.deepEqual(o.queue((q, table) => { const all = q.tickets(table); return [all.length, holders(all).length]; }), [5, 4]);
  process.kill(a!.launcher("a1"), "SIGKILL");
  const e = o.run("e", 1, "inner");
  await o.until("e and its child wait", () => o.waiting() === 2);
  await delay(2500);
  assert.equal(o.names().length, 5, "a's place is taken while one of its browsers lives");
  process.kill(a!.launcher("a2"), "SIGKILL");
  await o.until("e and its child open", () => o.names().includes("e1") && o.names().includes("inner1"));
  assert.equal(o.queue((q, table) => holders(q.tickets(table)).length), PLACES);
  e.tell("quit 0");
});

test("a script killed with -9 while it waits leaves no launcher behind, and nobody behind it waits for it", async (t) => {
  const o = trial(t); const [a] = await o.fill();
  const e = o.run("e"); await o.until("e waits", () => o.waiting() === 1);
  const f = o.run("f"); await o.until("f waits", () => o.waiting() === 2);
  const launcher = e.launcher("e1");
  process.kill(processes().get(launcher)!.ppid, "SIGKILL");
  await o.until("its launcher leaves", () => !processes().has(launcher));
  a!.tell("exit 0");
  await o.until("f opens", () => o.names().includes("f1"));
  assert.ok(!o.names().includes("e1"));
});

test("a browser that outlives its killed script keeps its place, and a waiter is told", async (t) => {
  const o = trial(t);
  // This one, like a full Chrome, does not end with its script's pipes.
  writeFileSync(join(o.source, SHELL), `#!/bin/sh\necho "$$ $*" >> '${o.opened}'\nexec sleep 40\n`);
  const [a] = await o.fill(); const browser = a!.launcher("a1");
  process.kill(processes().get(browser)!.ppid, "SIGKILL");
  const e = o.run("e");
  await o.until("e is told", () => e.out.stderr.includes(`(its script is gone, browser pid ${browser} is left over)`));
  assert.ok(processes().has(browser) && !o.names().includes("e1"));
  process.kill(browser, "SIGKILL");
  await o.until("e opens", () => o.names().includes("e1"));
});

test("a queue that cannot be used lets the browser start, says so in the script's output and writes it down", async (t) => {
  const o = trial(t); const a = o.run("a");
  await o.until("it opens", () => o.names().length === 1);
  for (const end of ["", "-wal", "-shm", "-journal"]) rmSync(join(o.root, `queue.sqlite${end}`), { force: true });
  writeFileSync(join(o.root, "queue.sqlite"), "not a database, and long enough to be read as one".repeat(100));
  a.tell("open");
  await o.until("it opens all the same", () => o.names().includes("a2"));
  await o.until("it is said", () => /WITHOUT the limit/.test(a.out.stderr));
  assert.deepEqual(unlimited(o.root).map((u) => u.browser), [a.launcher("a2")]);
});

test("remove takes the folder away, but not under a running script and never a folder that is something else", async (t) => {
  const o = trial(t); const a = o.run("a");
  await o.until("it opens", () => o.names().length === 1);
  assert.throws(() => takeAway(o.root), /still running in it: script\.mjs in /);
  a.tell("quit 0"); await a.exit;
  assert.match(takeAway(o.root), /^removed /);
  assert.deepEqual([existsSync(o.root), existsSync(join(o.source, SHELL))], [false, true]);
  assert.throws(() => takeAway(o.source), /not a browser limit's folder/);
});

test("the folder is made even while another run is just making it, but never in a folder that holds something else", (t) => {
  const o = trial(t);
  mkdirSync(o.root); writeFileSync(join(o.root, "browser-limit.json.123"), "");
  assert.equal(setUp(o.root, o.source, CLI).real.length, 1);
  assert.throws(() => setUp(o.source, o.source, CLI), /holds something else/);
});

test("measuring counts from the processes: helpers are no browsers, and a browser without a place is seen", () => {
  const table: Table = Object.assign(new Map<number, Process>(), { at: 1_000_000 });
  const add = (pid: number, ppid: number, program: string, cpu = 0) => table.set(pid, { pid, ppid, start: 0, stopped: false, cpu, program });
  add(10, 1, "node"); add(11, 10, "node"); add(12, 1, "node");
  add(20, 11, `/real/${SHELL}`, 50); add(21, 20, `/real/${SHELL}`, 100); add(22, 11, `/real/${SHELL}`);
  add(30, 12, `/real/${SHELL}`, 50); add(31, 12, "/real/ffmpeg-1/ffmpeg-mac", 900);
  add(32, 1, "/real/chromium-1/chrome-mac-arm64/Google Chrome for Testing.app/Contents/Frameworks/x/Helpers/chrome_crashpad_handler");
  const ticket = { browser: 20, owner: 11, started_at: 1 } as Ticket;
  assert.deepEqual(sample(table, "/real", [ticket], [{ pid: 10, start: 0, name: "", started_at: 0 }]), { scripts: 1, browsers: 2, loose: 1, outside: 1, cores: 2 });
});
