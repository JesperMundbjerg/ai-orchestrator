// Build first. Real Shift+↑ for 1 km; screenshots may use opt-in reproducible poses.
// Only a free-port scratch office/temp HOME, started through the scratch launcher; always
// headless, always closed in finally.
// WILDS_SKI=1 instead measures the office indoors, at the door and at the ski mountain, checks each
// region's drawing against its declared budget (docs/REGIONS.md), and captures the mountain's
// screenshots and video; WILDS_SKI=baseline runs only the parts that
// exist without the mountain (pair it with WILDS_OFFICE_ROOT=<built checkout of the base>).
// WILDS_SKI=down rides the lift up from the base, clicks the skis at the top station, steers the
// eagle down with A and D from 1.5 s after the click, just under way from the pair (left,
// right, left, right, 1.5–1.8 s each, then hands off to the bottom), gets off a second
// descent with W, and records a video of a steered descent;
// WILDS_SKI=down-baseline measures only the same fixed poses (top station, mid-run, bottom).
// WILDS_SKI=down also samples the whole lift ride, and records two short videos of the owl up
// close, with screenshots: seated on the chair (boarding, behind, side, getting off) and on its skis
// (clicking in, boots and bindings, mid-carve behind and side, getting off). WILDS_OWL=0 leaves those
// two out, to measure the same ride and descent on a base without them (with WILDS_OFFICE_ROOT).
// After the last key it steers down the run as the founder would (hands off, the skis keep whatever
// heading they have, and stop at the first edge they point out of).
// WILDS_SKI=straight records two descents from the top station, each a webm, a frame every 1.5 s
// and its steered states: one hands off until it has stood at the edge it stopped at for 4 s, and one
// with A and D pressed now and then, then steered down the run to the bottom. It asserts that the
// eagle sets off pointing down the run's first heading, that with no key held the heading never
// changes, and that hands off it stops at an edge.
// WILDS_SKI=offpiste clicks the skis at the top station and steers into the off-piste off the run's
// right side (test/ski-pilot.fixture.ts): carelessly at its trees until it crashes, then, up again,
// off the obstacle with A or D and carefully through and back onto the run. A webm, a frame each
// second and four through the crash, the steered states, and draw calls at three fixed poses
// looking over the off-piste; WILDS_SKI=offpiste-baseline measures only those poses (pair it with
// WILDS_OFFICE_ROOT=<built checkout of the base>).
// WILDS_SKI=anywhere puts the skis on away from the pair: flies with real Shift+↑ from high on the
// run to mid-mountain, presses K, and skis on (test/ski-pilot.fixture.ts) to the bottom; then hovers
// high over the lift line beside the run and clicks "Put on skis", which lands it on the run's edge, and
// takes them off with W; then checks there is no button indoors, at the lift base or on the lift.
// A webm and frames for each, and anywhere.json.
// WILDS_SKI=lift records the legs and the lift on skis: K puts the skis on at 262 m down, on the
// gentle finish, steered along it: slow on snow that should carry it the legs always push, never stuck, to the run-out ("stuck-pushing"); K at 150 m
// down and D into the right side's stop, where it stands and shuffles ("stuck-edge"); then, from the pair, a descent steered down the run (test/ski-pilot.fixture.ts)
// and, at the bottom, A towards the lift into the lift line: up its lane, onto its chair with the
// skis on, up the lift (close-ups of the skis hanging from its feet), and at the top off onto the
// pair's spot, steering on with A and D ("lift"). A webm, frames and lift.json.
// WILDS_SKI=real drives the eagle down with keys only, as people would (test/ski-person.fixture.ts):
// a straight run down the fall line, hard turns, checking speed with a held turn, along the finish's
// moving left side, K on the gentle finish and from the pair to the bottom. Each run is a webm, a
// frame every 2 s and its steered states every ~70 ms (speed, turn, skid, legs, every stuck moment);
// real.json has them all. WILDS_REAL=name,name runs only those; WILDS_REAL_LABEL names the output.
// WILDS_AREAS=1 checks the Areas menu beside Front door instead (areasEvidence, at the end).
// WILDS_FLY=1 flies the eagle by keyboard alone, recorded (flyEvidence, at the end): out of the front
// door with ↑, W to tilt the nose up, ↑ with B to take off and climb, A or D to turn towards the top
// station, S to tip the nose down near it, and ↑ until it lands. No mouse at all. A webm, a frame
// every 1.5 s and at each step, the Controls help, and fly.json with the flown samples.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ground, WATER } from "../src/ui/world/wilds/land.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { pairAt } from "../src/ui/world/regions/mountain/descent.ts";
import { LIMIT, STILL, U_STOP, V_LEGS, leftAt, runFrom, runPoint, uphill } from "../src/ui/world/regions/mountain/steer.ts";
import { REACH, START_LAST } from "../src/ui/world/regions/mountain/anywhere.ts";
import { BOTTOM, OFF_IN, OFF_OUT, RUN, RUN_LENGTH, TOP } from "../src/ui/world/regions/mountain/mountain.ts";
import { pilot } from "./ski-pilot.fixture.ts";
import { STUCK_FOR, STUCK_V, STYLES, pointingOut, why as stuckWhy } from "./ski-person.fixture.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { AREAS } from "../src/ui/world/areas.ts";
/** Steering the measured descent and the video: [from, to, key] in seconds after the click on the skis (steering starts at the click). */
// A short A, then longer holds: the skis keep their heading, so each key has to swing them past
// straight down to carry the eagle across the run its way.
const STEER = [[1.5, 2.3, "a"], [3, 4.6, "d"], [5.6, 7.2, "a"], [8.2, 9.8, "d"]];

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-wilds-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const ski = process.env.WILDS_SKI;
const down = ski === "down" || ski === "down-baseline";
const straight = ski === "straight";
const offpiste = ski === "offpiste" || ski === "offpiste-baseline";
const anywhere = ski === "anywhere";
const skiLift = ski === "lift";
const skiReal = ski === "real";
const flying = process.env.WILDS_FLY === "1";
// Output stays out of the real ~/.review-inbox: a kept temp dir unless WILDS_OUTPUT names one.
const out = process.env.WILDS_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "wilds-output-")), flying ? "fly-keys" : offpiste || anywhere || skiLift || skiReal ? `ski-${ski}` : straight ? "ski-straight" : down ? "ski-down" : ski ? "ski" : "wilds");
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
  if (flying) {
    await flyEvidence({ browser, url, out, errors, failed });
  } else if (process.env.WILDS_AREAS === "1") {
    await areasEvidence({ browser, url, out, errors, failed });
  } else if (straight) {
    await skiStraightEvidence({ browser, url, out, errors, failed });
  } else if (anywhere) {
    await skiAnywhereEvidence({ browser, url, out, errors, failed });
  } else if (skiLift) {
    await skiLiftEvidence({ browser, url, out, errors, failed });
  } else if (skiReal) {
    await skiRealEvidence({ browser, url, out, errors, failed });
  } else if (offpiste) {
    await skiOffPisteEvidence({ browser, url, out, errors, failed, baseline: ski === "offpiste-baseline" });
  } else if (down) {
    await skiDownEvidence({ browser, page, url, out, read, pose, shot, summary, errors, failed, baseline: ski === "down-baseline" });
  } else if (ski) {
    await skiEvidence({ browser, page, url, out, read, pose, shot, summary, errors, failed, baseline: ski === "baseline" });
  } else {
  const screenshots = {};
  await page.getByRole("button", { name: "Front door ↗" }).click();
  await delay(2200);
  screenshots.wayOut = await shot("way-out");
  await page.keyboard.down("Shift"); await page.keyboard.down("ArrowUp");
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
    const m = { label, metres: s.position[2] - startZ, position: s.position, calls: summary(frames.map((f) => f.calls)), triangles: summary(frames.map((f) => f.triangles)), heapUsedBytes: raw.usedSize, heapAfterGCBytes: gc.usedSize, backingStorageBytes: gc.backingStorageSize, geometries: s.geometries, textures: s.textures, chunks: s.chunks, terrainSlots: s.terrainSlots, instanceBatches: s.instanceBatches, herd: s.herd, rabbits: s.rabbits, ducks: s.ducks, woodbirds: s.woodbirds, pending: s.pending, animals: s.animals.length, frameIntervalMs: summary(s.intervals.slice(-40)), frameWorkMs: summary(s.costs.slice(-40)) };
    metrics.push(m); console.log(JSON.stringify(m));
  };
  await measure("start");
  screenshots.near = await shot("near");
  await page.waitForFunction((target) => window.__wilds.read().position[2] >= target, startZ + 490, { timeout: 120000 });
  await measure("middle");
  await page.waitForFunction((target) => window.__wilds.read().position[2] >= target, startZ + 980, { timeout: 120000 });
  await measure("end");
  await page.keyboard.up("ArrowUp"); await page.keyboard.up("Shift");
  const endZ = (await read()).position[2];
  assert.ok(endZ - startZ >= 995);
  assert.ok(metrics.every((m) => m.chunks <= 81 && m.animals <= 12));
  assert.ok(metrics.at(-1).heapAfterGCBytes < metrics[0].heapAfterGCBytes + 12_000_000, "retained heap must stay bounded");
  // 18 batches (12 of them the forest's shapes, near and from afar), and each loaded animal model's near and far meshes (herd.ts, avianFlock.ts).
  assert.ok(metrics.every((m) => m.terrainSlots === 81 && m.instanceBatches === 18 + (m.herd ? 2 : 0) + (m.rabbits ? 2 : 0) + (m.ducks ? 2 : 0) + (m.woodbirds ? 2 : 0)), "GPU pool allocation must stay fixed");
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
  // With the integration opt-ins at 0 the machine endpoint is absent; nothing else may fail.
  assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
  assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
  const result = { date: new Date().toISOString(), browser: await browser.version(), url, viewport: "1440x1000 DPR 1", renderer: "Chromium headless, ANGLE Metal", method: "Built production UI; empty scratch office, Building layout; real Shift+↑ at 9 m/s in a straight line. 20 snapshots per location, retained heap via CDP forced GC. Frame intervals include intentional 20fps pacing; frameWork is Wilds callback through after-render (CPU submission, not GPU time). Geometry uploads are lazy: fixed 81 terrain slots and 13 instance batches, first encountered slots upload during the first part of the walk, then plateau.", distanceMetres: endZ - startZ, metrics, stillIntervalMs, screenshots, errors };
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
  // Each region's drawing, all of it built by now, against the budget it declares (src/ui/world/regions).
  // A region drawn only near its bounds (regions/draw.ts `nearby`) is passed over while it is not mounted.
  const regions = await page.evaluate(() => window.__wilds.regions().map((r) => ({ ...r, lazyAway: window.__wilds[`mounted:${r.id}`]?.() === false })));
  for (const r of regions) if (r.scene && !(r.lazyAway && !r.found)) {
    assert.ok(r.found, `${r.id}: its scene root ${r.scene} is drawn`);
    for (const k of ["calls", "triangles", "instances"]) assert.ok(r.cost[k] <= r.budget[k], `${r.id}: ${k} ${r.cost[k]} over its budget of ${r.budget[k]}`);
  }
  metrics.push({ label: "region-budgets", regions });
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

