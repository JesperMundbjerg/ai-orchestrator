// Ski free (the founder, 2026-12-20: "whenever skiing on snow it should be able to go down … now
// its a weird feeling to be on snow and suddenly slow down in certain areas"; and "it should be
// possible to go all the way to the ski lift"): speed traces of a descent from the top station's
// pair, of three starts across the run's width (K where the eagle stands, holding its line across
// the run down to the finish, then towards the lift line's mouth) and of one in the off-piste
// (steered back over the snow by test/ski-pilot.fixture.ts); and a clip of the eagle stood pointed up
// the hill, then a key turning it and the legs skating it free. Every run goes on into the lift
// line, onto a chair and 6 s up with the skis on. Each run is a webm; speeds.json and speeds.png.
//
// One isolated scratch office (temporary HOME and data directory, a free port, the integrations
// off), one headless Chromium (ANGLE Metal). WILDS_OFFICE_ROOT=<built checkout> measures another
// build (the base, before): the steering reads only what both builds give (the eagle's world
// position, the skis' heading, the run's u, s and speed), and nothing is asserted there.
// WILDS_OUTPUT names the output directory (a kept temp dir otherwise); WILDS_ONLY=<name> runs one.
import assert from "node:assert/strict";
import { copyFile, mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { GAUGE, SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { LIMIT, dropAlong, leftAt, runPoint } from "../src/ui/world/regions/mountain/steer.ts";
import { BOTTOM, TOP } from "../src/ui/world/regions/mountain/mountain.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { pilot } from "./ski-pilot.fixture.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-skifree-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.WILDS_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "ski-free-")), "evidence");
await mkdir(out, { recursive: true });
const root = process.env.WILDS_OFFICE_ROOT ?? process.cwd();
const baseline = process.env.WILDS_OFFICE_ROOT !== undefined;
const { child: office, stop } = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
  cwd: root,
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0", INBOX_LAUNCHAGENT: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
office.stdout.on("data", (d) => { logs += d; });
office.stderr.on("data", (d) => { logs += d; });

const area = new SkiArea(planBuilding([], [], []).bounds);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const unload = area.gripAt(area.line, placement()), dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
const topPose = { x: unload.x - dx * 3.2, z: unload.z - dz * 3.2, yaw: Math.atan2(dx, -dz), pitch: -0.12, lift: 0 };
/** A view standing `back` metres behind (u, s) on the run, looking down it, the eagle drawn ahead. */
const view = (u, s, back = 3.2) => { const q = runPoint(area, u, s), x = q.x - Math.sin(q.yaw) * back, z = q.z - Math.cos(q.yaw) * back; return { x, z, yaw: Math.atan2(Math.sin(q.yaw), -Math.cos(q.yaw)), pitch: -0.2, lift: 0.1 }; };
// The middle of the lift line's mouth, and the heading up the line.
const g = area.gripAt(0, placement()), gx = Math.sin(g.yaw), gz = Math.cos(g.yaw);
const mouth = { x: g.x - gz * GAUGE + gx * -13 + gz * (GAUGE + 2), z: g.z + gx * GAUGE + gz * -13 - gx * (GAUGE + 2) };
/** Where to head: down the run along its line `lane` metres across (kept inside the sides) until the finish, then the lift line's mouth, then up the line. */
function want(p, run, lane) {
  const d = Math.hypot(mouth.x - p.x, mouth.z - p.z);
  if (d < 5) return g.yaw;
  if (run.u > 255 || d < 30) return Math.atan2(mouth.x - p.x, mouth.z - p.z);
  const u = run.u + 10, s = Math.max(leftAt(u) + 2, Math.min(LIMIT - 2, lane)), q = runPoint(area, u, s);
  return Math.atan2(q.x - p.x, q.z - p.z);
}
/** The key that turns the skis towards `w` (A turns them left, the heading up; as test/ski-free.test.ts). */
const keyFor = (run, w) => { const off = wrap(w - (run.yaw - (run.turn ?? 0) * 0.5)); return Math.abs(off) < 0.06 ? null : off > 0 ? "a" : "d"; };

