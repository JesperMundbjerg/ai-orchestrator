// `npm run land` on scratch repositories with a stand-in office (land-stand-in.ts): never this repository, never the office.
import "./patient.ts";
import { describe, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { packagesThatDiffer, readSuite } from "../scripts/lib/land/checks.ts";
import { backupIfMigrating, builtFrom, quietNow } from "../scripts/lib/land/live.ts";
import { checkoutAt, recordBuild } from "../scripts/restart-office.ts";

const STAND_IN = fileURLToPath(new URL("land-stand-in.ts", import.meta.url));
const GOOD = "ℹ tests 5\nℹ pass 5\nℹ fail 0\nℹ cancelled 0\n";
const bad = (...tests: [file: string, name: string][]) => `ℹ tests 5\nℹ pass ${5 - tests.length}\nℹ fail ${tests.length}\nℹ cancelled 0\n\n✖ failing tests:\n${tests.map(([f, n]) => `\ntest at ${f}:3:1\n✖ ${n} (1.5ms)\n  Error: x\n`).join("")}`;
/** Each tool notes that it ran, waits while `hold-NAME` stands, and answers what NAME.out says. It ends with the test process, as the stand-in does. */
const TOOL = (dir: string, name: string) => `import { appendFileSync, existsSync, readFileSync } from "node:fs";
setInterval(() => { try { process.kill(Number(process.env.LAND_TEST_PID), 0); } catch { process.exit(1); } }, 500).unref();
appendFileSync(${JSON.stringify(join(dir, "calls"))}, ${JSON.stringify(name)} + "\\n");
while (existsSync(${JSON.stringify(join(dir, `hold-${name}`))})) await new Promise((r) => setTimeout(r, 30));
const out = ${JSON.stringify(join(dir, `${name}.out`))};
const text = existsSync(out) ? readFileSync(out, "utf8") : ${JSON.stringify(GOOD)};
console.log(text);
process.exitCode = /fail [1-9]|BROKEN/.test(text) ? 1 : 0;
`;
const RESTART = (dir: string) => `${TOOL(dir, "restart")}
import { execFileSync } from "node:child_process"; import { mkdirSync, writeFileSync } from "node:fs";
if (!process.exitCode) {
  // A real restart builds first, so the new office starts in a later second than the fast-forward it runs (tipAt).
  await new Promise((r) => setTimeout(r, 1001 - Date.now() % 1000));
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  mkdirSync("dist", { recursive: true }); writeFileSync("dist/built-from.json", JSON.stringify({ sha, clean: true }));
  writeFileSync(${JSON.stringify(join(dir, "office.json"))}, JSON.stringify({ pid: 1, start: Date.now() }));
}
`;

/** Stands in for caffeinate, which no test starts: notes its pid and whom it waits for, and ends when that process does. */
const AWAKE = (dir: string) => `import { appendFileSync } from "node:fs";
const gone = (pid) => { try { process.kill(Number(pid), 0); return false; } catch { return true; } };
setInterval(() => { if (gone(process.argv[2]) || gone(process.env.LAND_TEST_PID)) process.exit(0); }, 30);
appendFileSync(${JSON.stringify(join(dir, "awake"))}, process.pid + " " + process.argv[2] + "\\n");
`;

interface Said { code: number | null; out: string }

class Scratch {
  readonly dir = realpathSync(mkdtempSync(join(tmpdir(), "land-test-")));
  readonly main = join(this.dir, "main");
  readonly lead = join(this.dir, "lead");
  readonly children: ChildProcess[] = [];
  /** The test process, whose end ends everything a landing here started. */
  owner = process.pid;
  /** The branch it pushes to, when not dev. */
  to: string | null = null;

  constructor(t: TestContext) {
    mkdirSync(this.main);
    this.git(this.dir, "init", "-q", "--bare", "remote.git");
    this.git(this.main, "init", "-q", "-b", "review-inbox");
    this.git(this.main, "config", "user.name", "Test"); this.git(this.main, "config", "user.email", "test@example.invalid");
    this.git(this.main, "remote", "add", "origin", join(this.dir, "remote.git"));
    this.commit(this.main, "base", { ".gitignore": "dist/\n", "src/a.ts": "a\n", "docs/x.md": "x\n" });
    this.git(this.main, "push", "-q", "origin", "review-inbox:main");
    this.git(this.main, "worktree", "add", "-q", "-b", "lead", this.lead);
    for (const name of ["typecheck", "build", "test", "alone"]) this.put(`${name}.mjs`, TOOL(this.dir, name));
    this.put("restart.mjs", RESTART(this.dir)); this.put("awake.mjs", AWAKE(this.dir));
    const db = new DatabaseSync(join(this.dir, "inbox.sqlite"));
    db.exec(`CREATE TABLE pipeline_runs (snapshot TEXT); CREATE TABLE pipeline_land_reports (at TEXT);
      CREATE TABLE capture_lease_holders (resource TEXT, agent_name TEXT, expires_at TEXT);`);
    db.close();
    t.after(async () => {
      // A worker is a group of its own: stopped through the command, then by its recorded pid.
      for (const name of readdirSync(this.dir).filter((f) => f.startsWith("hold-"))) rmSync(join(this.dir, name));
      for (const r of this.runs()) if (r.pid && r.ended_at === null) try { process.kill(-r.pid, "SIGKILL"); } catch { /* gone */ }
      for (const c of this.children) c.kill("SIGKILL");
      await sleep(100);
      rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
  }

  put(name: string, text = ""): void { writeFileSync(join(this.dir, name), text); }
  drop(name: string): void { rmSync(join(this.dir, name), { force: true }); }
  git(cwd: string, ...args: string[]): string { return this.gitWith({}, cwd, ...args); }
  gitWith(env: Record<string, string>, cwd: string, ...args: string[]): string {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env } });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  }
  /** Committed long ago by the reflog too (it takes the committer's date), so an office started now runs it for certain. */
  commit(cwd: string, message: string, files: Record<string, string>): string {
    for (const [name, text] of Object.entries(files)) { mkdirSync(join(cwd, name, ".."), { recursive: true }); writeFileSync(join(cwd, name), text); }
    this.git(cwd, "add", "-A");
    this.gitWith({ GIT_COMMITTER_DATE: "2026-01-02T03:04:05+0100" }, cwd, "-c", "user.name=Author", "commit", "-q", "--date=2026-01-02T03:04:05+0100", "-m", message);
    return this.git(cwd, "rev-parse", "HEAD");
  }
  tip(): string { return this.git(this.main, "rev-parse", "review-inbox"); }
  /** Where a branch of the remote is; empty without one. */
  remote(branch = "dev"): string { return spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: join(this.dir, "remote.git"), encoding: "utf8" }).stdout.trim(); }
  calls(): string[] { return existsSync(join(this.dir, "calls")) ? readFileSync(join(this.dir, "calls"), "utf8").trim().split("\n") : []; }
  /** What has kept the Mac awake here: its pid, the process it waits for, and whether it still does. */
  awake(): { pid: number; waitsFor: number; on: boolean }[] {
    const lines = existsSync(join(this.dir, "awake")) ? readFileSync(join(this.dir, "awake"), "utf8").trim().split("\n") : [];
    return lines.map((l) => l.split(" ").map(Number)).map(([pid, waitsFor]) => {
      let on = true;
      try { process.kill(pid!, 0); } catch { on = false; }
      return { pid: pid!, waitsFor: waitsFor!, on };
    });
  }
  count(name: string): number { return this.calls().filter((c) => c.startsWith(name)).length; }
  /** The office as started now, on what is checked out, with its pages built from it. */
  goLive(): void {
    mkdirSync(join(this.main, "dist"), { recursive: true });
    writeFileSync(join(this.main, "dist/built-from.json"), JSON.stringify({ sha: this.tip(), clean: true }));
    this.put("office.json", JSON.stringify({ pid: 1, start: Date.now() }));
  }
  sql(statement: string): void { const db = new DatabaseSync(join(this.dir, "inbox.sqlite")); db.exec(statement); db.close(); }
  runs(): { id: string; pid: number | null; ended_at: number | null; step: string; past: number; child_pid: number | null; copy: string | null }[] {
    const file = join(this.main, ".git/land/land.sqlite");
    if (!existsSync(file)) return [];
    const db = new DatabaseSync(file, { readOnly: true });
    try { return db.prepare("SELECT * FROM runs ORDER BY started_at").all() as never; } finally { db.close(); }
  }
  start(cwd: string, ...typed: string[]): { child: ChildProcess; said: Promise<Said>; out: () => string } {
    const env: NodeJS.ProcessEnv = { ...process.env, LAND_TEST_PID: String(this.owner), ...(this.to ? { LAND_TEST_TO: this.to } : {}) }; delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ["--no-warnings", STAND_IN, this.dir, ...typed], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    this.children.push(child);
    let out = "";
    child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; });
    return { child, out: () => out, said: new Promise((done) => child.on("close", (code) => done({ code, out }))) };
  }
  land(...typed: string[]): Promise<Said> { return this.start(this.lead, ...typed).said; }
  async until(what: string, ok: () => boolean): Promise<void> {
    for (const end = Date.now() + 60_000; Date.now() < end; await sleep(30)) if (ok()) return;
    assert.fail(`never: ${what}\n${this.calls().join("\n")}\n${JSON.stringify(this.runs(), null, 1)}`);
  }
}

