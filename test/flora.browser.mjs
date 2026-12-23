// The forest outside in the built UI at fixed spots (eye height, flying, the mountain's spruces): a
// frame at each with its draw calls and triangles. Build first; a free-port scratch office and
// headless Chromium, both closed in finally.
//
//   PLAYWRIGHT_MODULE=… FLORA_OUTPUT=<dir> [WILDS_OFFICE_ROOT=<built checkout>] [FLORA_SPOTS=wood,air] node test/flora.browser.mjs
//
// FLORA_GPU=1 measures the GPU's milliseconds a frame there, 1728×1080 at the office's highest pixel ratio (run alone).
// FLORA_LAYERS=1 counts how many layers of flora are shaded over each pixel (a build with the flora only).
// FLORA_AGAIN=1 opens the office again, then loses and restores the GPU's memory: garden and forest must look the same after each.
// FLORA_FLIGHT=1 takes a flight straight ahead at 9 m/s, 30 exact frames a second (flight/*.jpg).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.FLORA_OUTPUT ?? await mkdtemp(join(tmpdir(), "flora-output-"));
await mkdir(out, { recursive: true });
const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
const SPOTS = {
  wood: { x: 70, z: 60, yaw: 3.6 }, // among trees, by the lake
  thick: look([-44, -100], [-110, -100]), // at the forest's edge
  air: { x: -45, z: 75, yaw: 2.6, pitch: -0.35, lift: 14 },
  high: { x: 40, z: 90, yaw: 3.4, pitch: -0.5, lift: 32 },
  mountain: look([-60, 330], [-130, 380], 0.12, 0.1),
  slope: look([-172, 372], [-150, 310], -0.22),
  lift: look([-191, 328], [-120, 330], -0.3, 0.6),
  offpiste: look([-168, 393], [-131, 377], -0.12, 0.3), // the off-piste's own trees, from the run
  offpistefar: look([-60, 330], [-140, 382], 0.2, 25), // and from off the mountain
};
const only = process.env.FLORA_SPOTS?.split(","), gpuRun = !!process.env.FLORA_GPU, layersRun = !!process.env.FLORA_LAYERS;