const RUNS = [
  { name: "top", lane: 0 },
  { name: "anywhere-left-high", on: { u: 60, s: -14 }, lane: -14 },
  { name: "anywhere-right-mid", on: { u: 150, s: 14 }, lane: 14 },
  { name: "anywhere-left-low", on: { u: 225, s: -13 }, lane: -13 },
  // Off the groomed run, in the off-piste among its trees and rocks: the careful pilot
  // (test/ski-pilot.fixture.ts) brings it back over the snow to the run, then to the lift.
  { name: "anywhere-offpiste", on: { u: 110, s: 40 }, lane: 8, pilot: true },
  // K where it gave no skis until 2026-12-21 (founder: "whenever skiing on snow"): the open snow
  // well left of the groomed run, and the run-out flat (it stands GRACE seconds, then skates to the lift).
  { name: "k-open-snow", on: { u: 120, s: -40 }, lane: -12, pilot: true },
  { name: "k-run-out", on: { u: 282, s: 0 }, lane: 0 },
  // Turned up the run with a key and let go, the eagle stands (hands off, pointed up a slope
  // steeper than the legs climb on their own: on the flat they skate it on by themselves now);
  // then the key that turns it round, and it skates free down to the lift.
  { name: "stuck-then-free", on: { u: 200, s: 4 }, lane: 4, standFirst: true },
];

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const errors = [], failed = [];
  const result = { date: new Date().toISOString(), build: baseline ? root : "this worktree", browser: await browser.version(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", runs: {} };
  for (const spec of RUNS.filter((r) => !process.env.WILDS_ONLY || r.name === process.env.WILDS_ONLY)) {
    const dir = join(out, spec.name);
    await mkdir(dir, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir, size: { width: 1280, height: 720 } } });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url()); });
    const samples = [], log = { name: spec.name, on: spec.on ?? "the top station's pair", lane: spec.lane };
    let held = null;
    try {
      await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
      await page.goto(`${url}/?wildsMeasure=1#/world`);
      await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
      if (spec.on) {
        await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), view(spec.on.u, spec.on.s));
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
      await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 5000 });
      // Where K put them, and how far that was from below the eagle.
      if (spec.on) log.k = await page.evaluate(() => { const f = window.__wilds.ski().descent?.from; return f ? { u: +f.u.toFixed(1), s: +f.s.toFixed(1), moved: +f.moved.toFixed(2) } : null; });
      const clicked = Date.now();
      let stood = spec.standFirst ? null : 0, nextShot = 0, check = { t: 0, x: 0, z: 0 }, holding = 0, hold = "d";
      for (;;) {
        const t = (Date.now() - clicked) / 1000;
        const s = await page.evaluate(() => { const k = window.__wilds.ski(); return { skiing: k.skiing, line: k.line, riding: k.riding, ridingSkis: k.ridingSkis, run: k.run, worn: { x: k.worn.x, z: k.worn.z, push: k.worn.push, dig: k.worn.dig ?? 0 } }; });
        // Into the lift line (hands off: it skates up the line itself), onto its chair, and up.
        if (s.line || s.riding) {
          if (held) { await page.keyboard.up(held); held = null; }
          log.joined ??= +t.toFixed(1);
          if (s.riding) log.rode ??= { t: +t.toFixed(1), skis: s.ridingSkis };
          if (t >= nextShot) { await page.screenshot({ path: join(dir, `frame-${String(Math.round(t * 10)).padStart(4, "0")}.png`) }); nextShot = t + 1.5; }
          if (log.rode && t - log.rode.t > 6) { log.ended = "rode up"; log.seconds = +t.toFixed(1); break; }
          if (t - log.joined > 40) { log.ended = "in the line, no chair"; log.seconds = +t.toFixed(1); break; }
          await delay(100);
          continue;
        }
        if (!s.skiing || (s.run && s.run.done)) { log.ended = "stopped (descent done)"; log.seconds = +t.toFixed(1); break; }
        const r = s.run;
        if (!r) { await delay(30); continue; }
        const steering = stood !== null && t - stood >= (spec.standFirst ? 2.5 : 0);
        const up = runPoint(area, r.u, r.s).yaw + Math.PI;
        // Gone nowhere for 1.5 s while steering (wedged, say), one key held for 2 s, as a person would.
        if (t - check.t >= 1.5) { if (steering && Math.hypot(s.worn.x - check.x, s.worn.z - check.z) < 1 && !(r.fallen > 0)) { holding = t + 2; hold = hold === "a" ? "d" : "a"; } check = { t, x: s.worn.x, z: s.worn.z }; }
        const steer = spec.pilot && !(r.u > 255 && Math.abs(r.s) < LIMIT) ? ({ [-1]: "a", 1: "d" })[pilot(area, r)] ?? null : keyFor(r, want(s.worn, r, spec.lane));
        const key = steering ? (t < holding ? hold : steer) : stood === null && t > 0.5 ? keyFor(r, up) : null;
        if (stood === null && t > 1 && key === null && r.v < 0.05) stood = t;
        if (key !== held) { if (held) await page.keyboard.up(held); if (key) await page.keyboard.down(key); held = key; }
        samples.push({ t: +t.toFixed(2), key, steering, u: +r.u.toFixed(1), s: +r.s.toFixed(1), v: +r.v.toFixed(2), push: +(r.push ?? 0).toFixed(2), dig: +(r.dig ?? 0).toFixed(2), touch: r.touch, rim: r.rim ?? false, fallen: +(r.fallen ?? 0).toFixed(2), brake: r.brake ?? 0, skid: +(r.skid ?? 0).toFixed(3), mouth: +Math.hypot(mouth.x - s.worn.x, mouth.z - s.worn.z).toFixed(1), drop: +dropAlong(area, s.worn.x, s.worn.z, r.yaw + (r.skid ?? 0)).toFixed(3) });
        if (t >= nextShot) { await page.screenshot({ path: join(dir, `frame-${String(Math.round(t * 10)).padStart(4, "0")}.png`) }); nextShot = t + (spec.standFirst ? 1 : 5); }
        if (t > (spec.standFirst ? 60 : 150)) { log.ended = `timed out at u ${r.u.toFixed(1)} s ${r.s.toFixed(1)}, ${r.v.toFixed(2)} m/s`; log.seconds = +t.toFixed(1); break; }
        await delay(50);
      }
      log.stoodAt = stood;
    } finally {
      if (held) await page.keyboard.up(held).catch(() => {});
      await page.close();
      log.video = await page.video()?.path();
      await context.close();
    }
    // Slowdowns nobody asked for: once going (3 s on, or 3 s after the key for the stuck clip),
    // under 1.5 m/s where the snow falls along the way it goes (by more than 0.02), away from the
    // lift line's mouth, with no obstacle, crash or snow's edge to explain it. (Turned up the hill or
    // climbing back to the run, slowing is the hill's doing, as test/ski-free.test.ts counts it.)
    const from = (spec.standFirst ? (log.stoodAt ?? 0) + 2.5 : 0) + 3;
    const slow = samples.filter((x) => x.t > from && x.v < 1.5 && x.drop > 0.02 && x.mouth > 8 && x.touch < 0 && x.fallen <= 0 && !x.rim);
    Object.assign(log, { samples: samples.length, topSpeed: Math.max(...samples.map((x) => x.v)), slowSamples: slow.length, slowAt: slow.slice(0, 8).map((x) => `${x.t} s u ${x.u} s ${x.s}: ${x.v} m/s${x.brake ? ` (brake ${x.brake.toFixed?.(2) ?? x.brake})` : ""}`) });
    if (log.video) { const named = join(out, `${spec.name}.webm`); await copyFile(log.video, named); log.video = named; }
    await writeFile(join(dir, "samples.json"), JSON.stringify(samples));
    result.runs[spec.name] = { ...log, trace: samples.map((x) => [x.t, x.v]) };
    console.log(JSON.stringify(log));
  }
  result.errors = errors; result.failed = failed;
  await writeFile(join(out, "speeds.json"), JSON.stringify(result, null, 1));
  // The traces drawn: speed against time for each run.
  const W = 1200, Hh = 150, PAD = 40, names = Object.keys(result.runs);
  const rows = names.map((n, i) => {
    const run = result.runs[n], y0 = i * (Hh + 30) + 50, end = Math.max(30, ...run.trace.map((p) => p[0]));
    const pts = run.trace.map(([t, v]) => `${(PAD + (t / end) * (W - 2 * PAD)).toFixed(1)},${(y0 + Hh - Math.min(v, 20) / 20 * Hh).toFixed(1)}`).join(" ");
    const grid = [0, 5, 10, 15, 20].map((v) => `<line x1="${PAD}" x2="${W - PAD}" y1="${y0 + Hh - v / 20 * Hh}" y2="${y0 + Hh - v / 20 * Hh}" stroke="#ddd"/><text x="4" y="${y0 + Hh - v / 20 * Hh + 4}" font-size="10">${v}</text>`).join("");
    return `${grid}<text x="${PAD}" y="${y0 - 8}" font-size="13" font-family="sans-serif">${n} — ${run.ended} after ${run.seconds} s (${end.toFixed(0)} s wide; m/s up the side), ${run.slowSamples} slow samples</text><polyline fill="none" stroke="#1f5fbf" stroke-width="1.5" points="${pts}"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${names.length * (Hh + 30) + 40}" style="background:#fff"><text x="${W / 2}" y="16" font-size="14" text-anchor="middle" font-family="sans-serif">${baseline ? "before" : "after"}: speed (m/s) through each descent</text>${rows}</svg>`;
  const plot = await browser.newPage({ viewport: { width: W, height: names.length * (Hh + 30) + 40 } });
  try { await plot.setContent(`<body style="margin:0">${svg}</body>`); await plot.screenshot({ path: join(out, "speeds.png") }); } finally { await plot.close(); }
  console.log(JSON.stringify({ out, errors: errors.length, failed: failed.length }));
  if (!baseline) {
    assert.deepEqual(errors, [], "no page errors");
    for (const n of names) {
      const run = result.runs[n];
      assert.equal(run.ended, "rode up", `${n} goes all the way into the lift line and up on a chair (${run.ended})`);
      assert.equal(run.rode?.skis, true, `${n}: riding up with the skis on`);
      assert.deepEqual(run.slowAt, [], `${n}: no unexpected slowdowns`);
      if (n.startsWith("k-")) assert.ok(run.k && run.k.moved < 1, `${n}: K put the skis on right there (${JSON.stringify(run.k)})`);
    }
  }
} finally {
  await browser?.close();
  await stop();
}