describe("npm run land", { concurrency: 4 }, () => {
  test("lands, pushes and restarts, says each apart, and a second run does nothing again", async (t) => {
    const s = new Scratch(t); s.goLive();
    // The branch moved on since the lead's worktree was made, so both commits are replayed.
    s.commit(s.main, "other", { "docs/y.md": "y\n" });
    const one = s.commit(s.lead, "one\n\nwith a body", { "src/b.ts": "b\n" });
    const two = s.commit(s.lead, "two", { "src/c.ts": "c\n" });
    const first = await s.land(one, two);
    assert.equal(first.code, 0, first.out);
    const tip = s.tip();
    assert.match(first.out, new RegExp(`landed: yes, .*${tip}`));
    assert.match(first.out, /pushed: yes/); assert.match(first.out, /live: yes/);
    assert.equal(s.remote(), tip);
    assert.equal(s.git(s.main, "log", "-2", "--format=%an|%ad|%B", "--date=iso-strict", "review-inbox"), s.git(s.lead, "log", "-2", "--format=%an|%ad|%B", "--date=iso-strict", "lead"));
    assert.equal(s.git(s.lead, "rev-parse", "lead"), two, "the member's branch stays where it is");
    assert.equal(s.git(s.main, "status", "--porcelain"), "");
    const again = await s.land(one, two);
    assert.equal(again.code, 0, again.out);
    assert.equal(s.tip(), tip);
    for (const name of ["typecheck", "build", "test", "restart"]) assert.equal(s.count(name), 1, name);
    assert.ok(s.runs().every((r) => r.copy === null || !existsSync(r.copy)));
  });

  test("the first landing makes dev from main; main itself never moves, and is refused as a target", async (t) => {
    const s = new Scratch(t); s.goLive();
    const main = s.remote("main");
    assert.equal(s.remote(), "");
    const first = await s.land(s.commit(s.lead, "one", { "docs/one.md": "1\n" }));
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /has no dev yet: it is made from main/); assert.match(first.out, /pushed: yes, origin dev has/);
    assert.equal(s.remote(), s.tip());
    const second = await s.land(s.commit(s.lead, "two", { "docs/two.md": "2\n" }));
    assert.equal(second.code, 0, second.out);
    assert.doesNotMatch(second.out, /no dev yet/);
    assert.equal(s.remote(), s.tip()); assert.equal(s.remote("main"), main);
    // The office reads origin/dev as this clone last saw it: the push has moved that too.
    assert.equal(s.git(s.main, "rev-parse", "refs/remotes/origin/dev"), s.tip());

    s.to = "main";
    const three = s.commit(s.lead, "three", { "docs/three.md": "3\n" });
    const before = s.tip();
    const refused = await s.land(three);
    assert.equal(refused.code, 2, refused.out); assert.match(refused.out, /never pushes to main/);
    assert.equal(s.tip(), before); assert.equal(s.remote("main"), main);
  });

  test("dev is not made, nor anything forced, when main or dev has a commit that landed work does not stand on", async (t) => {
    const s = new Scratch(t); s.goLive();
    const other = join(s.dir, "other");
    s.git(s.dir, "clone", "-q", "-b", "main", join(s.dir, "remote.git"), other);
    s.git(other, "config", "user.email", "test@example.invalid"); s.git(other, "config", "user.name", "Test");
    const ahead = s.commit(other, "only on main", { "docs/m.md": "m\n" });
    s.git(other, "push", "-q", "origin", "main");
    const r = await s.land(s.commit(s.lead, "one", { "docs/one.md": "1\n" }));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /landed: yes/); assert.match(r.out, /pushed: NO, origin has no dev yet, and it cannot be started from main: origin main is at/);
    assert.equal(s.remote(), ""); assert.equal(s.remote("main"), ahead);

    s.git(other, "push", "-q", "origin", "main:dev");
    const again = await s.land("push");
    assert.equal(again.code, 1, again.out); assert.match(again.out, /pushed: NO/);
    assert.equal(s.remote(), ahead, "a dev that went elsewhere is not forced");
  });

  test("a change the office does not run is landed and pushed without a restart", async (t) => {
    const s = new Scratch(t); s.goLive();
    const r = await s.land(s.commit(s.lead, "docs", { "docs/z.md": "z\n" }));
    assert.equal(r.code, 0, r.out);
    assert.equal(s.remote(), s.tip()); assert.equal(s.count("restart"), 0);
  });

  test("a conflict, an unnamed commit below, a merge, an empty change and a stray file each stop it with nothing changed", async (t) => {
    const s = new Scratch(t); s.goLive();
    const below = s.commit(s.lead, "below", { "src/below.ts": "b\n" });
    const top = s.commit(s.lead, "top", { "src/top.ts": "t\n" });
    const clash = s.commit(s.lead, "clash", { "src/a.ts": "lead\n" });
    s.git(s.lead, "checkout", "-q", "-b", "side", below);
    const side = s.commit(s.lead, "side", { "src/side.ts": "s\n" });
    s.git(s.lead, "merge", "-q", "--no-ff", "-m", "merged", top);
    const merge = s.git(s.lead, "rev-parse", "HEAD");
    s.git(s.lead, "checkout", "-q", "-b", "same", below);
    const same = s.commit(s.lead, "same", { "docs/same.md": "s\n" });
    s.commit(s.main, "main's own", { "src/a.ts": "main\n", "docs/same.md": "s\n" });
    const before = s.tip();
    for (const [typed, why] of [
      [[clash, "--alone"], /conflicts with .* in src\/a\.ts/],
      [[top], /not landed and not named: .*below/],
      [[merge], /merge commit/],
      [[same, "--alone"], /changes nothing on top of/],
      [[side, "--alone", "--writes", "docs/**"], /outside docs\/\*\*: src\/side\.ts/],
      [["lead"], /no commit SHA/],
    ] as const) {
      const r = await s.land(...typed);
      assert.equal(r.code, 1, r.out); assert.match(r.out, why);
      assert.equal(s.tip(), before); assert.equal(s.remote() === before, false);
    }
    assert.equal(s.count("test"), 0);
  });

  test("only part of a branch lands with --alone", async (t) => {
    const s = new Scratch(t); s.goLive();
    s.commit(s.lead, "not yet", { "docs/later.md": "l\n" });
    const r = await s.land(s.commit(s.lead, "now", { "docs/now.md": "n\n" }), "--alone", "--writes", "docs/**");
    assert.equal(r.code, 0, r.out);
    assert.ok(existsSync(join(s.main, "docs/now.md"))); assert.ok(!existsSync(join(s.main, "docs/later.md")));
  });

  test("failing checks and a main checkout with changes stop it; passed checks are not run again", async (t) => {
    const s = new Scratch(t); s.goLive(); const before = s.tip();
    const sha = s.commit(s.lead, "one", { "docs/b.md": "b\n" });
    s.put("build.out", "BROKEN");
    const build = await s.land(sha);
    assert.equal(build.code, 1); assert.match(build.out, /build failed/); assert.equal(s.count("test"), 0);
    s.drop("build.out"); s.put("test.out", bad(["test/x.test.ts", "x breaks"]));
    const failed = await s.land(sha);
    assert.equal(failed.code, 1); assert.match(failed.out, /1 failed .*x breaks \(test\/x\.test\.ts\)/); assert.equal(s.tip(), before);
    s.drop("test.out"); s.put("main/new.txt", "somebody's work");
    const dirty = await s.land(sha);
    assert.equal(dirty.code, 1); assert.match(dirty.out, /not committed: new\.txt/); assert.equal(s.tip(), before);
    rmSync(join(s.main, "new.txt"));
    const good = await s.land(sha);
    assert.equal(good.code, 0, good.out);
    assert.match(good.out, /failed once before on this same commit: x breaks/);
    assert.equal(s.count("typecheck"), 1); assert.equal(s.count("build"), 2); assert.equal(s.count("test"), 2);
  });

  test("--flaky covers its one file only, once, and the result says what failed first, and that it is the second landing in a row", async (t) => {
    const s = new Scratch(t); s.goLive();
    const one = s.commit(s.lead, "one", { "docs/1.md": "1\n" });
    s.put("test.out", bad(["test/x.test.ts", "x breaks"], ["test/y.test.ts", "y breaks"]));
    const two = await s.land(one, "--flaky", "test/x.test.ts");
    assert.equal(two.code, 1); assert.match(two.out, /covers only that file/); assert.equal(s.count("alone"), 0);
    // A commit of its own, so its own full run.
    s.git(s.lead, "commit", "-q", "--amend", "-m", "one again"); const again = s.git(s.lead, "rev-parse", "HEAD");
    s.put("test.out", bad(["test/x.test.ts", "x breaks"]));
    assert.match((await s.land(again)).out, /--flaky test\/x\.test\.ts/);
    const tests = s.count("test");
    const ok = await s.land(again, "--flaky", "test/x.test.ts");
    assert.equal(ok.code, 0, ok.out);
    assert.equal(s.count("test"), tests, "the full run is not repeated"); assert.equal(s.count("alone"), 1);
    assert.match(ok.out, /FLAKY: x breaks \(test\/x\.test\.ts\) FAILED in the full run and passed when test\/x\.test\.ts was rerun alone/);
    assert.doesNotMatch(ok.out, /FLAKY AGAIN/);
    const next = await s.land(s.commit(s.lead, "two", { "docs/2.md": "2\n" }), "--alone", "--flaky", "test/x.test.ts");
    assert.equal(next.code, 0, next.out); assert.match(next.out, /FLAKY AGAIN: test\/x\.test\.ts/);
    s.put("alone.out", bad(["test/x.test.ts", "x breaks"]));
    const real = await s.land(s.commit(s.lead, "three", { "docs/3.md": "3\n" }), "--alone", "--flaky", "test/x.test.ts");
    assert.equal(real.code, 1); assert.match(real.out, /failed alone too/);
  });

  test("the branch moved while the checks ran: replayed and checked again on the new tip", async (t) => {
    const s = new Scratch(t); s.goLive(); s.put("hold-test");
    const run = s.start(s.lead, s.commit(s.lead, "one", { "docs/b.md": "b\n" }));
    await s.until("tests run", () => s.count("test") === 1);
    s.commit(s.main, "by hand", { "docs/hand.md": "h\n" });
    s.drop("hold-test");
    const r = await run.said;
    assert.equal(r.code, 0, r.out); assert.equal(s.count("test"), 2);
    assert.equal(s.git(s.main, "log", "-2", "--format=%s"), "one\nby hand");
  });

  test("the command killed: the landing goes on, and the same command joins it", async (t) => {
    const s = new Scratch(t); s.goLive(); s.put("hold-test");
    const sha = s.commit(s.lead, "one", { "docs/b.md": "b\n" });
    const cut = s.start(s.lead, sha);
    await s.until("tests run", () => s.count("test") === 1);
    cut.child.kill("SIGKILL"); await cut.said;
    const joined = s.start(s.lead, sha);
    await s.until("joined", () => joined.out().includes("joining it"));
    s.drop("hold-test");
    const r = await joined.said;
    assert.equal(r.code, 0, r.out); assert.equal(s.runs().length, 1); assert.equal(s.count("test"), 1);
    assert.match((await s.land()).out, /Last from this checkout[\s\S]*landed: yes/);
  });

  test("the worker killed outright keeps no lock, and the next run goes on with what had passed", async (t) => {
    const s = new Scratch(t); s.goLive(); s.put("hold-test");
    const sha = s.commit(s.lead, "one", { "docs/b.md": "b\n" });
    const cut = s.start(s.lead, sha);
    await s.until("tests run", () => s.count("test") === 1);
    const copy = s.runs()[0]!.copy!;
    process.kill(-s.runs()[0]!.pid!, "SIGKILL");
    const said = await cut.said;
    assert.equal(said.code, 1); assert.match(said.out, /CUT OFF at step "npm test/);
    s.drop("hold-test");
    const r = await s.land(sha);
    assert.equal(r.code, 0, r.out); assert.equal(s.count("typecheck"), 1); assert.equal(s.count("test"), 2);
    assert.ok(!existsSync(copy), "its copy is cleaned up");
  });

  test("a test process killed in the middle leaves no worker and no tool behind", async (t) => {
    const s = new Scratch(t); s.goLive(); s.put("hold-test");
    const sha = s.commit(s.lead, "one", { "docs/b.md": "b\n" });
    const owner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    s.children.push(owner); s.owner = owner.pid!;
    const cut = s.start(s.lead, sha);
    await s.until("its tests run", () => s.count("test") === 1);
    const { pid } = s.runs()[0]!;
    process.kill(-pid!, 0);
    owner.kill("SIGKILL");
    // The worker is a group of its own, and its tools are in it.
    await s.until("the whole group is gone", () => { try { process.kill(-pid!, 0); return false; } catch { return true; } });
    await cut.said;
    assert.ok(existsSync(join(s.dir, "hold-test")), "nobody let it go on");
  });

  test("killed during the restart: the next run waits for that restart, and does not do another", async (t) => {
    const s = new Scratch(t); s.goLive(); s.put("hold-restart");
    const sha = s.commit(s.lead, "one", { "src/b.ts": "b\n" });
    const cut = s.start(s.lead, sha);
    await s.until("restart runs", () => s.count("restart") === 1);
    process.kill(-s.runs()[0]!.pid!, "SIGKILL"); await cut.said;
    const next = s.start(s.lead, "restart");
    await s.until("waits for it", () => next.out().includes("office restart of a landing that was cut off"));
    s.drop("hold-restart");
    const r = await next.said;
    assert.equal(r.code, 0, r.out); assert.equal(s.count("restart"), 1); assert.match(r.out, /live: yes/);
  });

  test("a restart goes ahead while another landing tests, and that landing lands after it", async (t) => {
    const s = new Scratch(t); s.goLive(); s.put("hold-test");
    const other = join(s.dir, "other"); s.git(s.main, "worktree", "add", "-q", "-b", "other", other);
    const landing = s.start(other, s.commit(other, "slow", { "docs/slow.md": "s\n" }));
    await s.until("tests run", () => s.count("test") === 1);
    s.commit(s.main, "by hand", { "src/ui/p.ts": "p\n" });
    const r = await s.land("restart");
    assert.equal(r.code, 0, r.out); assert.match(r.out, /live: yes/); assert.equal(s.count("restart"), 1);
    assert.equal(s.count("test"), 1, "the landing was still testing");
    s.drop("hold-test");
    assert.equal((await landing.said).code, 0, landing.out());
    assert.equal(s.git(s.main, "log", "-2", "--format=%s"), "slow\nby hand");
  });

  test("a fast-forward waits for a restart under way: the office is never built from files that move", async (t) => {
    const s = new Scratch(t); s.goLive(); s.put("hold-restart");
    const other = join(s.dir, "other"); s.git(s.main, "worktree", "add", "-q", "-b", "other", other);
    s.commit(s.main, "by hand", { "src/ui/p.ts": "p\n" }); const built = s.tip();
    const restart = s.start(s.lead, "restart");
    await s.until("restart runs", () => s.count("restart") === 1);
    const landing = s.start(other, s.commit(other, "next", { "docs/n.md": "n\n" }));
    await s.until("the landing waits", () => /waiting: .*\/lead holds the main checkout, at step "restart, with a build" since/.test(landing.out()));
    assert.equal(s.count("test"), 1, "its checks are done"); assert.equal(s.tip(), built);
    s.drop("hold-restart");
    const r = await restart.said;
    assert.equal(r.code, 0, r.out);
    assert.equal(JSON.parse(readFileSync(join(s.main, "dist/built-from.json"), "utf8")).sha, built);
    assert.equal((await landing.said).code, 0, landing.out());
    assert.equal(s.git(s.main, "log", "-1", "--format=%s"), "next");
  });

  test("a second lead waits, told who holds the lock, at which step and since when; past the limit it stops", async (t) => {
    const s = new Scratch(t); s.goLive(); s.put("hold-test");
    const other = join(s.dir, "other"); s.git(s.main, "worktree", "add", "-q", "-b", "other", other);
    const a = s.start(s.lead, s.commit(s.lead, "a", { "docs/a.md": "a\n" }));
    await s.until("tests run", () => s.count("test") === 1);
    const sha = s.commit(other, "b", { "docs/b.md": "b\n" });
    s.put("times.json", JSON.stringify({ lockLimit: 700 }));
    const short = await s.start(other, sha).said;
    assert.equal(short.code, 1); assert.match(short.out, /STOPPED, nothing changed: waited \d+ s for .*lead is landing/);
    s.drop("times.json");
    const b = s.start(other, sha);
    await s.until("b waits", () => /waiting: .*\/lead is landing, at step "npm test, in the one-suite queue" since \d\d:\d\d:\d\d/.test(b.out()));
    s.drop("hold-test");
    assert.equal((await a.said).code, 0); const r = await b.said;
    assert.equal(r.code, 0, r.out);
    assert.equal(s.git(s.main, "log", "-2", "--format=%s"), "b\na");
  });

  test("stop ends it before the fast-forward, and refuses after", async (t) => {
    const s = new Scratch(t); s.goLive(); const before = s.tip(); s.put("hold-test");
    const sha = s.commit(s.lead, "one", { "src/b.ts": "b\n" });
    const run = s.start(s.lead, sha);
    await s.until("tests run", () => s.count("test") === 1);
    const { pid, copy } = s.runs()[0]!;
    assert.match((await s.start(s.main, "stop").said).out, /Nothing runs from this checkout[\s\S]*Name the one/);
    const stopped = await s.land("stop");
    assert.equal(stopped.code, 0, stopped.out); assert.match((await run.said).out, /stopped as asked/);
    assert.throws(() => process.kill(-pid!, 0), "its tests ended with it"); assert.ok(!existsSync(copy!)); assert.equal(s.tip(), before);
    s.drop("hold-test"); s.put("hold-restart");
    const on = s.start(s.lead, sha);
    await s.until("restart runs", () => s.count("restart") === 1);
    const no = await s.land("stop");
    assert.equal(no.code, 1); assert.match(no.out, /past its fast-forward, at step "restart, with a build"[\s\S]*left is/);
    s.drop("hold-restart");
    assert.equal((await on.said).code, 0);
  });

  test("the Mac is kept awake for the worker from its start until it ends: landed, failed, stopped or killed outright", async (t) => {
    const ends: [name: string, end: (s: Scratch, run: { said: Promise<Said> }) => Promise<unknown>, code: number][] = [
      ["landed", async (s) => s.drop("hold-test"), 0],
      ["failed", async (s) => { s.put("test.out", bad(["test/a.test.ts", "one"])); s.drop("hold-test"); }, 1],
      ["stopped", (s) => s.land("stop"), 1],
      ["killed", async (s) => { process.kill(s.runs()[0]!.pid!, "SIGKILL"); }, 1],
    ];
    for (const [name, end, code] of ends) {
      const s = new Scratch(t); s.goLive(); s.put("hold-test");
      const run = s.start(s.lead, s.commit(s.lead, "one", { "src/b.ts": "b\n" }));
      await s.until("the tests run and the Mac is kept awake", () => s.count("test") === 1 && s.awake().length === 1);
      assert.deepEqual(s.awake().map(({ waitsFor, on }) => ({ waitsFor, on })), [{ waitsFor: s.runs()[0]!.pid!, on: true }], name);
      await end(s, run);
      const said = await run.said;
      assert.equal(said.code, code, `${name}: ${said.out}`);
      await s.until(`${name}: nothing keeps the Mac awake any more`, () => !s.awake()[0]!.on);
      assert.equal(s.awake().length, 1, name);
    }
  });

  test("a landing goes on when nothing can keep the Mac awake, and says so", async (t) => {
    const s = new Scratch(t); s.goLive(); s.put("no-awake");
    const said = await s.land(s.commit(s.lead, "one", { "src/b.ts": "b\n" }));
    assert.equal(said.code, 0, said.out); assert.match(said.out, /the Mac is not kept awake for this landing: .*ENOENT/);
  });

  test("a stopped run is told as stopped even when its worker is gone before the stop could write it down", async (t) => {
    const s = new Scratch(t); s.goLive(); const before = s.tip(); s.put("hold-test");
    const run = s.start(s.lead, s.commit(s.lead, "one", { "src/b.ts": "b\n" }));
    await s.until("tests run", () => s.count("test") === 1);
    // What `stop` does first, cut off there.
    const db = new DatabaseSync(join(s.main, ".git/land/land.sqlite"));
    try { db.exec("PRAGMA busy_timeout = 10000"); db.exec("UPDATE runs SET stopping = 1"); } finally { db.close(); }
    process.kill(-s.runs()[0]!.pid!, "SIGKILL");
    const said = await run.said;
    assert.equal(said.code, 1); assert.match(said.out, /stopped as asked at step "npm test/); assert.doesNotMatch(said.out, /CUT OFF/);
    assert.match((await s.land()).out, /stopped as asked/); assert.equal(s.tip(), before);
  });

  test("never quiet: landed and pushed, not live, and restart alone finishes it", async (t) => {
    const s = new Scratch(t); s.goLive();
    s.sql(`INSERT INTO capture_lease_holders VALUES ('land', 'Cy', '2999-01-01T00:00:00.000Z')`);
    const r = await s.land(s.commit(s.lead, "one", { "src/b.ts": "b\n" }));
    assert.equal(r.code, 1);
    assert.match(r.out, /landed: yes/); assert.match(r.out, /pushed: yes/);
    assert.match(r.out, /live: NO, not quiet .*Cy holds a land slot/); assert.match(r.out, /Later: npm run land -- restart/);
    assert.equal(s.count("restart"), 0);
    s.sql("DELETE FROM capture_lease_holders");
    const later = await s.land("restart");
    assert.equal(later.code, 0, later.out); assert.equal(s.count("restart"), 1);
  });

  test("new server code with old pages is not live, nor is a failed restart; an office that is down is started without waiting for quiet", async (t) => {
    const s = new Scratch(t); s.goLive();
    s.commit(s.main, "by hand", { "src/ui/p.ts": "p\n", "src/b.ts": "b\n" });
    // Started from outside after the merge: the server is new, dist is not.
    s.put("office.json", JSON.stringify({ pid: 1, start: Date.now() }));
    const seen = await s.land();
    assert.match(seen.out, /live: NO, its pages were built from/); assert.doesNotMatch(seen.out, /its server runs/); assert.equal(s.count("restart"), 0);
    s.put("restart.out", "BROKEN build");
    const broken = await s.land("restart");
    assert.equal(broken.code, 1); assert.match(broken.out, /live: NO, the restart did not bring it live[\s\S]*BROKEN build/);
    s.drop("restart.out"); s.drop("office.json");
    s.sql(`INSERT INTO capture_lease_holders VALUES ('land', 'Cy', '2999-01-01T00:00:00.000Z')`);
    const down = await s.land("restart");
    assert.equal(down.code, 0, down.out); assert.match(down.out, /no office is running/);
  });

  test("a migration: a failed backup stops it before the code lands; a good one is checked and kept", async (t) => {
    const s = new Scratch(t); s.goLive(); const before = s.tip();
    s.sql("PRAGMA user_version = 1");
    const sha = s.commit(s.lead, "migrates", { "src/server/schema/migrations.ts": "export const MIGRATIONS = [1, 2];\n" });
    const backups = join(s.main, ".git/land/backups");
    mkdirSync(join(s.main, ".git/land"), { recursive: true }); writeFileSync(backups, "in the way");
    const r = await s.land(sha);
    assert.equal(r.code, 1, r.out); assert.equal(s.tip(), before); assert.equal(s.count("restart"), 0);
    rmSync(backups);
    const ok = await s.land(sha);
    assert.equal(ok.code, 0, ok.out); assert.match(ok.out, /backup checked/);
    // Before the code lands and again before the restart.
    assert.equal(readdirSync(backups).filter((f) => f.endsWith(".sqlite")).length, 2);
  });
});

