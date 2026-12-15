// Regenerates the demo agent's finding media from orbit.js: a still (orbit-centre.png, the star drawn in the middle with
// the focus ringed), a short loop (orbit-centre.webm, one orbit of the bug), and the fix's still (orbit-focus.png).
// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/demo-assets/marker-cards/generate.mjs
// Headless only; writes beside this file. Original drawings, no third-party material.
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const page = (focus, ghost, label, animate) => `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#0b1020}canvas{display:block}</style>
<canvas id="c" width="640" height="360"></canvas><script type="module">import { drawOrbit } from "./orbit.js";
const c = document.getElementById("c"); const t0 = performance.now();
const go = () => { drawOrbit(c, { t: ${animate} ? ((performance.now() - t0) / 4000) % 1 : 0.18, focus: "${focus}", ghost: ${ghost}, label: ${JSON.stringify(label)} }); if (${animate}) requestAnimationFrame(go); };
go(); window.drawn = true;</script>`;
const pages = {
  "/centre.html": page("centre", true, "Now: the star sits at the centre, not at a focus", false),
  "/centre-loop.html": page("centre", true, "One orbit as drawn now: the planet speeds up and slows down around nothing", true),
  "/focus.html": page("focus", false, "Fixed: the star at the left focus", false),
};
const server = createServer(async (req, res) => {
  if (req.url === "/orbit.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(await readFile(join(here, "orbit.js"))); }
  const body = pages[req.url ?? ""];
  res.writeHead(body ? 200 : 404, { "content-type": "text/html" }); res.end(body ?? "");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
const videos = await mkdtemp(join(tmpdir(), "marker-cards-video-"));
try {
  const still = await browser.newPage({ viewport: { width: 640, height: 360 } });
  for (const [path, out] of [["/centre.html", "orbit-centre.png"], ["/focus.html", "orbit-focus.png"]]) {
    await still.goto(base + path); await still.waitForFunction(() => window.drawn);
    await writeFile(join(here, out), await still.locator("#c").screenshot());
  }
  await still.close();
  const context = await browser.newContext({ viewport: { width: 640, height: 360 }, recordVideo: { dir: videos, size: { width: 640, height: 360 } } });
  const loop = await context.newPage();
  await loop.goto(base + "/centre-loop.html"); await loop.waitForFunction(() => window.drawn);
  await loop.waitForTimeout(4300);
  const video = loop.video();
  await loop.close(); await context.close();
  await rename(await video.path(), join(here, "orbit-centre.webm"));
} finally {
  await browser.close();
  server.close();
  await rm(videos, { recursive: true, force: true });
}
console.log("wrote orbit-centre.png, orbit-focus.png and orbit-centre.webm");
