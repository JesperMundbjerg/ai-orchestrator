// The worker of `npm run land`: lock, replay, checks, fast-forward, push, restart, in that order. Each step first asks git,
// the remote or the running office whether it is done already, so a run after any stop goes on where the last one ended.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { changedFiles, strayFiles } from "../../../src/shared/surface.ts";
import { cleanCopy, packagesThatDiffer, readSuite, removeCopy, runTo } from "./checks.ts";
import { checkoutProblem, contains, gitIn, replay, short, Stop, subject, tipOf, type Git, type Replay } from "./git.ts";
import { backupIfMigrating, liveness, quietNow, type Live } from "./live.ts";
import { alive, groupAlive, LandLock, LOCKS, type LockName, spawnNoted, type FlakyPass, type LandStore, type Request, type Run } from "./store.ts";

export interface LandConfig {
  /** The main checkout, which the office runs from. */
  main: string;
  /** The checkout the command was typed in. */
  here: string;
  /** `.git/land` */
  state: string;
  branch: string; remote: string;
  /** Where a landing is pushed: never `startBranch`, main or master. */
  remoteBranch: string;
  /** The released branch: `remoteBranch` is made on top of it by the first push that finds none. */
  startBranch: string;
  /** Runs a worker: the run's id is added. */
  self: readonly string[];
  typecheck: readonly string[]; build: readonly string[]; test: readonly string[];
  testAlone: (file: string) => readonly string[];
  /** Builds the pages and restarts the office, from the main checkout. */
  restart: readonly string[];
  /** Keeps the Mac awake until the worker has ended: its pid is added. */
  awake: readonly string[];
  database: string;
  office: () => { pid: number; start: number | null } | null;
  answers: () => Promise<boolean>;
  times: { quiet: number; look: number; quietLimit: number; down: number; lockPoll: number; lockSay: number; lockLimit: number };
}

const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 8);
const minutes = (ms: number) => { const m = Math.round(ms / 60_000); return m ? `${m} min` : `${Math.round(ms / 1000)} s`; };
/** Why this branch may not be pushed to, or null: a landing never moves what is released. */
export const pushProblem = (c: Pick<LandConfig, "remoteBranch" | "startBranch">): string | null =>
  [c.startBranch, "main", "master"].includes(c.remoteBranch) ? `a landing never pushes to ${c.remoteBranch}: only a merged release PR moves it` : null;
/** The run was asked to stop: it ends without a word more. */
class Stopped extends Error {}

export class Worker {
  private readonly c: LandConfig;
  private readonly store: LandStore;
  private readonly run: Run;
  private readonly request: Request;
  private readonly git: Git;
  private readonly locks: Record<LockName, LandLock>;
  private readonly say: (line: string) => void;
  private copy: string | null = null;
  private notes: string[] = [];

  constructor(c: LandConfig, store: LandStore, run: Run, say: (line: string) => void) {
    this.c = c; this.store = store; this.run = run; this.say = say;
    this.request = JSON.parse(run.request) as Request;
    this.git = gitIn(c.main);
    this.locks = { landing: new LandLock(c.state, "landing"), checkout: new LandLock(c.state, "checkout") };
  }

