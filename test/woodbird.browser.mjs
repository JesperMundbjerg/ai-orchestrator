// npm run build && BIRDS_OUTPUT=/dir PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/woodbird.browser.mjs
// The wilds' birds in the built office (models/duck.glb, models/woodbirds.glb, avianWilds.ts): a group
// of mallards on a lake (wide, close, at night), the group taking off as the founder comes near (a
// frame sequence and an mp4 when ffmpeg is on the PATH), a flock of small birds perched or foraging
// (close on a male, at night), each species' males at play distance (5 m, the eagle hidden), the flock flushing, flying through the trees and landing (frames and an mp4),
// and frame times and draw calls at fixed poses in the forest, still and walking with real keys.
// BIRDS_BEFORE=1 (with WILDS_OFFICE_ROOT=<a built checkout without the birds>) takes only those
// measurements, at the same poses. The close-ups keep the birds calm through the wilds' opt-in
// instrumentation (`birdsCalm`), so a near camera does not flush them.
// Isolated scratch office (temporary HOME and data, a free port never 4870, herdr and the three
// integrations off), started through scripts/lib/scratch-office.ts; headless Chromium on ANGLE Metal;
// one browser, closed in finally.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { ground, WATER } from "../src/ui/world/wilds/land.ts";
import { populate } from "../src/ui/world/wilds/animals.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "birds-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const before = !!process.env.BIRDS_BEFORE;
const out = process.env.BIRDS_OUTPUT ?? join(home, "birds");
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
const bounds = planBuilding([], [], []).bounds;
const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
const percentile = (list, p) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))];
const summary = (list) => ({ median: percentile(list, 0.5), p95: percentile(list, 0.95), max: Math.max(...list) });
const dry = (x, z) => ground(x, z, bounds) > WATER + 0.2;

// Fixed poses in the forest for the before/after measurement: dry ground 60-90 m out from the
// office, where populate() puts a bird anchor (a flock in the build with birds).
const forest = [];
for (let r = 60; r <= 120 && forest.length < 3; r += 6) for (let a = 0; a < 6.28 && forest.length < 3; a += 0.7) {
  const x = Math.sin(a) * r, z = (bounds.maxZ + bounds.minZ) / 2 + Math.cos(a) * r;
  if (!dry(x, z) || forest.some((p) => Math.hypot(p.x - x, p.z - z) < 40)) continue;
  const birds = populate([], x, z, bounds).filter((b) => b.kind === "bird" && Math.hypot(b.x - x, b.z - z) < 20);
  if (birds.length) forest.push({ x, z, yaw: a + Math.PI, anchor: birds[0] });
}
// A lake with a duck anchor near the office.
let lake = null;
for (let r = 40; r <= 400 && !lake; r += 8) for (let a = 0; a < 6.28 && !lake; a += 0.3) {
  const x = Math.sin(a) * r, z = Math.cos(a) * r;
  const ducks = populate([], x, z, bounds).filter((b) => b.kind === "duck");
  if (ducks.length) lake = { x, z, anchor: ducks[0] };
}
assert.ok(lake, "a lake with ducks within 400 m");