/**
 * The founder steering home: test/ski-pilot.fixture.ts's careful pilot (down the groomed band, or
 * back to it over the snow from wherever it went, round obstacles), A or D as it says; in the run's
 * last 12 m it lets go, and the eagle comes to rest (the descent ends standing hands off).
 */
function homeward(run) {
  if (!run || run.done || run.u > U_STOP - 12) return null;
  homeward.area ??= new SkiArea(planBuilding([], [], []).bounds);
  const k = pilot(homeward.area, run);
  return k < 0 ? "a" : k > 0 ? "d" : null;
}

/**
 * Skis that go straight: two descents from the top station, recorded. Hands off, the heading holds
 * in the world (but where the skis follow the snow's own edge) and the eagle goes where the snow
 * takes it until it stops; with A and D, only the keys turn it.
 */
async function skiStraightEvidence({ browser, url, out, errors, failed }) {
  const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
  const area = new SkiArea(planBuilding([], [], []).bounds), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const unload = area.gripAt(area.line, placement()), dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  const topPose = look([unload.x - dx * 3.2, unload.z - dz * 3.2], [unload.x + dx * 10, unload.z + dz * 10], -0.12);
  const first = runPoint(area, 0, 0).yaw, atEdge = (r) => r.rim === true;
  /** After steering starts: [from, to, key] in seconds; then back down the run. */
  const KEYS = [[3, 4, "a"], [7, 9, "d"], [12, 13, "a"]];
  const result = { date: new Date().toISOString(), browser: await browser.version(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", firstHeading: first, runs: {} };
  for (const name of ["hands-off", "a-and-d"]) {
    const dir = join(out, name);
    await mkdir(dir, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir, size: { width: 1280, height: 720 } } });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url()); });
    const samples = [], frames = [], log = { name };
    let held = null;
    try {
      await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
      await page.goto(`${url}/?wildsMeasure=1#/world`);
      await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), topPose);
      await page.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif && window.__wilds.skis(), null, { timeout: 30000 });
      await delay(1500);
      const pair = await page.evaluate(() => window.__wilds.skis());
      await page.mouse.click(pair.x, pair.y);
      await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
      const started = Date.now();
      let steered = null, nextFrame = 0, stoodSince = null;
      for (;;) {
        const t = (Date.now() - started) / 1000;
        const s = await page.evaluate(() => { const k = window.__wilds.ski(); return { skiing: k.skiing, run: k.run }; });
        if (!s.skiing) break;
        const r = s.run;
        if (r) steered ??= t;
        const since = steered === null ? -1 : t - steered;
        const key = name === "hands-off" || !r ? null : KEYS.find(([from, to]) => since >= from && since < to)?.[2] ?? (since > KEYS.at(-1)[1] + 2 ? homeward(r) : null);
        if (key !== held) { if (held) await page.keyboard.up(held); if (key) await page.keyboard.down(key); held = key; }
        if (r) samples.push({ t: Math.round(t * 100) / 100, key, u: r.u, s: r.s, a: r.a, v: r.v, yaw: r.yaw, turn: r.turn, done: r.done });
        // Hands off, it stops at an edge: 4 s standing there is enough to see.
        stoodSince = r && r.v === 0 && name === "hands-off" ? stoodSince ?? t : null;
        if (stoodSince !== null && t - stoodSince > 4) break;
        if (t >= nextFrame) { const path = join(dir, `frame-${String(frames.length).padStart(3, "0")}.png`); await page.screenshot({ path }); frames.push({ t: Math.round(t * 10) / 10, path, run: r && { u: +r.u.toFixed(1), s: +r.s.toFixed(1), yaw: +r.yaw.toFixed(3), key } }); nextFrame += 1.5; }
        assert.ok(t < 200, "the descent ends");
        await delay(100);
      }
    } finally {
      if (held) await page.keyboard.up(held).catch(() => {});
      await page.close();
      log.video = await page.video().path();
      await context.close();
    }
    // The checks: where it set off, and where the heading changed with no key held.
    const start = samples[0];
    log.startHeadingFromFirst = wrap(start.yaw - first);
    let still = 0, changed = 0, edge = 0, keyTurn = 0;
    for (let i = 1; i < samples.length; i++) {
      const was = samples[i - 1], now = samples[i], change = wrap(now.yaw - was.yaw);
      if (now.key || was.key || was.turn !== 0) { keyTurn += Math.abs(change); continue; }
      still++;
      if (atEdge(now) || atEdge(was)) { edge++; continue; }
      if (now.yaw !== was.yaw && now.touch < 0 && was.touch < 0) changed++;
    }
    const end = samples.at(-1);
    Object.assign(log, { samples: samples.length, handsOffSamples: still, handsOffAtEdgeSamples: edge, handsOffHeadingChanged: changed, keyTurnRad: keyTurn, seconds: end?.t, last: end && { u: end.u, s: end.s, v: end.v, yaw: end.yaw }, reachedBottom: end?.u > RUN_LENGTH - 45, frames });
    await writeFile(join(dir, "steering.json"), JSON.stringify(samples));
    result.runs[name] = log;
    console.log(JSON.stringify({ ...log, frames: frames.length }));
    assert.ok(still > 50, `hands off for ${still} samples, ${edge} of them at an edge`);
    assert.equal(changed, 0, "hands off, the heading never changed (but along the snow's edge or round an obstacle)");
    if (name === "hands-off") {
      assert.ok(Math.abs(log.startHeadingFromFirst) < 1e-6, `sets off pointing down the run's first heading (${log.startHeadingFromFirst})`);
      assert.ok(end.v < 0.05 || end.u > RUN_LENGTH - 45, `went where the snow took it and stopped (${end.s.toFixed(2)} m across, ${end.u.toFixed(1)} m down, ${end.v.toFixed(2)} m/s)`);
    } else {
      assert.ok(keyTurn > 1, `A and D turned the skis (${keyTurn.toFixed(2)} rad)`);
      assert.ok(log.reachedBottom, "steered down the run, it reaches the bottom");
    }
  }
  assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
  assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
  await writeFile(join(out, "measurements.json"), JSON.stringify(result, null, 2));
}

/**
 * Off the piste: draw calls at fixed poses over it, then a recorded descent from the top station into
 * it, a crash into one of its trees, rocks or stumps, getting up, off it with A or D, and on through
 * it back onto the run.
 */
async function skiOffPisteEvidence({ browser, url, out, errors, failed, baseline }) {
  const look = (from, to, pitch, lift) => ({ x: from.x, z: from.z, yaw: Math.atan2(to.x - from.x, -(to.z - from.z)), pitch, lift });
  const area = new SkiArea(planBuilding([], [], []).bounds), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const unload = area.gripAt(area.line, placement()), dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  const topPose = { x: unload.x - dx * 3.2, z: unload.z - dz * 3.2, yaw: Math.atan2(dx, -dz), pitch: -0.12, lift: 0 };
  const result = { date: new Date().toISOString(), browser: await browser.version(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", root: process.env.WILDS_OFFICE_ROOT ?? process.cwd(), poses: {} };
  // Fixed poses: from the run's top over the gap, from the groomed band across it, and from inside it.
  const POSES = {
    "top-station": topPose,
    "across-from-run": look(runPoint(area, 55, -8), runPoint(area, 105, 38), -0.55, 0.35),
    "inside-off-piste": look(runPoint(area, 82, 30), runPoint(area, 130, 36), -0.7, 0.6),
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: baseline ? undefined : { dir: out, size: { width: 1280, height: 720 } } });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url()); });
  const samples = [], frames = [], read = () => page.evaluate(() => { const r = window.__wilds.read(), k = window.__wilds.ski(); return { calls: r.calls, triangles: r.triangles, skiing: k.skiing, run: k.run }; });
  const frame = async (label, run) => { const path = join(out, `${String(frames.length).padStart(3, "0")}-${label}.png`); await page.screenshot({ path }); frames.push({ label, path, run: run && { u: +run.u.toFixed(1), s: +run.s.toFixed(1), v: +run.v.toFixed(2), fallen: +run.fallen.toFixed(2), crashes: run.crashes } }); };
  let held = null;
  try {
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    for (const [name, pose] of Object.entries(POSES)) {
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), pose);
      await page.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif, null, { timeout: 30000 });
      await delay(1800);
      const calls = [];
      for (let i = 0; i < 10; i++) { calls.push((await read()).calls); await delay(100); }
      const path = join(out, `pose-${name}.png`);
      await page.screenshot({ path });
      result.poses[name] = { calls: Math.max(...calls), path };
    }
    console.log(JSON.stringify(result.poses));
    if (baseline) return;
    // The descent: from the pair at the top station.
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), topPose);
    await page.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.skis(), null, { timeout: 30000 });
    await delay(1500);
    const pair = await page.evaluate(() => window.__wilds.skis());
    await page.mouse.click(pair.x, pair.y);
    await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
    const started = Date.now(), crashFrames = [0.3, 0.8, 1.4, 2.2];
    // Out into the off-piste from the top of its gap, 22 m past the groomed band; careless until the first crash.
    const into = (u) => (u < OFF_IN - 6 ? 4 : u < 150 ? 39.5 : 0);
    let nextFrame = 0, hitAt = null, crashShots = 0, upAt = null;
    for (;;) {
      const t = (Date.now() - started) / 1000, s = await read();
      if (!s.skiing) break;
      const r = s.run;
      if (r && r.crashes && hitAt === null) hitAt = t;
      if (r && hitAt !== null && upAt === null && r.fallen === 0) upAt = t;
      const k = r ? pilot(area, r, into, !r.crashes) : 0, key = k < 0 ? "a" : k > 0 ? "d" : null;
      if (key !== held) { if (held) await page.keyboard.up(held); if (key) await page.keyboard.down(key); held = key; }
      if (r) samples.push({ t: Math.round(t * 100) / 100, key, calls: s.calls, u: r.u, s: r.s, a: r.a, v: r.v, yaw: r.yaw, fallen: r.fallen, crashes: r.crashes, hit: r.hit });
      if (hitAt !== null && crashShots < crashFrames.length && t - hitAt >= crashFrames[crashShots]) await frame(`crash-${crashShots++}`, r);
      else if (t >= nextFrame) { await frame("run", r); nextFrame = t + 1; }
      // Back on the groomed run below the off-piste: enough.
      if (r && r.u > OFF_OUT + 15) break;
      assert.ok(t < 150, "it comes back onto the run");
      await delay(60);
    }
  } finally {
    if (held) await page.keyboard.up(held).catch(() => {});
    await page.close();
    result.video = baseline ? null : await page.video().path();
    await context.close();
  }
  result.frames = frames;
  if (!baseline) {
    const first = samples.findIndex((x) => x.crashes > 0), hit = samples[first], last = samples.at(-1);
    const down = samples.filter((x) => x.fallen > 0), lying = down.length && down.every((x) => x.u === down[0].u || x.crashes > down[0].crashes);
    const after = samples.slice(first).find((x) => x.fallen === 0 && x.v > 2);
    result.descent = {
      seconds: last.t, crashes: last.crashes,
      crash: hit && { t: hit.t, u: +hit.u.toFixed(1), s: +hit.s.toFixed(1), obstacle: hit.hit, speedBefore: +samples[first - 1].v.toFixed(2) },
      goingAgain: after && { t: after.t, u: +after.u.toFixed(1), s: +after.s.toFixed(1), v: +after.v.toFixed(2) },
      callsWhileSkiing: summary(samples.map((x) => x.calls)), end: { u: +last.u.toFixed(1), s: +last.s.toFixed(1) },
    };
    await writeFile(join(out, "steering.json"), JSON.stringify(samples));
    console.log(JSON.stringify(result.descent));
    assert.ok(hit, "it crashed into one of the off-piste's obstacles");
    assert.ok(lying, "down, it lies where it fell");
    assert.ok(after, "it got up and went on");
    assert.ok(last.u > OFF_OUT, "back onto the run below the off-piste");
  }
  assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
  assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
  await writeFile(join(out, "measurements.json"), JSON.stringify(result, null, 2));
}

