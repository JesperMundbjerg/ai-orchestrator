// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/marker-sync.browser.mjs
// A verdict in one place clears the marker in the other, live, with no reload (DESIGN "One stream per browser"). The
// office's team panel is open in three tabs, and the stand-in lesson page (the office's embed, as FysikLab loads it) in
// four more: the browser load under which the office's panel used to keep a judged card (each tab held its own streams
// to the office, and the office's reads waited behind them). The office's tabs hold one /api/events stream and one
// comment stream between them, the page's tabs one: closing or reloading the tab that holds them hands them over, and
// what changed meanwhile still reaches every tab. Five fixed, declined or answered markers are judged: on the page in
// its thread view (Looks right; OK on a decline), by a direct API call as FysikLab's own server does (Still wrong), and
// in the office (Looks right; OK on an answer). After each, the office's panel, its counts and its open conversation,
// every tab's pins and the page's open thread view say the same, and again after reloading both.
// Scratch office: own free ports, temporary HOME and data, no herdr, no integrations, headless only. Screenshots go to
// EVIDENCE_DIR (default: a temporary folder). OFFICE_ROOT runs another checkout's office and build (to show the old one).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { agent, founderMarker, LESSON_PATH, seedTeam, serveLesson } from "../scripts/demo-assets/marker-cards/scene.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const officeRoot = resolve(process.env.OFFICE_ROOT ?? root);
const home = await mkdtemp(join(tmpdir(), "marker-sync-browser-"));
const freePort = async () => {
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const { port } = socket.address();
  await new Promise((r) => socket.close(r));
  assert.notEqual(port, 4870);
  return port;
};
const port = await freePort();
const pagePort = await freePort();
// The office and the page on one host, as the founder's FysikLab loads the office from 127.0.0.1.
const url = `http://127.0.0.1:${port}`;
const pageOrigin = `http://127.0.0.1:${pagePort}`;
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });
const shot = async (target, name) => { await target.screenshot({ path: join(out, name) }); console.log(`  ${name}`); };
const LIVE = 5_000;

