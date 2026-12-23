// Page-comment threads in a scratch office: seeds one team, its lead, and a comment in every state (draft, open, working,
// asked, fixed, still-wrong, done) with a conversation, then either looks at the office panel headless or keeps serving.
//
//   npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/thread-office.browser.mjs
//     → screenshots of each comment's conversation in the office's team panel (SCREENSHOT_DIR, else a temp dir)
//   node test/thread-office.browser.mjs --serve [--port N]
//     → prints {url, teamId, lead session, ids by state} as JSON and serves until Ctrl-C (for a page's e2e run)
//
// Isolated as AGENTS.md requires: spawnScratchOffice (temporary HOME and data directory, a free port never 4870, herdr
// paths disabled, the three integration opt-ins 0), headless only, and only the child it started is stopped.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { officeCall } from "./office-call.ts";

const serve = process.argv.includes("--serve");
const askedPort = Number(process.argv[process.argv.indexOf("--port") + 1]) || 0;
const home = await mkdtemp(join(tmpdir(), "thread-office-"));
const freePort = async () => {
  const socket = createServer();
  await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
};
const port = askedPort || await freePort();
assert.notEqual(port, 4870, "never the live office's port");
const url = `http://127.0.0.1:${port}`;
const page = (path) => `http://localhost:3000${path}`;

// A 503 git_pending (the office still reading Git on a loaded machine) is asked again; a refusal says its status and error.
const call = officeCall(url);

