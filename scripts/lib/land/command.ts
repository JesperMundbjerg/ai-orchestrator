// What is typed: `npm run land`. The landing itself runs in a worker in a process group of its own; this command starts it
// (or joins the one already asked the same), shows its output and ends with its exit code. Killed or cut off, it takes
// nothing with it: the same command, or `npm run land` alone, finds the worker or its result again.

import { spawn } from "node:child_process";
import { appendFileSync, closeSync, fstatSync, openSync, readSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { parseWrites } from "../../../src/shared/surface.ts";
import { removeCopy } from "./checks.ts";
import { contains, gitIn, short, Stop, subject, tipOf } from "./git.ts";
import { liveness } from "./live.ts";
import { endGroup, pushProblem, Worker, type LandConfig } from "./run.ts";
import { LandStore, LOCKS, spawnNoted, type Request, type Run } from "./store.ts";

export const USAGE = `npm run land -- SHA [SHA ...] [--writes "GLOB,GLOB"] [--flaky TESTFILE] [--alone]
    lands exactly these commits, in this order: checks them on a clean copy, fast-forwards, pushes, restarts the office when needed
npm run land -- restart     restarts the office on what has landed, when it is quiet
npm run land -- push        pushes what has landed
npm run land -- stop [RUN]  ends a landing that has not reached its fast-forward
npm run land                shows where things stand and changes nothing
Run it in the background: the checks take about 15 minutes. Cut off, the landing goes on; the same command shows it again.`;

const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 8);

/** The request as run again by hand. */
export function typed(r: Request): string {
  if (r.mode !== "land") return `npm run land -- ${r.mode}`;
  return ["npm run land --", ...r.shas.map((s) => s.slice(0, 12)), ...(r.writes.length ? [`--writes "${r.writes.join(",")}"`] : []), ...(r.flaky ? [`--flaky ${r.flaky}`] : []), ...(r.alone ? ["--alone"] : [])].join(" ");
}

