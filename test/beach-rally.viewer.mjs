// Dev-only: the beach rally drawn headless before the beach region exists. Bundles
// test/beach-rally.viewer.tsx (the real <Rally> on a bare court) with esbuild, serves it from a
// free local port, and opens it in one headless Chromium (ANGLE Metal), which closes in finally.
// No office, no inbox data. Writes, under BEACH_RALLY_OUTPUT (default a temporary directory):
//   - <moment>.png: frames at chosen moments of the rally, on Playwright's fake clock
//   - sequence/NNN.png and sheet.png: a 10 fps frame sequence of one point and a contact sheet of it
//   - rally.webm: about 20 s of the rally in real time (Playwright's video)
//
//   [BEACH_RALLY_SEED=7] [PLAYWRIGHT_MODULE=…/playwright/index.mjs] node test/beach-rally.viewer.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { KIND, KIND_NAMES, makeRally } from "../src/ui/world/regions/beach/rally.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const seed = Number(process.env.BEACH_RALLY_SEED ?? 7);
const out = process.env.BEACH_RALLY_OUTPUT ?? (await mkdtemp(join(tmpdir(), "beach-rally-")));
await mkdir(join(out, "sequence"), { recursive: true });
const site = await mkdtemp(join(tmpdir(), "beach-rally-site-"));
const script = makeRally(seed);

await build({
  entryPoints: [new URL("./beach-rally.viewer.tsx", import.meta.url).pathname],
  bundle: true, format: "esm", jsx: "automatic", outfile: join(site, "viewer.js"), define: { "process.env.NODE_ENV": '"production"' }, logLevel: "error",
});
await writeFile(join(site, "index.html"), `<!doctype html><meta charset="utf-8"><style>html,body,#root{margin:0;height:100%;background:#9fc8e8}</style><div id="root"></div><script type="module" src="viewer.js"></script>`);
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  const file = path === "/" ? "index.html" : path.slice(1);
  if (!["index.html", "viewer.js"].includes(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "text/html" }).end(await readFile(join(site, file)));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
assert.notEqual(port, 4870);

const views = {
  broadcast: "cam=12.5,6,11&at=0,1.3,-0.5",
  baseline: "cam=1.5,4.2,-15.5&at=0,1.6,1",
  net: "cam=7.5,2.2,1.2&at=0,1.8,-1.5",
  // The sunbathers: a row behind the court's end (heads away from it) and a row beside it (heads to +x).
  sun: "cam=-2.2,3.4,17.6&at=0.2,0.4,11.4",
  sunSide: "cam=12.6,2.8,-3.2&at=8,0.4,0.5",
  sunClose: "cam=-0.9,1.6,13.4&at=-1.2,0.45,11.6",
};
// Moments worth a frame: the first of each kind of touch, a little after contact so the ball has left the hand.
const moment = (kind, after = 0, nth = 0) => script.contacts.filter((c) => c.kind === kind)[nth]?.t + after;
const firstPlayer = (kind) => script.contacts.find((c) => c.kind === kind)?.player;
const moments = [
  ["serve", moment(KIND.serve, -0.08), "baseline"],
  ["pass", moment(KIND.pass, 0), "broadcast"],
  ["set", moment(KIND.set, 0.02), "net"],
  ["spike", moment(KIND.attack, 0), "broadcast"],
  ["spike-net", moment(KIND.attack, 0.05), "net"],
  ["dig", moment(KIND.dig, 0) || moment(KIND.dive, 0.1), "broadcast"],
  ["dive", moment(KIND.dive, 0.25) || moment(KIND.attack, 1.2), "broadcast"],
  ["sunbathers", 2, "sun"],
  ["sunbathers-side", 3, "sunSide"],
  ...[4, 8, 12].map((t, i) => [`sunbathers-close-${i + 1}`, t, "sunClose"]),
].filter(([, t]) => Number.isFinite(t));

