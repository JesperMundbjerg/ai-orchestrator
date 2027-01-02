// The office's furniture, before and after: pictures from fixed places and what the views cost (docs/FURNITURE.md).
//   npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/furniture.browser.mjs --out DIR --name after
//   … --dist DIR       photographs another build      --views lounge,sofa   only those      --size 1600x1000
//   … --cost           also measures the draw calls, triangles, textures and CPU of the office's views
// Isolated scratch office of made-up teams, headless Chromium on ANGLE Metal, both closed in finally. The pictures are
// drawn from a camera of their own at eye height, so a close look needs no walking.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { place, planBuilding, readingNooks } from "../src/ui/world/building.ts";
import { meterSpots } from "../src/ui/world/meters.ts";
import { gymCorner } from "../src/ui/world/gym.ts";
import { pingTable } from "../src/ui/world/pingpong.ts";
import { jarSpots } from "../src/ui/world/jars.ts";
import { furnitureWorld } from "./furniture-world.fixture.ts";

const { values: args } = parseArgs({ options: { out: { type: "string" }, name: { type: "string", default: "after" }, dist: { type: "string", default: "dist" }, views: { type: "string" }, size: { type: "string", default: "1600x1000" }, cost: { type: "boolean", default: false }, time: { type: "boolean", default: false }, play: { type: "string" } } });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "furniture-look-"));
const out = resolve(args.out ?? await mkdtemp(join(tmpdir(), "furniture-look-out-")));
await mkdir(out, { recursive: true });
const [width, height] = args.size.split("x").map(Number);

