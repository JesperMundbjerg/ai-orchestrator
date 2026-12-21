// Evidence for zoom as a dolly (src/ui/world/zoom.ts): zooming changes only the camera's distance to the
// founder's animal, never where the animal is. In a headless scratch office (free port, temp HOME,
// integrations off), one browser, closed in a finally. Run after `npm run build`:
//   PLAYWRIGHT_MODULE=<playwright> node test/zoom.browser.mjs     (ZOOM_OUTPUT=dir for the evidence)
// For the eagle standing in the hall it zooms in with + to a close-up, back out with −, out with the
// wheel to the far end and drags down for the overview from above, screenshotting each and asserting
// the animal's world position and heading never moved while the camera's distance to it scaled. The
// butterfly gets the same position check. Then it records a webm zooming in and out with the wheel.
// Writes zoom.json beside the screenshots.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-zoom-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.ZOOM_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "zoom-output-")), "zoom");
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

// The R3F store (as test/orbit.browser.mjs finds it) and the founder's animal: where it is, which way it
// faces, and the camera's distance to it.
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
  window.__founder = () => {
    const state = window.__store()?.getState();
    const g = state?.scene.getObjectByName("founder-bird");
    if (!g) return null;
    const names = new Set();
    g.traverse((o) => names.add(o.name));
    g.updateMatrixWorld(true);
    const e = g.matrixWorld.elements, p = { x: e[12], y: e[13], z: e[14] };
    const fx = -e[8], fz = -e[10], heading = Math.atan2(fx, -fz);
    const c = state.camera.position;
    return { butterfly: names.has("ButterflyRig"), eagle: [...names].some((n) => n.startsWith("primary_R")), ...p, heading, scale: g.scale.x, fov: state.camera.fov, camera: { x: c.x, y: c.y, z: c.z }, cameraBack: Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z) };
  };
};

