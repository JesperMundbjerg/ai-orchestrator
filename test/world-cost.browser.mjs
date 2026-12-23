// What the 3D office costs in the browser (docs/WORLD-COST.md): one page through fixed views, a
// screenshot and a JSON line each, and a table at the end.
//   npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/world-cost.browser.mjs --out DIR
//   … --root DIR   measures another built checkout; --ref REF builds that commit in a temporary folder first.
//   … --views garden,forest   only those; --scale 2   the device pixel ratio (1 by default).
// GPU memory is counted where it is allocated: every texture, renderbuffer and buffer the page asks WebGL
// for, less what it deletes. That is an estimate of what the driver holds (no padding, no compression).
// Decoded images are the ImageBitmaps still alive after a forced collection. CPU is the main thread's own
// time (thread ticks, so other programs on the machine do not count). Isolated scratch office with made-up
// teams, headless Chromium on ANGLE Metal, both closed in finally.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { teamView } from "../src/ui/world/teamOpen.ts";
import { CLEARING_VIEW } from "../src/ui/world/spatial.ts";

const { values: args } = parseArgs({ options: { out: { type: "string" }, root: { type: "string" }, ref: { type: "string" }, views: { type: "string" }, scale: { type: "string", default: "1" } } });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "world-cost-"));
const out = resolve(args.out ?? await mkdtemp(join(tmpdir(), "world-cost-out-")));
await mkdir(out, { recursive: true });

// ------------------------------------------------------------------ made-up teams, everyone at a station
const TEAMS = [["Garden studio", 5], ["Field notes", 4], ["Lantern", 4], ["Pocket ledger", 3]];
const createdAt = "2026-01-01T09:00:00.000Z";
const teams = TEAMS.map(([name], i) => ({ id: `cost-team-${i}`, name, purpose: "A made-up team", handsTo: null, path: null, branch: null, standing: true, worktrees: [], createdAt, status: "working", blockedBy: [] }));
const person = (id, name, teamId, role, status) => ({ id, identity: id, name, harness: "manual", cwd: null, project: null, branch: null, status, title: null, paneId: null, taskIds: [], teamId, role, waitingOnYou: false, doing: null, helpers: [], model: null, sessionName: null, ran: true });
const agents = TEAMS.flatMap(([, crew], t) => Array.from({ length: crew }, (_, i) => person(`cost-${t}-${i}`, `Maker ${t + 1}${"abcde"[i]}`, `cost-team-${t}`, i ? "member" : "lead", "working")));

const plan = planBuilding(agents, teams, []);
const door = plan.bounds.maxZ;
const look = (from, to, pitch = -0.08, lift = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])), pitch, lift });
const at = teamView(plan, teams[0].id);
const VIEWS = [
  { name: "garden", pose: { x: CLEARING_VIEW[0], z: CLEARING_VIEW[1], yaw: 0, pitch: -0.12, lift: 0.15 } },
  { name: "stations", pose: { x: at.pos[0], z: at.pos[1], yaw: at.yaw, pitch: -0.08 } },
  { name: "front-door", pose: look([0, door + 6], [-138, 200], 0.02), outside: true },
  { name: "forest", pose: look([70, 150], [90, 190], -0.08), outside: true },
  { name: "lift", pose: look([-112, 176], [-150, 232], -0.02), outside: true },
  { name: "garden-again", pose: { x: CLEARING_VIEW[0], z: CLEARING_VIEW[1], yaw: 0, pitch: -0.12, lift: 0.15 } },
];
const wantedViews = args.views ? args.views.split(",") : VIEWS.map((v) => v.name);
for (const v of wantedViews) assert.ok(VIEWS.some((x) => x.name === v), `no view ${v}`);