  /** All of it. What it answers is the run's result, and 0 only when everything asked for is so. */
  async work(): Promise<{ code: number; result: string }> {
    const { mode } = this.request;
    const lines: string[] = [];
    let ok = true;
    const part = (name: string, yes: boolean, why: string) => { ok &&= yes; lines.push(`${name}: ${yes ? "yes" : "NO"}, ${why}`); };
    let reached = false;
    try {
      // A restart alone waits for no landing: only the main checkout has to stand still for it.
      if (mode !== "restart") await this.take("landing");
      let tip: string;
      if (mode === "land") {
        tip = await this.land();
        part("landed", true, `${this.c.branch} has ${short(tip)} (${tip})`);
        reached = true;
      } else tip = tipOf(this.git, this.c.branch);
      if (mode !== "restart") {
        if (mode === "push" && !this.store.goPast(this.run.id)) throw new Stopped();
        reached = true;
        const pushed = this.attempt(() => this.push(tip));
        part("pushed", pushed.ok, pushed.why);
        if (!pushed.ok) lines.push("  Later: npm run land -- push");
      }
      this.free("landing");
      if (mode !== "push") {
        let live: { ok: boolean; why: string };
        try { live = await this.goLive(); } catch (err) { if (err instanceof Stopped) throw err; live = { ok: false, why: (err as Error).message }; }
        part("live", live.ok, live.why);
        if (!live.ok) lines.push("  Later: npm run land -- restart");
      }
    } catch (err) {
      if (err instanceof Stopped) return { code: 1, result: "stopped as asked; nothing changed" };
      ok = false;
      // Past the point of no return, only git can say whether the branch moved: the next run asks it.
      const sure = !reached && !this.store.run(this.run.id)?.past;
      lines.push(sure ? `STOPPED, nothing changed: ${(err as Error).message}` : `STOPPED: ${(err as Error).message}\n  Where it stands: npm run land`);
    } finally {
      if (this.copy) { removeCopy(this.copy); this.store.copy(this.run.id, null); }
      this.free("checkout"); this.free("landing");
    }
    return { code: ok ? 0 : 1, result: [...lines, ...this.notes.map((n) => `note: ${n}`)].join("\n") };
  }

  private attempt(what: () => string): { ok: boolean; why: string } {
    try { return { ok: true, why: what() }; } catch (err) { return { ok: false, why: (err as Error).message }; }
  }

  private step(name: string): void { this.store.step(this.run.id, name); this.say(name); }

  // --- the locks

  /** Waits for a lock and for whatever a killed holder of it left running. Answers whether it had to wait. */
  private async take(name: LockName): Promise<boolean> {
    const from = Date.now(); let said = 0; let last = ""; let waited = false;
    this.store.step(this.run.id, `waiting for ${LOCKS[name].what}`);
    const wait = async (who: string) => {
      waited = true;
      if (Date.now() - from >= this.c.times.lockLimit) throw new Stop(`waited ${minutes(Date.now() - from)} for ${who}`);
      if (who !== last || Date.now() - said >= this.c.times.lockSay) { this.say(`waiting: ${who}; ${minutes(Date.now() - from)} so far, at most ${minutes(this.c.times.lockLimit)}`); said = Date.now(); last = who; }
      await sleep(this.c.times.lockPoll);
    };
    while (!this.locks[name].tryTake()) {
      const holder = this.store.live().find((r) => r.holds_lock & LOCKS[name].bit);
      await wait(holder ? `${holder.folder} ${name === "landing" ? "is landing" : "holds the main checkout"}, at step "${holder.step}" since ${clock(holder.step_at)}` : `another run holds ${LOCKS[name].what}`);
    }
    this.store.holdsLock(this.run.id, name, true);
    if (name === "checkout") for (let left = this.store.leftovers(); left.length; left = this.store.leftovers()) await wait(`the ${left[0]!.child_what} of a landing that was cut off (pid ${left[0]!.child_pid}) is still running`);
    // A landing's tests may outlive a worker killed alone: then its copy waits for a later run.
    else for (const r of this.store.leftCopies()) if (r.pid === null || !groupAlive(r.pid)) { removeCopy(r.copy!); this.store.copy(r.id, null); }
    return waited;
  }

  private free(name: LockName): void { this.store.holdsLock(this.run.id, name, false); this.locks[name].free(); }

