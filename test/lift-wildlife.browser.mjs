// npm run build && LIFT_OUTPUT=/dir PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/lift-wildlife.browser.mjs
// The deer and the moose seen from a chair on the ski lift (docs/WILDS.md, "Riding past the animals"):
// a real ride up from the base, the founder's own view never turned, traced every frame from a frame
// callback after the animals are stepped: the camera, every drawn instance of the deer and moose herds
// (its level of detail, where it is, whether it is inside the view) matched to the animal it draws, and
// each animal's state. The trace is summarised as what the founder would see go wrong: an animal that
// appears or vanishes inside the view (a pop), one that jumps further than it could move in a frame,
// frames where the animals are not stepped while the camera rides (a jerk), and level-of-detail swaps.
// LIFT_TRACE_ONLY=1 reports without asserting (for a before run against an older build, with
// WILDS_OFFICE_ROOT=<that checkout>). Isolated scratch office (temporary HOME and data, free port, no
// integrations), started through scripts/lib/scratch-office.ts; headless Chromium on ANGLE Metal, a
// recorded video of the ride; closed in finally.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, rename } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BOTTOM } from "../src/ui/world/regions/mountain/mountain.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

// LIFT_FROM_TRACE=<trace json> only summarises a trace already taken.
if (process.env.LIFT_FROM_TRACE) {
  const frames = JSON.parse(await (await import("node:fs/promises")).readFile(process.env.LIFT_FROM_TRACE, "utf8"));
  console.log(JSON.stringify({ deer: summarise(frames, "deer"), moose: summarise(frames, "moose") }, null, 2));
  process.exit(0);
}
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "lift-wildlife-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.LIFT_OUTPUT ?? join(home, "out");
const label = process.env.LIFT_LABEL ?? "after";
const traceOnly = !!process.env.LIFT_TRACE_ONLY;
await mkdir(out, { recursive: true });
const root = process.env.WILDS_OFFICE_ROOT ?? process.cwd();
const { child: office, stop } = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
  cwd: root,
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
office.stdout.on("data", (d) => { logs += d; });
office.stderr.on("data", (d) => { logs += d; });
const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });

const init = () => {
  localStorage.setItem("review-inbox.office-layout", "building");
  window.__roots = new Set();
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: (_, r) => window.__roots.add(r), onCommitFiberUnmount: () => {} };
  window.__store = () => {
    let api;
    const visit = (f) => { if (!f || api) return; const p = f.memoizedProps; if (p?.value?.getState && p.value.getState()?.scene) api = p.value; visit(f.child); visit(f.sibling); };
    for (const r of window.__roots) visit(r.current);
    return api;
  };
  // Every frame after the animals are stepped: the camera, each herd's drawn instances, the animals.
  window.__trace = { frames: [], on: false };
  window.__startTrace = () => {
    const api = window.__store(), state = api.getState();
    window.__trace.on = true;
    if (window.__traceRef) return;
    window.__traceRef = { current: (s) => {
      if (!window.__trace.on) return;
      const cam = s.camera, v = cam.position.clone(), p = cam.position.clone();
      const drawn = [];
      for (const [kind, names] of [["deer", ["Wilds — deer herd, lod 0", "Wilds — deer herd, lod 1"]], ["moose", ["Wilds — moose herd, lod 0", "Wilds — moose herd, lod 1"]]]) {
        names.forEach((name, lod) => {
          const m = s.scene.getObjectByName(name);
          if (!m || !m.visible) return;
          let shown = true;
          for (let o = m; o; o = o.parent) if (!o.visible) shown = false;
          if (!shown) return;
          m.updateWorldMatrix(true, false);
          const e = m.instanceMatrix.array, w = m.matrixWorld.elements, show = m.geometry.getAttribute("instanceShow")?.array;
          for (let i = 0; i < m.count; i++) {
            const lx = e[i * 16 + 12], ly = e[i * 16 + 13], lz = e[i * 16 + 14];
            const x = w[0] * lx + w[4] * ly + w[8] * lz + w[12], y = w[1] * lx + w[5] * ly + w[9] * lz + w[13], z = w[2] * lx + w[6] * ly + w[10] * lz + w[14];
            v.set(x, y + 0.8, z).project(cam);
            drawn.push({ kind, lod, x, y, z, show: show ? show[i] : 1, view: Math.abs(v.x) < 1 && Math.abs(v.y) < 1 && v.z < 1, d: Math.hypot(x - p.x, z - p.z) });
          }
        });
      }
      const w = window.__wilds, deer = w.read().animals.filter((a) => a.kind === "deer"), moose = w.moose?.().moose ?? [];
      const animals = [...deer, ...moose].map((a) => ({ id: a.id, kind: a.kind, x: a.x, z: a.z, yaw: a.yaw, fleeing: a.fleeing, clip: a.clip }));
      const ski = w.ski();
      window.__trace.frames.push({ t: performance.now(), cam: [p.x, p.y, p.z], riding: ski.riding, drawn, animals });
    } };
    state.internal.subscribe(window.__traceRef, 0, api);
  };
};

