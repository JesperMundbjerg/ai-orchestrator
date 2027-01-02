// Evidence for the dive gear (avatars/diveGear*.ts, models/divegear.glb), in a headless scratch office.
// Only a free-port scratch office/temp HOME, started through the scratch launcher; always headless
// Chromium (ANGLE Metal), one browser, pages and browser closed in a finally. Run after `npm run build`:
//   node test/divegear.browser.mjs            (DIVEGEAR_OUTPUT=dir names where the evidence goes)
// It checks, for the eagle and then the butterfly: divegear.glb is not fetched in the office, and is
// fetched nearing the beach sea; above the water nothing of the gear is drawn; posed under the water
// (?wildsMeasure `under`) the mask, tank, hose, bubbles and torch are all drawn, within seven draws, and the
// jetpack stays away while B is held; close side, three-quarter and front views and a mid-distance one
// with the reef (an extra camera rendered once, the founder's own view untouched); then, with real
// keys, flying up through the surface takes the gear off (worn falls to 0 within its ease) and nosing
// down under the water puts it on again. A webm of each animal diving down and coming back up.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { WEAR_OFF_S, WEAR_ON_S } from "../src/ui/world/avatars/diveGear.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-divegear-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.DIVEGEAR_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "divegear-output-")), "divegear");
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

// The beach sea's dive site (regions/beach/region.ts: the reef at (8, -184), radius 20, + 25) and its water.
const SITE = { x: 8, z: -184 }, WATER = -0.8;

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
  /** What of the dive gear is drawn now, and the eye. */
  window.__gear = () => {
    const state = window.__store()?.getState();
    if (!state) return null;
    const g = state.scene.children.find((o) => o.name?.startsWith("founder-dive-gear-"));
    const pack = state.scene.getObjectByName("founder-jetpack");
    const bird = state.scene.getObjectByName("founder-bird");
    if (!g) return { mounted: false, eye: state.camera.position.toArray() };
    const shown = [];
    let calls = 0;
    g.traverse((o) => {
      let visible = o.visible;
      for (let p = o.parent; p && visible; p = p.parent) visible = p.visible;
      if (!visible || !o.isMesh) return;
      const scale = o.matrixWorld.getMaxScaleOnAxis();
      if (scale < 1e-6) return;
      calls++;
      shown.push(o.name || o.parent?.name);
    });
    return {
      mounted: true, animal: g.name.replace("founder-dive-gear-", ""), worn: g.userData.worn ?? 0, calls, shown,
      pieces: g.children.filter((c) => /_(mask|tank)$/.test(c.name) && c.visible).map((c) => c.name),
      hose: g.getObjectByName("founder-dive-hose")?.visible ?? false,
      bubbles: g.getObjectByName("founder-dive-bubbles")?.visible ?? false,
      jetpack: pack?.visible ?? false,
      eye: state.camera.position.toArray(), bird: bird?.getWorldPosition(bird.position.clone()).toArray(),
    };
  };
  /**
   * The founder from an extra camera, rendered once into the canvas and read back at once (the
   * founder's own view is drawn again on the next frame): `at` is where the camera stands in the
   * animal's frame (its units: -z ahead, +y up, +x its right), `look` the point it looks at.
   */
  window.__look = (at, look, fov = 40) => {
    const state = window.__store().getState();
    const bird = state.scene.getObjectByName("founder-bird");
    bird.updateWorldMatrix(true, false);
    const s = bird.scale.x;
    const cam = new state.camera.constructor(fov, state.size.width / state.size.height, 0.01, 200);
    const p = bird.position.clone(), q = bird.quaternion.clone();
    cam.position.set(at[0] * s, at[1] * s, at[2] * s).applyQuaternion(q).add(p);
    const target = p.clone().add(cam.position.clone().set(look[0] * s, look[1] * s, look[2] * s).applyQuaternion(q));
    cam.up.set(0, 1, 0).applyQuaternion(q);
    cam.lookAt(target);
    cam.updateMatrixWorld();
    state.gl.render(state.scene, cam);
    return state.gl.domElement.toDataURL("image/png");
  };
};