/**
 * Skis put on anywhere on the mountain: flown to mid-mountain with real keys, K, and skied on to the
 * bottom; over the lift line beside the run, a click on "Put on skis" lands it on the run's edge; W takes
 * them off. No button indoors, at the lift base or on the lift.
 */
async function skiAnywhereEvidence({ browser, url, out, errors, failed }) {
  const area = new SkiArea(planBuilding([], [], []).bounds), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  /** A view standing `back` metres behind (u, s) on the run, looking down it, the eagle drawn ahead. */
  const view = (u, s, lift, pitch, back = 3.2) => { const p = runPoint(area, u, s), x = p.x - Math.sin(p.yaw) * back, z = p.z - Math.cos(p.yaw) * back; return { x, z, yaw: Math.atan2(Math.sin(p.yaw), -Math.cos(p.yaw)), pitch, lift }; };
  const frame = (u, s) => { const q = { u: 0, s: 0 }; runFrom(area, u, s, q); return q; };
  const result = { date: new Date().toISOString(), browser: await browser.version(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", runs: {} };
  const button = (page) => page.getByRole("button", { name: /Put on skis/ });
  const state = (page) => page.evaluate(() => { const k = window.__wilds.ski(), h = window.__wilds.skisHere(); return { skiing: k.skiing, riding: k.riding, descent: k.descent, run: k.run, ready: h.ready, moved: h.moved, eagle: h.eagle, calls: window.__wilds.read().calls }; });
  const open = async (name) => {
    const dir = join(out, name);
    await mkdir(dir, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir, size: { width: 1280, height: 720 } } });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url()); });
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    return { dir, context, page };
  };
  const posed = async (page, p) => {
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
    await page.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif, null, { timeout: 30000 });
    await delay(1200);
  };
  const shot = async (page, dir, frames, label, extra = {}) => { const path = join(dir, `${String(frames.length).padStart(3, "0")}-${label}.png`); await page.screenshot({ path }); frames.push({ label, path, ...extra }); return path; };

  // 1. Mid-mountain: no button indoors; from 30 m down the run, real Shift+↑ flies on down to about
  // 100 m, where the button is; K puts the skis on there, and the pilot skis on to the bottom.
  {
    const { dir, context, page } = await open("mid-mountain"), frames = [], samples = [], log = {};
    let held = null;
    try {
      log.indoorsButton = await button(page).count();
      assert.equal(log.indoorsButton, 0, "no button indoors");
      await posed(page, view(30, 2, 0.1, -0.2));
      await shot(page, dir, frames, "high-on-the-run");
      await page.keyboard.down("Shift"); await page.keyboard.down("ArrowUp");
      const flown = Date.now();
      for (;;) {
        const s = await state(page), at = frame(s.eagle.x, s.eagle.z);
        if (at.u >= 100) break;
        assert.ok(Date.now() - flown < 20000, "flew to mid-mountain");
        await delay(50);
      }
      await page.keyboard.up("ArrowUp"); await page.keyboard.up("Shift");
      await page.waitForFunction(() => window.__wilds.skisHere().ready, null, { timeout: 5000 });
      await delay(600);
      const before = await state(page);
      log.flewSeconds = (Date.now() - flown) / 1000;
      log.before = { eagle: before.eagle, inRunFrame: frame(before.eagle.x, before.eagle.z), moved: before.moved };
      await button(page).waitFor({ state: "visible", timeout: 3000 });
      log.buttonText = (await button(page).textContent()).trim();
      log.buttonTitle = await button(page).getAttribute("title");
      await shot(page, dir, frames, "button-mid-mountain");
      await page.keyboard.press("k");
      await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
      const started = Date.now();
      let nextFrame = 0.2;
      for (;;) {
        const t = (Date.now() - started) / 1000, s = await state(page);
        if (!s.skiing) break;
        const r = s.run;
        if (r && !log.start) {
          log.start = { from: s.descent.from, u: r.u, s: r.s, yaw: r.yaw, v: r.v, eagleFacing: before.eagle.yaw };
          log.buttonWhileSkiing = await button(page).count();
          log.pairWhileSkiing = await page.evaluate(() => window.__wilds.skis());
        }
        // A second or so standing, hands off, to see it set off by itself; then steered on, and let go
        // at the bottom, where hands off it stops (with no run-out brake, held keys skate it on).
        const k = r && t > 2.5 && r.u <= U_STOP - 12 ? pilot(area, r) : 0, key = k < 0 ? "a" : k > 0 ? "d" : null;
        if (key !== held) { if (held) await page.keyboard.up(held); if (key) await page.keyboard.down(key); held = key; }
        if (r) samples.push({ t: Math.round(t * 100) / 100, key, calls: s.calls, u: r.u, s: r.s, a: r.a, v: r.v, yaw: r.yaw, fallen: r.fallen, crashes: r.crashes, done: r.done });
        if (t >= nextFrame) { await shot(page, dir, frames, "skiing", r && { t: +t.toFixed(1), u: +r.u.toFixed(1), s: +r.s.toFixed(1), v: +r.v.toFixed(2) }); nextFrame = t < 2 ? t + 0.4 : t + 1.5; }
        assert.ok(t < 150, "it reaches the bottom");
        await delay(80);
      }
      await delay(800);
      await shot(page, dir, frames, "bottom");
      const end = samples.at(-1);
      Object.assign(log, { seconds: end.t, end: { u: end.u, s: end.s, done: end.done }, crashes: end.crashes, top: Math.max(...samples.map((x) => x.v)), callsWhileSkiing: summary(samples.map((x) => x.calls)), buttonAtTheBottom: await button(page).count() });
      const handsOff = samples.filter((x) => x.t <= 2.5);
      log.handsOffHeadingHeld = handsOff.every((x) => x.yaw === handsOff[0].yaw);
      assert.ok(log.start.from, "the skis went on where the eagle was, not at the pair");
      assert.ok(log.start.from.moved <= REACH && Math.abs(log.start.u - log.start.from.u) < 1 && log.start.u > 80 && log.start.u < START_LAST, `on at ${log.start.u.toFixed(1)} m down`);
      assert.equal(log.start.v, 0, "it stands where the skis went on");
      assert.equal(log.buttonWhileSkiing, 0, "no button while skiing");
      assert.equal(log.pairWhileSkiing, null, "the pair at the top is on the eagle's feet");
      assert.ok(log.handsOffHeadingHeld, "hands off, the heading held");
      assert.ok(end.u > RUN_LENGTH - 45, `reached the bottom (${end.u.toFixed(1)})`);
      await writeFile(join(dir, "steering.json"), JSON.stringify(samples));
    } finally {
      for (const k of [held, "ArrowUp", "Shift"]) if (k) await page.keyboard.up(k).catch(() => {});
      await page.close();
      log.video = await page.video().path();
      await context.close();
    }
    log.frames = frames;
    result.runs.midMountain = log;
    console.log(JSON.stringify({ ...log, frames: frames.length }));
  }

  // 2. High over the open snow beside the run (13 m past its left side): a real click on the button puts the skis on right
  // there (anywhere on the snow, founder 2026-12-21); W takes the skis off and the button is back. Over the meadow beside the
  // lower run the button puts them on at the nearest snow. At the lift base and on the lift there is none.
  {
    const { dir, context, page } = await open("beside-the-run"), frames = [], log = {};
    try {
      await posed(page, view(150, -LIMIT - 13, 0.55, -0.75));
      await page.waitForFunction(() => window.__wilds.skisHere().ready, null, { timeout: 5000 });
      const before = await state(page);
      log.before = { eagle: before.eagle, inRunFrame: frame(before.eagle.x, before.eagle.z), moved: before.moved };
      await button(page).waitFor({ state: "visible", timeout: 3000 });
      log.buttonTitle = await button(page).getAttribute("title");
      await shot(page, dir, frames, "button-over-the-lift-line");
      const box = await button(page).boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
      const clicked = Date.now();
      for (const t of [0.15, 0.35, 0.7, 1.5, 3]) { await delay(Math.max(0, t * 1000 - (Date.now() - clicked))); const s = await state(page); await shot(page, dir, frames, "landing", s.run && { t, u: +s.run.u.toFixed(1), s: +s.run.s.toFixed(1), v: +s.run.v.toFixed(2) }); }
      const s = await state(page);
      log.start = { from: s.descent.from };
      assert.ok(s.descent.from.s < leftAt(s.descent.from.u) - 5, `on beside the run (${s.descent.from.s.toFixed(2)})`);
      assert.ok(s.descent.from.moved < 0.05, `on right there (moved ${s.descent.from.moved.toFixed(2)} m)`);
      await page.keyboard.down("w"); await delay(150); await page.keyboard.up("w");
      await page.waitForFunction(() => !window.__wilds.ski().skiing, null, { timeout: 3000 });
      await page.waitForFunction(() => window.__wilds.skisHere().ready, null, { timeout: 5000 });
      log.buttonAfterW = await button(page).count();
      await shot(page, dir, frames, "skis-off-with-w");
      assert.equal(log.buttonAfterW, 1, "skis off on the mountain, the button is back");
      // Over the meadow beside the lower run (below the snow line): the button, for the nearest snow.
      await posed(page, view(230, -28, 0.55, -0.75));
      await page.waitForFunction(() => window.__wilds.skisHere().ready, null, { timeout: 5000 });
      log.meadow = await state(page).then((x) => ({ eagle: x.eagle, moved: x.moved }));
      await shot(page, dir, frames, "button-over-the-meadow");
      assert.ok(log.meadow.moved > 8 && log.meadow.moved <= REACH, `${log.meadow.moved?.toFixed(1)} m to the nearest snow`);
      // The lift base: no button; on a chair going up: none.
      await page.getByRole("button", { name: /Areas/ }).click();
      await page.getByRole("menuitem", { name: /Lift base/ }).click();
      await page.waitForFunction(() => window.__wilds.boardable(), null, { timeout: 15000 });
      await delay(800);
      log.buttonAtLiftBase = await button(page).count();
      await shot(page, dir, frames, "lift-base");
      const chair = await page.evaluate(() => window.__wilds.boardable());
      await page.mouse.click(chair.x, chair.y);
      await page.waitForFunction(() => window.__wilds.ski().riding, null, { timeout: 3000 });
      await delay(3000);
      log.buttonOnTheLift = await button(page).count();
      log.kOnTheLift = await page.keyboard.press("k").then(() => delay(300)).then(() => state(page)).then((x) => ({ riding: x.riding, skiing: x.skiing }));
      await shot(page, dir, frames, "on-the-lift");
      assert.equal(log.buttonAtLiftBase, 0, "no button at the lift base");
      assert.equal(log.buttonOnTheLift, 0, "no button on the lift");
      assert.ok(log.kOnTheLift.riding && !log.kOnTheLift.skiing, "K on the lift does nothing");
    } finally {
      await page.close();
      log.video = await page.video().path();
      await context.close();
    }
    log.frames = frames;
    result.runs.besideTheRun = log;
    console.log(JSON.stringify({ ...log, frames: frames.length }));
  }
  assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
  assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
  await writeFile(join(out, "anywhere.json"), JSON.stringify(result, null, 2));
}

