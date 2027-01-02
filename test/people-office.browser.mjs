// The office's people in the built office, headless, where they work, sit, walk, talk, train and play, to compare a build
// before a change with one after it. The office is made up (23 or more agents, no real session): a scratch home, a free
// port, nothing live. Build first.
//
//   PEOPLE_OUTPUT=<dir> [WILDS_OFFICE_ROOT=<built checkout>] [PEOPLE_SPOTS=desk,sofa] node test/people-office.browser.mjs
//
// PEOPLE_COST=1 measures instead: the GPU's and the page's milliseconds a frame (run alone).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.PEOPLE_OUTPUT ?? mkdtempSync(join(tmpdir(), "people-office-"));
mkdirSync(out, { recursive: true });
const root = process.env.WILDS_OFFICE_ROOT ?? process.cwd(), only = process.env.PEOPLE_SPOTS?.split(",");
const home = mkdtempSync(join(tmpdir(), "inbox-people-office-"));
Object.assign(process.env, { HOME: home, INBOX_DATA_DIR: join(home, "data"), HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" });
const { openDatabase } = await import("../src/server/db.ts");
const { Inbox } = await import("../src/server/inbox.ts");
const { createInboxServer } = await import("../src/server/http.ts");
const db = openDatabase(join(home, "inbox.sqlite")), inbox = new Inbox(db, join(home, "files"), { available: () => false, forSession: () => null, resolvePane: () => null });
const NAMES = ["Ada", "Omar", "Freja", "Tom", "Mei", "Kofi", "Nora", "Hugo", "Ingrid", "Kwame", "Iris", "Milo", "Greta", "Raden", "Clara", "Tane", "Hanna", "Dawit", "Edith", "Femi", "Astrid", "Keanu", "Lam", "Vera", "Otto", "Selma", "Juma", "Gina", "Theo", "Elsa", "Bea", "Arun", "Cleo", "Dimitri", "Edna", "Emil", "Flora", "Hemi", "Inga", "Ivan", "Jade", "Karl", "Kenji", "Lars", "Ada 2", "Omar 2"];
const team = (id, name) => ({ id, name, purpose: "", standing: true, path: null, worktrees: [], branch: null, handsTo: null, createdAt: "", status: "idle", blockedBy: [] });
const teams = [team("one", "Paint"), team("two", "Wood")];
// Fourteen at work in two rooms, two of them with helpers, and the rest idle: in the lounge, the gym, at the table and in the garden.
const agents = NAMES.map((name, i) => ({ id: `someone-${i}`, identity: `someone-${i}`, name, harness: "manual", cwd: null, project: null, branch: null, status: i < 14 ? "working" : "idle", title: null, paneId: null, taskIds: [], teamId: i < 7 ? "one" : i < 14 ? "two" : i < 22 ? "one" : "two", role: i === 0 || i === 7 ? "lead" : "member", waitingOnYou: false, doing: null, helpers: i === 1 || i === 8 ? [0, 1, 2].map((k) => ({ id: `help-${i}-${k}`, type: "reviewer", startedAt: "" })) : [], model: null, sessionName: null, ran: true }));
// One holds up a card: they wait for an answer.
const asks = inbox.submit({ session: { harness: "manual", sessionId: "asks" }, project: { name: "Paint", root: join(home, "paint") }, task: { title: "Sky", objective: "A blue sky" }, item: { key: "sky", type: "decide", title: "Which blue?", request: "The sky is next.", options: ["Light", "Deep"].map((l) => `${l}: what changes, what you get, what it costs, and whether it can be undone`) } });
agents[9].taskIds = [asks.taskId];
const state = { teams, agents, messages: [], withFounder: [], work: [], repositories: [], herdr: "unavailable" };
const world = { state: () => state, snapshot: () => state, reconcile: () => {}, invalidate: () => {}, react: async () => {}, onChange: () => {} };
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
assert.notEqual(port, 4870);
const server = createInboxServer(inbox, null, { port, staticDir: join(root, "dist"), world });
await new Promise((r) => server.listen(port, "127.0.0.1", r));
/** Ten seconds of a still view: frames drawn and the page's own milliseconds; then the GPU's for sixty frames, each alone. */
async function cost(page) {
  await page.waitForTimeout(4000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const read = async () => ({ task: (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "TaskDuration").value, frames: await page.evaluate(() => window.__office().store.gl.info.render.frame) }), drawn = new Map();
  const a = await read();
  await page.waitForTimeout(10_000);
  const b = await read(), gpu = [];
  for (let i = 0; i < 60; i++) {
    const [ns, calls, triangles] = await page.evaluate(async () => {
      const { store } = window.__office(), gl = store.gl.getContext(), ext = gl.getExtension("EXT_disjoint_timer_query_webgl2"), q = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      store.advance(performance.now());
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      const { calls, triangles } = store.gl.info.render;
      for (let k = 0; k < 100 && !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE); k++) await new Promise((r) => setTimeout(r, 5));
      return [gl.getQueryParameter(q, gl.QUERY_RESULT), calls, triangles];
    });
    drawn.set(calls, triangles);
    gpu.push(ns / 1e6);
  }
  await cdp.detach();
  gpu.sort((x, y) => x - y);
  // Some frames also draw the shadows anew: the frame with the fewest calls, and the one with the most.
  const by = [...drawn].sort((x, y) => x[0] - y[0]), [least, most] = [by[0], by.at(-1)];
  const round = (x) => Math.round(x * 100) / 100;
  return { framesPerSecond: round((b.frames - a.frames) / 10), pageMsPerSecond: round((b.task - a.task) * 100), pageMsPerFrame: round(((b.task - a.task) * 1000) / (b.frames - a.frames)), gpuMs: round(gpu[30]), gpuP90: round(gpu[54]), calls: least[0], triangles: least[1], withShadows: { calls: most[0], triangles: most[1] } };
}

/** Somebody walks over with a folder and says something, and you say something to somebody beside them; waits till they stand there. */
async function said(page) {
  const message = (id, kind, from, to, text) => ({ id, kind, fromAgentId: from, teamId: null, text, images: [], workId: null, createdAt: new Date().toISOString(), deliveries: [{ id, agentId: to, state: "delivered" }], toFounder: false });
  state.messages = [message("m1", "handoff", "someone-5", "someone-3", "The frame is ready for you")];
  world.onChange("world");
  await page.waitForFunction(() => {
    const at = (id) => window.__office().store.scene.getObjectByName(`avatar:${id}`).position, a = at("someone-5"), b = at("someone-3");
    return Math.hypot(a.x - b.x, a.z - b.z) < 0.9;
  }, null, { timeout: 30_000 });
  state.messages = [message("m2", "instruction", null, "someone-3", "Thank you both"), ...state.messages];
  world.onChange("world");
}

let browser;
try {
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const measuring = !!process.env.PEOPLE_COST;
  const page = await browser.newPage({ viewport: measuring ? { width: 1728, height: 1080 } : { width: 1280, height: 800 }, deviceScaleFactor: measuring ? 2 : 1 }), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
  await page.addInitScript(() => {
    window.__roots = new Set();
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: (_, r) => window.__roots.add(r), onCommitFiberUnmount: () => {} };
    window.__office = () => {
      let store, view, plan;
      const who = new Map();
      const visit = (f) => {
        for (; f; f = f.sibling) {
          const p = f.memoizedProps;
          if (p?.plan?.rooms) plan = p.plan;
          if (p?.value?.getState && p.value.getState()?.scene && !store) store = p.value.getState();
          if (p?.agent && p?.spot) who.set(p.agent.id, { id: p.agent.id, name: p.agent.name, status: p.agent.status, spot: p.spot, craft: p.craft ?? null });
          if (p?.placement?.regular) who.set(p.placement.regular.id, { id: p.placement.regular.id, name: p.placement.regular.name, status: "regular", act: p.placement.act, spot: p.placement.spot });
          for (let h = f.memoizedState; h && typeof h === "object"; h = h.next) { const v = h.memoizedState?.current; if (v && typeof v.eye === "number" && typeof v.yaw === "number") view = v; }
          visit(f.child);
        }
      };
      for (const r of window.__roots) visit(r.current);
      return { store, view, plan, who: [...who.values()] };
    };
  });
  await page.goto(`http://localhost:${port}/#/world`);
  await page.waitForFunction(() => window.__office().store && window.__office().view && window.__office().who.length > 20, null, { timeout: 60_000 });
  // Only the office itself in the picture.
  await page.addStyleTag({ content: "body *:has(canvas) > *:not(:has(canvas)):not(canvas) { visibility: hidden !important }" });
  await page.waitForTimeout(5000);
  const everyone = await page.evaluate(() => window.__office().who.map(({ spot, ...w }) => ({ ...w, zone: spot.zone, pos: spot.pos, facing: spot.facing, pose: spot.pose ?? null, sit: !!spot.sit, gym: spot.gym ?? null, game: spot.game?.kind ?? null, pingpong: spot.pingpong ?? null, stroll: !!spot.stroll?.length })));
  const first = (f) => everyone.find(f), places = {};
  const near = (name, w, distance = 1.5, turn = 0.6, pitch = -0.52, lift = 0) => { if (w) places[name] = { w, distance, turn, pitch, lift }; };
  for (const c of ["woodwork", "painting", "pottery", "sculpture", "woodturning"]) near(c, first((w) => w.craft === c && w.status === "working" && w.zone === "team"), 1.5, 1.2);
  near("room", first((w) => w.craft && w.status === "working"), 5, 0.5, -0.45, 0.05);
  near("helpers", first((w) => w.id === "someone-1"), 3.6, 2.6);
  near("card", first((w) => w.id === "someone-9"), 2.2, 0.5);
  near("talk", first((w) => w.id === "someone-3"), 2.6, 0.5);
  near("sofa", first((w) => w.sit && w.zone === "lounge"));
  near("bench", first((w) => w.sit && w.zone === "garden"));
  for (const p of ["look", "pick", "watch", "chat", "stretch"]) near(p, first((w) => w.pose === p));
  near("stroll", first((w) => w.stroll), 3.5, 0.9);
  for (const s of ["platform", "rack", "bench", "pullup"]) near(`gym-${s}`, first((w) => w.gym === s), 3.2, 0.7);
  for (const a of ["cooler", "sit", "stretch", "watch"]) near(`regular-${a}`, first((w) => w.act === a), 3);
  near("pingpong", first((w) => w.pingpong !== null), 4.2, 0.7);
  for (const g of ["pool", "darts"]) near(g, first((w) => w.game === g), 3);
  console.log(Object.keys(places).join(" "));
  for (const [name, { w, distance, turn, pitch, lift }] of Object.entries(places)) {
    if (only && !only.includes(name)) continue;
    // Strollers and players are where they are now, not where they started.
    const moved = await page.evaluate((id) => { const g = window.__office().store.scene.getObjectByName(`avatar:${id}`); return g ? { pos: [g.position.x, g.position.z], yaw: g.rotation.y } : null; }, w.id);
    const pos = moved?.pos ?? w.pos, a = (moved?.yaw ?? w.facing) + turn, x = pos[0] + Math.sin(a) * distance, z = pos[1] + Math.cos(a) * distance;
    await page.evaluate((v) => { const s = window.__office(); Object.assign(s.view, v); s.store.invalidate(); }, { x, z, yaw: Math.atan2(pos[0] - x, z - pos[1]) + 0.24, pitch, lift, fov: 42 });
    if (measuring) { console.log(name, JSON.stringify(await cost(page))); continue; }
    if (name === "talk") await said(page);
    for (let i = 0; i < (process.env.PEOPLE_TIMES ?? 1); i++) {
      await page.waitForTimeout(i ? 700 : 1300);
      await page.screenshot({ path: join(out, `${name}${i || ""}.png`) });
    }
    console.log(name, w.name, JSON.stringify(await page.evaluate(() => { const i = window.__office().store.gl.info.render; return { calls: i.calls, triangles: i.triangles }; })));
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  db.close();
  rmSync(home, { recursive: true, force: true });
}
