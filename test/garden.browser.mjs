// The garden's look and cost, before and after: fixed views, a screenshot and the frame's cost each.
//   npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/garden.browser.mjs --out DIR --name after
//   … --root DIR   photographs another built checkout; --views usual,pond   only those.
//   … --film       also films the eagle flying over the beds, 8 s at 30 frames a second (needs ffmpeg).
// Isolated scratch office with nobody in it, headless Chromium on ANGLE Metal, both closed in finally.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { values: args } = parseArgs({ options: { out: { type: "string" }, root: { type: "string", default: process.cwd() }, name: { type: "string", default: "after" }, views: { type: "string" }, film: { type: "boolean", default: false } } });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(args.root);
const home = await mkdtemp(join(tmpdir(), "garden-look-"));
const out = resolve(args.out ?? await mkdtemp(join(tmpdir(), "garden-look-out-")));
await mkdir(out, { recursive: true });

// Where you stand (x, z), which way you look (yaw 0 north, positive to the right) and how far down. The eagle stands there; the camera is 3.2 m behind it.
const VIEWS = {
  usual: { x: 0, z: 8.8, yaw: 0, pitch: -0.12 },
  clearing: { x: 2.2, z: 1.2, yaw: -0.35, pitch: -0.3 },
  walk: { x: -6.8, z: -1.9, yaw: 0.9, pitch: -0.35 },
  pond: { x: -6.9, z: 4.6, yaw: -0.85, pitch: -0.38 },
  bed: { x: 1.6, z: -2.3, yaw: 0.35, pitch: -0.32 },
  border: { x: 7.2, z: 0.6, yaw: 0.75, pitch: -0.42 },
  feeders: { x: 6.2, z: 4.2, yaw: 0.95, pitch: -0.4 },
  room: { x: -4, z: -12.2, yaw: Math.PI - 0.25, pitch: -0.14 },
  // Outside the garden: a bay, the lounge, a reading nook, along the planters by the walk, the door's and the lounge's pots, and a planter close up.
  bay: { x: 0.6, z: -13.4, yaw: 0.55, pitch: -0.22 },
  lounge: { x: -6.6, z: 9.9, yaw: 2.55, pitch: -0.25 },
  nook: { x: 17.2, z: -13.6, yaw: 0.8, pitch: -0.3 },
  planter: { x: 1.4, z: -9.7, yaw: 1.3, pitch: -0.4 },
  pots: { x: -1.7, z: 14.4, yaw: 2.75, pitch: -0.32 },
  ivy: { x: -4.6, z: 11.6, yaw: 1.05, pitch: -0.3 },
  above: { x: 0, z: 1.5, yaw: 0, pitch: -1.1, lift: 0.62 },
};
const wanted = args.views ? args.views.split(",") : Object.keys(VIEWS);
for (const v of wanted) assert.ok(VIEWS[v], `no view ${v}`);

/** In the page before anything loads: notes what each texture holds. */
const init = () => {
  localStorage.setItem("review-inbox.office-layout", "building");
  const c = window.__garden = { textures: new Map() };
  const P = WebGL2RenderingContext.prototype;
  const wrap = (name, after) => { const f = P[name]; P[name] = function (...a) { const r = f.apply(this, a); after.call(this, a); return r; }; };
  // The scene, through React's own devtools hook, to time a frame drawn on its own.
  const roots = new Set();
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: (_, r) => roots.add(r), onCommitFiberUnmount: () => {} };
  c.store = () => {
    let api;
    const visit = (f) => { for (; f && !api; f = f.sibling) { const p = f.memoizedProps; if (p?.value?.getState && p.value.getState()?.scene) api = p.value; visit(f.child); } };
    for (const r of roots) visit(r.current);
    return api.getState();
  };
  // For the film: time stands still once held, and `step` moves it on and draws that one frame.
  let held = null, last = 0;
  const waiting = new Map(), now = performance.now.bind(performance), ask = requestAnimationFrame.bind(window), cancel = cancelAnimationFrame.bind(window);
  performance.now = () => held ?? now();
  window.requestAnimationFrame = (f) => {
    if (held === null) return ask((t) => held === null ? f(t) : waiting.set(--last, f));
    waiting.set(--last, f);
    return last;
  };
  window.cancelAnimationFrame = (id) => id < 0 ? void waiting.delete(id) : cancel(id);
  c.hold = () => { held = now(); };
  c.step = (ms) => { held += ms; c.store().invalidate(); const due = [...waiting.values()]; waiting.clear(); for (const f of due) f(held); };
  let bound = null;
  wrap("bindTexture", ([, t]) => { bound = t; });
  wrap("texStorage2D", ([, levels, , w, h]) => bound && c.textures.set(bound, `${w}x${h}${levels > 1 ? " with mips" : ""}`));
  wrap("deleteTexture", ([t]) => c.textures.delete(t));
};