/** Skiing down as the owl: up the lift, the skis at the top, the descent, the bottom; getting off; a video. */
/**
 * The legs pushing when slow ("stuck") and skiing onto the lift with the skis on ("lift"): each its
 * own webm, frames and samples of the steered state, the line and the ride; lift.json.
 */
async function skiLiftEvidence({ browser, url, out, errors, failed }) {
  const area = new SkiArea(planBuilding([], [], []).bounds);
  const unload = area.gripAt(area.line, placement()), dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
  const topPose = look([unload.x - dx * 3.2, unload.z - dz * 3.2], [unload.x + dx * 10, unload.z + dz * 10], -0.12);
  const result = { date: new Date().toISOString(), browser: await browser.version(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", runs: {} };
  const state = (page) => page.evaluate(() => { const k = window.__wilds.ski(); return { skiing: k.skiing, riding: k.riding, ridingSkis: k.ridingSkis, line: k.line, descent: k.descent, run: k.run, legs: { push: k.worn.push, stride: k.worn.stride, still: k.worn.still }, pair: window.__wilds.skis(), seconds: k.seconds }; });
  /** A view standing `back` metres behind (u, s) on the run, looking down it, the eagle drawn ahead. */
  const view = (u, s, lift, pitch, back = 3.2) => { const q = runPoint(area, u, s), x = q.x - Math.sin(q.yaw) * back, z = q.z - Math.cos(q.yaw) * back; return { x, z, yaw: Math.atan2(Math.sin(q.yaw), -Math.cos(q.yaw)), pitch, lift }; };
  const open = async (name, on = null) => {
    const dir = join(out, name);
    await mkdir(dir, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir, size: { width: 1280, height: 720 } } });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url()); });
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    if (on) {
      // On the run: K puts the skis on where the eagle stands.
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), view(on.u, on.s, 0.1, -0.2));
      await page.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif && window.__wilds.skisHere().ready, null, { timeout: 30000 });
      await delay(1500);
      await page.keyboard.press("k");
    } else {
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), topPose);
      await page.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif && window.__wilds.skis(), null, { timeout: 30000 });
      await delay(1500);
      const pair = await page.evaluate(() => window.__wilds.skis());
      await page.mouse.click(pair.x, pair.y);
    }
    await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
    return { dir, context, page, clicked: Date.now() };
  };
  const shot = async (page, dir, frames, label, extra = {}) => { const path = join(dir, `${String(frames.length).padStart(3, "0")}-${label}.png`); await page.screenshot({ path }); frames.push({ label, path, ...extra }); return path; };
  // A drag turns the view round the eagle; the wheel zooms (in for negative ticks).
  const drag = async (page, dx, dy = 0) => { await page.mouse.move(400, 400); await page.mouse.down(); for (let i = 1; i <= 10; i++) await page.mouse.move(400 + dx * i / 10, 400 + dy * i / 10); await page.mouse.up(); };
  const zoom = async (page, n) => { await page.mouse.move(640, 360); for (let i = 0; i < Math.abs(n); i++) { await page.mouse.wheel(0, n > 0 ? 200 : -200); await delay(60); } };
  const brief = (r) => r && { u: +r.u.toFixed(1), s: +r.s.toFixed(1), a: +r.a.toFixed(2), v: +r.v.toFixed(2), push: +r.push.toFixed(2), stride: +r.stride.toFixed(2), still: +r.still.toFixed(2), skid: +r.skid.toFixed(3), dig: +r.dig.toFixed(2), rim: r.rim, touch: r.touch, fallen: +r.fallen.toFixed(2), x: r.x, z: r.z, yaw: r.yaw, idle: r.idle };
  /** The key that holds the skis at `want` radians off the way down (D is positive). */
  const toward = (r, want) => (Math.abs(r.a - want) < 0.05 ? null : r.a < want ? "d" : "a");

  // 1. Stuck: on the gentle finish, steered along it as the founder would: wherever it is slow on
  // snow that should carry it, the legs push it on, it is never stuck and it reaches the run-out's
  // stop. (The old second run, D into the right side's stop, is gone with that stop: the groomed
  // band's sides no longer hold it; test/ski-free.browser.mjs records the stuck-then-skates-free clip.)
  for (const [name, on] of [["stuck-pushing", { u: 262, s: 13.5 }]]) {
    const { dir, context, page, clicked } = await open(name, on), frames = [], samples = [], log = { name, on };
    let held = null;
    try {
      await zoom(page, -2);
      let nextFrame = 0.3, stood = null;
      for (;;) {
        const t = (Date.now() - clicked) / 1000, s = await state(page), r = s.run;
        if (!s.skiing) { log.endedAt = +t.toFixed(1); break; }
        const key = !r || stood ? null : name === "stuck-pushing" ? (t > 1 ? (({ [-1]: "a", 1: "d" })[pilot(area, r)] ?? null) : null) : t > 1.5 ? toward(r, 0.9) : null;
        if (key !== held) { if (held) await page.keyboard.up(held); if (key) await page.keyboard.down(key); held = key; }
        if (r) samples.push({ t: +t.toFixed(2), key, ...brief(r) });
        if (r && name === "stuck-edge" && t > 2 && r.v === 0 && r.still > 0.9) stood ??= t;
        if (t >= nextFrame) { await shot(page, dir, frames, stood ? "standing-shuffle" : name === "stuck-pushing" ? "pushing-on" : "to-the-edge", { t: +t.toFixed(1), run: brief(r) }); nextFrame = t + (stood ? 0.5 : 0.4); }
        // Side on and up close while it pushes (or stands), a burst of frames to see the legs.
        const burst = name === "stuck-pushing" ? r && t > 4 && r.push > 0.6 : stood && t - stood > 1;
        if (burst && !log.sideOn) { log.sideOn = +t.toFixed(1); await drag(page, 380); await zoom(page, -1); for (let i = 0; i < 10; i++) { await shot(page, dir, frames, name === "stuck-pushing" ? "pushing-side" : "standing-side", { t: +((Date.now() - clicked) / 1000).toFixed(1) }); await delay(120); } await zoom(page, 1); await drag(page, -380); }
        if (stood && t - stood > 7) break;
        assert.ok(t < 60, `${name}: done in time`);
        await delay(60);
      }
    } finally {
      if (held) await page.keyboard.up(held).catch(() => {});
      await page.close();
      log.video = await page.video().path();
      await context.close();
    }
    const pushing = samples.filter((x) => x.push > 0.6), still = samples.filter((x) => x.still > 0.9);
    Object.assign(log, { samples: samples.length, pushingSamples: pushing.length, pushingSpeed: pushing.length ? { min: Math.min(...pushing.map((x) => x.v)), max: Math.max(...pushing.map((x) => x.v)) } : null, standingSamples: still.length, standingPushMax: still.length ? Math.max(...still.map((x) => x.push)) : null, standingMoved: still.length ? Math.hypot(still.at(-1).u - still[0].u, still.at(-1).s - still[0].s) : null, frames });
    await writeFile(join(dir, "steering.json"), JSON.stringify(samples));
    result.runs[name] = log;
    console.log(JSON.stringify({ ...log, frames: frames.length }));
    if (name === "stuck-pushing") {
      // On snow that should carry it (not braking for the run-out, not against an obstacle, down,
      // not at an edge's stop, pointed up the hill or skidding: the founder's stops and a turn's
      // braking), every moment it is slower than V_LEGS the legs push: after the effort's 0.25 s
      // ease-in, so where that has held for the last 0.4 s.
      // (The legs rest once the snow alone gives over half their push, 4.5 m/s²: so the check is on the slow half of V_LEGS, where the gentle finish gives less.)
      const SLOW_LEGS = 0.5;
      const carries = (x) => !(x.u >= U_STOP - STILL && x.idle >= 1.6) && x.touch < 0 && x.fallen <= 0 && !uphill(area, x) && pointingOut(area, x) <= 0 && Math.abs(Math.sin(x.skid)) < 0.25;
      let since = null, slowFrom = null, slowest = 0;
      const idle = [];
      for (const x of samples) {
        if (!(carries(x) && x.v < V_LEGS * SLOW_LEGS)) since = null; else since ??= x.t;
        if (since !== null && x.t - since >= 0.4 && x.push < 0.5) idle.push(x);
        // Never slower than STUCK_V for more than STUCK_FOR seconds while it should be going.
        if (carries(x) && x.v < STUCK_V) { slowFrom ??= x.t; slowest = Math.max(slowest, x.t - slowFrom); } else slowFrom = null;
      }
      Object.assign(log, { legsIdleWhenSlow: idle.length, longestSlow: +slowest.toFixed(2) });
      assert.deepEqual(idle.map((x) => `${x.t} s: ${x.v} m/s, push ${x.push}`), [], "slow (under half of V_LEGS) on snow that should carry it, the legs always push");
      assert.ok(slowest <= STUCK_FOR, `never below ${STUCK_V} m/s for over ${STUCK_FOR} s on snow that should carry it (longest ${slowest.toFixed(2)} s)`);
      // At the run-out's stop in good time (it took 20–25 s; the snow now carries it most of the way).
      const last = samples.at(-1);
      assert.ok(log.endedAt !== undefined && log.endedAt < 40 && last.u > U_STOP - STILL, `at the run-out (${last.u} m down) in ${log.endedAt} s`);
      // A floor, so the run still exercises the stride: from standing and on the apron the legs do
      // push, though since the physics of December 2026 the finish itself glides at about 5 m/s.
      assert.ok(pushing.length > 10, `the legs pushed in a stride for ${pushing.length} samples`);
    } else assert.ok(still.length > 40 && log.standingPushMax < 0.05 && log.standingMoved === 0, "at the edge's stop it stands, no push, not moving");
  }

  // 2. Lift: steered down the run, at the bottom A towards the lift into its line, onto a chair
  // with the skis on, up, and at the top off onto the pair's spot, steering on.
  {
    const { dir, context, page, clicked } = await open("lift"), frames = [], samples = [], log = {};
    let held = null;
    try {
      let nextFrame = 0.5, phase = "descent", since = Date.now(), closeUps = false;
      for (;;) {
        const t = (Date.now() - clicked) / 1000, s = await state(page), r = s.run;
        const was = phase;
        phase = s.skiing && s.line ? "line" : s.skiing && phase === "riding" ? "off" : s.skiing ? phase : s.riding ? "riding" : "done";
        if (phase !== was) { since = Date.now(); log[`${phase}At`] = +t.toFixed(1); }
        const inPhase = (Date.now() - since) / 1000;
        let key = null;
        if (phase === "descent" && r) key = r.u > U_STOP - 10 ? toward(r, -1.1) : (({ [-1]: "a", 1: "d" })[pilot(area, r)] ?? null);
        if (phase === "off" && r) key = inPhase > 1.5 && inPhase < 2.5 ? "a" : inPhase > 3.5 && inPhase < 5 ? "d" : inPhase > 5.5 ? (({ [-1]: "a", 1: "d" })[pilot(area, r)] ?? null) : null;
        if (key !== held) { if (held) await page.keyboard.up(held); if (key) await page.keyboard.down(key); held = key; }
        samples.push({ t: +t.toFixed(2), phase, key, skiing: s.skiing, riding: s.riding, ridingSkis: s.ridingSkis, pairShown: !!s.pair, run: phase === "riding" ? null : brief(r), legs: s.legs });
        if (phase === "line" && !log.line) log.line = { ...s.line, joinedRun: brief(r) };
        if (phase === "riding" && !log.ride) log.ride = { ridingSkis: s.ridingSkis, pairShown: !!s.pair };
        if (phase === "off" && !log.off) log.off = { from: s.descent?.from ?? null, run: brief(r), pairShown: !!s.pair };
        // Up close on the chair: the skis hanging from its feet, from the side and from behind.
        if (phase === "riding" && inPhase > 10 && !closeUps) {
          closeUps = true;
          await zoom(page, -3); await drag(page, 380); await delay(700); await shot(page, dir, frames, "riding-skis-side-close", { t: +t.toFixed(1) });
          await drag(page, 380); await delay(700); await shot(page, dir, frames, "riding-skis-front-close", { t: +t.toFixed(1) });
          await drag(page, 380); await delay(700); await shot(page, dir, frames, "riding-skis-other-side-close", { t: +t.toFixed(1) });
          await drag(page, 380); await zoom(page, 3); await delay(700);
        }
        const every = phase === "line" ? 0.6 : phase === "riding" ? (inPhase < 3 ? 0.5 : 6) : phase === "off" ? 0.5 : 1.5;
        if (t >= nextFrame) { await shot(page, dir, frames, phase, { t: +t.toFixed(1), run: phase === "riding" ? null : brief(r) }); nextFrame = t + every; }
        if (phase === "off" && inPhase > 9) break;
        assert.ok(phase !== "done", "from the line onto the lift, and off it on skis at the top");
        assert.ok(t < 260, "up the lift and off at the top in time");
        await delay(80);
      }
    } finally {
      if (held) await page.keyboard.up(held).catch(() => {});
      await page.close();
      log.video = await page.video().path();
      await context.close();
    }
    const riding = samples.filter((x) => x.phase === "riding"), line = samples.filter((x) => x.phase === "line");
    Object.assign(log, { samples: samples.length, ridingSamples: riding.length, ridingAllWithSkis: riding.every((x) => x.ridingSkis), pairShownWhileRiding: riding.some((x) => x.pairShown), linePushMax: Math.max(...line.map((x) => x.legs.push)), lineStillMax: Math.max(...line.map((x) => x.legs.still)), frames });
    await writeFile(join(dir, "steering.json"), JSON.stringify(samples));
    result.runs.lift = log;
    console.log(JSON.stringify({ ...log, frames: frames.length }));
    assert.ok(log.line, "skied into the lift line");
    assert.ok(riding.length > 50 && log.ridingAllWithSkis, "rode the lift with the skis on");
    assert.ok(!log.pairShownWhileRiding, "the pair at the top is hidden: it is on the eagle's feet");
    assert.ok(log.off && log.off.from === null && !log.off.pairShown, "off at the top on its skis, from the pair's spot, the pair still on its feet");
    assert.ok(log.linePushMax > 0.5, "skating up the line, the legs push");
  }
  assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
  assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
  await writeFile(join(out, "lift.json"), JSON.stringify(result, null, 2));
}

