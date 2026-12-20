// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs DOLPHINS_OUTPUT=/dir node test/beach-dolphins.viewer.mjs
// The beach's dolphins, looked at before the beach region mounts them: a test-only page
// (test/beach-dolphins.viewer.html) draws <Dolphins> over a water plane like the wilds' (flat, opaque,
// #659da7) under WorldView's outdoor sky, fog and lights. It writes frames: the mesh up close out of
// the water (side, three-quarter front, from above and below), a breath up close, a leap (leaving,
// at the top, going back in), the pod from the shore, the pod under see-through water, and a frame
// sequence of a leap (plus an mp4 when ffmpeg is on the PATH). It asserts the drawing is within
// DOLPHINS_BUDGET and asks for frames (usePace().moved) during a leap but not while all are deep.
// No office, no service: Vite serves the page on a free port (never 4870); headless Chromium (ANGLE
// Metal), one browser, closed in finally with the server. Named .viewer.mjs, not .browser.mjs: it
// starts no office at all, which test/browser-scratch-guard.test.ts asks of every browser script.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as freePort } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPod, effectsAt, emptyEffects, poseAt, showing, airtime, LOOP, newPose } from "../src/ui/world/regions/beach/dolphinPod.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const { createServer } = await import("vite");
const { default: react } = await import("@vitejs/plugin-react");
const repo = fileURLToPath(new URL("..", import.meta.url));
const out = process.env.DOLPHINS_OUTPUT ?? join(tmpdir(), "beach-dolphins");
await mkdir(join(out, "leap"), { recursive: true });

const socket = freePort();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);

