// Evidence for the avatar choice (the Avatar menu, the peacock butterfly), in a headless scratch office.
// Only a free-port scratch office/temp HOME, started through the scratch launcher; always headless
// Chromium (ANGLE Metal), one browser, pages and browser closed in a finally. Run after `npm run build`:
//   node test/avatar.browser.mjs            (AVATAR_OUTPUT=dir names where the screenshots go)
// It checks: the eagle is the default and butterfly.glb is not fetched until the butterfly is picked;
// the Avatar menu (menuitemradio, checked) switches in place, no reload, the view where it was; the
// butterfly flying in the forest, fluttering low over the ground, basking still, on the chair, on the
// skis, at night; the choice is remembered across a reload; the eagle comes back after switching; on a
// beach seat the eagle puts its sunglasses on, switching to the butterfly gives them back to the seat;
// the butterfly sits there, flutters over to the pair, carries it back and wears its own small pair,
// and on standing up the seat's pair drops back exactly where it lay (close-ups, and video marks).
// A short webm of the butterfly flying. Writes avatar.json beside the screenshots.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBuilding } from "../src/ui/world/building.ts";
import { SkiArea } from "../src/ui/world/regions/mountain/ski.ts";
import { runPoint } from "../src/ui/world/regions/mountain/steer.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { DROP, GLASSES_ON, LIFTED, TAKEN } from "../src/ui/world/regions/beach/bench.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-avatar-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.AVATAR_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "avatar-output-")), "avatar");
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

