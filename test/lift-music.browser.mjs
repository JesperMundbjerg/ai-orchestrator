// Build first. Rides the chairlift in a scratch office, headless, and checks the music: no
// AudioContext before a ride; running (its own clock moving, the fade reaching full in ~1.5 s) once
// boarded by a real click; fading out and suspended (clock frozen) after getting off with W; the
// same context woken on the next ride; the Controls menu's mute stopping it, remembered through a
// reload (no AudioContext at all while muted), and unmuting bringing it back; and no console errors
// or warnings through all of it. Screenshots and lift-music.json go to LIFT_MUSIC_OUTPUT.
// Only a free-port scratch office with a temp HOME, started through the scratch launcher; always
// headless, closed in finally.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-lift-music-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.LIFT_MUSIC_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "lift-music-output-")));
await mkdir(out, { recursive: true });
const root = process.cwd();
const { child: office, stop } = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
  cwd: root,
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
office.stdout.on("data", (d) => { logs += d; });
office.stderr.on("data", (d) => { logs += d; });
const log = {};
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const problems = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  // The wilds' own THREE.js deprecation warnings are not this check's business (they are there without the music); anything else is.
  const failed = [];
  page.on("response", (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`); });
  page.on("console", (m) => { if ((m.type() === "error" || m.type() === "warning") && !/^THREE\.|Failed to load resource/.test(m.text())) problems.push(`${m.type()}: ${m.text()}`); });
  await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
  const probe = () => page.evaluate(() => window.__liftMusic());
  const open = async (reload = false) => {
    // A goto to the same URL with the same hash would not reload the page.
    if (reload) await page.reload(); else await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81 && window.__liftMusic, null, { timeout: 30000 });
  };
  const board = async () => {
    await page.getByRole("button", { name: /Areas/ }).click();
    await page.getByRole("menuitem", { name: /Lift base/ }).click();
    for (let attempt = 0; attempt < 6; attempt++) {
      let chair = null;
      for (let i = 0; i < 100 && !chair; i++) { chair = await page.evaluate(() => window.__wilds.boardable()); if (!chair) await delay(200); }
      assert.ok(chair, "a chair that can be boarded is in view");
      await page.mouse.click(chair.x, chair.y);
      try { await page.waitForFunction(() => window.__wilds.ski().riding, null, { timeout: 1500 }); return; } catch {}
    }
    assert.fail("a click on a chair boards it");
  };
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  const openControls = async () => { if (!(await page.locator("#world-controls-popover").count())) await page.getByRole("button", { name: "Controls" }).click(); await page.locator("#world-controls-popover").waitFor(); };

  // Before any ride: no AudioContext at all.
  await open();
  await delay(1500);
  log.beforeRide = await probe();
  assert.equal(log.beforeRide.state, "none");
  assert.equal(log.beforeRide.made, 0);
  assert.equal(await page.evaluate(() => localStorage.getItem("review-inbox.lift-music")), null, "nothing is written until the founder chooses");

  // The control, in the Controls menu.
  await openControls();
  const popover = page.locator("#world-controls-popover");
  const toggle = popover.getByRole("button", { name: /Lift music/ });
  assert.match(await toggle.innerText(), /on/);
  assert.equal(await popover.getByRole("slider", { name: /volume/i }).inputValue(), "60");
  await popover.screenshot({ path: join(out, "controls-music-on.png") });
  await page.keyboard.press("Escape");

  // Boarding: a real click on a chair. Sampled every 100 ms from the click.
  await board();
  const t0 = Date.now(), up = [];
  while (Date.now() - t0 < 4000) { up.push({ ms: Date.now() - t0, ...(await probe()) }); await delay(100); }
  log.boarding = { first: up[0], last: up.at(-1), fullAtMs: up.find((s) => s.level >= 0.999)?.ms ?? null, runningAtMs: up.find((s) => s.state === "running")?.ms ?? null };
  assert.equal(up.at(-1).state, "running", "the AudioContext runs on the ride");
  assert.equal(up.at(-1).made, 1);
  assert.ok(up.at(-1).time > up[0].time + 2, `the audio clock moves (${up[0].time} → ${up.at(-1).time})`);
  assert.ok(log.boarding.fullAtMs !== null && log.boarding.fullAtMs < 2500, `faded in (${log.boarding.fullAtMs} ms)`);
  assert.ok(up.some((s) => s.level > 0 && s.level < 0.9), "the fade is gradual, not a step");
  await delay(2000);
  await shot("riding");
  await page.keyboard.press("Escape");

  // Getting off with W: fades out over ~2 s, then the context is suspended and its clock frozen.
  await page.keyboard.down("w"); await delay(120); await page.keyboard.up("w");
  await page.waitForFunction(() => !window.__wilds.ski().riding, null, { timeout: 3000 });
  const off0 = Date.now(), down = [];
  while (Date.now() - off0 < 3500) { down.push({ ms: Date.now() - off0, ...(await probe()) }); await delay(100); }
  const silentAt = down.find((s) => s.level === 0)?.ms ?? null, suspendedAt = down.find((s) => s.state === "suspended")?.ms ?? null;
  log.gettingOff = { silentAtMs: silentAt, suspendedAtMs: suspendedAt, last: down.at(-1) };
  assert.ok(silentAt !== null && silentAt >= 1500 && silentAt <= 2700, `fade out takes ~2 s (${silentAt} ms)`);
  assert.equal(down.at(-1).state, "suspended", "suspended after getting off");
  const frozen = await probe(); await delay(1500);
  assert.equal((await probe()).time, frozen.time, "the audio clock stands still while suspended");
  assert.equal((await probe()).made, 1);

  // The next ride wakes the same context.
  await board();
  await delay(2200);
  log.secondRide = await probe();
  assert.equal(log.secondRide.state, "running");
  assert.equal(log.secondRide.made, 1, "the same context, not a new one");
  assert.ok(log.secondRide.time > frozen.time + 1);
  await page.keyboard.down("w"); await delay(120); await page.keyboard.up("w");
  await page.waitForFunction(() => window.__liftMusic().state === "suspended", null, { timeout: 6000 });

  // Mute from the Controls menu: remembered through a reload, and no AudioContext is made while muted.
  await openControls();
  await toggle.click();
  assert.match(await toggle.innerText(), /off/);
  assert.equal(await popover.getByRole("slider", { name: /volume/i }).isDisabled(), true);
  await popover.screenshot({ path: join(out, "controls-music-off.png") });
  log.stored = await page.evaluate(() => localStorage.getItem("review-inbox.lift-music"));
  assert.equal(JSON.parse(log.stored).muted, true);
  await open(true);
  await openControls();
  assert.match(await page.locator("#world-controls-popover").getByRole("button", { name: /Lift music/ }).innerText(), /off/, "still off after a reload");
  await page.keyboard.press("Escape");
  await board();
  await delay(3500);
  log.mutedRide = await probe();
  assert.equal(log.mutedRide.state, "none", "muted: no AudioContext made on a ride");
  assert.equal(log.mutedRide.made, 0);
  // Unmuted again on the ride: it comes in.
  await openControls();
  await page.locator("#world-controls-popover").getByRole("button", { name: /Lift music/ }).click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__liftMusic().state === "running", null, { timeout: 5000 });
  await delay(2000);
  log.unmuted = await probe();
  assert.ok(log.unmuted.level > 0.99);
  // And muted mid-ride: it goes quiet and stops, though still riding.
  await openControls();
  await page.locator("#world-controls-popover").getByRole("button", { name: /Lift music/ }).click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__liftMusic().state === "suspended", null, { timeout: 6000 });
  log.mutedMidRide = { ...(await probe()), stillRiding: await page.evaluate(() => !!window.__wilds.ski().riding) };
  assert.ok(log.mutedMidRide.stillRiding);

  assert.deepEqual(problems, [], "no console errors or warnings (AudioContext ones above all)");
  log.failedRequests = failed;
  assert.ok(failed.every((f) => !/\.(wav|mp3|ogg|m4a)\b/.test(f)), "no audio file is ever requested");
  log.consoleProblems = problems;
  console.log(JSON.stringify(log, null, 1));
} finally {
  await writeFile(join(out, "lift-music.json"), JSON.stringify(log, null, 1)).catch(() => {});
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
