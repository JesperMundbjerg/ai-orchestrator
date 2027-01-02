// The beach reef, headless: builds the reef viewer (test/beach-reef.viewer.tsx: the real Player over
// a deep meadow lake, the wilds' water, the Reef), then flies it with keys like the founder would:
// above the water at the reef (draw calls with the reef and without it must match, nothing of it
// drawn), a dive (the eye goes under, the fog and background turn to the water's), frames of the
// reef wide, close up and looking up at the surface, surfacing (the fog and background exactly as
// before), a dive in another lake outside the site (the eagle swims there, the reef asleep), and a
// pose under the water (?wildsMeasure `under`) over the site (held there) and outside it (swimming).
// It writes PNG frames and results.json to BEACH_REEF_OUTPUT.
//
//   BEACH_REEF_OUTPUT=<dir> [PLAYWRIGHT_MODULE=<playwright/index.mjs>] node test/beach-reef.browser.mjs
//
// As every browser script, it starts a free-port scratch office (temporary HOME and data directory,
// herdr disabled, the three integration opt-ins at 0) through scripts/lib/scratch-office.ts; the
// viewer itself is served from a temporary build by a static server here. One headless Chromium
// (ANGLE Metal), closed in finally, with the office and the server.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.BEACH_REEF_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "beach-reef-output-")), "frames");
await mkdir(out, { recursive: true });

const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  assert.notEqual(port, 4870);
  return port;
};

// The viewer, built into a temporary folder.
const home = await mkdtemp(join(tmpdir(), "inbox-beach-reef-"));
const dist = join(home, "viewer");
const { build } = await import("vite");
const react = (await import("@vitejs/plugin-react")).default;
await build({
  configFile: false, root: join(process.cwd(), "test"), base: "./", logLevel: "warn", plugins: [react()],
  build: { outDir: dist, emptyOutDir: true, chunkSizeWarningLimit: 4000, rollupOptions: { input: join(process.cwd(), "test/beach-reef.viewer.html") } },
});

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };
const server = createHttpServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^\/+/, "");
  if (path.includes("..")) { res.writeHead(400).end(); return; }
  const file = join(dist, path === "" ? "beach-reef.viewer.html" : path);
  res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
  createReadStream(file).on("error", () => { res.statusCode = 404; res.end(); }).pipe(res);
});
const viewerPort = await freePort();
await new Promise((r) => server.listen(viewerPort, "127.0.0.1", r));