const moved = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const result = { date: new Date().toISOString(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", steps: [] };
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  result.browser = await browser.version();
  const errors = [];
  const open = async (video) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, ...(video ? { recordVideo: { dir: join(out, "video-tmp"), size: { width: 1280, height: 720 } } } : {}) });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
    await page.addInitScript(init);
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__founder()?.eagle, null, { timeout: 30000 });
    return { context, page };
  };
  const helpers = (page) => {
    const pose = async (p, wait = 1800) => {
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
      await delay(wait);
    };
    const founder = () => page.evaluate(() => window.__founder());
    const key = async (k, n) => { for (let i = 0; i < n; i++) { await page.keyboard.press(k); await delay(60); } };
    const wheel = async (dy, n) => { await page.mouse.move(640, 360); for (let i = 0; i < n; i++) { await page.mouse.wheel(0, dy); await delay(60); } };
    const drag = async (dx, dy) => { await page.mouse.move(640, 300); await page.mouse.down(); for (let i = 1; i <= 12; i++) await page.mouse.move(640 + dx * i / 12, 300 + dy * i / 12); await page.mouse.up(); };
    return { pose, founder, key, wheel, drag };
  };

  // The eagle standing in the hall, looking down its length.
  const HALL = { x: 0, z: 8, yaw: 0, pitch: -0.12 };
  {
    const { context, page } = await open(false);
    const { pose, founder, key, wheel, drag } = helpers(page);
    try {
      await pose(HALL, 2500);
      const start = await founder();
      const step = async (name, act) => {
        await act();
        await delay(900);
        const f = await founder();
        const path = join(out, `${name}.png`);
        await page.screenshot({ path });
        const s = { name, path, avatarMoved: +moved(f, start).toFixed(6), headingTurned: +Math.abs(f.heading - start.heading).toFixed(6), cameraBack: +f.cameraBack.toFixed(3), ratio: +(f.cameraBack / start.cameraBack).toFixed(3), cameraY: +f.camera.y.toFixed(2), fov: +f.fov.toFixed(2), scale: +f.scale.toFixed(4), avatar: { x: f.x, y: f.y, z: f.z } };
        result.steps.push(s);
        assert.ok(s.avatarMoved < 1e-4, `${name}: zooming moved the eagle by ${s.avatarMoved} m`);
        assert.ok(s.headingTurned < 1e-4, `${name}: zooming turned the eagle`);
        assert.ok(Math.abs(f.fov - 62) < 0.05, `${name}: the lens kept its field of view (${f.fov})`);
        assert.ok(Math.abs(f.scale - start.scale) < 1e-4, `${name}: the eagle kept its size`);
        return s;
      };
      const usual = await step("1-default", async () => {});
      const close = await step("2-close", () => key("Equal", 6));
      assert.ok(close.ratio > 0.3 && close.ratio < 0.37, `close-up at about a third of the distance (${close.ratio})`);
      const back = await step("3-default-again", () => key("Minus", 6));
      assert.ok(Math.abs(back.ratio - 1) < 0.01, `back to the usual distance (${back.ratio})`);
      const far = await step("4-far", () => wheel(100, 20));
      assert.ok(far.cameraBack > 45, `far out (${far.cameraBack} m)`);
      const above = await step("5-overview-from-above", () => drag(0, 420));
      assert.ok(above.cameraY - above.avatar.y > 30, `dragged down, the camera looks on the building from well above (${above.cameraY - above.avatar.y} m up)`);
      // And all the way back in with the wheel, the eagle still where it was.
      await step("6-wheel-back-in", () => wheel(-100, 40));
      result.usualBack = usual.cameraBack;
      result.helpText = await page.getByRole("button", { name: "Controls" }).click().then(() => page.getByRole("dialog", { name: "Office controls" }).innerText());
      assert.match(result.helpText, /bring the camera nearer or further \(your eagle stays put/);
      await page.keyboard.press("Escape");

      // The butterfly: the same rule.
      await page.getByRole("button", { name: /Avatar/ }).click();
      await page.getByRole("menuitemradio", { name: "Peacock butterfly" }).click();
      await page.waitForFunction(() => window.__founder()?.butterfly, null, { timeout: 15000 });
      await pose(HALL, 2500);
      const b0 = await founder();
      await key("Equal", 6); await delay(900);
      const b1 = await founder();
      await page.screenshot({ path: join(out, "7-butterfly-close.png") });
      await wheel(100, 20); await delay(900);
      const b2 = await founder();
      await page.screenshot({ path: join(out, "8-butterfly-far.png") });
      result.butterfly = { movedClose: moved(b1, b0), movedFar: moved(b2, b0), backUsual: b0.cameraBack, backClose: b1.cameraBack, backFar: b2.cameraBack };
      assert.ok(result.butterfly.movedClose < 1e-4 && result.butterfly.movedFar < 1e-4, "zooming never moves the butterfly");
      assert.ok(b1.cameraBack < b0.cameraBack * 0.4 && b2.cameraBack > b0.cameraBack * 5, "the camera's distance to it changed");
      await page.evaluate(() => localStorage.removeItem("review-inbox.avatar"));
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
    }
  }

  // A webm: zooming in and out with the wheel, then out to the overview and back.
  {
    const { context, page } = await open(true);
    const { pose, founder, wheel, drag } = helpers(page);
    const video = page.video();
    try {
      await pose(HALL, 2000);
      const f0 = await founder();
      await wheel(-100, 8); await delay(500);
      await wheel(100, 8); await delay(500);
      await wheel(100, 18); await delay(600);
      await drag(0, 420); await delay(800);
      await wheel(-100, 18); await delay(800);
      const f1 = await founder();
      result.video = { avatarMoved: moved(f1, f0) };
      assert.ok(result.video.avatarMoved < 1e-4, "the eagle stayed put through the video");
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
      if (video) await rename(await video.path(), join(out, "zoom-in-and-out.webm")).catch(() => {});
      await rm(join(out, "video-tmp"), { recursive: true, force: true }).catch(() => {});
    }
  }
  assert.deepEqual(errors, [], "no page errors");
  await writeFile(join(out, "zoom.json"), JSON.stringify(result, null, 2));
  console.log(`Zoom browser check passed. Evidence: ${out}`);
} finally {
  await browser?.close().catch(() => {});
  await stop();
}
