// The world's people in the built office, headless, at fixed places and moments: a skier carving, riders on the chairlift,
// a beach match and the sunbathers, to compare a build before a change with one after it. Everybody's movement is a pure
// function of the clock, so the same moment shows the same skier in the same turn. Build first.
//
//   PEOPLE_OUTPUT=<dir> [WILDS_OFFICE_ROOT=<built checkout>] [PEOPLE_SPOTS=skier,match] node test/people.browser.mjs
//
// PEOPLE_FILM=1 also takes ten seconds of a skier coming down, 30 exact frames a second (film/*.jpg, film.mp4 by ffmpeg).
// PEOPLE_COST=1 measures instead: the GPU's and the page's milliseconds a frame at each place, at the office's highest
// pixel ratio (run alone).
// As every browser script it runs a free-port scratch office (scripts/lib/scratch-office.ts) and closes both in finally.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { COURTS, LOUNGERS } from "../src/ui/world/regions/beach/region.ts";
import { centre, GLIDE, placement, runProgress, SkiArea, SKIERS } from "../src/ui/world/regions/mountain/ski.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.PEOPLE_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "people-output-")), "frames");
await mkdir(out, { recursive: true });
const measuring = !!process.env.PEOPLE_COST, only = process.env.PEOPLE_SPOTS?.split(",");

// The eagle is drawn in the middle of the view, so each subject is framed a little beside it (turn).
const look = (from, to, pitch = -0.08, lift = 0, turn = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])) + turn, pitch, lift });
const area = new SkiArea(planBuilding([], [], []).bounds), p = placement(), c = { x: 0, z: 0, tx: 0, tz: 0 };
/** The first moment after `t` when skier `i` is `u` metres down the piste. */
function passing(i, u, t) {
  const k = area.skiers[i];
  for (let s = t; ; s += 0.05) { const run = area.lap(i, s) - area.ride - GLIDE; if (run > 0 && runProgress(run * k.pace) >= u && runProgress(run * k.pace) < u + 3) return s; }
}
/** Ahead of a skier by `ahead` metres of piste and `aside` to its right, looking back up at them. */
function before(i, t, ahead, aside, turn, pitch = -0.1) {
  const run = area.lap(i, t) - area.ride - GLIDE;
  area.skierAt(i, t, p);
  centre(runProgress(run * area.skiers[i].pace) + ahead, c);
  return look([c.x - c.tz * aside, c.z + c.tx * aside], [p.x, p.z], pitch, 0, turn);
}
const START = 1300, moments = {};
{
  const t = passing(2, 150, START);
  moments.skier = { t, at: before(2, t, 7, 1.5, 0.3) };
  const w = passing(5, 210, t + 5);
  moments.carver = { t: w, at: before(5, w, 6, -2.5, -0.3) };
  // A chair with two riders some seconds after they got on, from ahead and beside the line.
  let best = null;
  for (let s = w + 10; !best; s += 0.5) for (let i = 0; i + 1 < SKIERS && !best; i++) {
    if (area.skiers[i].chair !== area.skiers[i + 1].chair || Math.abs(area.lap(i, s) - 4) > 0.3) continue;
    area.skierAt(i, s, p);
    const f = [Math.sin(p.yaw), Math.cos(p.yaw)];
    best = { t: s, at: look([p.x + f[0] * 6 + f[1] * 3.5, p.z + f[1] * 6 - f[0] * 3.5], [p.x, p.z], 0.02, 0, 0.3) };
  }
  moments.lift = best ?? moments.skier;
  const court = COURTS[0], t2 = moments.lift.t + 20;
  moments.match = { t: t2, at: look([court.x - 10, court.z + 7.5], [court.x, court.z], -0.12, 0, 0.16) };
  moments.net = { t: t2 + 6.4, at: look([court.x + 5.5, court.z + 6], [court.x - 1, court.z], -0.08, 0, 0.3) };
  const taken = LOUNGERS.filter((l) => l.taken), l = taken[1];
  moments.sun = { t: t2 + 20, at: look([l.x + 4.5, l.z - 3], [l.x, l.z], -0.3, 0.05, 0.25) };
}

