// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/item-cards.browser.mjs
// Office items in the card look marker cards share (the parts in Card.tsx): a decision with options, the
// recommended one marked, and an image; a try-it with a video; a milestone with what was fixed and a screenshot. Each is
// a card with a badge, a title, its words, its images and videos inline, the options, and the whose-turn line; every item
// behaviour stays: an option with your own words as its note, the always-open field, Accept and Needs changes, the card's
// thread. Checked in the inbox, in the 3D office's answer window (its reply bar below the card, covering none of it) and
// at phone width (390 px). Screenshots go to EVIDENCE_DIR (default: a temporary folder); ITEM_CARDS_BEFORE=1 only takes
// them (for the look before cards), without the card checks.
// Scratch office: own free port, temporary HOME/data, no herdr, no integrations, headless only.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const before = process.env.ITEM_CARDS_BEFORE === "1";
const root = resolve(import.meta.dirname, "..");
const assets = join(root, "scripts/demo-assets/marker-cards");
const home = await mkdtemp(join(tmpdir(), "item-cards-browser-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const { port } = socket.address();
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });
const prefix = before ? "before" : "after";
const shot = async (target, name) => { await target.screenshot({ path: join(out, `${prefix}-${name}`) }); console.log(`  ${prefix}-${name}`); };

let office, browser;
const errors = [];
try {
  office = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, stdio: "ignore",
  });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/state`)).ok) break; } catch {}
    if (i === 100) throw new Error("Scratch office did not start");
    await delay(100);
  }
  const post = async (path, body) => {
    const res = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(res.ok, await res.clone().text());
    return res.json();
  };
  const session = { harness: "manual", sessionId: "ada" };
  const project = { name: "Orbits", root: join(home, "orbits") };
  const task = { title: "Kepler lesson", objective: "Make the orbit lesson true to Kepler" };
  const submit = async (item) => (await post("/api/agent/items", { session, project, task, item })).itemId;
  const decide = await submit({
    key: "star", type: "decide", title: "Where should the star sit in the orbit drawing?",
    request: "The drawing puts the star in the centre; Kepler's first law puts it at a focus. I need this before I redraw chapter 3.",
    context: "Checked on desktop and phone.",
    options: [{ id: "a", label: "At a focus", consequence: "True to Kepler; the orbit looks lopsided at first (this explanation is long enough for the founder to choose from the card alone)" }, { id: "b", label: "In the centre", consequence: "Rounder and calmer, but wrong (this explanation is long enough for the founder to choose from the card alone)" }],
    recommendation: "At a focus: the lesson is about Kepler's first law.",
    evidence: [{ kind: "image", path: join(assets, "orbit-centre.png"), caption: "Now: the star in the centre" }, { kind: "image", path: join(assets, "orbit-focus.png"), caption: "Proposed: the star at a focus" }],
  });
  const tryIt = await submit({
    key: "speed", type: "try", title: "Try the planet's speed along the orbit",
    request: "It should speed up near the star and slow down far from it.",
    check: "Watch one lap: faster at the near end, slower at the far end.",
    evidence: [{ kind: "video", path: join(assets, "orbit-centre.webm"), caption: "One lap, recorded headless" }],
  });
  const milestone = await submit({
    key: "redraw", type: "milestone", title: "Chapter 3 redrawn with the star at a focus",
    context: "The founder chose the focus.", fixed: "The star sits at the right focus; the orbit is an ellipse with e = 0.5.",
    evidence: [{ kind: "image", path: join(assets, "orbit-focus.png"), caption: "Chapter 3, after" }],
  });

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));

  // The inbox: the decision sheet, then the try-it and the milestone.
  await page.goto(`${url}/#/needs?item=${decide}`);
  const question = page.locator(`[data-decision-id="${decide}"]`);
  await question.getByRole("heading", { name: /Where should the star sit/ }).waitFor();
  await delay(400);
  await shot(page, "01-inbox-decide.png");
  if (!before) {
    assert.match(await question.getAttribute("class"), /\bitem-card\b/);
    await question.locator(".card-badge", { hasText: "Decide" }).waitFor();
    assert.equal(await question.locator(".card-media img").count(), 2, "the decision shows its images inline");
    assert.match(await question.locator(".card-options .option.recommended").textContent(), /At a focus/, "the recommended option is marked");
    await question.locator(".turn.you", { hasText: /Your turn: .+ asks you to decide/ }).waitFor();
    // An image enlarges in the top layer and Escape puts it away.
    await question.getByRole("button", { name: "Enlarge Now: the star in the centre" }).click();
    await page.getByRole("dialog", { name: "Enlarged Now: the star in the centre" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Enlarged Now: the star in the centre" }).waitFor({ state: "detached" });
  }
  // An option with your own words as its note: the field stays open, the option sends both.
  await question.getByRole("textbox").fill("Yes, and label the focus.");
  await question.getByRole("button", { name: /At a focus/ }).click();
  for (let i = 0; ; i++) {
    const d = await (await fetch(`${url}/api/items/${decide}`)).json();
    if (d.replies.some((r) => r.choice === "a" && r.text === "Yes, and label the focus.")) break;
    if (i === 50) throw new Error("the choice with its note did not reach the office");
    await delay(100);
  }

  await page.goto(`${url}/#/needs?item=${tryIt}`);
  await page.getByRole("heading", { name: /Try the planet's speed/ }).waitFor();
  await delay(600);
  await shot(page, "02-inbox-try.png");
  if (!before) {
    assert.equal(await page.locator(".item-card .card-media video").count(), 1, "the try-it shows its video inline");
    await page.locator(".item-card .card-badge", { hasText: "Try it" }).waitFor();
  }

  await page.goto(`${url}/#/needs?item=${milestone}`);
  await page.getByRole("heading", { name: /Chapter 3 redrawn/ }).waitFor();
  await delay(400);
  await shot(page, "03-inbox-milestone.png");
  if (!before) {
    await page.locator(".item-card .card-badge", { hasText: "Review" }).waitFor();
    assert.equal(await page.locator(".item-card .card-media img").count(), 1, "the milestone shows its image inline");
  }
  // Needs changes takes the field's words; Accept takes none. Both stay where they were.
  await page.getByRole("textbox").first().fill("Label the focus with an F.");
  await page.getByRole("button", { name: "Request changes" }).click();
  for (let i = 0; ; i++) {
    const d = await (await fetch(`${url}/api/items/${milestone}`)).json();
    if (d.replies.some((r) => r.action === "request_changes" && r.text === "Label the focus with an F.")) break;
    if (i === 50) throw new Error("request changes did not reach the office");
    await delay(100);
  }

  // The 3D office's answer window: the same card over the office.
  await page.goto(`${url}/#/world`);
  await page.locator(".world-top").waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: /in line/ }).click();
  const dialog = page.getByRole("dialog", { name: "Answer" });
  await dialog.getByRole("heading", { name: /Try the planet's speed/ }).waitFor();
  await delay(600);
  await shot(page, "04-office-answer-try.png");
  if (!before) {
    await dialog.locator(".item-card .card-badge", { hasText: "Try it" }).waitFor();
    // The reply bar sits below what scrolls: in view from the start, and over none of the card (the video, the context).
    const [body, foot, video, approve] = await Promise.all([".answer-body", ".answer-foot", ".item-card video", ".answer-foot .respond"].map((s) => dialog.locator(s).first().boundingBox()));
    assert.ok(body && foot && video && approve, "the dialog has a scrolling body and a footer with the reply bar");
    assert.ok(body.y + body.height <= foot.y + 1, "the card scrolls above the reply bar, never behind it");
    assert.ok(video.y + video.height <= foot.y, "the video is not covered by the reply bar");
    assert.ok(foot.y + foot.height <= 900, "the reply bar is on screen");
  }
  await dialog.getByRole("button", { name: "Approve" }).click();
  for (let i = 0; ; i++) {
    const d = await (await fetch(`${url}/api/items/${tryIt}`)).json();
    if (d.replies.some((r) => r.action === "accept")) break;
    if (i === 50) throw new Error("approve did not reach the office");
    await delay(100);
  }

  // Phone width: the item card has no sideways scroll and its buttons are in reach.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const small = await phone.newPage();
  small.on("pageerror", (e) => errors.push(e.message));
  const fresh = await submit({
    key: "label", type: "decide", title: "How should the focus be labelled?", request: "A letter or a word on the drawing.",
    options: [{ id: "a", label: "F", consequence: "Short, as in the textbook (this explanation is long enough for the founder to choose from the card alone)" }, { id: "b", label: "Focus", consequence: "Clearer for a first read (this explanation is long enough for the founder to choose from the card alone)" }],
    recommendation: "F", evidence: [{ kind: "image", path: join(assets, "orbit-focus.png"), caption: "Where the label goes" }],
  });
  await small.goto(`${url}/#/needs?item=${fresh}`);
  await small.getByRole("heading", { name: /How should the focus be labelled/ }).waitFor();
  await delay(500);
  await shot(small, "05-phone-decide.png");
  if (!before) {
    const wide = await small.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(wide <= 0, `no sideways scroll at 390 px (${wide} px too wide)`);
    for (const name of [/^F/, /^Focus/]) {
      const box = await small.getByRole("button", { name }).first().boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 390, "each option is within the screen");
    }
  }
  await small.close();
  await phone.close();
  await page.close();
  await context.close();
  assert.deepEqual(errors, [], "no page errors");
  console.log(`item cards: ${before ? "before screenshots taken" : "inbox, office and phone ok"}; evidence in ${out}`);
} finally {
  await browser?.close();
  await office?.stop();
  if (process.env.EVIDENCE_DIR) await rm(home, { recursive: true, force: true });
  else console.log(`(evidence kept in ${out})`);
  if (errors.length) console.error(errors.join("\n"));
}
