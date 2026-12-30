// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/mini-window.browser.mjs
// The small always-on-top window (ui/mini/) in a real browser, opened by the real button: headless Chrome opens a real
// Document Picture-in-Picture window. Checked: the button in the inbox and the office; what the window says when nothing,
// one card, one comment, many and a new arrival wait, and that its numbers are the office's own; it stays open from the
// inbox to the office; a click leads into the 3D office, on that card or that comment, and into a new tab when the page is
// being written in; a reload closes it and the page offers it again; closing
// it does not; no button without the feature; small sizes, dark and reduced motion. What it cannot check: that the window
// floats over other apps and desktops, and that the office tab really comes to the front.
// Scratch office: own free port, temporary HOME and data, no herdr, no integrations. Pictures go to EVIDENCE_DIR
// (default: a temporary folder). It runs the installed Chrome: the headless browser Playwright brings (149) leaves the small
// window open when its page reloads, on any page, and Chrome does not. BROWSER_CHANNEL names another.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { agent } from "../scripts/demo-assets/marker-cards/scene.ts";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const home = await mkdtemp(join(tmpdir(), "mini-window-browser-"));
const port = await new Promise((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => done(p)); }); });
assert.notEqual(port, 4870);
const url = `http://127.0.0.1:${port}`;
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });
const shot = async (target, name) => { await target.screenshot({ path: join(out, name) }); console.log(`  ${name}`); };
const until = async (check, what, ms = 8_000) => {
  const end = Date.now() + ms;
  for (let last; ;) {
    try { last = await check(); if (last) return last; } catch (e) { last = e.message; }
    if (Date.now() > end) assert.fail(`${what} (last: ${JSON.stringify(last)})`);
    await delay(50);
  }
};
const api = async (method, path, body) => {
  const res = await fetch(url + path, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  assert.ok(res.ok, `${method} ${path}: ${json.error}`);
  return json;
};

let office, browser;
const errors = [];
try {
  office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
    cwd: root, stdio: "ignore",
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false", INBOX_LAUNCHAGENT: "0",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  });
  await until(async () => (await fetch(`${url}/api/world`)).ok, "scratch office did not start", 15_000);

  const cwd = join(home, "lead");
  await mkdir(cwd);
  const session = { harness: "claude", sessionId: "s-lead", cwd };
  const why = "(this explanation is long enough for the founder to choose from the card alone)";
  const ask = async (title) => (await api("POST", "/api/agent/items", { session, project: { name: "lessons" }, task: { title: "Planets" },
    item: { key: title, type: "decide", title, request: "Until you answer, I'll keep the current version.", context: "Both work on desktop and mobile.",
      options: [{ id: "a", label: "Yes", consequence: `The page says so. ${why}` }, { id: "b", label: "No", consequence: `The page stays as it is. ${why}` }], recommendation: "Yes, because readers look for it." } })).itemId;
  const settle = (id) => api("POST", `/api/items/${id}/resolve`, {});
  const seed = await ask("Seed");
  const { id: team } = await api("POST", "/api/world/teams", { name: "Cosmology", standing: true, purpose: "The planets lessons" });
  const { agents } = await api("GET", "/api/world");
  await api("PATCH", `/api/world/agents/${agents.find((a) => a.cwd === cwd).id}`, { teamId: team, role: "lead", name: "Ada" });
  await settle(seed);
  const inbox = (args) => execFileSync(join(root, "bin/inbox"), args, { cwd, env: { PATH: process.env.PATH ?? "", HOME: home, INBOX_URL: url }, encoding: "utf8" });
  const fixedComment = async (text) => {
    const page = `http://localhost:9/lessons/kepler`;
    const { id } = await api("POST", `/api/page-comments/teams/${team}/comments`, { text, kind: "bug", page: { url: page, title: "Kepler's first law" }, openUrl: page });
    await until(() => { agent.markFixed(inbox, id, ["--commit", "4c1d2e9a7b", "--note", "Done as asked."]); return true; }, "the comment could not be fixed");
    return id;
  };

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"], channel: process.env.BROWSER_CHANNEL ?? "chrome" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${url}/#/needs`);
  const button = page.getByRole("button", { name: /^Small window/ });
  await button.waitFor();
  await shot(page, "button-inbox-1280.png");
  const open = async (from) => {
    const [mini] = await Promise.all([context.waitForEvent("page"), from.click()]);
    await mini.setViewportSize({ width: 300, height: 110 });
    return mini;
  };
  let mini = await open(button);
  const says = (text) => until(async () => (await mini.locator("body").innerText()).includes(text), `the small window should say ${text}`);

  console.log("nothing");
  await says("Nothing waits for you");
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  await shot(mini, "state-1-nothing.png");
  const darkly = async (name) => { await mini.emulateMedia({ colorScheme: "dark" }); await delay(800); await shot(mini, name); await mini.emulateMedia({ colorScheme: "light" }); await delay(800); };
  await darkly("state-1-nothing-dark.png");

  console.log("a card arrives, then has been looked at");
  const looked = async () => { await mini.locator(".mini").hover(); await mini.locator(".mini").dispatchEvent("pointerout", { relatedTarget: null }); await until(async () => !(await mini.locator(".has-new").count()), "looked at, it is not new"); await delay(800); };
  const first = await ask("Should the orbit show the speed of the planet as it passes the star?");
  await says("1 card");
  assert.equal(await mini.locator(".mini-new").innerText(), "New");
  await delay(800);
  await shot(mini, "state-2-first-arrival.png");
  await looked();
  await says("Ada · lessons");
  await shot(mini, "state-3-one-card.png");

  console.log("one comment");
  await settle(first);
  await says("Nothing waits for you");
  const comment = await fixedComment("The period label overlaps the orbit");
  await says("1 page comment");
  await looked();
  await shot(mini, "state-4-one-comment.png");

  console.log("many, and a new one beside the longest wait");
  const cards = [await ask("Which planet should open the chapter?"), await ask("Should sound start off?"), await ask("Keep the old orbit drawing?")];
  await fixedComment("Make the sun bigger");
  await says("2 page comments");
  await says("3 cards");
  await looked();
  assert.match(await mini.locator(".mini-row").innerText(), /The period label overlaps the orbit/);
  await shot(mini, "state-5-many.png");
  cards.push(await ask("May the launch page say June?"));
  await says("4 cards");
  assert.match(await mini.locator(".mini-row.new").innerText(), /May the launch page say June\?/);
  assert.equal(await mini.locator(".mini-row").count(), 2);
  await delay(800);
  await shot(mini, "state-6-new-arrival.png");
  await darkly("state-6-new-arrival-dark.png");
  for (const [width, height] of [[240, 80], [240, 52]]) {
    await mini.setViewportSize({ width, height });
    const spills = await mini.locator(".mini-body").evaluate((el) => el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth);
    await shot(mini, `state-6-new-arrival-${width}x${height}.png`);
    assert.equal(spills, false, `nothing is cut off at ${width} by ${height}`);
  }
  await mini.setViewportSize({ width: 300, height: 110 });
  assert.equal(await mini.locator(".mini-body").evaluate((el) => el.scrollHeight > el.clientHeight), false);
  await mini.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await mini.locator(".mini-body").evaluate((el) => getComputedStyle(el).transitionDuration), "0s");
  await mini.emulateMedia({ reducedMotion: "no-preference" });

  console.log("a click opens the card, and the comment, in the office page");
  await page.evaluate(() => { window.fronted = 0; const focus = window.focus.bind(window); window.focus = () => { window.fronted++; focus(); }; });
  // The pointer may have left as the window was resized, so it may no longer be new: by its title, once it is the one shown.
  cards.push(await ask("Is the chapter ready to publish?"));
  await mini.locator(".mini-row.new", { hasText: "Is the chapter ready" }).click();
  await page.locator(".world .answer-modal, .world [role=dialog]").getByText("Is the chapter ready to publish?").first().waitFor({ timeout: 30_000 });
  await until(() => page.url().endsWith("#/world"), "the card is opened once, not named in the address any more");
  await shot(page, "opened-card-1280.png");
  await page.keyboard.press("Escape");
  await mini.locator(".mini-row", { hasText: "The period label" }).click();
  await page.locator(`#cq-${comment}.open`).waitFor();
  assert.equal(await page.evaluate(() => window.fronted), 2, "each click asks for the office page to come forward");
  await shot(page, "opened-comment-1280.png");
  // Another one asked for while the queue is open.
  await page.locator(".comments-queue .cq-row:not(.open) .cq-pick").first().click();
  await page.locator(`#cq-${comment}.open`).waitFor({ state: "hidden" }).catch(() => {});
  await mini.locator(".mini-row", { hasText: "The period label" }).click();
  await page.locator(`#cq-${comment}.open`).waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.evaluate(() => { location.hash = "#/teams"; });
  await page.locator(".team-column").first().waitFor();
  await mini.locator(".mini-counts button").first().click();
  await page.locator(".world-top").waitFor({ timeout: 30_000 });
  assert.equal(await page.locator(".comments-queue, .world [role=dialog]").count(), 0, "a count enters the office and opens nothing");
  // From another tab, with that one in front: the office tab is asked to come forward again, and no tab is opened.
  const elsewhere = await context.newPage();
  await elsewhere.goto("about:blank");
  await elsewhere.bringToFront();
  const [tabs, asked] = [context.pages().length, await page.evaluate(() => window.fronted)];
  await mini.locator(".mini-row", { hasText: "The period label" }).click();
  await page.locator(`#cq-${comment}.open`).waitFor();
  await delay(2000);
  assert.equal(context.pages().length, tabs, "a click never opens another tab while the office's can take it");
  assert.equal(await page.evaluate(() => window.fronted), asked + 1);
  await elsewhere.close();
  await page.bringToFront();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.evaluate(() => { location.hash = "#/teams"; });
  await page.getByRole("button", { name: "Tell all leads" }).click();
  await page.getByLabel("Message to all leads").fill("Half a sentence");
  const [fresh] = await Promise.all([context.waitForEvent("page"), mini.locator(".mini-row", { hasText: "The period label" }).click()]);
  await fresh.locator(`#cq-${comment}.open`).waitFor({ timeout: 30_000 });
  assert.equal(await page.getByLabel("Message to all leads").inputValue(), "Half a sentence", "what the founder was writing stays; the comment opened in a new tab");
  await fresh.close();
  await page.keyboard.press("Escape");

  console.log("the same window from the inbox to the office, with the office's own numbers");
  assert.match(await page.locator(".sidebar .views button").first().innerText(), /5/);
  await page.evaluate(() => { location.hash = "#/world"; });
  await page.locator(".world-top").waitFor({ timeout: 30_000 });
  await until(async () => (await page.locator(".world-top .cq-count").innerText()) === "2", "the top bar counts the same comments");
  assert.equal(mini.isClosed(), false);
  await says("5 cards");
  await mini.close();
  await until(async () => (await button.getAttribute("aria-pressed")) === "false", "closed, the button is off");
  await page.reload();
  await page.locator(".world-top").waitFor({ timeout: 30_000 });
  await delay(1500);
  assert.equal(await page.locator(".mini-offer").count(), 0, "a window the founder closed is not offered again");
  await shot(page, "button-office-1280.png");
  // With the most the Release button says, and on every laptop's width.
  const release = { waiting: 214, blocked: { label: "3 page comments wait for your check, 2 being fixed", detail: "Release waits" }, prProblem: null, unplaced: 0,
    pr: { number: 128, url: `${url}/`, checks: "running", running: 12, failing: 0 } };
  await page.route("**/api/release", (route) => route.fulfill({ json: release }));
  await page.reload();
  await page.locator(".world-top .release-chip").waitFor({ timeout: 30_000 });
  for (const width of [1280, 1440, 1600, 1720, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    await delay(300);
    assert.equal(await page.locator(".world-top").evaluate((el) => el.scrollWidth > el.clientWidth), false, `the office's top bar holds all its buttons at ${width}`);
    if (width < 1500) await shot(page, `top-bar-long-${width}.png`);
  }
  await page.unroute("**/api/release");
  await page.setViewportSize({ width: 390, height: 844 });
  await delay(500);
  await shot(page, "button-office-390.png");
  await page.setViewportSize({ width: 1280, height: 800 });

  console.log("a reload closes it and the page offers it again");
  mini = await open(button);
  await says("5 cards");
  await page.reload();
  await page.getByText("The small window closed when this page reloaded.").waitFor({ timeout: 30_000 });
  assert.equal(mini.isClosed(), true);
  await delay(1500);
  await shot(page, "offer-office-1280.png");
  await page.evaluate(() => { location.hash = "#/needs"; });
  await page.locator(".inbox-top").waitFor();
  await shot(page, "offer-inbox-1280.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".mini-offer").waitFor();
  await delay(600);
  await shot(page, "offer-inbox-390.png");
  mini = await open(page.getByRole("button", { name: "Open it again" }));
  await says("5 cards");
  assert.equal(await page.locator(".mini-offer").count(), 0);
  await shot(page, "button-inbox-390.png");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "no sideways scrolling at 390");

  console.log("another tab's small window takes its place, as Chrome has only one");
  const other = await context.newPage();
  await other.goto(`${url}/#/settings`);
  const second = await open(other.getByRole("button", { name: /^Small window/ }));
  await delay(1000);
  console.log(`  ours is ${mini.isClosed() ? "closed" : "still open"}`);
  await second.close();
  await other.close();

  console.log("no button in a browser without it");
  const without = await browser.newContext();
  await without.addInitScript(() => { delete window.documentPictureInPicture; });
  const plain = await without.newPage();
  await plain.goto(`${url}/#/needs`);
  await plain.locator(".inbox-top").waitFor();
  assert.equal(await plain.getByRole("button", { name: /^Small window/ }).count(), 0);
  assert.deepEqual(errors, []);
  console.log(`ok, pictures in ${out}`);
} finally {
  await browser?.close();
  await office?.stop();
}
