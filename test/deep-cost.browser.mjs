// What the underwater views cost the GPU, in the built UI, headless: milliseconds a frame drawn flat
// out (window.__wilds.flatOut, ?wildsMeasure=1) at 1728x1080 with 1.5 pixels to a point, and a
// picture of each. Build first, and let nothing else use the GPU meanwhile.
//
//   DEEP_OUTPUT=<dir> [PLAYWRIGHT_MODULE=<playwright/index.mjs>] [VIEWS=tunnel,atlantis] node test/deep-cost.browser.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.DEEP_OUTPUT ?? (await mkdtemp(join(tmpdir(), "deep-cost-")));
await mkdir(out, { recursive: true });
const home = await mkdtemp(join(tmpdir(), "inbox-deep-"));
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
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const context = await browser.newContext({ viewport: { width: 1728, height: 1080 }, deviceScaleFactor: 1.5 });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
  await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 60000 });
  const VIEWS = {
    tunnel: { x: -58, z: -144, yaw: 2.8, pitch: -0.12, under: -28 },
    shaft: { x: 2, z: 103, yaw: 0, pitch: -0.5, under: -15 },
    pond: { x: 2, z: 110, yaw: 0, pitch: -0.2, under: -5.3 },
    atlantis: { x: 80, z: 112, yaw: 1.6, pitch: -0.12, under: -35 },
    wall: { x: 60, z: 112, yaw: -1.6, pitch: -0.12, under: -45 },
    glow: { x: 101, z: -102, yaw: 2.25, pitch: 0.1, under: -29 },
    deep: { x: -46, z: 92, yaw: -2.1, pitch: -0.2, under: -80 },
  };
  for (const name of (process.env.VIEWS ?? Object.keys(VIEWS).join()).split(",")) {
    await page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), VIEWS[name]);
    await delay(9000);
    await page.screenshot({ path: join(out, `cost-${name}.png`) });
    const { ms, pixels, calls, triangles } = await page.evaluate(() => window.__wilds.flatOut());
    console.log(`${name.padEnd(9)} ${ms.toFixed(1)} ms  ${pixels.join("x")}  ${calls} calls  ${triangles} triangles`);
  }
  assert.deepEqual(errors, []);
  console.log(`Pictures: ${out}`);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