let office, browser;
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

  // A lead for "Orbits" (an agent known from a submitted item). The team has no checkout, so fixed is immediate.
  const lead = { harness: "claude", sessionId: "s-lead", cwd: join(home, "lead") };
  await call("POST", "/api/agent/items", { session: lead, project: { name: "lessons" }, item: { type: "milestone", fixed: "Fixed.", title: "Lesson ready" } });
  const team = await call("POST", "/api/world/teams", { name: "Orbits", standing: true, purpose: "The orbits lesson" });
  const agent = (await call("GET", "/api/world")).agents.find((a) => a.cwd === lead.cwd);
  await call("PATCH", `/api/world/agents/${agent.id}`, { teamId: team.id, role: "lead" });

  const pin = (x, y) => ({ pin: { screen: { x, y }, world: null, rel: { x: 0.5, y: 0.5 } }, owners: ["orbits.label"], at: "orbits.kepler.2", beatSeconds: 4.5 });
  const comment = (path, text, extra = {}) => call("POST", `/api/page-comments/teams/${team.id}/comments`, { text, page: { url: page(path), title: "Orbits" }, meta: pin(0.4, 0.3), ...extra });
  const status = (id, body) => call("POST", `/api/page-comments/${id}/status`, { session: lead, ...body });
  // The fixer reads what waits for it about the comment before it calls it done, as an agent does: this lead has no terminal,
  // so nothing is typed to it, and fixed over a word it has not read is refused.
  const fixed = async (id, body) => {
    await call("POST", `/api/page-comments/${id}/unread`, { session: lead });
    return status(id, { status: "fixed", ...body });
  };
  const ids = {};

  ids.draft = (await comment("/en/orbits/1", "Draft pin: the arrow is too thin.", { hold: true })).id;
  ids.open = (await comment("/en/orbits/1", "The star is off-centre.")).id;
  ids.working = (await comment("/en/orbits/2", "The period label is wrong.")).id;
  await status(ids.working, { status: "working", note: "Checking the formula first." });
  ids.asked = (await comment("/da/orbits/2", "Ellipsen ser for rund ud.")).id;
  await call("POST", `/api/page-comments/${ids.asked}/ask`, { question: "More eccentric, or drawn flatter?", session: lead });
  ids.fixed = (await comment("/en/orbits/3", "The orbit label overlaps the planet on phones.")).id;
  await call("POST", `/api/page-comments/${ids.fixed}/ask`, { question: "Which label: the orbit's or the planet's?", session: lead });
  await call("POST", `/api/page-comments/${ids.fixed}/answer`, { text: "The orbit's." });
  await call("POST", `/api/page-comments/${ids.fixed}/ask`, { question: "Move it, or shrink it?", session: lead });
  await call("POST", `/api/page-comments/${ids.fixed}/answer`, { text: "Move it." });
  await call("POST", `/api/page-comments/${ids.fixed}/reply`, { text: "Phones only, please: desktop is fine." });
  await call("POST", `/api/page-comments/${ids.fixed}/reply`, { text: "Understood: only below 600 px.", session: lead });
  await fixed(ids.fixed, { note: "Moved the orbit label outside the ring on phones", explain: "Below 600 px the label now sits outside the orbit ring, on the side away from the planet.\nDesktop is unchanged.", commit: "abc1234def", url: page("/en/orbits/3#label") });
  ids.stillWrong = (await comment("/en/orbits/3", "The focus marker is missing.")).id;
  await fixed(ids.stillWrong, { note: "Added the focus marker", commit: "1234abcd" });
  await call("POST", `/api/page-comments/${ids.stillWrong}/verify`, { verdict: "still-wrong", note: "It is on the wrong focus." });
  ids.done = (await comment("/en/orbits/4", "Typo: 'ellipes'.")).id;
  await fixed(ids.done, { note: "Fixed the typo", commit: "feedbee1" });
  await call("POST", `/api/page-comments/${ids.done}/verify`, { verdict: "verified" });
  ids.declined = (await comment("/en/waves/1", "Make it purple.")).id;
  await status(ids.declined, { status: "declined", note: "Out of the lesson's palette", explain: "The palette is shared by every lesson; a purple here would break the legend." });

  const states = {};
  for (const [name, id] of Object.entries(ids)) states[name] = (await call("GET", `/api/page-comments/${id}`)).state;
  assert.deepEqual(states, { draft: "draft", open: "open", working: "working", asked: "asked", fixed: "fixed", stillWrong: "still-wrong", done: "done", declined: "declined" });
  const orbits = (await call("GET", "/api/page-comments?path=/en/orbits,/da/orbits&done=false")).comments.map((c) => c.id).sort();
  assert.deepEqual(orbits, [ids.draft, ids.open, ids.working, ids.asked, ids.fixed, ids.stillWrong].sort());

  if (serve) {
    console.log(JSON.stringify({ url, teamId: team.id, leadSession: lead, ids, states }, null, 2));
    console.log(`Serving the scratch office at ${url}; Ctrl-C stops it.`);
    await new Promise((resolve) => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
  } else {
    const shots = process.env.SCREENSHOT_DIR ?? join(home, "screenshots");
    await mkdir(shots, { recursive: true });
    const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
    browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
    const view = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    view.on("pageerror", (e) => errors.push(e.message));
    try {
      await view.goto(`${url}/#/world`);
      await view.locator(".world-top").waitFor();
      await view.getByText("Orbits").first().click().catch(() => {});
      await view.locator(".section-label", { hasText: "Page comments" }).waitFor();
      // A conversation opens by itself on the founder's turn (a fix to check); the others open on a click. One is open
      // at a time, and its field is the panel's one field: the team's message box gives way while it is open.
      const openConversation = async (r) => { if (!(await r.locator("details.comment-thread[open]").count())) await r.locator("summary", { hasText: "Conversation" }).click(); };
      const opened = view.locator("details.comment-thread[open]");
      await opened.first().waitFor();
      assert.equal(await opened.count(), 1, "one conversation open at a time");
      assert.equal(await view.getByLabel("Message Orbits").count(), 0, "the team's message box gives way to the comment's field");
      const row = view.locator("li.order", { hasText: "The orbit label overlaps the planet on phones." });
      await openConversation(row);
      await row.getByText("Moved the orbit label outside the ring on phones").first().waitFor();
      await row.getByText("Below 600 px the label now sits outside").waitFor();
      assert.equal(await row.locator(".say.you").count(), 4, "comment, two answers, a reply, on the right");
      assert.equal(await row.locator(".say.them").count(), 4, "two questions, a reply and the fix, on the left");
      await row.scrollIntoViewIfNeeded();
      await row.screenshot({ path: join(shots, "thread-fixed.png") });
      // The founder replies from the office; the lead gets it and the conversation grows live.
      await row.getByLabel(`Reply on ${ids.fixed}`).fill("Looks right on my phone too.");
      assert.equal(await row.locator("textarea").count(), 1, "one field for every move on the comment");
      await row.getByRole("button", { name: "Reply", exact: true }).click();
      await row.getByText("Looks right on my phone too.").last().waitFor();
      await row.screenshot({ path: join(shots, "thread-fixed-replied.png") });
      const wrong = view.locator("li.order", { hasText: "The focus marker is missing." });
      await openConversation(wrong);
      await wrong.getByText("It is on the wrong focus.").waitFor();
      assert.equal(await opened.count(), 1, "opening another conversation closes the first");
      assert.equal(await row.locator("details.comment-thread[open]").count(), 0);
      await wrong.screenshot({ path: join(shots, "thread-still-wrong.png") });
      await view.screenshot({ path: join(shots, "panel.png"), fullPage: true });
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ ok: true, shots, states }));
    } finally {
      await view.close();
    }
  }
} finally {
  await browser?.close();
  await office?.stop();
  // Served, its home holds nothing anyone looks at later; the screenshots of the other way stay.
  if (serve) await rm(home, { recursive: true, force: true });
}