const { agents, teams, usage } = furnitureWorld();
const plan = planBuilding(agents, teams, []);
const room = (r) => (x, y, z) => { const [wx, wz] = place(r.center, r.facing, [x, z]); return [wx, y, wz]; };
const lounge = plan.rooms.find((r) => r.kind === "lounge"), meeting = plan.rooms.filter((r) => r.kind === "meeting")[0], bay = plan.rooms.find((r) => r.kind === "bay" && r.teamId);
const L = room(lounge), M = room(meeting), B = room(bay), B2 = room(plan.rooms.filter((r) => r.kind === "bay")[3]), nook = readingNooks(plan)[0], N = room(nook);
const N2 = room(readingNooks(plan)[1]), M2 = room(plan.rooms.filter((r) => r.kind === "meeting")[1]);
const gym = gymCorner(plan), G = room({ center: gym.nook.center, facing: gym.nook.facing }), ping = pingTable(plan), jar = jarSpots(plan.corners, usage)[0], J = room({ center: jar.pos, facing: jar.facing });
const P = (x, y, z) => [ping.center[0] + x * ping.along[0] + z * ping.across[0], y, ping.center[1] + x * ping.along[1] + z * ping.across[1]];
const feeder = meterSpots(plan.garden, usage.meters)[0];
const door = plan.frontDoor, bench = plan.garden.benches[0], S = room({ center: bench.pos, facing: bench.facing });
const [lw, ld] = lounge.half, md = meeting.half[1], bd = bay.half[1], EYE = 1.75;
/** name: [from, towards, field of view]. */
const VIEWS = {
  hall: [[0, 2.8, plan.hall.maxZ - 0.5], [0, 1.2, 0], 62],
  lounge: [L(1.2, EYE, ld - 0.6), L(-1.2, 0.6, -0.8), 62],
  sofas: [L(0.6, EYE, 0.6), L(-3.3, 0.4, -0.3), 50],
  sofa: [L(-1.6, 1.35, 0.3), L(-3.3, 0.45, 1.65), 48],
  sofaclose: [L(-2.3, 1.0, 0.75), L(-3.35, 0.5, 1.5), 40],
  kitchen: [L(1.0, EYE, 0.2), L(lw - 1.6, 0.9, -ld), 62],
  worktop: [L(lw - 2.2, 1.55, -ld + 1.7), L(lw - 1.7, 0.95, -ld + 0.3), 56],
  coffee: [L(-1.1, 0.95, 0.7), L(-1.8, 0.3, 0), 46],
  espresso: [L(3.15, 1.5, -ld + 1.35), L(2.72, 1.1, -ld + 0.33), 46],
  nooktable: [N(1.1, 1.3, 2.9), N(0, 0.25, 1.6), 46],
  nooktable2: [N2(1.1, 1.3, 2.9), N2(0, 0.25, 1.6), 46],
  counter: [[door.x + 2.5, 1.75, door.z - 1.9], [door.x + 0.9, 1.0, door.z - 3.3], 52],
  tabletop: [M(0.9, 1.5, -2.9), M(-0.1, 0.75, -1.2), 52],
  pool: [L(2.6, EYE, 2.0), L(0.2, 0.8, -1), 58],
  poolclose: [L(1.3, 1.6, 1.15), L(0.45, 0.95, -0.1), 50],
  board: [L(2.8, 1.7, 2.3), L(3.1, 1.6, 0.8), 46],
  darts: [L(2.6, EYE, 3.6), L(3.1, 1.5, 0.6), 50],
  nook: [N(0.6, EYE, 3.6), N(0, 0.5, 0), 58],
  nookclose: [N(0.7, 1.25, 1.5), N(-0.2, 0.5, 0), 48],
  leather: [L(-1.5, 1.35, -0.2), L(-3.3, 0.45, -1.7), 48],
  blanket: [L(-2.0, 1.45, 3.6), L(-3.3, 0.5, 2.4), 48],
  velvet: [N2(0.7, 1.25, 1.9), N2(-0.1, 0.5, 0), 52],
  shells: [M2(1.9, 1.5, 2.2), M2(0.6, 0.6, 0.2), 48],
  stools: [L(lw - 3.2, 1.5, -ld + 3.5), L(lw - 1.9, 0.6, -ld + 2), 46],
  meeting: [M(0.9, EYE, md - 0.3), M(-0.2, 1.1, -md), 66],
  chairs: [M(1.9, 1.5, 2.2), M(0.6, 0.6, 0.2), 48],
  chairclose: [M(1.75, 1.15, 0.6), M(0.95, 0.6, -0.2), 46],
  feeder: [[feeder.pos[0] + 1.0, feeder.post + 0.75, feeder.pos[1] + 1.7], [feeder.pos[0], feeder.post + 0.1, feeder.pos[1]], 46],
  cooler: [G(1.5, 1.5, -gym.half + 1.7), G(2.5, 0.7, -gym.half + 3.4), 50],
  mats: [G(-1.6, 1.6, -gym.half + 1.5), G(0.2, 0.1, -gym.half + 3.1), 54],
  rack: [G(-1.6, 1.5, -gym.half + 2.9), G(0.2, 0.9, -gym.half + 0.9), 56],
  projector: [M(-0.9, 1.35, 2.3), M(0.05, 0.85, 0.9), 46],
  door: [[door.x - 0.6, 1.7, door.z - 3.4], [door.x + 0.2, 1.1, door.z], 66],
  gym: [G(-2.2, EYE, -0.9), G(0.9, 0.8, -gym.half + 0.8), 66],
  pingpong: [P(-2.6, EYE, 1.9), P(0.3, 0.6, -0.2), 60],
  jars: [J(0.4, 1.5, -1.3), J(0, 0.8, 0), 46],
  tools: [B(-3.0, 1.7, -bd + 2.2), B(-3.3, 1.45, -bd + 0.4), 46],
  sideboard: [B(0.5, 1.5, -bd + 2.6), B(0, 0.7, -bd + 0.4), 54],
  tools2: [B2(-3.0, 1.7, -bd + 2.2), B2(-3.3, 1.45, -bd + 0.4), 46],
  sideboard2: [B2(0.5, 1.5, -bd + 2.6), B2(0, 0.7, -bd + 0.4), 54],
  bayback: [B(-1.2, 2.2, -bd + 4.2), B(-1.2, 1.5, -bd), 62],
  bay: [B(0, 2.8, bd + 1.6), B(0, 1.6, -bd), 62],
  reception: [[door.x - 1.6, EYE, door.z - 6.4], [door.x + 0.7, 0.9, door.z - 2], 60],
  walls: [[plan.hall.minX + 1, EYE, plan.hall.maxZ - 1], [plan.outline.minX, 1.6, plan.hall.maxZ - 5], 62],
  bench: [S(-1.0, 1.5, 2.0), S(0, 0.4, 0), 48],
};
const wanted = args.views ? args.views.split(",") : Object.keys(VIEWS);
for (const v of wanted) assert.ok(VIEWS[v], `no view ${v}`);

