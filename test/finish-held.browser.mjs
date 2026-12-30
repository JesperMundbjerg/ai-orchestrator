// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/finish-held.browser.mjs
// The dialog a founder gets when programs nobody is known to have started hold a project's finish back: what it says, a long
// list with long names on a desktop and a phone, the list that changed under the press, and the press that finishes.
// Own free port, temporary HOME/data and no machine integrations; every program is this script's own, started and
// stopped through the scratch launcher like the office. Optional SCREENSHOT_DIR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = realpathSync(await mkdtemp("/tmp/finish-held-"));
const freePort = async () => {
  const socket = createServer();
  await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  assert.notEqual(port, 4870);
  return port;
};
const port = await freePort();
const url = `http://localhost:${port}`;
const shots = process.env.SCREENSHOT_DIR ?? join(home, "screenshots");
await mkdir(shots, { recursive: true });
const repo = join(home, "repo");
const git = (...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" });
await mkdir(repo);
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "a.txt"), "a\n");
git("add", ".");
git("commit", "-qm", "init");

/** Starts one of this script's own processes, tracked by the scratch launcher. */
const launch = (executable, args, options) => spawnScratchOffice(executable, args, {
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), INBOX_LAUNCHAGENT: "0",
    HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
    INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, ...options,
});
const programs = [];
/** A program in `cwd`, its script called `name`; with `listen` it answers on that port. */
const program = async (cwd, name, listen = 0, runner = process.execPath) => {
  const script = join(home, name);
  if (!existsSync(script)) writeFileSync(script, `if (Number(process.argv[2])) require("node:http").createServer().listen(Number(process.argv[2]), "127.0.0.1"); else setInterval(() => {}, 1000);`.replaceAll("require(", name.endsWith(".mjs") ? "process.getBuiltinModule(" : "require("));
  const one = await launch(runner, [script, String(listen)], { cwd, stdio: "ignore" });
  programs.push(one);
  for (let i = 0; listen && !(await fetch(`http://127.0.0.1:${listen}`, { signal: AbortSignal.timeout(200) }).then(() => true, (e) => e.name === "TimeoutError")); i++) {
    assert.ok(i < 100, "the server answers");
    await delay(50);
  }
  return { runs: () => one.child.exitCode === null && one.child.signalCode === null, end: one.stop };
};

