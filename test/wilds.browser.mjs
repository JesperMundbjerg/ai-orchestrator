// Build first. Real Shift+W for 1 km; screenshots may use opt-in reproducible poses.
// Only a free-port scratch office/temp HOME, started through the scratch launcher; always
// headless, always closed in finally.
// WILDS_SKI=1 instead measures the office indoors, at the door and at the ski mountain, and
// captures the mountain's screenshots and video; WILDS_SKI=baseline runs only the parts that
// exist without the mountain (pair it with WILDS_OFFICE_ROOT=<built checkout of the base>).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ground, WATER } from "../src/ui/world/wilds/land.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-wilds-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const ski = process.env.WILDS_SKI;
const out = process.env.WILDS_OUTPUT ?? join(homedir(), ".review-inbox/handoffs/agent-office", ski ? "ski" : "wilds");
await mkdir(out, { recursive: true });
const root = process.env.WILDS_OFFICE_ROOT ?? process.cwd();
const { child: office, stop } = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
  cwd: root,
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
office.stdout.on("data", (d) => { logs += d; });
office.stderr.on("data", (d) => { logs += d; });
const percentile = (list, p) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))];
const summary = (list) => ({ median: percentile(list, 0.5), p95: percentile(list, 0.95), max: Math.max(...list) });
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  const scratchWorld = await (await fetch(`${url}/api/world`)).json();
  assert.equal(scratchWorld.agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const errors = [], failed = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url()); });
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
  const cdp = await page.context().newCDPSession(page);
  const read = () => page.evaluate(() => window.__wilds.read());
  const pose = async (p) => {
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
    await page.waitForFunction(() => window.__wilds.read().pending === 0);
    await delay(1800);
  };
  const shot = async (name) => { const path = join(out, `${name}.png`); await page.screenshot({ path }); return path; };
  if (ski) {
    await skiEvidence({ browser, page, url, out, read, pose, shot, summary, errors, failed, baseline: ski === "baseline" });
  } else {
  const screenshots = {};
  await page.getByRole("button", { name: "Front door ↗" }).click();
  await delay(2200);
  screenshots.wayOut = await shot("way-out");
  await page.keyboard.down("Shift"); await page.keyboard.down("w");
  await page.waitForFunction(() => window.__wilds.read().position[2] >= 60, null, { timeout: 30000 });
  // The benchmark begins outside the lawn. Never change pose or speed during these 1,000 m.
  const startZ = (await read()).position[2];
  const metrics = [];
  const measure = async (label) => {
    const frames = [];
    for (let i = 0; i < 20; i++) { frames.push(await read()); await delay(100); }
    const s = frames.at(-1);
    const raw = await cdp.send("Runtime.getHeapUsage");
    await cdp.send("HeapProfiler.collectGarbage");
    const gc = await cdp.send("Runtime.getHeapUsage");
    const m = { label, metres: s.position[2] - startZ, position: s.position, calls: summary(frames.map((f) => f.calls)), triangles: summary(frames.map((f) => f.triangles)), heapUsedBytes: raw.usedSize, heapAfterGCBytes: gc.usedSize, backingStorageBytes: gc.backingStorageSize, geometries: s.geometries, textures: s.textures, chunks: s.chunks, terrainSlots: s.terrainSlots, instanceBatches: s.instanceBatches, pending: s.pending, animals: s.animals.length, frameIntervalMs: summary(s.intervals.slice(-40)), frameWorkMs: summary(s.costs.slice(-40)) };
    metrics.push(m); console.log(JSON.stringify(m));
  };
  await measure("start");
  screenshots.near = await shot("near");
  await page.waitForFunction((target) => window.__wilds.read().position[2] >= target, startZ + 490, { timeout: 120000 });
  await measure("middle");
  await page.waitForFunction((target) => window.__wilds.read().position[2] >= target, startZ + 980, { timeout: 120000 });
  await measure("end");
  await page.keyboard.up("w"); await page.keyboard.up("Shift");
  const endZ = (await read()).position[2];
  assert.ok(endZ - startZ >= 995);
  assert.ok(metrics.every((m) => m.chunks <= 81 && m.animals <= 12));
  assert.ok(metrics.at(-1).heapAfterGCBytes < metrics[0].heapAfterGCBytes + 12_000_000, "retained heap must stay bounded");
  assert.ok(metrics.every((m) => m.terrainSlots === 81 && m.instanceBatches === 13), "GPU pool allocation must stay fixed");
  // Three uploads a slot only once it first enters the frustum; after warming up it plateaus.
  assert.equal(metrics.at(-1).geometries, metrics[1].geometries, "GPU uploads must plateau, not grow with distance");
  await delay(11000);
  const still = await read();
  const stillIntervalMs = summary(still.intervals.slice(-12));
  assert.ok(stillIntervalMs.median >= 180, "wildlife must not promote the still rate");
  await pose({ x: 0, z: endZ, yaw: Math.PI, pitch: -0.65, lift: 0.45 });
  screenshots.far = await shot("far");
  await pose({ x: 0, z: 34, yaw: Math.PI, pitch: -0.18 });
  screenshots.near = await shot("near");
  const bounds = planBuilding([], [], []).bounds;
  // Locate a genuine generated shore with water ahead, not an invented screenshot lake.
  let lake;
  for (let z = 60; z < 1000 && !lake; z += 2) for (let x = -60; x < 60; x += 2) {
    if (ground(x, z, bounds) > WATER + 0.25 && ground(x, z + 10, bounds) < WATER - 0.5) { lake = { x, z }; break; }
  }
  assert.ok(lake);
  await pose({ ...lake, yaw: Math.PI, pitch: -0.16 });
  screenshots.lake = await shot("lake");
  // Approach an actual nearby animal, with enough room that it doesn't flee before the shot.
  let animals = (await read()).animals;
  let animal = animals.find((a) => a.kind === "deer") ?? animals[0];
  if (!animal) { await pose({ x: 0, z: 200, yaw: 0 }); animals = (await read()).animals; animal = animals[0]; }
  assert.ok(animal);
  await pose({ x: animal.x, z: animal.z + 8, yaw: 0, pitch: -0.08 });
  screenshots.animals = await shot("animals");
  assert.deepEqual(errors, []);
  const result = { date: new Date().toISOString(), browser: await browser.version(), url, viewport: "1440x1000 DPR 1", renderer: "Chromium headless, ANGLE Metal", method: "Built production UI; empty scratch office, Building layout; real Shift+W at 9 m/s in a straight line. 20 snapshots per location, retained heap via CDP forced GC. Frame intervals include intentional 20fps pacing; frameWork is Wilds callback through after-render (CPU submission, not GPU time). Geometry uploads are lazy: fixed 81 terrain slots and 13 instance batches, first encountered slots upload during the first part of the walk, then plateau.", distanceMetres: endZ - startZ, metrics, stillIntervalMs, screenshots, errors };
  await writeFile(join(out, "measurements.json"), JSON.stringify(result, null, 2));
  await writeFile(join(out, "README.md"), `# Wilds — headless kilometre walk\n\n${result.method}\n\nDistance: ${result.distanceMetres.toFixed(1)} m. ${result.browser}, ${result.viewport}.\n\n| Location | Calls median / max | Triangles median | Retained JS heap MiB | Frame interval p50 / p95 ms | CPU frame p50 / p95 ms | Chunks / geometries |\n|---|---:|---:|---:|---:|---:|---:|\n${metrics.map((m) => `| ${m.label} (${m.metres.toFixed(0)} m) | ${m.calls.median} / ${m.calls.max} | ${m.triangles.median} | ${(m.heapAfterGCBytes / 1048576).toFixed(2)} | ${m.frameIntervalMs.median.toFixed(2)} / ${m.frameIntervalMs.p95.toFixed(2)} | ${m.frameWorkMs.median.toFixed(2)} / ${m.frameWorkMs.p95.toFixed(2)} | ${m.chunks} / ${m.geometries} |`).join("\n")}\n\nStill frame median: ${stillIntervalMs.median.toFixed(1)} ms. Full raw numbers in measurements.json. Screenshots: ${Object.values(screenshots).map((p) => p.split("/").at(-1)).join(", ")}.\n\nKnown first-version limits: walking crosses lakes at water level; no collision/navigation system added; animal models bob/hop/bank as whole instances, without skeletal animation. Far chunks retain the same 8×8 terrain grid to avoid LOD cracks, but have no vegetation. No reflective water, wind animation or external assets.\n`);
  }
  console.log(`Evidence: ${out}`);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}