/** In the page before anything loads: the scene through React's own devtools hook, and what the textures hold. */
const init = () => {
  localStorage.setItem("review-inbox.office-layout", "building");
  const roots = new Set();
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: (_, r) => roots.add(r), onCommitFiberUnmount: () => {} };
  const store = () => {
    let api;
    const visit = (f) => { for (; f && !api; f = f.sibling) { const p = f.memoizedProps; if (p?.value?.getState && p.value.getState()?.scene) api = p.value; visit(f.child); } };
    for (const r of roots) visit(r.current);
    return api.getState();
  };
  const textures = new Map();
  let bound = null;
  const P = WebGL2RenderingContext.prototype;
  const wrap = (name, after) => { const f = P[name]; P[name] = function (...a) { const r = f.apply(this, a); after(a); return r; }; };
  const BYTES = { 0x822b: 2, 0x8229: 1, 0x881a: 8, 0x8814: 16 };
  const size = ([, levels, format, w, h, d = 1]) => bound && textures.set(bound, w * h * d * (BYTES[format] ?? 4) * (levels > 1 ? 4 / 3 : 1));
  wrap("bindTexture", ([, t]) => { bound = t; });
  wrap("texStorage2D", size);
  wrap("texStorage3D", size);
  wrap("deleteTexture", ([t]) => textures.delete(t));
  window.__look = {
    textureMB: () => Math.round([...textures.values()].reduce((a, b) => a + b, 0) / 1e5) / 10,
    /** Milliseconds to draw one picture with its shadows, the GPU's work awaited: the median of 60. */
    time(from, to, fov) {
      const { gl, scene, camera } = store(), eye = camera.clone(), c = gl.getContext(), one = new Uint8Array(4), took = [];
      eye.fov = fov;
      eye.position.set(...from);
      eye.lookAt(...to);
      eye.updateProjectionMatrix();
      eye.updateMatrixWorld(true);
      for (let i = 0; i < 70; i++) {
        const t = performance.now();
        gl.shadowMap.needsUpdate = true;
        gl.render(scene, eye);
        c.readPixels(0, 0, 1, 1, c.RGBA, c.UNSIGNED_BYTE, one);
        if (i >= 10) took.push(performance.now() - t);
      }
      return Math.round(took.sort((a, b) => a - b)[30] * 100) / 100;
    },
    /** What the furniture and the building are made of, in triangles, seen or not. */
    whole() {
      const all = {};
      store().scene.traverse((o) => {
        if (o.name === "building") all.building = o.geometry.index.count / 3;
        if (o.name === "furniture") { all.furniture = 0; for (let i = 0; i < o.instanceCount; i++) all.furniture += o.getGeometryRangeAt(o.getGeometryIdAt(i)).count / 3; }
      });
      return all;
    },
    /** One picture from `from` towards `to`, with what it took to draw, the shadow pass apart. */
    take(from, to, fov) {
      const { gl, scene, camera } = store(), eye = camera.clone();
      eye.fov = fov;
      eye.position.set(...from);
      eye.lookAt(...to);
      eye.updateProjectionMatrix();
      eye.updateMatrixWorld(true);
      gl.shadowMap.needsUpdate = true;
      gl.render(scene, eye);
      const all = { ...gl.info.render };
      gl.shadowMap.needsUpdate = false;
      gl.render(scene, eye);
      const main = { ...gl.info.render }, picture = gl.domElement.toDataURL("image/jpeg", 0.92);
      return { picture, calls: main.calls, triangles: main.triangles, shadowCalls: all.calls - main.calls, shadowTriangles: all.triangles - main.triangles };
    },
  };
};

