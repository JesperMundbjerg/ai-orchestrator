// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/revive.browser.mjs
// Reviving a finished project with herdr off, as the founder does it: on the board, Finished projects, a click on Revive; the
// lead's own conversation comes back in the office, and the note says so. With sessions in the office off the button gives
// way to why not. At desktop and phone width.
// Scratch office: own free port, temporary HOME and data, no herdr, no integrations, headless only. claude is the stand-in
// (test/fake-claude.mjs, no model) in the scratch HOME's ~/.local/bin. The project is finished at the end, which ends its
// session; that nothing of it still runs is checked. Screenshots go to EVIDENCE_DIR (default: in the scratch HOME, kept).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const home = await realpath(await mkdtemp("/tmp/rv-")); // short, so a keeper's socket path fits
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const { port } = socket.address();
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });
await mkdir(join(home, ".local", "bin"), { recursive: true });
const shim = join(home, ".local", "bin", "claude");
await writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${join(root, "test", "fake-claude.mjs")}" "$@"\n`);
await chmod(shim, 0o755);
const repo = join(home, "search");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: home, encoding: "utf8" });
git("init", "-q", "-b", "main", repo);
git("-C", repo, "commit", "-q", "--allow-empty", "-m", "init");

const until = async (check, what, ms = 20_000) => {
  for (const end = Date.now() + ms; ; await delay(100)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
};
const send = async (method, path, body = {}) => {
  const res = await fetch(url + path, { method, ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  assert.ok(res.ok, `${method} ${path}: ${res.status} ${await res.clone().text()}`);
  return res.json();
};
const world = () => send("GET", "/api/world");
/** The project's lead once its turn is over. */
const led = (teamId) => until(async () => (await world()).agents.find((a) => a.teamId === teamId && a.role === "lead" && a.paneId?.startsWith("sdk:") && a.status !== "working"), "the project's lead in the office");
/** The keepers and claudes of this office's sessions that still run, by their own records. */
const running = async () => {
  const folder = join(home, "d", "sessions");
  const pids = [];
  for (const id of existsSync(folder) ? await readdir(folder) : []) {
    const k = await readFile(join(folder, id, "keeper.json"), "utf8").then(JSON.parse, () => null);
    for (const p of [k, k?.harness]) if (p?.pid) { try { process.kill(p.pid, 0); pids.push(p.pid); } catch { /* ended */ } }
  }
  return pids;
};

let office, browser, project = null, passed = false;
const errors = [];
try {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(INBOX_|HERDR_|CLAUDE)/.test(k)));
  office = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
    cwd: root, stdio: "ignore",
    env: { ...env, HOME: home, INBOX_DATA_DIR: join(home, "d"), INBOX_PORT: String(port), HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  });
  await until(() => world().then((w) => w.herdr === "unavailable", () => false), "the office, without herdr");
  await send("POST", "/api/settings/sdk-preview", { enabled: true });
  const { tree } = await send("GET", "/api/world/crew-tree");
  await send("PUT", "/api/world/crew-tree", { ...tree, lead: { ...tree.lead, use: { ...tree.lead.use, harness: "claude", talk: 2, backend: "sdk" } } });
  const made = await send("POST", "/api/world/teams", { name: "Lantern", purpose: "Grind the lens.", repository: repo });
  project = (made.team ?? made).id;
  await led(project);
  await send("DELETE", `/api/world/teams/${project}`);
  project = null;

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  const show = async () => {
    await page.goto(`${url}/#/teams`);
    await page.reload();
    await page.getByRole("button", { name: /Finished projects/ }).click();
    return page.locator(".finished-project", { hasText: "Lantern" }).last();
  };

  // Off, there is nowhere for its lead to run: no button, and why.
  await send("POST", "/api/settings/sdk-preview", { enabled: false });
  let row = await show();
  await row.getByText(/herdr is not running, and sessions in the office are off/).waitFor();
  assert.equal(await row.getByRole("button", { name: "Revive" }).count(), 0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await row.scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}: nothing wider than the window`);
    await page.screenshot({ path: join(out, `revive-off-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await send("POST", "/api/settings/sdk-preview", { enabled: true });

  row = await show();
  await row.getByText(/its conversation is kept/).waitFor();
  await page.screenshot({ path: join(out, "revive-before.png") });
  await row.getByRole("button", { name: "Revive" }).click();
  await page.getByText(/Lantern is revived as Lantern in .*its lead's conversation is resumed in the office/).waitFor({ timeout: 30_000 });
  await page.getByText(/Revived as Lantern\./).first().waitFor();
  // The card, without a reload, soon has its lead on it.
  const noted = Date.now();
  await page.locator(".team-column", { hasText: "Grind the lens." }).locator(".member-list li:not(.drop-hint)").first().waitFor({ timeout: 15_000 });
  console.log(`the lead is on the project's card ${Date.now() - noted} ms after the note`);
  await page.screenshot({ path: join(out, "revive-after.png") });
  project = (await world()).teams.find((x) => x.name === "Lantern").id;
  const lead = await led(project);
  assert.ok(existsSync(join(home, "search-lantern")), "its worktree is made");

  // The same conversation: its first task from before, then the revive's note.
  await page.goto(`${url}/#/conversation?agent=${lead.id}`);
  await page.getByText(/Grind the lens/).first().waitFor();
  await page.getByText(/is revived now/).first().waitFor();
  await page.screenshot({ path: join(out, "revive-conversation.png") });

  await send("DELETE", `/api/world/teams/${project}`);
  project = null;
  assert.deepEqual(errors, []);
  assert.deepEqual(await running(), [], "nothing of its sessions still runs");
  passed = true;
  console.log(`revive without herdr: ok; screenshots in ${out}`);
} finally {
  if (project) await send("DELETE", `/api/world/teams/${project}`).catch((e) => console.error(e.message));
  await browser?.close();
  await office?.stop();
  const left = await running();
  if (left.length) console.error(`still running, never signalled from here: ${left.join(", ")}`);
  if (passed && !out.startsWith(home)) await rm(home, { recursive: true, force: true });
}