  /** Runs a command that must not be cut in the middle: in a group of its own, on the record, so a kill here does not reach it. */
  private async whole(what: string, command: readonly string[], log: string): Promise<{ code: number; output: string }> {
    writeFileSync(log, "", { mode: 0o600 });
    const child = spawnNoted(command, { cwd: this.c.main, log, noted: (pid) => this.store.child(this.run.id, pid, what) });
    const code = await new Promise<number>((done) => { child.on("error", () => done(127)); child.on("exit", (c) => done(c ?? 1)); });
    this.store.child(this.run.id, null, null);
    return { code, output: readFileSync(log, "utf8").trim() };
  }

  private log(name: string): string {
    const dir = join(this.c.state, "logs");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return join(dir, `${this.run.id}-${name}.log`);
  }

  // --- landing

  private surface(): void {
    const { shas, writes } = this.request;
    if (!writes.length) return;
    this.step("surface check");
    for (const sha of shas) {
      const files = changedFiles(`${this.git(["diff", "--name-status", "-z", "-M", `${sha}^..${sha}`, "--"]).out}`);
      const stray = strayFiles(files, writes);
      if (stray.length) throw new Stop(`${short(sha)} changes files outside ${writes.join(", ")}: ${stray.map((f) => f.path).join(", ")}`);
    }
    this.say(`every changed file is inside ${writes.join(", ")}`);
  }

  private async land(): Promise<string> {
    this.surface();
    for (let round = 1; ; round++) {
      const onto = tipOf(this.git, this.c.branch);
      this.step(`replay onto ${short(onto)}`);
      const r = replay(this.git, onto, this.request.shas, { alone: this.request.alone, landedAs: (o) => this.store.landedAs(o) });
      for (const a of r.already) {
        if (a.commit) this.say(`${short(a.original)} is on ${this.c.branch} already${a.commit === a.original ? "" : ` as ${short(a.commit)}`}`);
        else this.notes.push(`${short(a.original)} was left out: ${this.c.branch} has had the same patch. If that was reverted since, land it as a new commit.`);
      }
      if (!r.added.length) {
        if (!this.store.goPast(this.run.id)) throw new Stopped();
        this.recall(onto);
        return onto;
      }
      for (const a of r.added) this.say(`${short(a.original)} -> ${short(a.commit)}${a.original === a.commit ? " (as it is)" : ""} ${subject(this.git, a.commit).slice(0, 90)}`);
      for (const line of r.rangeDiff) this.say(`range-diff ${line}`);
      this.git(["update-ref", "refs/land/candidate", r.tip]);
      const early = checkoutProblem(this.git, this.c.branch);
      if (early) throw new Stop(early);
      const flaky = await this.check(r.tip);
      if (await this.forward(onto, r, flaky)) return r.tip;
      if (round === 3) throw new Stop(`${this.c.branch} moved three times while the checks ran. Run it again.`);
      this.say(`${this.c.branch} moved meanwhile: replaying onto the new tip, and checking again`);
    }
  }

  /** A landing done by an earlier run that was cut off: what it had to say of its tests is said here too. */
  private recall(tip: string): void {
    const kept = this.store.passed(tip, "test")?.flaky;
    if (kept) this.sayFlaky(tip, kept);
  }

  private sayFlaky(tip: string, f: FlakyPass): void {
    this.notes.push(`FLAKY: ${f.tests.join("; ")} FAILED in the full run and passed when ${f.file} was rerun alone.`);
    // The landing before this one, on the branch: a recorded one whose fast-forward never happened does not count.
    const before = this.store.landingsBefore(tip).find((l) => contains(this.git, tipOf(this.git, this.c.branch), l.tip));
    if (before?.flaky === f.file) this.notes.push(`FLAKY AGAIN: ${f.file} needed it in the landing before this one too (${short(before.tip)}). It should be repaired.`);
  }

