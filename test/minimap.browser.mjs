// The map in the built office, headless, in a scratch office of its own (temporary HOME, free port, no
// integrations): the small map follows the founder's animal by transform alone and stands still with it,
// the large one opens on his layer, switches, closes three ways with focus back on the small one, goes
// to a place by the Areas' own way, and the keys that fly still fly. Build first.
//
//   MINIMAP_OUTPUT=<dir> [PLAYWRIGHT_MODULE=<playwright/index.mjs>] node test/minimap.browser.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { craftsWorld } from "./crafts-world.fixture.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.MINIMAP_OUTPUT ?? (await mkdtemp(join(tmpdir(), "minimap-output-")));
await mkdir(out, { recursive: true });
const home = await mkdtemp(join(tmpdir(), "inbox-minimap-"));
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
  for (const name of ["Lantern", "Pocket ledger", "Pebble", "Harbour", "Orchard", "Quarry", "Mill"]) await fetch(`${url}/api/world/teams`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, purpose: "A fictional team", standing: true }) });
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const errors = [], results = {};
  const open = async (options, people) => {
    const page = await (await browser.newContext(options)).newPage();
    // Made-up teams and people, one of them waiting for a sign-in, to have every panel open.
    if (people) await page.route("**/api/world", async (route) => {
      const world = await (await route.fetch()).json(), made = craftsWorld(2);
      made.agents.at(-1).awaitsSignIn = "Claude";
      await route.fulfill({ json: { ...world, ...made } });
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
    await page.addInitScript(() => {
      window.__long = [];
      new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: "longtask", buffered: true });
    });
    await page.goto(`${url}/?wildsMeasure=1#/world`);
    await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 60000 });
    await delay(2500);
    return page;
  };
  const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`) });
  const pose = (page, detail) => page.evaluate((d) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail: d })), detail);
  const page = await open({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const small = page.locator(".minimap"), large = page.locator("dialog.worldmap");
  const at = () => page.evaluate(() => window.__wilds.swim().at);
  const transform = () => page.evaluate(() => document.querySelector(".minimap[data-layer=over] .minimap-over, .minimap[data-layer=under] .minimap-under").style.transform);
  const focused = () => page.evaluate(() => document.activeElement?.classList.contains("minimap"));
  await shot(page, "1-small-indoors");

  // Flying out over the land, after a click on the map and away again: the keys still fly.
  await pose(page, { x: 20, z: 70, yaw: -2.6 });
  await delay(1500);
  await small.click();
  await large.waitFor();
  await page.keyboard.press("Escape");
  await large.waitFor({ state: "detached" });
  assert.ok(await focused(), "focus is back on the small map");
  const before = await at(), was = await transform();
  await page.evaluate(() => {
    window.__moves = 0;
    window.__watch = new MutationObserver((l) => { window.__moves += l.filter((m) => m.target.tagName === "CANVAS").length; });
    window.__watch.observe(document.querySelector(".minimap"), { subtree: true, attributes: true, attributeFilter: ["style"] });
  });
  await page.keyboard.down("ArrowUp"); await delay(2000); await page.keyboard.up("ArrowUp");
  const after = await at();
  assert.ok(Math.hypot(after[0] - before[0], after[2] - before[2]) > 3 && (await transform()) !== was, "the keys fly and the map follows");
  results.movesIn2s = await page.evaluate(() => window.__moves);
  assert.ok(results.movesIn2s <= 24, `${results.movesIn2s} moves in two seconds`);
  await delay(1500);
  results.movesStill = await page.evaluate(async () => { window.__moves = 0; await new Promise((r) => setTimeout(r, 2000)); return window.__moves; });
  assert.equal(results.movesStill, 0, "nothing moves while he stands still");
  await shot(page, "2-small-over");

  // The large one over the water: every place is there, no two names on each other.
  const began = await page.evaluate(() => performance.now());
  await small.press("Enter");
  await large.waitFor();
  await delay(4000);
  results.longWhileOpening = await page.evaluate((t) => window.__long.filter(([at]) => at > t), began);
  await shot(page, "3-large-over");
  const apart = () => page.evaluate(() => {
    const boxes = [...document.querySelectorAll(".worldmap-place, .worldmap-name")].map((e) => [e.textContent, e.getBoundingClientRect()]), on = [];
    for (const [i, [a, p]] of boxes.entries()) for (const [b, q] of boxes.slice(i + 1)) if (p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom) on.push(`${a} / ${b}`);
    return on;
  });
  assert.deepEqual(await apart(), []);
  await page.getByRole("button", { name: "Under water", exact: true }).click();
  await delay(3000);
  assert.deepEqual(await apart(), []);
  await shot(page, "4-large-under-from-above");
  await page.mouse.click(4, 450);
  await large.waitFor({ state: "detached" });
  assert.ok(await focused(), "a click outside closes it, focus back");

  // To Atlantis from the map, and it opens on the water he is then in.
  await small.click();
  await page.getByRole("button", { name: "Under water", exact: true }).click();
  await page.getByRole("button", { name: "Go to Atlantis" }).click();
  await delay(9000);
  assert.equal((await page.evaluate(() => window.__wilds.swim())).space, "atlantis");
  assert.equal(await small.getAttribute("data-layer"), "under");
  await shot(page, "5-small-under");
  await small.click();
  assert.equal(await page.getByRole("button", { name: "Under water", exact: true }).getAttribute("aria-pressed"), "true");
  await delay(2500);
  await shot(page, "6-large-under");
  await page.getByRole("button", { name: "Close the map" }).click();
  await large.waitFor({ state: "detached" });
  assert.ok(await focused());
  await page.context().close();

  // With every panel open it lies on none of them, nor they on it.
  const clear = (page) => page.evaluate(() => {
    const m = document.querySelector(".minimap").getBoundingClientRect();
    return [...document.querySelectorAll(".world-panel, .world-top, .world-caller, .machine-warning, .projects-panel-pill")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.left < m.right && m.left < r.right && r.top < m.bottom && m.top < r.bottom; }).map((e) => e.className);
  });
  for (const [name, options] of [["9-panels", { viewport: { width: 1280, height: 720 } }], ["10-panels-phone", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }]]) {
    const busy = await open(options, true);
    if (name === "9-panels") { await busy.locator(".team-go").nth(3).click(); await busy.locator(".world-panel.agent").waitFor(); }
    await delay(500);
    await shot(busy, name);
    assert.ok(await busy.locator(".machine-warning.sign-in").isVisible());
    assert.deepEqual(await clear(busy), [], name);
    await busy.context().close();
  }

  // On a phone.
  const phone = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await shot(phone, "7-phone");
  await phone.locator(".minimap").tap();
  await delay(4000);
  await shot(phone, "8-phone-large");
  assert.deepEqual(await phone.evaluate(() => [...document.querySelectorAll(".worldmap-place")].filter((e) => { const r = e.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) !== e; }).map((e) => e.textContent)), [], "every place is under a finger");
  await phone.getByRole("button", { name: "Go to Lift base" }).tap();
  await phone.locator("dialog.worldmap").waitFor({ state: "detached" });
  await delay(5000);
  const landed = await phone.evaluate(() => window.__wilds.swim().at);
  assert.ok(Math.hypot(landed[0] + 112, landed[2] - 176) < 20, `at the lift: ${landed}`);
  await phone.context().close();
  assert.deepEqual(errors, []);
  await writeFile(join(out, "results.json"), JSON.stringify(results, null, 1));
  console.log("ok", JSON.stringify(results), out);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