test("a backup that does not check out stops, and leaves nothing that looks like one", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "land-backup-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "src/server/schema"), { recursive: true });
  writeFileSync(join(dir, "src/server/schema/migrations.ts"), "export const MIGRATIONS = [1, 2, 3];\n");
  const file = join(dir, "db.sqlite"); const db = new DatabaseSync(file);
  db.exec("PRAGMA page_size = 4096; CREATE TABLE t (x TEXT); PRAGMA user_version = 2"); const add = db.prepare("INSERT INTO t VALUES (?)");
  for (let i = 0; i < 200; i++) add.run("x".repeat(500));
  db.close();
  const good = await backupIfMigrating(file, dir, join(dir, "backups"));
  assert.ok(good && existsSync(good));
  const bytes = readFileSync(file); bytes.fill(0xff, 4096 * 5, 4096 * 6); writeFileSync(file, bytes);
  await assert.rejects(backupIfMigrating(file, dir, join(dir, "backups")), /backup before the migration from schema 2 to 3 failed/);
  assert.equal(readdirSync(join(dir, "backups")).length, 1);
  const up = new DatabaseSync(file); up.exec("PRAGMA user_version = 3"); up.close();
  assert.equal(await backupIfMigrating(file, dir, join(dir, "backups")), null, "no migration, no backup");
});

