// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/boost-anywhere.browser.mjs
// The owl's jetpack indoors and through the front door, in an isolated scratch office (own free
// port, temporary HOME/data, no machine integrations), headless Chromium on ANGLE Metal.
// Optional SCREENSHOT_DIR (default: inside the temporary HOME, removed afterwards).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { BOOST_SPEED, INDOOR_BOOST_SPEED } from "../src/ui/world/jetpack.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "boost-anywhere-"));
const socket = createServer();
await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const shots = process.env.SCREENSHOT_DIR ?? join(home, "screenshots");
await mkdir(shots, { recursive: true });
const { outline: o, frontDoor: door } = planBuilding([], [], []);
const summary = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return { count: sorted.length, p50: +sorted[Math.floor(sorted.length * 0.5)].toFixed(1), p95: +sorted[Math.floor(sorted.length * 0.95)].toFixed(1), max: +sorted.at(-1).toFixed(1) };
};
let office, browser, page;
try {
  office = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, stdio: "ignore",
  });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i === 100) throw new Error("Scratch office did not start");
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // /api/machine is 404 with the machine integrations off, as in wilds.browser.mjs.
  page.on("console", (m) => { if (m.type() === "error" && new URL(m.location().url || url).pathname !== "/api/machine") errors.push(`${m.text()} ${m.location().url}`); });
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
  const read = () => page.evaluate(() => ({ ...window.__wilds.read(), now: performance.now() }));
  const pose = async (detail) => {
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), detail);
    await delay(1500);
  };
  const inside = ([x, , z]) => x > o.minX && x < o.maxX && z > o.minZ && z < o.maxZ;
  // The owl is drawn 3.2 m ahead of the view (birdFraming), level pitch -0.12 after a pose.
  const AHEAD = 3.2 * Math.cos(0.12);
  const owl = (p, yaw) => [p[0] + Math.sin(yaw) * AHEAD, p[1], p[2] - Math.cos(yaw) * AHEAD];
  // Hold keys for a while, keeping every frame drawn after the first `settle` ms, and the track.
  const hold = async (keys, ms, { settle = 0, each } = {}) => {
    for (const k of keys) await page.keyboard.down(k);
    const t0 = Date.now(), frames = new Map(), track = [];
    let first;
    while (Date.now() - t0 < ms) {
      const r = await read();
      if (Date.now() - t0 >= settle) {
        first ??= r.samples.at(-1).seq;
        for (const f of r.samples) if (f.seq > first) frames.set(f.seq, f);
        track.push({ t: r.now, p: r.position });
      }
      await each?.(r);
      await delay(100);
    }
    for (const k of [...keys].reverse()) await page.keyboard.up(k);
    return { frames: [...frames.values()], track };
  };
  const speedOf = (track) => {
    const a = track[0], b = track.at(-1);
    return Math.hypot(b.p[0] - a.p[0], b.p[2] - a.p[2]) / ((b.t - a.t) / 1000);
  };

  // 1. Indoors, across the hall eastwards: Shift+↑, then the same with B, at the office's pacing.
  await pose({ x: o.minX + 2, z: -2, yaw: Math.PI / 2 });
  const walk = await hold(["Shift", "ArrowUp"], 2600, { settle: 600 });
  await pose({ x: o.minX + 2, z: -2, yaw: Math.PI / 2 });
  let indoorShot = false;
  const boost = await hold(["Shift", "ArrowUp", "b"], 2600, { settle: 1300, each: async (r) => {
    if (!indoorShot && r.position[0] > -4) { indoorShot = true; await page.screenshot({ path: join(shots, "01-boost-indoors.png") }); }
  } });
  const indoorSpeed = speedOf(boost.track);
  assert.ok(Math.abs(indoorSpeed - INDOOR_BOOST_SPEED) < 1.5, `indoor boost ${indoorSpeed.toFixed(1)} m/s`);
  assert.ok(boost.track.every((s) => inside(owl(s.p, Math.PI / 2))), "the boost stays in the building");
  const east = await hold(["ArrowUp", "b"], 2400);
  const last = owl(east.track.at(-1).p, Math.PI / 2);
  assert.ok(east.track.every((s) => inside(owl(s.p, Math.PI / 2))) && last[0] > o.maxX - 1, `owl held at the east wall at x ${last[0].toFixed(2)} (wall ${o.maxX})`);
  await page.screenshot({ path: join(shots, "02-boost-at-east-wall.png") });
  // The other walls too, then not out through the wall beside the door.
  for (const [name, at] of [["west", { x: o.minX + 6, z: 0, yaw: -Math.PI / 2 }], ["north", { x: 0, z: o.minZ + 6, yaw: 0 }], ["south beside the door", { x: door.x + 5, z: o.maxZ - 6, yaw: Math.PI }]]) {
    await pose(at);
    const run = await hold(["b"], 1800);
    assert.ok(run.track.every((s) => inside(owl(s.p, at.yaw))), `kept in at the ${name} wall`);
  }

  // 2. Out through the front door and on: no snap at the door, full boost beyond.
  await pose({ x: door.x, z: o.maxZ - 12, yaw: Math.PI });
  const shotsAt = [o.maxZ - 6, o.maxZ + 3];
  const out = await hold(["b"], 4200, { each: async (r) => {
    if (shotsAt.length && r.position[2] >= shotsAt[0]) { shotsAt.shift(); await page.screenshot({ path: join(shots, shotsAt.length ? "03-door-inside.png" : "04-door-outside.png") }); }
  } });
  const end = out.track.at(-1).p;
  assert.ok(end[2] > o.maxZ + 20, `out of the door to z ${end[2].toFixed(1)}`);
  const legs = out.track.slice(1).map((s, i) => ({ z: s.p[2], v: Math.hypot(s.p[0] - out.track[i].p[0], s.p[2] - out.track[i].p[2]) / ((s.t - out.track[i].t) / 1000) }));
  const outdoorSpeed = speedOf(out.track.slice(-6));
  assert.ok(outdoorSpeed > BOOST_SPEED - 3, `outdoors ${outdoorSpeed.toFixed(1)} m/s`);
  // 3. Back towards the building beside the door: kept outside the wall.
  await pose({ x: door.x + 6, z: o.maxZ + 8, yaw: 0 });
  const back = await hold(["b"], 1800);
  assert.ok(back.track.every((s) => !inside(owl(s.p, 0))), "kept out beside the door");
  await page.screenshot({ path: join(shots, "05-outside-wall-beside-door.png") });

  // 4. Settled indoors: the jetpack folds away; nothing errs.
  await pose({ x: 0, z: 0, yaw: 0 });
  assert.deepEqual(errors, []);
  const result = {
    date: new Date().toISOString(), browser: await browser.version(), viewport: "1440x1000 DPR1, headless Chromium ANGLE Metal, built production, empty scratch office",
    outline: o, indoorBoostMs: { speed: +indoorSpeed.toFixed(2), intervalMs: summary(boost.frames.map((f) => f.interval)), cpuMs: summary(boost.frames.map((f) => f.cpu)), calls: summary(boost.frames.map((f) => f.calls)) },
    indoorShiftWalk: { speed: +speedOf(walk.track).toFixed(2), intervalMs: summary(walk.frames.map((f) => f.interval)), cpuMs: summary(walk.frames.map((f) => f.cpu)), calls: summary(walk.frames.map((f) => f.calls)) },
    throughDoor: { legs: legs.map((l) => ({ z: +l.z.toFixed(1), v: +l.v.toFixed(1) })), outdoorSpeed: +outdoorSpeed.toFixed(2) },
  };
  await writeFile(join(shots, "measurements.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  console.log(`PASS: boost indoors (${indoorSpeed.toFixed(1)} m/s, held in at every outside wall), out through the door to ${outdoorSpeed.toFixed(1)} m/s, kept out beside it. Screenshots in ${shots}`);
} finally {
  await page?.close();
  await browser?.close();
  await office?.stop();
  if (!process.env.SCREENSHOT_DIR) await rm(home, { recursive: true, force: true });
}