  private async check(sha: string): Promise<FlakyPass | null> {
    if (this.copy) { removeCopy(this.copy); this.copy = null; }
    this.step(`clean copy of ${short(sha)}`);
    const dir = this.copy = cleanCopy(this.git, this.c.main, sha, (d) => this.store.copy(this.run.id, d));
    const differ = packagesThatDiffer(dir, this.c.main);
    if (differ.length) throw new Stop(`the installed packages are not the ones this commit's package-lock names (${differ.slice(0, 5).join("; ")}${differ.length > 5 ? `; and ${differ.length - 5} more` : ""}). Install them in the main checkout first.`);

    const quick = (["typecheck", "build"] as const).filter((name) => {
      if (!this.store.passed(sha, name)) return true;
      this.say(`${name}: passed for ${short(sha)} already`);
      return false;
    });
    if (quick.length) {
      this.step(quick.join(" and "));
      const failed = (await Promise.all(quick.map(async (name) => {
        const log = this.log(name);
        const { code, output } = await runTo(log, this.c[name], dir);
        if (code === 0) { this.store.pass(sha, name, "exit 0"); this.say(`${name}: passed`); return null; }
        return `${name} failed (exit ${code}; ${log}):\n${output.trim().split("\n").slice(-15).join("\n")}`;
      }))).filter((x) => x !== null);
      if (failed.length) throw new Stop(failed.join("\n"));
    }
    return this.test(sha, dir);
  }

  private async test(sha: string, dir: string): Promise<FlakyPass | null> {
    const done = this.store.passed(sha, "test");
    if (done) { this.say(`npm test: passed for ${short(sha)} already (${done.detail})`); if (done.flaky) this.sayFlaky(sha, done.flaky); return done.flaky; }
    const { flaky } = this.request;
    const earlier = this.store.failures(sha);
    let failure = earlier.at(-1);
    // A failed full run on record is not repeated when only its flaky file is asked for.
    if (!flaky || !failure || failure.alone) {
      this.step("npm test, in the one-suite queue");
      const log = this.log("test");
      this.say(`its output: ${log}`);
      const { code, output } = await runTo(log, this.c.test, dir, { start: "npm test:", line: (l) => this.say(l) });
      const suite = readSuite(output);
      if (code === 0 && suite && suite.fail === 0 && suite.pass > 0) {
        this.store.pass(sha, "test", `${suite.pass} pass, 0 fail`);
        this.say(`npm test: ${suite.pass} pass, 0 fail`);
        if (earlier.length) this.notes.push(`npm test passed, but failed ${earlier.length === 1 ? "once" : `${earlier.length} times`} before on this same commit: ${earlier.flatMap((f) => f.tests).join("; ")}`);
        return null;
      }
      if (!suite || code >= 128) throw new Stop(`npm test did not finish (exit ${code}; ${log}):\n${output.trim().split("\n").slice(-15).join("\n")}`);
      if (!suite.fail) throw new Stop(`npm test ended with exit ${code} and ${suite.pass} passed, 0 failed (${log})`);
      failure = { tests: suite.tests, files: suite.files, exact: suite.exact, alone: null };
      this.store.fail(sha, failure);
      this.say(`npm test: ${suite.pass} pass, ${suite.fail} FAIL: ${suite.tests.join("; ")}`);
      const names = `npm test: ${suite.fail} failed (${log}): ${suite.tests.join("; ") || "their names could not be read"}`;
      if (!flaky) throw new Stop(`${names}.${suite.exact && suite.files.length === 1 ? ` If it is a known flaky test: the same command with --flaky ${suite.files[0]}` : ""}`);
    }
    if (!failure.exact || failure.files.length !== 1 || failure.files[0] !== flaky) throw new Stop(`--flaky ${flaky} covers only that file, and npm test failed in ${failure.tests.join("; ") || "tests whose names could not be read"}`);
    this.step(`rerunning ${flaky} alone`);
    const log = this.log("flaky");
    const { code, output } = await runTo(log, this.c.testAlone(flaky), dir);
    const suite = readSuite(output);
    if (code !== 0 || !suite || suite.fail || !suite.pass) { this.store.failedAlone(sha); throw new Stop(`${flaky} failed alone too (${log}): it is not only flaky`); }
    const pass: FlakyPass = { file: flaky, tests: failure.tests };
    this.store.pass(sha, "test", `${flaky} failed in the full run and passed alone`, pass);
    this.sayFlaky(sha, pass);
    return pass;
  }

