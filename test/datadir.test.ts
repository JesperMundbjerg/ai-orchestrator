import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { reachable } from "../src/shared/agent-client.ts";
import { asTheOffice, dataDir, mayUse } from "../src/server/datadir.ts";
import { openDatabase } from "../src/server/db.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import { tempDir } from "./helpers.ts";

const REAL = join(userInfo().homedir, ".review-inbox");
const ROOT = resolve(import.meta.dirname, "..");

test("a test is refused the real office's data, with no folder named, with the real one named, and whoever it says it is", (t) => {
  const was = { HOME: process.env.HOME, INBOX_DATA_DIR: process.env.INBOX_DATA_DIR };
  t.after(() => { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  process.env.HOME = userInfo().homedir;
  delete process.env.INBOX_DATA_DIR;
  assert.throws(() => dataDir(), /A test never uses the real office's data/);
  process.env.INBOX_DATA_DIR = REAL;
  assert.throws(() => dataDir(), /A test never uses/);
  asTheOffice();
  assert.throws(() => dataDir(), /A test never uses/);
  // Named as a folder that is there, so that even without the refusal nothing could be opened or made.
  assert.throws(() => openDatabase(join(REAL, "handoffs")), /A test never uses/);
  const home = tempDir(t, "datadir");
  assert.equal(mayUse(home), home);
  process.env.INBOX_DATA_DIR = home;
  assert.equal(dataDir(), home);
});

test("outside the test runner only the office's own programs get the real folder", () => {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const ask = (before: string) => spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { asTheOffice, mayUse } from ${JSON.stringify(join(ROOT, "src/server/datadir.ts"))}; ${before} console.log(mayUse(${JSON.stringify(REAL)}));`], { env, encoding: "utf8", timeout: 60_000 });
  const other = ask("");
  assert.equal(other.status, 1);
  assert.match(other.stderr, /Only the office itself uses/);
  assert.equal(ask("asTheOffice();").stdout.trim(), REAL);
});

test("a test never calls the real office's address", () => {
  assert.throws(() => reachable("http://127.0.0.1:4870/api/world"), /never calls the real office/);
  assert.throws(() => reachable("http://localhost:4870/api/world"), /never calls the real office/);
  assert.equal(reachable("http://127.0.0.1:54321/x"), "http://127.0.0.1:54321/x");
  const { INBOX_URL: _url, INBOX_PORT: _port, ...env } = process.env;
  const cli = spawnSync(process.execPath, [join(ROOT, "bin/inbox"), "team"], { env, encoding: "utf8", timeout: 60_000 });
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /never calls the real office/);
});

test("an office with a folder of its own keeps its pipeline evidence there", (t) => {
  const dir = tempDir(t, "datadir-evidence");
  const db = openDatabase(join(dir, "inbox.sqlite"));
  t.after(() => db.close());
  const p = new Pipelines(db, () => { throw new Error("not asked"); });
  assert.equal((p as unknown as { evidenceDir: string }).evidenceDir, join((p as unknown as { beside(): string }).beside(), "pipeline-evidence"));
  assert.ok(existsSync(join((p as unknown as { beside(): string }).beside(), "inbox.sqlite")));
});