/** People skiing with keys only (test/ski-person.fixture.ts), in the real app: speed, turns, skid and every stuck moment. */
async function skiRealEvidence({ browser, url, out, errors, failed }) {
  const area = new SkiArea(planBuilding([], [], []).bounds);
  const unload = area.gripAt(area.line, placement()), dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  const topPose = { x: unload.x - dx * 3.2, z: unload.z - dz * 3.2, yaw: Math.atan2(dx * 13.2, -(dz * 13.2)), pitch: -0.12, lift: 0 };
  // [name, where the skis go on (null: a click on the pair; else K at u, s facing `facing` right of down the run), style, most seconds]
  const RUNS = [
    ["straight", { u: 0, s: -10, facing: 0 }, "straight", 18],
    ["turning", { u: 0, s: 0, facing: 0 }, "hard", 30],
    ["checking", null, "check", 40],
    ["moving-left-side", { u: 200, s: -6, facing: 0 }, "straight", 45],
    ["gentle-finish", { u: 262, s: 13, facing: 0 }, "hard", 45],
    ["pair-to-bottom", null, "careful", 90],
  ];
  const only = process.env.WILDS_REAL ? process.env.WILDS_REAL.split(",") : null;
  const label = process.env.WILDS_REAL_LABEL ?? "now";
  const result = { date: new Date().toISOString(), label, browser: await browser.version(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", method: "Keys only (page.keyboard A/D, K). The person reads __wilds.ski().run every ~70 ms and decides the key as test/ski-person.fixture.ts says; stuck = slower than 0.5 m/s for over 1 s while not lying after a crash.", runs: {} };
  const state = (page) => page.evaluate(() => { const k = window.__wilds.ski(); return { skiing: k.skiing, line: !!k.line, run: k.run }; });
  for (const [name, on, style, most] of RUNS) {
    if (only && !only.includes(name)) continue;
    const dir = join(out, name);
    await mkdir(dir, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir, size: { width: 1280, height: 720 } } });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url()); });
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    const samples = [], stuck = [], frames = [], log = { name, on, style };
    let held = null;
    try {
      await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
      await page.goto(`${url}/?wildsMeasure=1#/world`);
      await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
      if (on) {
        // Standing 3.2 m behind the spot, facing the way the skis are to point, K puts them on there.
        const q = runPoint(area, on.u, on.s), yaw = q.yaw - on.facing, x = q.x - Math.sin(yaw) * 3.2, z = q.z - Math.cos(yaw) * 3.2;
        await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), { x, z, yaw: Math.atan2(Math.sin(yaw), -Math.cos(yaw)), pitch: -0.2, lift: 0.1 });
        await page.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif && window.__wilds.skisHere().ready, null, { timeout: 30000 });
        await delay(1500);
        await page.keyboard.press("k");
      } else {
        await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), topPose);
        await page.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif && window.__wilds.skis(), null, { timeout: 30000 });
        await delay(1500);
        const pair = await page.evaluate(() => window.__wilds.skis());
        await page.mouse.click(pair.x, pair.y);
      }
      await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
      const clicked = Date.now(), memo = {};
      let slow = 0, lastT = 0, since = 99, nextFrame = 0;
      for (;;) {
        const t = (Date.now() - clicked) / 1000, s = await state(page), r = s.run;
        if (!s.skiing || s.line) { log.ended = s.line ? "lift line" : "done"; break; }
        if (!r) { await delay(30); continue; }
        const dt = t - lastT; lastT = t;
        since = r.fallen > 0 ? 0 : since + dt;
        if (r.v < STUCK_V && !r.done && r.fallen <= 0) slow += dt; else slow = 0;
        if (slow > STUCK_FOR && slow - dt <= STUCK_FOR) stuck.push({ t: +t.toFixed(2), u: +r.u.toFixed(1), s: +r.s.toFixed(1), a: +r.a.toFixed(2), why: stuckWhy(area, r, since) });
        if (slow > STUCK_FOR) stuck.at(-1).long = +slow.toFixed(2);
        const steer = STYLES[style](area, { r, t, slow, memo });
        const key = steer < 0 ? "a" : steer > 0 ? "d" : null;
        if (key !== held) { if (held) await page.keyboard.up(held); if (key) await page.keyboard.down(key); held = key; }
        samples.push({ t: +t.toFixed(2), key, u: +r.u.toFixed(2), s: +r.s.toFixed(2), a: +r.a.toFixed(3), v: +r.v.toFixed(2), turn: +r.turn.toFixed(2), skid: +(r.skid ?? 0).toFixed(3), push: +r.push.toFixed(2), fallen: +r.fallen.toFixed(2) });
        if (t >= nextFrame) { const path = join(dir, `${String(frames.length).padStart(3, "0")}.png`); await page.screenshot({ path }); frames.push({ t: +t.toFixed(1), path, v: +r.v.toFixed(2) }); nextFrame = t + 2; }
        if (t > most) { log.ended = "time"; break; }
        await delay(50);
      }
    } finally {
      if (held) await page.keyboard.up(held).catch(() => {});
      await page.close();
      log.video = await page.video().path();
      await context.close();
    }
    const vs = samples.map((x) => x.v);
    Object.assign(log, { seconds: samples.at(-1)?.t ?? 0, top: Math.max(0, ...vs), mean: vs.reduce((a, b) => a + b, 0) / Math.max(1, vs.length), stuck, frames: frames.length });
    await writeFile(join(dir, "samples.json"), JSON.stringify(samples));
    result.runs[name] = log;
    console.log(JSON.stringify(log));
  }
  assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
  assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
  await writeFile(join(out, `real-${label}.json`), JSON.stringify(result, null, 2));
}

