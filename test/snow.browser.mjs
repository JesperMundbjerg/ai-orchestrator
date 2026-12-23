// The snow and the land in the built UI, at fixed camera spots: a frame at each, with the draw calls,
// triangles and live GPU buffer bytes there, to compare a build before a change with one after it.
// Build first; needs no real office (a free-port scratch office, headless Chromium, both closed in finally).
//
//   SNOW_OUTPUT=<dir> [WILDS_OFFICE_ROOT=<built checkout>] [SNOW_SPOTS=door,slope] node test/snow.browser.mjs
//
// SNOW_SKI=1 also puts the skis on at the top (K) and takes a frame every 1.5 s of the way down.
// SNOW_VIDEO=1 takes 10 s of the way down as 30 exact frames a second (video/*.jpg).
// SNOW_GPU=1 measures the GPU's milliseconds a frame at a few spots, at the office's highest pixel ratio (run alone).
// SNOW_CREEP=1 walks slowly over the snow and writes how much still pixels flicker (snow and far mountain).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.SNOW_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "snow-output-")), "snow");
await mkdir(out, { recursive: true });
const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
const lawn = planBuilding([], [], []).bounds.maxZ;
export const SPOTS = {
  "door": look([0, lawn + 6], [-138, 200], 0.1),
  "door-lifted": look([0, lawn + 9], [-250, 480], 0.05, 0.3),
  "slope-down": look([-172, 372], [-150, 310], -0.22),
  "slope-up": look([-128, 272], [-168, 360], 0.1),
  "slope-ground": look([-150, 312], [-140, 296], -0.6),
  "ski-run": look([-196, 420], [-162, 338], -0.15, 0.1),
  "lift": look([-190, 330], [-226, 410], -0.05, 0.6),
  "lift-side": look([-191, 328], [-120, 330], -0.3, 0.6),
  "steep": look([-300, 470], [-275, 515], 0.15),
  "snow-line": look([-60, 330], [-130, 380], 0.12, 0.1),
  "lift-base": look([-112, 176], [-150, 232], -0.02),
  "wide": look([-70, 300], [-170, 340], -0.12, 0.25),
  "far-side": look([260, 640], [-300, 560], 0.02, 0.4),
  "meadow": look([40, 420], [40, 560], -0.12),
  "meadow-lake": look([60, 90], [160, 60], -0.14, 0.1),
};
const only = process.env.SNOW_SPOTS?.split(",");
const SETTLE = 4000, STEP = 100;

