// npm run build && MOOSE_OUTPUT=/dir PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/moose.browser.mjs
// The ski mountain's moose (models/moose.glb, regions/mountain/moose.ts), looked at in the built office:
// close-ups of a bull and a cow (side, three-quarter, grazing; on the snow by day, and at night), the
// moose where they live, one moving away from the eagle, then a real ride up the lift and a real descent
// from the top station, each recorded with frames, noting how many moose are on screen in each frame.
// Riding, the camera looks down at the chair, so it drags to look round towards the nearest moose's home
// as a rider would; the descent is steered down the run by the test pilot (test/ski-pilot.fixture.ts), as
// a careful founder would. MOOSE_BEFORE=1 (with WILDS_OFFICE_ROOT=<an older build>) takes only the ride
// and the descent, with the same looks round, for the same views without moose.
// Isolated scratch office (temporary HOME and data, free port, no integrations), started through
// scripts/lib/scratch-office.ts; headless Chromium on ANGLE Metal; closed in finally. The close-ups put
// one moose of the live herd's own instanced mesh where the camera looks, from a test-only frame
// callback; the night dims the scene's own sky and lights from the page and puts them back.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, rename, readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { ground } from "../src/ui/world/wilds/land.ts";
import { rows as clipRows } from "../src/ui/world/wilds/cervidRig.ts";
import { BOTTOM, TOP } from "../src/ui/world/regions/mountain/mountain.ts";
import { fromStation } from "../src/ui/world/regions/mountain/region.ts";
import { mooseHomes } from "../src/ui/world/regions/mountain/moose.ts";
import { SkiArea } from "../src/ui/world/regions/mountain/ski.ts";
import { runPoint } from "../src/ui/world/regions/mountain/steer.ts";
import { pilot } from "./ski-pilot.fixture.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "moose-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.MOOSE_OUTPUT ?? join(home, "moose");
await mkdir(out, { recursive: true });
const root = process.env.WILDS_OFFICE_ROOT ?? process.cwd();
const before = !!process.env.MOOSE_BEFORE;
/** MOOSE_ONLY=close takes only the close-ups; MOOSE_SPOT=<u> is how far down the run they are taken (default 120 m). */
const only = process.env.MOOSE_ONLY, spot = Number(process.env.MOOSE_SPOT ?? 120);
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
  window.__ahead = (distance) => {
    const cam = window.__store().getState().camera;
    const f = cam.getWorldDirection(cam.position.clone()); f.y = 0; f.normalize();
    return { x: cam.position.x + f.x * distance, z: cam.position.z + f.z * distance, camX: cam.position.x, camZ: cam.position.z };
  };
  // One moose of the herd's near mesh at world { x, y, z, yaw, row, antlers }, the others and the bird hidden; null gives them back.
  window.__studio = (shot) => {
    const api = window.__store(), state = api.getState();
    window.__studioShot = shot;
    if (!window.__studioRef) {
      window.__studioRef = { current: (s) => {
        const o = window.__studioShot, near = s.scene.getObjectByName("Wilds — moose herd, lod 0"), far = s.scene.getObjectByName("Wilds — moose herd, lod 1");
        const bird = s.scene.getObjectByName("founder-bird");
        if (bird) bird.visible = !o;
        if (!o || !near) return;
        near.count = 1; far.count = 0; near.visible = true;
        const p = near.parent.getWorldPosition(near.position.clone().set(0, 0, 0));
        const m = near.instanceMatrix.array, c = Math.cos(o.yaw), sn = Math.sin(o.yaw);
        m.set([c, 0, -sn, 0, 0, 1, 0, 0, sn, 0, c, 0, o.x - p.x, o.y - p.y, o.z - p.z, 1], 0);
        near.instanceMatrix.needsUpdate = true;
        const a = near.geometry.getAttribute("instanceAnimA"), b = near.geometry.getAttribute("instanceAnimB");
        a.setXYZW(0, o.row, o.row, 0, 0); b.setXYZW(0, o.row, o.row, 0, o.antlers ? 1 : 0);
        a.needsUpdate = b.needsUpdate = true;
      } };
      state.internal.subscribe(window.__studioRef, 0, api);
    }
    state.invalidate();
  };
  // How many moose are on screen now: in front of the camera, inside the frame, within 190 m.
  window.__mooseInView = () => {
    const cam = window.__store().getState().camera, m = window.__wilds.moose?.();
    if (!m?.herd) return 0;
    let n = 0;
    for (const a of m.moose) {
      const v = cam.position.clone().set(a.x, a.y + 1.2, a.z);
      if (v.distanceTo(cam.position) > 190) continue;
      v.project(cam);
      if (Math.abs(v.x) < 1 && Math.abs(v.y) < 1 && v.z < 1) n++;
    }
    return n;
  };
  // How far the nearest of `homes` is off the camera's heading (rad, + to the right), and how far away.
  window.__mooseBearing = (homes) => {
    const cam = window.__store().getState().camera, f = cam.getWorldDirection(cam.position.clone());
    let best = null;
    for (const a of homes) {
      const d = Math.hypot(a.x - cam.position.x, a.z - cam.position.z);
      if (!best || d < best.d) best = { d, a };
    }
    if (!best) return null;
    const heading = Math.atan2(f.x, f.z), to = Math.atan2(best.a.x - cam.position.x, best.a.z - cam.position.z);
    return { off: Math.atan2(Math.sin(heading - to), Math.cos(heading - to)), distance: best.d };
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
};

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const errors = [], screenshots = {}, videos = {}, seen = {};
  const open = async (video) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, ...(video ? { recordVideo: { dir: join(out, "video-tmp"), size: { width: 1440, height: 1000 } } } : {}) });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
    await page.addInitScript(init);
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    return { context, page };
  };
  const tools = (page) => {
    const read = () => page.evaluate(() => window.__wilds.read());
    const moose = () => page.evaluate(() => window.__wilds.moose?.() ?? { herd: false, moose: [] });
    const pose = async (p, wait = 1500) => {
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
      await page.waitForFunction(() => window.__wilds.read().pending === 0, null, { timeout: 30000 });
      await delay(wait);
    };
    const shot = async (name) => {
      const path = join(out, `${name}.png`);
      await page.screenshot({ path });
      screenshots[name] = path;
      seen[name] = await page.evaluate(() => window.__mooseInView());
    };
    /** The camera `d` from moose `a` on `side`, a little above, looking at its shoulder. */
    const aim = async (a, d, side, wait = 1200, lift = 0.1) => {
      const from = [a.x + Math.sin(side) * d, a.z + Math.cos(side) * d];
      await pose(look(from, [a.x, a.z], -0.1, lift), 300);
      const [cx, cy, cz] = (await read()).position;
      await pose(look(from, [a.x, a.z], -Math.atan2(cy - (ground(a.x, a.z, bounds) + 1.3), Math.hypot(cx - a.x, cz - a.z)), lift), wait);
    };
    return { read, moose, pose, shot, aim };
  };
  const homes = mooseHomes();

  if (!before) {
    // 1. Close-ups on the snow: a bull and a cow, side, three-quarter, grazing; then at night.
    {
      const { context, page } = await open(false);
      const { pose, shot } = tools(page);
      // Staged on the groomed run, the one place sure to be clear of trees and rocks (live moose never
      // go there): looking level across it, the moose stood 9.5 m ahead, the lift's slope behind.
      const area = new SkiArea(bounds), from = runPoint(area, spot, 12), fx = from.x, fz = from.z, to = runPoint(area, spot, -30);
      await pose(look([fx, fz], [to.x, to.z], -0.06), 1500);
      await page.waitForFunction(() => window.__wilds.moose?.().herd, null, { timeout: 60000 });
      const { start } = clipRows(), rows = { stand: start.stand + 10, graze: start.graze + 12, walk: start.walk + 6 };
      const studio = async (name, { distance = 9.5, angle, clip = "stand", antlers }) => {
        const at = await page.evaluate((d) => window.__ahead(d), distance);
        const toCam = Math.atan2(at.camX - at.x, at.camZ - at.z);
        await page.evaluate((s) => window.__studio(s), { x: at.x, y: ground(at.x, at.z, bounds), z: at.z, yaw: toCam - Math.PI / 2 + angle, row: rows[clip], antlers });
        await delay(900);
        await shot(name);
      };
      await studio("bull-side", { angle: 0, antlers: true });
      await studio("bull-three-quarter", { angle: Math.PI / 4, antlers: true });
      await studio("cow-side", { angle: 0, antlers: false });
      await studio("cow-three-quarter", { angle: Math.PI / 4, antlers: false });
      await studio("cow-grazing", { angle: 0.2, clip: "graze", antlers: false });
      await studio("bull-walking", { angle: 0.1, clip: "walk", antlers: true });
      await page.evaluate(() => window.__night(true));
      await studio("night-bull-three-quarter", { angle: Math.PI / 4, antlers: true });
      await studio("night-cow-side", { distance: 9.5, angle: 0, antlers: false });
      await page.evaluate(() => { window.__night(false); window.__studio(null); });
      await page.close(); await context.close();
    }
    // 2. Where they live, then one moving away from the eagle: recorded.
    if (!only) {
      const { context, page } = await open(true);
      const { moose, pose, shot, aim } = tools(page);
      const h = homes[0];
      await pose(look([h.x - 30, h.z - 30], [h.x, h.z], -0.15, 0.1), 1500);
      await page.waitForFunction(() => window.__wilds.moose?.().herd, null, { timeout: 60000 });
      const started = Date.now();
      const all = (await moose()).moose;
      for (let i = 0; i < Math.min(3, all.length); i++) { await aim(all[i], 26, 2.4 + i, 1500, 0.12); await shot(`moose-${i}`); }
      const target = (await moose()).moose[0];
      await aim(target, 22, 2.4, 1500, 0.12);
      const flightFrom = (Date.now() - started) / 1000;
      const now = (await moose()).moose.find((a) => a.id === target.id);
      // The eagle steps in to 6 m: the moose trots off.
      await aim(now, 6, 2.4, 100, 0.16);
      let fled = false;
      for (let i = 0; i < 4; i++) {
        await delay(500); await shot(`moving-away-${i}`);
        fled ||= (await moose()).moose.some((a) => a.id === target.id && a.fleeing && a.clip === "run");
      }
      assert.ok(fled, "a moose the eagle comes near moves away");
      await delay(1500);
      const video = page.video();
      await page.close(); await context.close();
      await rename(await video.path(), join(out, "moose-moving-away.webm"));
      videos.movingAway = { file: "moose-moving-away.webm", flightFromSeconds: flightFrom };
    }
  }

  // 3. Up the lift: from the base, a chair clicked; a frame every 4 s, moose counted on screen.
  if (!only) {
    const { context, page } = await open(true);
    const { pose } = tools(page);
    await pose(look([BOTTOM.x + 26, BOTTOM.z - 24], [BOTTOM.x - 12, BOTTOM.z + 32], -0.02), 1500);
    if (!before) await page.waitForFunction(() => window.__wilds.moose?.().herd, null, { timeout: 60000 });
    let rode = false;
    for (let attempt = 0; attempt < 5 && !rode; attempt++) {
      let chair = null;
      for (let i = 0; i < 100 && !chair; i++) { chair = await page.evaluate(() => window.__wilds.boardable()); if (!chair) await delay(200); }
      assert.ok(chair, "a chair to board at the base");
      await page.mouse.click(chair.x, chair.y);
      try { await page.waitForFunction(() => window.__wilds.ski().riding, null, { timeout: 1500 }); rode = true; } catch {}
    }
    assert.ok(rode, "rides the lift");
    const started = Date.now(), frames = [];
    const drag = async (dx, dy) => { await page.mouse.move(720, 500); await page.mouse.down(); for (let k = 1; k <= 10; k++) await page.mouse.move(720 + dx * k / 10, 500 + dy * k / 10); await page.mouse.up(); };
    // Look up from the chair a little, once.
    await delay(1500); await drag(0, -120);
    for (let i = 0; ; i++) {
      const riding = await page.evaluate(() => window.__wilds.ski().riding);
      if (!riding || i > 30) break;
      // Turn the view towards the nearest moose's home (where one would be in the before office), as a rider looking round would.
      const b = await page.evaluate((h) => window.__mooseBearing(h), homes.map((a) => ({ x: a.x, z: a.z })));
      if (b && b.distance < 120 && Math.abs(b.off) > 0.3) { await drag(Math.max(-500, Math.min(500, b.off * 260)), 0); await delay(400); }
      const name = `lift-${String(i).padStart(2, "0")}`, path = join(out, `${name}.png`);
      await page.screenshot({ path });
      frames.push({ t: Math.round((Date.now() - started) / 100) / 10, file: `${name}.png`, mooseInView: await page.evaluate(() => window.__mooseInView()) });
      await delay(4000);
    }
    const video = page.video();
    await page.close(); await context.close();
    await rename(await video.path(), join(out, "lift-ride.webm"));
    videos.lift = { file: "lift-ride.webm", frames };
    if (!before) assert.ok(frames.some((f) => f.mooseInView > 0), "moose are seen from the lift");
    seen.lift = frames.filter((f) => f.mooseInView > 0).length;
  }
  // 4. Down the run: the skis at the top station clicked, steered down by the test pilot; a frame every 2 s.
  if (!only) {
    const { context, page } = await open(true);
    const { pose } = tools(page);
    await pose(look(fromStation(TOP, -5, 14), fromStation(TOP, 3.2, 2.8), 0.05), 1500);
    await page.waitForFunction(() => window.__wilds.skis(), null, { timeout: 30000 });
    if (!before) await page.waitForFunction(() => window.__wilds.moose?.().herd, null, { timeout: 60000 });
    const pair = await page.evaluate(() => window.__wilds.skis());
    await page.mouse.click(pair.x, pair.y);
    await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
    const area = new SkiArea(bounds), started = Date.now(), frames = [];
    let held = null, next = 0, still = null;
    while (frames.length < 60) {
      const s = await page.evaluate(() => { const k = window.__wilds.ski(); return { skiing: k.skiing, run: k.run }; });
      if (!s.skiing) break;
      const t = (Date.now() - started) / 1000, r = s.run;
      const k = r ? pilot(area, r) : 0, key = k < 0 ? "a" : k > 0 ? "d" : null;
      if (key !== held) { if (held) await page.keyboard.up(held); if (key) await page.keyboard.down(key); held = key; }
      still = r && r.v === 0 ? still ?? t : null;
      if ((still !== null && t - still > 4) || (r && r.done) || t > 150) break;
      if (t >= next) {
        const name = `run-${String(frames.length).padStart(2, "0")}`, path = join(out, `${name}.png`);
        await page.screenshot({ path });
        frames.push({ t: Math.round(t * 10) / 10, file: `${name}.png`, u: r && Math.round(r.u), mooseInView: await page.evaluate(() => window.__mooseInView()) });
        next = t + 2;
      }
      await delay(60);
    }
    if (held) await page.keyboard.up(held);
    const video = page.video();
    await page.close(); await context.close();
    await rename(await video.path(), join(out, "descent.webm"));
    videos.descent = { file: "descent.webm", frames };
    seen.descent = frames.filter((f) => f.mooseInView > 0).length;
  }
  for (const f of await readdir(join(out, "video-tmp")).catch(() => [])) await rm(join(out, "video-tmp", f));
  await rm(join(out, "video-tmp"), { recursive: true, force: true });

  assert.deepEqual(errors, []);
  const result = { date: new Date().toISOString(), browser: await browser.version(), url, before, viewport: "1440x1000 DPR 1", renderer: "Chromium headless, ANGLE Metal", homes: homes.map((a) => ({ id: a.id, x: a.x, z: a.z, male: a.male })), screenshots, mooseInView: seen, videos, errors };
  await writeFile(join(out, "moose.json"), JSON.stringify(result, null, 2));
  console.log(`Evidence: ${out}`);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