const init = () => {
  localStorage.setItem("review-inbox.office-layout", "building");
  window.__roots = new Set();
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: (_, r) => window.__roots.add(r), onCommitFiberUnmount: () => {} };
  window.__store = () => {
    let api;
    const visit = (f) => { if (!f || api) return; const p = f.memoizedProps; if (p?.value?.getState && p.value.getState()?.scene) api = p.value; visit(f.child); visit(f.sibling); };
    for (const r of window.__roots) visit(r.current);
    return api;
  };
  window.__night = (on) => {
    const state = window.__store().getState(), scene = state.scene;
    window.__day ??= { background: scene.background?.clone(), fog: scene.fog?.color.clone(), lights: [] };
    const day = window.__day;
    scene.traverse((o) => {
      if (!o.isLight) return;
      let saved = day.lights.find((l) => l.light === o);
      if (!saved) day.lights.push(saved = { light: o, intensity: o.intensity, color: o.color.clone(), ground: o.groundColor?.clone() });
      if (!on) { o.intensity = saved.intensity; o.color.copy(saved.color); if (saved.ground) o.groundColor.copy(saved.ground); return; }
      if (o.isHemisphereLight) { o.intensity = 0.32; o.color.set("#7f93bd"); o.groundColor.set("#22293a"); }
      else { o.intensity = 0.5; o.color.set("#b4c3ff"); }
    });
    if (on) { scene.background?.set("#0e1524"); scene.fog?.color.set("#0e1524"); }
    else { if (day.background) scene.background.copy(day.background); if (day.fog) scene.fog.color.copy(day.fog); }
    state.invalidate();
  };
  // How many pixels a kind's flock (duck, woodbird) changes on screen: drawn with it and again without.
  window.__birdPixels = (kind) => {
    const st = window.__store().getState(), gl = st.gl, ctx = gl.getContext();
    const meshes = [0, 1].map((i) => st.scene.getObjectByName(`Wilds — ${kind} flock, lod ${i}`)).filter(Boolean);
    if (!meshes.length) return -1;
    const w = ctx.drawingBufferWidth, h = ctx.drawingBufferHeight, a = new Uint8Array(w * h * 4), b = new Uint8Array(w * h * 4);
    gl.render(st.scene, st.camera); ctx.readPixels(0, 0, w, h, ctx.RGBA, ctx.UNSIGNED_BYTE, a);
    for (const m of meshes) m.visible = false;
    gl.render(st.scene, st.camera); ctx.readPixels(0, 0, w, h, ctx.RGBA, ctx.UNSIGNED_BYTE, b);
    for (const m of meshes) m.visible = true;
    let n = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) n++;
    return n;
  };
  // The founder's eagle hidden (close-ups) or shown.
  window.__eagle = (on) => {
    const api = window.__store(), state = api.getState();
    window.__eagleOn = on;
    if (!window.__eagleRef) {
      window.__eagleRef = { current: (s) => { const b = s.scene.getObjectByName("founder-bird"); if (b && !window.__eagleOn) b.visible = false; else if (b) b.visible = true; } };
      state.internal.subscribe(window.__eagleRef, 0, api);
    }
    state.invalidate();
  };
  // How many of the birds are in the frame now (in front of the camera, within 60 m).
  window.__birdsInView = (kind) => {
    const cam = window.__store().getState().camera, b = window.__wilds.read().birds;
    if (!b) return 0;
    let n = 0;
    for (const a of b[kind]) {
      const v = cam.position.clone().set(a.x, a.y + 0.2, a.z);
      if (v.distanceTo(cam.position) > 60) continue;
      v.project(cam);
      if (Math.abs(v.x) < 1 && Math.abs(v.y) < 1 && v.z < 1) n++;
    }
    return n;
  };
};