test("quiet is a pipeline long still and no land slot; what cannot be read is never quiet", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "land-quiet-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "db.sqlite"); const now = Date.parse("2026-12-22T12:00:00.000Z");
  assert.deepEqual({ ...quietNow(file, 1000, now), why: "" }, { quiet: false, tell: false, why: "" });
  const db = new DatabaseSync(file); t.after(() => db.close());
  db.exec("CREATE TABLE pipeline_runs (snapshot TEXT); CREATE TABLE pipeline_land_reports (at TEXT); CREATE TABLE capture_lease_holders (resource TEXT, agent_name TEXT, expires_at TEXT)");
  assert.equal(quietNow(file, 180_000, now).quiet, true);
  db.exec(`INSERT INTO pipeline_runs VALUES ('{"updatedAt":"2026-12-22T11:58:00.000Z"}')`);
  assert.equal(quietNow(file, 180_000, now).quiet, false);
  assert.equal(quietNow(file, 180_000, now + 120_000).quiet, true);
  db.exec("INSERT INTO capture_lease_holders VALUES ('capture', 'Di', '2026-12-22T13:00:00.000Z'), ('land', 'Ed', '2026-12-22T11:00:00.000Z')");
  assert.equal(quietNow(file, 180_000, now + 120_000).quiet, true, "a capture slot and an expired land slot do not count");
  db.exec("INSERT INTO pipeline_runs VALUES ('{}')");
  assert.deepEqual({ ...quietNow(file, 180_000, now + 120_000), why: "" }, { quiet: false, tell: false, why: "" });
});