const home = await mkdtemp(join(tmpdir(), "inbox-flora-"));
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
    if (i > 200) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await (await browser.newContext({ viewport: gpuRun ? { width: 1728, height: 1080 } : { width: 1280, height: 720 }, deviceScaleFactor: gpuRun ? 2 : 1 })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
  const start = new Date("2026-06-01T12:00:00Z").getTime();
  await page.clock.install({ time: start });
  await page.addInitScript((layers) => {
    localStorage.setItem("review-inbox.office-layout", "building");
    const getContext = HTMLCanvasElement.prototype.getContext, P = WebGL2RenderingContext.prototype;
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { const c = getContext.call(this, kind, ...rest); if (kind === "webgl2" && c) window.__gl = c; return c; };
    if (!layers) return;
    // Everything else black; each layer of flora that is shaded and kept adds 8 of 255.
    const { shaderSource, blendFuncSeparate, clearColor } = P;
    P.clearColor = function () { return clearColor.call(this, 0, 0, 0, 1); };
    P.shaderSource = function (s, src) {
      const at = src.lastIndexOf("}");
      if (src.includes("gl_FragColor")) src = `${src.slice(0, at)}gl_FragColor.rgb = vec3(${src.includes("vFlora") ? "8.0 / 255.0" : "0.0"});\n}`;
      return shaderSource.call(this, s, src);
    };
    P.blendFuncSeparate = function (a, b, c, d) { return blendFuncSeparate.call(this, a, a === 1 && b === 0 && c === 0 ? 1 : b, c, d); };
  }, layersRun);
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 60000 });
  await delay(3000); // the flora loads and readies itself on the real clock
  await page.clock.pauseAt(start + 10 * 60_000);
  const pose = (detail) => page.evaluate((d) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: d })), detail);
  const settle = async (ms) => { for (let t = 0; t < ms; t += 100) { await page.clock.runFor(100); await delay(25); } };
  const read = () => page.evaluate(() => { const r = window.__wilds.read(); return { pending: r.pending, calls: r.calls, triangles: r.triangles, geometries: r.geometries, textures: r.textures, batches: r.instanceBatches, position: r.position }; });
  const arrive = async (at) => { await pose(at); await settle(2500); for (let i = 0; i < 50 && (await read()).pending; i++) await settle(500); };
  if (layersRun) await page.addStyleTag({ content: "body * { visibility: hidden !important } canvas { visibility: visible !important }" });
  const spots = {};
  for (const [name, at] of Object.entries(SPOTS)) {
    if (only && !only.includes(name)) continue;
    await arrive(at);
    const spot = spots[name] = await read();
    assert.equal(spot.pending, 0, `${name}: the land is drawn`);
    const shot = await page.screenshot({ path: join(out, `${layersRun ? "layers-" : ""}${name}.png`) });
    if (layersRun) spot.layers = await page.evaluate(async (s) => {
      const i = new Image(); i.src = `data:image/png;base64,${s}`; await i.decode();
      const c = new OffscreenCanvas(i.width, i.height).getContext("2d"); c.drawImage(i, 0, 0);
      const px = c.getImageData(0, 0, i.width, i.height).data, all = [];
      for (let k = 1; k < px.length; k += 4) all.push(px[k] / 8);
      const covered = all.filter((v) => v > 0.5).sort((a, b) => a - b), sum = all.reduce((a, b) => a + b, 0);
      return { perScreenPixel: sum / all.length, share: covered.length / all.length, perCoveredPixel: covered.reduce((a, b) => a + b, 0) / covered.length, p95: covered[Math.floor(covered.length * 0.95)], most: covered.at(-1) };
    }, shot.toString("base64"));
    if (gpuRun) {
      const ms = [];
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
      ms.sort((a, b) => a - b);
      spot.gpuMs = { median: ms[ms.length >> 1], p90: ms[Math.floor(ms.length * 0.9)], n: ms.length };
    }
    console.log(name, JSON.stringify(spot));
  }
  if (process.env.FLORA_AGAIN) {
    // The share of the picture's pixels that differ clearly; animals and chairs move a little, a lost atlas turns trees black.
    const differ = (a, b) => page.evaluate(async (both) => {
      const [p, q] = await Promise.all(both.map(async (s) => { const i = new Image(); i.src = `data:image/png;base64,${s}`; await i.decode(); const c = new OffscreenCanvas(i.width, i.height).getContext("2d"); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data; }));
      let n = 0;
      for (let k = 0; k < p.length; k += 4) if (Math.abs(p[k] - q[k]) + Math.abs(p[k + 1] - q[k + 1]) + Math.abs(p[k + 2] - q[k + 2]) > 60) n++;
      return n / (p.length / 4);
    }, [a.toString("base64"), b.toString("base64")]);
    // The garden and the forest, which share the model.
    const shots = async (name) => {
      const both = [];
      for (const [place, at] of [["garden", { x: 0, z: 8.8, yaw: 0, pitch: -0.12 }], ["forest", SPOTS.wood]]) { await arrive(at); await settle(3000); both.push(await page.screenshot({ path: join(out, `again-${name}-${place}.png`) })); }
      return both;
    };
    const changed = async (name) => { const now = await shots(name); return [await differ(first[0], now[0]), await differ(first[1], now[1])]; };
    const first = await shots("first");
    await page.evaluate(() => { location.hash = "#/"; }); await settle(1000);
    await page.evaluate(() => { location.hash = "#/world"; });
    for (let i = 0; i < 10; i++) { await settle(100); await page.screenshot({ path: join(out, `opening-${i}.png`) }); } // the trees are in the first picture that has the office
    await settle(5000);
    const reopened = await changed("reopened");
    await page.evaluate(() => { window.__lose = window.__gl.getExtension("WEBGL_lose_context"); window.__lose.loseContext(); }); await settle(500);
    await page.evaluate(() => window.__lose.restoreContext()); await settle(6000);
    const restored = await changed("restored");
    console.log("again", JSON.stringify({ reopened, restored }));
    assert.ok([...reopened, ...restored].every((share) => share < 0.03), "garden and forest look the same after the office is opened again and after the GPU's memory is lost");
  }
  if (process.env.FLORA_FLIGHT) {
    const dir = join(out, "flight"); await mkdir(dir, { recursive: true });
    const from = look([0, -100], [-72, -100]); // from the beach into the forest, no tree in the way
    await arrive(from);
    for (let i = 0; i < 240; i++) {
      await pose({ ...from, x: from.x - 0.3 * i }); await page.clock.runFor(33);
      await page.screenshot({ path: join(dir, `${String(i).padStart(3, "0")}.jpg`), type: "jpeg", quality: 90 });
    }
  }
  await writeFile(join(out, `${layersRun ? "layers" : gpuRun ? "gpu" : "frames"}.json`), JSON.stringify({ date: new Date().toISOString(), root, spots, errors }, null, 2));
  assert.deepEqual(errors, []);
  console.log(`Frames: ${out}`);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
