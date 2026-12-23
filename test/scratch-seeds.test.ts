// The offices our demos and browser runs fill, filled once for real and without a browser: a rule of the office that
// tightens refuses their steps here, not first in the run of someone who starts one. FysikLab's e2e:editor runner starts
// test/thread-office.browser.mjs --serve itself (its review-pin cases), exactly as here; the marker-cards scene
// (scripts/demo-assets/marker-cards/scene.ts) is what run.ts and the marker browser runs fill theirs with.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { agent, founderMarker, type Inbox, seedTeam } from "../scripts/demo-assets/marker-cards/scene.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { tempDir } from "./helpers.ts";

const root = resolve(import.meta.dirname, "..");
const freePort = async (): Promise<number> => {
  const socket = createServer();
  await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
  const { port } = socket.address() as { port: number };
  await new Promise<void>((done) => socket.close(() => done()));
  return port === 4870 ? freePort() : port;
};

test("the office with a comment in every state, as FysikLab's runner starts it, fills itself with no step refused, serves, and stops clean", async (t) => {
  const run = spawn(process.execPath, ["test/thread-office.browser.mjs", "--serve"], { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TMPDIR: tempDir(t, "seed-tmp") } });
  const exited = once(run, "exit");
  // Its own stop ends the office it started; a kill would leave that office behind.
  t.after(async () => { if (run.exitCode === null && run.signalCode === null) { run.kill("SIGTERM"); await exited; } });
  let out = "", err = "";
  run.stderr.on("data", (d) => { err += d; });
  const served = new Promise<void>((done) => run.stdout.on("data", (d) => { out += d; if (out.includes("\nServing the scratch office at ")) done(); }));
  await Promise.race([served, exited.then(() => assert.fail(`it ended before it served: ${err.slice(0, 2_000)}`))]);
  const seed = JSON.parse(out.slice(0, out.indexOf("\nServing "))) as { url: string; ids: Record<string, string>; states: Record<string, string> };
  assert.notEqual(new URL(seed.url).port, "4870");
  assert.equal(seed.states.fixed, "fixed");
  const thread = await (await fetch(`${seed.url}/api/page-comments/${seed.ids.fixed}`)).json() as { state: string; entries: Array<{ kind: string }> };
  assert.deepEqual([thread.state, thread.entries.at(-1)!.kind], ["fixed", "fix"], "and serves what it filled in");
  run.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
});

test("the marker-cards scene's agent lines all go through: finding, question, fixed, still wrong, fixed again, plan", async (t) => {
  const home = tempDir(t, "seed-scene");
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, stdio: "ignore",
  });
  t.after(() => office.stop());
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch { /* not up yet */ }
    if (i === 200) throw new Error("the scratch office did not start");
    await delay(50);
  }
  const { teamId, leadCwd } = await seedTeam(url, home);
  const inbox: Inbox = (args) => execFileSync(join(root, "bin/inbox"), args, { cwd: leadCwd, env: { PATH: process.env.PATH ?? "", HOME: home, INBOX_URL: url }, encoding: "utf8" });
  const founder = async (id: string, move: string, body: object) => {
    const res = await fetch(`${url}/api/page-comments/${id}/${move}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(res.ok, `${move}: ${await res.clone().text()}`);
  };
  const state = async (id: string) => ((await (await fetch(`${url}/api/page-comments/${id}`)).json()) as { state: string }).state;
  const id = await founderMarker(url, teamId, "http://localhost:3000", { text: "It races around nothing.", kind: "bug", meta: {} });
  agent.finding(inbox, id);
  await founder(id, "reply", { text: "Which way do you want to fix it?" });
  agent.question(inbox, id);
  await founder(id, "answer", { text: "The true focus." });
  assert.match(agent.read(inbox, id), /The true focus\./, "the agent has read the founder's word before it calls it fixed");
  agent.fixed(inbox, id);
  assert.equal(await state(id), "fixed");
  await founder(id, "verify", { verdict: "still-wrong", note: "Still at the centre." });
  agent.fixed(inbox, id);
  assert.equal(await state(id), "fixed");
  const chapter = await founderMarker(url, teamId, "http://localhost:3000", { text: "Plan this chapter.", kind: "plan", meta: {}, anchor: "chapter-3" });
  agent.plan(inbox, chapter);
  agent.working(inbox, chapter);
});
