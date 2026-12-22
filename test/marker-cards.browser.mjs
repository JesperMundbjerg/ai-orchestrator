// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/marker-cards.browser.mjs
// Marker cards, end to end. A stand-in lesson page on another origin draws its own markers from the office's
// status events and opens the office's card conversation on one; the same thread shows in the office's team panel in the
// office's look. The agent's side is the real CLI against the scratch office (scripted lines, no model): a finding with
// an image and a video, a question with options, "fixed, please check". The founder replies, chooses and checks on the
// page, both sides update live, the page restyles the office's view with its theme tokens, and a planning thread starts
// on a chapter heading. At phone width both sides fit and the office's one field gives a choice its note. Screenshots and a side-by-side video of the round trip go to EVIDENCE_DIR (default: a temporary
// folder). Scratch office: own free ports, temporary HOME/data, no herdr, no integrations, headless only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rename, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { agent, founderMarker, LESSON_PATH, seedTeam, serveLesson } from "../scripts/demo-assets/marker-cards/scene.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const home = await mkdtemp(join(tmpdir(), "marker-cards-browser-"));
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
const videos = join(home, "videos");
await mkdir(out, { recursive: true });
await mkdir(videos, { recursive: true });
const shot = async (target, name) => { await target.screenshot({ path: join(out, name) }); console.log(`  ${name}`); };
const beat = (ms = 900) => delay(ms);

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
  // The agent: the real CLI in the lead's checkout, speaking for its session, against the scratch office only.
  const inbox = (args) => execFileSync(join(root, "bin/inbox"), args, { cwd: leadCwd, env: { PATH: process.env.PATH ?? "", HOME: home, INBOX_URL: url }, encoding: "utf8" });
  const thread = async (id) => (await fetch(`${url}/api/page-comments/${id}`)).json();

  // The founder's marker on the orbit, as the page's widget sends it; the agent answers with a finding card.
  const bug = await founderMarker(url, teamId, pageOrigin, { text: "The planet's speed looks wrong here: it races around nothing.", kind: "bug", meta: { lesson: "kepler-1", pin: { screen: { x: 0.5, y: 0.47 }, world: null } } });
  agent.finding(inbox, bug);

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  // Both sides recorded from the same moment, so the video can show them side by side.
  const size = { width: 1280, height: 800 };
  const [pageCtx, officeCtx] = await Promise.all([
    browser.newContext({ viewport: size, recordVideo: { dir: join(videos, "page"), size } }),
    browser.newContext({ viewport: size, recordVideo: { dir: join(videos, "office"), size } }),
  ]);
  const page = await pageCtx.newPage();
  const officePage = await officeCtx.newPage();
  for (const p of [page, officePage]) p.on("pageerror", (e) => errors.push(e.message));
  await Promise.all([page.goto(`${pageOrigin}${LESSON_PATH}?office=${encodeURIComponent(url)}`), officePage.goto(`${url}/#/world`)]);

  // Office: the team's panel, its page comments.
  await officePage.locator(".world-top").waitFor({ timeout: 30_000 });
  await officePage.getByText("Cosmology").first().click();
  await officePage.locator(".section-label", { hasText: "Page comments" }).waitFor();
  const officeItem = (text) => officePage.locator("li.order").filter({ hasText: text }).first();
  const bugItem = officeItem("races around nothing");
  await bugItem.waitFor();

  // Page: its own marker from the status events, in its own colours; a click opens the office's card conversation.
  const pin = page.locator(`.pin[data-id="${bug}"]`);
  await pin.waitFor();
  // The page opens the office from its own controls (data-button="none"): the loader adds no button of its own.
  assert.equal(await page.locator('body > button[aria-expanded]').count(), 0, "the loader added its Comment button to a page that asked for none");
  await beat();
  await shot(page, "01-page-marker.png");
  await pin.click();
  const view = page.frameLocator('iframe[title="Conversation with the team"]');
  await view.getByText("Finding: the star is not at a focus").waitFor();
  await view.locator("video").waitFor();
  await view.locator("img").first().waitFor();
  assert.equal(await view.locator("video").getAttribute("src").then((s) => s.startsWith("/uploads/")), true, "the video is an upload the office serves");
  await beat(1500);
  await shot(page, "02-page-finding-card.png");

  // Office: the same thread, in the office's own look.
  if (!(await bugItem.locator("details.comment-thread[open]").count())) await bugItem.locator("summary", { hasText: "Conversation" }).click();
  await bugItem.locator(".marker-card video").waitFor();
  await bugItem.locator(".marker-card").first().scrollIntoViewIfNeeded();
  await beat();
  await shot(officePage, "03-office-finding-card.png");

  // Founder replies on the page (Enter sends); the office shows it at once.
  await view.getByLabel("Your reply").fill("Yes, and the label talks about the focus too. Which way do you want to fix it?");
  await view.getByLabel("Your reply").press("Enter");
  await view.getByText("Which way do you want to fix it?").waitFor();
  await bugItem.getByText("Which way do you want to fix it?").waitFor();
  await beat();

  // Agent: a question with options; both sides show the choice live.
  agent.question(inbox, bug);
  await view.getByRole("button", { name: "Choose Real eccentricity" }).waitFor();
  await bugItem.getByRole("button", { name: /^Real eccentricity/ }).waitFor();
  await bugItem.locator(".marker-card .option.recommended").waitFor();
  assert.match(await view.getByRole("status").textContent(), /Your turn: Ada asks you to choose/);
  await bugItem.locator(".marker-card .card-options").scrollIntoViewIfNeeded();
  await beat(1200);
  await shot(page, "04-page-question-options.png");
  await shot(officePage, "05-office-question-options.png");

  // Founder chooses on the page; the office hears the choice.
  await view.getByRole("button", { name: "Choose Real eccentricity" }).click();
  await view.getByText("You chose Real eccentricity").waitFor();
  await bugItem.getByText("You chose Real eccentricity").waitFor();
  assert.equal((await thread(bug)).status, "working");
  await beat();

  // Agent: fixed, please check.
  agent.fixed(inbox, bug);
  await view.getByText("Fixed: please check").first().waitFor();
  await view.getByRole("button", { name: "Looks right" }).waitFor();
  await page.evaluate(() => { window.orbitFocus = "focus"; });
  await beat(1200);
  await shot(page, "06-page-fixed-check.png");

  // The page's look and the office's look on the same view.
  await page.locator("#look").click();
  await beat(800);
  await shot(page, "07-page-same-thread-office-look.png");
  await page.locator("#look").click();
  await beat(600);

  await view.getByRole("button", { name: "Looks right" }).click();
  await view.getByText("You verified it").waitFor();
  await page.locator(`.pin[data-id="${bug}"][data-state="done"]`).waitFor();
  assert.equal((await thread(bug)).state, "done");
  await beat();

  // Planning: the founder starts a conversation on a chapter heading, not a bug.
  await page.evaluate(() => window.officeComment.closeThread());
  await page.locator("#plan-3").click();
  const widget = page.frameLocator('iframe[title="Comment to a team"]');
  await widget.getByLabel("Team").waitFor();
  await widget.getByLabel("Team").selectOption(teamId);
  assert.equal(await widget.getByLabel("Kind (optional)").inputValue(), "plan", "the page preset the kind");
  await widget.getByLabel("Comment").fill("Let's plan this chapter: readers should see equal areas before they meet the formula.");
  await beat(600);
  await widget.getByRole("button", { name: "Send" }).click();
  await widget.getByText(/^Sent to Cosmology/).waitFor();
  const chip = page.locator("#chips-chapter-3 .pin");
  await chip.waitFor();
  const planId = await chip.getAttribute("data-id");
  await page.evaluate(() => window.officeComment.close());
  agent.plan(inbox, planId);
  await page.locator(`#chips-chapter-3 .pin[data-state="asked"]`).waitFor();
  await chip.click();
  await view.getByRole("button", { name: "Choose Show it first" }).waitFor();
  await beat(1200);
  await shot(page, "08-page-plan-options.png");
  await view.getByLabel("Your reply").fill("Yes, and keep the shading under a minute.");
  await view.getByRole("button", { name: "Choose Show it first" }).click();
  await view.getByText("You chose Show it first").waitFor();
  agent.working(inbox, planId);
  await view.getByText("Good: I'll draft the live shading first").waitFor();
  await beat(1200);
  await shot(page, "09-page-plan-chosen.png");

  const planItem = officeItem("Let's plan this chapter");
  await planItem.waitFor();
  if (!(await planItem.locator("details.comment-thread[open]").count())) await planItem.locator("summary", { hasText: "Conversation" }).click();
  await planItem.getByText("Good: I'll draft the live shading first").waitFor();
  await planItem.locator(".marker-card").first().scrollIntoViewIfNeeded();
  await beat(1200);
  await shot(officePage, "10-office-plan-thread.png");

  const planThread = await thread(planId);
  // On a comment of kind "plan" every word of the team's is a plan card, its follow-up included.
  assert.deepEqual(planThread.entries.map((e) => e.card?.type ?? e.kind), ["comment", "plan", "choice", "plan"]);
  assert.equal(planThread.kind, "plan");
  assert.deepEqual(errors, [], "no page errors");

  await Promise.all([page.close(), officePage.close()]);
  const [pageVideo, officeVideo] = [await page.video().path(), await officePage.video().path()];
  await Promise.all([pageCtx.close(), officeCtx.close()]);
  // Side by side when ffmpeg is there; else the two recordings as they are.
  const ffmpeg = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"].find((p) => existsSync(p));
  if (ffmpeg) {
    execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-i", pageVideo, "-i", officeVideo, "-filter_complex",
      "[0:v]scale=960:600,setsar=1[l];[1:v]scale=960:600,setsar=1[r];[l][r]hstack=inputs=2,format=yuv420p[v]", "-map", "[v]", "-c:v", "libx264", "-crf", "26", "-preset", "veryfast", "-movflags", "+faststart",
      join(out, "round-trip-page-and-office.mp4")]);
    console.log("  round-trip-page-and-office.mp4");
  } else {
    await rename(pageVideo, join(out, "round-trip-page.webm"));
    await rename(officeVideo, join(out, "round-trip-office.webm"));
    console.log("  round-trip-page.webm, round-trip-office.webm");
  }

  // Phone width (390 px): the page's thread view and the office's marker card fit with no sideways scroll, and their
  // buttons are in reach. A fresh question, so there are options to choose and the one field to write in.
  const phoneQ = await founderMarker(url, teamId, pageOrigin, { text: "On a phone the orbit label covers the planet.", kind: "bug", meta: { lesson: "kepler-1", pin: { screen: { x: 0.3, y: 0.62 }, world: null } } });
  agent.question(inbox, phoneQ);
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const officePhone = await browser.newContext({ viewport: { width: 1280, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
  const inReach = async (locator, what) => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390 && box.width > 0, `${what} is within the screen (${JSON.stringify(box)})`);
  };
  const sideways = (target) => target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  try {
    const small = await phone.newPage();
    small.on("pageerror", (e) => errors.push(e.message));
    await small.goto(`${pageOrigin}${LESSON_PATH}?office=${encodeURIComponent(url)}`);
    await small.locator(`.pin[data-id="${phoneQ}"]`).tap();
    const smallView = small.frameLocator('iframe[title="Conversation with the team"]');
    await smallView.getByRole("button", { name: "Choose Real eccentricity" }).waitFor();
    await beat();
    await shot(small, "11-phone-page-thread.png");
    const frame = small.frames().find((f) => f.url().endsWith("/embed/thread"));
    assert.ok(frame, "the thread view is its own page");
    assert.ok((await sideways(small)) <= 0, "no sideways scroll on the page at 390 px");
    assert.ok((await sideways(frame)) <= 0, "no sideways scroll in the thread view at 390 px");
    for (const name of ["Choose Real eccentricity", "Choose Gentler orbit", "Reply"]) await inReach(smallView.getByRole("button", { name, exact: true }), name);
    await inReach(smallView.getByLabel("Your reply"), "the field");

    // Below 900 px the office hides its Projects list (a team opens by walking up to it), so the team panel is opened
    // wide and the window then narrowed to a phone's width.
    const officeSmall = await officePhone.newPage();
    officeSmall.on("pageerror", (e) => errors.push(e.message));
    await officeSmall.goto(`${url}/#/world`);
    await officeSmall.locator(".world-top").waitFor({ timeout: 30_000 });
    await officeSmall.locator(".team-name", { hasText: "Cosmology" }).first().click();
    await officeSmall.locator(".section-label", { hasText: "Page comments" }).waitFor();
    await officeSmall.setViewportSize({ width: 390, height: 844 });
    const row = officeSmall.locator("li.order").filter({ hasText: "On a phone the orbit label" }).first();
    await row.locator("details.comment-thread[open]").waitFor();
    const option = row.getByRole("button", { name: /^Real eccentricity/ });
    // One field: while the comment's conversation is open the team's message box gives way, and the office itself
    // brings the comment's field and its Reply fully into the panel's view (the test does not scroll here).
    const panel = officeSmall.locator(".chat-panel");
    const shownWhole = async (locator, what) => {
      const [box, area] = await Promise.all([locator.boundingBox(), panel.locator(".panel-info").boundingBox()]);
      assert.ok(box && area && box.y >= area.y - 1 && box.y + box.height <= area.y + area.height + 1 && box.y + box.height <= 844 && box.x >= 0 && box.x + box.width <= 390,
        `${what} is wholly in view (${JSON.stringify(box)} in ${JSON.stringify(area)})`);
    };
    await beat();
    assert.equal(await panel.locator("textarea").count(), 1, "one field in the team panel while a comment's conversation is open");
    await panel.getByRole("button", { name: "Write to Cosmology" }).waitFor();
    await shownWhole(row.getByRole("button", { name: "Reply", exact: true }), "the comment's Reply");
    await shownWhole(row.getByLabel(`Reply on ${phoneQ}`), "the comment's field");
    await shot(officeSmall, "12-phone-office-marker-card.png");
    assert.ok((await sideways(officeSmall)) <= 0, "no sideways scroll in the office at 390 px");
    await inReach(option, "the recommended option");
    await inReach(row.getByRole("button", { name: /^Gentler orbit/ }), "the other option");
    await inReach(row.getByLabel(`Reply on ${phoneQ}`), "the one field");
    // The one field: an option takes its words as the note.
    await row.getByLabel(`Reply on ${phoneQ}`).fill("Keep the label outside the ring.");
    await row.getByText("with your note").first().waitFor();
    await option.click();
    await row.getByText("You chose Real eccentricity").waitFor();
    const chosen = await thread(phoneQ);
    assert.deepEqual([chosen.entries.at(-1).card?.type, chosen.entries.at(-1).text], ["choice", "Keep the label outside the ring."]);
    await smallView.getByText("You chose Real eccentricity").waitFor();
    // The choice reaches the lead as a message in the team chat; the panel stays with the comment, its field in view.
    await beat();
    await shownWhole(row.getByRole("button", { name: "Reply", exact: true }), "the comment's Reply after the choice");
    await shot(officeSmall, "13-phone-office-chosen.png");
    await shot(small, "14-phone-page-chosen.png");
    // The team's message box comes back when the founder turns to the team: the comment's conversation closes.
    await panel.getByRole("button", { name: "Write to Cosmology" }).click();
    await panel.getByLabel("Message Cosmology").waitFor();
    assert.equal(await row.locator("details.comment-thread[open]").count(), 0, "the comment's conversation closed");
    assert.equal(await panel.locator("textarea").count(), 1, "one field: the team's again");
  } finally {
    await phone.close();
    await officePhone.close();
  }
  assert.deepEqual(errors, [], "no page errors at phone width");
  console.log(`marker cards: page and office round trip ok, and both fit a phone; evidence in ${out}`);
} finally {
  await browser?.close();
  lesson?.close();
  await office?.stop();
  if (!process.env.EVIDENCE_DIR) console.log(`(evidence kept in ${out})`);
  await rm(videos, { recursive: true, force: true });
  if (errors.length) console.error(errors.join("\n"));
}
