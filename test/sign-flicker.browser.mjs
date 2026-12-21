// Evidence that a team's corkboard sign (src/ui/world/CorkBoard.tsx) does not flicker while the camera moves.
// In a headless scratch office (free port, temp HOME, integrations off), one browser closed in a finally,
// two teams are made so the north bays show their boards. At each distance (31, 49 and 79 m) the view is
// moved in 0.02 m steps across the first board (a slow camera move), one screenshot a step, and the same
// pixels of its face are read in every frame. A smooth move makes each frame about the mean of the one
// before and the one after; a face that z-fights (the wall or frame winning the depth test pixel by
// pixel, as grey bands crossing the name) does not. Counts the pixels off that mean by a visible step.
// Run after `npm run build`:  PLAYWRIGHT_MODULE=<playwright/index.mjs> node test/sign-flicker.browser.mjs
// (SIGN_OUTPUT=<dir> for the evidence: an enlarged strip of the face's frames at each distance, signs.json,
// SIGN_Z=<avatar z,...> for other distances). Fails if the face is not stable.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-sign-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.SIGN_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "sign-output-")), "sign");
await mkdir(out, { recursive: true });
const root = process.cwd();
const { child: office, stop } = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
  cwd: root,
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
office.stdout.on("data", (d) => { logs += d; });
office.stderr.on("data", (d) => { logs += d; });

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
  // Where the first bay's board face is on the screen: its four corners, projected.
  window.__face = (centre, halfW) => {
    const { camera, size } = window.__store().getState();
    camera.updateMatrixWorld(true);
    const at = (dx, dy) => { const v = camera.position.clone().set(centre[0] + dx, centre[1] + dy, centre[2]).project(camera); return [(v.x + 1) / 2 * size.width, (1 - v.y) / 2 * size.height, v.z]; };
    return [at(-halfW, halfW / 2), at(halfW, halfW / 2), at(halfW, -halfW / 2), at(-halfW, -halfW / 2)];
  };
  window.__camera = () => { const c = window.__store().getState().camera.position; return { x: c.x, y: c.y, z: c.z }; };
};

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  for (const name of ["Alpha Team", "Beta Crew"]) {
    const made = await fetch(`${url}/api/world/teams`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, purpose: "A team with a sign", standing: true }) });
    assert.ok(made.ok, `made ${name}: ${made.status}`);
  }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(init);
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__store?.()?.getState().scene.getObjectByName("founder-bird"), null, { timeout: 30000 });
  const pose = async (p, wait = 120) => {
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
    await delay(wait);
  };
  // The first bay's board: centre of the north bay, its back wall 0.2 m in, 4.2 m up, face 0.041 proud of its middle.
  const BOARD = [0, 4.2, -15.06 - 4.5 + 0.2 + 0.041], WIDTH = 4.4;
  // The board's face in a screenshot, read back in the page: the pixels of `box` (the face's box in the first frame,
  // inset by 3%), so every frame is cut at the same place and a smooth move is a smooth change.
  const pixels = (png, box) => page.evaluate(async ([b64, [x, y, w, h]]) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext("2d");
    g.drawImage(bmp, 0, 0);
    return { w, h, data: Array.from(g.getImageData(x, y, w, h).data) };
  }, [png.toString("base64"), box]);
  // A strip of the frames' face crops, each enlarged, as one PNG.
  const strip = (frames, scale) => page.evaluate(async ([list, k]) => {
    const w = list[0].w * k, h = list[0].h * k;
    const c = new OffscreenCanvas(w * 4 + 15, h * Math.ceil(list.length / 4) + 5 * Math.ceil(list.length / 4)), g = c.getContext("2d");
    g.imageSmoothingEnabled = false;
    g.fillStyle = "#222"; g.fillRect(0, 0, c.width, c.height);
    for (const [n, f] of list.entries()) {
      const src = new OffscreenCanvas(f.w, f.h);
      src.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(f.data), f.w, f.h), 0, 0);
      g.drawImage(src, (n % 4) * (w + 5), Math.floor(n / 4) * (h + 5), w, h);
    }
    const blob = await c.convertToBlob({ type: "image/png" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = ""; for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  }, [frames, scale]);
  const shots = [];
  const zs = process.env.SIGN_Z ? process.env.SIGN_Z.split(",").map(Number) : [12, 30, 60];
  const STEPS = 8;
  for (const z of zs) {
    await pose({ x: -0.5, z, yaw: 0, pitch: -0.05 }, 2500);
    const frames = [];
    let box;
    for (let i = 0; i < STEPS; i++) {
      await pose({ x: -0.5 + i * 0.02, z, yaw: 0, pitch: -0.05 });
      const png = await page.screenshot();
      if (!box) {
        const f = await page.evaluate(([c, w]) => window.__face(c, w), [BOARD, WIDTH / 2]);
        const xs = f.map((p) => p[0]), ys = f.map((p) => p[1]);
        const x0 = Math.ceil(Math.min(...xs)), y0 = Math.ceil(Math.min(...ys)), w = Math.floor(Math.max(...xs)) - x0, h = Math.floor(Math.max(...ys)) - y0;
        box = [x0 + Math.round(w * 0.03), y0 + Math.round(h * 0.03), w - 2 * Math.round(w * 0.03), h - 2 * Math.round(h * 0.03)];
        await writeFile(join(out, `z${z}-first.png`), png);
      }
      frames.push(await pixels(png, box));
    }
    await writeFile(join(out, `z${z}-strip.png`), Buffer.from(await strip(frames, Math.max(2, Math.round(480 / frames[0].w))), "base64"));
    // A smooth move makes each frame about the mean of its neighbours; flicker does not. Count the pixels where a frame is
    // off the mean of the one before and the one after by more than a visible step (24/255 in any channel).
    const worst = frames.slice(1, -1).map((f, i) => {
      const a = frames[i].data, c = frames[i + 2].data, n = f.data.length / 4;
      let off = 0;
      for (let k = 0; k < n; k++) for (let ch = 0; ch < 3; ch++) if (Math.abs(f.data[k * 4 + ch] - (a[k * 4 + ch] + c[k * 4 + ch]) / 2) > 24) { off++; break; }
      return +(off / n).toFixed(4);
    });
    const distance = Math.hypot(BOARD[0] + 0.5, BOARD[1] - 2.775, BOARD[2] - z);
    shots.push({ z, distance: +distance.toFixed(1), size: `${frames[0].w}x${frames[0].h}`, offNeighbours: worst, worst: Math.max(...worst) });
    console.log(JSON.stringify(shots.at(-1)));
  }
  await writeFile(join(out, "signs.json"), JSON.stringify(shots, null, 2));
  // Before the fix: up to 10% of the face off its neighbours at 49 m and 16% at 79 m; after, none and 3%.
  for (const s of shots) assert.ok(s.worst < 0.06, `the sign flickers at ${s.distance} m: ${s.worst * 100}% of its face is off the frames either side of it`);
  assert.deepEqual(errors, []);
  console.log(`Evidence: ${out}`);
} finally {
  await browser?.close().catch(() => {});
  await stop();
}
