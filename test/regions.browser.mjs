// The region registry in the built UI: frames of the world at fixed camera spots, to compare a
// build before a change with one after it ("no visible change"), and each region's drawing against
// its declared budget (window.__wilds.regions(), counted from its scene root). Build first.
//
//   REGIONS_OUTPUT=<dir> [WILDS_OFFICE_ROOT=<built checkout>] node test/regions.browser.mjs
//   REGIONS_COMPARE=<before dir>,<after dir> REGIONS_OUTPUT=<dir> node test/regions.browser.mjs
//
// Frames start only a free-port scratch office with a temporary HOME and data directory, herdr
// disabled and the three integration opt-ins at 0, through scripts/lib/scratch-office.ts, and
// headless Chromium with ANGLE Metal; both close in finally. The page runs on Playwright's fake
// clock, paused once the office is open and stepped the same way at every spot in every run, so
// the skiers, chairs and animals are where they were in the other run. The compare mode needs no
// office: it diffs each pair of frames in the browser and writes a diff image per spot.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.REGIONS_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "regions-output-")), "regions");
await mkdir(out, { recursive: true });
const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
const lawn = planBuilding([], [], []).bounds.maxZ;
/** The camera spots: the mountain from the door, the base, the lift line, the top, wide and far views, the meadow away from it, and the beach behind the office: both courts from their east end (its Areas view), a net close up, the loungers along the waterline, the water out over the reef, the dolphins' water, the beach seen from behind the office, and the breathing turtle seen from the waterline. */
const SPOTS = {
  "door-mountain": look([0, lawn + 6], [-138, 200], 0.1),
  "door-lifted": look([0, lawn + 9], [-250, 480], 0.05, 0.3),
  "door-away": look([0, lawn + 9], [200, 80], -0.08),
  "lift-base": look([-112, 176], [-150, 232], -0.02),
  "lift-line": look([-168, 300], [-226, 410], 0.18),
  "top-station": look([-252, 446], [-240, 462], 0.05),
  "ski-area-wide": look([-70, 300], [-170, 340], -0.12, 0.25),
  "massif-far": look([260, 640], [-300, 560], 0.02, 0.4),
  "meadow-lake": look([40, 420], [40, 560], -0.12),
  "beach-courts": look([28, -108], [-4, -108], -0.16, 0.35),
  "beach-net": look([-9, -124], [0, -115], -0.12),
  "beach-shore": look([40, -142], [2, -128], -0.1),
  "beach-sea": look([0, -126], [2, -200], -0.2, 0.3),
  "beach-dolphins": look([10, -196], [-4, -228], -0.22, 0.15),
  "beach-behind-office": look([0, -40], [0, -118], -0.2, 0.5),
  // The 16th, so it is 16 spots of SETTLE into the paused clock (792 s): the turtle is breathing at the surface there.
  "beach-turtles": look([3.7, -133], [6.7, -155.3], -0.12),
  // After the turtles, so their moment stays theirs.
  "fishing-lake": look([-28.6, 76.2], [-15, 81], -0.1, 0.3),
};
/** Fake milliseconds stepped at each spot, in steps of STEP, before its frame. */
const SETTLE = 12000, STEP = 100;

if (process.env.REGIONS_COMPARE) await compare(...process.env.REGIONS_COMPARE.split(","));
else await frames();

