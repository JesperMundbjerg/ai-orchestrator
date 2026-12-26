// `npm run release` on scratch repositories with a stand-in gh: never this repository, never GitHub.
import { describe, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { teamCommands } from "../src/shared/lead-seat.ts";
import { tempDir } from "./helpers.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/release.ts", import.meta.url));
const WEB = "https://github.com/someone/office";
/** Keeps its one PR in pr.json and what it was asked in gh.calls; its head is what the scratch remote has, as on GitHub. */
const GH = (dir: string) => `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const at = (f) => ${JSON.stringify(dir)} + "/" + f;
const args = process.argv.slice(2); const what = args.slice(0, 2).join(" ");
const of = (n) => args[args.indexOf(n) + 1];
appendFileSync(at("gh.calls"), what + "\\n");
if (existsSync(at("signed-out"))) { console.error("To get started with GitHub CLI, please run: gh auth login"); process.exit(4); }
const pr = existsSync(at("pr.json")) ? JSON.parse(readFileSync(at("pr.json"), "utf8")) : null;
const save = (p) => writeFileSync(at("pr.json"), JSON.stringify(p));
if (what === "pr list") {
  const checks = existsSync(at("checks.json")) ? JSON.parse(readFileSync(at("checks.json"), "utf8")) : [];
  const head = pr && execFileSync("git", ["--git-dir", at("remote.git"), "rev-parse", "main-pr"], { encoding: "utf8" }).trim();
  const fork = existsSync(at("fork")) ? [{ number: 99, url: "fork", title: "fork", headRefOid: "0", isCrossRepository: true, statusCheckRollup: [] }] : [];
  console.log(JSON.stringify([...fork, ...(pr ? [{ number: 7, url: ${JSON.stringify(`${WEB}/pull/7`)}, title: pr.title, headRefOid: head, isCrossRepository: false, statusCheckRollup: checks }] : [])]));
} else if (what === "pr create") {
  if (existsSync(at("no-create"))) { console.error("GitHub is down"); process.exit(1); }
  if (pr || of("--head") !== "main-pr" || of("--base") !== "main") { console.error("wrong create"); process.exit(1); }
  save({ title: of("--title"), body: readFileSync(of("--body-file"), "utf8") });
} else if (what === "pr edit") {
  if (!pr || args[2] !== "7") { console.error("wrong edit"); process.exit(1); }
  save({ title: of("--title"), body: readFileSync(of("--body-file"), "utf8") });
} else if (what === "run view") { if (!existsSync(at("notes.json"))) console.log(existsSync(at("job.log")) ? readFileSync(at("job.log"), "utf8") : "line one\\nError: it broke in job " + of("--job")); }
else if (args[0] === "api" && args[1] === "repos/{owner}/{repo}/check-runs/12/annotations") console.log(readFileSync(at("notes.json"), "utf8"));
else { console.error("not allowed: " + args.join(" ")); process.exit(1); }
`;