export async function land(c: LandConfig, argv: readonly string[], print: (line: string) => void = console.log): Promise<number> {
  const refused = pushProblem(c);
  if (refused) { print(refused); return 2; }
  if (argv[0] === "--worker") return worker(c, argv[1]!);
  let args;
  try {
    args = parseArgs({ args: [...argv], allowPositionals: true, strict: true, options: { writes: { type: "string", multiple: true }, flaky: { type: "string" }, alone: { type: "boolean" }, help: { type: "boolean" } } });
  } catch (err) { print(`${(err as Error).message}\n\n${USAGE}`); return 2; }
  const { values, positionals } = args;
  if (values.help) { print(USAGE); return 0; }
  const [word, ...rest] = positionals;
  const options = values.writes !== undefined || values.flaky !== undefined || values.alone !== undefined;
  const store = new LandStore(c.state);
  try {
    if (word === undefined && !options) return await status(c, store, print);
    if (word === "stop" && !options && rest.length <= 1) return await stop(c, store, rest[0], print);
    if (word === "restart" || word === "push") {
      if (rest.length || options) { print(`${word} takes nothing more.\n\n${USAGE}`); return 2; }
      return await start(c, store, { mode: word, shas: [], writes: [], flaky: null, alone: false }, print);
    }
    if (word === undefined || word === "stop") { print(USAGE); return 2; }
    const git = gitIn(c.here);
    const shas = positionals.map((p) => {
      if (!/^[0-9a-f]{7,64}$/.test(p)) throw new Stop(`"${p}" is no commit SHA (at least 7 characters). A landing names exact commits, never a branch.`);
      const found = git(["rev-parse", "--verify", "--quiet", `${p}^{commit}`], { ok: [0, 1, 128] }).out;
      if (!found) throw new Stop(`${p} names no commit here, or more than one`);
      return found;
    });
    return await start(c, store, { mode: "land", shas: [...new Set(shas)], writes: parseWrites(values.writes ?? []), flaky: values.flaky?.replace(/^\.\//, "") ?? null, alone: values.alone ?? false }, print);
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    print(err.message);
    return 1;
  } finally { store.close(); }
}

/**
 * Keeps the Mac awake for this worker until it has ended, and answers how to let go. A Mac that slept in the middle of the
 * tests failed a landing (2027-01-01). `-s` counts only on mains power, the founder's rule for staying awake, also when the
 * plug is pulled or put back on the way. It waits for this process (`-w`), so a worker killed outright leaves none, and it is
 * in this worker's process group, so a stop ends it too. Without it the landing goes on, and its log says so.
 */
function keepAwake(command: readonly string[], say: (line: string) => void): () => void {
  const failed = (err: Error) => say(`the Mac is not kept awake for this landing: ${err.message}`);
  try {
    const child = spawn(command[0]!, [...command.slice(1), String(process.pid)], { stdio: "ignore" });
    child.on("error", failed);
    child.unref();
    return () => { child.kill(); };
  } catch (err) { failed(err as Error); return () => {}; }
}

/** Runs in the worker's process: everything it prints is the run's log. */
async function worker(c: LandConfig, id: string): Promise<number> {
  const store = new LandStore(c.state);
  const run = store.run(id);
  if (!run) throw new Error(`no run ${id}`);
  const say = (line: string) => appendFileSync(run.log, `${clock(Date.now())} ${line}\n`);
  const letGo = keepAwake(c.awake, say);
  let end: { code: number; result: string };
  try { end = await new Worker(c, store, run, say).work(); } catch (err) { end = { code: 1, result: `STOPPED by a fault: ${(err as Error).stack}` }; }
  store.end(id, end.code, end.result);
  store.close();
  letGo();
  return end.code;
}

async function start(c: LandConfig, store: LandStore, request: Request, print: (line: string) => void): Promise<number> {
  const { run, joined } = store.open(request, c.here);
  if (joined) print(`This is running already (run ${run.id}, started ${clock(run.started_at)}); joining it.`);
  else {
    writeFileSync(run.log, "", { mode: 0o600 });
    spawnNoted([...c.self, "--worker", run.id], { cwd: c.here, log: run.log, noted: (pid) => store.worker(run.id, pid) }).unref();
    print(`Run ${run.id}. It goes on if this command is cut off: the same command, or npm run land, shows it again. To end it: npm run land -- stop`);
  }
  return follow(store, run.id, print);
}

/** Shows the run's log until it ends, then its result. */
async function follow(store: LandStore, id: string, print: (line: string) => void): Promise<number> {
  const file = openSync(store.run(id)!.log, "r");
  let at = 0;
  const more = () => {
    const size = fstatSync(file).size;
    if (size <= at) return;
    const bytes = Buffer.alloc(size - at);
    // Cut at the last line's end, so no character is split.
    const read = bytes.subarray(0, readSync(file, bytes, 0, bytes.length, at));
    const upTo = read.lastIndexOf(10) + 1;
    if (!upTo) return;
    at += upTo;
    print(read.subarray(0, upTo - 1).toString("utf8"));
  };
  try {
    for (;;) {
      const run = store.run(id)!;
      const live = store.isLive(run);
      more();
      if (!live) {
        // It may have ended between the two looks.
        const last = store.run(id)!;
        print(ending(last));
        return last.code ?? 1;
      }
      await sleep(300);
    }
  } finally { closeSync(file); }
}

const stoppedAt = (run: Run) => `stopped as asked at step "${run.step}"; nothing changed`;

function ending(run: Run): string {
  if (run.ended_at !== null) return `\n${run.result}`;
  // Asked to stop, and gone before `stop` wrote its end down (or `stop` was cut off itself). No run is asked past its
  // fast-forward, and none passes it once asked, so it is the same end.
  if (run.stopping) return `\n${stoppedAt(run)}`;
  return `\nCUT OFF at step "${run.step}". To go on from there: ${typed(JSON.parse(run.request) as Request)}`;
}

async function stop(c: LandConfig, store: LandStore, id: string | undefined, print: (line: string) => void): Promise<number> {
  const live = store.live();
  const mine = id === undefined ? live.filter((r) => r.folder === c.here) : live.filter((r) => r.id === id);
  const list = (runs: Run[]) => runs.map((r) => `  ${r.id}: ${r.folder}, at step "${r.step}" since ${clock(r.step_at)}: ${typed(JSON.parse(r.request) as Request)}`).join("\n");
  if (mine.length !== 1) {
    if (!live.length) print("Nothing is running.");
    else print(`${mine.length ? "More than one runs from this checkout" : id ? `No run ${id} is running` : "Nothing runs from this checkout"}. Name the one to stop: npm run land -- stop RUN\n${list(live)}`);
    return live.length ? 1 : 0;
  }
  const run = mine[0]!;
  if (!store.askStop(run.id)) {
    const request = JSON.parse(run.request) as Request;
    print(request.mode === "land"
      ? `Not stopped: ${run.id} is past its fast-forward, at step "${run.step}". What has landed stays landed; left is what follows that step (push to ${c.remote} ${c.remoteBranch}, then the office restart when needed), and it goes on. npm run land shows where it stands.`
      : `Not stopped: ${run.id} is in the middle of its ${request.mode}, at step "${run.step}". It ends by itself; npm run land shows where it stands.`);
    return 1;
  }
  const gone = await endGroup(run);
  if (!gone) { print(`${run.id} was asked to stop, but something of its process group ${run.pid} still runs.`); return 1; }
  const now = store.run(run.id)!;
  if (now.copy) { removeCopy(now.copy); store.copy(now.id, null); }
  store.end(run.id, 1, stoppedAt(now));
  print(`Stopped ${run.id} at step "${now.step}". Nothing was landed, pushed or restarted by it. Checks that passed are kept.`);
  return 0;
}

async function status(c: LandConfig, store: LandStore, print: (line: string) => void): Promise<number> {
  const git = gitIn(c.main);
  const live = store.live();
  for (const r of live) print(`Running: ${r.id} from ${basename(r.folder)}, at step "${r.step}" since ${clock(r.step_at)}${(Object.values(LOCKS).filter((l) => r.holds_lock & l.bit).map((l) => `, holding ${l.what}`)).join("")}\n  ${typed(JSON.parse(r.request) as Request)}\n  log: ${r.log}`);
  if (!live.length) print("Nothing is running.");
  const last = store.last(c.here);
  if (last && !live.some((r) => r.id === last.id)) print(`\nLast from this checkout: ${last.id}: ${typed(JSON.parse(last.request) as Request)}${ending(last)}`);
  const tip = tipOf(git, c.branch);
  print(`\n${c.branch}: ${tip} ${subject(git, tip).slice(0, 90)}`);
  try {
    const remote = git(["ls-remote", c.remote, `refs/heads/${c.remoteBranch}`], { timeout: 30_000 }).out.split(/\s/)[0] ?? "";
    const has = remote === tip || (!!remote && git(["cat-file", "-e", `${remote}^{commit}`], { ok: [0, 1, 128] }).code === 0 && contains(git, remote, tip));
    print(`pushed: ${has ? "yes" : `NO, ${c.remote} ${c.remoteBranch} is at ${short(remote) || "nothing"}`}`);
  } catch (err) { print(`pushed: cannot tell, ${(err as Error).message}`); }
  const now = await liveness(git, { main: c.main, branch: c.branch, tip, office: c.office, answers: c.answers });
  print(`live: ${now.live ? "yes" : "NO"}, ${now.why}`);
  return 0;
}
