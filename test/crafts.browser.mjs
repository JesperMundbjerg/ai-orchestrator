// Optional browser check of the craft stations (docs/CRAFTS.md); no Playwright dependency in the service:
//   npm run build && PLAYWRIGHT_MODULE=/abs/playwright/index.mjs [SHOTS=/dir] [CRAFTS=pottery,woodturning] node test/crafts.browser.mjs
// Starts its own isolated office of made-up teams (crafts-office.fixture.ts) through the scratch launcher, on a free
// port that is never 4870, in headless Chromium, and closes both in finally. For each craft: the usual view (the camera
// 3.2 m behind the founder's animal, at eye height) and up close at every stage, then a maker at work, and the frame's
// draw calls, triangles and textures. CRAFTS_FILM=1 films a maker at each craft instead, stage after stage.
// CRAFTS_PICTURES=1 photographs the painters' pictures: all finished, on a crew member's canvas and on a lead's, one of each
// style at every stage, and the makers' room as it is (CRAFTS_CREW people in it); =room, only that. CRAFTS_DIST names another build to photograph (one without the stage hook is
// taken as it stands); CRAFTS_TEAMS adds busy teams. CRAFTS_COST=1 measures instead of photographing: at three views the
// draw calls and triangles of a frame, and the time its JavaScript takes, then what the page's heap keeps.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { onFloor, PICTURES, STAGES, studio } from "../src/ui/world/crafts.ts";
import { craftsWorld } from "./crafts-world.fixture.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-crafts-test-"));
const shots = process.env.SHOTS ?? await mkdtemp(join(tmpdir(), "crafts-shots-"));
await mkdir(shots, { recursive: true });
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://127.0.0.1:${port}`;
const only = process.env.CRAFTS?.split(",") ?? Object.keys(STAGES);
const office = await spawnScratchOffice(process.execPath, ["test/crafts-office.fixture.ts"], {
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "ignore", "inherit"],
});

/** The camera's height, hovering behind the animal (Player.tsx). */
const EYE = 2.8;

/** Up close: the middle of the picture, as if through a longer lens. */
const CLOSE = { x: 340, y: 130, width: 600, height: 600 };

/** The view from a point in a station's frame towards another: [x, up, z], +z away from its maker. */
const look = (desk, from, to) => {
  const [x, z] = onFloor(desk, [from[0], from[2]]), [tx, tz] = onFloor(desk, [to[0], to[2]]);
  return { x, z, yaw: Math.atan2(tx - x, z - tz), pitch: Math.atan2(to[1] - from[1], Math.hypot(tx - x, tz - z)) };
};