test("node's own report gives the failing tests and their files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "land-suite-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "test/a.test.mjs"), `import { test, describe } from "node:test"; test("fine", () => {}); describe("s", () => { test("breaks (often)", () => { throw new Error("x"); }); });`);
  writeFileSync(join(dir, "test/b.test.mjs"), `throw new Error("load");`);
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["--test", "test/**/*.test.mjs"], { cwd: dir, encoding: "utf8", env });
  assert.deepEqual(readSuite(r.stdout), { pass: 1, fail: 2, tests: ["breaks (often) (test/a.test.mjs)", "test/b.test.mjs (test/b.test.mjs)"], files: ["test/a.test.mjs", "test/b.test.mjs"], exact: true });
  assert.equal(readSuite("npm test: waiting in line"), null);
});

test("installed packages must be the ones the commit's lock names", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "land-packages-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "main/node_modules"), { recursive: true }); mkdirSync(join(dir, "copy"));
  const lock = (file: string, packages: object) => writeFileSync(join(dir, file), JSON.stringify({ packages }));
  lock("main/node_modules/.package-lock.json", { "node_modules/a": { version: "1.0.0" } });
  lock("copy/package-lock.json", { "": {}, "node_modules/a": { version: "1.0.0" }, "node_modules/linux-only": { version: "2.0.0", optional: true } });
  assert.deepEqual(packagesThatDiffer(join(dir, "copy"), join(dir, "main")), []);
  lock("copy/package-lock.json", { "node_modules/a": { version: "1.1.0" }, "node_modules/b": { version: "1.0.0" } });
  assert.deepEqual(packagesThatDiffer(join(dir, "copy"), join(dir, "main")), ["a is 1.0.0, not 1.1.0", "b is not installed"]);
});

