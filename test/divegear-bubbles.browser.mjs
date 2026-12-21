// Evidence that the dive gear's bubbles leave the regulator at the mouth (avatars/diveGear*.ts), in a headless scratch office.
// Only a free-port scratch office/temp HOME, started through the scratch launcher; always headless Chromium (ANGLE Metal), one
// browser, pages and browser closed in a finally. Run after `npm run build`:
//   PLAYWRIGHT_MODULE=… node test/divegear-bubbles.browser.mjs        (DIVEGEAR_OUTPUT=dir names where the evidence goes)
// For the eagle and then the butterfly, posed under the beach sea (?wildsMeasure `under`): close side, front and three-quarter frames
// of the mouth at the moment of a breath out (an extra camera in the animal's frame, rendered once and read back), the distance from
// each fresh bubble to the regulator's mouthpiece, then a short clip held still and one swimming fast (the bubbles left behind in the water).
// Then the founder's own chase camera (the real game camera, zoomed in on the animal), still and swimming: stills with the reef's own
// "eagle's bubbles" trail (Underwater.ts, born around the avatar's body) shown and hidden, and a clip of each with it hidden.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-bubbles-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.DIVEGEAR_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "divegear-bubbles-")), "evidence");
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

const SITE = { x: 8, z: -184 };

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
  window.__where = () => {
    const state = window.__store().getState();
    const bird = state.scene.getObjectByName("founder-bird"), g = state.scene.children.find((o) => o.name?.startsWith("founder-dive-gear-"));
    return { x: +bird.position.x.toFixed(1), y: +bird.position.y.toFixed(2), z: +bird.position.z.toFixed(1), worn: +(g?.userData.worn ?? 0).toFixed(2) };
  };
  window.__bubbles = () => {
    const state = window.__store()?.getState();
    const g = state?.scene.children.find((o) => o.name?.startsWith("founder-dive-gear-"));
    const mesh = g?.getObjectByName("founder-dive-bubbles");
    if (!mesh) return null;
    const bird = state.scene.getObjectByName("founder-bird");
    bird.updateWorldMatrix(true, false);
    const inverse = bird.matrixWorld.clone().invert(), s = bird.scale.x;
    const live = [];
    for (let i = 0; i < mesh.count; i++) {
      const e = mesh.instanceMatrix.array.subarray(i * 16, i * 16 + 16);
      if (e[0] < 0.0005) continue;
      const v = new bird.position.constructor(e[12], e[13], e[14]).applyMatrix4(inverse);
      live.push({ at: [v.x, v.y, v.z], r: e[0] / s });
    }
    return { visible: mesh.visible, live };
  };
  /**
   * An extra camera in the head's frame (the mask's: the model's rest coordinates, in the animal's units: -z ahead, +y up, +x its
   * right), rendered once and read back, so a turned or bowed head stays in the frame.
   */
  window.__look = (at, look, fov = 40) => {
    const state = window.__store().getState();
    const mask = state.scene.getObjectByName("founder-dive-gear-" + document.documentElement.dataset.animal).children.find((c) => /_mask$/.test(c.name));
    mask.updateWorldMatrix(true, false);
    const mw = mask.matrixWorld, V = mask.position.constructor;
    const cam = new state.camera.constructor(fov, state.size.width / state.size.height, 0.003, 200);
    cam.position.copy(new V(...at).applyMatrix4(mw));
    cam.up.set(0, 1, 0).transformDirection(mw);
    cam.lookAt(new V(...look).applyMatrix4(mw));
    cam.updateMatrixWorld();
    state.gl.render(state.scene, cam);
    return state.gl.domElement.toDataURL("image/jpeg", 0.9);
  };
  /** Resolves with views rendered the frame a breath out's first bubbles appear (two more alive than the frame before), and again `later` ms on. */
  window.__birth = (views, later) => new Promise((resolve, reject) => {
    const t0 = performance.now(), got = {};
    let prev = window.__bubbles().live.length;
    const shoot = (tag, set) => { for (const [name, [at, look]] of Object.entries(set)) got[`${tag}-${name}`] = window.__look(at, look, 40); };
    const tick = () => {
      const n = window.__bubbles().live.length;
      if (n - prev >= 2) {
        shoot("birth", views.birth);
        setTimeout(() => { shoot("rising", views.rising); resolve(got); }, later);
      } else if (performance.now() - t0 > 12000) reject(new Error("no breath out seen"));
      else { prev = n; requestAnimationFrame(tick); }
    };
    requestAnimationFrame(tick);
  });
};