/** What the founder would see go wrong in a trace, per kind. */
function summarise(frames, kind) {
  const ride = frames.filter((f) => f.riding);
  // Match each drawn instance to the animal it draws (the nearest by plan position: the same values, written this frame).
  const ids = ride.map((f) => {
    const map = new Map();
    for (const dr of f.drawn.filter((x) => x.kind === kind)) {
      let best = null, bd = Infinity;
      for (const a of f.animals) if (a.kind === kind) { const d = Math.hypot(a.x - (dr.x - (kind === "moose" ? 0 : 0)), a.z - dr.z); if (d < bd) { bd = d; best = a; } }
      map.set(best && bd < 0.05 ? best.id : `?${dr.x.toFixed(1)},${dr.z.toFixed(1)}`, dr);
    }
    return map;
  });
  const pops = [], jumps = [], lods = [];
  let still = 0, steppedFrames = 0, longestStill = 0, run = 0, seenAny = 0;
  for (let i = 1; i < ride.length; i++) {
    const a = ids[i - 1], b = ids[i], dt = (ride[i].t - ride[i - 1].t) / 1000;
    if (b.size) seenAny++;
    // Drawn with more than a trace of it (an animal dissolving in or out is drawn with little of it).
    for (const [id, dr] of a) if (!b.has(id) && dr.view && dr.show > 0.1) pops.push({ t: ride[i].t, id, what: "vanished in view", d: Math.round(dr.d) });
    for (const [id, dr] of b) if (!a.has(id) && dr.view && dr.show > 0.1) pops.push({ t: ride[i].t, id, what: "appeared in view", d: Math.round(dr.d) });
    let moved = false, any = false;
    for (const [id, dr] of b) {
      const was = a.get(id);
      if (!was) continue;
      any = true;
      const step = Math.hypot(dr.x - was.x, dr.z - was.z);
      const ya = ride[i].animals.find((x) => x.id === id), yb = ride[i - 1].animals.find((x) => x.id === id);
      if (step > 1e-4 || (ya && yb && Math.abs(ya.yaw - yb.yaw) > 1e-4)) moved = true;
      if (step > Math.max(0.6, 8 * dt)) jumps.push({ t: ride[i].t, id, step: +step.toFixed(2), view: dr.view });
      if (Math.abs(dr.show - was.show) > Math.max(0.25, 2 * dt) && dr.view) pops.push({ t: ride[i].t, id, what: "jumped in visibility", from: was.show, to: dr.show });
      if (dr.lod !== was.lod) lods.push({ t: ride[i].t, id, from: was.lod, to: dr.lod, d: Math.round(dr.d), view: dr.view });
    }
    // Any animal of this kind that is moving (walking or running) should move every frame the camera rides.
    const walking = ride[i].animals.some((x) => x.kind === kind && (x.clip === "walk" || x.clip === "run") && b.has(x.id));
    if (any && walking) { steppedFrames++; if (!moved) { still++; run++; longestStill = Math.max(longestStill, run); } else run = 0; }
  }
  const t0 = ride[0]?.t ?? 0, rel = (e) => ({ ...e, t: Math.round((e.t - t0) / 100) / 10 });
  const fleeFlips = [];
  for (let i = 1; i < ride.length; i++) for (const a of ride[i].animals) if (a.kind === kind) {
    const was = ride[i - 1].animals.find((x) => x.id === a.id);
    if (was && was.fleeing !== a.fleeing) fleeFlips.push({ t: ride[i].t, id: a.id, fleeing: a.fleeing });
  }
  // A clip that lasts less than its fade-in (0.35 s) before the next: legs restarting, a stutter.
  const clipFlips = [], since = new Map();
  for (let i = 1; i < ride.length; i++) for (const a of ride[i].animals) if (a.kind === kind) {
    const was = ride[i - 1].animals.find((x) => x.id === a.id);
    if (!was || was.clip === a.clip) continue;
    const began = since.get(a.id);
    if (began !== undefined && ride[i].t - began < 350) clipFlips.push({ t: ride[i].t, id: a.id, from: was.clip, to: a.clip, lasted: Math.round(ride[i].t - began) });
    since.set(a.id, ride[i].t);
  }
  return {
    frames: ride.length, clipFlips: clipFlips.map(rel), framesWithAny: seenAny, ids: [...new Set(ids.flatMap((m) => [...m.keys()]))],
    popsInView: pops.map(rel), jumps: jumps.map(rel), lodSwaps: lods.map(rel),
    walkingFramesUnstepped: still, walkingFrames: steppedFrames, longestUnsteppedRun: longestStill, fleeFlips: fleeFlips.map(rel),
  };
}

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const errors = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, recordVideo: { dir: join(out, "video-tmp"), size: { width: 1280, height: 800 } } });
  let page;
  try {
    page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
    await page.addInitScript(init);
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    const pose = async (p, wait = 1500) => {
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
      await page.waitForFunction(() => window.__wilds.read().pending === 0, null, { timeout: 30000 });
      await delay(wait);
    };
    // At the base, as test/moose.browser.mjs boards: a chair clicked.
    await pose(look([BOTTOM.x + 26, BOTTOM.z - 24], [BOTTOM.x - 12, BOTTOM.z + 32], -0.02), 1500);
    await page.waitForFunction(() => window.__wilds.moose?.().herd && window.__wilds.read().herd, null, { timeout: 60000 });
    let rode = false;
    for (let attempt = 0; attempt < 5 && !rode; attempt++) {
      let chair = null;
      for (let i = 0; i < 100 && !chair; i++) { chair = await page.evaluate(() => window.__wilds.boardable()); if (!chair) await delay(200); }
      assert.ok(chair, "a chair to board at the base");
      await page.evaluate(() => window.__startTrace());
      await page.mouse.click(chair.x, chair.y);
      try { await page.waitForFunction(() => window.__wilds.ski().riding, null, { timeout: 1500 }); rode = true; } catch {}
    }
    assert.ok(rode, "rides the lift");
    const started = Date.now();
    while (await page.evaluate(() => window.__wilds.ski().riding) && Date.now() - started < 150000) await delay(500);
    await page.evaluate(() => { window.__trace.on = false; });
    const frames = await page.evaluate(() => window.__trace.frames);
    const mountain = await page.evaluate(() => window.__wilds.regions().find((r) => r.id === "mountain"));
    const video = page.video();
    await page.close(); page = null;
    await context.close();
    await rename(await video.path(), join(out, `lift-ride-${label}.webm`));
    await rm(join(out, "video-tmp"), { recursive: true, force: true });
    const summary = { date: new Date().toISOString(), label, browser: browser.version(), viewport: "1280x800 DPR 1", rideSeconds: Math.round((Date.now() - started) / 1000), mountainBudget: mountain?.budget, mountainCost: mountain?.cost, deer: summarise(frames, "deer"), moose: summarise(frames, "moose"), errors };
    await writeFile(join(out, `trace-${label}.json`), JSON.stringify(frames));
    await writeFile(join(out, `summary-${label}.json`), JSON.stringify(summary, null, 2));
    const brief = (s) => ({ frames: s.frames, framesWithAny: s.framesWithAny, ids: s.ids.length, pops: s.popsInView.length, jumps: s.jumps.length, lodSwaps: s.lodSwaps.length, unstepped: `${s.walkingFramesUnstepped}/${s.walkingFrames}`, longestUnstepped: s.longestUnsteppedRun, fleeFlips: s.fleeFlips.length, clipFlips: s.clipFlips.length });
    console.log(JSON.stringify({ deer: brief(summary.deer), moose: brief(summary.moose), mountainCost: summary.mountainCost, mountainBudget: summary.mountainBudget }));
    if (!traceOnly) {
      assert.deepEqual(errors, []);
      for (const kind of ["deer", "moose"]) {
        const s = summary[kind];
        assert.deepEqual(s.popsInView, [], `no ${kind} appears or vanishes in view on the ride`);
        assert.deepEqual(s.jumps, [], `no ${kind} jumps`);
        assert.deepEqual(s.clipFlips, [], `no ${kind} stutters between clips`);
        assert.ok(s.longestUnsteppedRun <= 1, `a walking ${kind} moves every frame while the chair rides (${s.longestUnsteppedRun} frames still)`);
      }
      assert.ok(summary.moose.framesWithAny > 0, "moose are drawn on the ride");
    }
    console.log(`Evidence: ${out}`);
  } finally {
    await page?.close().catch(() => {});
    await context.close().catch(() => {});
  }
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
