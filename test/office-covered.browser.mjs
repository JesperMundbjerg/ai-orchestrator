// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/office-covered.browser.mjs
// The office draws nothing while a modal dialog covers it (world/Pace.tsx), whatever happens in it meanwhile, in a real
// browser: agents that come in draw no frame; a new window size is drawn once, so the canvas is not left empty; with two
// dialogs it draws again when the last one goes; and it does so when a dialog is taken out of the page without closing.
// The scene's clock goes on from where it was. Scratch office: own free port, temporary HOME and data, no herdr, no
// integrations, headless only.
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const home = await mkdtemp(join(tmpdir(), "office-covered-browser-"));
const port = await new Promise((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
assert.notEqual(port, 4870);
const url = `http://127.0.0.1:${port}`;
const until = async (check, what, ms = 10_000) => {
  for (const end = Date.now() + ms; ;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > end) assert.fail(what);
    await delay(50);
  }
};

let office, browser;
const errors = [];
try {
  office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
    cwd: root,
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false", INBOX_LAUNCHAGENT: "0",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, stdio: "ignore",
  });
  await until(async () => (await fetch(`${url}/api/world`)).ok, "scratch office did not start", 15_000);
  let agents = 0;
  /** An agent new to the office, so something in the scene changes. */
  const arrives = async () => {
    const n = ++agents;
    const cwd = join(home, `agent-${n}`);
    await mkdir(cwd, { recursive: true });
    const res = await fetch(`${url}/api/agent/items`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: { harness: "claude", sessionId: `s-${n}`, cwd }, project: { name: "lessons" }, item: { type: "milestone", fixed: `Part ${n} drafted.`, title: `Part ${n} drafted` } }) });
    assert.ok(res.ok, `an agent arrives: ${res.status}`);
  };
  await arrives();

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"], ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  // Observation only: the frames the office's canvas is asked for, and the scene's own clock.
  await page.addInitScript(() => {
    window.__frames = 0;
    let drawing = false;
    for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
      const real = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) {
        if (!drawing) { drawing = true; window.__frames++; queueMicrotask(() => { drawing = false; }); }
        return real.apply(this, args);
      };
    }
    Object.defineProperty(Object.prototype, "__r3f", {
      configurable: true, get: () => undefined,
      set(instance) {
        if (instance?.root?.getState) window.__clock = () => instance.root.getState().clock.elapsedTime;
        Object.defineProperty(this, "__r3f", { value: instance, writable: true, configurable: true, enumerable: true });
      },
    });
  });
  await page.goto(`${url}/#/world`);
  await page.locator(".world-top").waitFor({ timeout: 30_000 });
  const frames = () => page.evaluate(() => window.__frames);
  const during = async (what) => { const from = await frames(); await what(); return (await frames()) - from; };
  const clock = () => page.evaluate(() => window.__clock());
  const drawing = (what) => until(async () => (await during(() => delay(600))) >= 2, what);
  /** Dialogs of the test's own, with nothing behind them, so the office shows as it is. */
  const open = (id) => page.evaluate((id) => {
    document.head.insertAdjacentHTML("beforeend", "<style>.covering::backdrop { background: none; }</style>");
    const d = Object.assign(document.createElement("dialog"), { id, className: "covering", textContent: id });
    document.body.append(d);
    d.showModal();
  }, id);
  /** How many different colours a strip of the office shows: one or two when the canvas is empty. */
  const colours = async () => {
    const { width, height } = page.viewportSize();
    const png = (await page.screenshot({ clip: { x: 0, y: height / 2, width, height: height / 2 - 20 } })).toString("base64");
    return page.evaluate(async (src) => {
      const img = new Image(); img.src = src; await img.decode();
      const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d");
      c.drawImage(img, 0, 0);
      const seen = new Set();
      const { data } = c.getImageData(0, 0, img.width, img.height);
      for (let i = 0; i < data.length; i += 4 * 37) seen.add((data[i] >> 3) << 10 | (data[i + 1] >> 3) << 5 | data[i + 2] >> 3);
      return seen.size;
    }, `data:image/png;base64,${png}`);
  };
  await drawing("the office draws");
  await delay(1_500);
  const inTheOpen = await colours();
  assert.ok(inTheOpen > 60, `the strip shows the office: ${inTheOpen} colours`);

  // Covered: nothing is drawn, with agents coming in.
  const before = { clock: await clock(), at: Date.now() };
  await open("one");
  await delay(200);
  const drawn = await during(async () => { for (let i = 0; i < 4; i++) { await arrives(); await delay(500); } });
  assert.equal(drawn, 0, "frames drawn under a dialog while four agents arrive");

  // A new size, smaller and larger: drawn, and then still again.
  for (const [width, height] of [[900, 700], [1300, 860]]) {
    const resized = await during(async () => { await page.setViewportSize({ width, height }); await delay(700); });
    assert.ok(resized >= 1 && resized <= 6, `${resized} frames for a new size`);
    const shown = await colours();
    assert.ok(shown > 60, `the office shows at ${width}×${height}: ${shown} colours`);
    assert.equal(await during(() => delay(500)), 0, "still again after it");
    console.log(`  ${width}×${height} under a dialog: ${resized} frame(s), ${shown} colours`);
  }

  // Two dialogs: the first to go leaves it covered.
  await open("two");
  await page.evaluate(() => document.getElementById("two").close());
  assert.equal(await during(() => delay(700)), 0, "one of two closed: still covered");
  await open("three");
  await page.evaluate(() => document.getElementById("one").close());
  assert.equal(await during(() => delay(700)), 0, "the lower one closed first: still covered");

  // The last one goes without a close: taken out of the page, as an unmounted component's is.
  await page.evaluate(() => document.getElementById("three").remove());
  await drawing("it draws again once the last dialog is gone");
  const passed = (Date.now() - before.at) / 1000;
  const ran = (await clock()) - before.clock;
  assert.ok(ran > 0 && ran < passed + 1, `the scene's clock ran ${ran.toFixed(1)} s in ${passed.toFixed(1)} s`);

  // And by its container, and once more by a plain close.
  await open("four");
  await delay(200);
  assert.equal(await during(() => delay(500)), 0, "covered again");
  await page.evaluate(() => { const box = document.createElement("div"); document.body.append(box); const d = document.getElementById("four"); d.close(); box.append(d); d.showModal(); });
  await delay(200);
  assert.equal(await during(() => delay(500)), 0, "covered from inside a container");
  await page.evaluate(() => document.getElementById("four").parentElement.remove());
  await drawing("it draws again once the container is gone");
  await open("five");
  await delay(200);
  await page.evaluate(() => document.getElementById("five").close());
  await drawing("it draws again after a close");

  assert.deepEqual(errors, []);
  console.log("office covered ok");
} finally {
  await browser?.close();
  await office?.stop();
  if (errors.length) console.error(errors.join("\n"));
}