let office, browser;
try {
  office = await launch(process.execPath, ["src/server/main.ts"], { stdio: "ignore" });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/state`)).ok) break; } catch {}
    if (i === 100) throw new Error("Scratch office did not start");
    await delay(100);
  }
  const made = await fetch(`${url}/api/agent/team/create`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: { harness: "claude", sessionId: "lead", cwd: repo }, name: "Atoms light" }) });
  assert.ok(made.ok, await made.clone().text());
  const { team } = await made.json();
  const web = await freePort();
  const server = await program(team.path, "next", web);
  await program(team.path, "watch-the-shuttle-engine-film-and-render-every-frame-again-whenever-any-of-its-many-source-files-change.mjs");

  // Only the office's own page may press.
  const bare = await fetch(`${url}/api/world/teams/${team.id}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ stop: [{ pid: 1, start: "x" }] }) });
  assert.equal(bare.status, 403);

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  const open = async (hash) => {
    await page.goto(`${url}/#/${hash}`);
    await page.locator(".team-column", { hasText: "Worktree on" }).or(page.getByRole("button", { name: "Finish project" })).first().waitFor();
    if (!(await page.getByRole("button", { name: "Finish project" }).count())) await page.getByRole("button", { name: "Edit", exact: true }).first().click();
    await page.getByRole("button", { name: "Finish project" }).click();
    await page.locator(".held-dialog").waitFor();
  };
  await open("teams");
  const dialog = page.locator(".held-dialog");
  assert.match(await dialog.innerText(), /2 programs still run in Atoms light/);
  assert.match(await dialog.innerText(), new RegExp(`A server\\s+next\\s+Since today, \\d\\d:\\d\\d, on port ${web}`));
  assert.doesNotMatch(await dialog.innerText(), /process \d+|pid/, "pids only under Details");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Cancel");
  await page.screenshot({ path: join(shots, "01-two.png") });
  await page.getByText("Details", { exact: true }).click();
  assert.match(await dialog.innerText(), /process \d+/);
  await page.screenshot({ path: join(shots, "02-details.png") });

  // More came since the list was shown: the press stops nothing and shows them.
  for (let i = 0; i < 14; i++) await program(team.path, i % 3 ? `render-worker-${i}.mjs` : `a-very-long-name-for-a-worker-that-renders-one-of-the-frames-of-the-film-number-${i}.mjs`);
  await page.getByRole("button", { name: "Stop them and finish" }).click();
  await page.getByText("This list has changed since you pressed, so nothing was stopped.").waitFor();
  assert.ok(server.runs() && existsSync(team.path));
  const fits = async (width, height) => {
    await page.setViewportSize({ width, height });
    await delay(150);
    const box = await dialog.boundingBox();
    const button = await page.getByRole("button", { name: "Stop them and finish" }).boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height, `the dialog fits ${width}x${height}`);
    assert.ok(button.y + button.height <= box.y + box.height && button.x >= box.x, "its button is in sight");
    assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth), "nothing runs out of it sideways");
  };
  await fits(1440, 900);
  await page.screenshot({ path: join(shots, "03-many.png") });
  await fits(390, 700);
  await page.screenshot({ path: join(shots, "04-phone.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: join(shots, "05-dark.png") });

  await dialog.getByRole("button", { name: "Cancel" }).click();

  // From the team panel in the 3D office: above the panel, Escape closes the dialog alone, and no key walks the founder.
  const office3d = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  office3d.on("pageerror", (e) => errors.push(e.message));
  office3d.on("dialog", (d) => void d.accept());
  // The R3F store, as test/avatar.browser.mjs finds it.
  await office3d.addInitScript(() => {
    const roots = new Set();
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: (_, r) => roots.add(r), onCommitFiberUnmount: () => {} };
    window.__founder = () => {
      let api;
      const visit = (f) => { if (!f || api) return; const p = f.memoizedProps; if (p?.value?.getState && p.value.getState()?.scene) api = p.value; visit(f.child); visit(f.sibling); };
      for (const r of roots) visit(r.current);
      const bird = api?.getState().scene.getObjectByName("founder-bird");
      if (!bird) return null;
      const at = bird.getWorldPosition(bird.position.clone());
      return [at.x, at.z];
    };
  });
  await office3d.goto(`${url}/#/world`);
  const panel = office3d.locator(".world-panel.teams"), above = office3d.locator(".held-dialog");
  await office3d.waitForFunction(() => window.__founder(), null, { timeout: 60_000 });
  const ask = async () => {
    if (!(await panel.getByRole("button", { name: "Finish project" }).count())) await panel.getByRole("button", { name: "Edit Atoms light" }).click();
    await panel.getByRole("button", { name: "Finish project" }).click();
    await above.waitFor();
  };
  const walked = async (keys) => {
    const from = await office3d.evaluate(() => window.__founder());
    for (const key of keys) {
      await office3d.keyboard.down(key);
      await delay(400);
      await office3d.keyboard.up(key);
    }
    const to = await office3d.evaluate(() => window.__founder());
    return Math.hypot(to[0] - from[0], to[1] - from[1]);
  };
  const walk = ["w", "ArrowUp", "d", "ArrowLeft"];
  await ask();
  await delay(1000);
  const onTop = await above.evaluate((d) => {
    const b = d.getBoundingClientRect(), p = document.querySelector(".world-panel.teams").getBoundingClientRect();
    return { modal: d.matches(":modal"), corners: [[b.left + 8, b.top + 8], [b.right - 8, b.top + 8], [b.left + 8, b.bottom - 8], [b.right - 8, b.bottom - 8]].every(([x, y]) => d.contains(document.elementFromPoint(x, y))),
      panel: d.contains(document.elementFromPoint(p.left + p.width / 2, p.top + 20)) };
  });
  assert.deepEqual(onTop, { modal: true, corners: true, panel: true }, "the dialog and its backdrop lie above the panel");
  await office3d.screenshot({ path: join(shots, "08-3d-office.png") });
  assert.ok(await walked(walk) < 0.01, "no key walks the founder with the focus on Cancel");
  await office3d.keyboard.press("Escape");
  await above.waitFor({ state: "detached" });
  assert.equal(await panel.count(), 1, "Escape closes only the dialog");
  // The same after a click on its text, which takes the focus off its buttons.
  await ask();
  await above.locator("h2").click();
  const focused = await office3d.evaluate(() => document.activeElement?.tagName);
  assert.ok(await walked(walk) < 0.01, `no key walks the founder with the focus on ${focused}`);
  await office3d.keyboard.press("Escape");
  await above.waitFor({ state: "detached" });
  assert.equal(await panel.count(), 1, "Escape closes only the dialog, wherever the focus is");
  assert.ok(await walked(["w"]) > 0.1, "with the dialog gone the same key walks");
  await office3d.close();

  // An agent at work in a terminal: named, and no press.
  symlinkSync(process.execPath, join(home, "claude"));
  const agent = await program(team.path, "agent.mjs", 0, join(home, "claude"));
  await delay(500);
  await open("teams");
  assert.match(await dialog.innerText(), /Not stopped: an agent at work in a terminal runs it/);
  assert.equal(await page.getByRole("button", { name: /and finish/ }).count(), 0);
  await page.locator(".held-list .warn").scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(shots, "06-agent.png") });
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await agent.end();

  await open("teams");
  await page.getByRole("button", { name: "Stop them and finish" }).click();
  await page.getByText(/Atoms light is finished/).first().waitFor({ timeout: 60_000 });
  await page.screenshot({ path: join(shots, "07-finished.png") });
  assert.equal(await dialog.count(), 0);
  assert.ok(!server.runs() && !existsSync(team.path));
  assert.deepEqual(errors, []);
  console.log(`Finish dialog passed. Screenshots: ${shots}`);
} finally {
  await browser?.close();
  await office?.stop();
  for (const one of programs) await one.stop();
  await rm(home, { recursive: true, force: true });
}
