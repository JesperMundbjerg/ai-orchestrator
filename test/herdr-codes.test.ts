// herdr refusals are told apart by herdr's error code first, the message only as a fallback
// (src/server/upstream/herdr-refusal.ts), against the captured herdr 0.9.1 errors.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Herdr } from "../src/server/herdr.ts";
import { classifyHerdrRefusal, codeOf, HerdrCallError, paneMissing } from "../src/server/upstream/herdr-refusal.ts";

type ErrorCase = { name: string; stdout: string; stderr: string; exitCode: number; refusal: string };
const cases = (JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/upstream/herdr-0.9.1/errors.json"), "utf8")) as { cases: ErrorCase[] }).cases;
const said = (c: ErrorCase) => (JSON.parse(c.stderr || c.stdout) as { error: { code: string; message: string } }).error;

test("herdr 0.9.1 errors: classified the same with their code as by message alone", () => {
  for (const c of cases) {
    const { code, message } = said(c);
    assert.equal(classifyHerdrRefusal(message, code).kind, c.refusal, c.name);
    assert.equal(classifyHerdrRefusal(message).kind, c.refusal, `${c.name}, without a code`);
    assert.equal(paneMissing(message, code), code === "pane_not_found", c.name);
    assert.equal(paneMissing(message), code === "pane_not_found", `${c.name}, without a code`);
  }
});

test("the code wins over the words: a reworded pane_not_found is still a missing pane, another code never is", () => {
  assert.equal(paneMissing("that pane has gone away", "pane_not_found"), true);
  assert.equal(paneMissing("pane w1:p1 not found", "server_not_running"), false);
  assert.equal(classifyHerdrRefusal("agent fx is not an active named agent", "agent_not_found").kind, "unknown");
  // Both startup refusals share agent_not_ready: the message tells which.
  assert.equal(classifyHerdrRefusal("agent fx is not an active named agent", "agent_not_ready").kind, "agent-starting");
  assert.equal(classifyHerdrRefusal("agent fx is blocked during startup and is not ready for prompts", "agent_not_ready").kind, "blocked-during-startup");
  // Without a code (a plain error from a stand-in or an older herdr) the old words still decide.
  assert.equal(paneMissing("no such pane"), true);
  assert.equal(codeOf(new Error("pane w1:p1 not found")), null);
});

test("a failed herdr call keeps herdr's code: closing a pane that is gone says pane_not_found", async (t) => {
  const c = cases.find((x) => said(x).code === "pane_not_found")!;
  const dir = mkdtempSync(join(tmpdir(), "herdr-codes-"));
  const bin = join(dir, "herdr");
  writeFileSync(join(dir, "out.json"), JSON.stringify(c));
  writeFileSync(bin, `#!${process.execPath}\nconst o = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(join(dir, "out.json"))}, 'utf8'));
process.stdout.write(o.stdout ?? ''); process.stderr.write(o.stderr ?? ''); process.exitCode = o.exitCode ?? 0;\n`);
  chmodSync(bin, 0o755);
  const herdr = new Herdr(bin, join(dir, "missing.sock"));
  t.after(() => { herdr.stop(); rmSync(dir, { recursive: true, force: true }); });
  await assert.rejects(herdr.closePane("w1:p99"), (err: Error) => {
    assert.ok(err instanceof HerdrCallError);
    assert.equal(codeOf(err), "pane_not_found");
    assert.equal(err.message, said(c).message);
    assert.equal(paneMissing(err.message, codeOf(err)), true);
    return true;
  });
});