let office, browser, logs = "";
try {
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const port = socket.address().port;
  await new Promise((r) => socket.close(r));
  assert.notEqual(port, 4870);
  const url = `http://localhost:${port}`;
  office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
    cwd: root,
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [office.child.stdout, office.child.stderr]) s.on("data", (d) => { logs += d; });
  for (let i = 0; ; i++) {
    try { const r = await fetch(`${url}/api/world`); if (r.ok) { assert.equal((await r.json()).agents.length, 0, "a scratch office must not see any live agents"); break; } } catch (e) { if (e instanceof assert.AssertionError) throw e; }
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => { if (r.status() >= 400 && r.url().includes("/assets/")) errors.push(`${r.status()} ${r.url()}`); });
  page.on("console", (m) => { if ((m.type() === "error" && !/Failed to load resource/.test(m.text())) || /THREE\.WebGLProgram|GL_INVALID/.test(m.text())) errors.push(m.text().slice(0, 2000)); });
  await page.addInitScript(init);
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 40000 });
  // Only the 3D view in the pictures: the panels over it are not what is compared.
  await page.addStyleTag({ content: ".world > :not(:has(canvas)), .topbar { visibility: hidden !important; }" });
  const rows = [];
  for (const name of wanted) {
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), VIEWS[name]);
    await delay(1300);
    // The colour pass alone, from the renderer's own count of its last frame (shadows are redrawn at most five times a second).
    const row = await page.evaluate(async () => {
      let least = null;
      for (let i = 0; i < 14; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        const { calls, triangles } = window.__wilds.read();
        if (!least || calls < least.calls) least = { calls, triangles };
      }
      return least;
    });
    await page.screenshot({ path: join(out, `${args.name}-${name}.jpg`), type: "jpeg", quality: 90 });
    // A frame from the first command until the GPU has finished it, without the shadow pass: eight drawn
    // and waited for together, the middle of fifteen such tries.
    const ms = await page.evaluate(() => {
      const { gl, scene, camera } = window.__garden.store(), g = gl.getContext(), px = new Uint8Array(4), took = [];
      const wait = () => g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
      gl.shadowMap.needsUpdate = false;
      for (let i = 0; i < 15; i++) { wait(); const t = performance.now(); for (let k = 0; k < 8; k++) gl.render(scene, camera); wait(); took.push((performance.now() - t) / 8); }
      return Math.round(took.sort((a, b) => a - b)[7] * 100) / 100;
    });
    // Shimmer: the camera slides sideways two millimetres at a time, under a pixel; how far each pixel
    // jumps off the line between its neighbours in time, averaged over the picture's lower part (0 to
    // 255). Then the same without the low plants, to tell their share.
    const [shimmer, unplanted] = await page.evaluate(() => {
      const { gl, scene, camera } = window.__garden.store(), g = gl.getContext(), w = gl.domElement.width, h = Math.floor(gl.domElement.height * 0.6);
      const read = () => {
        const eye = camera.position.clone(), right = eye.clone().set(1, 0, 0).applyQuaternion(camera.quaternion).multiplyScalar(0.002), seen = [];
        let jump = 0;
        for (let i = 0; i < 7; i++) {
          camera.position.add(right);
          gl.render(scene, camera);
          const px = new Uint8Array(w * h * 4);
          g.readPixels(0, 0, w, h, g.RGBA, g.UNSIGNED_BYTE, px);
          seen.push(px);
          if (seen.length > 3) seen.shift();
          if (seen.length === 3) for (let k = 1; k < px.length; k += 4) jump += Math.abs(seen[0][k] - 2 * seen[1][k] + seen[2][k]);
        }
        camera.position.copy(eye);
        return Math.round((jump / 5 / (w * h)) * 100) / 100;
      };
      const all = read(), plants = [];
      scene.traverse((o) => { if (o.material?.name === "Garden plant") plants.push(o); });
      for (const o of plants) o.visible = false;
      const without = read();
      for (const o of plants) o.visible = true;
      return [all, without];
    });
    rows.push({ view: name, ...row, ms, shimmer, unplanted });
  }
  const textures = await page.evaluate(() => { const n = {}; for (const t of window.__garden.textures.values()) n[t] = (n[t] ?? 0) + 1; return n; });
  await writeFile(join(out, `${args.name}.json`), JSON.stringify({ rows, textures, errors }, null, 2));
  console.table(rows);
  console.log(JSON.stringify(textures), `\n${out}`);
  if (args.film) {
    // Real keys on a clock moved a thirtieth of a second a picture, so every picture is whole and none is
    // late: shimmer shows as it would on a fast screen, which a recording of the page would smear away.
    const stills = join(home, "film");
    await mkdir(stills);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), { x: -8.6, z: -0.7, yaw: 1.35, pitch: -0.42 });
    await delay(1300);
    await page.evaluate(() => window.__garden.hold());
    // Along the long bed, then round to the left and back over it.
    const keys = { 8: ["down", "ArrowUp"], 95: ["down", "KeyA"], 190: ["up", "KeyA"], 232: ["up", "ArrowUp"] };
    const path = [];
    for (let i = 0; i < 240; i++) {
      if (keys[i]) await page.keyboard[keys[i][0]](keys[i][1]);
      await page.evaluate(() => window.__garden.step(1000 / 30));
      await page.screenshot({ path: join(stills, `${String(i).padStart(3, "0")}.jpg`), type: "jpeg", quality: 95 });
      if (i % 20 === 0) path.push(await page.evaluate(() => window.__garden.store().camera.position.toArray().map((v) => Math.round(v * 10) / 10)));
    }
    console.log("the film's camera, every 20 pictures:", path.map((p) => p.join(",")).join("  "));
    execFileSync("ffmpeg", ["-y", "-framerate", "30", "-i", join(stills, "%03d.jpg"), "-c:v", "libx264", "-crf", "17", "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(out, `${args.name}-flight.mp4`)], { stdio: "ignore" });
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await office?.stop();
  await rm(home, { recursive: true, force: true });
}