let office, lesson, browser;
const errors = [];
try {
  office = await spawnScratchOffice(process.execPath, [join(officeRoot, "src/server/main.ts")], {
    cwd: officeRoot,
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, stdio: "ignore",
  });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i === 100) throw new Error("Scratch office did not start");
    await delay(100);
  }
  lesson = await serveLesson(pagePort);
  const { teamId, leadCwd } = await seedTeam(url, home);
  const inbox = (args) => execFileSync(join(root, "bin/inbox"), args, { cwd: leadCwd, env: { PATH: process.env.PATH ?? "", HOME: home, INBOX_URL: url }, encoding: "utf8" });
  const as = ["--harness", "claude", "--session", "s-lead"];
  const marker = async (text, x, y) => founderMarker(url, teamId, pageOrigin, { text, kind: "bug", meta: { lesson: "kepler-1", pin: { screen: { x, y }, world: null } } });
  const M = {
    A: await marker("A · the star sits at the centre (Looks right on the page)", 0.2, 0.35),
    B: await marker("B · the period label overlaps (Still wrong by the page's server)", 0.4, 0.7),
    C: await marker("C · the orbit is too round (Looks right in the office)", 0.6, 0.35),
    D: await marker("D · make the sun bigger (OK on the decline, on the page)", 0.8, 0.7),
    E: await marker("E · why does it slow down? (OK on the answer, in the office)", 0.85, 0.3),
  };
  await delay(300);
  for (const k of ["A", "B", "C"]) agent.fixed(inbox, M[k]);
  inbox(["comment", "declined", M.D, "--note", "The sun is drawn to scale with the orbit.", ...as]);
  inbox(["comment", "answered", M.E, "--note", "Far from the star the pull is weaker, so it slows down.", ...as]);

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  // Observation only: each document notes the streams it opens and closes, so the test can count who holds one.
  await ctx.addInitScript(() => {
    const Real = window.EventSource;
    if (!Real) return;
    const streams = window.__streams = [];
    window.EventSource = class extends Real {
      constructor(u, o) {
        super(u, o);
        const s = { url: String(u), open: true };
        streams.push(s);
        const close = this.close.bind(this);
        this.close = () => { s.open = false; close(); };
      }
    };
  });
  let offices = [];
  const tabs = [];
  const openOffice = async (tab) => {
    await tab.goto(`${url}/#/world`);
    await tab.locator(".world-top").waitFor({ timeout: 30_000 });
    await tab.getByText("Cosmology").first().click();
    await tab.locator(".section-label", { hasText: "Page comments" }).waitFor();
  };
  // The office in three tabs, each with the team's panel open.
  for (let i = 0; i < 3; i++) {
    const tab = await ctx.newPage();
    tab.on("pageerror", (e) => errors.push(`office ${i}: ${e.message}`));
    await openOffice(tab);
    offices.push(tab);
  }
  let officePage = offices[0];
  // The page in four tabs, each with the office's embed: the founder's FysikLab tabs.
  for (let i = 0; i < 4; i++) {
    const tab = await ctx.newPage();
    tab.on("pageerror", (e) => errors.push(`page ${i}: ${e.message}`));
    await tab.goto(`${pageOrigin}${LESSON_PATH}?office=${encodeURIComponent(url)}`);
    await tab.locator(`.pin[data-id="${M.E}"]`).waitFor({ timeout: 15_000 });
    tabs.push(tab);
  }
  const page = tabs[0];
  await page.bringToFront();
  const view = page.frameLocator('iframe[title="Conversation with the team"]');
  // A pin opens the office's thread view; the one open before closes first, so the panel never covers the next pin.
  const openPin = async (k) => { await page.evaluate(() => window.officeComment.closeThread()); await page.locator(`.pin[data-id="${M[k]}"]`).click(); };

  // What each side shows: the office's panel (its counts, which comments are still to do, which conversation is open
  // and whose turn each says) and every tab's pins.
  const officeShows = (tab = officePage) => tab.evaluate(() => {
    const label = [...document.querySelectorAll(".section-label")].find((e) => e.textContent.startsWith("Page comments"))?.textContent ?? "";
    const rows = [...document.querySelectorAll("li.order")].filter((li) => li.querySelector(".comment-thread"));
    const key = (li) => li.querySelector(".order-text")?.textContent?.slice(0, 1);
    return {
      label,
      todo: rows.filter((li) => !li.closest("details.muted")).map(key).sort().join(""),
      open: rows.filter((li) => li.querySelector("details.comment-thread[open]")).map(key).join(""),
      yours: rows.filter((li) => /^Your turn/.test(li.querySelector("p.turn")?.textContent ?? "")).map(key).sort().join(""),
    };
  });
  const pinsShow = (tab) => tab.evaluate((ids) => Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, document.querySelector(`.pin[data-id="${id}"]`)?.dataset.state ?? null])), M);
  // Every office tab says the same; which conversation is open is each tab's own.
  const officeSays = async (want, what) => {
    for (const [i, tab] of offices.entries()) {
      const mine = i === offices.indexOf(officePage) ? want : Object.fromEntries(Object.entries(want).filter(([k]) => k !== "open"));
      try { await waitUntil(async () => matches(await officeShows(tab), mine), LIVE); }
      catch {
        // What the office showed instead, for the evidence.
        await shot(tab, `FAILED-office-${i}-after-${what.replace(/\W+/g, "-")}.png`);
        assert.deepEqual(await officeShows(tab), { ...(await officeShows(tab)), ...mine }, `office tab ${i} after ${what}`);
      }
    }
  };
  /** The streams a tab and its frames hold open now. */
  const streamsIn = async (tab) => (await Promise.all(tab.frames().map((f) => f.evaluate(() => (window.__streams ?? []).filter((s) => s.open).map((s) => s.url)).catch(() => [])))).flat();
  const holders = async (list, part) => { const out = []; for (const tab of list) if ((await streamsIn(tab)).some((u) => u.includes(part))) out.push(tab); return out; };
  const countOpen = async (list, part) => (await Promise.all(list.map(streamsIn))).flat().filter((u) => u.includes(part)).length;
  const streamCounts = async () => ({
    officeChanges: await countOpen(offices, "/api/events"), officeComments: await countOpen(offices, "page-comments/events"), pageComments: await countOpen(tabs, "page-comments/events"),
  });
  /** The office's "N in line" (agents with something waiting on the founder), which only /api/events moves: each new item comes from a writer of its own. */
  const inLine = (tab) => tab.evaluate(() => Number(document.body.innerText.match(/(\d+) in line/)?.[1] ?? 0));
  let items = 0;
  const addItem = () => fetch(`${url}/api/agent/items`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    session: { harness: "claude", sessionId: `s-writer-${++items}`, cwd: join(home, `writer-${items}`) }, project: { name: "lessons" }, item: { type: "milestone", fixed: `Chapter ${3 + items} drafted.`, title: `Chapter ${3 + items} drafted` } }) });
  const pinsSay = async (want, what) => {
    for (const [i, tab] of tabs.entries()) {
      try { await waitUntil(async () => matches(await pinsShow(tab), want), LIVE); }
      catch { assert.deepEqual(await pinsShow(tab), { ...(await pinsShow(tab)), ...want }, `tab ${i}'s pins after ${what}`); }
    }
  };

  await officeSays({ label: "Page comments · 5 to check", todo: "ABCDE" }, "the team's moves");
  // One tab alone in each partition holds a stream: the office's change stream, the panel's comments, the page's comments.
  await delay(500);
  assert.deepEqual(await streamCounts(), { officeChanges: 1, officeComments: 1, pageComments: 1 }, "one stream of each, shared by three office tabs and four page tabs (and their frames)");
  await pinsSay({ A: "fixed", B: "fixed", C: "fixed", D: "declined", E: "answered" }, "the team's moves");
  await delay(600);
  await shot(officePage, "01-before-office.png");
  await shot(page, "01-before-page.png");

  // 1. Looks right on the page, in the office's thread view.
  await openPin("A");
  await view.getByRole("button", { name: "Looks right" }).waitFor({ timeout: 15_000 }).catch(async (err) => { await shot(page, "FAILED-page-thread-view.png"); throw err; });
  await view.getByRole("button", { name: "Looks right" }).click();
  await view.getByText("You verified it").waitFor();
  await shot(page, "02-page-looks-right.png");
  await officeSays({ label: "Page comments · 4 to check", todo: "BCDE" }, "Looks right on the page");
  await pinsSay({ A: "done" }, "Looks right on the page");
  await shot(officePage, "02-office-after-page-looks-right.png");

  // 2. Still wrong from the page's own server (FysikLab's fallback: no browser, no Origin), on the comment the office
  // has open: it goes back to the team, and the office moves on to the next one waiting on the founder.
  const openKey = "B";
  const backId = M.B;
  const rowB = officePage.locator("li.order").filter({ hasText: "B ·" }).first();
  if (!(await rowB.locator("details.comment-thread[open]").count())) await rowB.locator("summary", { hasText: "Conversation" }).click();
  await rowB.getByRole("button", { name: "Still wrong" }).waitFor();
  assert.equal((await officeShows()).open, "B");
  const res = await fetch(`${url}/api/page-comments/${backId}/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ verdict: "still-wrong", note: "Still overlapping on a phone." }) });
  assert.equal(res.status, 200, await res.text());
  await waitUntil(async () => { const s = await officeShows(); return s.label === "Page comments · 1 open · 3 to check" && !s.yours.includes(openKey) && s.open !== openKey; }, LIVE)
    .catch(async () => assert.fail(`the office after Still wrong by API on ${openKey}: ${JSON.stringify(await officeShows())}`));
  await pinsSay({ [openKey]: "still-wrong" }, "Still wrong by API");
  await delay(400);
  await shot(officePage, "03-office-after-api-still-wrong.png");
  console.log(`  (the office had B open; sent back, it opened ${(await officeShows()).open || "none"} in its place)`);

  // 3. Looks right in the office while the page's thread view shows the same marker: the view and every pin follow.
  const rest = "C";
  await openPin(rest);
  await view.getByRole("button", { name: "Looks right" }).waitFor();
  await shot(page, "04-page-before-office-looks-right.png");
  const row = officePage.locator("li.order").filter({ hasText: `${rest} ·` }).first();
  if (!(await row.locator("details.comment-thread[open]").count())) await row.locator("summary", { hasText: "Conversation" }).click();
  await row.getByRole("button", { name: "Looks right" }).click();
  await view.getByRole("status").filter({ hasText: "Done" }).waitFor({ timeout: LIVE });
  assert.equal(await view.getByRole("button", { name: "Looks right" }).count(), 0, "the page's view no longer offers the verdict");
  await pinsSay({ [rest]: "done" }, "Looks right in the office");
  await officeSays({ label: "Page comments · 1 open · 2 to check" }, "Looks right in the office");
  await shot(page, "04-page-after-office-looks-right.png");
  await shot(officePage, "04-office-after-office-looks-right.png");

  // 4. OK on a decline, on the page.
  await openPin("D");
  await view.getByRole("button", { name: "OK", exact: true }).click();
  await view.getByRole("status").filter({ hasText: "Done" }).waitFor();
  await officeSays({ label: "Page comments · 1 open · 1 to check" }, "OK on the decline, on the page");
  await pinsSay({ D: "done" }, "OK on the decline");
  await shot(officePage, "05-office-after-page-ok-decline.png");

  // 5. OK on an answer, in the office.
  const rowE = officePage.locator("li.order").filter({ hasText: "E ·" }).first();
  if (!(await rowE.locator("details.comment-thread[open]").count())) await rowE.locator("summary", { hasText: "Conversation" }).click();
  await rowE.getByRole("button", { name: "OK", exact: true }).click();
  await officeSays({ label: "Page comments · 1 open", todo: openKey, yours: "" }, "OK on the answer, in the office");
  await pinsSay({ E: "done" }, "OK on the answer");
  const final = { A: "done", B: "done", C: "done", D: "done", E: "done", [openKey]: "still-wrong" };
  await pinsSay(final, "every verdict");
  await delay(400);
  await shot(officePage, "06-after-office.png");
  await shot(page, "06-after-page.png");

  // 6. The office tab holding the streams closes; at once the team fixes B again and a new item arrives. The streams
  // pass to another tab, and both changes reach every office tab that is left and every page tab.
  const lead1 = await holders(offices, "/api/events");
  assert.equal(lead1.length, 1, "one office tab holds the change stream");
  const lined = await inLine(offices.find((t) => t !== lead1[0]));
  await lead1[0].close();
  offices = offices.filter((t) => t !== lead1[0]);
  officePage = offices[0];
  agent.fixed(inbox, M.B);
  assert.equal((await addItem()).status, 200);
  await officeSays({ label: "Page comments · 1 to check", todo: "B", yours: "B" }, "the holder closed");
  await waitUntil(async () => (await Promise.all(offices.map(inLine))).every((n) => n === lined + 1), LIVE)
    .catch(async () => assert.fail(`in line after the holder closed: ${await Promise.all(offices.map(inLine))}, wanted ${lined + 1}`));
  await pinsSay({ B: "fixed" }, "the holder closed");
  assert.deepEqual(await streamCounts(), { officeChanges: 1, officeComments: 1, pageComments: 1 }, "handed over: still one of each");
  await shot(officePage, "07-office-after-holder-closed.png");

  // 7. The new holder reloads; meanwhile Looks right on B (by API) and another item. Every tab hears both.
  const lead2 = (await holders(offices, "/api/events"))[0];
  assert.ok(lead2, "another office tab took the change stream");
  const reloading = openOffice(lead2);
  await fetch(`${url}/api/page-comments/${M.B}/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ verdict: "verified" }) });
  assert.equal((await addItem()).status, 200);
  await reloading;
  await officeSays({ label: "Page comments", todo: "", yours: "" }, "the holder reloaded");
  await waitUntil(async () => (await Promise.all(offices.map(inLine))).every((n) => n === lined + 2), LIVE)
    .catch(async () => assert.fail(`in line after the holder reloaded: ${await Promise.all(offices.map(inLine))}, wanted ${lined + 2}`));
  final.B = "done";
  await pinsSay(final, "the holder reloaded");
  assert.deepEqual(await streamCounts(), { officeChanges: 1, officeComments: 1, pageComments: 1 }, "after the reload: still one of each");
  await shot(officePage, "08-office-after-holder-reloaded.png");

  // After a reload of the page and every office tab, the same.
  await page.reload();
  await page.locator(`.pin[data-id="${M.E}"]`).waitFor();
  for (const tab of offices) await openOffice(tab);
  await officeSays({ label: "Page comments", todo: "", yours: "" }, "a reload");
  assert.deepEqual(await pinsShow(page), final, "the page after a reload");
  await shot(officePage, "09-reloaded-office.png");
  await shot(page, "09-reloaded-page.png");
  assert.deepEqual(errors, [], "no page errors");
  console.log(`marker sync: verdicts on the page, by API and in the office reach both sides live with three office and four page tabs open, and the streams hand over on close and reload; evidence in ${out}`);
} finally {
  await browser?.close();
  lesson?.close();
  await office?.stop();
  if (errors.length) console.error(errors.join("\n"));
}

function matches(have, want) { return Object.entries(want).every(([k, v]) => have[k] === v); }
async function waitUntil(check, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await delay(100); }
  throw new Error("timed out");
}
