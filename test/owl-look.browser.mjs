// npm run build && OWL_OUTPUT=/dir PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/owl-look.browser.mjs
// The founder's bird (the bald eagle), looked at and measured: close-ups of the face (front,
// three-quarter, side and from behind with the jetpack), flying indoors at the default camera, the
// jetpack on, flying outdoors (behind, and from below), at night, seated on the lift (behind, side,
// front) and skiing (side). For each pose: the scene's
// calls and triangles (renderer.info), the owl's own calls and triangles, and frame interval / CPU.
// Isolated scratch office (temporary HOME and data, free port, no integrations), started through
// scripts/lib/scratch-office.ts; headless Chromium on ANGLE Metal; closed in finally.
// WILDS_OFFICE_ROOT=<a built older checkout> measures that build instead (the "before" side).
// The close-ups turn the drawn bird to face the camera from a test-only frame callback, after the
// Player has placed it: the shipped camera, controls and debug API are unchanged. The office has no
// night: the night views dim the scene's own sky and lights to moonlight from the page (test-only),
// then put them back.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { BOTTOM, TOP } from "../src/ui/world/regions/mountain/mountain.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "owl-look-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.OWL_OUTPUT ?? join(home, "owl");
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
const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
const bounds = planBuilding([], [], []).bounds, area = new SkiArea(bounds);
const unload = area.gripAt(area.line, placement()), dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
const topPose = look([unload.x - dx * 3.2, unload.z - dz * 3.2], [unload.x + dx * 10, unload.z + dz * 10], -0.12);
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("review-inbox.office-layout", "building");
    window.__roots = new Set();
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: (_, r) => window.__roots.add(r), onCommitFiberUnmount: () => {} };
    window.__store = () => {
      let api;
      const visit = (f) => { if (!f || api) return; const p = f.memoizedProps; if (p?.value?.getState && p.value.getState()?.scene) api = p.value; visit(f.child); visit(f.sibling); };
      for (const r of window.__roots) visit(r.current);
      return api;
    };
    // The owl's own draw calls and triangles: its visible meshes, and its ground shadow.
    window.__owlCost = () => {
      const scene = window.__store().getState().scene, owl = scene.getObjectByName("founder-bird"), shadow = scene.getObjectByName("founder-bird-shadow");
      let calls = 0, triangles = 0;
      const shown = (o) => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; };
      for (const top of [owl, shadow]) top?.traverse((o) => {
        if (!o.isMesh || !shown(o)) return;
        const g = o.geometry, tris = (g.index ? g.index.count : g.getAttribute("position").count) / 3;
        calls++; triangles += tris * (o.isInstancedMesh ? o.count : 1);
      });
      return { calls, triangles };
    };
    // A close-up: after the Player places the owl, put it `distance` ahead of the camera (`drop` below
    // the view's centre), turned `angle` from facing the camera, at `scale`. null puts it back.
    window.__studio = (shot) => {
      const api = window.__store(), state = api.getState();
      window.__studioShot = shot;
      if (!window.__studioRef) {
        window.__studioRef = { current: (s) => {
          const o = window.__studioShot, bird = s.scene.getObjectByName("founder-bird");
          if (!o || !bird) return;
          const cam = s.camera, q = cam.quaternion.clone();
          const ahead = bird.position.clone().set(0, -o.drop, -o.distance).applyQuaternion(q).add(cam.position);
          bird.position.copy(ahead);
          // Level with the camera's heading, facing it, then turned by the angle.
          const yaw = Math.atan2(-(ahead.x - cam.position.x), -(ahead.z - cam.position.z));
          bird.rotation.set(o.pitch ?? 0, yaw + Math.PI + o.angle, 0, "YXZ");
          bird.scale.setScalar(o.scale);
          s.invalidate();
        } };
        state.internal.subscribe(window.__studioRef, 0, api);
      }
      state.invalidate();
    };
    // Moonlight on the scene's own lights and sky, or (false) the day back as it was.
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
  });
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
  const read = () => page.evaluate(() => window.__wilds.read());
  const owlCost = () => page.evaluate(() => window.__owlCost());
  const pose = async (p) => {
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
    await page.waitForFunction(() => window.__wilds.read().pending === 0);
    await delay(1800);
  };
  const shot = async (name) => { const path = join(out, `${name}.png`); await page.screenshot({ path }); return path; };
  const studio = async (s) => { await page.evaluate((s) => window.__studio(s), s); await delay(700); };
  const drag = async (x, y = 0) => { await page.mouse.move(400, 500); await page.mouse.down(); for (let i = 1; i <= 10; i++) await page.mouse.move(400 + x * i / 10, 500 + y * i / 10); await page.mouse.up(); };
  const zoom = async (n) => { await page.mouse.move(720, 500); for (let i = 0; i < Math.abs(n); i++) { await page.mouse.wheel(0, n > 0 ? 200 : -200); await delay(60); } };
  const metrics = [], screenshots = {};
  const measure = async (label, seconds = 6) => {
    const frames = [], owl = [];
    for (let i = 0; i < seconds * 10; i++) { frames.push(await read()); if (i % 5 === 0) owl.push(await owlCost()); await delay(100); }
    const last = frames.at(-1);
    const m = { label, calls: summary(frames.map((f) => f.calls)), triangles: summary(frames.map((f) => f.triangles)), owlCalls: summary(owl.map((o) => o.calls)), owlTriangles: summary(owl.map((o) => o.triangles)), frameIntervalMs: summary(last.intervals.slice(-40)), frameCpuMs: summary(last.costs.slice(-40)) };
    metrics.push(m); console.log(JSON.stringify(m));
    return m;
  };

  // 1. Indoors as the office opens, untouched: the owl hovering at the default camera.
  await delay(4000);
  await measure("indoors-flying");
  screenshots.flyingIndoors = await shot("flying-indoors");
  // 2. Close-ups in the office's light: face on, three-quarter, side, and behind with the jetpack.
  await studio({ distance: 1.15, drop: 0.02, angle: 0, scale: 0.62 });
  screenshots.faceFront = await shot("face-front");
  await studio({ distance: 1.15, drop: 0.02, angle: 0.65, scale: 0.62 });
  screenshots.faceThreeQuarter = await shot("face-three-quarter");
  await studio({ distance: 1.3, drop: 0.02, angle: -Math.PI / 2, scale: 0.62 });
  screenshots.side = await shot("side");
  await studio({ distance: 1.3, drop: 0.02, angle: Math.PI - 0.5, scale: 0.62 });
  screenshots.back = await shot("back-three-quarter");
  await page.keyboard.down("b");
  await delay(900);
  screenshots.jetpackClose = await shot("jetpack-close");
  await page.keyboard.up("b");
  await studio(null);
  await delay(1500);
  // 3. The jetpack on indoors, at the chase camera.
  await page.reload();
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
  await delay(3000);
  await page.keyboard.down("b");
  await delay(700);
  screenshots.jetpackIndoors = await shot("jetpack-indoors");
  const boosting = await owlCost();
  await page.keyboard.up("b");
  console.log(JSON.stringify({ label: "boosting-owl", ...boosting }));
  // 4. Outdoors: just past the lawn, facing the mountain.
  await page.getByRole("button", { name: "Front door ↗" }).click();
  await delay(2500);
  await pose(look([0, bounds.maxZ + 6], [-138, 200], 0.1));
  await measure("outdoors-flying");
  screenshots.flyingOutdoors = await shot("flying-outdoors");
  // From below against the sky, wings spread: turned belly to the camera, above the view's centre.
  await studio({ distance: 2.1, drop: -0.45, angle: 0.25, pitch: 1.15, scale: 0.62 });
  screenshots.flyingOutdoorsBelow = await shot("flying-outdoors-below");
  // At night: the chase camera, and close.
  await studio(null);
  await page.evaluate(() => window.__night(true));
  await delay(900);
  screenshots.nightOutdoors = await shot("night-outdoors");
  await studio({ distance: 1.3, drop: 0.02, angle: 0.65, scale: 0.62 });
  screenshots.nightClose = await shot("night-close");
  await studio(null);
  await page.evaluate(() => window.__night(false));
  await delay(900);
  // 5. On the lift: a real click on a chair at the base; behind, side, side close, front close.
  await pose(look([-112, 176], [-150, 232], -0.02));
  await boardAChair();
  await delay(3500);
  await measure("riding-the-lift", 4);
  screenshots.seatedBehind = await shot("seated-behind");
  // A drag turns the view round the owl, 0.004 rad a pixel at the usual zoom (less zoomed in, so
  // turn first, then zoom): 393 px is a quarter turn.
  const close = async (name) => { await zoom(-4); await delay(800); const path = await shot(name); await zoom(4); await delay(300); return path; };
  await drag(393); await delay(800); screenshots.seatedSide = await shot("seated-side");
  screenshots.seatedSideClose = await close("seated-side-close");
  await drag(196); await delay(500); screenshots.seatedThreeQuarterClose = await close("seated-three-quarter-close");
  await drag(197); await delay(500); screenshots.seatedFrontClose = await close("seated-front-close");
  await page.keyboard.down("w"); await delay(60); await page.keyboard.up("w");
  await delay(1500);
  // 6. Skiing: at the top, a click on the waiting skis; into the first carves, then from the side.
  await pose(topPose);
  await page.waitForFunction(() => window.__wilds.skis(), null, { timeout: 30000 });
  const p = await page.evaluate(() => window.__wilds.skis());
  await page.mouse.click(p.x, p.y);
  await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
  const d = (await page.evaluate(() => window.__wilds.ski())).descent;
  await delay((d.wait + 4.5) * 1000);
  await measure("descending", 4);
  screenshots.skiingBehind = await shot("skiing-behind");
  await drag(393); await delay(300); screenshots.skiingSide = await shot("skiing-side");
  screenshots.skiingSideClose = await close("skiing-side-close");
  await drag(393); await delay(300); screenshots.skiingFrontClose = await close("skiing-front-close");
  await page.keyboard.down("w"); await delay(60); await page.keyboard.up("w");
  await delay(500);
  assert.deepEqual(errors, []);
  const result = { date: new Date().toISOString(), browser: await browser.version(), root, viewport: "1440x1000 DPR 1", renderer: "Chromium headless, ANGLE Metal", method: "Built production UI; empty scratch office, Building layout. Per pose: renderer.info sampled every 100 ms (median/p95/max), the owl's own visible meshes every 500 ms, frame interval and CPU of the last 40 paced frames.", metrics, boosting, screenshots };
  await writeFile(join(out, "measurements.json"), JSON.stringify(result, null, 2));
  console.log(`Evidence: ${out}`);

  /** A real click on a chair that can be boarded; the chairs move, so retry with a fresh point. */
  async function boardAChair() {
    for (let attempt = 0; attempt < 5; attempt++) {
      let chair = null;
      for (let i = 0; i < 100 && !chair; i++) { chair = await page.evaluate(() => window.__wilds.boardable()); if (!chair) await delay(200); }
      assert.ok(chair, "a chair that can be boarded is in view at the base");
      await page.mouse.click(chair.x, chair.y);
      try { await page.waitForFunction(() => window.__wilds.ski().riding, null, { timeout: 1500 }); return; } catch {}
    }
    assert.fail("a click on a chair boards it");
  }
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
