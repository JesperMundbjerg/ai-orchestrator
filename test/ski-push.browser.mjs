// Evidence for "the skiing eagle carries on to the lift, and its legs work harder when stuck"
// (docs/WILDS.md, "Carrying on to the lift"): the same three headless runs against any build, so
// before and after compare. Only a free-port scratch office/temp HOME from the scratch launcher;
// headless Chromium, ANGLE Metal; no assertions on the physics constants, only a record.
//
//   WILDS_OFFICE_ROOT=<tree with dist built> WILDS_OUTPUT=<dir> PLAYWRIGHT_MODULE=<playwright> node test/ski-push.browser.mjs
//
// Runs: "descent-lift" (from the pair, steered down the run as a person would and, at its end, A
// into the lift line: where it came to rest or joined the line, and when); "hands-off-lower" (K on
// the lower run, no keys: how far it goes); "stuck-pushing" (K on the gentle finish, steered along,
// then side on and up close). Each a webm, frames every 1.5 s, and samples (t, u, s, v, push, ...).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { runPoint, STILL, U_STOP } from "../src/ui/world/regions/mountain/steer.ts";
import { BOTTOM, TOP } from "../src/ui/world/regions/mountain/mountain.ts";
import { pilot } from "./ski-pilot.fixture.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-skipush-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.WILDS_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "ski-push-")), "evidence");
await mkdir(out, { recursive: true });
const root = process.env.WILDS_OFFICE_ROOT ?? process.cwd();
const { child: office, stop } = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
  cwd: root,
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0", INBOX_LAUNCHAGENT: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
office.stdout.on("data", (d) => { logs += d; });
office.stderr.on("data", (d) => { logs += d; });
const area = new SkiArea(planBuilding([], [], []).bounds);
const unload = area.gripAt(area.line, placement()), dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
const topPose = { x: unload.x - dx * 3.2, z: unload.z - dz * 3.2, yaw: Math.atan2(dx, -dz), pitch: -0.12, lift: 0 };
/** A view standing `back` metres behind (u, s) on the run, looking down it, the eagle drawn ahead. */
const view = (u, s, lift, pitch, back = 3.2) => { const q = runPoint(area, u, s), x = q.x - Math.sin(q.yaw) * back, z = q.z - Math.cos(q.yaw) * back; return { x, z, yaw: Math.atan2(Math.sin(q.yaw), -Math.cos(q.yaw)), pitch, lift }; };
const brief = (r) => r && { u: +r.u.toFixed(1), s: +r.s.toFixed(1), a: +r.a.toFixed(2), v: +r.v.toFixed(2), push: +r.push.toFixed(2), stride: +r.stride.toFixed(2), dig: +r.dig.toFixed(2), idle: r.idle, done: r.done };
const toward = (r, want) => (Math.abs(r.a - want) < 0.05 ? null : r.a < want ? "d" : "a");
const keyOf = (r) => ({ [-1]: "a", 1: "d" })[pilot(area, r)] ?? null;
const drag = async (page, ddx) => { await page.mouse.move(400, 400); await page.mouse.down(); for (let i = 1; i <= 10; i++) await page.mouse.move(400 + ddx * i / 10, 400); await page.mouse.up(); };
const zoom = async (page, n) => { await page.mouse.move(640, 360); for (let i = 0; i < Math.abs(n); i++) { await page.mouse.wheel(0, n > 0 ? 200 : -200); await delay(60); } };

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const result = { date: new Date().toISOString(), root, browser: await browser.version(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", runs: {} };
  const errors = [];
  for (const [name, on] of [["descent-lift", null], ["hands-off-lower", { u: 215, s: 8 }], ["stuck-pushing", { u: 262, s: 13.5 }]]) {
    const dir = join(out, name);
    await mkdir(dir, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir, size: { width: 1280, height: 720 } } });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    const samples = [], frames = [], log = { name, on };
    let held = null;
    try {
      await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
      await page.goto(`${url}/?wildsMeasure=1#/world`);
      await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
      if (on) {
        await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), view(on.u, on.s, 0.1, -0.2));
        await page.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif && window.__wilds.skisHere().ready, null, { timeout: 30000 });
        await delay(1500);
        await page.keyboard.press("k");
      } else {
        await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), topPose);
        await page.waitForFunction(() => window.__wilds.read().pending === 0 && window.__wilds.ski().massif && window.__wilds.skis(), null, { timeout: 30000 });
        await delay(1500);
        const pair = await page.evaluate(() => window.__wilds.skis());
        await page.mouse.click(pair.x, pair.y);
      }
      await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 3000 });
      const clicked = Date.now();
      if (name === "stuck-pushing") await zoom(page, -2);
      let next = 0, still = null, side = false;
      for (;;) {
        const t = (Date.now() - clicked) / 1000;
        const s = await page.evaluate(() => { const k = window.__wilds.ski(); return { skiing: k.skiing, riding: k.riding, line: k.line, run: k.run }; });
        const r = s.run;
        // The lift line joined: the eagle is on its way up the lane.
        if (s.line && !log.joined) log.joined = { t: +t.toFixed(1), run: brief(r), line: s.line };
        if (!s.skiing && !s.riding) { log.endedAt = +t.toFixed(1); break; }
        if (s.line || s.riding) { log.endedAt = +t.toFixed(1); log.line = s.line ?? null; if (t - (log.joined?.t ?? t) > 4) break; }
        let key = null;
        if (r && name === "descent-lift") key = r.u > U_STOP - 10 ? toward(r, -1.1) : keyOf(r);
        // In the run's last 12 m the founder lets go and it comes to rest (the descent ends standing hands off).
        if (r && name === "stuck-pushing" && t > 1) key = r.u > U_STOP - 12 ? null : keyOf(r);
        if (key !== held) { if (held) await page.keyboard.up(held); if (key) await page.keyboard.down(key); held = key; }
        if (r && !s.line && !s.riding) samples.push({ t: +t.toFixed(2), key, ...brief(r) });
        if (r && r.v === 0 && r.u > 100) still ??= t; else still = null;
        // Hands off, resting for a few seconds is the answer: it stopped where it is.
        if (still !== null && t - still > 3) { log.rested = brief(r); break; }
        if (name === "stuck-pushing" && r && t > 3 && r.push > 0.6 && !side) { side = true; await drag(page, 380); await zoom(page, -1); }
        if (t >= next) { const path = join(dir, `frame-${String(frames.length).padStart(3, "0")}.png`); await page.screenshot({ path }); frames.push({ t: +t.toFixed(1), path, run: brief(r) }); next = t + (name === "stuck-pushing" ? 0.4 : 1.5); }
        assert.ok(t < 120, `${name}: ends in time`);
        await delay(60);
      }
    } finally {
      if (held) await page.keyboard.up(held).catch(() => {});
      await page.close();
      log.video = await page.video().path();
      await context.close();
    }
    const slow = samples.filter((x) => x.v < 1.5 && x.t > 3 && !(x.u >= U_STOP - STILL && x.idle >= 1.6));
    const pushing = samples.filter((x) => x.push > 0.6);
    Object.assign(log, { samples: samples.length, last: samples.at(-1) ?? null, seconds: samples.at(-1)?.t, slowerThan1_5After3s: slow.length, pushingSamples: pushing.length, topSpeed: Math.max(...samples.map((x) => x.v)), frames: frames.length });
    await writeFile(join(dir, "samples.json"), JSON.stringify(samples));
    result.runs[name] = log;
    console.log(JSON.stringify(log));
  }
  result.errors = errors;
  await writeFile(join(out, "result.json"), JSON.stringify(result, null, 2));
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await stop();
}