let browser;
const errors = [];
try {
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  // Frames on a fake clock: the rally reads performance.now(), so stepping the clock steps the rally.
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.clock.install({ time: new Date("2026-06-01T15:00:00Z").getTime() });
  // One page per view; within it, step forward to each moment in time order.
  const byView = {};
  for (const [name, t, view] of moments) (byView[view] ??= []).push([name, t]);
  const frames = {};
  for (const [view, list] of Object.entries(byView)) {
    await page.goto(`http://127.0.0.1:${port}/?seed=${seed}&${views[view]}`);
    await page.waitForFunction(() => document.querySelector("canvas") !== null);
    await page.clock.runFor(300);
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 5000);
    for (const [name, t] of list.sort((a, b) => a[1] - b[1])) {
      const now = await page.evaluate(() => performance.now() / 1000);
      const at = now % script.duration;
      let wait = t - at;
      if (wait < 0) wait += script.duration;
      await page.clock.runFor(Math.max(1, Math.round(wait * 1000)));
      const real = (await page.evaluate(() => performance.now() / 1000)) % script.duration;
      await page.screenshot({ path: join(out, `${name}.png`) });
      frames[name] = { view, rallyTime: Number(real.toFixed(3)), wanted: Number(t.toFixed(3)) };
      console.log(name, JSON.stringify(frames[name]));
    }
  }
  // A 10 fps sequence of the first point, from the serve's toss until the ball lands, from the broadcast view.
  const start = script.points[0].tServe - 1.2, end = script.landings[0].t + 1.2;
  await page.goto(`http://127.0.0.1:${port}/?seed=${seed}&${views.broadcast}`);
  await page.waitForFunction(() => document.querySelector("canvas") !== null);
  await page.clock.runFor(300);
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 5000);
  {
    const now = (await page.evaluate(() => performance.now() / 1000)) % script.duration;
    let wait = start - now;
    if (wait < 0) wait += script.duration;
    await page.clock.runFor(Math.round(wait * 1000));
  }
  const sequence = [];
  for (let i = 0, t = start; t <= end; i++, t += 0.1) {
    const name = `sequence/${String(i).padStart(3, "0")}.png`;
    await page.screenshot({ path: join(out, name) });
    sequence.push(name);
    await page.clock.runFor(100);
  }
  // A contact sheet: every third frame of the sequence, 4 across, at half size.
  const picks = sequence.filter((_, i) => i % 3 === 0).slice(0, 24);
  const images = await Promise.all(picks.map(async (n) => `data:image/png;base64,${(await readFile(join(out, n))).toString("base64")}`));
  const sheet = await page.evaluate(async (images) => {
    const load = (src) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = src; });
    const imgs = await Promise.all(images.map(load));
    const w = 640, h = 360, cols = 4, rows = Math.ceil(imgs.length / cols);
    const c = new OffscreenCanvas(w * cols, h * rows), g = c.getContext("2d");
    imgs.forEach((img, i) => { g.drawImage(img, (i % cols) * w, Math.floor(i / cols) * h, w, h); g.fillStyle = "#000a"; g.fillRect((i % cols) * w, Math.floor(i / cols) * h, 70, 24); g.fillStyle = "#fff"; g.font = "16px sans-serif"; g.fillText(`${(i * 0.3).toFixed(1)} s`, (i % cols) * w + 8, Math.floor(i / cols) * h + 17); });
    const blob = await c.convertToBlob({ type: "image/png" });
    return await new Promise((r) => { const f = new FileReader(); f.onload = () => r(String(f.result).split(",")[1]); f.readAsDataURL(blob); });
  }, images);
  await writeFile(join(out, "sheet.png"), Buffer.from(sheet, "base64"));
  await context.close();

  // About 20 s in real time, as a video.
  const video = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, recordVideo: { dir: out, size: { width: 1280, height: 720 } } });
  const vpage = await video.newPage();
  vpage.on("pageerror", (e) => errors.push(e.message));
  await vpage.goto(`http://127.0.0.1:${port}/?seed=${seed}&${views.broadcast}`);
  await vpage.waitForTimeout(20000);
  const videoPath = await vpage.video().path();
  await video.close();
  await rename(videoPath, join(out, "rally.webm"));

  assert.deepEqual(errors, []);
  const contacts = script.contacts.map((c) => `${c.t.toFixed(2)} ${KIND_NAMES[c.kind]} by ${c.player}`);
  await writeFile(join(out, "rally.json"), JSON.stringify({ seed, duration: script.duration, browser: await browser.version(), frames, sequence: { start, end, frames: sequence.length }, points: script.points, landings: script.landings, contacts, firstSpiker: firstPlayer(KIND.attack) }, null, 2));
  console.log(`Output: ${out}`);
} finally {
  await browser?.close();
  await new Promise((r) => server.close(r));
  await rm(site, { recursive: true, force: true });
}