const port = await freePort();
const { child: office, stop } = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
office.stdout.on("data", (d) => { logs += d; });
office.stderr.on("data", (d) => { logs += d; });
const results = {};
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`http://localhost:${port}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${viewerPort}/beach-reef.viewer.html?wildsMeasure=1`);
  await page.waitForFunction(() => window.__reef && window.__reef.info().reef);
  const info = () => page.evaluate(() => window.__reef.info());
  const { water, centre, radius } = await page.evaluate(() => ({ water: window.__reef.water, centre: window.__reef.centre, radius: window.__reef.radius }));
  const pose = (x, z, yaw, pitch = -0.12) => page.evaluate((p) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: p })), { x, z, yaw, pitch });
  const hold = async (keys, ms) => { for (const k of keys) await page.keyboard.down(k); await delay(ms); for (const k of keys) await page.keyboard.up(k); };
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  // Looking about by dragging, as the founder does.
  const drag = async (dx, dy) => { await page.mouse.move(640, 360); await page.mouse.down(); await page.mouse.move(640 + dx, 360 + dy, { steps: 8 }); await page.mouse.up(); };
  await page.click("canvas");

  // 1. Above the water at the reef's edge, looking over it: nothing of the reef draws.
  await pose(centre.x, centre.z + radius - 4, 0, -0.25);
  await delay(1500);
  const above = await info();
  await shot("above-water");
  assert.ok(above.eye.y > water + 1, `above the water (${above.eye.y})`);
  assert.equal(above.reef.visible, false, "the reef is hidden above the water");
  await page.evaluate(() => window.__reef.setReef(false));
  await delay(800);
  const without = await info();
  await page.evaluate(() => window.__reef.setReef(true));
  await page.waitForFunction(() => window.__reef.info().reef);
  await delay(800);
  const again = await info();
  results.above = { withReef: { calls: above.calls, triangles: above.triangles }, withoutReef: { calls: without.calls, triangles: without.triangles }, again: { calls: again.calls, triangles: again.triangles } };
  assert.equal(above.calls, without.calls, "above the water the reef adds no draw call");
  assert.equal(above.triangles, without.triangles, "nor any triangle");
  assert.equal(without.site, null, "unmounted, no dive site");
  results.fogAbove = { fog: above.fog, background: above.background };

  // 2. Dive: nose down (S), fly forward (↑) until the eye is a few metres under.
  await pose(centre.x, centre.z + radius + 4, 0, -0.12);
  await delay(600);
  await hold(["KeyS"], 900);
  await page.keyboard.down("ArrowUp");
  for (let i = 0; i < 60 && (await info()).eye.y > water - 3.2; i++) await delay(100);
  await page.keyboard.up("ArrowUp");
  await hold(["KeyW"], 700);
  await delay(1200);
  const under = await info();
  results.under = { eye: under.eye, calls: under.calls, triangles: under.triangles, fog: under.fog, background: under.background, cost: under.reef.cost, budget: under.reef.budget, parts: under.reef.parts };
  assert.ok(under.eye.y < water - 1, `dived under (${under.eye.y})`);
  assert.equal(under.reef.visible, true, "the reef draws under the water");
  assert.notEqual(under.fog.color, above.fog.color, "the water's fog");
  assert.ok(under.calls > above.calls, "and its draw calls with it");
  for (const k of ["calls", "triangles", "instances"]) assert.ok(under.reef.cost[k] <= under.reef.budget[k], `${k} within REEF_BUDGET: ${under.reef.cost[k]} of ${under.reef.budget[k]}`);
  await shot("under-wide");

  // 3. Close up: on towards the reef's middle, lower, looking down a little at the corals.
  await hold(["KeyS"], 500);
  await page.keyboard.down("ArrowUp");
  for (let i = 0; i < 40; i++) { const e = (await info()).eye; if (Math.hypot(e.x - centre.x, e.z - centre.z) < radius * 0.45) break; await delay(100); }
  await page.keyboard.up("ArrowUp");
  await delay(900);
  results.close = { eye: (await info()).eye };
  await shot("under-close");

  // 4. Looking up at the surface from below.
  await drag(0, -420);
  await delay(900);
  results.up = { eye: (await info()).eye };
  await shot("under-looking-up");

  // 5. Surface: nose up and fly until well above the water; fog and background back exactly.
  await drag(0, 200);
  await hold(["KeyW"], 900);
  await page.keyboard.down("ArrowUp");
  for (let i = 0; i < 80 && (await info()).eye.y < water + 2.5; i++) await delay(100);
  await page.keyboard.up("ArrowUp");
  await delay(1200);
  const surfaced = await info();
  results.surfaced = { eye: surfaced.eye, calls: surfaced.calls, fog: surfaced.fog, background: surfaced.background, backgroundIsOriginal: surfaced.backgroundIsOriginal };
  assert.ok(surfaced.eye.y > water + 1, "surfaced");
  assert.equal(surfaced.reef.visible, false, "the reef hidden again");
  assert.equal(surfaced.fog.color, above.fog.color, "fog colour restored");
  assert.equal(surfaced.background, above.background, "background restored");
  assert.ok(surfaced.backgroundIsOriginal, "the very background object restored");

  // 6. Another deep lake, outside the site: nosing down and flying on it swims under (regions/deep/swim.ts), and the reef stays asleep.
  await pose(0, 328, 0, -0.12);
  await delay(800);
  await hold(["KeyS"], 900);
  await hold(["ArrowUp"], 2500);
  const elsewhere = await info();
  results.elsewhere = { eye: elsewhere.eye };
  assert.ok(elsewhere.eye.y < water, `it swims under in any deep lake (${elsewhere.eye.y})`);
  assert.equal(elsewhere.reef.visible, false, "the reef is not drawn there");

  // 7. A pose under the water (?wildsMeasure, `under`: the eye's height): over the site the eye is put
  //    straight there and stays, the reef drawing, as after a dive; outside it, the animal swims there.
  // Where the close-up frame was (a depth the seabed's margin allows there).
  const { x: px, y: depth, z: pz } = results.close.eye;
  await page.evaluate((p) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: p })), { x: px, z: pz, yaw: 1, pitch: -0.1, under: depth });
  await delay(1500);
  const posed = await info();
  results.posedUnder = { asked: depth, eye: posed.eye };
  assert.ok(Math.abs(posed.eye.y - depth) < 0.05, `posed under at ${depth} (${posed.eye.y})`);
  assert.ok(Math.hypot(posed.eye.x - px, posed.eye.z - pz) < 0.05, "where it was posed");
  assert.equal(posed.reef.visible, true, "the reef draws for a pose under the water");
  await page.evaluate((p) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: p })), { x: 0, z: 328, yaw: 0, pitch: -0.1, under: water - 2 });
  await delay(1500);
  const posedElsewhere = await info();
  results.posedUnderElsewhere = { eye: posedElsewhere.eye };
  assert.ok(Math.abs(posedElsewhere.eye.y - (water - 2)) < 0.3, `outside the site a pose under swims there (${posedElsewhere.eye.y})`);

  results.errors = errors;
  assert.deepEqual(errors, [], "no page errors");
  await writeFile(join(out, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  console.log(`frames in ${out}`);
} finally {
  await browser?.close();
  await stop();
  await new Promise((r) => server.close(r));
}