async function skiDownEvidence({ browser, page, url, out, read, pose, shot, summary, errors, failed, baseline }) {
  const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
  const bounds = planBuilding([], [], []).bounds, area = new SkiArea(bounds), pair = pairAt(area);
  const unload = area.gripAt(area.line, placement()), dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  // As the owl sees it stepping off the lift: 3.2 m back down the line from the unload point, looking up it.
  const topPose = look([unload.x - dx * 3.2, unload.z - dz * 3.2], [unload.x + dx * 10, unload.z + dz * 10], -0.12);
  const m = Math.floor(RUN.length / 4) * 2, midPose = look([RUN[m], RUN[m + 1]], [RUN[m + 24], RUN[m + 25]], -0.3);
  const end = RUN.length - 2, bottomPose = look([RUN[end] + 4, RUN[end + 1] - 14], [BOTTOM.x, BOTTOM.z], -0.1);
  const skiState = () => page.evaluate(() => window.__wilds.ski?.() ?? null);
  const metrics = [], screenshots = {}, checks = {};
  const measure = async (label, seconds = 6) => {
    const frames = [];
    for (let i = 0; i < seconds * 10; i++) { frames.push(await read()); await delay(100); }
    const last = frames.at(-1), state = await skiState();
    const m = { label, position: last.position.map((v) => Math.round(v * 10) / 10), calls: summary(frames.map((f) => f.calls)), triangles: summary(frames.map((f) => f.triangles)), geometries: last.geometries, frameIntervalMs: summary(last.intervals.slice(-40)), frameCpuMs: summary(last.costs.slice(-40)), skiing: state?.skiing ?? null };
    metrics.push(m); console.log(JSON.stringify(m));
    return m;
  };
  if (!baseline) {
    // The in-world help says A and D steer on skis.
    await page.getByRole("button", { name: "Controls" }).click();
    checks.help = await page.getByRole("dialog", { name: "Office controls" }).innerText();
    assert.match(checks.help, /on skis\s*A\s*D\s*steer/);
    await page.getByRole("button", { name: "Controls" }).click();
  }
  await page.getByRole("button", { name: "Front door ↗" }).click();
  await delay(2500);
  // 1. The same fixed poses before and after: the top station as the lift lets you off, mid-run, the bottom.
  await pose(topPose);
  await page.waitForFunction(() => window.__wilds.ski().massif, null, { timeout: 30000 });
  await delay(1500);
  await measure("top-station-pose");
  screenshots.topPose = await shot(baseline ? "top-station-before" : "top-station");
  if (!baseline) {
    // The pair up close, from the side, to see it stands in the snow.
    // From 5 m down the line, aimed a little to its side so the owl (drawn ahead) doesn't hide it.
    await pose(look([pair.x - dx * 5, pair.z - dz * 5], [pair.x + dz * 1.8, pair.z - dx * 1.8], 0));
    screenshots.pairClose = await shot("skis-close-up");
  }
  await pose(midPose);
  await measure("mid-run-pose");
  await pose(bottomPose);
  await measure("bottom-pose");
  if (baseline) return finish();
  // 2. Up the lift for real: a click on a chair that can be boarded, from beside the base station.
  await pose(look([-112, 176], [-150, 232], -0.02));
  await boardAChair(page);
  // The whole ride, untouched: renderer.info, the last frame interval and CPU time every 100 ms.
  const rideStart = Date.now(), riding = [];
  for (;;) {
    const f = await page.evaluate(() => { const r = window.__wilds.read(); return { riding: !!window.__wilds.ski().riding, calls: r.calls, triangles: r.triangles, interval: r.intervals.at(-1), cost: r.costs.at(-1) }; });
    if (!f.riding) break;
    riding.push(f);
    assert.ok(Date.now() - rideStart < 150000, "the ride ends at the top");
    await delay(100);
  }
  checks.liftSeconds = (Date.now() - rideStart) / 1000;
  const ride = { label: "riding-the-lift", samples: riding.length, calls: summary(riding.map((f) => f.calls)), triangles: summary(riding.map((f) => f.triangles)), frameIntervalMs: summary(riding.map((f) => f.interval)), frameCpuMs: summary(riding.map((f) => f.cost)) };
  metrics.push(ride); console.log(JSON.stringify(ride));
  await delay(1500);
  // 3. The skis, waiting just ahead of the unload point, in the middle of the view as the owl steps
  // off: the exact arrival view, untouched.
  const waiting = await page.evaluate(() => window.__wilds.skis());
  assert.ok(waiting, "the skis are in view right after stepping off the lift");
  checks.arrivalSkisOnScreen = waiting;
  assert.ok(Math.abs(waiting.x - 720) < 200 && waiting.y > 180 && waiting.y < 640, `in the middle of the arrival view (${waiting.x}, ${waiting.y})`);
  for (const dy of [-70, 0, 70]) assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, { x: waiting.x, y: waiting.y + dy }), "CANVAS", "the whole pair clear of the header and the panels");
  screenshots.arrival = await shot("arrival-view");
  await measure("top-after-lift-skis-waiting");
  await page.mouse.click(waiting.x, waiting.y);
  const started = Date.now();
  await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
  const descent = (await skiState()).descent;
  checks.descent = descent;
  // 4. All the way down, steered with real A and D from 1.5 s after the click (just under way from
  // the pair): on the snow, the camera out of it, clear of the skiers;
  // shots of a left and a right carve from the default ski camera, mid-run and the stop.
  const frames = [], steering = [];
  let least = Infinity, snow = Infinity, camera = Infinity, last = null, held = null, steered = null;
  for (;;) {
    const t = (Date.now() - started) / 1000, key = steerAt(t, last?.run);
    if (key !== held) { if (held) await page.keyboard.up(held); if (key) await page.keyboard.down(key); held = key; }
    const f = await page.evaluate(() => { const r = window.__wilds.read(), s = window.__wilds.ski(); return { position: r.position, calls: r.calls, triangles: r.triangles, interval: r.intervals.at(-1), cost: r.costs.at(-1), skiing: s.skiing, worn: s.worn, skiers: s.skiers, run: s.run }; });
    if (!f.skiing) break;
    frames.push(f); last = f;
    if (f.run) { steered ??= t; steering.push({ t, key, s: f.run.s, u: f.run.u, a: f.run.a, v: f.run.v, skid: f.run.skid }); }
    snow = Math.min(snow, f.worn.y - ground(f.worn.x, f.worn.z, bounds));
    camera = Math.min(camera, f.position[1] - ground(f.position[0], f.position[2], bounds));
    for (const k of f.skiers) if (k.kind !== 2) least = Math.min(least, Math.hypot(k.x - f.worn.x, k.z - f.worn.z));
    if (!screenshots.leftCarve && key === "a" && t > STEER[2][0] + 1.2 && f.run) screenshots.leftCarve = await shot("steer-left-carve");
    if (!screenshots.fromPair && key === "a" && t > STEER[0][0] + 0.8) screenshots.fromPair = await shot("steer-from-the-pair");
    if (!screenshots.rightCarve && key === "d" && t > STEER[1][0] + 1.4) screenshots.rightCarve = await shot("steer-right-carve");
    if (!screenshots.mid && f.run?.u > 150) screenshots.mid = await shot("owl-skiing-mid-run");
    if (!screenshots.stopping && f.run?.u > U_STOP - STILL && f.run.idle >= 1.6 && f.run.v < 0.8) screenshots.stopping = await shot("steer-stop-at-bottom");
    assert.ok(t < 200, "the descent ends");
    await delay(100);
  }
  if (held) await page.keyboard.up(held);
  await writeFile(join(out, "steering.json"), JSON.stringify(steering));
  // Steering began at the click: no wait and no glide.
  checks.steeringStartedSeconds = { afterClick: steered, steersAfterClick: descent.steers - descent.since };
  assert.ok(steered !== null && steered < 0.5 && descent.steers === descent.since, `steering from the click (the first state ${steered?.toFixed(2)} s after it)`);
  // Each held key turned the skis its way and swung the way the eagle goes (the skis' heading less
  // the skid) its way: A to the left, D to the right. How far across the run that carried it is
  // recorded, not asserted: it depends on where the skiers are (the eagle slides aside from them)
  // and, at the pair's 8–9 m/s, a 1.6 s hold still skids across its old line for most of the hold
  // (the edges grip 4.5 m/s², so the way it goes swings about 0.5 rad/s). The swing of the way it
  // goes is the skiers' phase's no more: offline, from 160 skier clocks, every hold swung it at
  // least 0.83 rad its way.
  checks.steered = STEER.map(([from, to, key]) => {
    const during = steering.filter((x) => x.t >= from && x.t <= to + 1), sign = key === "a" ? -1 : 1;
    const back = during.length ? sign * Math.min(...during.map((x) => sign * x.s)) : 0;
    return { key, from, to, turned: during.length ? sign * (Math.max(...during.map((x) => sign * x.a)) - sign * during[0].a) : 0, swung: during.length ? sign * Math.max(...during.map((x) => sign * (x.a - x.skid - (during[0].a - during[0].skid)))) : 0, back, end: during.at(-1)?.s, across: during.length ? during.at(-1).s - back : 0 };
  });
  for (const m of checks.steered) {
    const way = m.key === "a" ? "left" : "right", sign = m.key === "a" ? -1 : 1;
    assert.ok(sign * m.turned > 0.8, `${m.key.toUpperCase()} turned the skis ${way} (${m.turned.toFixed(2)} rad)`);
    assert.ok(sign * m.swung > 0.5, `${m.key.toUpperCase()} swung the way the eagle goes ${way} (${m.swung.toFixed(2)} rad)`);
  }
  checks.steeredAcrossMetres = { least: Math.min(...steering.map((x) => x.s)), most: Math.max(...steering.map((x) => x.s)) };
  checks.topSpeed = Math.max(...steering.map((x) => x.v));
  checks.descentSeconds = (Date.now() - started) / 1000;
  checks.skisAboveSnowMinMetres = snow; checks.cameraAboveSnowMinMetres = camera; checks.nearestSkierMetres = least;
  checks.stoppedFromBaseStationMetres = Math.hypot(last.worn.x - BOTTOM.x, last.worn.z - BOTTOM.z);
  const during = { label: "descending", samples: frames.length, calls: summary(frames.map((f) => f.calls)), triangles: summary(frames.map((f) => f.triangles)), frameIntervalMs: summary(frames.map((f) => f.interval)), frameCpuMs: summary(frames.map((f) => f.cost)) };
  metrics.push(during); console.log(JSON.stringify(during), JSON.stringify(checks));
  assert.ok(snow > -0.01, "the skis are never under the snow");
  assert.ok(camera >= 0.5, "the camera is never in the snow");
  assert.ok(least >= 2.8, `never through a skier (${least.toFixed(2)} m)`);
  // Let go at the bottom it ploughs only once the snow no longer pulls it on (steer.ARRIVED), so it
  // rolls on a little further than when it ploughed anywhere below u 277: within 40 m, as test/steer.test.ts.
  assert.ok(checks.stoppedFromBaseStationMetres < 40, `stops at the bottom, by the base station (${checks.stoppedFromBaseStationMetres.toFixed(1)} m)`);
  await delay(2500);
  screenshots.bottom = await shot("owl-arrived-at-bottom");
  await measure("bottom-after-descent");
  // 5. Getting off: skis on again at the top, then W; the skis are back at the top, the owl at its usual height.
  await pose(topPose);
  const again = await page.evaluate(() => window.__wilds.skis());
  assert.ok(again, "the pair is back at the top after the descent");
  await page.mouse.click(again.x, again.y);
  await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
  await delay(5000);
  await page.keyboard.down("w"); await delay(120); await page.keyboard.up("w");
  await page.waitForFunction(() => !window.__wilds.ski().skiing, null, { timeout: 2000 });
  await delay(2500);
  const settled = (await read()).position;
  checks.eyeAfterGettingOff = settled[1] - ground(settled[0], settled[2], bounds);
  assert.ok(Math.abs(checks.eyeAfterGettingOff - 2.8) < 0.5, `eases back to its usual height (${checks.eyeAfterGettingOff.toFixed(2)} m)`);
  await pose(topPose);
  assert.ok(await page.evaluate(() => window.__wilds.skis()), "the pair is back at the top after getting off");
  checks.pair = pair;
  // 6. The owl up close, each in its own short video: seated on the chair, then on its skis.
  if (process.env.WILDS_OWL !== "0") {
    await owlCloseUp("owl-seated", async ({ page, shot, drag, zoom, poseAt }) => {
      await poseAt(look([-112, 176], [-150, 232], -0.02));
      await boardAChair(page);
      // Mid-blend: wings folding, legs coming forward, gliding onto the seat.
      await delay(250); screenshots.boarding = await shot("owl-boarding-mid-blend");
      await delay(3500); screenshots.seatedBehind = await shot("owl-seated-behind");
      await drag(393); await delay(800); screenshots.seatedSide = await shot("owl-seated-side");
      await zoom(-4); await delay(800); screenshots.seatedSideClose = await shot("owl-seated-side-close");
      await drag(-393); await delay(800); screenshots.seatedBehindClose = await shot("owl-seated-behind-close");
      await drag(-393); await drag(0, -100); await delay(800); screenshots.seatedOtherSideClose = await shot("owl-seated-other-side-close");
      await zoom(4); await delay(800);
      // Getting off with a movement key, mid-blend.
      await page.keyboard.down("w"); await delay(60); await page.keyboard.up("w");
      await delay(200); screenshots.unboarding = await shot("owl-getting-off-the-chair-mid-blend");
      assert.ok(!(await page.evaluate(() => window.__wilds.ski().riding)), "W got the owl off");
      await delay(1500);
    });
    await owlCloseUp("owl-skiing", async ({ page, shot, drag, zoom, poseAt }) => {
      await poseAt(topPose);
      await page.waitForFunction(() => window.__wilds.skis(), null, { timeout: 30000 });
      const p = await page.evaluate(() => window.__wilds.skis());
      await page.mouse.click(p.x, p.y);
      await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
      // Clicking in, mid-blend: boots and longer legs growing in, the pair already on its feet. (The
      // camera, standing back from the owl, may pass through the top station's parts for a moment.)
      await delay(200); screenshots.skisOn = await shot("owl-clicking-in-mid-blend");
      // Standing at the top (the view turns to face down the run meanwhile): boots, bindings and
      // skis up close from behind and a little above.
      await delay(250); screenshots.skisOnLater = await shot("owl-clicking-in-later");
      await delay(350); await zoom(-3); await drag(0, 120); await delay(800); screenshots.bootClose = await shot("owl-boots-bindings-skis-close");
      await drag(0, -120); await zoom(3);
      // Under way, straight down hands off (it stops at the first edge about 10 s in): behind, from
      // the side, and both up close and a little above.
      await delay(1500);
      screenshots.carveBehind = await shot("owl-carving-behind");
      await drag(393); await delay(300); screenshots.carveSide = await shot("owl-carving-side");
      await zoom(-3); await drag(0, 80); await delay(600); screenshots.carveSideClose = await shot("owl-carving-side-close");
      await drag(-393); await delay(600); screenshots.carveBehindClose = await shot("owl-carving-behind-close");
      await drag(0, -80); await zoom(3);
      await page.keyboard.down("w"); await delay(60); await page.keyboard.up("w");
      await delay(200); screenshots.skisOff = await shot("owl-skis-off-mid-blend");
      assert.ok(!(await page.evaluate(() => window.__wilds.ski().skiing)), "W took the skis off");
      await delay(1500);
    });
  }
  // 7. A short real-time video of a descent from the top station.
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir: out, size: { width: 1280, height: 720 } } });
  const video = await context.newPage();
  try {
    await video.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await video.goto(`${url}/?wildsMeasure=1#/world`);
    await video.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    await video.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), topPose);
    await video.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif && window.__wilds.skis(), null, { timeout: 30000 });
    await delay(1500);
    const p = await video.evaluate(() => window.__wilds.skis());
    await video.mouse.click(p.x, p.y);
    // Steered the same way as the measured descent, from the click, for 38 s of it.
    const begun = Date.now();
    let held = null;
    while (Date.now() - begun < 38000) {
      const key = steerAt((Date.now() - begun) / 1000, await video.evaluate(() => window.__wilds.ski().run));
      if (key !== held) { if (held) await video.keyboard.up(held); if (key) await video.keyboard.down(key); held = key; }
      await delay(50);
    }
    if (held) await video.keyboard.up(held);
  } finally {
    await video.close();
    screenshots.video = await video.video().path();
    await context.close();
  }
  return finish();
  /** The key held this many seconds after steering began: A, D, A, D, then back round to point down the run (with the run's state) and hands off. */
  function steerAt(t, run) { return STEER.find(([from, to]) => t >= from && t < to)?.[2] ?? (t > STEER.at(-1)[1] + 1 ? homeward(run) : null); }
  /** A real click on a chair that can be boarded. The chairs move, so one may have gone past the point by the time the click lands: try again with a fresh point. */
  async function boardAChair(on) {
    for (let attempt = 0; attempt < 5; attempt++) {
      let chair = null;
      for (let i = 0; i < 100 && !chair; i++) { chair = await on.evaluate(() => window.__wilds.boardable()); if (!chair) await delay(200); }
      assert.ok(chair, "a chair that can be boarded is in view at the base");
      await on.mouse.click(chair.x, chair.y);
      try { await on.waitForFunction(() => window.__wilds.ski().riding, null, { timeout: 1500 }); checks.boardingClicks = attempt + 1; return; } catch {}
    }
    assert.fail("a click on a chair boards it");
  }
  /** A fresh page in a fresh context recording `name`.webm, with its own camera helpers. */
  async function owlCloseUp(name, run) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, recordVideo: { dir: out, size: { width: 1440, height: 1000 } } });
    const p = await context.newPage();
    const pageErrors = [];
    p.on("pageerror", (e) => pageErrors.push(e.message));
    try {
      await p.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
      await p.goto(`${url}/?wildsMeasure=1#/world`);
      await p.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
      await run({
        page: p,
        shot: async (file) => { const path = join(out, `${file}.png`); await p.screenshot({ path }); return path; },
        // A drag turns the view round the owl; the wheel zooms (in for negative ticks).
        drag: async (dx, dy = 0) => { await p.mouse.move(400, 500); await p.mouse.down(); for (let i = 1; i <= 10; i++) await p.mouse.move(400 + dx * i / 10, 500 + dy * i / 10); await p.mouse.up(); },
        zoom: async (n) => { await p.mouse.move(720, 500); for (let i = 0; i < Math.abs(n); i++) { await p.mouse.wheel(0, n > 0 ? 200 : -200); await delay(60); } },
        poseAt: async (at) => {
          await p.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), at);
          await p.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif, null, { timeout: 30000 });
          await delay(1500);
        },
      });
    } finally {
      await p.close();
      screenshots[`${name}Video`] = await p.video().path();
      await context.close();
    }
    assert.deepEqual(pageErrors, [], `${name}: no page errors`);
  }
  async function finish() {
    assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
    assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
    const result = { date: new Date().toISOString(), browser: await browser.version(), viewport: "1440x1000 DPR 1", renderer: "Chromium headless, ANGLE Metal", baseline, method: "Built production UI; empty scratch office, Building layout. Fixed poses: 60 samples of renderer.info over 6 s (median/p95/max), frame intervals and CPU frame times of the last 40 paced frames. Riding the lift and descending: one sample of renderer.info, the last frame interval and CPU time every 100 ms for the whole ride and the whole descent.", metrics, checks, screenshots };
    await writeFile(join(out, baseline ? "measurements-before.json" : "measurements.json"), JSON.stringify(result, null, 2));
  }
}