async function frames() {
  const home = await mkdtemp(join(tmpdir(), "inbox-regions-"));
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const port = socket.address().port;
  await new Promise((r) => socket.close(r));
  assert.notEqual(port, 4870);
  const url = `http://localhost:${port}`;
  const root = process.env.WILDS_OFFICE_ROOT ?? process.cwd();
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
    assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
    browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors = [], failed = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url()); });
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    const start = new Date("2026-06-01T12:00:00Z").getTime();
    await page.clock.install({ time: start });
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
    // From here on the clock moves only when stepped: the same fake times at every spot in every run.
    await page.clock.pauseAt(start + 10 * 60_000);
    const spots = {};
    for (const [name, pose] of Object.entries(SPOTS)) {
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), pose);
      for (let t = 0; t < SETTLE; t += STEP) { await page.clock.runFor(STEP); await delay(25); }
      const state = await page.evaluate(() => ({ pending: window.__wilds.read().pending, chunks: window.__wilds.read().chunks, position: window.__wilds.read().position, calls: window.__wilds.read().calls, triangles: window.__wilds.read().triangles, massif: window.__wilds.ski?.().massif ?? null }));
      assert.equal(state.pending, 0, `${name}: the land is drawn`);
      await page.screenshot({ path: join(out, `${name}.png`) });
      spots[name] = { pose, ...state };
      console.log(name, JSON.stringify(spots[name]));
    }
    // Each region's drawing, everything of it built by now, against what it declares.
    const regions = await page.evaluate(() => window.__wilds.regions?.() ?? null);
    if (regions) for (const r of regions) {
      if (!r.scene) continue;
      assert.ok(r.found, `${r.id}: its scene root ${r.scene} is drawn`);
      for (const k of ["calls", "triangles", "instances"]) assert.ok(r.cost[k] <= r.budget[k], `${r.id}: ${k} ${r.cost[k]} over its budget of ${r.budget[k]}`);
    }
    assert.ok(failed.every((u) => new URL(u).pathname === "/api/machine"), failed.join(", "));
    assert.deepEqual(errors.filter((e) => !(failed.length && e.includes("404"))), []);
    const result = { date: new Date().toISOString(), browser: await browser.version(), root, viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", clock: `fake, paused 10 min after install; ${SETTLE} ms stepped at each spot`, spots, regions };
    await writeFile(join(out, "frames.json"), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ regions }, null, 2));
    console.log(`Frames: ${out}`);
  } finally {
    await browser?.close();
    await stop();
    await rm(home, { recursive: true, force: true });
  }
}

async function compare(beforeDir, afterDir) {
  const names = (await readdir(beforeDir)).filter((f) => f.endsWith(".png")).sort();
  assert.ok(names.length, `no frames in ${beforeDir}`);
  const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const results = {};
  try {
    const page = await browser.newPage();
    for (const name of names) {
      const [a, b] = await Promise.all([readFile(join(beforeDir, name)), readFile(join(afterDir, name))]);
      const diff = await page.evaluate(async ({ a, b }) => {
        const load = (src) => new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = src; });
        const pixels = (img) => { const c = new OffscreenCanvas(img.width, img.height).getContext("2d"); c.drawImage(img, 0, 0); return c.getImageData(0, 0, img.width, img.height).data; };
        const [ia, ib] = await Promise.all([load(a), load(b)]);
        const w = ia.width, h = ia.height, pa = pixels(ia), pb = pixels(ib);
        const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext("2d"), img = ctx.createImageData(w, h);
        let differ = 0, most = 0, minX = w, minY = h, maxX = -1, maxY = -1;
        for (let p = 0; p < w * h; p++) {
          const k = p * 4, d = Math.abs(pa[k] - pb[k]) + Math.abs(pa[k + 1] - pb[k + 1]) + Math.abs(pa[k + 2] - pb[k + 2]);
          most = Math.max(most, d);
          // Changed pixels red; the rest the before frame, faded.
          if (d > 0) { differ++; const x = p % w, y = (p - x) / w; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); img.data.set([255, 0, 0, 255], k); }
          else img.data.set([pa[k] * 0.35 + 160, pa[k + 1] * 0.35 + 160, pa[k + 2] * 0.35 + 160, 255], k);
        }
        ctx.putImageData(img, 0, 0);
        const blob = await canvas.convertToBlob({ type: "image/png" });
        const png = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(",")[1]); r.readAsDataURL(blob); });
        return { size: ia.width === ib.width && ia.height === ib.height ? `${w}x${h}` : "differs", differ, fraction: differ / (w * h), most, box: maxX < 0 ? null : { minX, minY, maxX, maxY }, png };
      }, { a: `data:image/png;base64,${a.toString("base64")}`, b: `data:image/png;base64,${b.toString("base64")}` });
      await writeFile(join(out, `diff-${name}`), Buffer.from(diff.png, "base64"));
      delete diff.png;
      results[name] = diff;
      console.log(name, JSON.stringify(diff));
    }
  } finally {
    await browser.close();
  }
  await writeFile(join(out, "compare.json"), JSON.stringify({ before: beforeDir, after: afterDir, results }, null, 2));
}
