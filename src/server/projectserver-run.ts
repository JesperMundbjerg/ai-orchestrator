// What launchd runs for a project's server (projectserver.ts writes the job's file): the declared command, in its folder,
// with the search path of the person's own shell, its output in a log of limited size. When something else has the port it
// says who and ends, and launchd tries again after the job's pause; it never stops what it did not start. A stop (launchd's
// SIGTERM) ends the whole process group and waits for it, so nothing the command started keeps the port. It is a process of
// its own: no office need run.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { installerDirs, mergeSearchPath, readShellPath, shellPath } from "./launchagent.ts";
import { portHolders, portListeners, said, type Listener } from "./portholder.ts";

/** The log's limit: past it the file becomes `<log>.1`, replacing the one before. */
export const LOG_BYTES = 5 * 1024 * 1024;
/** How long the person's shell may take to say its path: at login everything starts at once, and nobody waits for this. */
const SHELL_MS = 10_000;
/** How long the command's processes get to end after a stop, under the job's ExitTimeOut. */
export const STOP_MS = 18_000;
/** Something else has the port (sysexits' EX_TEMPFAIL). */
const PORT_TAKEN = 75;
/** The command lives on, but nothing of it listens any more (EX_UNAVAILABLE). */
const GONE = 69;
/** The pause between two looks at the port, and how many in a row must find none of the server's own processes there. */
const LOOK_MS = 15_000;
export const LOOKS = 8;

/**
 * Notices a server that died under a launcher that did not. Only after it has listened once, so a start may take as long as
 * it takes. It counts looks, not time: a Mac that slept two minutes looked once. A look that did not finish (null) says
 * nothing; someone else's process on the port is not the server's.
 */
export class PortWatch {
  /** Whether it has listened since it was started. */
  listened = false;
  private without = 0;
  private readonly group: number;
  constructor(group: number) { this.group = group; }
  /** Whether the server is gone, by this look. */
  gone(found: readonly Listener[] | null): boolean {
    if (!found) return false;
    if (found.some((listener) => listener.group === this.group)) { this.listened = true; this.without = 0; }
    else if (this.listened) this.without++;
    return this.without >= LOOKS;
  }
}

export class CappedLog {
  private size: number;
  private readonly file: string;
  private readonly max: number;
  constructor(file: string, max = LOG_BYTES) {
    this.file = file;
    this.max = max;
    mkdirSync(dirname(file), { recursive: true });
    this.size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  }
  write(data: Buffer | string): void {
    const bytes = typeof data === "string" ? Buffer.from(data) : data;
    if (this.size && this.size + bytes.length > this.max) {
      renameSync(this.file, `${this.file}.1`);
      this.size = 0;
    }
    appendFileSync(this.file, bytes, { mode: 0o600 });
    this.size += bytes.length;
  }
}

/** The processes in this one's group, itself left out; none when it does not lead the group (then only its child is its own). */
function group(): Promise<number[]> {
  return new Promise((done) => {
    const ps = execFile("/bin/ps", ["-axo", "pid=,pgid="], { encoding: "utf8", maxBuffer: 5_000_000 }, (_err, out) => {
      const all = String(out ?? "").split("\n").map((line) => line.trim().split(/\s+/).map(Number));
      const mine = all.filter(([, pgid]) => pgid === process.pid).map(([pid]) => pid!);
      done(mine.includes(process.pid) ? mine.filter((pid) => pid !== process.pid && pid !== ps.pid) : []);
    });
  });
}

const signal = (pid: number, name: NodeJS.Signals) => { try { process.kill(pid, name); } catch { /* already gone */ } };
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { folder: { type: "string" }, command: { type: "string" }, port: { type: "string" }, env: { type: "string" }, log: { type: "string" }, "stop-ms": { type: "string" }, "look-ms": { type: "string" } } });
  const { folder, command, env: name, log: file } = values;
  const port = Number(values.port);
  if (!folder || !command || !name || !file || !port) throw new Error("a project's server needs --folder, --command, --port, --env and --log");
  const log = new CappedLog(file);
  const say = (line: string) => log.write(`[${new Date().toISOString()}] server: ${line}\n`);
  let child: ChildProcess | null = null;
  let ending: Promise<never> | null = null;

  const end = (code: number): Promise<never> => ending ??= (async () => {
    const until = Date.now() + (Number(values["stop-ms"]) || STOP_MS);
    const left = async () => [...new Set([...(await group()), ...(child && child.exitCode === null && child.signalCode === null ? [child.pid!] : [])])];
    for (const pid of await left()) signal(pid, "SIGTERM");
    let rest = await left();
    while (rest.length && Date.now() < until) { await pause(100); rest = await left(); }
    for (const pid of rest) signal(pid, "SIGKILL");
    // Gone, not only told: launchd may start the next one at once, and it needs the port.
    for (let i = 0; i < 30 && (await left()).length; i++) await pause(100);
    say(rest.length ? `stopped; ${rest.length} of its processes had to be killed` : "stopped");
    process.exit(code);
  })();
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(name, () => { if (!ending) say("told to stop"); void end(0); });

  const found = await shellPath(process.env, (env, mode) => readShellPath(env, mode, SHELL_MS));
  const path = mergeSearchPath(found.entries, process.env.PATH, [...installerDirs(process.env.HOME?.trim() || homedir()), dirname(process.execPath)]);
  let holders = await portHolders(port);
  for (let i = 0; !holders && !ending && i < 2; i++) { await pause(1_000); holders = await portHolders(port); }
  if (ending) return;
  if (!holders) say(`the Mac was too busy to say whether port ${port} is free; starting all the same`);
  const holder = holders?.[0];
  if (holder) {
    say(`port ${port} is taken by ${said(holder)}; trying again shortly`);
    process.exit(PORT_TAKEN);
  }
  say(`starting \`${command}\` in ${folder} on port ${port}${found.misses.length ? ` (the shell did not say its path: ${found.misses.join("; ")})` : ""}`);
  // In this process's group, not one of its own: should this process be killed, launchd ends the rest of the group.
  child = spawn("/bin/sh", ["-c", command], { cwd: folder, env: { ...process.env, PATH: path, [name]: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.on("data", (data: Buffer) => log.write(data));
  child.stderr!.on("data", (data: Buffer) => log.write(data));
  child.on("error", (err) => { if (!ending) say(`could not start: ${err.message}`); void end(1); });
  child.on("exit", (code, by) => { if (!ending) say(`the command ended by itself (${by ?? `exit ${code}`})`); void end(code ?? 1); });
  const watch = new PortWatch(process.pid);
  while (!ending) {
    await pause(Number(values["look-ms"]) || LOOK_MS);
    if (ending) return;
    const before = watch.listened;
    const gone = watch.gone(await portListeners(port));
    if (watch.listened && !before) say(`listening on port ${port}`);
    if (!gone || ending) continue;
    say(`the command still runs, but nothing of it has listened on port ${port} for ${LOOKS} looks in a row; ending it, so that it is started again`);
    void end(GONE);
  }
}

if (import.meta.main) await main();
