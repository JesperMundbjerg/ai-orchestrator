// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/comments-queue.browser.mjs
// The office's one queue of page comments (CommentsQueue.tsx) with the commented page beside it. Every comment is made up,
// on a stand-in lesson that carries the office's own embed (as a real page does) and on two small pages served here.
// Checked in a real browser: the count and the list across teams (a deleted team's comment too); a verdict given in the
// office shows on the framed page and one given on the framed page takes the comment off the office's list, neither with a
// reload; the next one waiting opens; one frame, kept from comment to comment on the same page and gone when the queue
// closes; the office's 3D draws nothing while the queue is open; a page that keeps grabbing the keyboard does not get it
// while the founder writes; what is half written survives; a page that opens comments itself is asked to, by link or message; a page that cannot be shown says why; a narrow window takes turns between comment and page.
// Scratch office: own free ports, temporary HOME and data, no herdr, no integrations, headless only. Screenshots go to
// EVIDENCE_DIR (default: a temporary folder). BROWSER_CHANNEL=chrome runs the installed Chrome, whose frames follow the
// focus policy; Playwright's own Chromium does not know it and tests the fallback.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir } from "node:fs/promises";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { nameAgentAt } from "./helpers.ts";
import { agent, LESSON_PATH, media, seedTeam, serveLesson } from "../scripts/demo-assets/marker-cards/scene.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const home = await mkdtemp(join(tmpdir(), "comments-queue-browser-"));
const freePort = async () => {
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const { port } = socket.address();
  await new Promise((r) => socket.close(r));
  assert.notEqual(port, 4870);
  return port;
};
const [port, pagePort, plainPort] = [await freePort(), await freePort(), await freePort()];
const url = `http://127.0.0.1:${port}`;
// The pages on another host name than the office, as the founder's own are.
const lessonUrl = `http://localhost:${pagePort}${LESSON_PATH}?office=${encodeURIComponent(url)}`;
const plainOrigin = `http://localhost:${plainPort}`;
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });
const shot = async (target, name) => { await target.screenshot({ path: join(out, name) }); console.log(`  ${name}`); };
const LIVE = 5_000;
const until = async (check, what, ms = LIVE) => {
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

// A page that opens comments itself (pageTalk.ts), as FysikLab does: it notes each one, takes the link's out of its address
// and then says it is ready, late with ?wait. `talk` is the conversation it shows. It knows every comment but `unknown`,
// which it answers with no; `mute` answers nothing.
const unknown = [];
const TALKS = () => `<!doctype html><title>Talking page</title><h1>Talks</h1><script>
  window.opened = []; window.talk = null; window.unknown = ${JSON.stringify(unknown)}; const office = location.ancestorOrigins[0], q = new URLSearchParams(location.search);
  if (q.has("comment")) { opened.push("link " + q.get("comment")); if (!unknown.includes(q.get("comment"))) talk = q.get("comment"); q.delete("comment"); history.replaceState(null, "", location.pathname + "?" + q + location.hash); }
  addEventListener("message", (e) => {
    if (e.source !== parent || e.origin !== office || e.data?.type !== "office-queue:open" || e.data.version !== 1) return;
    opened.push("message " + e.data.id);
    const ok = !unknown.includes(e.data.id);
    if (window.mute) return;
    if (ok) talk = e.data.id;
    parent.postMessage({ type: "office-queue:opened", version: 1, id: e.data.id, ok }, office);
  });
  setTimeout(() => parent.postMessage({ type: "office-queue:ready", version: 1 }, office), q.has("wait") ? 2500 : 50);
</script>`;

let office, lesson, plain, browser;
const errors = [];
try {
  office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
    cwd: root,
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false", INBOX_LAUNCHAGENT: "0",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, stdio: "ignore",
  });
  await until(async () => (await fetch(`${url}/api/world`)).ok, "scratch office did not start", 15_000);
  lesson = await serveLesson(pagePort);
  // A page that takes the keyboard whenever it can, and one with nothing on it.
  plain = createHttp((req, res) => {
    const grabs = req.url.startsWith("/grabs");
    if (req.url === "/away") { res.writeHead(307, { location: "http://elsewhere.invalid/" }); return res.end(); }
    if (req.url.startsWith("/talks")) { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); return res.end(TALKS()); }
    if (req.url === "/refuses") res.setHeader("x-frame-options", "DENY");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(`<!doctype html><title>${grabs ? "Grabbing page" : "Quiet page"}</title><body style="font:16px system-ui;padding:20px"><h1>${grabs ? "This page keeps taking the keyboard" : "A quiet page"}</h1><p id="two">Part two</p><input id="own" aria-label="The page's own field">
      ${grabs ? `<script>setInterval(() => { window.focus(); document.getElementById("own").focus(); }, 60)</script>` : ""}`);
  });
  await new Promise((r) => plain.listen(plainPort, "127.0.0.1", r));

  const { teamId, leadCwd } = await seedTeam(url, home);
  /** Another standing team with a lead of its own, so its comments reach it. */
  const team = async (name, lead) => {
    const cwd = join(home, lead);
    await mkdir(cwd, { recursive: true });
    await api("POST", "/api/agent/items", { session: { harness: "claude", sessionId: `s-${lead}`, cwd }, project: { name: "lessons" }, item: { type: "milestone", fixed: `${name} drafted.`, title: `${name} drafted` } });
    const { id } = await api("POST", "/api/world/teams", { name, standing: true, purpose: `The ${name} lessons` });
    const { agents } = await api("GET", "/api/world");
    await nameAgentAt(api, agents.find((a) => a.cwd === cwd).id, lead, { teamId: id, role: "lead" });
    return id;
  };
  const second = await team("Waves", "Bo");
  const gone = await team("Leaving soon", "Cy");
  // Only a comment's own team marks it: what is said on another team's comment comes from that team's lead.
  const leadOf = new Map();
  const inbox = (args) => {
    const lead = args.map((a) => leadOf.get(a)).find(Boolean);
    return execFileSync(join(root, "bin/inbox"), lead ? args.map((a) => (a === "s-lead" ? `s-${lead}` : a)) : args,
      { cwd: lead ? join(home, lead) : leadCwd, env: { PATH: process.env.PATH ?? "", HOME: home, INBOX_URL: url }, encoding: "utf8" });
  };
  const as = ["--harness", "claude", "--session", "s-lead"];
  const comment = async (team, text, openUrl, meta = {}) => {
    const at = new URL(openUrl);
    const c = await api("POST", `/api/page-comments/teams/${team}/comments`, { text, kind: "bug", page: { url: openUrl, title: at.port === String(pagePort) ? "Kepler's first law" : "A small page", viewport: "1280x800" }, openUrl, meta });
    if (team === second) leadOf.set(c.id, "Bo");
    if (team === gone) leadOf.set(c.id, "Cy");
    await delay(15); // one after the other in time, so the order is known
    return c.id;
  };
  const pin = (x, y) => ({ lesson: "kepler-1", pin: { screen: { x, y }, world: null } });
  const M = {
    A: await comment(teamId, "A · the star sits at the centre of the orbit", `${lessonUrl}#stage`, pin(0.2, 0.35)),
    B: await comment(second, "B · the period label overlaps the orbit", `${lessonUrl}#chapter-3`, pin(0.4, 0.7)),
    C: await comment(teamId, "C · make the sun bigger", `${lessonUrl}#stage`, pin(0.6, 0.35)),
    D: await comment(second, "D · is this orbit drawn to scale?", `${lessonUrl}#stage`, pin(0.8, 0.7)),
    E: await comment(teamId, "E · the page takes my keyboard", `${plainOrigin}/grabs`),
    F: await comment(gone, "F · this one's team is gone", `${plainOrigin}/quiet`),
    G: await comment(teamId, "G · still being worked on", `${plainOrigin}/quiet#two`),
  };
  await delay(300);
  agent.fixed(inbox, M.A);
  agent.markFixed(inbox, M.B, ["--commit", "4c1d2e9a7b", "--note", "The label sits outside the orbit now."]);
  inbox(["comment", "declined", M.C, "--note", "The sun is drawn to scale with the orbit.", ...as]);
  // A first question: the queue shows it, though the awaiting list leaves it out.
  inbox(["comment", "ask", M.D, "Do you mean the distances or the sizes?", ...as]);
  for (const id of [M.E, M.F]) agent.markFixed(inbox, id, ["--commit", "4c1d2e9a7b", "--note", "Done as asked."]);
  inbox(["comment", "working", M.G, ...as]);
  await api("DELETE", `/api/world/teams/${gone}`, { force: true });

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"], ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  console.log(`  browser ${browser.version()}`);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // Observation only: what the office's own document asks its 3D canvas to draw.
  await ctx.addInitScript(() => {
    window.__frames = 0;
    let drawing = false;
    for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
      const real = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) {
        if (!drawing) { drawing = true; window.__frames++; queueMicrotask(() => { drawing = false; }); }
        return real.apply(this, args);
      };
    }
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  // Every document loaded in the queue's own frame (not the frames inside the page).
  const loads = [];
  const watchLoads = (p, list) => p.on("request", (r) => { if (r.isNavigationRequest() && r.frame().parentFrame() === p.mainFrame()) list.push(r.url()); });
  watchLoads(page, loads);
  await page.goto(`${url}/#/world`);
  await page.locator(".world-top").waitFor({ timeout: 30_000 });
  const dialog = page.locator("dialog.comments-queue");
  const entry = (p = page) => p.locator(".world-top").getByRole("button", { name: /^Page comments/ });
  const named = (n) => (n ? `Page comments, ${n} waiting on you` : "Page comments");
  const counts = (n, what, p = page) => until(async () => (await entry(p).getAttribute("aria-label")) === named(n), `${what}: the button should say ${n}`);
  const frames = () => page.evaluate(() => window.__frames);
  const shows = (p = page) => p.evaluate(() => {
    const parts = {}; let part = "";
    for (const el of document.querySelector(".cq-list").children) {
      if (el.matches("h3")) parts[part = el.textContent] = "";
      else if (el.matches(".cq-row")) parts[part] += el.querySelector(".cq-text").textContent[0];
    }
    return { parts, open: document.querySelector(".cq-row.open .cq-text")?.textContent[0] ?? null, frames: document.querySelectorAll("dialog.comments-queue iframe").length,
      focus: document.activeElement?.closest(".cq-row")?.querySelector(".cq-text").textContent[0] + ":" + document.activeElement?.tagName };
  });
  const says = (want, what, p = page) => until(async () => { const s = await shows(p); return Object.entries(want).every(([k, v]) => JSON.stringify(s[k]) === JSON.stringify(v)) || Promise.reject(new Error(JSON.stringify(s))); }, what);
  const lessonFrame = (p = page) => p.frames().find((f) => f.parentFrame() === p.mainFrame() && f.url().includes(LESSON_PATH));
  const pinState = async (k, p = page) => lessonFrame(p)?.evaluate((id) => document.querySelector(`.pin[data-id="${id}"]`)?.dataset.state ?? null, M[k]);
  const row = (k, p = page) => p.locator(`#cq-${M[k]}`);

  // 1. The way in, with the count: five fixed or declined ones and a first question; not the one being worked on.
  await counts(6, "at first");
  await until(async () => (await frames()) > 0, "the office draws");
  await shot(page, "01-office-top-bar.png");
  await entry().click();
  await dialog.waitFor();
  await says({ parts: { "Waiting on you · 6": "ABCDEF", "With the teams · 1": "G" }, open: "A", frames: 1, focus: "A:TEXTAREA" }, "the queue as it opens");
  assert.deepEqual(await page.locator(".cq-row .cq-team").allTextContents(), ["Cosmology", "Waves", "Cosmology", "Waves", "Cosmology", "No team", "Cosmology"], "each says whose it is");
  await until(async () => (await pinState("A")) === "fixed", "the framed page shows the office's markers", 15_000);
  await delay(800);
  await shot(page, "02-queue-desktop.png");

  // 2. The office is not drawn under it, whatever happens there meanwhile (more of this: office-covered.browser.mjs).
  const still = await frames();
  for (let i = 0; i < 3; i++) {
    await api("POST", "/api/agent/items", { session: { harness: "claude", sessionId: `s-writer-${i}`, cwd: join(home, `writer-${i}`) }, project: { name: "lessons" }, item: { type: "milestone", fixed: `Chapter ${3 + i} drafted.`, title: `Chapter ${3 + i} drafted` } });
    await delay(700);
  }
  assert.equal((await frames()) - still, 0, "the office draws nothing under the queue while three agents arrive");

  // 3. Looks right in the office: the page beside it says so without a reload, and the next one opens on the same page.
  assert.equal(loads.length, 1, `one page load so far: ${loads}`);
  await lessonFrame().evaluate(() => { window.__same = "kept"; });
  await row("A").getByRole("button", { name: "Looks right" }).click();
  await says({ parts: { "Waiting on you · 5": "BCDEF", "With the teams · 1": "G" }, open: "B", frames: 1, focus: "B:TEXTAREA" }, "after Looks right on A");
  await until(async () => (await pinState("A")) === "done", "the page shows A done");
  await until(async () => (await lessonFrame().evaluate(() => location.hash)) === "#chapter-3", "the page moved to B's part");
  assert.equal(await lessonFrame().evaluate(() => window.__same), "kept", "the page was not loaded again");
  assert.equal(loads.length, 1, `still one page load: ${loads}`);
  await shot(page, "03-after-looks-right-in-office.png");

  // 4. Still wrong on the page, in its own thread view inside the frame: off the office's list, back with the team; the
  // next opens and the keyboard stays in the page.
  const talk = (p = page) => p.frameLocator("dialog.comments-queue iframe").frameLocator('iframe[title="Conversation with the team"]');
  await page.frameLocator("dialog.comments-queue iframe").locator(`.pin[data-id="${M.B}"]`).click();
  await talk().getByRole("button", { name: "Still wrong" }).waitFor({ timeout: 15_000 });
  await talk().locator("textarea").fill("Still overlapping on a phone.");
  await shot(page, "04-verdict-on-the-page.png");
  await talk().getByRole("button", { name: "Still wrong" }).click();
  await says({ parts: { "Waiting on you · 4": "CDEF", "With the teams · 2": "BG" }, open: "C", frames: 1 }, "after Still wrong on the page");
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "IFRAME", "the founder is still in the page");
  await until(async () => (await pinState("B")) === "still-wrong", "the page shows B sent back");
  assert.equal(loads.length, 1, `still one page load: ${loads}`);
  await shot(page, "05-after-still-wrong-on-page.png");

  // 5. Words half written stay with their comment: over to another and back, and through closing the queue, which takes
  // the frame away and lets the office draw again.
  await row("C").locator("textarea").fill("Then draw it larger than");
  await row("D").locator(".cq-pick").click();
  await says({ open: "D", frames: 1 }, "D chosen");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await page.locator("iframe").count(), 0, "no frame once the queue is closed");
  const closed = await frames();
  await until(async () => (await frames()) > closed, "the office draws again");
  await counts(4, "closed");

  // 6. Closed, the count still follows: the team fixes B again, and a verdict from the page's own server ends it.
  agent.markFixed(inbox, M.B, ["--commit", "5c1d2e9a7b", "--note", "Now on phones too."]);
  await counts(5, "B fixed again");
  await api("POST", `/api/page-comments/${M.B}/verify`, { verdict: "verified" });
  await counts(4, "B judged elsewhere");
  await entry().click();
  await says({ parts: { "Waiting on you · 4": "CDEF", "With the teams · 1": "G" }, open: "C", frames: 1 }, "opened again");
  assert.equal(await row("C").locator("textarea").inputValue(), "Then draw it larger than");
  await row("C").getByRole("button", { name: "Fix it after all" }).click();
  await says({ parts: { "Waiting on you · 3": "DEF", "With the teams · 2": "CG" }, open: "D" }, "C sent back with its words");

  // 7. A first question, answered in words: it leaves the list like a verdict does, and the next page loads in the frame.
  await row("D").locator("textarea").fill("The distances.");
  await page.keyboard.press("Enter");
  await says({ open: "E", frames: 1, focus: "E:TEXTAREA" }, "D answered");
  await until(() => loads.at(-1) === `${plainOrigin}/grabs?comment=${M.E}`, "E's page loads");
  await dialog.locator(".cq-stage .walk-fallback").waitFor({ state: "detached" });

  // 8. That page takes the keyboard every 60 ms. Where the browser follows the frame's focus policy (Chrome), every key of
  // the founder's lands in the field. Elsewhere, and in Chrome for some seconds after a click in the page, the queue takes
  // the keyboard back each time, so a key can still fall between: the field has it again at once. A click in the page
  // always gives the page the keyboard. (Nothing here runs script in that page while the founder writes: to Chrome, what
  // Playwright evaluates in a frame is a click in it.)
  const policy = await page.evaluate(() => !!document.featurePolicy?.features().includes("focus-without-user-activation"));
  const field = row("E").locator("textarea");
  const write = async (words) => {
    await field.click();
    await field.press("ControlOrMeta+a");
    await page.keyboard.type(words, { delay: 40 });
    await until(async () => (await shows()).focus === "E:TEXTAREA", "the field has the keyboard");
    return field.inputValue();
  };
  const first = await write("Now my words stay here.");
  if (policy) assert.equal(first, "Now my words stay here.");
  await shot(page, "06-page-that-grabs-the-keyboard.png");
  await delay(700);
  await page.frameLocator("dialog.comments-queue iframe").locator("#own").click();
  await delay(200);
  await page.keyboard.type("in the page");
  assert.equal((await shows()).focus, "undefined:IFRAME", "a click in the page gives it the keyboard");
  const justAfter = await write("Straight back to writing.");
  assert.ok(justAfter.length > 0, "the keyboard comes back to the field after a click in the page");
  await delay(6_000);
  const later = await write("Now my words stay here.");
  if (policy) assert.equal(later, "Now my words stay here.");
  console.log(`  a page that grabs the keyboard (${policy ? "focus policy" : "no focus policy"}): ${first.length} of 23 keys, ${justAfter.length} of 25 straight after a click in the page, ${later.length} of 23 later`);
  const kept = await field.inputValue();
  const own = await page.frames().find((f) => f.url().includes("/grabs")).evaluate(() => document.getElementById("own").value);
  assert.ok(own.includes("in the page"), `what was typed in the page: ${own}`);
  await field.click();
  assert.equal(await field.inputValue(), kept);

  // 9. A comment that comes in, and one the team takes further while the founder writes on it, leave the open one alone.
  await row("G").locator(".cq-pick").click();
  await row("G").locator("textarea").click();
  await page.keyboard.type("One more thing");
  agent.markFixed(inbox, M.G, ["--commit", "6c1d2e9a7b", "--note", "Done."]);
  await says({ parts: { "Waiting on you · 3": "EFG", "With the teams · 2": "DC" }, open: "G", focus: "G:TEXTAREA" }, "G fixed while writing on it");
  await page.keyboard.type(", please");
  assert.equal(await row("G").locator("textarea").inputValue(), "One more thing, please");
  await until(async () => (await page.frames().find((f) => f.url().includes("/quiet"))?.evaluate(() => location.hash)) === "#two", "G's page at its part");

  // 10. An image in the conversation opens above the queue, and Escape closes only the image.
  inbox(["comment", "reply", M.G, "A still of it.", "--image", media("orbit-focus.png"), ...as]);
  await row("G").getByRole("button", { name: /^Enlarge/ }).first().click();
  await page.locator("dialog.image-dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog.image-dialog").waitFor({ state: "detached" });
  assert.ok(await dialog.isVisible(), "the queue is still open");

  // 11. The comment whose team is gone can be judged too; the last ones go, and the done ones unfold.
  await row("F").locator(".cq-pick").click();
  await shot(page, "07-no-team.png");
  await row("F").getByRole("button", { name: "Looks right" }).click();
  await says({ open: "G" }, "F judged");
  await row("G").getByRole("button", { name: "Looks right" }).click();
  await says({ open: "E" }, "G judged");
  await row("E").getByRole("button", { name: "Looks right" }).click();
  await says({ parts: { "With the teams · 2": "DC" }, open: null, frames: 0 }, "nothing waits");
  await dialog.getByText("Nothing is waiting on you").waitFor();
  await page.locator(".cq-done > summary").click();
  await until(async () => (await page.locator(".cq-done .cq-row").count()) === 5, "the done ones");
  await shot(page, "08-nothing-waits.png");

  // A page that opens comments itself: the first by its link, the next ones by message, without a load.
  // It has an origin of its own, as such a page answers for every comment on its origin.
  const talksOrigin = `http://127.0.0.1:${plainPort}`;
  const talks = async (text, address) => comment(teamId, text, `${talksOrigin}${address}`);
  const [one, two, late, last] = [await talks("O · one", "/talks?step=1"), await talks("P · two", "/talks?step=2#x"), await talks("Q · late", "/talks?wait=1#a"), await talks("R · later", "/talks?wait=1#b")];
  const pick = (id) => page.locator(`#cq-${id} .cq-pick`).click();
  const talking = () => page.frames().find((f) => f.url().includes("/talks"));
  const opened = (want, what) => until(async () => { const got = await talking().evaluate(() => window.opened); return JSON.stringify(got) === JSON.stringify(want) || Promise.reject(new Error(JSON.stringify(got))); }, what);
  const before = loads.length;
  await pick(one);
  await opened([`link ${one}`], "the link names the comment");
  assert.equal(loads.at(-1), `${talksOrigin}/talks?step=1&comment=${one}`);
  assert.equal(await dialog.locator(".cq-page .walk-open a").getAttribute("href"), loads.at(-1), "so does the new tab");
  await delay(400); // it has said it is ready
  await pick(two);
  await opened([`link ${one}`, `message ${two}`], "the next one by message");
  const showing = () => talking().evaluate(() => window.talk);
  assert.equal(await showing(), two);
  // A no: its link is loaded, once, and the conversation before it is gone.
  unknown.push(one);
  await talking().evaluate((id) => { window.unknown.push(id); }, one);
  await pick(one);
  await until(() => loads.length === before + 2, "the link after a no", 4_000);
  await opened([`link ${one}`], "named by the link");
  assert.equal(await showing(), null, "the conversation before it is gone");
  await delay(5_600);
  await opened([`link ${one}`], "not asked for it again");
  assert.equal(loads.length, before + 2, "exactly one load for a no");
  // No answer: the link is loaded after a while. An answer from another window than the page's is none.
  await talking().evaluate(() => { window.mute = true; });
  await pick(two);
  await page.evaluate((id) => window.postMessage({ type: "office-queue:opened", version: 1, id, ok: true }, location.origin), two);
  // Nor does a late no for the comment chosen before it do anything.
  await talking().evaluate((id) => parent.postMessage({ type: "office-queue:opened", version: 1, id, ok: false }, location.ancestorOrigins[0]), one);
  await delay(1_000);
  assert.equal(loads.length, before + 2, "a no for an overtaken comment");
  // The request leaves out the #part; the page has it.
  const again = `${talksOrigin}/talks?step=2&comment=${two}`;
  await until(() => loads.length === before + 3 || Promise.reject(new Error(loads.slice(before).join(" "))), "the link after no answer", 12_000);
  assert.equal(loads.at(-1).replace(/#.*/, ""), again);
  await opened([`link ${two}`], "opened by the link");
  assert.equal(await talking().evaluate(() => location.hash), "#x");
  // Chosen before the page is ready: moved within the page at once, opened when it is.
  await pick(M.C);
  await until(() => lessonFrame(), "another origin's page in between");
  await pick(late);
  await opened([`link ${late}`], "the late page's link");
  await pick(last);
  await opened([`link ${late}`, `message ${last}`], "opened once it is ready");
  // One that is done is only shown.
  await api("POST", `/api/page-comments/${one}/withdraw`, {});
  if (!(await page.locator(".cq-done").evaluate((d) => d.open))) await page.locator(".cq-done > summary").click();
  await pick(one);
  await until(() => loads.at(-1) === `${talksOrigin}/talks?step=1`, "a done one names no comment");
  for (const id of [two, late, last]) await api("POST", `/api/page-comments/${id}/withdraw`, {});

  // A page that cannot be shown says why, with its link, and the frame goes on with the next one that can.
  const cannot = {
    [await comment(teamId, "H · refuses", `${plainOrigin}/refuses`)]: "This page does not allow being shown inside another page.",
    [await comment(teamId, "I · down", `http://localhost:${await freePort()}/`)]: "This page is not answering; the server may be stopped.",
    [await comment(teamId, "J · sends away", `${plainOrigin}/away`)]: "This page sends you on to an address the office takes no comments from.",
    [await comment(teamId, "K · elsewhere", "http://elsewhere.invalid/lab")]: "The office shows only pages it takes comments from, and http://elsewhere.invalid is not one of them.",
  };
  const quiet = await comment(teamId, "L · quiet", `${plainOrigin}/quiet`);
  for (const [id, why] of Object.entries(cannot)) {
    await page.locator(`#cq-${id} .cq-pick`).click();
    await dialog.locator(".cq-page > .walk-fallback", { hasText: why }).waitFor();
    assert.equal(await page.locator("dialog.comments-queue iframe").count(), 0, `no frame: ${why}`);
    assert.equal(await dialog.locator(".cq-page > .walk-fallback a").getAttribute("target"), "_blank");
  }
  await shot(page, "12-page-not-shown.png");
  await page.locator(`#cq-${quiet} .cq-pick`).click();
  await until(() => loads.at(-1) === `${plainOrigin}/quiet?comment=${quiet}` && page.locator("dialog.comments-queue iframe").count(), "the next page shows");
  assert.ok(!loads.some((l) => /elsewhere|away|refuses/.test(l)), `none of those was loaded: ${loads}`);
  for (const id of [...Object.keys(cannot), quiet]) await api("POST", `/api/page-comments/${id}/withdraw`, {});
  await dialog.getByRole("button", { name: "Close" }).click();
  await counts(0, "at the end");

  // 12. Narrow: the list with its conversation, or the page, which loads once it is first looked at.
  agent.fixed(inbox, M.C);
  agent.question(inbox, M.D);
  const phone = await (await browser.newContext({ viewport: { width: 430, height: 860 } })).newPage();
  phone.on("pageerror", (e) => errors.push(`narrow: ${e.message}`));
  const narrowLoads = [];
  watchLoads(phone, narrowLoads);
  await phone.goto(`${url}/#/world`);
  await phone.locator(".world-top").waitFor({ timeout: 30_000 });
  await counts(2, "narrow", phone);
  await entry(phone).click();
  await says({ parts: { "Waiting on you · 2": "CD" }, open: "C", frames: 0 }, "narrow, on the comment", phone);
  await delay(300);
  await shot(phone, "09-narrow-comment.png");
  await phone.getByRole("button", { name: "Page", exact: true }).click();
  await until(async () => (await pinState("C", phone)) === "fixed", "the page, looked at", 15_000);
  await delay(500);
  await shot(phone, "10-narrow-page.png");
  await phone.getByRole("button", { name: "Comment", exact: true }).click();
  await row("C", phone).getByRole("button", { name: "Looks right" }).click();
  await says({ parts: { "Waiting on you · 1": "D" }, open: "D", frames: 1 }, "narrow, the next one", phone);
  assert.equal(narrowLoads.length, 1, `the page behind stays loaded: ${narrowLoads}`);
  await until(async () => (await pinState("C", phone)) === "done", "the page behind follows");
  await delay(300);
  await shot(phone, "11-narrow-next.png");
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing wider than the window");

  assert.deepEqual(errors, []);
  console.log(`comments queue ok · screenshots in ${out}`);
} finally {
  await browser?.close();
  for (const server of [lesson, plain]) { server?.close(); server?.closeAllConnections(); }
  await office?.stop();
  if (errors.length) console.error(errors.join("\n"));
}