  /** The fast-forward, by full SHA; false when the branch moved since the replay. */
  private async forward(onto: string, r: Replay, flaky: FlakyPass | null): Promise<boolean> {
    await this.take("checkout");
    try { return await this.merge(onto, r, flaky); } finally { this.free("checkout"); }
  }

  /** With the main checkout's lock held, so no office is being built from the files that change. */
  private async merge(onto: string, r: Replay, flaky: FlakyPass | null): Promise<boolean> {
    this.step(`fast-forward to ${short(r.tip)}`);
    // launchd starts a crashed office by itself on whatever code is there, so the backup comes before the code does.
    const kept = await backupIfMigrating(this.c.database, this.copy!, join(this.c.state, "backups"));
    if (kept) this.say(`it brings a database migration; backup checked: ${kept}`);
    const problem = checkoutProblem(this.git, this.c.branch);
    if (problem) throw new Stop(problem);
    if (tipOf(this.git, this.c.branch) !== onto) return false;
    if (!this.store.goPast(this.run.id)) throw new Stopped();
    this.store.landing(r.tip, r.added, flaky?.file ?? null);
    const { code, output } = await this.whole("fast-forward", ["git", "merge", "-q", "--ff-only", r.tip], this.log("merge"));
    const now = tipOf(this.git, this.c.branch);
    if (now === r.tip) { this.git(["update-ref", "-d", "refs/land/candidate"]); this.say(`landed: ${this.c.branch} is ${r.tip}`); return true; }
    this.store.backBefore(this.run.id);
    if (now !== onto) return false;
    throw new Stop(`git would not fast-forward (exit ${code}): ${output.slice(0, 600)}`);
  }

  // --- pushing

  private push(sha: string): string {
    this.step(`push ${short(sha)} to ${this.c.remote} ${this.c.remoteBranch}`);
    const refused = pushProblem(this.c);
    if (refused) throw new Stop(refused);
    const ref = `refs/heads/${this.c.remoteBranch}`;
    const at = (name: string) => this.git(["ls-remote", this.c.remote, name], { timeout: 60_000 }).out.split(/\s/)[0] ?? "";
    const there = () => at(ref);
    const has = (remote: string) => remote === sha || (!!remote && this.git(["cat-file", "-e", `${remote}^{commit}`], { ok: [0, 1, 128] }).code === 0 && contains(this.git, remote, sha));
    const before = there();
    if (has(before)) return `${this.c.remote} ${this.c.remoteBranch} has ${short(sha)} already`;
    if (!before) {
      // The branch starts where the released one is, so a release can tell what is new: what is pushed must stand on that commit.
      const start = at(`refs/heads/${this.c.startBranch}`);
      const known = !!start && this.git(["cat-file", "-e", `${start}^{commit}`], { ok: [0, 1, 128] }).code === 0;
      if (!known || !contains(this.git, sha, start)) throw new Stop(`${this.c.remote} has no ${this.c.remoteBranch} yet, and it cannot be started from ${this.c.startBranch}: ${start ? `${this.c.remote} ${this.c.startBranch} is at ${short(start)}, which ${short(sha)} does not stand on` : `${this.c.remote} has no ${this.c.startBranch} either`}`);
      this.say(`${this.c.remote} has no ${this.c.remoteBranch} yet: it is made from ${this.c.startBranch} (${short(start)})`);
    }
    this.git(["push", "-q", this.c.remote, `${sha}:${ref}`], { timeout: 180_000 });
    const now = there();
    if (!has(now)) throw new Stop(`the push reported no error, but ${this.c.remote} ${this.c.remoteBranch} is at ${short(now) || "nothing"}`);
    this.say(`pushed: ${this.c.remote} ${this.c.remoteBranch} has ${short(sha)}`);
    return `${this.c.remote} ${this.c.remoteBranch} has ${short(sha)}`;
  }

