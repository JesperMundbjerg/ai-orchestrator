// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/mini-window-own.browser.mjs    (macOS)
// The office's own small window (server/mini-window/), whole: the real program is compiled into the scratch office's data
// folder and run invisibly, far off screen (INBOX_MINI_WINDOW=offscreen), where it touches no other app. Checked: the
// button turns it on and off, it hides and shows as the founder is in an office tab or not, it ends with its office however
// that ends, and there is never a second; what its page looks like, says and may do; and that a click leads into the 3D
// office from any view and in a new tab. What only an eye can check: that it floats over other apps, desktops and full
// screen, how it is dragged, and that the browser comes to the front.
// Scratch office: own free port, temporary HOME and data, no herdr, no integrations, headless. Pictures go to EVIDENCE_DIR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { openSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const home = await mkdtemp(join(tmpdir(), "mini-own-"));
const port = await new Promise((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => done(p)); }); });
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });
const until = async (check, what, ms = 10_000) => {
  const end = Date.now() + ms;
  for (let last; ;) {
    try { last = await check(); if (last) return last; } catch (e) { last = e.message; }
    if (Date.now() > end) assert.fail(`${what} (last: ${JSON.stringify(last)})`);
    await delay(50);
  }
};
const logFile = join(home, "office.log");
const said = () => readFileSync(logFile, "utf8").split("\n").filter((l) => l.startsWith("small window: ")).map((l) => l.slice(14));
const start = async () => {
  const log = openSync(logFile, "a");
  const office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
    cwd: root, stdio: ["ignore", log, log],
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), INBOX_MINI_WINDOW: "offscreen",
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  });
  await until(async () => (await fetch(`${url}/api/world`)).ok, "scratch office did not start", 15_000);
  return office;
};
/** The small windows of this scratch office alone, by the data folder they were compiled into. */
const programs = () => execFileSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" }).split("\n")
  .filter((l) => l.includes(`${home}/data/mini-window/small-window-`) && !l.includes("swiftc") && !l.includes("swift-frontend")).map((l) => Number(l.trim().split(" ")[0]));
const state = async () => (await fetch(`${url}/api/mini-window`)).json();
const post = async (path, body) => { const r = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json(); assert.ok(r.ok, j.error); return j; };