let office, browser, logs = "";
try {
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const port = socket.address().port;
  await new Promise((r) => socket.close(r));
  assert.notEqual(port, 4870);
  const url = `http://127.0.0.1:${port}`;
  office = await spawnScratchOffice(process.execPath, ["test/furniture-office.fixture.ts"], {
    env: { ...process.env, FURNITURE_DIST: resolve(args.dist), HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [office.child.stdout, office.child.stderr]) s.on("data", (d) => { logs += d; });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 200) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if ((m.type() === "error" && !/Failed to load resource/.test(m.text())) || /THREE\.WebGLProgram|GL_INVALID/.test(m.text())) errors.push(m.text().slice(0, 2000)); });
  await page.addInitScript(init);
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks > 0 && window.__crafts?.ready, null, { timeout: 40000 });
  await delay(2500);
  const pose = (detail) => page.evaluate((d) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: d })), detail);
  await pose({ x: 0, z: 0, yaw: 0 });
  await delay(800);
  const report = { views: {}, errors };
  for (const name of wanted) {
    const { picture, ...numbers } = await page.evaluate((v) => window.__look.take(...v), VIEWS[name]);
    await writeFile(join(out, `${args.name}-${name}.jpg`), Buffer.from(picture.split(",")[1], "base64"));
    report.views[name] = numbers;
  }
  // --play N: the same views N times more, 0.7 s apart, with the lounge in sight so that its games are played.
  if (args.play) await pose({ x: lounge.center[0], z: plan.hall.maxZ, yaw: Math.PI, pitch: -0.2 });
  for (let i = 1; i <= Number(args.play ?? 0); i++) {
    await delay(700);
    for (const name of wanted) await writeFile(join(out, `${args.name}-${name}-${i}.jpg`), Buffer.from((await page.evaluate((v) => window.__look.take(...v), VIEWS[name])).picture.split(",")[1], "base64"));
  }
  if (args.time) for (const name of wanted) report.views[name].ms = await page.evaluate((v) => window.__look.time(...v), VIEWS[name]);
  report.made = await page.evaluate(() => window.__look.whole());
  report.textureMB = await page.evaluate(() => window.__look.textureMB());
  if (args.cost) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const cpu = async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "TaskDuration").value;
    report.cost = {};
    for (const [name, view] of Object.entries({ office: { x: 0, z: 8.8, yaw: 0, pitch: -0.12 }, lounge: { x: lounge.center[0], z: plan.hall.maxZ, yaw: Math.PI, pitch: -0.2 } })) {
      await pose(view);
      await delay(8500);
      const from = await cpu();
      await delay(4000);
      const ms = Math.round(((await cpu()) - from) * 2500) / 10;
      const seen = await page.evaluate(() => window.__wilds.read().samples.slice(-40).map((s) => [s.calls, s.triangles]).sort((a, b) => a[0] - b[0]));
      report.cost[name] = { cpuMsPerSecond: ms, calls: seen[Math.floor(seen.length / 2)]?.[0], triangles: seen[Math.floor(seen.length / 2)]?.[1] };
    }
    await cdp.send("HeapProfiler.collectGarbage");
    const heap = await cdp.send("Runtime.getHeapUsage");
    report.heapMB = Math.round(heap.usedSize / 1e5) / 10;
    report.arrayMB = Math.round((heap.backingStorageSize ?? 0) / 1e5) / 10;
  }
  await writeFile(join(out, `${args.name}.json`), JSON.stringify(report, null, 2));
  console.table(report.views);
  console.log(JSON.stringify({ textureMB: report.textureMB, made: report.made, cost: report.cost, heapMB: report.heapMB, arrayMB: report.arrayMB, errors }), `\n${out}`);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await office?.stop();
  await rm(home, { recursive: true, force: true });
}
