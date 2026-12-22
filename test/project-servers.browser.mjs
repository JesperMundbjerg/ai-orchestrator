// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/project-servers.browser.mjs
// Settings' part for projects' own servers (ProjectServersSetting.tsx), in a real browser on made-up states: what is shown and
// which buttons work before installing (port free, port in use), while it starts, running, with the port taken since, and after
// the declaration changed; Remove asks once; the state is asked for only while the page is seen and Settings is open.
// Scratch office: own free port, temporary HOME and data, no herdr, no integrations, headless only; its answers about servers
// are stand-ins, so nothing is installed. Pictures go to EVIDENCE_DIR (default: a temporary folder).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { serverPlist } from "../src/server/projectserver.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const home = await mkdtemp(join(tmpdir(), "project-servers-browser-"));
const port = await new Promise((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
assert.notEqual(port, 4870);
const url = `http://127.0.0.1:${port}`;
const out = process.env.EVIDENCE_DIR ?? join(tmpdir(), "project-servers-evidence");
await mkdir(out, { recursive: true });

const folder = "/Users/me/projects/lessons";
const server = { folder, command: "npm run dev", port: 3000, env: "LESSONS_PORT" };
const logFile = "/Users/me/.review-inbox/servers/lessons.log";
const plist = (s) => serverPlist({ project: "lessons", server: s, execPath: "/opt/homebrew/opt/node@24/bin/node", runner: "/Users/me/projects/office/src/server/projectserver-run.ts", log: logFile });
const base = { project: "lessons", root: folder, declared: server, plist: plist(server), installed: null, status: "off", differs: [], logFile, log: [], file: "/Users/me/Library/LaunchAgents/local.review-inbox.server.lessons.plist" };
const heldBy = { pid: 26518, command: "node", folder: `${folder}/app` };
const log = ["[2026-12-22T19:40:01.120Z] server: starting `npm run dev` in /Users/me/projects/lessons on port 3000", "  Ready in 1.4s"];
const on = { ...base, installed: server, status: "running", log };
const moved = { ...server, port: 3005 };

let office, browser;
try {
  office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
    cwd: root, stdio: "ignore",
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_LAUNCHAGENT: "0", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  });
  for (let i = 0; ; i++) { if (await fetch(`${url}/api/world`).then((r) => r.ok, () => false)) break; assert.ok(i < 200, "scratch office did not start"); await delay(100); }
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  page.setDefaultTimeout(15_000);
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  let state = base, reads = 0, slow = 0; const asked = [];
  await page.route("**/api/settings/project-servers", (r) => { reads++; return r.fulfill({ json: state ? [state] : [] }); });
  await page.route("**/api/settings/project-servers/lessons", async (r) => { asked.push(r.request().postDataJSON().action); await delay(slow); return r.fulfill({ json: state }); });
  const box = page.locator(".project-servers");
  const button = (name) => box.getByRole("button", { name, exact: true });
  const show = async (next) => { state = next; await page.goto("about:blank"); await page.goto(`${url}/#/settings`); await box.waitFor(); };
  // The element alone, in a window tall enough to hold it: Settings scrolls inside itself, and a picture of more than fits is cut.
  const shot = async (name) => { await page.setViewportSize({ width: 1100, height: 2600 }); await box.screenshot({ path: join(out, `${name}.png`) }); await page.setViewportSize({ width: 1100, height: 900 }); };

  await show(base);
  assert.equal(await button("Install").isEnabled(), true);
  await box.locator("summary").first().click();
  assert.match(await box.locator("pre").first().innerText(), /<key>Label<\/key>[\s\S]*<\/plist>/, "the whole file is shown");
  await button("Install").scrollIntoViewIfNeeded();
  const at = await button("Install").boundingBox();
  assert.ok(at.y >= 0 && at.y + at.height <= 900, "Install is reached in a window of ordinary height");
  await shot("1-port-free");
  slow = 1500; state = { ...on, status: "starting", why: "It has been started, and nothing answers on port 3000 yet. That can take a moment.", log: log.slice(0, 1) };
  await button("Install").click();
  await box.getByText("Installing…").waitFor();
  assert.equal(await button("Install").isDisabled(), true);
  await shot("2-installing");
  await box.getByText("Starting", { exact: true }).waitFor();
  await shot("3-starting");
  assert.deepEqual(asked, ["install"]);
  slow = 0;

  await show({ ...base, heldBy });
  assert.equal(await button("Install").isDisabled(), true);
  assert.match(await box.innerText(), /Port 3000 is in use, so it cannot be installed yet: node \(pid 26518\)/);
  await box.locator("summary").first().click();
  await shot("4-port-in-use");
  state = base; // stopped elsewhere: the button comes back by itself
  await page.waitForFunction(() => [...document.querySelectorAll(".project-servers button")].some((b) => b.textContent === "Install" && !b.disabled));

  await show(on);
  assert.match(await box.innerText(), /A restart can take up to 30 seconds/);
  await shot("5-running");
  page.once("dialog", (d) => { assert.match(d.message(), /port 3000 stops working/); return d.dismiss(); });
  await button("Remove").click();
  assert.deepEqual(asked, ["install"], "not confirmed: nothing is asked of the office");
  const before = reads;
  await page.waitForFunction((n) => performance.now() > n, await page.evaluate(() => performance.now() + 3500));
  assert.ok(reads > before, "asked for while it is seen");
  await page.evaluate(() => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }));
  await delay(300); const hidden = reads; await delay(3500);
  assert.equal(reads, hidden, "not while the page is hidden");
  await page.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event("visibilitychange")); });
  await delay(300); assert.ok(reads > hidden, "and at once when it is seen again");
  page.once("dialog", (d) => d.accept());
  state = null;
  await button("Remove").click();
  await box.waitFor({ state: "detached" });
  assert.deepEqual(asked, ["install", "remove"]);

  await show({ ...on, status: "failing", heldBy, why: `Port 3000 is taken by node (pid 26518) in ${folder}/app. It tries again every 30 seconds and stops nothing.`, log: [`[2026-12-22T19:41:31.004Z] server: port 3000 is taken by node (pid 26518) in ${folder}/app; trying again shortly`] });
  assert.equal(await button("Restart").isEnabled(), true);
  await shot("6-port-taken");
  await show({ ...on, declared: moved, plist: plist(moved), differs: ["port: 3000 is installed, 3005 is declared now"] });
  assert.equal(await button("Install again").isEnabled(), true);
  await shot("7-declaration-changed");
  await page.goto(`${url}/#/working`);
  await delay(300); const closed = reads; await delay(3500);
  assert.equal(reads, closed, "nothing is asked for once Settings is closed");
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${url}/#/settings`); await box.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "nothing wider than a narrow window");
  assert.deepEqual(errors, []);
  console.log(`ok: projects' own servers in Settings; pictures in ${out}`);
} finally {
  await browser?.close();
  await office?.stop();
  await rm(home, { recursive: true, force: true });
}