test("restart-office says in dist which commit it built, and an unclean checkout does not count", (t) => {
  const s = new Scratch(t);
  mkdirSync(join(s.main, "dist"));
  assert.equal(builtFrom(join(s.main, "dist")), null);
  recordBuild(s.main, checkoutAt(s.main));
  assert.equal(builtFrom(join(s.main, "dist")), s.tip());
  const before = checkoutAt(s.main);
  writeFileSync(join(s.main, "src/a.ts"), "edited\n");
  recordBuild(s.main, before);
  assert.equal(builtFrom(join(s.main, "dist")), null);
});

test("whether a landing's worker lives is asked of ps only now and then, and its end is seen at once", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "land-ps-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "ps"), `#!/bin/sh\necho asked >> ${JSON.stringify(join(dir, "asked"))}\nexec /bin/ps "$@"\n`, { mode: 0o755 });
  // In a process of its own, whose ps is the counted one.
  const script = `
    import { spawn } from "node:child_process"; import { once } from "node:events"; import { readFileSync } from "node:fs";
    const { alive, startOf } = await import(${JSON.stringify(new URL("../scripts/lib/land/store.ts", import.meta.url).href)});
    const asked = () => readFileSync(${JSON.stringify(join(dir, "asked"))}, "utf8").trim().split("\\n").length;
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]); await once(child, "spawn");
    const start = startOf(child.pid); const before = asked();
    const looks = Array.from({ length: 50 }, () => alive(child.pid, start));
    const times = asked() - before;
    const another = alive(child.pid, start - 60_000);
    child.kill("SIGKILL"); await once(child, "exit");
    console.log(JSON.stringify({ all: looks.every(Boolean), times, another, after: alive(child.pid, start) }));`;
  const r = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { all: true, times: 1, another: false, after: false });
});