class Scratch {
  readonly dir: string; readonly work: string; readonly remote: string;
  constructor(t: TestContext) {
    this.dir = realpathSync(tempDir(t, "release"));
    this.work = join(this.dir, "work"); this.remote = join(this.dir, "remote.git");
    mkdirSync(join(this.dir, "bin"));
    writeFileSync(join(this.dir, "bin/gh"), GH(this.dir)); chmodSync(join(this.dir, "bin/gh"), 0o755);
    this.git(this.dir, "init", "-q", "--bare", "-b", "main", this.remote);
    this.git(this.dir, "init", "-q", "-b", "dev", this.work);
    // The address names GitHub, so links are known; git is told to go to the scratch folder instead.
    this.git(this.work, "remote", "add", "origin", `${WEB}.git`);
    this.git(this.work, "config", `url.${this.remote}.insteadOf`, `${WEB}.git`);
    this.git(this.work, "config", "user.name", "Test"); this.git(this.work, "config", "user.email", "test@example.invalid");
    this.commit("first", { "src/a.ts": "a\n", "old.md": "old\n" });
    this.git(this.work, "push", "-q", "origin", "dev:main", "dev:dev");
  }
  git(cwd: string, ...args: string[]): string {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  }
  put(name: string, text = ""): string { const path = join(this.dir, name); writeFileSync(path, text); return path; }
  drop(name: string): void { rmSync(join(this.dir, name)); }
  /** A commit on what is checked out; null removes a file. */
  commit(message: string, files: Record<string, string | null>): string {
    for (const [name, text] of Object.entries(files)) {
      const path = join(this.work, name);
      if (text === null) rmSync(path); else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
    }
    this.git(this.work, "add", "-A"); this.git(this.work, "commit", "-q", "-m", message);
    return this.git(this.work, "rev-parse", "HEAD");
  }
  land(message: string, files: Record<string, string | null>): string {
    const sha = this.commit(message, files);
    this.git(this.work, "push", "-q", "origin", "HEAD:dev");
    return sha;
  }
  at(ref: string): string { return this.git(this.remote, "rev-parse", ref); }
  has(branch: string): boolean { return spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: this.remote }).status === 0; }
  /** The PR merged as GitHub does it, and closed. */
  merge(how: "squash" | "merge"): void {
    const parents = how === "squash" ? ["-p", this.at("main")] : ["-p", this.at("main"), "-p", this.at("main-pr")];
    this.git(this.remote, "update-ref", "refs/heads/main", this.git(this.remote, "-c", "user.name=GitHub", "-c", "user.email=gh@example.invalid", "commit-tree", this.at("main-pr^{tree}"), ...parents, "-m", "released"));
    this.drop("pr.json");
  }
  calls(): string[] { return existsSync(join(this.dir, "gh.calls")) ? readFileSync(join(this.dir, "gh.calls"), "utf8").trim().split("\n") : []; }
  pr(): { title: string; body: string } { return JSON.parse(readFileSync(join(this.dir, "pr.json"), "utf8")); }
  run(...typed: string[]): Promise<{ code: number | null; out: string }> {
    const env = { ...process.env, PATH: `${join(this.dir, "bin")}:${process.env.PATH}`, RELEASE_POLL_MS: "50", RELEASE_NO_CHECKS_MS: "600", RELEASE_CHECKS_MS: "20000" };
    const child = spawn(process.execPath, ["--no-warnings", SCRIPT, ...typed], { cwd: this.work, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; });
    return new Promise((done) => child.on("close", (code) => done({ code, out })));
  }
  open(title = "A release", text = "What you will notice\n", ...more: string[]) { return this.run("open", "--title", title, "--body", this.put("body.md", text), ...more); }
}