/** The ski mountain's evidence: indoor cost before/after, the landmark, the lift and skiers, a video. */
async function skiEvidence({ browser, page, url, out, read, pose, shot, summary, errors, failed, baseline }) {
  const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
  const skiState = () => page.evaluate(() => window.__wilds.ski?.() ?? null);
  const metrics = [];
  const measure = async (label, seconds = 6) => {
    const frames = [];
    for (let i = 0; i < seconds * 10; i++) { frames.push(await read()); await delay(100); }
    const last = frames.at(-1), state = await skiState();
    const m = { label, position: last.position.map((v) => Math.round(v * 10) / 10), calls: summary(frames.map((f) => f.calls)), triangles: summary(frames.map((f) => f.triangles)), geometries: last.geometries, textures: last.textures, frameIntervalMs: summary(last.intervals.slice(-40)), frameCpuMs: summary(last.costs.slice(-40)), ski: state && { massif: state.massif, lift: state.lift, movers: state.movers, animating: state.animating } };
    metrics.push(m); console.log(JSON.stringify(m));
    return m;
  };
  const screenshots = {};
  // 1. Indoors, as the office opens, untouched by any input; then indoors at the open door.
  await delay(4000);
  await measure("indoor-opening");
  screenshots.indoor = await shot(baseline ? "indoor-office-before" : "indoor-office");
  // The real button: it flies to 2.5 m inside the live office's front door, facing out.
  await page.getByRole("button", { name: "Front door ↗" }).click();
  await delay(2500);
  await measure("indoor-door");
  // 2. Just outside the door and its lawn (outdoors begins 4 m past the office's bounds), facing
  // the mountain down the trail; lifted a little; then facing away.
  const lawn = planBuilding([], [], []).bounds.maxZ;
  await pose(look([0, lawn + 6], [-138, 200], 0.1));
  if (!baseline) await page.waitForFunction(() => window.__wilds.ski().massif, null, { timeout: 30000 });
  await delay(1500);
  await measure("outside-door-facing-mountain");
  screenshots.door = await shot(baseline ? "outside-door-before" : "mountain-from-door");
  await pose(look([0, lawn + 9], [-250, 480], 0.05, 0.3));
  screenshots.doorLifted = await shot(baseline ? "outside-door-lifted-before" : "mountain-from-door-lifted");
  await pose(look([0, lawn + 9], [200, 80], -0.08));
  const away = await measure("outside-door-facing-away");
  if (!baseline) assert.equal(away.ski.animating, false, "nothing animates while the mountain is out of view");
  // 3. At the bottom station, watching the queue, the lift and skiers arriving.
  await pose(look([-112, 176], [-150, 232], -0.02));
  const base = await measure("ski-base");
  screenshots.base = await shot(baseline ? "ski-base-before" : "lift-base-queue");
  if (baseline) return finish();
  assert.equal(base.ski.animating, true);
  // 4. Beside the lift line, riders passing overhead.
  await pose(look([-168, 300], [-226, 410], 0.18));
  await measure("lift-line");
  screenshots.lift = await shot("lift-with-riders");
  // 5. On the piste: wait for a skier carving past, then shoot.
  const spot = [-136, 262], up = [-168, 360];
  await pose(look(spot, up, 0.0));
  let carving;
  for (let i = 0; i < 400 && !carving; i++) {
    const s = await skiState();
    carving = s.skiers.find((k) => k.kind === 0 && Math.hypot(k.x - spot[0], k.z - spot[1]) < 30 && Math.hypot(k.x - spot[0], k.z - spot[1]) > 9 && Math.abs(k.roll) > 0.25);
    if (!carving) await delay(150);
  }
  assert.ok(carving, "a skier carves past the piste spot within a minute");
  screenshots.carving = await shot("skiers-mid-turn");
  // 6. A wide view from part-way up, telephoto towards the run and lift.
  await pose(look([-70, 300], [-170, 340], -0.12, 0.25));
  screenshots.wide = await shot("ski-area-wide");
  await measure("ski-area-wide");
  // 7. Back inside: the office is as it was, nothing of the mountain drawn.
  await page.getByRole("button", { name: "Front door ↗" }).click();
  await delay(2500);
  const back = await measure("indoor-door-after-visit");
  assert.equal(back.ski.massif || back.ski.lift || back.ski.movers, false);
  // 8. A short real-time video: skiers coming down and riders going up.
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir: out, size: { width: 1280, height: 720 } } });
  const video = await context.newPage();
  try {
    await video.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await video.goto(`${url}/?wildsMeasure=1#/world`);
    await video.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    await video.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), look([-110, 252], [-168, 352], 0.1));
    await video.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif, null, { timeout: 30000 });
    await delay(26000);
  } finally {
    await video.close();
    screenshots.video = await video.video().path();
    await context.close();
  }
  return finish();
  async function finish() {
    // With the integration opt-ins at 0 the machine endpoint is absent; nothing else may fail.
    assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
    assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
    const result = { date: new Date().toISOString(), browser: await browser.version(), viewport: "1440x1000 DPR 1", renderer: "Chromium headless, ANGLE Metal", baseline, method: "Built production UI; empty scratch office, Building layout. 60 samples of renderer.info over 6 s per pose (median/p95/max); frame intervals and CPU frame times are the last 40 paced frames.", metrics, screenshots };
    await writeFile(join(out, baseline ? "measurements-before.json" : "measurements.json"), JSON.stringify(result, null, 2));
  }
}