  // --- going live

  private look(): Promise<Live> {
    return liveness(this.git, { main: this.c.main, branch: this.c.branch, tip: tipOf(this.git, this.c.branch), office: this.c.office, answers: this.c.answers });
  }

  /** Waits for quiet without a lock, then takes the main checkout's for the restart alone. Two that wait become one: the second finds it live. */
  private async goLive(): Promise<{ ok: boolean; why: string }> {
    const { times } = this.c;
    const from = Date.now(); let said = ""; let downSince: number | null = null;
    this.step("restart: is it needed?");
    for (;;) {
      const live = await this.look();
      if (live.live) return { ok: true, why: live.why };
      if (live.why !== said) { this.say(`needed: ${live.why}`); said = live.why; }
      // A moment without an office may be someone else's restart.
      if (live.down) {
        if (downSince === null) { downSince = Date.now(); await sleep(times.down); continue; }
        await this.take("checkout");
        try { return await this.restart(); } finally { this.free("checkout"); }
      }
      downSince = null;
      const quiet = quietNow(this.c.database, times.quiet);
      if (!quiet.quiet) {
        if (!quiet.tell) return { ok: false, why: `cannot tell whether it is quiet (${quiet.why}), so the office was not restarted; ${live.why}` };
        if (Date.now() - from > times.quietLimit) return { ok: false, why: `not quiet in ${minutes(times.quietLimit)} (${quiet.why}), so the office was not restarted; ${live.why}` };
        this.store.step(this.run.id, `waiting for a quiet moment to restart (${quiet.why})`);
        if (Date.now() - from < times.look) this.say(`waiting for a quiet moment, at most ${minutes(times.quietLimit)}: ${quiet.why}`);
        await sleep(times.look);
        continue;
      }
      // Having waited for the lock, everything is looked at again.
      if (await this.take("checkout")) { this.free("checkout"); continue; }
      try { return await this.restart(); } finally { this.free("checkout"); }
    }
  }

  /** With the main checkout's lock held. */
  private async restart(): Promise<{ ok: boolean; why: string }> {
    const before = await this.look();
    if (before.live) return { ok: true, why: before.why };
    const problem = checkoutProblem(this.git, this.c.branch);
    if (problem) return { ok: false, why: `${problem}, so the office was not restarted` };
    if (!this.store.goPast(this.run.id)) throw new Stopped();
    const kept = await backupIfMigrating(this.c.database, this.c.main, join(this.c.state, "backups"));
    if (kept) this.say(`database backup checked: ${kept}`);
    this.step("restart, with a build");
    const log = this.log("restart");
    const { code, output } = await this.whole("office restart", this.c.restart, log);
    const after = await this.look();
    if (code === 0 && after.live) { this.say(output.split("\n").at(-1) ?? ""); return { ok: true, why: after.why }; }
    return { ok: false, why: `${after.down ? "THE OFFICE IS DOWN after the restart" : "the restart did not bring it live"} (exit ${code}, ${log}): ${output.slice(-600) || "no output"}; ${after.why}` };
  }
}

/** Ends a run's whole process group: its worker verified first, then whatever is left of the group. */
export async function endGroup(run: Run, graceMs = 15_000): Promise<boolean> {
  if (run.pid === null || !alive(run.pid, run.pid_start)) return true;
  const signal = (s: NodeJS.Signals) => { try { process.kill(-run.pid!, s); } catch { /* gone */ } };
  const gone = async (ms: number) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (!groupAlive(run.pid!)) return true; return !groupAlive(run.pid!); };
  signal("SIGTERM");
  if (await gone(graceMs)) return true;
  signal("SIGKILL");
  return gone(5000);
}
