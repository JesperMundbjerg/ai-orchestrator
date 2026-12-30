import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { clearOldPanel } from "../src/server/oldpanel.ts";
import { openDatabase } from "../src/server/db.ts";
import { tempDir } from "./helpers.ts";

function made(t: TestContext, others: string[] = []) {
  const data = tempDir(t, "oldpanel");
  const db = openDatabase(join(data, "inbox.sqlite"));
  t.after(() => db.close());
  const dir = join(data, "mini-window");
  mkdirSync(dir);
  for (const name of ["small-window-04669e3acbf3", "small-window-04669e3acbf3.lock", "small-window-04669e3acbf3.77.tmp", ...others]) writeFileSync(join(dir, name), "");
  const keep = db.prepare("INSERT INTO office_settings (key, value, updated_at) VALUES (?, 'true', '')");
  for (const key of ["mini-window.on", "mini-window.places", "something.else"]) keep.run(key);
  const settings = () => db.prepare("SELECT key FROM office_settings WHERE key LIKE 'mini-window%' OR key = 'something.else'").all().map((r) => r.key);
  return { data, db, dir, program: join(dir, "small-window-04669e3acbf3"), settings };
}

test("an office that starts ends the old small window's program and takes away what the office had made for it", async (t) => {
  const o = made(t);
  const ended: number[] = [];
  await clearOldPanel(o.data, o.db, async () => [
    `  501 ${o.program} screen http://localhost:4870/mini/panel ${o.program}.lock`,
    `  502 /bin/cat ${o.program}`, // only names it
    `  503 ${o.program}-other screen`,
    `  504 /elsewhere/small-window-04669e3acbf3 screen http://localhost:4870/mini/panel`,
  ].join("\n"), (pid) => { ended.push(pid); });
  assert.deepEqual(ended, [501]);
  assert.equal(existsSync(o.dir), false);
  assert.deepEqual(o.settings(), ["something.else"]);
  await clearOldPanel(o.data, o.db, async () => { throw new Error("not asked again"); });
});

test("what the office did not make stays, and a program that is gone by then is no failure", async (t) => {
  const o = made(t, ["notes.txt", "small-window-mine"]);
  await clearOldPanel(o.data, o.db, async () => `7 ${o.program} screen x`, () => { throw new Error("ESRCH"); });
  assert.deepEqual(readdirSync(o.dir).sort(), ["notes.txt", "small-window-mine"]);
});
