// Evidence for the orbiting camera (src/ui/world/orbit.ts): a drag swings the camera round the
// founder's animal and never turns it. In a headless scratch office (free port, temp HOME, integrations
// off), one browser, closed in a finally. Run after `npm run build`:
//   PLAYWRIGHT_MODULE=<playwright> node test/orbit.browser.mjs     (ORBIT_OUTPUT=dir for the evidence)
// For the standing eagle, on skis, on the chair, under the sea and the butterfly it drags 90° and 180°
// (and on round), screenshotting each side, and asserts the animal's heading did not move while the
// camera went from behind it to its face, and the camera stayed out of the ground. Then it records a
// webm of orbiting to the front and flying off with ↑: the camera swings back behind within ~1 s and
// the animal flies the way it faced. Writes orbit.json beside the screenshots.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { walkingHeight } from "../src/ui/world/wilds/land.ts";
import { SkiArea } from "../src/ui/world/regions/mountain/ski.ts";
import { runPoint } from "../src/ui/world/regions/mountain/steer.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-orbit-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.ORBIT_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "orbit-output-")), "orbit");
await mkdir(out, { recursive: true });
const root = process.cwd();
const bounds = planBuilding([], [], []).bounds;
const { child: office, stop } = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
  cwd: root,
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
office.stdout.on("data", (d) => { logs += d; });
office.stderr.on("data", (d) => { logs += d; });

// The R3F store (as test/avatar.browser.mjs finds it) and the founder's animal: where it is, which way
// it faces (its group's -z, in the xz plane) and where the camera is round it (0° in front, 180° behind).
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
  window.__founder = () => {
    const state = window.__store()?.getState();
    const g = state?.scene.getObjectByName("founder-bird");
    if (!g) return null;
    const names = new Set();
    g.traverse((o) => names.add(o.name));
    g.updateMatrixWorld(true);
    const e = g.matrixWorld.elements, p = { x: e[12], y: e[13], z: e[14] };
    // The group's -z axis: the way it faces.
    const fx = -e[8], fz = -e[10], heading = Math.atan2(fx, -fz);
    const c = state.camera.position, cx = c.x - p.x, cz = c.z - p.z;
    const around = Math.atan2(fx * cz - fz * cx, fx * cx + fz * cz);
    return { butterfly: names.has("ButterflyRig"), eagle: [...names].some((n) => n.startsWith("primary_R")), ...p, heading, around: Math.abs(around) * 180 / Math.PI, camera: { x: c.x, y: c.y, z: c.z }, cameraBack: Math.hypot(cx, c.y - p.y, cz) };
  };
};

