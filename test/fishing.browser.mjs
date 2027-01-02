// The fishing spot in the built UI: pictures of it at chosen moments, its cost, and a film. Not part of
// npm test. Build first. It starts its own scratch office (scripts/lib/scratch-office.ts) and a headless
// browser on a paused clock stepped by hand, so a moment can be waited for; both close in finally.
//
//   PLAYWRIGHT_MODULE=… node test/fishing.browser.mjs --out DIR [--spots a,b] [--phases bite,show] [--film]
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = arg("out", join(tmpdir(), "fishing")), film = process.argv.includes("--film"), root = arg("root", process.cwd());
await mkdir(out, { recursive: true });
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(homedir(), "Library/Caches/ms-playwright");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
/** From the way to the mountain, from the front door, and close to each of the three. */
export const SPOTS = {
  area: look([-28.6, 76.2], [-15, 81], -0.10, 0.3),
  door: look([0, 26], [-14, 80], -0.04, 0.2),
  way: look([-20, 52], [-16, 80], -0.14, 0.4),
  jetty: look([-22.0, 80.2], [-18.3, 77.6], -0.12, 0.1),
  jettyFront: look([-14.2, 82.2], [-18.0, 77.8], -0.12, 0.1),
  wader: look([-19.6, 82.0], [-22.6, 81.2], -0.10, 0.1),
  waderFront: look([-20.3, 84.4], [-22.5, 81.4], -0.14, 0.1),
  rowerBack: look([-8.0, 73.4], [-10.4, 76.2], -0.20, 0.2),
  rower: look([-12.6, 79.6], [-10.5, 76.4], -0.16, 0.2),
  jettyNear: look([-15.9, 79.2], [-18.1, 77.9], -0.06, 0.1),
  waderNear: look([-19.8, 83.0], [-22.4, 81.4], -0.34, 0.1),
  jettyClose: look([-16.9, 78.9], [-18.2, 77.75], -0.52, 0.0),
  waderClose: look([-20.9, 82.3], [-22.5, 81.3], -0.50, 0.1),
  rowerClose: look([-11.9, 78.1], [-10.5, 76.3], -0.55, 0.1),
  film: look([-15.2, 83.6], [-17.2, 79.2], -0.13, 0.15),
  under: look([-16.5, 82.5], [-11.0, 76.5], 0.12, -2.2),
};
const spots = arg("spots", "area,jetty,wader,rower").split(","), phases = arg("phases", "").split(",").filter(Boolean);
const home = await mkdtemp(join(tmpdir(), "inbox-fishing-")), socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const { child, stop } = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
  cwd: root,
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "ignore", "pipe"],
});
let logs = "", browser;
child.stderr.on("data", (d) => { logs += d; });
try {
  const url = `http://localhost:${port}`;
  for (let i = 0; ; i++) { try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {} if (i > 100) throw new Error(`Scratch office failed: ${logs}`); await delay(100); }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const [width, height] = arg("size", "1280x800").split("x").map(Number);
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: Number(arg("dpr", "1")) })).newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
  if (process.argv.includes("--measure")) {
    // On the real clock: each frame's length and the region's own share of the main thread, at the lake.
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    const rows = {};
    for (const name of spots) {
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), SPOTS[name]);
      await delay(8000);
      rows[name] = await page.evaluate(() => new Promise((done) => {
        const gaps = [], ms = []; let last = 0;
        const frame = (t) => { if (last) gaps.push(t - last); last = t; ms.push(window.__wilds.fishing?.().ms ?? 0); if (gaps.length < 900) requestAnimationFrame(frame); else { const at = (a, q) => +[...a].sort((x, y) => x - y)[Math.floor(a.length * q)].toFixed(2); done({ frames: gaps.length, gap: { p50: at(gaps, 0.5), p95: at(gaps, 0.95), p99: at(gaps, 0.99) }, own: { p50: at(ms, 0.5), p95: at(ms, 0.95), p99: at(ms, 0.99) }, calls: window.__wilds.read().calls, triangles: window.__wilds.read().triangles }); } };
        requestAnimationFrame(frame);
      }));
      console.log(name, JSON.stringify(rows[name]));
    }
    await writeFile(join(out, "measure.json"), JSON.stringify({ root, rows, errors }, null, 2));
    assert.deepEqual(errors, []);
    await page.close();
  } else {
  const start = new Date("2026-06-01T12:00:00Z").getTime();
  await page.clock.install({ time: start });
  await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
  await page.clock.pauseAt(start + 600_000);
  const step = async (ms, by = 50) => { for (let t = 0; t < ms; t += by) { await page.clock.runFor(by); await delay(4); } };
  const pose = async (name) => page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), SPOTS[name]);
  // The founder's own animal flies before the camera and the page's panels lie over it: hidden for the
  // close pictures, unless asked for.
  const bare = async () => {
    if (process.argv.includes("--bird")) return;
    await page.addStyleTag({ content: "body * { visibility: hidden !important } canvas { visibility: visible !important }" });
    await page.evaluate(() => { const own = window.__wilds.fishingScene?.()?.root; let top = own; while (top?.parent) top = top.parent; top?.traverse((o) => { if (o.isSkinnedMesh && o.parent !== own || o.name === "founder-bird-shadow") o.layers.disableAll(); }); });
  };
  const state = () => page.evaluate(() => window.__wilds.fishing?.() ?? null);
  await pose(spots[0]);
  for (let i = 0; i < 200 && (await state())?.shown !== 1 && !film && root === process.cwd(); i++) { await step(200); await delay(40); }
  await step(4000); await bare();
  for (const name of spots) {
    await pose(name); await step(2500);
    await page.screenshot({ path: join(out, `${name}.png`) });
  }
  const who = arg("who", null);
  for (const phase of phases) {
    const [want, after] = phase.split(":");
    let at = null;
    for (let i = 0; i < 4000 && !at; i++) { await step(100); at = (await state()).people.find((p) => p.phase === want && (!who || p.who === who) && p.t >= Number(after ?? 0)) ?? null; }
    assert.ok(at, `${phase} never came`);
    const from = arg("from", at.who);
    await pose(from); await step(100);
    await page.screenshot({ path: join(out, `${phase.replace(":", "-")}-${at.who}.png`) });
    console.log(phase, JSON.stringify(await state()));
  }
  if (film) {
    // A frame at a time on the paused clock, so the film is smooth whatever this machine is doing.
    const spot = arg("film-from", "jetty"), fps = 20, seconds = Number(arg("seconds", "26")), frames = join(out, "frames");
    await mkdir(frames, { recursive: true });
    await pose(spot); await step(3000);
    const until = arg("film-at", null), person = arg("film-who", null);
    if (until) for (let i = 0; i < 9000; i++) { await step(50); if ((await state()).people.some((p) => p.phase === until && (!person || p.who === person))) break; }
    for (let i = 0; i < fps * seconds; i++) { await page.clock.runFor(1000 / fps); await delay(4); await page.screenshot({ path: join(frames, `${String(i).padStart(4, "0")}.jpg`), type: "jpeg", quality: 92 }); }
  }
  const regions = await page.evaluate(() => window.__wilds.regions?.().find((r) => r.id === "fishing") ?? null);
  const result = { regions, state: await state(), errors };
  await writeFile(join(out, "fishing.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  if (regions?.cost) for (const k of ["calls", "triangles", "instances"]) assert.ok(regions.cost[k] <= regions.budget[k], `${k}: ${regions.cost[k]} over ${regions.budget[k]}`);
  assert.deepEqual(errors, []);
  }
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