const result = { date: new Date().toISOString(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", animals: {} };
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  result.browser = await browser.version();

  for (const animal of (process.env.DIVEGEAR_ANIMALS ?? "eagle,butterfly").split(",")) {
    const r = result.animals[animal] = { frames: [] };
    const errors = [];
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    try {
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
      await page.addInitScript(init);
      await page.addInitScript((a) => localStorage.setItem("review-inbox.avatar", a), animal);
      await page.goto(`${url}/?wildsMeasure=1#/world`);
      await page.waitForFunction(() => window.__wilds?.read().chunks === 81 && window.__store(), null, { timeout: 40000 });
      const pose = async (p, wait = 1800) => {
        await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
        await page.waitForFunction(() => window.__wilds.read().pending === 0, null, { timeout: 30000 });
        await delay(wait);
      };
      await pose({ x: SITE.x, z: SITE.z + 40, yaw: 0, pitch: -0.15 }, 2500);
      await page.waitForFunction(() => performance.getEntriesByType("resource").some((e) => /\/divegear[^/]*\.glb$/.test(e.name)), null, { timeout: 20000 });
      await pose({ x: SITE.x - 4, z: SITE.z + 14, yaw: 0.4, pitch: -0.12, under: -3.2 }, 2500);

      // The mouth, in the animal's frame (its units), and the three views of it.
      const mouth = animal === "eagle" ? [0.03, 0.14, -0.51] : [0, -0.04, -0.2];
      const d = animal === "eagle" ? 0.25 : 0.11;
      await page.evaluate((a) => { document.documentElement.dataset.animal = a; }, animal);
      // Close at the moment of birth (the first frame of a breath out) and 0.6 s later, rising: side, front and three-quarter.
      const set = (k, up) => ({
        side: [[mouth[0] + d * k, mouth[1] + d * 0.05 * k, mouth[2] - d * 0.05 * k], [mouth[0], mouth[1] + up, mouth[2]]],
        front: [[mouth[0] + d * 0.1 * k, mouth[1] + d * 0.1 * k, mouth[2] - d * k], [mouth[0], mouth[1] + up, mouth[2]]],
        "three-quarter": [[mouth[0] + d * 0.8 * k, mouth[1] + d * 0.25 * k, mouth[2] - d * 0.7 * k], [mouth[0], mouth[1] + up, mouth[2]]],
      });
      const shots = await page.evaluate(([v, l]) => window.__birth(v, l), [{ birth: set(1, d * 0.05), rising: set(1.7, d * 0.5) }, 600]);
      for (const [name, data] of Object.entries(shots)) await writeFile(join(out, `${animal}-${name}.jpg`), Buffer.from(data.split(",")[1], "base64"));
      const fresh = [];
      for (let i = 0; i < 40; i++) {
        const b = await page.evaluate(() => window.__bubbles());
        for (const p of b.live) fresh.push(p);
        await delay(40);
      }
      r.sampled = fresh.length;
      r.first = fresh.slice(0, 40).map((b) => ({ at: b.at.map((v) => +v.toFixed(3)), r: +b.r.toFixed(4) }));
      // Clips: held still, then swimming fast; the extra camera rides the animal at the mouth's side.
      const clip = async (name, frames, span, during) => {
        const dir = join(out, `${animal}-${name}-frames`);
        await mkdir(dir, { recursive: true });
        await during?.start();
        for (let i = 0; i < frames; i++) {
          const data = await page.evaluate(([a, t]) => window.__look(a, t, 40), [[mouth[0] + d * 1.5 * span, mouth[1] + d * 0.1 * span, mouth[2] - d * 0.2 + d * 0.5 * (span - 1)], [mouth[0], mouth[1] + d * 0.3 * span, mouth[2] + d * 0.5 * (span - 1)]]);
          await writeFile(join(dir, `f${String(i).padStart(3, "0")}.jpg`), Buffer.from(data.split(",")[1], "base64"));
          await delay(60);
        }
        await during?.stop();
        execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "12", "-i", join(dir, "f%03d.jpg"), "-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p", "-b:v", "2M", join(out, `${animal}-${name}.webm`)]);
        execFileSync("rm", ["-rf", dir]);
      };
      await pose({ x: SITE.x - 4, z: SITE.z + 14, yaw: 0.4, pitch: -0.12, under: -3.2 }, 2000);
      await clip("still", 90, 1);
      await pose({ x: SITE.x - 4, z: SITE.z + 14, yaw: 0.4, pitch: -0.12, under: -3.2 }, 1500);
      await clip("swimming", 90, 3, { start: () => page.keyboard.down("ArrowUp"), stop: () => page.keyboard.up("ArrowUp") });
      // The chase camera: the real game camera, zoomed in (the wheel), a breath out's burst; the reef's trail shown, then hidden.
      const trail = (visible) => page.evaluate((v) => { const t = window.__store().getState().scene.getObjectByName("Beach reef \u2014 eagle's bubbles"); if (t) t.visible = v; return !!t; }, visible);
      r.hasReefTrail = await trail(true);
      const shoot = async (name) => { await writeFile(join(out, `${animal}-chase-${name}.jpg`), await page.screenshot({ type: "jpeg", quality: 90 })); };
      const chaseClip = async (name, frames, hold) => {
        const dir = join(out, `${animal}-chase-${name}-frames`);
        await mkdir(dir, { recursive: true });
        if (hold) await page.keyboard.down("ArrowUp");
        for (let i = 0; i < frames; i++) {
          await writeFile(join(dir, `f${String(i).padStart(3, "0")}.jpg`), await page.screenshot({ type: "jpeg", quality: 85 }));
          if (hold && i % 10 === 0) (r.swimming ??= []).push(await page.evaluate(() => window.__where()));
          await delay(30);
        }
        if (hold) await page.keyboard.up("ArrowUp");
        execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "12", "-i", join(dir, "f%03d.jpg"), "-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p", "-b:v", "2M", join(out, `${animal}-chase-${name}.webm`)]);
        execFileSync("rm", ["-rf", dir]);
      };
      const atBreath = async (extra) => { await page.waitForFunction(() => window.__bubbles().live.length >= 6, null, { timeout: 12000 }); await delay(extra); };
      await pose({ x: SITE.x - 4, z: SITE.z + 14, yaw: 0.4, pitch: -0.3, under: -3.2 }, 1500);
      await page.mouse.move(640, 360);
      for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, -400); await delay(120); }
      await delay(1500);
      for (const shown of [true, false]) {
        await trail(shown);
        await atBreath(500);
        await shoot(`still-trail-${shown ? "on" : "off"}`);
      }
      await trail(false);
      await chaseClip("still", 60, false);
      await pose({ x: SITE.x - 4, z: SITE.z + 14, yaw: 0.4, pitch: -0.3, under: -3.2 }, 1500);
      await page.mouse.move(640, 360);
      for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, -400); await delay(120); }
      await page.keyboard.down("ArrowUp");
      await delay(1200);
      r.swimming = [await page.evaluate(() => window.__where())];
      await shoot("swimming-trail-off");
      r.swimming.push(await page.evaluate(() => window.__where()));
      await trail(true); await delay(300); await shoot("swimming-trail-on"); await trail(false);
      await page.keyboard.up("ArrowUp");
      await pose({ x: SITE.x - 4, z: SITE.z + 14, yaw: 0.4, pitch: -0.3, under: -3.2 }, 1500);
      await page.mouse.move(640, 360);
      for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, -400); await delay(120); }
      await chaseClip("swimming", 60, true);
      r.swimming.push(await page.evaluate(() => window.__where()));
      assert.deepEqual(errors, [], "no page errors");
    } finally {
      await page.close();
      await context.close();
    }
  }
  await writeFile(join(out, "bubbles.json"), JSON.stringify(result, null, 2));
  console.log(`divegear bubbles evidence: ${out}`);
} finally {
  await browser?.close();
  await stop();
}
