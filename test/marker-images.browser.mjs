// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/marker-images.browser.mjs
// Marker images, end to end: the founder's field on a marker's conversation takes pasted images and a 📷 screenshot, in
// the page's thread view (/embed/thread, framed by a stand-in lesson page on another origin) and in the office's team
// panel. The page offers its own screenshots (officeComment.onScreenshot: its orbit canvas, as FysikLab's canvas shot
// would); the office's 📷 asks the browser for a screen, window or tab, which headless Chromium cannot show, so there
// getDisplayMedia is a stand-in stream (a painted canvas) and everything after it (the still, the upload, the
// thumbnail, the send) is the real code. The agent is the real CLI (scripted lines, no model). Checked wide and at
// 390 px. Screenshots go to EVIDENCE_DIR (default: a temporary folder). Scratch office: own free ports, temporary
// HOME/data, no herdr, no integrations, headless only.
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
const home = await mkdtemp(join(tmpdir(), "marker-images-browser-"));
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
const url = `http://localhost:${port}`;
const pageOrigin = `http://localhost:${pagePort}`;
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });
const shot = async (target, name) => { await target.screenshot({ path: join(out, name) }); console.log(`  ${name}`); };
const beat = (ms = 700) => delay(ms);

/** A pasted image, as the browser hands one to a paste: a PNG file in the clipboard, no text. */
const paste = (target, selector, label) => target.evaluate(async ({ selector, label }) => {
  const c = document.createElement("canvas");
  c.width = 360; c.height = 220;
  const g = c.getContext("2d");
  g.fillStyle = "#b5523b"; g.fillRect(0, 0, 360, 220);
  g.fillStyle = "#fff"; g.font = "bold 26px sans-serif"; g.fillText(label, 24, 118);
  const blob = await new Promise((r) => c.toBlob(r, "image/png"));
  const data = new DataTransfer();
  data.items.add(new File([blob], "pasted.png", { type: "image/png" }));
  const field = document.querySelector(selector);
  field.focus();
  field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}, { selector, label });

/** Headless Chromium has no screen to pick: getDisplayMedia hands back a painted canvas's stream instead. */
const standInCapture = () => {
  if (!navigator.mediaDevices) return;
  navigator.mediaDevices.getDisplayMedia = async () => {
    const c = document.createElement("canvas");
    c.width = 800; c.height = 450;
    const g = c.getContext("2d");
    const paint = () => {
      g.fillStyle = "#1d3557"; g.fillRect(0, 0, 800, 450);
      g.fillStyle = "#f1faee"; g.font = "bold 34px sans-serif"; g.fillText("A shared window (stand-in)", 60, 220);
    };
    paint();
    setInterval(paint, 50);
    return c.captureStream(20);
  };
};

