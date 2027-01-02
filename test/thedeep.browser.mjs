// The deep in the built UI, headless: a jump to it from the Areas menu, its views and what they cost, then a swim with
// real keys from the way in, past the bow, through the break and the gun deck, down to the chimneys and across to the
// bones. Asserted: everything loads and shows, each view within its budget, the swimmer and the camera never in the rock
// or the wreck, all let go again on the surface. Build first. Films the swim unless DEEP_FILM=0.
//
//   DEEP_OUTPUT=<dir> [PLAYWRIGHT_MODULE=<playwright/index.mjs>] node test/thedeep.browser.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { distance } from "../src/ui/world/regions/deep/network.ts";
import { at, BOW, STERN } from "../src/ui/world/regions/the-deep/plan.ts";
import { axes } from "../src/ui/world/regions/the-deep/solids.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.DEEP_OUTPUT ?? (await mkdtemp(join(tmpdir(), "thedeep-output-")));
await mkdir(out, { recursive: true });
const film = process.env.DEEP_FILM !== "0", W = Number(process.env.DEEP_WIDTH ?? 1280), H = Number(process.env.DEEP_HEIGHT ?? 720);
const home = await mkdtemp(join(tmpdir(), "inbox-thedeep-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const { child, stop } = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
child.stdout.on("data", (d) => { logs += d; });
child.stderr.on("data", (d) => { logs += d; });
const aboard = (part, x, y, z) => { const p = part === "stern" ? STERN : BOW, o = at(p.u, p.v, p.h), [X, Y, Z] = axes(p), l = x - (part === "stern" ? -14 : 15); return [0, 1, 2].map((k) => [o.x, o.y, o.z][k] + X[k] * l + Y[k] * y + Z[k] * z); };
const spot = (u, v, h) => { const p = at(u, v, h); return [p.x, p.y, p.z]; };
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: Number(process.env.DEEP_RATIO ?? 1), ...(film ? { recordVideo: { dir: out, size: { width: W, height: H } } } : {}) });
  const page = await context.newPage(), errors = [], warned = [], began = Date.now();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); else if (/THREE|WebGL/.test(m.text())) warned.push(`${Date.now() - began} ms: ${m.text()}`); });
  await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 60000 });
  const swim = () => page.evaluate(() => ({ ...window.__wilds.swim(), mounted: window.__wilds["mounted:the-deep"]() })), cost = () => page.evaluate(() => { const { calls, triangles } = window.__wilds.read(); return { calls, triangles }; });
  const results = { views: {} };
  // Frames' own gaps from here on.
  await page.evaluate(() => { window.__gaps = []; window.__long = []; let last = 0; const tick = (now) => { if (last) { window.__gaps.push(now - last); if (now - last > 40) window.__long.push([last, now - last]); } last = now; requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
  const gaps = (from = 0) => page.evaluate((n) => { const g = window.__gaps.slice(n).sort((a, b) => a - b); return { frames: g.length, median: g[g.length >> 1], p99: g[Math.floor(g.length * 0.99)], most: g.at(-1), from: window.__gaps.length }; }, from);
  const view = async (name) => { const c = await cost();
    // The GPU's own time, standing still: only when asked for, with nothing else running.
    if (process.env.DEEP_GPU) { await page.evaluate(() => window.__wilds.gpu(true)); await delay(1500); const g = (await page.evaluate(() => window.__wilds.gpu())) ?? []; g.sort((a, b) => a - b); c.gpu = g[g.length >> 1]; c.gpu95 = g[Math.floor(g.length * 0.95)]; }
    results.views[name] = c; await page.screenshot({ path: join(out, `${name}.png`) }); return c; };

  assert.equal((await swim()).mounted, false, "nothing of the deep on the grass");
  // The jump itself redraws the land's pieces, whichever world it goes to: DEEP_FIRST=<another world> jumps there first, and leaves the deep's own loading.
  for (const to of [process.env.DEEP_FIRST, "The deep"].filter(Boolean)) {
    const since = (await gaps()).from, t0 = await page.evaluate(() => performance.now());
    await page.getByRole("button", { name: /Areas/ }).first().click();
    await page.getByText(to, { exact: true }).first().click();
    await delay(8000);
    results[`jump to ${to}`] = { ...(await gaps(since)), long: await page.evaluate((t) => window.__long.filter((l) => l[0] > t).map(([at, ms]) => [Math.round(at - t), Math.round(ms)]), t0) };
  }
  await page.waitForFunction(() => window.__wilds["mounted:the-deep"](), null, { timeout: 20000 });
  await delay(1000);
  assert.equal((await swim()).space, "the-deep");
  await view("1-arrival");

  const held = new Set();
  const keys = async (want) => {
    for (const k of [...held]) if (!want.has(k)) { await page.keyboard.up(k); held.delete(k); }
    for (const k of want) if (!held.has(k)) { await page.keyboard.down(k); held.add(k); }
  };
  const wrap = (v) => Math.atan2(Math.sin(v), Math.cos(v));
  await page.mouse.click(W / 2, H / 2);
  const way = [
    ["2-the-bow", spot(20, -9, 15), true], ["3-along-the-hull", spot(6.5, 2, 13), true], ["4-the-break", aboard("stern", 3.5, 8.9, 0.5)], ["5-the-gun-deck", aboard("stern", -3, 8.8, 2)], ["", aboard("stern", -9.5, 8.6, 1)],
    ["6-the-hold", aboard("stern", -10, 4.4, -0.5)], ["7-out-of-the-hole", aboard("stern", -11.5, 3.9, -9)], ["8-the-trench", spot(-3, -1, -2)], ["9-the-chimneys", spot(-5, -6, -4)], ["", spot(1, -12, 3)], ["10-the-bones", spot(13, -18.5, 4)], ["11-across", spot(4, -21, 7)],
  ];
  results.jumped = Date.now() - began;
  // The film shows the water, not the office's panels.
  if (film) await page.evaluate(() => { const c = [...document.querySelectorAll("canvas")].sort((a, b) => b.width * b.height - a.width * a.height)[0]; for (let o = c; o !== document.body; o = o.parentElement) for (const s of o.parentElement.children) if (s !== o) s.style.visibility = "hidden"; });
  results.start = (Date.now() - began) / 1000;
  const first = (await gaps()).from, trail = [];
  let least = Infinity;
  for (const [name, to, fast] of way) {
    for (const until = Date.now() + 30000; ;) {
      const s = await swim(), d = to.map((v, k) => v - s.at[k]), far = Math.hypot(...d);
      trail.push([...s.at, ...s.eye].map((v) => +v.toFixed(2)));
      assert.ok(Date.now() < until, `held up before ${name}, ${far.toFixed(1)} m short: ${JSON.stringify(trail.at(-1))}`);
      least = Math.min(least, distance(...s.eye), distance(...s.at));
      if (far < 1.7) break;
      const flat = Math.hypot(d[0], d[2]), yaw = flat < 1 ? 0 : wrap(Math.atan2(d[0], -d[2]) - Math.atan2(s.nose[0], -s.nose[2])), pitch = Math.max(-0.9, Math.min(0.9, Math.asin(d[1] / far))) - Math.asin(Math.max(-1, Math.min(1, s.nose[1])));
      const want = new Set();
      if (Math.abs(yaw) > 0.07) want.add(yaw > 0 ? "KeyD" : "KeyA");
      if (Math.abs(pitch) > 0.07) want.add(pitch > 0 ? "KeyW" : "KeyS");
      if (Math.abs(yaw) < 0.5 && Math.abs(pitch) < 0.45) { want.add("ArrowUp"); if (far > 8 && fast) want.add("ShiftLeft"); }
      await keys(want);
      await delay(30);
    }
    if (name) { if (!film) await keys(new Set()); await view(name); }
  }
  await keys(new Set());
  results.swim = await gaps(first);
  results.least = least;
  await writeFile(join(out, "thedeep.json"), JSON.stringify({ ...results, trail, errors, warned }, null, 1));
  console.log(JSON.stringify(results, null, 1), errors);
  assert.ok(least > 0.25, `in free water all the way: ${least}`);
  for (const [name, c] of Object.entries(results.views)) assert.ok(c.calls <= 120 && c.triangles <= 250000, `${name}: ${c.calls} calls, ${c.triangles} triangles`);
  // Back on the grass it is all let go.
  await page.evaluate(() => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: { x: 0, z: 30, yaw: 0 } })));
  await page.waitForFunction(() => !window.__wilds["mounted:the-deep"](), null, { timeout: 40000 });
  assert.deepEqual(errors, []);
  const video = page.video();
  await context.close();
  if (video) await rename(await video.path(), join(out, "thedeep.webm"));
  console.log(`Frames and film: ${out}`);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
