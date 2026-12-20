// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs LIFT_MUSIC_OUTPUT=/dir node test/lift-music.viewer.mjs
// Records the chairlift tune to WAV files you can listen to: its first 30 s and one whole loop, each
// rendered offline by the office's own synth (src/ui/world/audio/) in headless Chromium. No office,
// no service: Vite serves the page on a free port (never 4870). Writes the two WAVs and levels.json;
// asserts the sound is neither silent nor clipping and never drops out. Named .viewer.mjs, not
// .browser.mjs: it starts no office at all, which test/browser-scratch-guard.test.ts asks of every
// browser script.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as freePort } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LOOP } from "../src/ui/world/audio/liftTune.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const { createServer } = await import("vite");
const repo = fileURLToPath(new URL("..", import.meta.url));
const out = process.env.LIFT_MUSIC_OUTPUT ?? join(tmpdir(), "lift-music");
await mkdir(out, { recursive: true });
const socket = freePort();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const server = await createServer({ configFile: false, root: repo, logLevel: "error", server: { port, strictPort: true, host: "127.0.0.1", hmr: false } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${port}/test/lift-music.viewer.html`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 30000 });
  const levels = {};
  for (const [name, seconds] of [["lift-music-30s", 30], ["lift-music-loop", Math.ceil(LOOP)]]) {
    const r = await page.evaluate((s) => window.__render(s), seconds);
    await writeFile(join(out, `${name}.wav`), Buffer.from(r.base64, "base64"));
    levels[name] = { seconds: r.seconds, sampleRate: r.sampleRate, peak: +r.peak.toFixed(3), rms: +r.rms.toFixed(4), perSecondRms: r.perSecond.map((x) => +x.toFixed(3)) };
    assert.ok(r.peak > 0.2, `${name} is not silent (peak ${r.peak})`);
    assert.ok(r.peak <= 1, `${name} does not clip (peak ${r.peak})`);
    assert.ok(r.perSecond.every((x) => x > 0.005), `${name} never drops out`);
  }
  await writeFile(join(out, "levels.json"), JSON.stringify(levels, null, 1));
  assert.deepEqual(errors, [], "no console errors");
  console.log(JSON.stringify(Object.fromEntries(Object.entries(levels).map(([k, v]) => [k, { seconds: v.seconds, peak: v.peak, rms: v.rms }])), null, 1));
} finally {
  await browser?.close();
  await server.close();
}