const turned = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) * 180 / Math.PI;
const result = { date: new Date().toISOString(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", scenes: {} };
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  result.browser = await browser.version();
  const errors = [];
  const open = async (video) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, ...(video ? { recordVideo: { dir: join(out, "video-tmp"), size: { width: 1280, height: 720 } } } : {}) });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
    await page.addInitScript(init);
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81 && window.__founder()?.eagle, null, { timeout: 30000 });
    return { context, page };
  };
  const helpers = (page) => {
    const pose = async (p, wait = 1800) => {
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
      await page.waitForFunction(() => window.__wilds.read().pending === 0);
      await delay(wait);
    };
    // 0.004 rad a pixel at the usual zoom: 393 px is a quarter turn round the animal.
    const drag = async (dx, dy = 0) => { await page.mouse.move(640, 300); await page.mouse.down(); for (let i = 1; i <= 12; i++) await page.mouse.move(640 + dx * i / 12, 300 + dy * i / 12); await page.mouse.up(); };
    const founder = () => page.evaluate(() => window.__founder());
    const shot = async (scene, name) => {
      const path = join(out, `${scene}-${name}.png`);
      await page.screenshot({ path });
      return path;
    };
    // Behind, then 90°, 180° (its face) and 270° round, the heading held, the camera out of the ground.
    const orbitRound = async (scene, { still = true, settle = 700, ground = true } = {}) => {
      const sides = [];
      const was = await founder();
      for (const [name, dx] of [["behind", 0], ["right-side", 393], ["front", 393], ["left-side", 393], ["behind-again", 393]]) {
        if (dx) await drag(dx);
        await delay(settle);
        const f = await founder(), ground = walkingHeight(f.camera.x, f.camera.z, bounds);
        sides.push({ name, around: +f.around.toFixed(1), headingTurned: +turned(f.heading, was.heading).toFixed(2), cameraOverGround: +(f.camera.y - ground).toFixed(2), cameraBack: +f.cameraBack.toFixed(2), path: await shot(scene, name) });
      }
      const s = Object.fromEntries(sides.map((x) => [x.name, x]));
      // Over the land the camera keeps 0.6 m over the ground or water (under the sea, over the seabed instead).
      if (ground) for (const x of sides) assert.ok(x.cameraOverGround >= 0.55, `${scene} ${x.name}: the camera out of the ground (${x.cameraOverGround})`);
      if (still) for (const x of sides) assert.ok(x.headingTurned < 1, `${scene} ${x.name}: a drag left the heading (${x.headingTurned}°)`);
      assert.ok(s.behind.around > 150, `${scene}: the camera starts behind (${s.behind.around}°)`);
      assert.ok(s.front.around < 45, `${scene}: 180° round shows its front (${s.front.around}°)`);
      assert.ok(s["right-side"].around > 45 && s["right-side"].around < 135, `${scene}: a side (${s["right-side"].around}°)`);
      return sides;
    };
    return { pose, drag, founder, shot, orbitRound };
  };

  // 1-5 in one page: the eagle standing, under the sea, on the chair, on skis; then the butterfly.
  {
    const { context, page } = await open(false);
    const { pose, drag, founder, shot, orbitRound } = helpers(page);
    try {
      await pose({ x: -40, z: 200, yaw: 0.6, pitch: -0.12 });
      result.scenes.standing = await orbitRound("eagle-standing");
      // Up and down: the camera's pitch keeps to its limits and out of the ground, the heading held.
      const before = await founder();
      await drag(0, 600); await delay(600);
      const low = await founder();
      await shot("eagle-standing", "from-above");
      await drag(0, -1200); await delay(600);
      const high = await founder();
      await shot("eagle-standing", "from-below");
      result.scenes.pitch = { fromAbove: low.camera.y - low.y, fromBelow: high.camera.y - high.y, overGround: high.camera.y - walkingHeight(high.camera.x, high.camera.z, bounds), headingTurned: turned(high.heading, before.heading) };
      assert.ok(result.scenes.pitch.fromAbove > 1.5, "dragging down looks from above");
      assert.ok(result.scenes.pitch.overGround >= 0.55, `looking up from below keeps the camera out of the ground (${result.scenes.pitch.overGround})`);
      assert.ok(result.scenes.pitch.headingTurned < 1);
      // Turning with D keeps the orbit relative to the eagle.
      await drag(0, 600); await drag(393); await delay(400);
      const side = await founder();
      await page.keyboard.down("d"); await delay(700); await page.keyboard.up("d"); await delay(700);
      const turnedBy = await founder();
      result.scenes.turnKeepsOrbit = { headingTurned: turned(turnedBy.heading, side.heading), aroundBefore: side.around, aroundAfter: turnedBy.around };
      assert.ok(result.scenes.turnKeepsOrbit.headingTurned > 30, "D turned the eagle");
      assert.ok(Math.abs(turnedBy.around - side.around) < 10, "and the camera kept its place round it");

      // Under the beach sea, over the reef.
      // (The reef mounts once the beach is near: stop by it first, as test/divegear.browser.mjs does.)
      await pose({ x: 8, z: -144, yaw: 0, pitch: -0.15 }, 2500);
      await pose({ x: 4, z: -170, yaw: 0.4, pitch: -0.12, under: -3.2 }, 2500);
      const dived = await founder();
      assert.ok(dived.y < -1.5 && dived.camera.y < -1, `under the sea (eagle ${dived.y.toFixed(2)}, camera ${dived.camera.y.toFixed(2)})`);
      result.scenes.underSea = await orbitRound("eagle-under-sea", { ground: false });

      // On the chair: the Areas menu to the lift base, a click on a chair.
      await page.getByRole("button", { name: /Areas/ }).click();
      await page.getByRole("menuitem", { name: /Lift base/ }).click();
      await page.waitForFunction(() => window.__wilds.boardable?.(), null, { timeout: 20000 });
      await delay(1000);
      const chair = await page.evaluate(() => window.__wilds.boardable());
      await page.mouse.click(chair.x, chair.y);
      await page.waitForFunction(() => window.__wilds.ski().riding, null, { timeout: 5000 });
      await delay(2500);
      // The chair turns a little as it climbs, so the seat's own heading is allowed to drift.
      result.scenes.chair = await orbitRound("eagle-chair", { still: false, settle: 500 });
      for (const x of result.scenes.chair) assert.ok(x.headingTurned < 8, `on the chair the owl faces up the line (${x.headingTurned}°)`);
      assert.ok(await page.evaluate(() => !!window.__wilds.ski().riding), "a drag keeps it on the chair");
      await page.keyboard.down("ArrowUp"); await delay(150); await page.keyboard.up("ArrowUp"); // off the chair (held across a frame)
      await page.waitForFunction(() => !window.__wilds.ski().riding, null, { timeout: 5000 });

      // On skis: K on the run, then round the skier while it skis (steering unchanged: no key).
      const area = new SkiArea(bounds);
      const q = runPoint(area, 150, 0), back = 3.2;
      await pose({ x: q.x - Math.sin(q.yaw) * back, z: q.z - Math.cos(q.yaw) * back, yaw: Math.atan2(Math.sin(q.yaw), -Math.cos(q.yaw)), pitch: -0.2, lift: 0.1 }, 1500);
      await page.waitForFunction(() => window.__wilds.skisHere?.().ready, null, { timeout: 20000 }).catch(async (e) => { throw new Error(`skis not ready: ${JSON.stringify(await page.evaluate(() => ({ here: window.__wilds.skisHere(), ski: window.__wilds.ski(), founder: window.__founder() })))}`, { cause: e }); });
      await page.keyboard.press("k");
      await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 5000 });
      await delay(3000);
      result.scenes.skis = await orbitRound("eagle-skis", { still: false, settle: 350 });
      assert.ok(await page.evaluate(() => !!window.__wilds.ski().skiing), "a drag keeps the skis on");
      await page.keyboard.down("ArrowUp"); await delay(150); await page.keyboard.up("ArrowUp"); // skis off

      // The butterfly, standing in the forest.
      await page.getByRole("button", { name: /Avatar/ }).click();
      await page.getByRole("menuitemradio", { name: "Peacock butterfly" }).click();
      await page.waitForFunction(() => window.__founder()?.butterfly, null, { timeout: 15000 });
      await pose({ x: -40, z: 200, yaw: 0.6, pitch: -0.12 }, 2500);
      result.scenes.butterfly = await orbitRound("butterfly-standing");
      result.helpText = await page.getByRole("button", { name: "Controls" }).click().then(() => page.getByRole("dialog", { name: "Office controls" }).innerText());
      assert.match(result.helpText, /drag to swing the camera round your butterfly/);
      assert.doesNotMatch(result.helpText, /drag to look around/);
      await page.keyboard.press("Escape");
      await page.evaluate(() => localStorage.removeItem("review-inbox.avatar"));
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
    }
  }

  // 6. A webm: orbit round to the eagle's face, then fly off with ↑; the camera swings back behind.
  {
    const { context, page } = await open(true);
    const { pose, drag, founder, shot } = helpers(page);
    const video = page.video();
    try {
      await pose({ x: -40, z: 200, yaw: 0.6, pitch: -0.12 }, 1500);
      await page.keyboard.down("w"); await delay(500); await page.keyboard.up("w");
      await drag(393 * 2, 0); await delay(500);
      const front = await founder();
      await drag(-200, 0); await delay(400); await drag(200, 0); await delay(400);
      await shot("fly-off", "0-front");
      const samples = [];
      const t0 = Date.now();
      await page.keyboard.down("ArrowUp");
      while (Date.now() - t0 < 2500) { const f = await founder(); samples.push({ t: (Date.now() - t0) / 1000, around: +f.around.toFixed(1), x: f.x, z: f.z, heading: f.heading }); await delay(80); }
      await page.keyboard.up("ArrowUp");
      await shot("fly-off", "1-behind");
      await delay(800);
      const at1 = samples.find((s) => s.t >= 1.1) ?? samples.at(-1), last = samples.at(-1);
      const flown = { x: last.x - front.x, z: last.z - front.z }, dir = Math.atan2(flown.x, -flown.z);
      result.scenes.flyOff = { startAround: front.around, aroundAt1s: at1.around, aroundEnd: last.around, flewAlongHeading: +turned(dir, front.heading).toFixed(1), samples };
      assert.ok(front.around < 30, `orbited to its face first (${front.around}°)`);
      assert.ok(at1.around > 150, `the camera is back behind within about a second (${at1.around}° at ${at1.t}s)`);
      assert.ok(result.scenes.flyOff.flewAlongHeading < 20, `it flew the way it faced, not towards the camera (${result.scenes.flyOff.flewAlongHeading}°)`);
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
      if (video) await rename(await video.path(), join(out, "orbit-then-fly-off.webm")).catch(() => {});
    }
  }
  assert.deepEqual(errors, [], "no page errors");
  await writeFile(join(out, "orbit.json"), JSON.stringify(result, null, 2));
  console.log(`Orbit browser check passed. Evidence: ${out}`);
} finally {
  await browser?.close().catch(() => {});
  await stop();
}
