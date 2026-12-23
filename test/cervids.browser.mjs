// npm run build && CERVID_OUTPUT=/dir PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/cervids.browser.mjs
// The forest's red deer (models/deer.glb, herd.ts), looked at in the built office: close-ups of a stag
// and a hind (side, three-quarter, grazing) by day and at night, a herd as it wanders, one grazing,
// one fleeing, and a short video each of a walk and a flight (timestamps kept: the page's own
// frames, 1440×1000). With WILDS_OFFICE_ROOT=<a built older checkout> it takes only what an
// older office has (the herd and the flight, with whatever deer it draws): the "before" side.
// Isolated scratch office (temporary HOME and data, free port, no integrations), started through
// scripts/lib/scratch-office.ts; headless Chromium on ANGLE Metal; closed in finally.
// The close-ups put one deer of the live herd's own instanced mesh where the camera looks, from a
// test-only frame callback (the shipped herd, material and lights; the other deer hidden meanwhile).
// The office has no night: the night views dim the scene's own sky and lights from the page, as
// test/owl-look.browser.mjs does, then put them back.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, rename, readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { ground } from "../src/ui/world/wilds/land.ts";
import { rows as clipRows } from "../src/ui/world/wilds/cervidRig.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "cervids-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.CERVID_OUTPUT ?? join(home, "cervids");
await mkdir(out, { recursive: true });
const root = process.env.WILDS_OFFICE_ROOT ?? process.cwd();
const before = !!process.env.WILDS_OFFICE_ROOT;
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
  // Where the camera looks, `distance` ahead on the level, and the camera's heading.
  window.__ahead = (distance) => {
    const cam = window.__store().getState().camera;
    const yaw = Math.atan2(-Math.sin(cam.rotation.y), -Math.cos(cam.rotation.y));
    const f = cam.getWorldDirection(cam.position.clone()); f.y = 0; f.normalize();
    return { x: cam.position.x + f.x * distance, z: cam.position.z + f.z * distance, camX: cam.position.x, camZ: cam.position.z, yaw };
  };
  // One deer of the herd's near mesh at { x, y, z, yaw, clip row a/b/blend, antlers }, the others and
  // the founder's bird hidden; null gives the herd back.
  window.__studio = (shot) => {
    const api = window.__store(), state = api.getState();
    window.__studioShot = shot;
    if (!window.__studioRef) {
      window.__studioRef = { current: (s) => {
        const o = window.__studioShot, near = s.scene.getObjectByName("Wilds — deer herd, lod 0"), far = s.scene.getObjectByName("Wilds — deer herd, lod 1");
        const bird = s.scene.getObjectByName("founder-bird");
        if (bird) bird.visible = !o && !window.__hideBird;
        if (!o || !near) return;
        near.count = 1; far.count = 0;
        const m = near.instanceMatrix.array, c = Math.cos(o.yaw), sn = Math.sin(o.yaw);
        m.set([c, 0, -sn, 0, 0, 1, 0, 0, sn, 0, c, 0, o.x, o.y, o.z, 1], 0);
        near.instanceMatrix.needsUpdate = true;
        const a = near.geometry.getAttribute("instanceAnimA"), b = near.geometry.getAttribute("instanceAnimB");
        a.setXYZW(0, o.row, o.row, 0, 0); b.setXYZW(0, o.row, o.row, 0, o.antlers ? 1 : 0);
        a.needsUpdate = b.needsUpdate = true;
      } };
      state.internal.subscribe(window.__studioRef, 0, api);
    }
    state.invalidate();
  };
  // How far behind the founder's bird the camera rides (the chase camera), on the level.
  window.__chase = () => {
    const s = window.__store().getState(), cam = s.camera, bird = s.scene.getObjectByName("founder-bird");
    return Math.hypot(cam.position.x - bird.position.x, cam.position.z - bird.position.z);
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
  const errors = [], screenshots = {}, videos = {};
  const open = async (video) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, ...(video ? { recordVideo: { dir: join(out, "video-tmp"), size: { width: 1440, height: 1000 } } } : {}) });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
    await page.addInitScript(init);
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    await page.getByRole("button", { name: "Front door ↗" }).click();
    await delay(1500);
    return { context, page };
  };
  const tools = (page) => {
    const read = () => page.evaluate(() => window.__wilds.read());
    const pose = async (p, wait = 1500) => {
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
      await page.waitForFunction(() => window.__wilds.read().pending === 0);
      await delay(wait);
    };
    const shot = async (name) => { const path = join(out, `${name}.png`); await page.screenshot({ path }); screenshots[name] = path; };
    /** A deer of the live herd, or after walking further on into the forest. */
    const findDeer = async (want = () => true) => {
      for (let z = 60; z < 900; z += 40) {
        const deer = (await read()).animals.filter((a) => a.kind === "deer" && want(a));
        if (deer.length) return deer;
        await pose({ x: 0, z, yaw: 0 }, 600);
      }
      throw new Error("no deer found");
    };
    return { read, pose, shot, findDeer };
  };

  // 1. Close-ups (after only): a stag and a hind, side and three-quarter, standing and grazing; then night.
  if (!before && !process.env.CERVID_SKIP_CLOSE) {
    const { context, page } = await open(false);
    const { read, pose, shot } = tools(page);
    // A clearing near the door, looking along the trail; the model loads once the view is outside.
    await pose(look([0, bounds.maxZ + 30], [0, bounds.maxZ + 80], -0.3), 1200);
    await page.waitForFunction(() => window.__wilds.read().herd, null, { timeout: 30000 });
    const { start } = clipRows(), rows = { stand: start.stand + 10, graze: start.graze + 12, walk: start.walk + 6 };
    const studio = async (name, { distance = 5.6, angle, clip = "stand", antlers }) => {
      const at = await page.evaluate((d) => window.__ahead(d), distance);
      const y = ground(at.x, at.z, bounds);
      // angle 0: broadside to the camera, facing its right; π/4: three-quarter, toward the camera.
      const toCam = Math.atan2(at.camX - at.x, at.camZ - at.z);
      await page.evaluate((s) => window.__studio(s), { x: at.x, y, z: at.z, yaw: toCam - Math.PI / 2 + angle, row: rows[clip], antlers });
      await delay(900);
      await shot(name);
    };
    await studio("stag-side", { angle: 0, antlers: true });
    await studio("stag-three-quarter", { angle: Math.PI / 4, antlers: true });
    await studio("hind-side", { angle: 0, antlers: false });
    await studio("hind-three-quarter", { angle: Math.PI / 4, antlers: false });
    await studio("hind-grazing", { angle: 0.2, clip: "graze", antlers: false });
    await studio("stag-walking", { angle: 0.1, clip: "walk", antlers: true });
    await page.evaluate(() => window.__night(true));
    await studio("night-stag-three-quarter", { angle: Math.PI / 4, antlers: true });
    await studio("night-hind-side", { distance: 7, angle: 0, antlers: false });
    await page.evaluate(() => { window.__night(false); window.__studio(null); });
    await delay(500);
    assert.ok((await read()).herd);
    await page.close(); await context.close();
  }

  // 2. The live herd: a few deer as they wander, one grazing, then a flight, recorded.
  const { context, page } = await open(true);
  const { read, pose, shot, findDeer } = tools(page);
  await page.evaluate(() => { window.__hideBird = true; window.__studio(null); });
  await pose({ x: 0, z: 80, yaw: 0 }, 800);
  if (!before) await page.waitForFunction(() => window.__wilds.read().herd, null, { timeout: 30000 });
  const chase = await page.evaluate(() => window.__chase());
  const started = Date.now();
  const deer = await findDeer();
  const herd = deer.reduce((best, a) => (deer.filter((b) => Math.hypot(b.x - a.x, b.z - a.z) < 12).length > deer.filter((b) => Math.hypot(b.x - best.x, b.z - best.z) < 12).length ? a : best), deer[0]);
  // Just past a deer's flight distance from the bird, and watch for 6 s.
  // The (hidden) bird `d` from the deer, which is what the deer shies from; the camera rides `chase` further back.
  const back = (a, d, side = 0) => [a.x + Math.sin(side) * d, a.z + Math.cos(side) * d];
  /** The bird `d` from deer `a` on `side`, the camera looking down at its shoulder from where it rides. */
  const aim = async (a, d, side = 0, wait = 1200, lift = 0.12) => {
    const from = back(a, d, side);
    await pose(look(from, [a.x, a.z], -0.1, lift), 300);
    const [cx, cy, cz] = (await read()).position;
    await pose(look(from, [a.x, a.z], -Math.atan2(cy - (ground(a.x, a.z, bounds) + 0.8), Math.hypot(cx - a.x, cz - a.z)), lift), wait);
  };
  // From four sides, a little above (the forest's trees hide a deer from one side or another).
  for (let i = 0; i < 4; i++) { await aim(herd, 10, (i * Math.PI) / 2, 1200, 0.17); await shot(`herd-${i}`); }
  await delay(5000);
  await shot("herd-later");
  const grazing = (await read()).animals.find((a) => a.kind === "deer" && a.clip === "graze");
  if (grazing) for (let i = 0; i < 2; i++) { await aim(grazing, 9, 0.6 + i * Math.PI, 900, 0.2); await shot(`grazing-${i}`); }
  const target = (await read()).animals.find((a) => a.kind === "deer") ?? herd;
  await aim(target, 9, 1.2, 1500, 0.17);
  const walkFrom = (Date.now() - started) / 1000;
  await delay(3000);
  // Step in to 3 m of where it is now: it bolts.
  const flightFrom = (Date.now() - started) / 1000;
  const now = (await read()).animals.find((a) => a.id === target.id) ?? target;
  await aim(now, 3, 1.2, 100, 0.22);
  let ran = false;
  for (let i = 0; i < 4; i++) {
    await delay(350); await shot(`fleeing-${i}`);
    ran ||= (await read()).animals.some((a) => a.kind === "deer" && a.fleeing && a.clip === "run");
  }
  if (!before) assert.ok(ran, "a deer near the founder runs");
  await delay(1500);
  const video = page.video();
  await page.close(); await context.close();
  const raw = await video.path();
  await rename(raw, join(out, "deer-walk-and-flight.webm"));
  videos.walkAndFlight = { file: "deer-walk-and-flight.webm", walkFromSeconds: walkFrom, flightFromSeconds: flightFrom };
  for (const f of await readdir(join(out, "video-tmp")).catch(() => [])) await rm(join(out, "video-tmp", f));
  await rm(join(out, "video-tmp"), { recursive: true, force: true });

  assert.deepEqual(errors, []);
  const result = { chaseMetres: chase, date: new Date().toISOString(), browser: await browser.version(), url, before, viewport: "1440x1000 DPR 1", renderer: "Chromium headless, ANGLE Metal", screenshots, videos, errors };
  await writeFile(join(out, "cervids.json"), JSON.stringify(result, null, 2));
  console.log(`Evidence: ${out}`);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
