// npm run build && PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node test/lease.browser.mjs
// Both lease resources against a real scratch service through the real CLI (capture and land held and queued in one
// repository, each answer naming its own resource), then the team panel showing one line per lease, desktop and phone,
// headless. Scratch office: own free port, temporary HOME/data, no herdr, no integrations. Optional SCREENSHOT_DIR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await realpath(await mkdtemp(join(tmpdir(), "lease-browser-")));
const socket = createServer();
await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const shots = process.env.SCREENSHOT_DIR ?? join(home, "screenshots");
await mkdir(shots, { recursive: true });
const inbox = fileURLToPath(new URL("../bin/inbox", import.meta.url));

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const repo = join(home, "lab");
await mkdir(repo);
await writeFile(join(repo, "a.txt"), "a\n");
git(repo, "init", "-q", "-b", "main");
git(repo, "add", ".");
git(repo, "commit", "-qm", "init");
const lane = join(home, "lab-lane");
git(repo, "worktree", "add", "-q", "-b", "lane", lane);
const other = join(home, "lab-other");
git(repo, "worktree", "add", "-q", "-b", "other", other);

const call = async (method, path, body) => {
  const res = await fetch(url + path, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(`${path}: ${out.error}`), { status: res.status, code: out.code });
  return out;
};
/** The real CLI in a checkout as the agent whose session that is. Never the caller's own session or pane. */
const cli = (cwd, session, ...args) => {
  const env = { ...process.env, INBOX_URL: url, CLAUDE_CODE_SESSION_ID: session };
  delete env.HERDR_PANE_ID; delete env.CODEX_THREAD_ID;
  try { return { code: 0, out: execFileSync(inbox, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
  catch (e) { return { code: e.status, out: `${e.stdout}${e.stderr}` }; }
};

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
  // Three agents in three checkouts of one repository (the CLI knows an agent by its checkout here, as there is no pane).
  for (const [sessionId, cwd] of Object.entries({ "s-nga": lane, "s-cleo": repo, "s-ada": other })) {
    await call("POST", "/api/agent/items", { session: { harness: "claude", sessionId, cwd }, project: { name: "lab" }, item: { type: "milestone", fixed: "Fixed.", title: "Ready" } });
  }
  // The office makes the lane's team on its own; its panel shows the repository's leases.
  const team = (await call("GET", "/api/world")).teams.find((t) => t.path === lane);
  assert.ok(team, "the lane has a team");

  // Land: the lead holds it, another queues; capture is free and independent.
  const nga = cli(lane, "s-nga", "lease", "acquire", "land", "--reason", "class-3 run");
  assert.equal(nga.code, 0, nga.out);
  assert.match(nga.out, /You hold lab's land lease .*release with inbox lease release land/);
  assert.match(nga.out, /Hold limit 45 min/);
  const cleo = cli(repo, "s-cleo", "lease", "acquire", "land");
  assert.equal(cleo.code, 3, cleo.out);
  assert.match(cleo.out, /You are #1 in line: do not rebase onto or land on the integration branch yet/);
  const capture = cli(repo, "s-cleo", "lease", "acquire", "capture");
  assert.equal(capture.code, 0, capture.out);
  assert.match(capture.out, /You hold lab's capture lease .*Hold limit 30 min/);
  const ada = cli(other, "s-ada", "lease", "acquire", "capture");
  assert.equal(ada.code, 3, ada.out);
  assert.doesNotMatch(cli(other, "s-ada", "lease", "status", "land").out, /capture/);
  assert.match(cli(other, "s-ada", "lease", "acquire", "deploy").out, /needs the resource: capture or land \(not deploy\)/);

  const team1 = await call("GET", `/api/world/teams/${team.id}/lease`);
  assert.deepEqual(team1.leases.map((l) => l.resource), ["capture", "land"]);
  assert.equal(team1.lease.resource, "capture");

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(`${url}/#/world`);
    await page.getByRole("button", { name: "Front door ↗" }).waitFor();
    await page.getByRole("button", { name: new RegExp(team.name) }).first().click();
    const check = async (name) => {
      await page.getByText(/^Land: /).waitFor();
      const lines = await page.locator("p.small-note").allInnerTexts();
      const leaseLines = lines.filter((l) => /^(Capture|Land): /.test(l));
      assert.equal(leaseLines.length, 2, leaseLines.join(" | "));
      assert.match(leaseLines[0], /^Capture: .* · 1 waiting$/);
      assert.match(leaseLines[1], /^Land: .* · 1 waiting$/);
      await page.screenshot({ path: join(shots, `${name}-team-panel-leases.png`) });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `${name}: the page scrolls sideways by ${overflow}px`);
      return leaseLines;
    };
    const desktop = await check("desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    await check("phone");
    // The one in line asks for it alone instead, and another waits behind: the line says who the places empty for.
    assert.match(cli(other, "s-ada", "lease", "acquire", "capture", "--alone").out, /you are in line for one place/);
    assert.equal(cli(other, "s-ada", "lease", "leave", "capture").code, 0);
    assert.equal(cli(other, "s-ada", "lease", "acquire", "capture", "--alone", "--reason", "frame rate").code, 3);
    assert.match(cli(lane, "s-nga", "lease", "acquire", "capture").out, /Nobody else is let in until .* has had it alone/);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await page.getByRole("button", { name: "Front door ↗" }).waitFor();
    await page.getByRole("button", { name: new RegExp(team.name) }).first().click();
    const line = page.getByText(/^Capture: .* · emptying for .*, alone · 2 waiting$/);
    await line.waitFor();
    for (const [name, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(500);
      assert.ok(await line.evaluate((e) => e.scrollWidth <= e.clientWidth), "the line stays in the panel");
      await line.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shots, `${name}-alone-waits.png`) });
    }
    cli(repo, "s-cleo", "lease", "release", "capture");
    assert.match(cli(other, "s-ada", "lease", "status", "capture").out, /You hold lab's capture lease .*while nobody waits/);
    assert.deepEqual(errors, []);
    console.log(`leases: ok (${desktop.join(" | ")}; screenshots in ${shots})`);
  } finally { await page.close(); }
} finally {
  await browser?.close();
  await office?.stop();
}