/**
 * The Areas menu beside Front door, on a fresh page each (the first before the wilds have loaded):
 * by keyboard to the mountain, arriving only once its land is drawn, one real click on the skis
 * skiing down; by mouse to the lift base while skiing, a click on a chair riding up; Front door
 * from the lift; and at phone width by touch. Screenshots of the menu and of each arrival.
 */
async function areasEvidence({ browser, url, out, errors, failed }) {
  const checks = {}, screenshots = {};
  const open = async (viewport, extra = {}) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1, ...extra });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url()); });
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    return { context, page };
  };
  const shot = async (page, name) => { const path = join(out, `${name}.png`); await page.screenshot({ path }); return (screenshots[name] = path); };
  const camera = (page) => page.evaluate(() => window.__wilds?.read().position ?? null);
  /** Waits for the cover to go and come back off; returns ms from `since` until the view is shown again. */
  const arrive = async (page, since) => {
    await page.waitForSelector(".world-cover.on", { timeout: 2000 });
    await page.waitForSelector(".world-cover:not(.on)", { timeout: 15000 });
    const ms = Date.now() - since;
    const state = await page.evaluate(() => { const r = window.__wilds.read(), s = window.__wilds.ski(); return { pending: r.pending, chunks: r.chunks, position: r.position, massif: s.massif, lift: s.lift, riding: s.riding, skiing: s.skiing }; });
    assert.equal(state.pending, 0, "every resident chunk is drawn when the view comes back");
    assert.equal(state.chunks, 81);
    await delay(300); // the fade back in
    return { ms, ...state };
  };
  const near = (position, [x, z], m = 3) => Math.hypot(position[0] - x, position[2] - z) < m;
  const area = (id) => AREAS.find((a) => a.id === id).place(planBuilding([], [], []));

  // 1. Desktop, by keyboard, before the wilds have loaded: Tab-free focus on the button, down arrow opens on the first place.
  const desk = await open({ width: 1440, height: 1000 });
  try {
    const { page } = desk;
    const button = page.getByRole("button", { name: "Areas ▾" });
    await button.waitFor();
    checks.wildsLoadedBeforeChoosing = await page.evaluate(() => !!window.__wilds);
    await button.focus();
    await page.keyboard.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "Areas" });
    await menu.waitFor();
    checks.menuItems = await page.getByRole("menuitem").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    assert.deepEqual(checks.menuItems, ["The office", "Front door", "The mountain", "Lift base"]);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "The office");
    // Escape closes it, back on the button, and nothing else.
    await page.keyboard.press("Escape");
    assert.equal(await menu.count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Areas ▾");
    await page.keyboard.press("Enter");
    await menu.waitFor();
    const before = await camera(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "The mountain");
    await delay(400);
    const after = await camera(page);
    if (before && after) assert.deepEqual(after, before, "the arrows in the menu do not fly the eagle");
    await shot(page, "areas-menu");
    const chose = Date.now();
    await page.keyboard.press("Enter");
    const mountain = await arrive(page, chose);
    const want = area("mountain");
    assert.ok(near(mountain.position, want.pos), `at the mountain place: ${mountain.position}`);
    assert.equal(mountain.massif, true, "the far massif is drawn on arrival");
    checks.mountain = mountain;
    await shot(page, "arrive-mountain");
    // One step to ski: a real click on the waiting skis.
    const skis = await page.evaluate(() => window.__wilds.skis());
    assert.ok(skis, "the waiting skis are in view on arrival");
    await page.mouse.click(skis.x, skis.y);
    await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 2000 });
    await delay(2500);
    await shot(page, "mountain-skiing");
    // 2. By mouse, while skiing: the lift base. The skis come off; a chair is a click away.
    await page.getByRole("button", { name: "Areas ▾" }).click();
    const toBase = Date.now();
    await page.getByRole("menuitem", { name: "Lift base" }).click();
    const base = await arrive(page, toBase);
    assert.equal(base.skiing, false, "the skis come off");
    assert.ok(near(base.position, area("lift-base").pos), `at the lift base: ${base.position}`);
    checks.liftBase = base;
    await shot(page, "arrive-lift-base");
    let rode = false;
    for (let attempt = 0; attempt < 5 && !rode; attempt++) {
      let chair = null;
      for (let i = 0; i < 100 && !chair; i++) { chair = await page.evaluate(() => window.__wilds.boardable()); if (!chair) await delay(200); }
      assert.ok(chair, "a chair that can be boarded is in view at the lift base");
      await page.mouse.click(chair.x, chair.y);
      rode = await page.waitForFunction(() => window.__wilds.ski().riding, null, { timeout: 1500 }).then(() => true, () => false);
    }
    assert.ok(rode, "a click on a chair at the lift base rides up");
    await delay(3000);
    // 3. Front door from the lift: off the chair, inside the open door facing out.
    const toDoor = Date.now();
    await page.getByRole("button", { name: "Front door ↗" }).click();
    const door = await page.waitForSelector(".world-cover.on", { timeout: 2000 }).then(async () => { await page.waitForSelector(".world-cover:not(.on)", { timeout: 15000 }); return { ms: Date.now() - toDoor, position: await camera(page), riding: await page.evaluate(() => window.__wilds.ski().riding) }; });
    assert.equal(door.riding, false, "Front door gets the eagle off the lift");
    assert.ok(near(door.position, area("front-door").pos, 0.5), `inside the front door: ${door.position}`);
    checks.frontDoorFromLift = door;
    await delay(400);
    await shot(page, "arrive-front-door");
    // From the door, the office is near: it flies (no cover).
    await page.getByRole("button", { name: "Areas ▾" }).click();
    await page.getByRole("menuitem", { name: "The office" }).click();
    await delay(150);
    checks.officeFromDoorCovered = await page.locator(".world-cover.on").count() > 0;
    assert.equal(checks.officeFromDoorCovered, false, "near places fly");
    await delay(1500);
    assert.ok(near(await camera(page), area("office").pos, 0.5));
  } finally {
    await desk.context.close();
  }

  // 4. Phone width, by touch: the menu fits, the mountain arrives.
  const phone = await open({ width: 390, height: 844 }, { hasTouch: true, isMobile: true });
  try {
    const { page } = phone;
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    await page.getByRole("button", { name: "Areas ▾" }).tap();
    const box = await page.getByRole("menu", { name: "Areas" }).boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844, `menu on screen: ${JSON.stringify(box)}`);
    checks.phoneMenu = box;
    await shot(page, "areas-menu-phone");
    const chose = Date.now();
    await page.getByRole("menuitem", { name: "The mountain" }).tap();
    checks.phoneMountain = await arrive(page, chose);
    await shot(page, "arrive-mountain-phone");
  } finally {
    await phone.context.close();
  }
  assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
  assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
  const result = { date: new Date().toISOString(), browser: await browser.version(), renderer: "Chromium headless, ANGLE Metal", checks, screenshots };
  await writeFile(join(out, "areas.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}

/**
 * Flying by keyboard alone, as the founder asked: ↑/↓ along the eagle's nose, W/S tilt it, A/D
 * turn. From the front door to the top station and down onto the snow, never touching the mouse.
 */
async function flyEvidence({ browser, url, out, errors, failed }) {
  const bounds = planBuilding([], [], []).bounds, wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const EYE = 2.8, target = TOP;
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir: out, size: { width: 1280, height: 720 } } });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url()); });
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const frames = [], samples = [], steps = [], held = new Set();
  const started = Date.now(), t = () => (Date.now() - started) / 1000;
  let lastFrame = 0;
  const shot = async (label) => { const path = join(out, `${String(frames.length).padStart(3, "0")}-${label}.png`); await page.screenshot({ path }); frames.push({ t: t(), label, path }); lastFrame = t(); return path; };
  const hold = async (...want) => {
    for (const k of [...held]) if (!want.includes(k)) { await page.keyboard.up(k); held.delete(k); }
    for (const k of want) if (!held.has(k)) { await page.keyboard.down(k); held.add(k); }
  };
  const read = async () => {
    const s = await page.evaluate(() => { const r = window.__wilds.read(), h = window.__wilds.skisHere(); return { position: r.position, eagle: h.eagle }; });
    const [x, y, z] = s.position, under = ground(x, z, bounds);
    const sample = { t: t(), x, y, z, above: y - under, heading: s.eagle.yaw, toTarget: Math.hypot(target.x - x, target.z - z), keys: [...held] };
    samples.push(sample);
    if (t() - lastFrame >= 1.5) await shot("flying");
    return sample;
  };
  const step = (name, extra = {}) => { const s = samples.at(-1); steps.push({ name, t: t(), at: s && { x: s.x, z: s.z, above: s.above }, ...extra }); console.log(JSON.stringify(steps.at(-1))); };
  /** A or D, whichever turns the eagle towards the target (A turns it left: its heading, atan2(dx, dz), grows). */
  const turnKey = (s) => { const err = wrap(Math.atan2(target.x - s.x, target.z - s.z) - s.heading); return Math.abs(err) < 0.04 ? null : err > 0 ? "a" : "d"; };
  try {
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    // The help says what the keys do now (opened by keyboard: Tab to the button, Enter).
    const controls = page.getByRole("button", { name: "Controls" });
    await controls.focus(); await page.keyboard.press("Enter");
    const help = await page.getByRole("dialog", { name: "Office controls" }).innerText();
    assert.match(help, /↑\s*↓\s*fly forward and back, the way the eagle points/);
    assert.match(help, /W\s*S\s*nose up and down/);
    assert.match(help, /A\s*D\s*or\s*←\s*→\s*turn/);
    assert.match(help, /on skis\s*A\s*D\s*steer/);
    await shot("controls-help");
    await page.keyboard.press("Escape");
    await controls.evaluate((el) => el.blur());
    // Front door by keyboard as well.
    const door = page.getByRole("button", { name: "Front door ↗" });
    await door.focus(); await page.keyboard.press("Enter");
    await door.evaluate((el) => el.blur());
    await delay(2200);
    let s = await read();
    await shot("at-the-door");
    step("at the door", { heading: s.heading });
    // 1. Out of the door along the ground with Shift+↑: the nose is level, so it stays on the ground.
    await hold("Shift", "ArrowUp");
    const doorZ = s.z;
    while ((s = await read()).z < doorZ + 18) { assert.ok(t() < 60, "walked out"); await delay(50); }
    assert.ok(samples.filter((x) => x.z > doorZ + 4).every((x) => Math.abs(x.above - EYE) < 0.6), "a level nose keeps the eagle on the ground");
    await hold();
    step("outside, on the ground");
    // 2. W tilts the nose up, then ↑ with B takes off and climbs.
    await hold("w"); await delay(700); await hold();
    await read(); await shot("nose-up");
    step("nose up with W");
    await hold("ArrowUp", "b");
    const lifted = t();
    while ((s = await read()).above < EYE + 6) { assert.ok(t() - lifted < 10, "took off"); await delay(50); }
    await shot("took-off");
    step("took off with ↑ and B");
    // 3. A turns it away left for a moment (it banks into the turn), then A or D turn it towards the
    // top station; 4. ↑ flies on there, W and S keeping it about 28 m over the land as it rises.
    await hold("ArrowUp", "b", "a"); await delay(800);
    await read(); await shot("banking-left-with-a");
    await delay(500);
    step("turned left with A");
    const turns = new Set(["a"]);
    for (;;) {
      s = await read();
      const dist = s.toTarget;
      // Start down once a glide at about 0.5 rad would meet the ground short of the target.
      if (dist < Math.max(90, (s.above - EYE) / Math.tan(0.5) * 0.9)) break;
      const key = turnKey(s);
      if (key) turns.add(key);
      // The climb angle flown over the last ~0.4 s, against the one that heads for 28 m up.
      const back = samples.findLast((x) => x.t < s.t - 0.4) ?? samples[0];
      const climb = Math.atan2(s.y - back.y, Math.hypot(s.x - back.x, s.z - back.z) || 1e-6);
      const want = Math.max(-0.35, Math.min(0.45, (28 - s.above) * 0.04));
      const pitchKey = climb < want - 0.08 ? "w" : climb > want + 0.08 ? "s" : null;
      await hold("ArrowUp", "b", ...(key ? [key] : []), ...(pitchKey ? [pitchKey] : []));
      if (key === "d" && !steps.some((x) => x.name === "turning back with D")) { step("turning back with D"); await delay(500); await read(); await shot("banking-right-with-d"); }
      assert.ok(t() < 120, "reached the mountain");
      await delay(50);
    }
    assert.ok(turns.has("a") && turns.has("d"), "turned with A and D");
    const high = Math.max(...samples.map((x) => x.above));
    await shot("over-the-mountain");
    step("near the top station", { highestAboveGround: high });
    // 5. S tips the nose down; ↑ dives towards the station, the boost let go low down, and lands.
    await hold("s", "ArrowUp", "b"); await delay(1300); await hold("ArrowUp", "b");
    await read(); await shot("nose-down");
    step("nose down with S");
    const diving = t();
    for (;;) {
      s = await read();
      if (Math.abs(s.above - EYE) < 0.35 && samples.slice(-4).every((x) => Math.abs(x.above - EYE) < 0.35)) break;
      const key = turnKey(s);
      await hold(...(s.above > EYE + 18 ? ["ArrowUp", "b"] : ["Shift", "ArrowUp"]), ...(key && s.toTarget > 25 ? [key] : []));
      assert.ok(t() - diving < 60, "landed");
      await delay(50);
    }
    await hold();
    s = await read();
    step("landed", { toTopStation: s.toTarget });
    await delay(1500);
    await read(); await shot("landed");
    const lowest = Math.min(...samples.filter((x) => x.t > lifted).map((x) => x.above));
    assert.ok(high > 20, `climbed well clear of the ground (${high.toFixed(1)} m)`);
    assert.ok(lowest > EYE - 0.6, `never below its height over the ground (${lowest.toFixed(2)} m)`);
    assert.ok(s.toTarget < 120, `landed near the top station (${s.toTarget.toFixed(0)} m)`);
    assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
    assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
    await writeFile(join(out, "fly.json"), JSON.stringify({ date: new Date().toISOString(), browser: await browser.version(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", method: "Keyboard only (page.keyboard; the mouse is never used): Controls and Front door by focus + Enter, then ↑/W/S/A/D/B/Shift. Samples every ~50 ms from __wilds (camera position, eagle heading) and the land's own ground().", highestAboveGround: high, lowestAboveGroundAfterTakeoff: lowest, landedFromTopStation: s.toTarget, steps, frames, samples }, null, 2));
  } finally {
    await page.close();
    const video = await page.video()?.path();
    await context.close();
    if (video) console.log(`Video: ${video}`);
  }
}
