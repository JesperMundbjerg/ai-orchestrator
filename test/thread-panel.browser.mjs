// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/thread-panel.browser.mjs
// The conversation's panel in a page (the loader's openThread, the office's /embed/thread): `office-comment:opened` comes
// once per real open (not on the redraws a team's entry, a theme or the founder's own move cause), the panel's ✕ and
// closeThread() dispatch `office-comment:closed` once, the hidden view follows nothing (no refetch while hidden) and is
// fresh when opened again, and the panel sits below the page's toolbar: data-offset-top on the loader's tag, or
// openThread(id, {top}) for one open. A minimal host page on another origin; the agent is the real CLI. Scratch office:
// own free ports, temporary HOME/data, no herdr, no integrations, headless only. Screenshots go to EVIDENCE_DIR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { agent, founderMarker, seedTeam } from "../scripts/demo-assets/marker-cards/scene.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const home = await mkdtemp(join(tmpdir(), "thread-panel-browser-"));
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

/** A page with its own toolbar across the top right, the office's loader below it (data-offset-top), and an event log. */
const hostPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Host page with a toolbar</title>
<style>body{margin:0;font:15px system-ui;background:#eef}#toolbar{position:fixed;top:0;left:0;right:0;height:80px;background:#273;color:#fff;display:flex;align-items:center;justify-content:flex-end;gap:12px;padding:0 20px;box-sizing:border-box}#toolbar b{margin-right:auto}</style></head>
<body><div id="toolbar"><b>Editor</b><button>Save</button><button>Publish</button><button>Settings</button></div>
<main style="padding:110px 24px">A page whose editor toolbar sits across the top.</main>
<script>window.events = []; for (const t of ["office-comment:opened", "office-comment:closed"]) addEventListener(t, (e) => events.push({ type: t, id: e.detail.id, by: e.detail.by ?? null }));</script>
<script src="${url}/embed/loader.js" data-button="none" data-offset-top="96"></script></body></html>`;

let office, host, browser;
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
  host = createHttpServer((_req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(hostPage); });
  await new Promise((r) => host.listen(pagePort, "127.0.0.1", r));
  const { teamId, leadCwd } = await seedTeam(url, home);
  const inbox = (args) => execFileSync(join(root, "bin/inbox"), args, { cwd: leadCwd, env: { PATH: process.env.PATH ?? "", HOME: home, INBOX_URL: url }, encoding: "utf8" });
  const say = (id, text) => inbox(["comment", "reply", id, text, "--harness", "claude", "--session", "s-lead"]);
  const id = await founderMarker(url, teamId, pageOrigin, { text: "The planet races around nothing.", kind: "bug", meta: { pin: { screen: { x: 0.5, y: 0.5 }, world: null } } });
  agent.finding(inbox, id);

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  // Every time the view fetches the comment's thread.
  let fetches = 0;
  page.on("request", (r) => { if (new URL(r.url()).pathname === `/api/page-comments/${id}` && r.frame().url().endsWith("/embed/thread")) fetches++; });
  await page.goto(`${pageOrigin}/editor`);
  await page.waitForFunction(() => !!window.officeComment);
  const events = () => page.evaluate(() => window.events);
  const count = async (type) => (await events()).filter((e) => e.type === type).length;
  const view = page.frameLocator('iframe[title="Conversation with the team"]');
  const panel = () => page.locator('iframe[title="Conversation with the team"]').locator("..").boundingBox();
  const settle = () => delay(1200);

  // Opened once, below the toolbar (data-offset-top="96").
  await page.evaluate((id) => window.officeComment.openThread(id), id);
  await view.getByText("Finding: the star is not at a focus").waitFor();
  await page.waitForFunction(() => window.events.length === 1);
  assert.deepEqual(await events(), [{ type: "office-comment:opened", id, by: null }]);
  assert.equal(Math.round((await panel()).y), 96, "the panel sits at data-offset-top, clear of the 80 px toolbar");
  await page.screenshot({ path: join(out, "11-panel-below-toolbar.png") });
  console.log("  11-panel-below-toolbar.png");

  // Redraws are no new open: the team's entry, a theme, the founder's own reply.
  say(id, "Looking at the focus now.");
  await view.getByText("Looking at the focus now.").waitFor();
  await page.evaluate(() => window.officeComment.theme({ accent: "#c0392b" }));
  await view.getByLabel("Your reply").fill("Thanks, the label too please.");
  await view.getByRole("button", { name: "Reply" }).click();
  await view.getByText("Thanks, the label too please.").waitFor();
  await settle();
  assert.equal(await count("office-comment:opened"), 1, "opened once, not on each redraw");

  // ✕: closed once, by the button; the hidden view follows nothing.
  await page.getByRole("button", { name: "Close the conversation" }).click();
  await page.waitForFunction(() => window.events.some((e) => e.type === "office-comment:closed"));
  assert.deepEqual((await events()).at(-1), { type: "office-comment:closed", id, by: "button" });
  const before = fetches;
  say(id, "Moved the star while you were away.");
  say(id, "And the label.");
  await settle();
  assert.equal(fetches, before, "the hidden view fetched nothing");
  assert.equal(await count("office-comment:opened"), 1, "no opened while hidden");
  await page.evaluate(() => window.officeComment.closeThread());
  assert.equal(await count("office-comment:closed"), 1, "closing a closed panel says nothing");

  // Opened again: fresh, at the offset given for this open, and one opened more.
  await page.evaluate((id) => window.officeComment.openThread(id, { top: 140 }), id);
  await view.getByText("And the label.").waitFor();
  await page.waitForFunction(() => window.events.filter((e) => e.type === "office-comment:opened").length === 2);
  assert.equal(Math.round((await panel()).y), 140, "openThread(id, {top}) for this open");
  await page.evaluate(() => window.officeComment.closeThread());
  assert.deepEqual((await events()).at(-1), { type: "office-comment:closed", id, by: "page" });
  // A bad offset is ignored: the page's data-offset-top again.
  await page.evaluate((id) => window.officeComment.openThread(id, { top: "calc(1px);background:url(x)" }), id);
  await view.getByText("And the label.").waitFor();
  await page.waitForFunction(() => window.events.filter((e) => e.type === "office-comment:opened").length === 3);
  assert.equal(Math.round((await panel()).y), 96);
  await page.screenshot({ path: join(out, "12-panel-reopened-fresh.png") });
  console.log("  12-panel-reopened-fresh.png");
  await page.close();
  await ctx.close();
  assert.deepEqual(errors, [], "no page errors");
  console.log(`thread panel: opened once per open, closed once, nothing while hidden, offset below the toolbar; evidence in ${out}`);
} finally {
  await browser?.close();
  host?.close();
  await office?.stop();
  if (errors.length) console.error(errors.join("\n"));
}
