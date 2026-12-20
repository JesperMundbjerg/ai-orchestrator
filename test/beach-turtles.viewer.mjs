// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs TURTLES_OUTPUT=/dir node test/beach-turtles.viewer.mjs
// The beach's turtles up close: a test-only page (test/beach-turtles.viewer.html) draws <Turtles>
// round the reef over the world's ground there, under WorldView's sky, fog and lights. It writes
// frames: a swimmer from the side, three-quarter front, above and below, the head, the flippers at
// the top and bottom of a stroke, the resting one on the sand, the breathing one at the surface seen
// from the beach and from above, and the swimmer under the water (submerged); a frame sequence of a
// swim alongside (an mp4 when ffmpeg is on the PATH). It asserts the drawing is within TURTLES_BUDGET,
// that from above the water only the breathing turtle is drawn and only at the surface, and that it
// asks for frames (usePace().moved) only while one drawn moves. No office, no service: Vite serves
// the page on a free port (never 4870); one headless Chromium (ANGLE Metal), closed in finally with
// the server. Named .viewer.mjs: it starts no office (test/browser-scratch-guard.test.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as freePort } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { planBuilding } from "../src/ui/world/building.ts";
import { ground, WATER } from "../src/ui/world/wilds/land.ts";
import { REEF } from "../src/ui/world/regions/beach/region.ts";
import { breathAt, createTurtles, LOOP, nearSurface, newPose, poseAt, SHIFT } from "../src/ui/world/regions/beach/turtleSwim.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const { createServer } = await import("vite");
const { default: react } = await import("@vitejs/plugin-react");
const repo = fileURLToPath(new URL("..", import.meta.url));
const out = process.env.TURTLES_OUTPUT ?? join(tmpdir(), "beach-turtles");
await mkdir(join(out, "swim"), { recursive: true });

const socket = freePort();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);

// The same sea as the viewer's (and Draw.tsx's).
const office = planBuilding([], [], []).bounds;
const bale = createTurtles({ centre: { x: REEF.x, z: REEF.z }, radius: REEF.radius + 14, water: WATER, floor: (x, z) => ground(x, z, office) });
const kinds = bale.turtles.map((t) => t.swim.kind);
const SWIM = kinds.indexOf("cruise"), REST = kinds.indexOf("rest"), BREATHE = kinds.indexOf("breathe");
const at = (i, t) => poseAt(bale, i, t, newPose());
/** A camera `dist` from turtle i at time t, `side` radians round from its right flank, `up` m above it, looking at it. */
const beside = (i, t, dist, side = 0, up = 0.3, ahead = 0) => {
  const p = at(i, t), a = p.yaw - Math.PI / 2 + side, f = [Math.cos(p.yaw) * ahead, -Math.sin(p.yaw) * ahead];
  return { t, cam: [p.x + Math.cos(a) * dist + f[0], p.y + up, p.z - Math.sin(a) * dist + f[1]], look: [p.x + f[0], p.y, p.z + f[1]] };
};
const strokeAt = (i, t0, want) => { let best = t0, d = 9; for (let t = t0; t < t0 + 4; t += 0.02) { const s = Math.sin(at(i, t).phase); if (Math.abs(s - want) < d) { d = Math.abs(s - want); best = t; } } return best; };
const busy = (() => { for (let t = 0; t < LOOP; t += 0.5) if (at(SWIM, t).amp > 0.65) return t; return 10; })();
const breath = (() => { for (let t = 0; t < LOOP; t += 0.1) if (breathAt(t) === 1) return t + 3; return 20; })();
const shift = (() => { for (let t = 0; t < LOOP; t += 0.25) if (at(REST, t).moving) return t + SHIFT / 2; return 0; })();
const still = (() => { for (let t = 0; t < LOOP; t += 0.25) if (!at(REST, t).moving) return t; return 0; })();

