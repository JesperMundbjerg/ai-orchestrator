// The underwater world in the built UI, headless: with real keys only, the founder's eagle goes under
// in the pond, down its mouth, through the balcony tunnel, across Atlantis, out by the north gate and
// up in the east lake. It reads where the eagle is (window.__wilds.swim(), ?wildsMeasure=1) and
// presses the keys a player would. Asserted on the way: nothing of the caves loads on the grass above
// them; the camera and the eagle never leave the water; no jump between frames; the land is left out
// deep down; every world let go again once back on the surface. Build first.
//
//   DEEP_OUTPUT=<dir> [PLAYWRIGHT_MODULE=<playwright/index.mjs>] node test/deep.browser.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { arrivalIn, BUILT } from "../src/ui/world/regions/deep/region.ts";
import { LINES, MOUTHS, WORLDS } from "../src/ui/world/regions/deep/network.ts";
import { free } from "../src/ui/world/regions/deep/swim.ts";
import { ground as groundAt, WATER } from "../src/ui/world/wilds/land.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.DEEP_OUTPUT ?? (await mkdtemp(join(tmpdir(), "deep-output-")));
await mkdir(out, { recursive: true });
const film = process.env.DEEP_FILM !== "0"; // off to read frame times: filming slows the frames
const office = planBuilding([], [], []).bounds, ground = (x, z) => groundAt(x, z, office);
const home = await mkdtemp(join(tmpdir(), "inbox-deep-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const { child, stop } = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
child.stdout.on("data", (d) => { logs += d; });
child.stderr.on("data", (d) => { logs += d; });
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, ...(film ? { recordVideo: { dir: out, size: { width: 1280, height: 720 } } } : {}) });
  const page = await context.newPage(), errors = [], scripts = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
  page.on("request", (r) => { if (/\.(js|glb)/.test(r.url())) scripts.push(new URL(r.url()).pathname); });
  await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 60000 });
  const swim = () => page.evaluate(() => ({ ...window.__wilds.swim(), mounted: Object.fromEntries(["tunnels", "glow-cavern", "atlantis", "the-deep"].map((id) => [id, window.__wilds[`mounted:${id}`]()])) }));
  const pose = (detail) => page.evaluate((d) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: d })), detail);
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  const results = { shots: {} };

  // Walking on the grass right above Atlantis, and over the deep: nothing of the caves is asked for.
  for (const w of Object.values(WORLDS)) { await pose({ x: w.x, z: w.z, yaw: 0 }); await delay(700); const s = await swim(); assert.deepEqual(Object.values(s.mounted), [false, false, false, false], `above ${w.id}`); }
  assert.ok(!scripts.some((s) => /network/i.test(s)), "no wall worker above the caves");

  // Every world's arrival, straight from the land, by the Areas menu where its builder has added it: each is in its own water, its walls in, the land left out, the gear on.
  for (const [id, label] of [["atlantis", "Atlantis"], ["glow-cavern", "The glowing cavern"], ["the-deep", "The deep"]]) {
    if (BUILT.includes(id)) {
      await page.getByRole("button", { name: /Areas/ }).first().click();
      await page.getByText(label, { exact: true }).first().click();
    } else { const p = arrivalIn(id)(planBuilding([], [], [])); await pose({ x: p.pos[0], z: p.pos[1], yaw: p.yaw, pitch: p.pitch, under: p.under }); }
    await delay(9000);
    const s = await swim(), { calls, triangles } = await page.evaluate(() => window.__wilds.read());
    assert.equal(s.space, id, `${label}: ${JSON.stringify(s)}`);
    assert.ok(s.buried && s.drawn.some((n) => n.startsWith("founder-dive-gear")) && !s.drawn.some((n) => n.startsWith("Wilds") || n.startsWith("Beach") || n.startsWith("Office")), `${label} draws ${s.drawn.join()}`);
    assert.ok(calls <= 120 && triangles <= 250000, `${label}: ${calls} calls, ${triangles} triangles`);
    results.shots[id] = { calls, triangles };
    await shot(`6-areas-${id}`);
  }

  // Back on the land for a while, all of it is let go again.
  await pose({ x: 0, z: 30, yaw: 0 });
  await delay(21500);
  // The frames' own record: how far the animal and the camera went between two frames.
  await page.evaluate(() => {
    window.__log = [];
    let last = null;
    const tick = (now) => {
      const s = window.__wilds.swim(), at = [...s.at, ...s.eye].join();
      if (at !== last) { window.__log.push([now, ...s.at, ...s.eye]); last = at; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.click(640, 360);
  const pond = MOUTHS.find((m) => m.id === "pond"), east = MOUTHS.find((m) => m.id === "east");
  await pose({ x: pond.x - 14, z: pond.z, yaw: Math.PI / 2 });
  await delay(2500);
  await shot("1-over-the-pond");
  // By the shore the mouth's own shaft is ready before the dive, and no more than that.
  const shore = await swim(), shaft = shore.walls.find((w) => w.name === "Deep — tunnels")?.walls ?? 0;
  assert.ok(shaft >= 2 && shaft <= 30, `the shaft is in, and little else: ${shaft} chunks`);
  await page.evaluate(() => { window.__log.length = 0; });

  const line = (id, back) => { const l = LINES.find((q) => q.id === id), p = []; for (let i = 0; i < l.at.length; i += 12) p.push([l.at[i], l.at[i + 1], l.at[i + 2]]); p.push([...l.at.slice(-4, -1)]); return back ? p.reverse() : p; };
  const a = WORLDS.atlantis;
  const way = [[pond.x, pond.bed + 1, pond.z], ...line("pond-shaft"), ...line("balcony"), [a.x - 20, -34, a.z - 20], ...line("north-gate", true), ...line("east-shaft", true), [east.x, WATER - 2, east.z], [east.x + 2, WATER + 4, east.z]];
  const held = new Set();
  const keys = async (want) => {
    for (const k of [...held]) if (!want.has(k)) { await page.keyboard.up(k); held.delete(k); }
    for (const k of want) if (!held.has(k)) { await page.keyboard.down(k); held.add(k); }
  };
  const wrap = (v) => Math.atan2(Math.sin(v), Math.cos(v));
  const seen = new Set(), began = Date.now();
  const trail = [];
  for (const [i, to] of way.entries()) {
    for (const until = Date.now() + 25000; ;) {
      assert.ok(Date.now() < until, `held up on the way to ${i}: ${JSON.stringify(to)}, at ${JSON.stringify(trail.at(-1))}`);
      const s = await swim(), d = to.map((v, k) => v - s.at[k]), far = Math.hypot(...d);
      trail.push([...s.at, s.in, s.space]);
      const mark = s.at[1] < WATER - 1 && s.in === "lake" ? "2-under-in-the-pond" : s.in === "network" ? `3-${s.space}` : null;
      const late = s.in === "lake" && seen.has("3-atlantis") ? "4-up-in-the-east-lake" : mark;
      if (late && !seen.has(late)) { seen.add(late); await shot(late); results.shots[late] = s;
        // In a lake the surface is closed from below: nothing standing over the water is drawn.
        if (late === "2-under-in-the-pond") { results.pond = await page.evaluate(() => { const { calls, triangles } = window.__wilds.read(); return { calls, triangles }; }); assert.ok(results.pond.calls <= 120 && results.pond.triangles <= 250000 && !s.drawn.some((n) => n.startsWith("Office")), `in the pond: ${JSON.stringify(results.pond)}, ${s.drawn.join()}`); } }
      if (s.space === "atlantis" && i > way.length / 2 && !seen.has("3-hall")) {
        seen.add("3-hall");
        await keys(new Set());
        // F turns the torch off in the dark, and on again.
        await page.keyboard.press("KeyF"); await delay(1800);
        const off = (await swim()).torch;
        await page.keyboard.press("KeyF"); await delay(1200);
        assert.ok(off < 0.05 && (await swim()).torch > 0.9, `F: ${off}`); await shot("3-hall"); results.hall = { ...s, ...await page.evaluate(() => { const { calls, triangles } = window.__wilds.read(); return { calls, triangles }; }) }; }
      if (far < 2.6) break;
      const flat = Math.hypot(d[0], d[2]), yaw = flat < 1 ? 0 : wrap(Math.atan2(d[0], -d[2]) - Math.atan2(s.nose[0], -s.nose[2])), pitch = Math.min(0.9, Math.asin(d[1] / far)) - Math.asin(Math.max(-1, Math.min(1, s.nose[1])));
      const want = new Set();
      if (Math.abs(yaw) > 0.1) want.add(yaw > 0 ? "KeyD" : "KeyA");
      if (Math.abs(pitch) > 0.08) want.add(pitch > 0 ? "KeyW" : "KeyS");
      if (Math.abs(yaw) < 0.6 && Math.abs(pitch) < 0.5) { want.add("ArrowUp"); if (far > 8) want.add("ShiftLeft"); }
      await keys(want);
      await delay(30);
    }
  }
  await keys(new Set(["ArrowUp"]));
  await delay(900);
  await keys(new Set());
  await delay(800);
  await shot("5-out-of-the-water");
  results.seconds = (Date.now() - began) / 1000;
  const up = await swim();
  assert.ok(up.at[1] > WATER && up.in === "out", `up in the air over the east lake: ${JSON.stringify(up)}`);

  assert.ok(up.drawn.some((n) => n.startsWith("Office")) && up.drawn.some((n) => n.startsWith("Wilds")), `and all of the land is there again: ${up.drawn.join()}`);

  const log = await page.evaluate(() => window.__log);
  let worst = { animal: 0, camera: 0 }, least = { animal: Infinity, camera: Infinity }, gaps = [];
  for (let i = 1; i < log.length; i++) {
    const [t, x, y, z, ex, ey, ez] = log[i], [t0, x0, y0, z0, ex0, ey0, ez0] = log[i - 1], dt = Math.max(1 / 30, (t - t0) / 1000); // a whole step is sometimes logged against half a frame
    if (t - t0 < 1000) { gaps.push(t - t0); worst.animal = Math.max(worst.animal, Math.hypot(x - x0, y - y0, z - z0) / dt); worst.camera = Math.max(worst.camera, Math.hypot(ex - ex0, ey - ey0, ez - ez0) / dt); }
    if (y < WATER - 1) { least.animal = Math.min(least.animal, free(x, y, z, ground, true)); least.camera = Math.min(least.camera, free(ex, ey, ez, ground, false)); }
  }
  // The frames round the animal's fastest: a jump stands alone, an uneven clock is made up for by the next frame.
  const hops = log.map(([t, x, y, z], i) => (i ? [Math.round(t - log[i - 1][0]), +Math.hypot(x - log[i - 1][1], y - log[i - 1][2], z - log[i - 1][3]).toFixed(3)] : [0, 0]));
  const quick = hops.reduce((b, [t, d], i) => (i && t < 1000 && d / Math.max(33, t) > hops[b][1] / Math.max(33, hops[b][0]) ? i : b), 1);
  results.fastest = { at: log[quick].slice(1, 4).map((v) => +v.toFixed(1)), frames: hops.slice(Math.max(0, quick - 5), quick + 6) };
  // Every long frame, and where the animal was: the same place twice is a stall of ours.
  results.long = log.flatMap(([t, x, y, z], i) => (i && t - log[i - 1][0] > 120 && t - log[i - 1][0] < 5000 ? [[Math.round(t - log[i - 1][0]), Math.round(t - log[0][0]), Math.round(x), Math.round(y), Math.round(z)]] : []));
  gaps.sort((p, q) => p - q);
  results.log = { frames: log.length, worst, least, frameMs: { median: gaps[gaps.length >> 1], p99: gaps[Math.floor(gaps.length * 0.99)], most: gaps.at(-1) } };
  results.hallDrawn = results.hall && { buried: results.hall.buried, calls: results.hall.calls, triangles: results.hall.triangles, walls: results.hall.walls };
  await writeFile(join(out, "deep.json"), JSON.stringify({ ...results, trail, errors }, null, 1));
  console.log(JSON.stringify(results.shots.atlantis), JSON.stringify(results.shots["glow-cavern"]), JSON.stringify(results.shots["the-deep"]), JSON.stringify(results.log), JSON.stringify(results.fastest), JSON.stringify(results.hallDrawn), JSON.stringify(results.pond), `long frames ${JSON.stringify(results.long)}`, `${results.seconds} s`);
  assert.ok(seen.has("3-tunnels") && seen.has("3-atlantis"), [...seen].join());
  assert.ok(least.animal > 0.7 && least.camera > 0.3, `in free water all the way: ${JSON.stringify(least)}`);
  assert.ok(worst.animal < 14, `the animal never jumps (${worst.animal} m/s): ${JSON.stringify(results.fastest)}`);
  assert.ok(results.hall?.buried, "deep in the hall the land is left out");
  assert.ok(results.hall.drawn.some((n) => n.startsWith("founder-dive-gear")) && !results.hall.drawn.some((n) => n.startsWith("Wilds") || n.startsWith("Beach")), `${results.hall.drawn.join()}: and the dive gear is still drawn there`);
  assert.ok(results.hall.torch > 0.9, `the torch burns in the hall by itself (${results.hall.torch})`);
  // Left well behind, the caves are let go.
  await pose({ x: 0, z: 30, yaw: 0 });
  await delay(27000);
  const gone = await swim();
  assert.deepEqual(Object.values(gone.mounted), [false, false, false, false], "let go after the swim");
  assert.ok(!gone.walls.some((w) => !w.name.startsWith("Deep — water") && w.walls), JSON.stringify(gone.walls));
  assert.ok(!gone.walls.some((w) => w.name === "Deep — water"), "and the look with them");
  assert.deepEqual(errors, []);
  const video = page.video();
  await context.close();
  if (video) await rename(await video.path(), join(out, "swim.webm"));
  console.log(`Frames and film: ${out}`);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