// ------------------------------------------------------------------ in the page, before anything loads
const init = () => {
  localStorage.setItem("review-inbox.office-layout", "building");
  const c = window.__cost = { textures: new Map(), renderbuffers: new Map(), buffers: new Map(), draws: 0, triangles: 0, bitmaps: new Map(), glErrors: 0 };
  // Bytes a texel, by sized internal format; others are said, never guessed.
  const BPP = { 0x8058: 4, 0x8c43: 4, 0x8051: 3, 0x8c41: 3, 0x8229: 1, 0x822b: 2, 0x822e: 4, 0x8230: 8, 0x8814: 16, 0x881a: 8, 0x81a5: 2, 0x81a6: 4, 0x8cac: 4, 0x88f0: 4, 0x8cad: 8, 0x8c3a: 4, 0x8059: 4, 0x822d: 2, 0x822f: 4, 0x1908: 4, 0x1907: 3, 0x8d62: 2 };
  const bpp = (f) => { if (!(f in BPP)) { c.unknown = [...new Set([...(c.unknown ?? []), f.toString(16)])]; return 4; } return BPP[f]; };
  const P = WebGL2RenderingContext.prototype, unitOf = new WeakMap(), bound = new WeakMap();
  const wrap = (name, after) => { const f = P[name]; P[name] = function (...a) { const r = f.apply(this, a); after.call(this, a, r); return r; }; };
  const TARGET = (t) => (t >= 0x8515 && t <= 0x851a ? 0x8513 : t);
  const slots = (gl) => bound.get(gl) ?? bound.set(gl, new Map()).get(gl);
  wrap("activeTexture", function ([u]) { unitOf.set(this, u); });
  const key = (gl, t) => `${unitOf.get(gl) ?? 0x84c0}:${TARGET(t)}`;
  wrap("bindTexture", function ([t, tex]) { slots(this).set(key(this, t), tex); });
  const texture = (gl, t) => slots(gl).get(key(gl, t));
  const chain = (w, h, levels) => { let n = 0; for (let l = 0; l < levels; l++) n += Math.max(1, w >> l) * Math.max(1, h >> l); return n; };
  wrap("texStorage2D", function ([t, levels, f, w, h]) { const tex = texture(this, t); if (tex) c.textures.set(tex, { w, h, levels, bytes: chain(w, h, levels) * bpp(f) * (t === 0x8513 ? 6 : 1), format: f.toString(16) }); });
  wrap("texStorage3D", function ([t, levels, f, w, h, d]) { const tex = texture(this, t); if (tex) c.textures.set(tex, { w, h, levels, bytes: chain(w, h, levels) * d * bpp(f), format: f.toString(16) }); });
  wrap("texImage2D", function (a) {
    const tex = texture(this, a[0]); if (!tex || a[1] !== 0) return;
    const s = a.length >= 9 ? { width: a[3], height: a[4] } : a[5];
    const w = s?.width ?? 0, h = s?.height ?? 0;
    c.textures.set(tex, { w, h, levels: 1, bytes: w * h * bpp(a[2]) * (TARGET(a[0]) === 0x8513 ? 6 : 1), format: a[2].toString(16) });
  });
  wrap("generateMipmap", function ([t]) { const e = c.textures.get(texture(this, t)); if (e && e.levels === 1 && !e.mipped) { e.mipped = true; e.bytes = Math.round(e.bytes * 4 / 3); } });
  wrap("deleteTexture", ([t]) => c.textures.delete(t));
  let rb = null;
  wrap("bindRenderbuffer", ([, r]) => { rb = r; });
  wrap("renderbufferStorage", ([, f, w, h]) => c.renderbuffers.set(rb, { w, h, bytes: w * h * bpp(f) }));
  wrap("renderbufferStorageMultisample", ([, s, f, w, h]) => c.renderbuffers.set(rb, { w, h, samples: s, bytes: w * h * bpp(f) * Math.max(1, s) }));
  wrap("deleteRenderbuffer", ([r]) => c.renderbuffers.delete(r));
  // An index buffer's binding belongs to the vertex array, so the buffer is noted per target as it is bound.
  const buf = new Map();
  wrap("bindBuffer", ([t, b]) => buf.set(t, b));
  wrap("bufferData", ([t, d]) => { const b = buf.get(t); if (b) c.buffers.set(b, typeof d === "number" ? d : d?.byteLength ?? 0); });
  wrap("deleteBuffer", ([b]) => c.buffers.delete(b));
  const drew = (mode, n, times = 1) => { c.draws++; if (mode === 4) c.triangles += (n / 3) * times; };
  wrap("drawArrays", ([m, , n]) => drew(m, n));
  wrap("drawElements", ([m, n]) => drew(m, n));
  wrap("drawArraysInstanced", ([m, , n, k]) => drew(m, n, k));
  wrap("drawElementsInstanced", ([m, n, , , k]) => drew(m, n, k));
  // Decoded images: counted until closed or collected.
  let n = 0;
  const gone = new FinalizationRegistry((id) => c.bitmaps.delete(id));
  const make = window.createImageBitmap, close = ImageBitmap.prototype.close, ids = new WeakMap();
  window.createImageBitmap = async (...a) => { const b = await make.apply(window, a), id = ++n; c.bitmaps.set(id, b.width * b.height * 4); ids.set(b, id); gone.register(b, id); return b; };
  ImageBitmap.prototype.close = function () { c.bitmaps.delete(ids.get(this)); return close.call(this); };
  // The scene, through React's own devtools hook: names for the textures, and the arrays kept in JavaScript.
  const roots = new Set();
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: (_, r) => roots.add(r), onCommitFiberUnmount: () => {} };
  window.__store = () => {
    let api;
    const visit = (f) => { for (; f && !api; f = f.sibling) { const p = f.memoizedProps; if (p?.value?.getState && p.value.getState()?.scene) api = p.value; visit(f.child); } };
    for (const r of roots) visit(r.current);
    return api?.getState();
  };
  window.__read = () => {
    const s = window.__store(), info = s.gl.info, sum = (m, f = (v) => v) => [...m.values()].reduce((a, v) => a + f(v), 0);
    const kept = new Map(), images = new Map();
    s.scene.traverse((o) => {
      const add = (a) => { const arr = a?.isInterleavedBufferAttribute ? a.data.array : a?.array; if (arr) kept.set(arr.buffer, arr.buffer.byteLength); };
      if (o.geometry) { Object.values(o.geometry.attributes).forEach(add); add(o.geometry.index); }
      add(o.instanceMatrix); add(o.instanceColor);
      for (const m of [o.material].flat()) if (m) for (const t of [...Object.values(m), ...Object.values(m.userData ?? {}), ...Object.values(m.uniforms ?? {}).map((u) => u?.value)]) {
        if (t?.isTexture && t.image?.width) images.set(t.source.uuid, { name: `${m.name || m.type}${t.name ? ` · ${t.name}` : ""}`, w: t.image.width, h: t.image.height });
      }
    });
    const big = [...c.textures.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 16).map((t) => `${t.w}x${t.h} ${(t.bytes / 1048576).toFixed(1)}`);
    return {
      frame: info.render.frame, draws: c.draws, triangles: c.triangles, geometries: info.memory.geometries, textures: info.memory.textures,
      textureBytes: sum(c.textures, (t) => t.bytes), targetBytes: sum(c.renderbuffers, (t) => t.bytes), bufferBytes: sum(c.buffers), bitmapBytes: sum(c.bitmaps), bitmaps: c.bitmaps.size,
      canvas: [s.gl.domElement.width, s.gl.domElement.height], keptArrayBytes: sum(kept), sceneTextures: [...images.values()], biggest: big, unknownFormats: c.unknown,
      outdoors: window.__wilds ? { chunks: window.__wilds.read().chunks, pending: window.__wilds.read().pending, animals: window.__wilds.read().animals.map((a) => a.kind) } : null,
    };
  };
};