let office, browser;
const errors = [];
try {
  office = await start();
  const cwd = join(home, "lead");
  await mkdir(cwd);
  const why = "(this explanation is long enough for the founder to choose from the card alone)";
  const ask = async (title) => (await post("/api/agent/items", { session: { harness: "claude", sessionId: "s-lead", cwd }, project: { name: "lessons" }, task: { title: "Planets" },
    item: { key: title, type: "decide", title, request: "Until you answer, I'll keep the current version.", context: "Both work.",
      options: [{ id: "a", label: "Yes", consequence: `The page says so. ${why}` }, { id: "b", label: "No", consequence: `The page stays. ${why}` }], recommendation: "Yes, because readers look for it." } })).itemId;

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"], ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });
  context.setDefaultTimeout(30_000);
  // A person's browser, and one whose window can lose the focus: a headless one always says it has it.
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
    window.inFront = true;
    Document.prototype.hasFocus = () => window.inFront;
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  const leave = (p = page) => p.evaluate(() => { window.inFront = false; });
  const back = (p = page) => p.evaluate(() => { window.inFront = true; });

  console.log("off until the button is pressed; then compiled, started and drawn");
  await page.goto(`${url}/#/needs`);
  const button = page.getByRole("button", { name: /^Small window/ });
  await button.waitFor();
  await delay(500);
  assert.deepEqual([await state(), programs()], [{ offered: true, on: false, state: "off" }, []]);
  const at = Date.now();
  await button.click();
  await until(async () => (await state()).state === "running", "the program runs and its page is drawn", 120_000);
  console.log(`  ${((Date.now() - at) / 1000).toFixed(1)} s, the compile included`);
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  assert.ok(!execFileSync("/usr/bin/pmset", ["-g", "assertions"], { encoding: "utf8" }).split("\n").some((l) => l.includes(`pid ${programs()[0]}(`) && /PreventUserIdleSystemSleep|PreventSystemSleep|PreventUserIdleDisplaySleep/.test(l)), "it does not keep the Mac awake");
  const [first] = programs();
  assert.equal(programs().length, 1);
  await delay(2_000);
  assert.ok(!said().includes("shown"), "not shown while the founder is in the office");

  console.log("shown when they leave, hidden when they are back");
  const left = Date.now();
  await leave();
  await until(() => said().at(-1) === "shown", "it shows");
  const after = Date.now() - left;
  console.log(`  shown ${after} ms after leaving`);
  assert.ok(after >= 1_000 && after < 2_500, String(after));
  const here = Date.now();
  await back();
  await until(() => said().at(-1) === "hidden", "it hides");
  console.log(`  hidden ${Date.now() - here} ms after coming back`);
  const second = await context.newPage();
  await second.goto(`${url}/#/settings`);
  await leave();
  await delay(1_800);
  assert.equal(said().at(-1), "hidden", "another office tab they are in keeps it hidden");
  await second.close();
  await until(() => said().at(-1) === "shown", "that tab closed, it shows");
  await back();
  await until(() => said().at(-1) === "hidden", "hidden again");

  console.log("it ends with an office that is killed, and the next office has one again");
  office.child.kill("SIGKILL");
  await until(() => programs().length === 0, "nothing is left behind", 5_000);
  office = await start();
  await until(async () => (await state()).state === "running", "left on, it is back", 20_000);
  assert.equal(programs().length, 1);
  assert.notEqual(programs()[0], first);
  console.log("one that crashes is started again");
  process.kill(programs()[0], "SIGKILL");
  await until(async () => programs().length === 1 && (await state()).state === "running", "back after a crash", 15_000);

  console.log("off by the button");
  await button.click();
  await until(() => programs().length === 0, "it ends at once", 2_000);
  assert.equal((await state()).on, false);

  console.log("the page in it");
  const panel = await context.newPage();
  panel.on("pageerror", (e) => errors.push(e.message));
  await panel.addInitScript(() => { window.said = []; window.webkit = { messageHandlers: { office: { postMessage: (m) => window.said.push(m) } } }; });
  await panel.setViewportSize({ width: 300, height: 110 });
  await panel.goto(`${url}/mini/panel`);
  const says = (text) => until(async () => (await panel.locator("body").innerText()).includes(text), `the small window should say ${text}`);
  const shot = async (name) => { await delay(800); await panel.screenshot({ path: join(out, name), omitBackground: true }); console.log(`  ${name}`); };
  const heard = async () => panel.evaluate(() => window.said.splice(0));
  await says("Nothing waits for you");
  assert.deepEqual(await heard(), [{ say: "ready" }]);
  await shot("own-1-nothing.png");
  await panel.mouse.click(150, 90);
  assert.deepEqual(await heard(), [{ say: "open", kind: "office", id: "" }], "the empty green area is the way into the office");
  const card = await ask("Should the orbit show the speed of the planet as it passes the star?");
  await says("1 card");
  await shot("own-2-new-card.png");
  await panel.evaluate(() => dispatchEvent(new Event("mini-over")));
  await shot("own-3-pointer-on-it.png");
  await panel.getByRole("button", { name: "Turn the small window off" }).click();
  assert.deepEqual(await heard(), [{ say: "off" }]);
  await panel.evaluate(() => dispatchEvent(new Event("mini-out")));
  await until(async () => !(await panel.locator(".has-new").count()), "looked at, it is not new");
  await panel.locator(".mini-row").click();
  await panel.locator(".mini-counts button").click();
  assert.deepEqual(await heard(), [{ say: "open", kind: "item", id: card }, { say: "open", kind: "office", id: "" }]);
  await panel.emulateMedia({ colorScheme: "dark" });
  await shot("own-4-dark.png");
  const refused = await panel.evaluate(async () => { const tries = ["/api/world", "/api/mini-window", "https://example.com/"]; return Promise.all(tries.map((u) => fetch(u).then(() => u, () => null))); });
  assert.deepEqual(refused, [null, null, null], "it can read only what it shows");
  await panel.close();

  console.log("what was clicked opens in the 3D office");
  const world = (await (await fetch(`${url}/api/world`)).json()).agents[0];
  const asks = { id: "p-1", handle: "sdk:1", agent: { id: world.id, name: world.name }, toolName: "Bash", title: "Run the lesson's tests?", displayName: null, description: null, decisionReason: null, blockedPath: null,
    subagent: null, action: { kind: "command", command: "npm test" }, forSession: false, state: "waiting", answer: null, withdrawnWhy: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  await context.route("**/api/permissions", (r) => r.fulfill({ json: [asks, { ...asks, id: "p-2", agent: null }] }));
  let hand = null;
  await context.route("**/api/mini-window", (r) => r.fulfill({ json: { offered: true, on: true, state: "running" } }));
  await context.route("**/api/mini-window/tab", (r) => { const { takes } = r.request().postDataJSON(); const open = hand && takes.includes(hand.kind) ? hand : null; if (open) hand = null; return r.fulfill({ json: { on: true, open } }); });
  await page.goto("about:blank");
  await page.goto(`${url}/#/settings`);
  await button.waitFor();
  const nudge = async () => { await leave(); await delay(600); await back(); };
  hand = { kind: "item", id: card };
  await nudge();
  await page.getByRole("dialog", { name: "Answer" }).getByText("Should the orbit show the speed").waitFor();
  await until(() => page.url().endsWith("#/world"), "it is opened once");
  await page.screenshot({ path: join(out, "own-5-card-in-the-office.png") });
  hand = { kind: "permission", id: "p-1" };
  await nudge();
  await page.locator(".chat-panel").getByText("Run the lesson's tests?").waitFor();
  assert.equal(await page.getByRole("dialog", { name: "Answer" }).count(), 0);
  await page.screenshot({ path: join(out, "own-6-permission-in-the-office.png") });
  hand = { kind: "permission", id: "p-2" };
  await nudge();
  await page.getByText("its agent is not in the office").waitFor();

  await page.evaluate(() => { location.hash = "#/teams"; });
  await page.getByRole("button", { name: "Tell all leads" }).click();
  await page.getByLabel("Message to all leads").fill("Half a sentence");
  hand = { kind: "item", id: card };
  await nudge();
  await delay(1_000);
  assert.ok(hand, "a page the founder is writing in does not take it");
  assert.equal(await page.getByLabel("Message to all leads").inputValue(), "Half a sentence");
  hand = null;

  const fresh = await context.newPage();
  await fresh.goto(`${url}/#/world?item=${card}`);
  await fresh.getByRole("dialog", { name: "Answer" }).getByText("Should the orbit show the speed").waitFor();
  await until(() => fresh.url().endsWith("#/world"), "a new tab opens it once too");
  assert.deepEqual(errors, []);
  console.log(`ok, pictures in ${out}`);
} finally {
  await browser?.close();
  await office?.stop();
  assert.deepEqual(programs(), [], "no small window is left behind");
}