describe("npm run release", { concurrency: 4 }, () => {
  test("shows what dev has that main does not, changing nothing", async (t) => {
    const s = new Scratch(t);
    const none = await s.run();
    assert.equal(none.code, 0, none.out); assert.match(none.out, /Nothing to release/); assert.match(none.out, /No release PR is open/);
    s.land("a new thing", { "src/server/b.ts": "b\nb\n" });
    const ship = s.land("the old goes", { "old.md": null });
    const refs = s.git(s.remote, "for-each-ref");
    const r = await s.run();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /2 commits, 2 files, \+2 -1/); assert.match(r.out, /a new thing/); assert.match(r.out, /src\/server: 1 file, \+2 -0/); assert.match(r.out, /Deleted: old\.md/);
    assert.ok(r.out.includes(`${WEB}/blob/${ship}/PATH`));
    assert.equal(s.git(s.remote, "for-each-ref"), refs);
    assert.deepEqual([...new Set(s.calls())], ["pr list"]);
  });

  test("opens the PR from one commit with dev's exact tree on main, and touches neither main nor the checkout", async (t) => {
    const s = new Scratch(t);
    const ship = s.land("new", { "src/b.ts": "b\n" }); s.land("later", { "src/c.ts": "c\n" });
    const main = s.at("main");
    // Work in progress here is no part of it, and stays.
    writeFileSync(join(s.work, "src/a.ts"), "not committed\n");
    const before = [s.git(s.work, "status", "--porcelain"), s.git(s.work, "rev-parse", "HEAD"), s.git(s.work, "for-each-ref", "refs/heads")];
    s.put("fork");
    const text = `Look at [b](${WEB}/blob/${ship}/src/b.ts#L1).\n`;
    const r = await s.open("Two things", text, "--dev", ship.slice(0, 12));
    assert.equal(r.code, 0, r.out);
    assert.equal(s.at("main-pr^{tree}"), s.git(s.work, "rev-parse", `${ship}^{tree}`));
    assert.equal(s.git(s.remote, "log", "-1", "--format=%P", "main-pr"), main);
    assert.equal(s.at("main"), main);
    assert.deepEqual(s.pr(), { title: "Two things", body: text });
    assert.match(r.out, /Opened PR #7/); assert.match(r.out, /1 newer commit on dev is not in it/);
    assert.deepEqual([s.git(s.work, "status", "--porcelain"), s.git(s.work, "rev-parse", "HEAD"), s.git(s.work, "for-each-ref", "refs/heads")], before);
  });

  test("again: only the text when the release is the same, a new commit in the same PR when dev moved", async (t) => {
    const s = new Scratch(t);
    s.land("new", { "src/b.ts": "b\n" });
    await s.open();
    const first = s.at("main-pr");
    const text = await s.open("Better words", "Better\n");
    assert.equal(text.code, 0, text.out); assert.match(text.out, /only the text is updated/);
    assert.equal(s.at("main-pr"), first, "so its checks are not run again"); assert.equal(s.pr().title, "Better words");
    const ship = s.land("more", { "src/c.ts": "c\n" });
    const moved = await s.run(); assert.match(moved.out, /does not hold everything dev has now/);
    const r = await s.open();
    assert.equal(r.code, 0, r.out); assert.match(r.out, /Updated PR #7/);
    assert.equal(s.at("main-pr^{tree}"), s.git(s.work, "rev-parse", `${ship}^{tree}`));
    assert.equal(s.calls().filter((c) => c === "pr create").length, 1);
  });

  for (const how of ["squash", "merge"] as const) test(`after a ${how} merge the next range starts at what was released`, async (t) => {
    const s = new Scratch(t);
    s.land("released one", { "src/b.ts": "b\n" });
    await s.open();
    s.land("next one", { "src/c.ts": "c\n" });
    s.merge(how);
    const r = await s.run();
    assert.equal(r.code, 0, r.out); assert.match(r.out, /: 1 commit, 1 file/); assert.match(r.out, /next one/); assert.doesNotMatch(r.out, /released one/);
    const main = s.at("main");
    assert.equal((await s.open()).code, 0);
    assert.equal(s.git(s.remote, "log", "-1", "--format=%P", "main-pr"), main);
    s.merge(how);
    const none = await s.open();
    assert.equal(none.code, 1); assert.match(none.out, /nothing to release/);
  });

  test("a change on main alone stops it until dev has the same change", async (t) => {
    const s = new Scratch(t);
    s.land("new", { "src/b.ts": "b\n" });
    s.git(s.work, "switch", "-q", "--detach", s.at("main"));
    const fix = s.commit("fixed on main", { "src/a.ts": "a, repaired\n" });
    s.git(s.work, "push", "-q", "origin", "HEAD:main"); s.git(s.work, "switch", "-q", "dev");
    const shown = await s.run();
    assert.equal(shown.code, 1); assert.match(shown.out, /main has something dev lacks.*fixed on main/);
    const r = await s.open();
    assert.equal(r.code, 1); assert.match(r.out, /main has something dev lacks/);
    assert.equal(s.has("main-pr"), false); assert.equal(existsSync(join(s.dir, "pr.json")), false);
    s.git(s.work, "cherry-pick", fix); s.git(s.work, "push", "-q", "origin", "dev");
    assert.equal((await s.open()).code, 0);
    assert.equal(s.at("main-pr^{tree}"), s.at("dev^{tree}"));
  });

  test("a wrong text, a commit not on dev, or a gh that is not signed in stops it before anything is pushed", async (t) => {
    const s = new Scratch(t);
    const old = s.at("dev"); const ship = s.land("new", { "src/b.ts": "b\n" });
    const mine = s.commit("not landed", { "src/mine.ts": "m\n" });
    for (const [run, why] of [
      [() => s.open("t", " \n"), /is empty/],
      [() => s.run("open", "--title", "t", "--body", "nowhere.md"), /there is no text in/],
      [() => s.run("open", "--title", "t"), /needs --body and --title/],
      [() => s.open("two\nlines"), /one line/],
      [() => s.open("t", `${WEB}/blob/${ship}/src/gone.ts`), /src\/gone\.ts is not in/],
      [() => s.open("t", `${WEB}/blob/${old}/src/a.ts`), /linked at .*, not at/],
      [() => s.open("t", "x", "--dev", mine), /no commit on origin's dev/],
      [() => { s.put("signed-out"); return s.open(); }, /gh auth login/],
    ] as const) {
      const r = await run();
      assert.notEqual(r.code, 0, r.out); assert.match(r.out, why); assert.equal(s.has("main-pr"), false);
    }
    s.drop("signed-out"); s.put("no-create");
    const half = await s.open();
    assert.equal(half.code, 1); assert.match(half.out, /GitHub is down[\s\S]*same command goes on/);
    s.drop("no-create");
    assert.equal((await s.open()).code, 0);
  });

  test("checks waits for them all, and shows the log of one that failed", async (t) => {
    const s = new Scratch(t);
    s.land("new", { "src/b.ts": "b\n" });
    const alone = await s.run("checks"); assert.equal(alone.code, 1); assert.match(alone.out, /no release PR is open/);
    await s.open();
    const none = await s.run("checks"); assert.equal(none.code, 1); assert.match(none.out, /no check has started/);
    const linux = { name: "linux", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: `${WEB}/actions/runs/1/job/11` };
    const mac = { name: "mac", status: "IN_PROGRESS", conclusion: "", detailsUrl: `${WEB}/actions/runs/1/job/12` };
    s.put("checks.json", JSON.stringify([linux, mac]));
    let ended = false;
    const waits = s.run("checks").then((r) => { ended = true; return r; });
    const seen = s.calls().length;
    while (s.calls().length < seen + 3) await new Promise((r) => setTimeout(r, 20));
    assert.equal(ended, false, "one is not finished");
    // Written beside and moved, so it is never read half.
    s.put("next.json", JSON.stringify([linux, { ...mac, status: "COMPLETED", conclusion: "SUCCESS" }]));
    spawnSync("mv", [join(s.dir, "next.json"), join(s.dir, "checks.json")]);
    const green = await waits; assert.equal(green.code, 0, green.out); assert.match(green.out, /All 2 checks green/);
    s.put("checks.json", JSON.stringify([linux, { ...mac, status: "COMPLETED", conclusion: "FAILURE" }]));
    const red = await s.run("checks");
    assert.equal(red.code, 1); assert.match(red.out, /FAILED: mac[\s\S]*it broke in job 12/); assert.match(red.out, /1 of 2 checks failed/);

    // Two tests failed, the first with an error longer than what is shown of the log's end.
    s.put("job.log", ["✔ fine (1ms)", "ℹ fail 2", "✖ failing tests:", "✖ the first one (3ms)", ...Array.from({ length: 40 }, (_, i) => `  detail ${i}`), "✖ the second one (4ms)", "  its error"].join("\n"));
    const long = await s.run("checks");
    assert.match(long.out, /2 failed:\n {2}✖ the first one \(3ms\)\n {2}✖ the second one \(4ms\)\n\n[\s\S]*its error/);
    // A job no machine took: gh has no log and says nothing about it.
    s.put("checks.json", JSON.stringify([linux, { ...mac, status: "COMPLETED", conclusion: "CANCELLED" }]));
    s.put("notes.json", JSON.stringify([{ message: "The job was not acquired by Runner of type hosted" }]));
    const never = await s.run("checks");
    assert.equal(never.code, 1); assert.match(never.out, /FAILED: mac [^\n]*\nGitHub had no free Mac for it; no step ran, so this says nothing about the code\. Run it again: gh run rerun --job 12\n/);
    s.put("notes.json", JSON.stringify([{ message: "The job was cancelled" }]));
    assert.match((await s.run("checks")).out, /\nGitHub has no log of it, and says:\n {2}The job was cancelled\n/);
  });
});

test("a lead's seat may run it in this repository", () => {
  const adapter = JSON.parse(readFileSync(new URL("../orchestrator.json", import.meta.url), "utf8"));
  assert.ok(teamCommands(adapter).includes("npm run release"));
});