// The same sea as the viewer's.
const SEA = { centre: { x: 0, z: -60 }, water: -0.8, radius: 45 };
const pod = createPod(SEA);
const pose = newPose;
const at = (i, t) => poseAt(pod, i, t, pose());
/** A camera `dist` from dolphin i at time t, `side` radians round from its right flank, `up` m above it, looking at it. */
const beside = (i, t, dist, side = 0, up = 0.3, lookUp = 0) => {
  const p = at(i, t), a = p.yaw - Math.PI / 2 + side;
  return { t, cam: [p.x + Math.cos(a) * dist, p.y + up, p.z - Math.sin(a) * dist], look: [p.x, p.y + lookUp, p.z] };
};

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
    await page.goto(`http://127.0.0.1:${port}/test/beach-dolphins.viewer.html${query}`);
    await page.waitForFunction(() => window.__view?.ready, null, { timeout: 30000 });
  };
  const shoot = async (name, shot) => {
    await page.evaluate((s) => window.__view.shot(s), shot);
    await page.locator("canvas").screenshot({ path: join(out, `${name}.png`) });
  };
  await open();

  const adult = pod.dolphins.findIndex((d) => d.events.some((e) => e.kind === "leap"));
  // The highest leap of the first leaping adult.
  const leap = pod.dolphins[adult].events.filter((e) => e.kind === "leap").sort((a, b) => b.speed - a.speed)[0];
  const AIRTIME = airtime(leap);
  // A quiet moment: every dolphin between events and deep.
  // A quiet second: nothing of the pod showing (as Dolphins.tsx decides before asking for frames).
  const fx = emptyEffects();
  let quiet = -1;
  for (let t = 0; t < LOOP && quiet < 0; t += 0.25) {
    if ([0, 0.5, 1].every((d) => !showing(pod, t + d, pose(), effectsAt(pod, t + d, fx)))) quiet = t;
  }
  assert.ok(quiet >= 0, "a quiet moment in the loop");

  // The mesh out of the water, up close (the water hidden for these).
  await shoot("01-closeup-side", { ...beside(adult, quiet, 3.6, 0, 0, 0), fov: 40, water: false });
  await shoot("02-closeup-three-quarter", { ...beside(adult, quiet, 3.2, 0.85, 0.6, 0), fov: 40, water: false });
  await shoot("03-closeup-above", { ...beside(adult, quiet, 0.9, 0.3, 3.2, 0), fov: 45, water: false });
  await shoot("04-closeup-below", { ...beside(adult, quiet, 1.8, -0.2, -2.6, 0), fov: 45, water: false });
  await shoot("05-closeup-head", { ...(() => { const p = at(adult, quiet), f = [Math.cos(p.yaw), -Math.sin(p.yaw)]; const s = beside(adult, quiet, 1.1, 0.7, 0.25, 0); s.look = [p.x + f[0] * 0.75, p.y, p.z + f[1] * 0.75]; s.cam = [s.cam[0] + f[0] * 0.9, s.cam[1], s.cam[2] + f[1] * 0.9]; return s; })(), fov: 40, water: false });

  // A breath up close, and a leap: leaving the water, at the top, going back in.
  const breath = pod.dolphins[adult].events.find((e) => e.kind === "breath");
  await shoot("06-breath", { ...beside(adult, breath.at - 0.1, 7, 0.4, 0.9, 0), fov: 45 });
  await shoot("07-breath-blow", { ...beside(adult, breath.at + 0.35, 7, 0.4, 0.9, 0.4), fov: 45 });
  const mid = at(adult, leap.at + AIRTIME / 2);
  const leapCam = (t, dist = 11) => { const s = beside(adult, leap.at + AIRTIME / 2, dist, 0, 0.6, 0); s.t = t; s.look = [mid.x, SEA.water + 0.8, mid.z]; return s; };
  await shoot("08-leap-leaving", { ...leapCam(leap.at + 0.12), fov: 45 });
  await shoot("09-leap-top", { ...leapCam(leap.at + AIRTIME / 2), fov: 45 });
  await shoot("09b-leap-closeup", { ...beside(adult, leap.at + AIRTIME / 2, 5.5, 0.35, 0.2, 0), fov: 40 });
  await shoot("10-leap-entry", { ...leapCam(leap.at + AIRTIME - 0.04), fov: 45 });
  await shoot("11-leap-splash", { ...leapCam(leap.at + AIRTIME + 0.3), fov: 45 });
  await shoot("12-leap-rings", { ...leapCam(leap.at + AIRTIME + 1.6), fov: 45 });

  // The pod from the shore, side by side in time: a wide view as the founder would see it.
  const shore = { cam: [SEA.centre.x, SEA.water + 3, SEA.centre.z + SEA.radius + 14], look: [SEA.centre.x, SEA.water, SEA.centre.z - 5] };
  await shoot("13-shore-leap", { t: leap.at + AIRTIME / 2, ...shore });
  report.budget = await page.evaluate(() => window.__view.budget());
  // The same from the shore but nearer the leap, as from the water's edge looking out.
  const lp = at(adult, leap.at + AIRTIME / 2);
  await shoot("13b-shore-near-leap", { t: leap.at + AIRTIME / 2, cam: [lp.x * 0.5, SEA.water + 2.2, lp.z + 26], look: [lp.x, SEA.water + 0.6, lp.z], fov: 40 });
  await shoot("14-shore-quiet", { t: quiet, ...shore });

  // Pacing: frames are asked for during a leap, and not while every dolphin is deep.
  const movedAt = async (t, s) => { await page.evaluate((x) => window.__view.shot(x), { ...s, t }); return page.evaluate(() => window.__view.moved()); };
  const m1 = await movedAt(leap.at + AIRTIME / 2, shore);
  assert.equal(m1, (leap.at + AIRTIME / 2) * 1000, "a leap asks for frames");
  const m2 = await movedAt(quiet + 0.5, shore);
  assert.equal(m2, -Infinity, "nothing showing asks for none");
  // Out of view (looking away from the sea): hidden and asking for none.
  const m3 = await movedAt(leap.at + AIRTIME / 2 + 0.2, { cam: [0, 5, 20], look: [0, 5, 40] });
  assert.equal(m3, -Infinity, "out of view asks for none");

  // The whole leap as a frame sequence at 30 fps (and an mp4).
  const from = leap.at - 1.6, until = leap.at + AIRTIME + 2.4;
  let n = 0;
  for (let t = from; t <= until; t += 1 / 30) {
    const s = leapCam(t, 12);
    await page.evaluate((x) => window.__view.shot(x), { ...s, fov: 45 });
    await page.locator("canvas").screenshot({ path: join(out, "leap", `${String(n++).padStart(4, "0")}.png`) });
  }
  // Under see-through water: the whole pod cruising, its tails beating.
  await open("?clear=1");
  const p0 = at(adult, quiet);
  await shoot("15-under-pod", { t: quiet, cam: [p0.x + 2, SEA.water + 7, p0.z + 14], look: [p0.x, SEA.water - 1.5, p0.z - 3], fov: 50 });
  await shoot("16-under-closeup", { ...beside(adult, quiet, 4.2, 0.3, 0.8, 0), fov: 45 });

  // Swimming alongside one through a breath under see-through water, 6 s: the tail beat, the roll, the blow.
  await mkdir(join(out, "swim"), { recursive: true });
  const b0 = breath.at - 3.5;
  let m = 0;
  for (let t = b0; t <= b0 + 6; t += 1 / 30) {
    // From above the water, looking down at it alongside.
    const s = beside(adult, t, 5.5, 0.15, 0, 0);
    s.cam[1] = SEA.water + 2.4;
    await page.evaluate((x) => window.__view.shot(x), { ...s, fov: 45 });
    await page.locator("canvas").screenshot({ path: join(out, "swim", `${String(m++).padStart(4, "0")}.png`) });
  }

  // The eye under water (the eagle diving): every dolphin drawn, deep ones too; from above only those at the surface.
  await open("?under=1");
  const below = (t, dist, side, up, fov = 45) => { const s = beside(adult, t, dist, side, up, 0); s.cam[1] = Math.min(s.cam[1], SEA.water - 0.4); return { ...s, fov }; };
  await shoot("17-under-side", below(quiet, 3.4, 0, 0));
  await shoot("18-under-front", below(quiet, 3.0, 0.9, 0.2, 42));
  await shoot("19-under-belly", { ...beside(adult, quiet, 1.2, 0.2, -2.8, 0), fov: 50 });
  await shoot("20-under-pod", { t: quiet, cam: [p0.x - 9, p0.y - 0.6, p0.z + 7], look: [p0.x, p0.y, p0.z - 3], fov: 55 });
  const pd = at(adult, leap.at + AIRTIME / 2);
  await shoot("21-under-leap", { t: leap.at + 0.15, cam: [pd.x + 6, SEA.water - 1.6, pd.z + 6], look: [pd.x, SEA.water + 0.3, pd.z], fov: 55 });
  await page.evaluate((x) => window.__view.shot(x), below(quiet, 3.4, 0, 0));
  report.drawn = { under: await page.evaluate(() => window.__view.drawn()) };
  assert.equal(report.drawn.under, pod.dolphins.length, "under water, every dolphin is drawn");
  await open();
  await page.evaluate((x) => window.__view.shot(x), { t: quiet, ...shore });
  report.drawn.aboveQuiet = await page.evaluate(() => window.__view.drawn());
  assert.equal(report.drawn.aboveQuiet, 0, "from above, deep dolphins are not drawn");
  await page.evaluate((x) => window.__view.shot(x), { t: leap.at + AIRTIME / 2, ...shore });
  report.drawn.aboveLeap = await page.evaluate(() => window.__view.drawn());
  assert.ok(report.drawn.aboveLeap >= 1 && report.drawn.aboveLeap < pod.dolphins.length, "from above, the leaping one is");

  // The underwater swim alongside, 4 s.
  await open("?under=1");
  await mkdir(join(out, "underwater"), { recursive: true });
  let u = 0;
  for (let t = quiet; t <= quiet + 4; t += 1 / 30) {
    await page.evaluate((x) => window.__view.shot(x), below(t, 3.6, 0.25, 0, 45));
    await page.locator("canvas").screenshot({ path: join(out, "underwater", `${String(u++).padStart(4, "0")}.png`) });
  }

  for (const [dir, name] of [["leap", "leap.mp4"], ["swim", "swim.mp4"], ["underwater", "underwater.mp4"]]) {
    try {
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "30", "-i", join(out, dir, "%04d.png"), "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", join(out, name)], { stdio: "pipe" });
      report[name] = "written";
    } catch (e) { report[name] = `not written: ${e.message}`; }
  }
  report.frames = { leap: n, swim: m, underwater: u };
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
