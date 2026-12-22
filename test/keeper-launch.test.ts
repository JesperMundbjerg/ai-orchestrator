// Starting a keeper (launchKeeper): one that listens is never given up on because the office stood still meanwhile, and one
// that never listens is stopped and said. Real child processes; each is ended by the pid it recorded itself.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { launchKeeper, readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { alive, until } from "./keeper-helpers.ts";

/** The office standing still: nothing else in this process runs meanwhile. */
const standStill = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function place(t: TestContext) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "kl-")));
  const pid = () => (existsSync(join(folder, "pid")) ? Number(readFileSync(join(folder, "pid"), "utf8")) : (readKeeperRecord(folder)?.pid ?? null));
  t.after(() => {
    const p = pid();
    if (p && alive(p)) process.kill(p, "SIGKILL");
    rmSync(folder, { recursive: true, force: true });
  });
  /** A stand-in keeper: it writes its pid, and its record once the file `listen` is there; it never exits by itself. */
  const script = join(folder, "stand-in.mjs");
  writeFileSync(script, `
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[process.argv.indexOf("--dir") + 1];
writeFileSync(join(dir, "pid"), String(process.pid));
setInterval(() => { if (existsSync(join(dir, "listen"))) writeFileSync(join(dir, "keeper.json"), JSON.stringify({ pid: process.pid, socket: dir })); }, 10);
`);
  return { folder, script, pid };
}

test("a keeper that listens while the office stands still past the wait is taken, not stopped", async (t) => {
  const p = place(t);
  const launching = launchKeeper(p.folder, { waitMs: 300 });
  launching.catch(() => {});
  for (let i = 0; i < 600 && !existsSync(readKeeperRecord(p.folder)?.socket ?? ""); i++) standStill(50);
  standStill(400);
  const record = await launching;
  assert.equal(record.pid, readKeeperRecord(p.folder)!.pid);
  assert.ok(alive(record.pid));
});

test("time the office stood still is not the keeper's: one that listens only afterwards still has its wait", async (t) => {
  const p = place(t);
  const launching = launchKeeper(p.folder, { waitMs: 3000, script: p.script });
  launching.catch(() => {});
  for (let i = 0; i < 600 && !p.pid(); i++) standStill(50);
  standStill(3200);
  setTimeout(() => writeFileSync(join(p.folder, "listen"), ""), 100);
  assert.equal((await launching).pid, p.pid());
});

test("a keeper that never listens is stopped once its wait is over, and that is said", async (t) => {
  const p = place(t);
  // Long enough that the stand-in runs, on a loaded Mac too.
  await assert.rejects(launchKeeper(p.folder, { waitMs: 3000, script: p.script }), /the keeper did not start/);
  await until(() => !p.pid() || !alive(p.pid()!), "the keeper to be stopped");
});
