// The forest outside in the built UI at fixed spots (eye height, flying, the mountain's spruces): a
// frame at each with its draw calls and triangles. Build first; a free-port scratch office and
// headless Chromium, both closed in finally.
//
//   PLAYWRIGHT_MODULE=… FLORA_OUTPUT=<dir> [WILDS_OFFICE_ROOT=<built checkout>] [FLORA_SPOTS=wood,air] node test/flora.browser.mjs
//
// FLORA_GPU=1 measures the GPU's milliseconds a frame there, 1728×1080 at the office's highest pixel ratio (run alone).
// FLORA_LAYERS=1 counts how many layers of flora are shaded over each pixel (a build with the flora only).
// FLORA_AGAIN=1 opens the office again, then loses and restores the GPU's memory: garden and forest must look the same after each.
// FLORA_APPROACH=1 films a straight approach to one of each thing outside, 90 m to 3 m, at 4.5 and at 18 m/s, 30 exact
//   frames a second at the office's real size: a crop that keeps the thing the same size, so only its changes show
//   (approach/<thing>-<speed>.mp4, needs ffmpeg). FLORA_THINGS=rock,oak   only those.
// FLORA_FLIGHT=1 takes a flight straight ahead at 9 m/s, 30 exact frames a second (flight/*.jpg).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { away, generate, ground } from "../src/ui/world/wilds/land.ts";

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
const only = process.env.FLORA_SPOTS?.split(","), gpuRun = !!process.env.FLORA_GPU, layersRun = !!process.env.FLORA_LAYERS, approachRun = !!process.env.FLORA_APPROACH, large = gpuRun || approachRun;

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
  const page = await (await browser.newContext({ viewport: large ? { width: 1728, height: 1080 } : { width: 1280, height: 720 }, deviceScaleFactor: large ? 2 : 1 })).newPage();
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
      spot.gpuMs = { quarter: ms[ms.length >> 2], median: ms[ms.length >> 1], p90: ms[Math.floor(ms.length * 0.9)], n: ms.length };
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
  if (approachRun) {
    const dir = join(out, "approach"); await mkdir(dir, { recursive: true });
    await page.addStyleTag({ content: "body * { visibility: hidden !important } canvas { visibility: visible !important }" });
    // Cuts a square, to a part of a pixel, out of a picture, and makes it 480 across: a crop on whole pixels would shake.
    const cutter = await browser.newPage();
    const cut = (shot, x, y, side) => cutter.evaluate(async ([s, x, y, side]) => {
      const i = new Image(); i.src = `data:image/png;base64,${s}`; await i.decode();
      const c = document.createElement("canvas"); c.width = c.height = 480;
      const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(i, x, y, side, side, 0, 0, 480, 480);
      return c.toDataURL("image/png").slice(22);
    }, [shot.toString("base64"), x, y, side]);
    const office0 = { minX: -30, maxX: 30, minZ: -30, maxZ: 30 }, report = {};
    // One of each with nothing standing in the way for 95 m, near where it is looked for.
    const find = (kind, cx, cz, least) => {
      const places = [];
      for (let i = -6; i <= 6; i++) for (let j = -6; j <= 6; j++) places.push(...generate(Math.floor(cx / 32) + i, Math.floor(cz / 32) + j, office0).places);
      const solid = places.filter((p) => p.kind !== "grass" && p.kind !== "shore"), all = places.filter((p) => p.kind === kind && p.size >= least).sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz));
      for (const wide of [3.2, 2.4, 1.8]) for (const p of all.slice(0, 60)) for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2, ux = Math.sin(a), uz = Math.cos(a);
        if (solid.some((q) => { const dx = q.x - p.x, dz = q.z - p.z, along = dx * ux + dz * uz; return q !== p && along > -1 && along < 95 && Math.abs(dx * uz - dz * ux) < wide; })) continue;
        let clear = true;
        // The line from an eye 2.5 m up to the thing runs above the land all the way.
        for (let d = 4; d < 94 && clear; d += 3) clear = away(office0, p.x + ux * d, p.z + uz * d) > 6 && [30, 60, 92].every((e) => e <= d || ground(p.x + ux * d, p.z + uz * d, office0) < (p.y + 1) + (ground(p.x + ux * e, p.z + uz * e, office0) + 2.5 - p.y - 1) * (d / e));
        if (clear) return { ...p, ux, uz };
      }
      throw new Error(`no clear way to a ${kind}`);
    };
    const things = { rock: () => find("rock", 60, 40, 1), spruce: () => find("pine", 60, 40, 0.9), oak: () => find("oak", 60, 40, 0.9), grass: () => find("grass", 60, 40, 1.1), mountainrock: () => find("rock", -100, 340, 2) };
    const HEIGHT = { rock: 1.1, pine: 6.3, oak: 6, grass: 0.5 };
    for (const [name, search] of Object.entries(things)) {
      if (process.env.FLORA_THINGS && !process.env.FLORA_THINGS.split(",").includes(name)) continue;
      const t = search(), tall = HEIGHT[t.kind] * t.size, yaw = Math.atan2(-t.ux, t.uz), aside = 0.3;
      // The camera is 3.2 m behind the eagle along the view, which looks a little past the thing so the eagle does not hide it.
      const at = (d) => ({ x: t.x + t.ux * d + Math.sin(yaw + aside) * 3.2, z: t.z + t.uz * d - Math.cos(yaw + aside) * 3.2, yaw: yaw + aside, pitch: -0.02, lift: 0.4 });
      await arrive(at(90));
      for (const [speed, step] of [["slow", 0.15], ["fast", 0.6]]) {
        const folder = join(dir, `${name}-${speed}`); await mkdir(folder, { recursive: true });
        await arrive(at(90));
        let n = 0;
        for (let d = 90; d > 3; d -= step, n++) {
          await pose(at(d)); await page.clock.runFor(33);
          const [cx, cy, cz] = (await read()).position, dx = t.x - cx, dz = t.z - cz, turn = yaw + aside;
          const ahead = dx * Math.sin(turn) - dz * Math.cos(turn), right = dx * Math.cos(turn) + dz * Math.sin(turn), up = t.y + tall / 2 - cy;
          const f = 540 / Math.tan((62 * Math.PI) / 360), tilt = -0.02, px = 864 + (right / ahead) * f, py = 540 - (up / ahead - tilt) * f, half = Math.max(12, Math.min(500, (tall * 0.75 * f) / ahead));
          const left = Math.max(0, Math.min(1728 - 2 * half, px - half)), top = Math.max(0, Math.min(1080 - 2 * half, py - half));
          const x = Math.floor(left), y = Math.floor(top), side = Math.ceil(2 * half) + 1;
          const shot = await page.screenshot({ clip: { x, y, width: Math.min(side, 1728 - x), height: Math.min(side, 1080 - y) } });
          await writeFile(join(folder, `${String(n).padStart(4, "0")}.png`), Buffer.from(await cut(shot, (left - x) * 2, (top - y) * 2, 4 * half), "base64"));
        }
        execFileSync("ffmpeg", ["-v", "error", "-y", "-framerate", "30", "-i", join(folder, "%04d.png"), "-c:v", "libx264", "-crf", "14", "-pix_fmt", "yuv420p", `${folder}.mp4`]);
        report[`${name}-${speed}`] = { frames: n, thing: t };
      }
    }
    await writeFile(join(dir, "approach.json"), JSON.stringify(report, null, 2));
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