const home = await mkdtemp(join(tmpdir(), "inbox-snow-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`, root = process.env.WILDS_OFFICE_ROOT ?? process.cwd();
const { child: office, stop } = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
  cwd: root,
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
office.stdout.on("data", (d) => { logs += d; });
office.stderr.on("data", (d) => { logs += d; });
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await (await browser.newContext({ viewport: process.env.SNOW_GPU ? { width: 1728, height: 1080 } : { width: 1280, height: 720 }, deviceScaleFactor: process.env.SNOW_GPU ? 2 : 1 })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
  const start = new Date("2026-06-01T12:00:00Z").getTime();
  await page.clock.install({ time: start });
  // Every live GPU buffer's bytes, whoever made it.
  await page.addInitScript(() => {
    localStorage.setItem("review-inbox.office-layout", "building");
    const P = WebGL2RenderingContext.prototype, sizes = new Map(), bound = new Map();
    const { bindBuffer, bufferData, deleteBuffer, bindVertexArray } = P;
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { const c = getContext.call(this, kind, ...rest); if (kind === "webgl2" && c) window.__gl = c; return c; };
    let vao = null;
    P.bindVertexArray = function (a) { vao = a; return bindVertexArray.call(this, a); };
    const slot = (target) => target === 34963 ? vao ?? "none" : target;
    P.bindBuffer = function (target, b) { bound.set(slot(target), b); return bindBuffer.call(this, target, b); };
    P.bufferData = function (target, data, ...rest) { const b = bound.get(slot(target)); if (b) sizes.set(b, typeof data === "number" ? data : data.byteLength); return bufferData.call(this, target, data, ...rest); };
    P.deleteBuffer = function (b) { sizes.delete(b); return deleteBuffer.call(this, b); };
    window.__buffers = () => ({ count: sizes.size, bytes: [...sizes.values()].reduce((a, b) => a + b, 0) });
  });
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 60000 });
  await page.clock.pauseAt(start + 10 * 60_000);
  const pose = (detail) => page.evaluate((d) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: d })), detail);
  const settle = async (ms) => { for (let t = 0; t < ms; t += STEP) { await page.clock.runFor(STEP); await delay(25); } };
  const read = () => page.evaluate(() => { const r = window.__wilds.read(); return { pending: r.pending, calls: r.calls, triangles: r.triangles, geometries: r.geometries, position: r.position, buffers: window.__buffers() }; });
  const spots = {};
  for (const [name, at] of Object.entries(SPOTS)) {
    if (only && !only.includes(name)) continue;
    await pose(at); await settle(SETTLE);
    for (let i = 0; i < 50 && (await read()).pending; i++) await settle(500);
    spots[name] = await read();
    assert.equal(spots[name].pending, 0, `${name}: the land is drawn`);
    await page.screenshot({ path: join(out, `${name}.png`) });
    console.log(name, JSON.stringify(spots[name]));
  }
  if (process.env.SNOW_SKI) {
    await pose(look([-232, 446], [-196, 420], -0.1)); await settle(SETTLE);
    await page.keyboard.press("k");
    for (let i = 0; i < 8; i++) { await settle(1500); await page.screenshot({ path: join(out, `ski-${i}.png`) }); }
    console.log("skiing", JSON.stringify(await page.evaluate(() => window.__wilds.ski().skiing)));
  }
  if (process.env.SNOW_VIDEO) {
    // The way down at 30 frames a second of the page's clock, each frame exact: ski.mp4 is made of them.
    await pose(look([-232, 446], [-196, 420], -0.1)); await settle(2500);
    await page.keyboard.press("k"); await settle(1500);
    const dir = join(out, "video"); await mkdir(dir, { recursive: true });
    for (let i = 0; i < 300; i++) { await page.clock.runFor(33); await page.screenshot({ path: join(dir, `${String(i).padStart(3, "0")}.jpg`), type: "jpeg", quality: 92 }); }
  }
  if (process.env.SNOW_GPU) {
    const gpu = {};
    for (const name of ["door", "slope-ground", "steep", "lift", "meadow"]) {
      const at = SPOTS[name], ms = [];
      await pose(at); await settle(2500);
      for (let i = 0; i < 40; i++) {
        await page.evaluate(() => { const gl = window.__gl, ext = gl.getExtension("EXT_disjoint_timer_query_webgl2"); if (!ext) throw new Error("no GPU timer"); window.__q = gl.createQuery(); window.__seq = window.__wilds.read().samples.at(-1).seq; gl.beginQuery(ext.TIME_ELAPSED_EXT, window.__q); });
        await pose({ ...at, yaw: at.yaw + 0.001 * (i % 2) }); await page.clock.runFor(100);
        await page.evaluate(() => window.__gl.endQuery(0x88bf));
        for (let k = 0; k < 40; k++) {
          const r = await page.evaluate(() => { const gl = window.__gl; return gl.getQueryParameter(window.__q, gl.QUERY_RESULT_AVAILABLE) ? { ns: gl.getQueryParameter(window.__q, gl.QUERY_RESULT), frames: window.__wilds.read().samples.at(-1).seq - window.__seq } : null; });
          if (r) { if (r.frames) ms.push(r.ns / 1e6 / r.frames); break; }
          await delay(10);
        }
      }
      ms.sort((a, b) => a - b); gpu[name] = { median: ms[ms.length >> 1], p90: ms[Math.floor(ms.length * 0.9)], n: ms.length };
    }
    spots.gpu = gpu; console.log("gpu", JSON.stringify(gpu));
  }
  if (process.env.SNOW_CREEP) {
    // 3 cm steps along the slope: a pixel that shimmers jumps back and forth between frames, where
    // one that only slides changes the same way twice. Mean |a - 2b + c| over the lower and upper half.
    const creep = {};
    for (const name of ["slope-down", "lift-side", "slope-up", "door-lifted"]) {
      const at = SPOTS[name], shots = [];
      for (let i = 0; i < 9; i++) {
        await pose({ ...at, x: at.x + Math.sin(at.yaw) * 0.03 * i, z: at.z - Math.cos(at.yaw) * 0.03 * i }); await settle(300);
        shots.push((await page.screenshot()).toString("base64"));
      }
      creep[name] = await page.evaluate(async (list) => {
        const px = [];
        for (const s of list) { const i = new Image(); i.src = `data:image/png;base64,${s}`; await i.decode(); const c = new OffscreenCanvas(i.width, i.height).getContext("2d"); c.drawImage(i, 0, 0); px.push(c.getImageData(0, 0, i.width, i.height).data); }
        let sum = 0, over = 0, n = 0;
        for (let f = 2; f < px.length; f++) for (let k = 1; k < px[0].length; k += 4) { const d = Math.abs(px[f - 2][k] - 2 * px[f - 1][k] + px[f][k]); sum += d; over += Number(d > 24); n++; }
        return { mean: sum / n, over24: over / n };
      }, shots);
    }
    spots.creep = creep; console.log("creep", JSON.stringify(creep));
  }
  const regions = await page.evaluate(() => window.__wilds.regions?.() ?? null);
  for (const r of regions ?? []) if (r.found) for (const k of ["calls", "triangles", "instances"]) assert.ok(r.cost[k] <= r.budget[k], `${r.id}: ${k} ${r.cost[k]} over ${r.budget[k]}`);
  await writeFile(join(out, "frames.json"), JSON.stringify({ date: new Date().toISOString(), root, spots, regions, errors }, null, 2));
  assert.deepEqual(errors, []);
  console.log(`Frames: ${out}`);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