// ------------------------------------------------------------------ the office and the page
let root = resolve(args.root ?? process.cwd()), office, browser, logs = "";
try {
  if (args.ref) {
    root = join(home, "build");
    await mkdir(root);
    execFileSync("git", ["archive", "-o", join(home, "ref.tar"), args.ref]);
    execFileSync("tar", ["-xf", join(home, "ref.tar"), "-C", root]);
    await symlink(resolve("node_modules"), join(root, "node_modules"));
    execFileSync("npm", ["run", "build"], { cwd: root, stdio: "ignore" });
  }
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const port = socket.address().port;
  await new Promise((r) => socket.close(r));
  assert.notEqual(port, 4870);
  const url = `http://localhost:${port}`;
  office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
    cwd: root,
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  office.child.stdout.on("data", (d) => { logs += d; });
  office.child.stderr.on("data", (d) => { logs += d; });
  let world;
  for (let i = 0; ; i++) {
    try { const r = await fetch(`${url}/api/world`); if (r.ok) { world = await r.json(); break; } } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal(world.agents.length, 0, "a scratch office must not see any live agents");

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(args.scale) });
  const page = await context.newPage();
  const errors = [], loaded = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", async (r) => {
    const path = new URL(r.url()).pathname;
    if (!path.startsWith("/assets/")) return;
    try { loaded.push({ file: path.split("/").pop(), bytes: (await r.body()).length }); } catch {}
  });
  await page.route("**/api/world", (route) => route.fulfill({ json: { ...world, agents, teams, herdr: "connected" } }));
  await page.addInitScript(init);
  const cdp = await context.newCDPSession(page), system = await browser.newBrowserCDPSession();
  await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
  const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  /** What the system says each of this browser's processes holds (MB). Only the ids this browser names itself. */
  const footprint = async () => {
    const { processInfo } = await system.send("SystemInfo.getProcessInfo"), by = {};
    for (const p of processInfo) if (p.type === "renderer" || p.type === "GPU") {
      try { by[p.type] = Math.max(by[p.type] ?? 0, Math.round(Number(execFileSync("ps", ["-o", "rss=", "-p", String(p.id)], { encoding: "utf8" })) / 1024)); } catch {}
    }
    return by;
  };
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__store?.()?.gl.info.render.frame > 5, null, { timeout: 60000 });

  const rows = [];
  for (const view of VIEWS.filter((v) => wantedViews.includes(v.name))) {
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 60000 });
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), view.pose);
    await page.waitForFunction(() => window.__wilds.read().pending === 0, null, { timeout: 60000 });
    // Past the pacer's linger and settling (8 s after the last motion), and any model asked for here.
    await delay(8500);
    // Twice: what the first one's finalizers let go of is collected by the second.
    for (let i = 0; i < 2; i++) { await cdp.send("HeapProfiler.collectGarbage"); await delay(150); }
    const heap = await cdp.send("Runtime.getHeapUsage");
    const a = await page.evaluate(() => window.__read()), before = await metrics(), t0 = performance.now();
    await delay(4000);
    const b = await page.evaluate(() => window.__read()), after = await metrics(), seconds = (performance.now() - t0) / 1000;
    const frames = Math.max(1, b.frame - a.frame), cpu = (after.TaskDuration - before.TaskDuration) * 1000, mb = (n) => Math.round(n / 104857.6) / 10;
    const row = {
      view: view.name, drawCalls: Math.round((b.draws - a.draws) / frames), triangles: Math.round((b.triangles - a.triangles) / frames), geometries: b.geometries, textures: b.textures,
      textureMB: mb(b.textureBytes), targetMB: mb(b.targetBytes), bufferMB: mb(b.bufferBytes), decodedImageMB: mb(b.bitmapBytes), decodedImages: b.bitmaps, keptArrayMB: mb(b.keptArrayBytes),
      heapMB: mb(heap.usedSize), arrayBufferMB: mb(heap.backingStorageSize ?? 0), cpuMsPerFrame: Math.round(cpu / frames * 100) / 100, cpuMsPerSecond: Math.round(cpu / seconds * 10) / 10, stillFps: Math.round(frames / seconds * 10) / 10,
      processMB: await footprint(), downloadedMB: mb(loaded.reduce((n, f) => n + f.bytes, 0)), models: loaded.filter((f) => f.file.endsWith(".glb")).map((f) => f.file.split("-")[0]),
      canvas: b.canvas, animals: b.outdoors?.animals, unknownFormats: b.unknownFormats,
    };
    await page.screenshot({ path: join(out, `${view.name}.png`) });
    console.log(JSON.stringify(row));
    // The file also names the big ones: what the scene's materials hold (512 px and up), and the largest allocations.
    rows.push({ ...row, allocations: b.biggest, bigTextures: b.sceneTextures.filter((t) => Math.max(t.w, t.h) >= 512).map((t) => `${t.name} ${t.w}x${t.h}`) });
  }
  assert.deepEqual(errors, []);
  const columns = ["view", "drawCalls", "triangles", "geometries", "textures", "textureMB", "targetMB", "bufferMB", "decodedImageMB", "keptArrayMB", "heapMB", "arrayBufferMB", "cpuMsPerFrame", "cpuMsPerSecond", "stillFps", "downloadedMB"];
  const table = [`| ${columns.join(" | ")} |`, `|${columns.map((_, i) => (i ? "---:" : "---")).join("|")}|`, ...rows.map((r) => `| ${columns.map((c) => r[c]).join(" | ")} |`)].join("\n");
  await writeFile(join(out, "cost.json"), JSON.stringify({ measured: args.ref ?? root, browser: browser.version(), viewport: "1440x900", scale: Number(args.scale), rows }, null, 2));
  await writeFile(join(out, "cost.md"), `${table}\n`);
  console.log(`\n${table}\n\nEvidence: ${out}`);
} finally {
  await browser?.close();
  await office?.stop();
  await rm(home, { recursive: true, force: true });
}