const result = { before, forest: forest.map(({ x, z, yaw }) => ({ x: +x.toFixed(1), z: +z.toFixed(1), yaw: +yaw.toFixed(2) })), measurements: [], shots: {}, inView: {} };
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
  await page.addInitScript(init);
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
  await page.getByRole("button", { name: "Front door ↗" }).click();
  await delay(2200);
  const read = () => page.evaluate(() => window.__wilds.read());
  const pose = async (p, wait = 1500) => {
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
    await page.waitForFunction(() => window.__wilds.read().pending === 0, null, { timeout: 30000 });
    await delay(wait);
  };
  const shot = async (name, kind) => {
    const path = join(out, `${name}.png`);
    await page.screenshot({ path });
    result.shots[name] = path;
    if (kind) result.inView[name] = await page.evaluate((k) => ({ birds: window.__birdsInView(k), pixels: window.__birdPixels(k === "ducks" ? "duck" : "woodbird") }), kind);
  };
  /** The camera (not the eagle the pose places) at `cam`, looking at `at` (x, y, z): the chase camera trails the pose. */
  const place = async (cam, target, wait = 1500, lift = 0) => {
    const where = typeof target === "function" ? target : async () => target;
    let at = await where(), c = typeof cam === "function" ? cam(at) : cam;
    let p = { ...look(c, [at[0], at[2]], 0), lift };
    await pose(p, 800);
    for (let k = 0; k < 6; k++) {
      at = await where(); c = typeof cam === "function" ? cam(at) : cam;
      const [cx, cy, cz] = (await read()).position;
      const pitch = Math.atan2(at[1] - cy, Math.hypot(cx - at[0], cz - at[2]));
      if (Math.hypot(c[0] - cx, c[1] - cz) + Math.abs(pitch - p.pitch) * 3 < 0.3) break;
      p = { ...look([p.x + c[0] - cx, p.z + c[1] - cz], [at[0], at[2]], pitch), lift };
      await pose(p, 500);
    }
    await delay(wait);
    const [cx, , cz] = (await read()).position;
    (result.placed ??= []).push({ cam: c.map((v) => +v.toFixed(2)), at: at.map((v) => +v.toFixed(2)), got: [cx, cz].map((v) => +v.toFixed(2)) });
    return (await read()).position;
  };
  const calm = (on) => page.evaluate((v) => window.__wilds.birdsThreat?.(v ? "calm" : null), on);
  /** Frames every `every` ms for `seconds`, into out/<name>/, and an mp4 of them when ffmpeg is there. */
  const frames = async (name, seconds, every = 100, each = async () => {}) => {
    const dir = join(out, name);
    await mkdir(dir, { recursive: true });
    const log = [];
    for (let i = 0; i < seconds * 1000 / every; i++) {
      const t0 = Date.now();
      await page.screenshot({ path: join(dir, `${String(i).padStart(3, "0")}.png`) });
      log.push(await each(i));
      await delay(Math.max(0, every - (Date.now() - t0)));
    }
    try {
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(Math.round(1000 / every)), "-i", join(dir, "%03d.png"), "-vf", "scale=960:-2", "-pix_fmt", "yuv420p", join(out, `${name}.mp4`)]);
    } catch { /* no ffmpeg: the frames stay */ }
    return log;
  };
  /** Frame intervals and CPU work, calls and triangles over `seconds` at the current pose. */
  const measure = async (label, seconds = 3) => {
    const samples = [];
    for (let i = 0; i < seconds * 10; i++) { samples.push(await read()); await delay(100); }
    const s = samples.at(-1);
    const m = { label, position: s.position.map((v) => Math.round(v * 10) / 10), calls: summary(samples.map((f) => f.calls)), triangles: summary(samples.map((f) => f.triangles)), frameIntervalMs: summary(s.intervals.slice(-40)), frameCpuMs: summary(s.costs.slice(-40)), ducks: s.ducks ?? null, woodbirds: s.woodbirds ?? null, birdsDrawn: s.birds ? s.birds.ducks.length + s.birds.woodbirds.length : 0, instanceBatches: s.instanceBatches };
    result.measurements.push(m);
    return m;
  };

  // The models load once their birds may be seen, the ducks at a lake; until then the stand-ins draw (never an empty frame).
  if (!before) {
    // Halfway to the group: from where the lake was found it is at the edge of the animals' range, and the camera trails the pose.
    await pose(look([(lake.x + lake.anchor.x) / 2, (lake.z + lake.anchor.z) / 2], [lake.anchor.x, lake.anchor.z], -0.1), 500);
    await page.waitForFunction(() => window.__wilds.read().ducks && window.__wilds.read().woodbirds, null, { timeout: 30000 });
  }

  // 1. Frame times in the forest: still at each fixed pose, then walking with real keys.
  for (const [i, p] of forest.entries()) {
    await pose({ x: p.x, z: p.z, yaw: p.yaw, pitch: -0.05 }, 2500);
    await measure(`forest-${i + 1}-still`);
    await shot(`forest-${i + 1}`, before ? null : "woodbirds");
  }
  await pose({ x: forest[0].x, z: forest[0].z, yaw: forest[0].yaw, pitch: -0.05 }, 1500);
  await page.keyboard.down("Shift"); await page.keyboard.down("ArrowUp");
  await delay(800);
  await measure("forest-walking", 4);
  await page.keyboard.up("ArrowUp"); await page.keyboard.up("Shift");

  if (!before) {
    // 2. Ducks on the lake: find the group, stand on the shore beside it.
    await pose({ x: lake.x, z: lake.z, yaw: 0, pitch: -0.1, lift: 6 }, 3000);
    let ducks = (await read()).birds.ducks;
    assert.ok(ducks.length > 0, "ducks on the lake");
    const centre = (list) => [list.reduce((s, b) => s + b.x, 0) / list.length, list.reduce((s, b) => s + b.z, 0) / list.length];
    const groupNear = (list, at) => { const first = [...list].sort((a, b) => Math.hypot(a.x - at[0], a.z - at[1]) - Math.hypot(b.x - at[0], b.z - at[1]))[0]; return list.filter((b) => Math.hypot(b.x - first.x, b.z - first.z) < 6); };
    const shore = (at, d) => {
      for (let k = 0; k < 24; k++) {
        const a = k * 0.26, x = at[0] + Math.sin(a) * d, z = at[1] + Math.cos(a) * d;
        if (dry(x, z) && ground(x, z, bounds) < WATER + 1.2) return [x, z];
      }
      for (let k = 0; k < 24; k++) { const a = k * 0.26, x = at[0] + Math.sin(a) * d, z = at[1] + Math.cos(a) * d; if (dry(x, z)) return [x, z]; }
      return [at[0] + d, at[1]];
    };
    await calm(true);
    let g = groupNear(ducks, [lake.anchor.homeX, lake.anchor.homeZ]), c = centre(g);
    let from = shore(c, 11);
    await pose(look(from, c, -0.12), 2500);
    await shot("ducks-on-lake", "ducks");
    ducks = (await read()).birds.ducks; g = groupNear(ducks, c); c = centre(g);
    const nearOne = g[0];
    from = shore([nearOne.x, nearOne.z], 4.5);
    await pose(look(from, [nearOne.x, nearOne.z], -0.2), 2000);
    await shot("ducks-closeup", "ducks");
    await page.evaluate(() => window.__night(true));
    await delay(600);
    await shot("ducks-night", "ducks");
    await page.evaluate(() => window.__night(false));

    // 3. The take-off: walk the eye to the group's edge (inside the alarm distance) and watch.
    from = shore(c, 11);
    await pose(look(from, c, -0.04), 1500);
    await calm(false);
    const toward = [c[0] + (from[0] - c[0]) * 0.45, c[1] + (from[1] - c[1]) * 0.45];
    await pose(look(toward, c, 0.05), 50);
    const takeoff = await frames("duck-takeoff", 9, 120, async () => { const r = await read(); return r.birds.ducks.filter((b) => Math.hypot(b.x - c[0], b.z - c[1]) < 40).map((b) => ({ state: b.state, y: +b.y.toFixed(2) })); });
    result.takeoff = { airborne: takeoff.some((f) => f.some((b) => b.state === "fly" || b.state === "takeoff")), highest: Math.max(...takeoff.flat().map((b) => b.y)) };
    assert.ok(result.takeoff.airborne, "the ducks took off");
    // ... and where they come down.
    await delay(6000);
    ducks = (await read()).birds.ducks;
    result.afterFlight = ducks.map((b) => ({ state: b.state, x: +b.x.toFixed(1), z: +b.z.toFixed(1) }));
    const down = ducks.filter((b) => b.state === "splash" || b.state === "swim" || b.state === "flee");
    if (down.length) {
      const dc = centre(groupNear(down, c));
      await calm(true);
      await pose(look(shore(dc, 12), dc, -0.1), 2000);
      await shot("ducks-after-splashdown", "ducks");
    }

    // 4. Woodland birds: a flock, perched or foraging, then flushed through the trees.
    await calm(true);
    const p = forest[0];
    await pose({ x: p.x, z: p.z, yaw: p.yaw, pitch: -0.05 }, 2500);
    const wb = (await read()).birds.woodbirds;
    assert.ok(wb.length > 0, "a flock in the forest");
    // The biggest settled flock near the pose, followed by its group id (calm flocks still move on their own).
    const groups = Map.groupBy(wb, (b) => b.group);
    const pick = [...groups.values()].filter((g) => g.every((b) => b.state === "perch" || b.state === "forage"))
      .sort((a, b) => b.length - a.length || Math.hypot(centre(a)[0] - p.x, centre(a)[1] - p.z) - Math.hypot(centre(b)[0] - p.x, centre(b)[1] - p.z))[0] ?? [...groups.values()][0];
    const group = pick[0].group, species = pick[0].species;
    let aim = group;
    const now = async () => { const g = (await read()).birds.woodbirds.filter((b) => b.group === aim); return { g, c: centre(g), y: g.reduce((s, b) => s + b.y, 0) / g.length }; };
    /** A shot `d` from the flock's centre (or, `one`, from one bird: a male, a forager if any), the view lifted to look down at the ground. */
    const aimAt = async (name, d, side, one = false) => {
      const { g } = await now();
      // A male if any (the species' marks; a hen chaffinch is grey-brown), foraging if possible.
      const rank = (x) => (x.female ? 2 : 0) + (x.state === "forage" ? 0 : 1);
      const i = g.reduce((best, x, k) => (rank(x) < rank(g[best]) ? k : best), 0);
      if (one) result.closeup = { species: g[i].species, female: g[i].female, state: g[i].state };
      const target = async () => { const n = await now(); const b = n.g[i]; return one ? [b.x, b.y + 0.15, b.z] : [n.c[0], n.y + 0.15, n.c[1]]; };
      const at = await target();
      const low = at[1] - 0.15 - ground(at[0], at[2], bounds) < 0.6;
      for (let k = 0; k < 12; k++) {
        const a = side + k * 0.5, f = [at[0] + Math.sin(a) * d, at[2] + Math.cos(a) * d];
        if (!dry(f[0], f[1])) continue;
        await place((t) => [t[0] + Math.sin(a) * d, t[2] + Math.cos(a) * d], target, 300, low ? 0.05 : 0);
        await shot(name, "woodbirds");
        if (one) { const r = await read(); result.closeup.camera = r.position.map((v) => +v.toFixed(2)); result.closeup.group = r.birds.woodbirds.filter((x) => x.group === group).map((x) => ({ female: x.female, at: [x.x, x.y, x.z].map((v) => +v.toFixed(2)) })); }
        return f;
      }
    };
    {
      const { g, c, y } = await now();
      result.flock = { species, states: g.map((b) => b.state), birds: g.length, height: +(y - ground(c[0], c[1], bounds)).toFixed(2) };
    }
    await aimAt(`woodbirds-${species}-${pick[0].state}`, 6, 0);
    await page.evaluate(() => window.__eagle(false));
    // Each species at play distance (5 m, the eagle hidden): a settled flock of it among those loaded,
    // a male in the middle of the frame, so its marks can be judged under the world's lights.
    result.playDistance = {};
    for (const sp of ["chaffinch", "great_tit", "blackbird"]) {
      const all = Map.groupBy((await read()).birds.woodbirds, (b) => b.group);
      const g = [...all.values()].find((x) => x[0].species === sp && x.every((b) => b.state === "perch" || b.state === "forage"));
      if (!g) { result.playDistance[sp] = null; continue; }
      aim = g[0].group;
      await aimAt(`woodbirds-${sp}-5m`, 5, 0.4, true);
      result.playDistance[sp] = result.closeup;
    }
    aim = group;
    await aimAt(`woodbirds-${species}-closeup`, 2, 0.6, true);
    await page.evaluate(() => window.__night(true));
    await delay(600);
    await shot("woodbirds-night", "woodbirds");
    await page.evaluate(() => window.__night(false));
    await page.evaluate(() => window.__eagle(true));
    // Flushed: back off to watch, then walk in toward the flock, a step every 0.3 s, until it goes.
    const watchFrom = await aimAt("woodbirds-before-flush", 10, 1.2);
    await calm(false);
    const flushLog = [];
    let walked = 0;
    const flight = frames("woodbirds-flush", 9, 120, async () => { const r = await read(); const g = r.birds.woodbirds.filter((b) => b.group === group); flushLog.push(g.map((b) => ({ state: b.state, clip: b.clip, y: +b.y.toFixed(2) }))); });
    {
      const { c, y } = await now(), eyeY = (await read()).position[1];
      for (let k = 1; k <= 10; k++) {
        const t = 1 - k / 10.5, at = [c[0] + (watchFrom[0] - c[0]) * t, c[1] + (watchFrom[1] - c[1]) * t];
        await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), { ...look(at, c, Math.atan2(y + 1.5 - eyeY, Math.hypot(at[0] - c[0], at[1] - c[1]))) });
        walked = Math.hypot(at[0] - c[0], at[1] - c[1]);
        await delay(300);
        if ((await now()).g.some((b) => b.state === "fly")) break;
      }
    }
    await flight;
    result.flush = { flewAt: +walked.toFixed(1), flew: flushLog.some((f) => f.some((b) => b.state === "fly")), clips: [...new Set(flushLog.flat().map((b) => b.clip))], highest: Math.max(...flushLog.flat().map((b) => b.y)), settled: flushLog.at(-1).filter((b) => b.state === "perch" || b.state === "forage").length };
    if (!result.flush.flew) await writeFile(join(out, "birds-failed.json"), JSON.stringify(result, null, 2));
    assert.ok(result.flush.flew, "the flock flew");
    // Where it landed.
    await calm(true);
    for (let i = 0; i < 20 && !(await now()).g.every((b) => b.state === "perch" || b.state === "forage"); i++) await delay(500);
    await aimAt("woodbirds-landed", 7, 2);
    // A staged flush for the video: watched from 9 m, the threat put beside the flock (the walk-in above is the real one).
    await page.evaluate(() => window.__eagle(false));
    for (let i = 0; i < 20 && !(await now()).g.every((b) => b.state === "perch" || b.state === "forage"); i++) await delay(500);
    await aimAt("woodbirds-staged-before", 9, 3);
    const s0 = await now();
    await page.evaluate((t) => window.__wilds.birdsThreat(t), { x: s0.c[0] + 1, y: s0.y + 1, z: s0.c[1] + 1 });
    const staged = [];
    await frames("woodbirds-flush-staged", 7, 100, async () => { const r = await read(); staged.push(r.birds.woodbirds.filter((b) => b.group === group).map((b) => b.state)); });
    result.stagedFlush = { flew: staged.some((f) => f.includes("fly")), settledAtEnd: staged.at(-1).filter((x) => x !== "fly").length };
    await page.evaluate(() => window.__eagle(true));
    await calm(false);
  }
  result.errors = errors;
  assert.deepEqual(errors, [], `page errors: ${errors.join("\n")}`);
  await writeFile(join(out, before ? "birds-before.json" : "birds.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ measurements: result.measurements.map((m) => ({ label: m.label, calls: m.calls.median, tris: m.triangles.median, interval: m.frameIntervalMs.median, cpu: m.frameCpuMs.median, cpu95: m.frameCpuMs.p95, birds: m.birdsDrawn })), inView: result.inView, takeoff: result.takeoff, flush: result.flush, flock: result.flock }, null, 1));
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