let browser;
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i === 400) throw new Error("Scratch office did not start");
    await delay(100);
  }
  const { agents, teams } = craftsWorld(Number(process.env.CRAFTS_TEAMS ?? 0), Number(process.env.CRAFTS_CREW ?? 9));
  const stations = studio(planBuilding(agents, teams, []).corners);
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const errors = [], report = { crafts: {} };
  const photograph = async (crafts) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1.5 });
    page.on("pageerror", (e) => errors.push(e.message));
    // The made-up office has no usage, settings and such: only what the page itself and its files get wrong counts.
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    page.on("response", (r) => { if (r.status() >= 400 && !new URL(r.url()).pathname.startsWith("/api/")) errors.push(`${r.status()} ${r.url()}`); });
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks > 0, null, { timeout: 30000 });
    const staged = await page.waitForFunction(() => window.__crafts?.ready, null, { timeout: 8000 }).then(() => true, () => false);
    const pose = async (detail, ms = 450) => { await page.evaluate((d) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: d })), detail); await delay(ms); };
    const stage = async (n) => { if (staged) await page.evaluate((s) => window.__crafts.stage(s), n); await delay(300); };
    const shot = (name, clip) => page.screenshot({ path: join(shots, `${name}.jpg`), type: "jpeg", quality: 88, ...(clip ? { clip } : {}) });
    report.staged = staged;
    await page.addStyleTag({ content: ".world-top, .world-side, .world-panel, aside, header { visibility: hidden !important }" });
    await pose({ x: 0, z: 0, yaw: 0 }, 1200);
    for (const craft of crafts) {
      for (const lead of [false, true]) {
        const free = stations.find((s) => s.craft === craft && s.lead === lead && !s.desk.occupantId) ?? stations.find((s) => s.craft === craft && s.lead === lead);
        if (!free) continue;
        const name = `${craft}${lead ? "-lead" : ""}`;
        const usual = look(free.desk, [0.9, EYE, -3.1], [0, 1.15, 0]);
        const close = look(free.desk, [0.7, EYE, lead ? -2.6 : -2.3], [0, 0.95, 0]);
        await pose(usual);
        await stage(STAGES[craft] - 1);
        const read = await page.evaluate(() => { const r = window.__wilds.read(); return { calls: r.calls, triangles: r.triangles, geometries: r.geometries, textures: r.textures, position: r.position }; });
        report.crafts[name] = { ...read, ...(staged ? await page.evaluate(() => window.__crafts.cost()) : {}) };
        await shot(`${name}-usual`);
        await pose(close);
        for (let n = 0; n <= (staged ? STAGES[craft] : 0); n++) { await stage(n); await shot(`${name}-close${staged ? `-${n}` : ""}`, CLOSE); }
      }
      // Someone making it, from the side, so the hands and their tool show.
      const busy = stations.find((s) => s.craft === craft && !s.lead && s.desk.occupantId);
      if (busy) {
        await stage(Math.ceil(STAGES[craft] / 2));
        await pose(look(busy.desk, [1.7, EYE, -1.5], [0, 1.0, -0.2]), 900);
        await shot(`${craft}-maker`);
      }
      await stage(null);
    }
    await page.close();
  };
  const measure = async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks > 0, null, { timeout: 30000 });
    await page.waitForFunction(() => window.__crafts?.ready, null, { timeout: 8000 }).catch(() => {});
    const busy = stations.filter((s) => s.desk.occupantId?.startsWith("makers"));
    const views = { "in a room": look(busy.at(-1).desk, [0.9, EYE, -3.1], [0, 1.15, 0]), "beside a station": look(busy[2].desk, [0.7, EYE, -2.3], [0, 0.95, 0]), "over the building": { x: 0, z: 10, yaw: 0, pitch: -0.7, lift: 0.75 } };
    const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
    report.cost = {};
    for (const [name, view] of Object.entries(views)) {
      await page.evaluate((d) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: d })), view);
      await delay(4000);
      const samples = await page.evaluate(() => window.__wilds.read().samples.slice(-40));
      report.cost[name] = { calls: middle(samples.map((s) => s.calls)), triangles: middle(samples.map((s) => s.triangles)), ms: Number(middle(samples.map((s) => s.cpu)).toFixed(2)) };
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.collectGarbage");
    const heap = await cdp.send("Runtime.getHeapUsage");
    report.heapMB = Number((heap.usedSize / 1e6).toFixed(1));
    report.backingMB = Number((heap.backingStorageSize / 1e6).toFixed(1));
    await page.close();
  };
  const film = async (craft) => {
    const busy = stations.find((s) => s.craft === craft && !s.lead && s.desk.occupantId);
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, recordVideo: { dir: shots, size: { width: 1280, height: 860 } } });
    const page = await context.newPage(), started = Date.now();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.addStyleTag({ content: ".world-top, .world-side, .world-panel, aside, header { visibility: hidden !important }" });
    await page.waitForFunction(() => window.__crafts?.ready, null, { timeout: 30000 });
    await page.evaluate((d) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: d })), look(busy.desk, [0.75, EYE - 0.65, 1.15], [0, 1.0, -0.1]));
    await page.evaluate(() => window.__crafts.stage(0));
    await delay(1500);
    report.film = { ...report.film, [craft]: { from: (Date.now() - started) / 1000 } };
    for (let n = 0; n <= STAGES[craft]; n++) { await page.evaluate((k) => window.__crafts.stage(k), n); await delay(2500); }
    await page.close();
    await page.video().saveAs(join(shots, `${craft}.webm`));
    await page.video().delete();
    await context.close();
  };
  const gallery = async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1.5 });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__crafts?.ready, null, { timeout: 30000 });
    await page.addStyleTag({ content: ".world-top, .world-side, .world-panel, aside, header { visibility: hidden !important }" });
    const pose = async (detail) => { await page.evaluate((d) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: d })), detail); await delay(900); };
    const shot = (name, clip) => page.screenshot({ path: join(shots, `${name}.jpg`), type: "jpeg", quality: 90, ...(clip ? { clip } : {}) });
    const room = stations.filter((s) => s.desk.occupantId?.startsWith("makers"));
    const mid = [0, 1].map((k) => room.reduce((n, s) => n + s.desk.pos[k], 0) / room.length);
    report.hung = await page.evaluate(() => window.__crafts.hung());
    for (const [i, [x, z, lift]] of [[4.6, 4.6, 0.12], [-4.6, 4.6, 0.12]].entries()) { await pose({ x: mid[0] + x, z: mid[1] + z, yaw: Math.atan2(-x, z), pitch: -0.35, lift }); await shot(`room-${i}`); }
    // Over the shoulders of the makers' own painters, where one sees what they paint.
    const at = room.filter((s) => s.craft === "painting").map((s) => s.desk);
    const over = async (name) => { for (const [i, desk] of at.entries()) { await pose(look(desk, [1.9, 3.1, -2.3], [-0.4, 1.0, 0.7])); await shot(`${name}-${i}`); } };
    await over("painters");
    await page.evaluate(() => window.__crafts.stage(6));
    await over("painted");
    // The browser takes the GPU away and gives it back: the last view must come back the same.
    const lost = await page.evaluate(async () => {
      const gl = [...document.querySelectorAll("canvas")].map((c) => c.getContext("webgl2")).find(Boolean), ext = gl?.getExtension("WEBGL_lose_context");
      if (!ext) return false;
      ext.loseContext();
      await new Promise((r) => setTimeout(r, 500));
      ext.restoreContext();
      return true;
    });
    if (!lost) errors.push("the GPU could not be taken away");
    await delay(2500);
    await over("restored");
    if (process.env.CRAFTS_PICTURES === "room") return page.close();
    for (const lead of [false, true]) {
      const easel = stations.find((s) => s.craft === "painting" && s.lead === lead && !s.desk.occupantId) ?? stations.find((s) => s.craft === "painting" && s.lead === lead);
      if (!easel) continue;
      // As near as the animal comes.
      await pose(look(easel.desk, [0, 1.95, lead ? -1.7 : -1.35], [0, 1.3, 0]));
      const name = (n) => `${lead ? "lead" : "crew"}-${String(n).padStart(2, "0")}`;
      await page.evaluate(() => window.__crafts.stage(6));
      await delay(700);
      for (let n = 0; n < PICTURES.length; n++) { await page.evaluate((k) => window.__crafts.picture(k), n); await delay(200); await shot(name(n)); }
      if (lead) continue;
      for (const n of [0, 6, 2, 13, 7]) for (let k = 0; k <= STAGES.painting; k++) { await page.evaluate((v) => window.__crafts.stage(v), k); await delay(250); await page.evaluate((v) => window.__crafts.picture(v), n); await delay(200); await shot(`stages-${String(n).padStart(2, "0")}-${k}`); }
    }
    await page.close();
  };
  if (process.env.CRAFTS_PICTURES) await gallery();
  else if (process.env.CRAFTS_FILM === "1") for (const craft of only) await film(craft);
  else if (process.env.CRAFTS_COST === "1") await measure();
  // Two pages at once, each with its share of the crafts.
  else await Promise.all([0, 1].map((k) => only.filter((_, i) => i % 2 === k)).filter((c) => c.length).map(photograph));
  report.errors = errors;
  await writeFile(join(shots, "crafts.json"), JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report));
  assert.equal(errors.length, 0, errors.map((e) => e.split("ERROR:").slice(0, 3).join("ERROR:").slice(0, 400)).join("\n"));
} finally {
  await browser?.close();
  await office.stop();
  await rm(home, { recursive: true, force: true });
}
console.log(shots);
