// Clicking a team opens its panel and leaves the eagle where it is; "Go there" is what flies it to the bay.
// Headless, in a scratch office started through the scratch launcher (temp HOME, free port, no integrations).
// WILDS_OUTPUT names where the screenshots go.
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "inbox-team-stay-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.WILDS_OUTPUT ?? await mkdtemp(join(tmpdir(), "team-stay-"));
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
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  const made = await fetch(`${url}/api/world/teams`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Stay Put", purpose: "A team to click", standing: true }) });
  assert.ok(made.ok, await made.text());
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const errors = [], missing = [];
  page.on("response", (r) => { if (r.status() >= 400) missing.push(r.url()); });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
  const read = async () => (await page.evaluate(() => window.__wilds.read())).position;
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  const moved = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  // Out the front door and some way over the lawn: well away from the hall.
  await page.getByRole("button", { name: "Front door ↗" }).click();
  await delay(2200);
  await page.keyboard.down("Shift"); await page.keyboard.down("ArrowUp");
  await page.waitForFunction(() => window.__wilds.read().position[2] >= 60, null, { timeout: 30000 });
  await page.keyboard.up("ArrowUp"); await page.keyboard.up("Shift");
  await delay(1500);
  const before = await read();
  await shot("1-outdoors-before");

  await page.locator("button.team-go", { hasText: "Stay Put" }).click();
  await page.locator(".chat-panel .team-title", { hasText: "Stay Put" }).waitFor();
  // Long enough for any fly (a fly takes a couple of seconds).
  await delay(4000);
  const after = await read();
  await shot("2-team-open-eagle-stayed");
  assert.ok(moved(before, after) < 0.5, `the eagle moved ${moved(before, after)} m when a team was clicked: ${before} -> ${after}`);

  await page.getByRole("button", { name: "Go there" }).click();
  await delay(5000);
  const there = await read();
  await shot("3-after-go-there");
  assert.ok(moved(before, there) > 20, `Go there should fly to the bay: ${before} -> ${there}`);
  // A scratch office has no /api/machine; that 404 is not about teams.
  assert.deepEqual(missing.filter((u) => !u.endsWith("/api/machine")), []);
  assert.deepEqual(errors.filter((e) => !e.includes("404")), []);
  console.log(JSON.stringify({ before, after, there }));
} finally {
  await browser?.close();
  await stop();
}