const home = await mkdtemp(join(tmpdir(), "inbox-people-"));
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
  const page = await (await browser.newContext({ viewport: measuring ? { width: 1728, height: 1080 } : { width: 1280, height: 720 }, deviceScaleFactor: measuring ? 2 : 1 })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
  const start = new Date("2026-06-01T12:00:00Z").getTime();
  await page.clock.install({ time: start });
  await page.addInitScript(() => {
    localStorage.setItem("review-inbox.office-layout", "building");
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { const g = getContext.call(this, kind, ...rest); if (kind === "webgl2" && g) window.__gl = g; return g; };
  });
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 60000 });
  await page.clock.pauseAt(start + 10 * 60_000);
  await page.getByRole("button", { name: "Hide Projects panel" }).click().catch(() => {});
  const now = () => page.evaluate(() => performance.now() / 1000);
  const pose = (detail) => page.evaluate((d) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: d })), detail);
  const read = () => page.evaluate(() => { const r = window.__wilds.read(); return { pending: r.pending, calls: r.calls, triangles: r.triangles }; });
  const settle = async (ms) => { for (let t = 0; t < ms; t += 100) { await page.clock.runFor(100); await delay(25); } };
  /** The land round `at` drawn, then the clock at exactly `t`. */
  const go = async (t, at) => {
    await pose(at); await settle(3000);
    for (let i = 0; i < 50 && (await read()).pending; i++) await settle(300);
    const ahead = t - (await now());
    assert.ok(ahead > 0.3, `${t}: already past`);
    await page.clock.fastForward(Math.round((ahead - 0.2) * 1000));
    await pose(at);
    await page.clock.runFor(Math.max(1, Math.round((t - (await now())) * 1000)));
    await delay(60);
  };
  const spots = {};
  for (const [name, { t, at }] of Object.entries(moments).sort((a, b) => a[1].t - b[1].t)) {
    if (only && !only.includes(name)) continue;
    await go(t, at);
    spots[name] = { t: await now(), ...(await read()) };
    if (!measuring) await page.screenshot({ path: join(out, `${name}.png`) });
    else {
      // Each frame alone: the GPU's time for it, and the page's own time to make it.
      const gpu = [], cpu = [];
      for (let i = 0; i < 60; i++) {
        const ran = await page.evaluate(() => { const gl = window.__gl, ext = gl.getExtension("EXT_disjoint_timer_query_webgl2"); window.__q = gl.createQuery(); window.__seq = window.__wilds.read().samples.at(-1).seq; gl.beginQuery(ext.TIME_ELAPSED_EXT, window.__q); return true; });
        assert.ok(ran);
        await pose({ ...at, yaw: at.yaw + 0.001 * (i % 2) });
        await page.clock.runFor(60);
        await page.evaluate(() => window.__gl.endQuery(0x88bf));
        for (let k = 0; k < 60; k++) {
          const r = await page.evaluate(() => { const gl = window.__gl, s = window.__wilds.read().samples; return gl.getQueryParameter(window.__q, gl.QUERY_RESULT_AVAILABLE) ? { ns: gl.getQueryParameter(window.__q, gl.QUERY_RESULT), frames: s.at(-1).seq - window.__seq, last: s.at(-1) } : null; });
          if (r) { if (r.frames) { gpu.push(r.ns / 1e6 / r.frames); cpu.push(r.last); } break; }
          await delay(10);
        }
      }
      gpu.sort((a, b) => a - b);
      spots[name].gpu = { median: gpu[gpu.length >> 1], p90: gpu[Math.floor(gpu.length * 0.9)], n: gpu.length };
      spots[name].sample = cpu.at(-1);
    }
    console.log(name, JSON.stringify(spots[name]));
  }
  if (process.env.PEOPLE_FILM) {
    const dir = join(out, "film"), i = 2, k = area.skiers[i], t0 = passing(i, 90, (await now()) + 20);
    await mkdir(dir, { recursive: true });
    await go(t0, before(i, t0, 7, 1.2, 0.28));
    for (let f = 0; f < 300; f++) {
      const t = t0 + (f + 1) / 30, u = runProgress((area.lap(i, t) - area.ride - GLIDE) * k.pace);
      // The eye goes down the middle of the piste before them and looks most of the way to them, so they swing a little as they turn.
      centre(u + 7, c);
      const a = [c.x - c.tz * 1.2, c.z + c.tx * 1.2];
      centre(u, c);
      area.skierAt(i, t, p);
      await pose(look(a, [c.x + (p.x - c.x) * 0.8, c.z + (p.z - c.z) * 0.8], -0.1, 0, 0.28));
      await page.clock.runFor(Math.max(1, Math.round((t - (await now())) * 1000)));
      await page.screenshot({ path: join(dir, `${String(f).padStart(3, "0")}.jpg`), type: "jpeg", quality: 92 });
    }
    try { execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "30", "-i", join(dir, "%03d.jpg"), "-pix_fmt", "yuv420p", "-crf", "20", join(out, "film.mp4")]); } catch (e) { console.log(`no film: ${e.message}`); }
  }
  const regions = await page.evaluate(() => window.__wilds.regions?.() ?? null);
  await writeFile(join(out, "frames.json"), JSON.stringify({ date: new Date().toISOString(), root, spots, regions, errors }, null, 2));
  assert.deepEqual(errors, []);
  console.log(`Frames: ${out}`);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