let office, lesson, browser;
const errors = [];
try {
  office = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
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
  const thread = async (id) => (await fetch(`${url}/api/page-comments/${id}`)).json();
  const founderEntries = async (id) => (await thread(id)).entries.filter((e) => e.from === "founder").map((e) => ({ kind: e.kind, verdict: e.verdict, text: e.text, images: e.images.length }));

  const bug = await founderMarker(url, teamId, pageOrigin, { text: "The planet's speed looks wrong here: it races around nothing.", kind: "bug", meta: { lesson: "kepler-1", pin: { screen: { x: 0.5, y: 0.47 }, world: null } } });
  agent.finding(inbox, bug);

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const size = { width: 1280, height: 800 };
  const pageCtx = await browser.newContext({ viewport: size });
  const officeCtx = await browser.newContext({ viewport: size });
  await officeCtx.addInitScript(standInCapture);
  const page = await pageCtx.newPage();
  const officePage = await officeCtx.newPage();
  for (const p of [page, officePage]) p.on("pageerror", (e) => errors.push(e.message));
  await Promise.all([page.goto(`${pageOrigin}${LESSON_PATH}?office=${encodeURIComponent(url)}`), officePage.goto(`${url}/#/world`)]);

  // ── The page's thread view ──────────────────────────────────────────────────────────────────────────────────────────
  // The page takes its own screenshots: its orbit canvas, handed to the office's view on request.
  await page.waitForFunction(() => !!window.officeComment);
  await page.evaluate(() => window.officeComment.onScreenshot(() => document.getElementById("orbit")));
  await page.locator(`.pin[data-id="${bug}"]`).click();
  const view = page.frameLocator('iframe[title="Conversation with the team"]');
  await view.getByText("Finding: the star is not at a focus").waitFor();
  const frame = () => page.frames().find((f) => f.url().endsWith("/embed/thread"));
  await paste(frame(), "textarea.say", "pasted on the page");
  await view.locator(".thumbs li:not(.uploading)").first().waitFor();
  await view.getByRole("button", { name: "Add a screenshot" }).click();
  await view.locator(".thumbs li:not(.uploading)").nth(1).waitFor();
  assert.equal(await view.locator(".thumbs li").count(), 2, "a pasted image and the page's screenshot wait as thumbnails");
  // A thumbnail can be removed before sending: a third paste, taken away again.
  await paste(frame(), "textarea.say", "removed again");
  await view.locator(".thumbs li:not(.uploading)").nth(2).waitFor();
  await view.getByRole("button", { name: "Remove image 3" }).click();
  assert.equal(await view.locator(".thumbs li").count(), 2);
  await view.getByLabel("Your reply").fill("On my screen it is like this, and the page's own shot beside it.");
  await beat();
  await shot(page, "01-page-thumbs-wide.png");
  await view.getByRole("button", { name: "Reply" }).click();
  await view.getByText("On my screen it is like this").waitFor();
  await view.locator(".entry.from-founder .media img").nth(1).waitFor();
  assert.equal(await view.locator(".thumbs li").count(), 0, "the thumbnails clear once sent");
  await beat();
  await shot(page, "02-page-reply-with-images-wide.png");
  assert.deepEqual((await founderEntries(bug)).at(-1), { kind: "reply", verdict: null, text: "On my screen it is like this, and the page's own shot beside it.", images: 2 });

  // A choice with its note and a screenshot.
  agent.question(inbox, bug);
  await view.getByRole("button", { name: "Choose Real eccentricity" }).waitFor();
  await view.getByLabel("Your reply").fill("This one, like the shot.");
  await view.getByRole("button", { name: "Add a screenshot" }).click();
  await view.locator(".thumbs li:not(.uploading)").first().waitFor();
  await view.getByRole("button", { name: "Choose Real eccentricity" }).click();
  await view.getByText("You chose Real eccentricity").waitFor();
  assert.deepEqual((await founderEntries(bug)).at(-1), { kind: "answer", verdict: null, text: "This one, like the shot.", images: 1 });

  // Still wrong, with a screenshot of what is still wrong.
  agent.fixed(inbox, bug);
  await view.getByRole("button", { name: "Still wrong" }).waitFor();
  await view.getByLabel("Your reply").fill("Still at the centre on my screen.");
  await view.getByRole("button", { name: "Add a screenshot" }).click();
  await view.locator(".thumbs li:not(.uploading)").first().waitFor();
  await beat();
  await shot(page, "03-page-still-wrong-with-screenshot-wide.png");
  await view.getByRole("button", { name: "Still wrong" }).click();
  await view.getByText("Still at the centre on my screen.").waitFor();
  assert.deepEqual((await founderEntries(bug)).at(-1), { kind: "verdict", verdict: "still-wrong", text: "Still at the centre on my screen.", images: 1 });

  // ── The office's team panel ─────────────────────────────────────────────────────────────────────────────────────────
  await officePage.locator(".world-top").waitFor({ timeout: 30_000 });
  await officePage.getByText("Cosmology").first().click();
  await officePage.locator(".section-label", { hasText: "Page comments" }).waitFor();
  const row = officePage.locator("li.order").filter({ hasText: "races around nothing" }).first();
  if (!(await row.locator("details.comment-thread[open]").count())) await row.locator("summary", { hasText: "Conversation" }).click();
  // The page's images show in the office's thread too.
  await row.getByText("On my screen it is like this").waitFor();
  agent.fixed(inbox, bug);
  await row.getByRole("button", { name: "Looks right" }).waitFor();
  const field = `textarea[aria-label="Reply on ${bug}"]`;
  await paste(officePage, field, "pasted in the office");
  await row.locator(".attached li:not(.uploading)").first().waitFor();
  await row.getByRole("button", { name: "Add a screenshot" }).click();
  await row.locator(".attached li:not(.uploading)").nth(1).waitFor();
  await officePage.locator(field).fill("Right now, on the phone too.");
  await row.locator(".comment-composer").scrollIntoViewIfNeeded();
  await beat();
  await shot(officePage, "04-office-thumbs-wide.png");
  await row.getByRole("button", { name: "Looks right" }).click();
  await officePage.waitForFunction(async (id) => (await (await fetch(`/api/page-comments/${id}`)).json()).state === "done", bug);
  assert.deepEqual((await founderEntries(bug)).at(-1), { kind: "verdict", verdict: "verified", text: "Right now, on the phone too.", images: 2 });
  // The page's view shows the office's verdict with its images.
  await view.getByText("Right now, on the phone too.").waitFor();
  await view.locator(".entry.from-founder").last().locator(".media img").nth(1).waitFor();
  await beat();
  await shot(page, "05-page-shows-office-verdict-images-wide.png");
  const doneRow = officePage.locator("li.order").filter({ hasText: "races around nothing" }).first();
  if (!(await doneRow.isVisible())) await officePage.locator("summary", { hasText: /done$/ }).first().click();
  if (!(await doneRow.locator("details.comment-thread[open]").count())) await doneRow.locator("summary", { hasText: "Conversation" }).click();
  await doneRow.getByText("Right now, on the phone too.").scrollIntoViewIfNeeded();
  await beat();
  await shot(officePage, "06-office-thread-with-images-wide.png");

  // A reply of images alone, sent from the office.
  const second = await founderMarker(url, teamId, pageOrigin, { text: "The orbit label covers the planet.", kind: "bug", meta: { lesson: "kepler-1", pin: { screen: { x: 0.3, y: 0.62 }, world: null } } });
  agent.finding(inbox, second);
  const row2 = officePage.locator("li.order").filter({ hasText: "The orbit label covers the planet." }).first();
  await row2.waitFor();
  if (!(await row2.locator("details.comment-thread[open]").count())) await row2.locator("summary", { hasText: "Conversation" }).click();
  const field2 = `textarea[aria-label="Reply on ${second}"]`;
  await officePage.locator(field2).waitFor();
  assert.equal(await row2.getByRole("button", { name: "Reply", exact: true }).isDisabled(), true, "nothing to send yet");
  await paste(officePage, field2, "a picture says it");
  await row2.locator(".attached li:not(.uploading)").first().waitFor();
  await row2.getByRole("button", { name: "Reply", exact: true }).click();
  await officePage.waitForFunction(async (id) => (await (await fetch(`/api/page-comments/${id}`)).json()).entries.at(-1).from === "founder", second);
  assert.deepEqual((await founderEntries(second)).at(-1), { kind: "reply", verdict: null, text: "", images: 1 });
  await page.close(); await officePage.close();
  await pageCtx.close(); await officeCtx.close();

  // ── 390 px ──────────────────────────────────────────────────────────────────────────────────────────────────────────
  agent.question(inbox, second);
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const officePhone = await browser.newContext({ viewport: { width: 1280, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
  await officePhone.addInitScript(standInCapture);
  const sideways = (target) => target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const inReach = async (locator, what) => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390 && box.width > 0, `${what} is within the screen (${JSON.stringify(box)})`);
  };
  try {
    const small = await phone.newPage();
    small.on("pageerror", (e) => errors.push(e.message));
    await small.goto(`${pageOrigin}${LESSON_PATH}?office=${encodeURIComponent(url)}`);
    await small.waitForFunction(() => !!window.officeComment);
    await small.evaluate(() => window.officeComment.onScreenshot(() => document.getElementById("orbit")));
    await small.locator(`.pin[data-id="${second}"]`).tap();
    const smallView = small.frameLocator('iframe[title="Conversation with the team"]');
    await smallView.getByRole("button", { name: "Choose Real eccentricity" }).waitFor();
    const smallFrame = small.frames().find((f) => f.url().endsWith("/embed/thread"));
    await paste(smallFrame, "textarea.say", "pasted on a phone");
    await smallView.locator(".thumbs li:not(.uploading)").first().waitFor();
    await smallView.getByRole("button", { name: "Add a screenshot" }).tap();
    await smallView.locator(".thumbs li:not(.uploading)").nth(1).waitFor();
    await smallView.getByLabel("Your reply").fill("Gentler would hide it less.");
    await beat();
    await shot(small, "07-phone-page-thumbs.png");
    assert.ok((await sideways(small)) <= 0, "no sideways scroll on the page at 390 px");
    assert.ok((await sideways(smallFrame)) <= 0, "no sideways scroll in the thread view at 390 px");
    // Wholly inside the conversation's panel too, top to bottom, with the thumbnails there: the view itself does not scroll.
    const panelBox = await small.locator('iframe[title="Conversation with the team"]').boundingBox();
    for (const name of ["Add a screenshot", "Reply"]) {
      const box = await smallView.getByRole("button", { name, exact: true }).boundingBox();
      assert.ok(box.y >= panelBox.y && box.y + box.height <= panelBox.y + panelBox.height && box.y + box.height <= 844, `${name} is wholly in the panel (${JSON.stringify(box)} in ${JSON.stringify(panelBox)})`);
    }
    assert.equal(await smallFrame.evaluate(() => document.scrollingElement.scrollTop), 0, "the thread view needed no scrolling to show its field");
    for (const name of ["Add a screenshot", "Reply", "Remove image 2"]) await inReach(smallView.getByRole("button", { name, exact: true }), name);
    await smallView.getByRole("button", { name: "Reply", exact: true }).tap();
    await smallView.getByText("Gentler would hide it less.").waitFor();
    await smallView.locator(".entry.from-founder").last().locator(".media img").nth(1).waitFor();
    await beat();
    await shot(small, "08-phone-page-sent.png");

    const officeSmall = await officePhone.newPage();
    officeSmall.on("pageerror", (e) => errors.push(e.message));
    await officeSmall.goto(`${url}/#/world`);
    await officeSmall.locator(".world-top").waitFor({ timeout: 30_000 });
    await officeSmall.locator(".team-name", { hasText: "Cosmology" }).first().click();
    await officeSmall.locator(".section-label", { hasText: "Page comments" }).waitFor();
    await officeSmall.setViewportSize({ width: 390, height: 844 });
    const row3 = officeSmall.locator("li.order").filter({ hasText: "The orbit label covers the planet." }).first();
    await row3.locator("details.comment-thread[open]").waitFor();
    const field3 = `textarea[aria-label="Reply on ${second}"]`;
    await paste(officeSmall, field3, "pasted in the office");
    await row3.locator(".attached li:not(.uploading)").first().waitFor();
    await row3.getByRole("button", { name: "Add a screenshot" }).tap();
    await row3.locator(".attached li:not(.uploading)").nth(1).waitFor();
    await officeSmall.locator(field3).fill("Keep the label outside the ring.");
    await row3.locator(".comment-composer").scrollIntoViewIfNeeded();
    await beat();
    await shot(officeSmall, "09-phone-office-thumbs.png");
    assert.ok((await sideways(officeSmall)) <= 0, "no sideways scroll in the office at 390 px");
    for (const name of ["Add a screenshot", "Reply", "Remove image 2"]) await inReach(row3.getByRole("button", { name, exact: true }), name);
    await row3.getByRole("button", { name: /^Gentler orbit/ }).tap();
    await row3.getByText("You chose Gentler orbit").waitFor();
    assert.deepEqual((await founderEntries(second)).at(-1), { kind: "answer", verdict: null, text: "Keep the label outside the ring.", images: 2 });
    await row3.getByText("Keep the label outside the ring.").scrollIntoViewIfNeeded();
    await beat();
    await shot(officeSmall, "10-phone-office-chosen-with-images.png");
  } finally {
    await phone.close();
    await officePhone.close();
  }
  assert.deepEqual(errors, [], "no page errors");
  console.log(`marker images: pasted images and screenshots in both views, wide and at 390 px; evidence in ${out}`);
} finally {
  await browser?.close();
  lesson?.close();
  await office?.stop();
  if (errors.length) console.error(errors.join("\n"));
}
