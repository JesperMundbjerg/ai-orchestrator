// `npm run test:changed` runs the tests a change can affect, says which and why, and runs the full suite where it cannot
// tell (founder decision improvement-review-deeper-2026-12-21, "Tests only"). Each test here makes its own small repository.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Files, selectTests } from "../scripts/lib/test-reach.ts";
import { git } from "./helpers.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/test-changed.ts", import.meta.url));

function select(tree: Record<string, string>, ...changed: string[]) {
  return selectTests(new Files([...Object.keys(tree), ...changed]), (file) => tree[file] ?? null, changed);
}
const passing = `import { test } from "node:test"; test("ok", () => {});`;

test("a change picks the tests that import it, however far away, and no others", () => {
  const tree = {
    "test/near.test.ts": `import { a } from "../src/a.ts";`,
    "test/far.test.ts": `const { b } = await import("../src/b.ts");`,
    "test/other.test.ts": `import { c } from "../src/c.ts";`,
    "src/a.ts": `export { d as a } from "./deep/d.ts";`, "src/b.ts": `import "./a.ts";`, "src/c.ts": "", "src/deep/d.ts": "",
  };
  assert.deepEqual(select(tree, "src/deep/d.ts").tests, ["test/far.test.ts", "test/near.test.ts"]);
  assert.deepEqual(select(tree, "src/c.ts", "test/near.test.ts").tests, ["test/near.test.ts", "test/other.test.ts"]);
});

test("a change picks the tests that name it by path: a spawned command's own imports, a doc, a fixture, a folder read whole", () => {
  const tree = {
    "test/spawn.test.ts": `spawnSync(join(import.meta.dirname, "..", "bin", "tool"), ["go"]);`,
    "test/doc.test.ts": `readFileSync(join(ROOT, "docs/GUIDE.md"), "utf8");`,
    "test/fixture.test.ts": "readFileSync(`${root}/test/fixtures/run.json`);",
    "test/folder.test.ts": `readdirSync(join(import.meta.dirname, "..", "src", "ui"));`,
    "test/list.test.ts": `for (const dir of ["src", "docs"]) readdirSync(join(ROOT, dir));`,
    "test/scratch.test.ts": `mkdirSync(join(tmp, "src")); // "src/cli.ts" in a comment names nothing`,
    "bin/tool": `import "../src/cli.ts";`, "src/cli.ts": "", "docs/GUIDE.md": "", "test/fixtures/run.json": "{}", "src/ui/App.tsx": "",
  };
  assert.deepEqual(select(tree, "src/cli.ts").tests, ["test/list.test.ts", "test/spawn.test.ts"]);
  assert.deepEqual(select(tree, "docs/GUIDE.md").tests, ["test/doc.test.ts", "test/list.test.ts"]);
  assert.deepEqual(select(tree, "test/fixtures/run.json").tests, ["test/fixture.test.ts"]);
  assert.deepEqual(select(tree, "src/ui/App.tsx").tests, ["test/folder.test.ts", "test/list.test.ts"]);
  assert.deepEqual(select(tree, "src/ui/New.tsx").tests, ["test/folder.test.ts", "test/list.test.ts"], "a new file in a folder read whole");
});

test("where a change's reach cannot be told the full suite runs and says why; what needs no test says so too", () => {
  const tree = {
    "test/a.test.ts": `import type { T } from "../src/types.ts"; import "../src/a.ts";`,
    "src/a.ts": "", "src/types.ts": "", "src/lost.ts": "", "NOTES.md": "", "package.json": "{}",
  };
  const lost = select(tree, "src/a.ts", "src/lost.ts");
  assert.equal(lost.tests, null);
  assert.match(lost.full.join(), /which tests src\/lost\.ts can affect/);
  assert.match(select(tree, "package.json").full.join(), /package\.json can affect every test/);
  const none = select(tree, "NOTES.md", "src/types.ts");
  assert.deepEqual(none.tests, []);
  assert.deepEqual(none.why.map((w) => w.note), ["prose no test names", "imported for its types alone: npm run typecheck covers it"]);
});

/** A repository with two tests on review-inbox, a branch checked out from it, and an `npm test` that only says it ran. */
function repo(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "test-changed-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file: string, text: string) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); };
  write("package.json", JSON.stringify({ type: "module", scripts: { test: "echo FULL SUITE; exit 3" } }));
  write("src/a.ts", "export const a = 1;"); write("src/b.ts", "export const b = 1;");
  write("test/a.test.ts", `import "../src/a.ts"; ${passing}`); write("test/b.test.ts", `import "../src/b.ts"; ${passing}`);
  git(dir, "init", "-q", "-b", "review-inbox"); git(dir, "add", "."); git(dir, "commit", "-q", "-m", "base");
  git(dir, "checkout", "-q", "-b", "work");
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const changed = (...args: string[]) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, env, encoding: "utf8" });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return { dir, write, changed };
}

test("committed, uncommitted and untracked changes all count, the picked tests run, and their exit code is kept", (t) => {
  const { dir, write, changed } = repo(t);
  assert.match(changed().out, /0 files changed since review-inbox[^]*no test to run/);
  write("src/a.ts", "export const a = 2;"); git(dir, "commit", "-q", "-am", "a");
  const committed = changed();
  assert.equal(committed.code, 0, committed.out);
  assert.match(committed.out, /src\/a\.ts: 1 test file\n[^]*1 of 2 test files:\n {2}test\/a\.test\.ts\n/);
  assert.match(committed.out, /pass 1\b/);
  write("src/b.ts", "export const b = 2;");
  write("test/new.test.ts", `import { test } from "node:test"; test("no", () => { throw new Error("broken"); });`);
  const all = changed();
  assert.match(all.out, /3 of 3 test files/);
  assert.equal(all.code, 1, "a failing test fails the command");
  assert.doesNotMatch(changed("--list").out, /pass \d/, "--list runs nothing");
});

test("a deleted test is not run, and a file moved away still picks the tests that named it", (t) => {
  const { dir, changed } = repo(t);
  rmSync(join(dir, "test/b.test.ts"));
  renameSync(join(dir, "src/a.ts"), join(dir, "src/moved.ts"));
  const { out } = changed("--list");
  assert.match(out, /src\/a\.ts: 1 test file/);
  assert.match(out, /the full suite, because no import or path says which tests src\/moved\.ts can affect/);
  renameSync(join(dir, "src/moved.ts"), join(dir, "src/a.ts"));
  assert.match(changed("--list").out, /no test to run/);
});

test("the full suite is npm test, whose exit code is kept, also where there is no git checkout", (t) => {
  const { dir, write, changed } = repo(t);
  write("src/unknown.ts", "");
  const unknown = changed();
  assert.match(unknown.out, /the full suite, because no import or path says which tests src\/unknown\.ts can affect\.[^]*FULL SUITE/);
  assert.equal(unknown.code, 3);
  rmSync(join(dir, ".git"), { recursive: true });
  assert.match(changed().out, /no git checkout, so what changed is unknown\.[^]*FULL SUITE/);
});