const server = await createServer({ configFile: false, root: repo, plugins: [react()], logLevel: "error", server: { port, strictPort: true, host: "127.0.0.1", hmr: false } });
let browser;
const report = {};
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const open = async (query = "") => {
    await page.goto(`http://127.0.0.1:${port}/test/beach-turtles.viewer.html${query}`);
    await page.waitForFunction(() => window.__view?.ready, null, { timeout: 30000 });
  };
  const shoot = async (name, shot) => {
    await page.evaluate((s) => window.__view.shot(s), shot);
    await page.locator("canvas").screenshot({ path: join(out, `${name}.png`) });
  };

  // Up close, submerged (every turtle drawn), the water hidden.
  await open("?under=1");
  await shoot("01-side", { ...beside(SWIM, busy, 2.2, 0, 0.15), fov: 40, water: false });
  await shoot("02-three-quarter-front", { ...beside(SWIM, busy, 2, 0.9, 0.5), fov: 40, water: false });
  await shoot("03-above", { ...beside(SWIM, busy, 0.4, 0.2, 2.3), fov: 45, water: false });
  await shoot("04-below", { ...beside(SWIM, busy, 0.6, 0.2, -1.8), fov: 45, water: false });
  await shoot("05-head", { ...beside(SWIM, busy, 0.75, 0.75, 0.15, 0.55), fov: 40, water: false });
  const top = strokeAt(SWIM, busy, 1), bottom = strokeAt(SWIM, busy, -1);
  await shoot("06-stroke-up", { ...beside(SWIM, top, 2.4, 1.6, 0.2), fov: 40, water: false });
  await shoot("07-stroke-down", { ...beside(SWIM, bottom, 2.4, 1.6, 0.2), fov: 40, water: false });
  await shoot("08-rest", { ...beside(REST, still, 2.4, 0.6, 0.9), fov: 45, water: false });
  await shoot("09-rest-shift", { ...beside(REST, shift, 2.4, 0.6, 0.9), fov: 45, water: false });
  await shoot("10-under-swim", { ...beside(SWIM, busy, 3.2, 0.3, 0.6), fov: 50 });
  await shoot("11-under-rest", { ...beside(REST, still, 4, 0.4, 1.4), fov: 50 });
  report.budget = await page.evaluate(() => window.__view.budget());
  report.drawnUnder = await page.evaluate(() => window.__view.drawn());
  assert.equal(report.drawnUnder, bale.turtles.length, "under water, every turtle is drawn");

  // Above the water: the breather at the surface, seen from the beach's waterline and from close above.
  await open();
  const pb = at(BREATHE, breath);
  await shoot("12-surface-from-beach", { t: breath, cam: [pb.x - 4, WATER + 1.7, pb.z + 22], look: [pb.x, WATER, pb.z], fov: 40 });
  await shoot("13-surface-close", { ...beside(BREATHE, breath, 2.6, 0.5, 1.1), fov: 45 });
  report.drawnAboveBreath = await page.evaluate(() => window.__view.drawn());
  assert.equal(report.drawnAboveBreath, 1, "from above, the breathing turtle at the surface is drawn");
  const deep = (() => { for (let t = 0; t < LOOP; t += 0.5) if (!nearSurface(at(BREATHE, t), WATER)) return t; })();
  await page.evaluate((s) => window.__view.shot(s), { t: deep, cam: [pb.x - 4, WATER + 1.7, pb.z + 22], look: [pb.x, WATER, pb.z] });
  report.drawnAboveDeep = await page.evaluate(() => window.__view.drawn());
  report.movedAboveDeep = await page.evaluate(() => window.__view.moved());
  assert.equal(report.drawnAboveDeep, 0, "from above, none drawn while all are under");
  assert.equal(report.movedAboveDeep, -Infinity, "and no frames asked for");
  await open("?under=1");
  report.moved = await page.evaluate(async (s) => { await window.__view.shot(s); return window.__view.moved(); }, { t: busy, ...beside(SWIM, busy, 3, 0, 0.3) });
  assert.equal(report.moved, busy * 1000, "a swimmer in view asks for frames");

  // Swimming alongside, 5 s, under the water.
  let n = 0;
  for (let t = busy; t <= busy + 5; t += 1 / 30) {
    await page.evaluate((x) => window.__view.shot(x), { ...beside(SWIM, t, 2.6, 0.35, 0.35), fov: 45 });
    await page.locator("canvas").screenshot({ path: join(out, "swim", `${String(n++).padStart(4, "0")}.png`) });
  }
  try {
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "30", "-i", join(out, "swim", "%04d.png"), "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", join(out, "swim.mp4")], { stdio: "pipe" });
    report["swim.mp4"] = "written";
  } catch (e) { report["swim.mp4"] = `not written: ${e.message}`; }
  report.frames = n;
  report.errors = errors;
  const { declared, measured } = report.budget;
  assert.ok(measured && measured.calls <= declared.calls && measured.triangles <= declared.triangles && measured.instances <= declared.instances, `within budget: ${JSON.stringify(report.budget)}`);
  assert.deepEqual(errors, []);
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ out, ...report }, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