// The R3F store (as test/moose.browser.mjs finds it), a night (the scene's own sky and lights dimmed), and what is drawn as the founder.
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
    const p = g.getWorldPosition(g.position.clone());
    return { butterfly: names.has("ButterflyRig"), eagle: [...names].some((n) => n.startsWith("primary_R")), x: p.x, y: p.y, z: p.z, scale: g.scale.x, calls: state.gl.info.render.calls };
  };
  window.__night = (on) => {
    const state = window.__store().getState(), scene = state.scene;
    window.__day ??= { background: scene.background?.clone(), fog: scene.fog?.color.clone(), lights: [] };
    const day = window.__day;
    scene.traverse((o) => {
      if (!o.isLight) return;
      let saved = day.lights.find((l) => l.light === o);
      if (!saved) day.lights.push(saved = { light: o, intensity: o.intensity, color: o.color.clone(), ground: o.groundColor?.clone() });
      if (!on) { o.intensity = saved.intensity; o.color.copy(saved.color); if (saved.ground) o.groundColor.copy(saved.ground); return; }
      if (o.isHemisphereLight) { o.intensity = 0.32; o.color.set("#7f93bd"); o.groundColor.set("#22293a"); }
      else { o.intensity = 0.5; o.color.set("#b4c3ff"); }
    });
    if (on) { scene.background?.set("#0e1524"); scene.fog?.color.set("#0e1524"); }
    else { if (day.background) scene.background.copy(day.background); if (day.fog) scene.fog.color.copy(day.fog); }
    state.invalidate();
  };
};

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
  const errors = [], models = [], failed = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir: join(out, "video-tmp"), size: { width: 1280, height: 720 } } });
  const page = await context.newPage();
  const recording = Date.now();
  try {
    page.on("pageerror", (e) => errors.push(e.message));
    // A 404 is logged by the browser as a console error with no URL: the response says which.
    page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
    page.on("response", (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    page.on("request", (r) => { if (/\.glb$/.test(r.url())) models.push(r.url().split("/").pop()); });
    let navigations = 0;
    page.on("framenavigated", (f) => { if (f === page.mainFrame()) navigations++; });
    await page.addInitScript(init);
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81 && window.__founder()?.eagle, null, { timeout: 30000 });
    const pose = async (p, wait = 1800) => {
      await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
      await page.waitForFunction(() => window.__wilds.read().pending === 0);
      await delay(wait);
    };
    const shot = async (name, note = {}) => {
      const path = join(out, `${String(result.steps.length).padStart(2, "0")}-${name}.png`);
      await page.screenshot({ path });
      result.steps.push({ name, path, founder: await page.evaluate(() => window.__founder()), ...note });
    };
    const hold = async (key, ms) => { await page.keyboard.down(key); await delay(ms); await page.keyboard.up(key); };
    const pick = async (label) => {
      await page.getByRole("button", { name: /Avatar/ }).click();
      await page.getByRole("menuitemradio", { name: label }).click();
    };

    // 1. The eagle by default; no butterfly fetched.
    await pose({ x: -40, z: 200, yaw: 0.6, pitch: -0.12 });
    await shot("eagle-default-forest");
    assert.deepEqual(models.filter((m) => m.startsWith("butterfly")), [], "butterfly.glb is not fetched until chosen");
    // 2. The menu, then the butterfly: in place (same position, no reload).
    // The founder's dropdown: the current animal on its button, the eagle first and ticked, the butterfly next.
    assert.match(await page.getByRole("button", { name: /Avatar/ }).innerText(), /Avatar: Eagle/);
    await page.getByRole("button", { name: /Avatar/ }).click();
    await delay(300);
    result.options = await page.getByRole("menuitemradio").evaluateAll((items) => items.map((i) => ({ label: i.getAttribute("aria-label"), checked: i.getAttribute("aria-checked") })));
    assert.deepEqual(result.options, [{ label: "Bald eagle", checked: "true" }, { label: "Peacock butterfly", checked: "false" }]);
    await shot("avatar-menu-open", { checked: await page.getByRole("menuitemradio", { checked: true }).getAttribute("aria-label") });
    const before = await page.evaluate(() => window.__founder());
    await page.getByRole("menuitemradio", { name: "Peacock butterfly" }).click();
    await page.waitForFunction(() => window.__founder()?.butterfly, null, { timeout: 15000 });
    await delay(800);
    const after = await page.evaluate(() => window.__founder());
    result.switched = { before, after, navigations, stored: await page.evaluate(() => localStorage.getItem("review-inbox.avatar")) };
    assert.equal(navigations, 1, "no reload on switching");
    assert.ok(Math.hypot(after.x - before.x, after.z - before.z) < 1.5, "the animal stays where it was (camera brought in a little)");
    assert.equal(result.switched.stored, "butterfly");
    assert.match(await page.getByRole("button", { name: /Avatar/ }).innerText(), /Avatar: Butterfly/);
    await shot("butterfly-picked-forest");
    // 3. Flying in the forest: up and away, turning; low over the ground; still (basking).
    await pose({ x: -40, z: 200, yaw: 0.6, pitch: -0.12 }, 800);
    await page.keyboard.down("ArrowUp");
    for (let i = 0; i < 6; i++) { await delay(260); await shot(`butterfly-flying-${i}`); }
    await page.keyboard.down("d");
    for (let i = 0; i < 3; i++) { await delay(300); await shot(`butterfly-banking-${i}`); }
    await page.keyboard.up("d");
    await page.keyboard.up("ArrowUp");
    await hold("w", 500);
    await page.keyboard.down("ArrowUp");
    await page.keyboard.down("b");
    await delay(1400);
    await shot("butterfly-jetpack");
    await page.keyboard.up("b");
    await page.keyboard.up("ArrowUp");
    await pose({ x: 60, z: 150, yaw: -0.4, pitch: -0.2 }, 600);
    await page.keyboard.down("ArrowUp");
    for (let i = 0; i < 3; i++) { await delay(350); await shot(`butterfly-low-over-ground-${i}`); }
    await page.keyboard.up("ArrowUp");
    await delay(3500);
    for (let i = 0; i < 3; i++) { await shot(`butterfly-basking-${i}`); await delay(700); }
    // 4. On the chair: the Areas menu to the lift base, click a chair.
    await page.getByRole("button", { name: /Areas/ }).click();
    await page.getByRole("menuitem", { name: /Lift base/ }).click();
    await page.waitForFunction(() => window.__wilds.boardable?.(), null, { timeout: 20000 });
    await delay(1000);
    const chair = await page.evaluate(() => window.__wilds.boardable());
    await page.mouse.click(chair.x, chair.y);
    await page.waitForFunction(() => window.__wilds.ski().riding, null, { timeout: 5000 });
    for (let i = 0; i < 4; i++) { await delay(1600); await shot(`butterfly-on-the-chair-${i}`); }
    // 5. On the skis: K on the run, steered a little.
    await hold("ArrowUp", 150); // off the chair
    const area = new SkiArea(planBuilding([], [], []).bounds);
    const q = runPoint(area, 150, 0), back = 3.2;
    await pose({ x: q.x - Math.sin(q.yaw) * back, z: q.z - Math.cos(q.yaw) * back, yaw: Math.atan2(Math.sin(q.yaw), -Math.cos(q.yaw)), pitch: -0.2, lift: 0.1 }, 1500);
    await page.waitForFunction(() => window.__wilds.skisHere?.().ready, null, { timeout: 20000 });
    await page.keyboard.press("k");
    await page.waitForFunction(() => window.__wilds.ski().skiing, null, { timeout: 5000 });
    for (let i = 0; i < 4; i++) { await delay(900); await shot(`butterfly-skiing-${i}`); }
    await page.keyboard.down("a"); await delay(900); await shot("butterfly-skiing-turn"); await page.keyboard.up("a");
    // 6. Night, in the forest.
    await hold("ArrowUp", 200);
    await pose({ x: -40, z: 200, yaw: 0.6, pitch: -0.12 }, 1200);
    await page.evaluate(() => window.__night(true));
    await page.keyboard.down("ArrowUp");
    await delay(700);
    await shot("butterfly-night-flying");
    await page.keyboard.up("ArrowUp");
    await delay(2500);
    await shot("butterfly-night-still");
    await page.evaluate(() => window.__night(false));
    // 7. Remembered across a reload; then the eagle back, in place.
    await page.reload();
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81 && window.__founder()?.butterfly, null, { timeout: 30000 });
    result.remembered = true;
    await pose({ x: -40, z: 200, yaw: 0.6, pitch: -0.12 });
    await shot("butterfly-after-reload");
    await pick("Bald eagle");
    await page.waitForFunction(() => window.__founder()?.eagle && !window.__founder()?.butterfly, null, { timeout: 5000 });
    await delay(800);
    await shot("eagle-after-switching-back");
    await page.keyboard.down("ArrowUp"); await delay(700); await shot("eagle-flying-after-switching-back"); await page.keyboard.up("ArrowUp");
    result.helpText = await page.getByRole("button", { name: "Controls" }).click().then(() => page.getByRole("dialog", { name: "Office controls" }).innerText());
    assert.match(result.helpText, /the way the eagle points/);
    // 8. A beach seat: the eagle puts its sunglasses on; switching to the butterfly stands it up and the
    // seat takes them back; the butterfly then sits there and puts on its own (below).
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Office controls" }).waitFor({ state: "hidden", timeout: 5000 });
    await page.getByRole("button", { name: /Areas/ }).click();
    await page.getByRole("menuitem", { name: /Beach volley/ }).click();
    const seen = () => page.evaluate(() => { const b = window.__bench; for (let i = 0; b && i < b.count; i++) { const at = b.screen(i); if (at) return { i, ...at }; } return null; });
    await page.waitForFunction(() => { const b = window.__bench; for (let i = 0; b && i < b.count; i++) if (b.screen(i)) return true; return false; }, null, { timeout: 30000 });
    await delay(1500);
    const seat = await seen();
    const glassesOf = () => page.evaluate((i) => window.__bench.state().glasses[i], seat.i);
    const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const lying = await glassesOf();
    await page.mouse.click(seat.x, seat.y);
    await page.waitForFunction((i) => window.__bench.riding() && window.__bench.state().seated === i, seat.i, { timeout: 20000 });
    await delay((GLASSES_ON + 0.8) * 1000);
    const worn = await glassesOf();
    assert.ok(apart(worn, lying) > 0.05, "the eagle has put its glasses on");
    await shot("eagle-on-beach-seat-glasses-on");
    await pick("Peacock butterfly");
    await page.waitForFunction(() => window.__founder()?.butterfly, null, { timeout: 15000 });
    await delay((DROP + 0.6) * 1000);
    const stood = await page.evaluate(() => ({ riding: window.__bench.riding(), state: window.__bench.state() }));
    assert.equal(stood.riding, false, "switching animals stood it up from the seat");
    assert.equal(stood.state.falling, -1, "the glasses have landed");
    assert.ok(apart(stood.state.glasses[seat.i], lying) < 1e-3, "the glasses are back where they lay");
    await shot("butterfly-after-switching-on-seat");
    const again = await page.evaluate((i) => window.__bench.screen(i), seat.i) ?? await seen();
    // The butterfly on the seat: it flutters over to the pair, carries it back and it settles on its
    // face (its own small pair takes over); a step off and the seat's pair drops back where it lay.
    const until = (t) => page.waitForFunction((t) => { const s = window.__bench.state(); return s.since !== null && performance.now() / 1000 - s.since >= t; }, t, { timeout: 20000 });
    const look = () => page.evaluate(() => {
      const state = window.__store().getState(), g = state.scene.getObjectByName("founder-bird"), own = state.scene.getObjectByName("founder-butterfly-sunglasses");
      const at = (o) => { const p = o.getWorldPosition(o.position.clone()); return [p.x, p.y, p.z]; };
      return { head: at(g.getObjectByName("head")), body: at(g.getObjectByName("body")), own: own ? { visible: own.visible, at: [own.matrix.elements[12], own.matrix.elements[13], own.matrix.elements[14]] } : null };
    });
    // A close-up: the camera's view narrowed to a window round a point (setViewOffset), rendered at full size.
    const closeup = async (name, point, share = 0.28) => {
      await page.evaluate(([p, share]) => {
        const state = window.__store().getState(), cam = state.camera, { width: w, height: h } = state.size;
        const v = new cam.position.constructor(...p).project(cam), cw = w * share, ch = h * share;
        cam.setViewOffset(w, h, Math.max(0, Math.min(w - cw, ((v.x + 1) / 2) * w - cw / 2)), Math.max(0, Math.min(h - ch, ((1 - v.y) / 2) * h - ch / 2)), cw, ch);
        state.invalidate();
      }, [point, share]);
      await delay(250);
      await shot(name);
      await page.evaluate(() => { const state = window.__store().getState(); state.camera.clearViewOffset(); state.invalidate(); });
    };
    const videoMarks = {};
    await page.mouse.click(again.x, again.y);
    await page.waitForFunction((i) => window.__bench.riding() && window.__bench.state().seated === i, seat.i, { timeout: 20000 });
    videoMarks.sat = (Date.now() - recording) / 1000;
    const seated = await look();
    assert.equal((await page.evaluate(() => window.__bench.state())).seated, seat.i, "the butterfly sits on the same seat");
    assert.equal(seated.own?.visible, false, "no glasses of its own yet");
    await until(TAKEN - 0.12);
    const over = await look();
    await shot("butterfly-over-the-glasses");
    assert.ok(apart(over.body, lying) < apart(seated.body, lying) - 0.1, `it flutters over to the pair (${apart(seated.body, lying).toFixed(2)} → ${apart(over.body, lying).toFixed(2)} m)`);
    await until(LIFTED - 0.25);
    await closeup("butterfly-carrying-glasses-closeup", (await look()).head, 0.4);
    await until(GLASSES_ON + 0.8);
    const wearing = await look(), sat = await page.evaluate(() => window.__bench.state());
    assert.equal(wearing.own?.visible, true, "its own pair is on");
    assert.ok(apart(wearing.own.at, wearing.head) < 0.12, `on its head (${apart(wearing.own.at, wearing.head).toFixed(3)} m)`);
    assert.ok(apart(sat.glasses[seat.i], lying) > 0.05 && apart(sat.glasses[seat.i], wearing.head) < 0.15, "the seat's pair went to it (and is drawn at nothing there)");
    await shot("butterfly-on-beach-seat-glasses-on");
    await closeup("butterfly-glasses-closeup", wearing.head, 0.2);
    await delay(2500);
    await closeup("butterfly-glasses-closeup-later", (await look()).head, 0.2);
    // Standing up: any movement control (Shift alone, so it stays in view).
    videoMarks.stand = (Date.now() - recording) / 1000;
    await hold("ShiftLeft", 120);
    await delay((DROP + 0.6) * 1000);
    const off = await page.evaluate(() => ({ riding: window.__bench.riding(), state: window.__bench.state() }));
    const offLook = await look();
    assert.equal(off.riding, false, "stood up");
    assert.equal(off.state.falling, -1, "the glasses have landed");
    assert.ok(apart(off.state.glasses[seat.i], lying) < 1e-3, "back exactly where they lay");
    assert.equal(offLook.own?.visible, false, "its own pair is off");
    await shot("butterfly-stood-up-glasses-back");
    videoMarks.end = (Date.now() - recording) / 1000;
    result.bench = { seat: seat.i, lying, worn, afterSwitch: stood, butterflySeated: sat.seated, butterfly: { seated, over, wearing, seatPair: sat.glasses[seat.i], off: off.state.glasses[seat.i] }, videoMarks };
    result.models = models;
    result.errors = errors;
    result.failed = failed;
    assert.deepEqual(errors, [], "no page errors");
    assert.ok(!failed.some((f) => /\.(glb|js|webp)$/.test(f)), `no model or code failed to load: ${failed.join(", ")}`);
  } finally {
    await page.close();
    const video = await page.video()?.path();
    await context.close();
    if (video) { await rename(video, join(out, "avatar-session.webm")); result.video = join(out, "avatar-session.webm"); }
  }
  // A short flight on its own: the butterfly chosen (as stored), flying through the forest, turning.
  const flight = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir: join(out, "video-tmp"), size: { width: 1280, height: 720 } } });
  const fly = await flight.newPage();
  try {
    await fly.addInitScript(init);
    await fly.addInitScript(() => localStorage.setItem("review-inbox.avatar", "butterfly"));
    await fly.goto(`${url}/?wildsMeasure=1#/world`);
    await fly.waitForFunction(() => window.__wilds?.read().chunks === 81 && window.__founder()?.butterfly, null, { timeout: 30000 });
    await fly.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), { x: -40, z: 200, yaw: 0.6, pitch: -0.12 });
    await fly.waitForFunction(() => window.__wilds.read().pending === 0);
    await delay(1200);
    await fly.keyboard.down("ArrowUp");
    await delay(2500);
    await fly.keyboard.down("a"); await delay(1200); await fly.keyboard.up("a");
    await delay(1200);
    await fly.keyboard.down("d"); await delay(1200); await fly.keyboard.up("d");
    await fly.keyboard.up("ArrowUp");
    await delay(2500);
  } finally {
    await fly.close();
    const video = await fly.video()?.path();
    await flight.close();
    if (video) { await rename(video, join(out, "butterfly-flight.webm")); result.flightVideo = join(out, "butterfly-flight.webm"); }
  }
  await writeFile(join(out, "avatar.json"), JSON.stringify(result, null, 2));
  console.log(`avatar evidence: ${out}`);
} finally {
  await browser?.close();
  await stop();
}