const result = { date: new Date().toISOString(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", animals: {} };
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  result.browser = await browser.version();

  for (const animal of ["eagle", "butterfly"]) {
    const r = result.animals[animal] = { steps: [] };
    const errors = [], models = [], failed = [];
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir: join(out, "video-tmp"), size: { width: 1280, height: 720 } } });
    const page = await context.newPage();
    try {
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
      page.on("response", (res) => { if (res.status() >= 400) failed.push(`${res.status()} ${new URL(res.url()).pathname}`); });
      page.on("request", (req) => { if (/\.glb$/.test(req.url())) models.push(req.url().split("/").pop()); });
      await page.addInitScript(init);
      await page.addInitScript((a) => localStorage.setItem("review-inbox.avatar", a), animal);
      await page.goto(`${url}/?wildsMeasure=1#/world`);
      await page.waitForFunction(() => window.__wilds?.read().chunks === 81 && window.__gear()?.mounted, null, { timeout: 40000 });
      const pose = async (p, wait = 1800) => {
        await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
        await page.waitForFunction(() => window.__wilds.read().pending === 0, null, { timeout: 30000 });
        await delay(wait);
      };
      const n = () => String(r.steps.length).padStart(2, "0");
      const shot = async (name, note = {}) => {
        const path = join(out, `${animal}-${n()}-${name}.png`);
        await page.screenshot({ path });
        r.steps.push({ name, path, gear: await page.evaluate(() => window.__gear()), ...note });
      };
      const look = async (name, at, target, fov) => {
        const path = join(out, `${animal}-${n()}-${name}.png`);
        const data = await page.evaluate(([a, t, f]) => window.__look(a, t, f), [at, target, fov]);
        await writeFile(path, Buffer.from(data.split(",")[1], "base64"));
        r.steps.push({ name, path, gear: await page.evaluate(() => window.__gear()) });
      };
      const hold = async (keys, ms) => { for (const k of keys) await page.keyboard.down(k); await delay(ms); for (const k of keys) await page.keyboard.up(k); };

      // 1. In the office: nothing of the gear fetched.
      await delay(1500);
      assert.ok(!models.some((m) => m.startsWith("divegear")), `divegear.glb not fetched in the office (${models})`);
      assert.ok(!models.some((m) => m.startsWith("torch")), `torch.glb not fetched in the office (${models})`);
      r.officeModels = [...models];

      // 2. Above the beach sea, over the dive site: fetched ahead of a dive, nothing drawn.
      await pose({ x: SITE.x, z: SITE.z + 40, yaw: 0, pitch: -0.15 }, 2500);
      await page.waitForFunction(() => performance.getEntriesByType("resource").some((e) => /\/divegear[^/]*\.glb$/.test(e.name)), null, { timeout: 20000 })
        .catch(async (e) => { throw new Error(`divegear.glb not fetched near the sea: ${JSON.stringify({ models, gear: await page.evaluate(() => window.__gear()), errors })}`, { cause: e }); });
      await delay(1500);
      const above = await page.evaluate(() => window.__gear());
      assert.equal(above.worn, 0, "off above the water");
      assert.equal(above.calls, 0, `nothing of the gear drawn above the water (${above.shown})`);
      await shot("above-the-sea");

      // 3. Under the water over the reef: all of it on, a handful of draws.
      await pose({ x: SITE.x - 4, z: SITE.z + 14, yaw: 0.4, pitch: -0.12, under: -3.2 }, 2200);
      const under = await page.evaluate(() => window.__gear());
      assert.equal(under.worn, 1, "worn under the water");
      assert.deepEqual(under.pieces.sort(), [`${animal}_mask`, `${animal}_tank`]);
      assert.ok(under.hose, "the hose drawn");
      // The gear's own five at most, and the torch's barrel and window (avatars/torchMesh.ts); in this light it is out, so no glare.
      assert.ok(under.calls >= 6 && under.calls <= 7, `${under.calls} draws: ${under.shown}`);
      assert.ok(!under.shown.includes("founder-dive-torch-glare"), "the torch is out in the light");
      await shot("under-chase-view");
      // Bubbles leave on the breath out (every 4.2 s): wait for one.
      await page.waitForFunction(() => window.__gear().bubbles, null, { timeout: 6000 });
      await delay(500);
      await shot("under-bubbles");
      // Close views, from its own frame (the eagle's units; the butterfly's frame is the same size).
      const head = animal === "eagle" ? [0, 0.17, -0.47] : [0, 0.01, -0.16];
      const mid = animal === "eagle" ? [0, 0.1, -0.15] : [0, 0.03, -0.05];
      const far = animal === "eagle" ? 1.6 : 0.9;
      await look("close-side", [far, mid[1] + 0.1, mid[2]], mid, 40);
      await look("close-three-quarter", [far * 0.75, mid[1] + far * 0.45, mid[2] - far * 0.7], mid, 40);
      await look("close-front", [0.15 * far, head[1] + 0.06, head[2] - far * 0.6], head, 40);
      await look("close-head", [far * 0.35, head[1] + 0.05, head[2] - far * 0.2], head, 40);
      await look("close-back", [0.1, mid[1] + far * 0.9, mid[2] + far * 0.55], mid, 40);
      await look("mid-distance-reef", [far * 4, far * 2.2, -far * 2.5], [0, -1.5, 0], 50);

      // 4. B held under the water: the jetpack stays away (the tank has its back).
      await page.keyboard.down("KeyB");
      await delay(600);
      const boosting = await page.evaluate(() => window.__gear());
      await page.keyboard.up("KeyB");
      assert.equal(boosting.jetpack, false, "no jetpack under the water");
      assert.equal(boosting.worn, 1, "the gear stays on while boosting under the water");
      r.boosting = boosting;
      await delay(1200);

      // 5. The surface with real keys: nose up, fly up through it; the gear comes off there.
      await pose({ x: SITE.x - 4, z: SITE.z + 14, yaw: 0.4, pitch: -0.12, under: -2.4 }, 1500);
      const ascent = [];
      await hold(["KeyW"], 700);
      await page.keyboard.down("ArrowUp");
      let surfacedAt = null, offAt = null;
      const t0 = Date.now();
      for (let i = 0; i < 120; i++) {
        const g = await page.evaluate(() => window.__gear());
        const t = (Date.now() - t0) / 1000;
        ascent.push({ t, eye: g.eye[1], bird: g.bird[1], worn: g.worn, calls: g.calls });
        // The animal (not the camera, which rides above it) reaching the surface.
        if (surfacedAt === null && g.bird[1] > WATER) { surfacedAt = t; await shot("surfacing"); }
        if (surfacedAt !== null && offAt === null && g.worn === 0) offAt = t;
        if (offAt !== null && t > offAt + 0.6) break;
        await delay(40);
      }
      await page.keyboard.up("ArrowUp");
      assert.ok(surfacedAt !== null, "flew up through the surface");
      assert.ok(offAt !== null && offAt - surfacedAt <= WEAR_OFF_S + 0.6, `off within its ease after surfacing (${surfacedAt} → ${offAt})`);
      await delay(800);
      const surfaced = await page.evaluate(() => window.__gear());
      // The last bubbles may still be rising to the surface to pop; nothing else.
      assert.deepEqual(surfaced.shown.filter((name) => name !== "founder-dive-bubbles"), [], "no gear drawn above the water");
      await shot("surfaced");
      r.ascent = { surfacedAt, offAt, samples: ascent };

      // 6. Down again: nose down and fly on, under the surface; the gear goes on.
      await hold(["KeyS"], 1200);
      await page.keyboard.down("ArrowUp");
      let underAt = null, onAt = null;
      const descent = [], t1 = Date.now();
      for (let i = 0; i < 150; i++) {
        const g = await page.evaluate(() => window.__gear());
        const t = (Date.now() - t1) / 1000;
        descent.push({ t, eye: g.eye[1], bird: g.bird[1], worn: g.worn });
        if (underAt === null && g.worn > 0) { underAt = t; await shot("going-under"); }
        if (underAt !== null && onAt === null && g.worn === 1) onAt = t;
        if (onAt !== null && t > onAt + 0.8) break;
        await delay(40);
      }
      await page.keyboard.up("ArrowUp");
      assert.ok(underAt !== null && onAt !== null && onAt - underAt <= WEAR_ON_S + 0.6, `on within its ease going under (${underAt} → ${onAt})`);
      await delay(600);
      await shot("under-again");
      r.descent = { underAt, onAt, samples: descent };
      r.models = models;
      r.errors = errors;
      r.failed = failed;
      assert.deepEqual(errors, [], "no page errors");
      assert.ok(!failed.some((f) => /\.(glb|js|webp|png)$/.test(f)), `nothing failed to load: ${failed.join(", ")}`);
    } finally {
      await page.close();
      const video = await page.video()?.path();
      await context.close();
      if (video) { await rename(video, join(out, `${animal}-dive.webm`)); r.video = join(out, `${animal}-dive.webm`); }
    }
  }
  await writeFile(join(out, "divegear.json"), JSON.stringify(result, null, 2));
  console.log(`divegear evidence: ${out}`);
} finally {
  await browser?.close();
  await stop();
}
