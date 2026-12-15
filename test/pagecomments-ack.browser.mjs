// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/pagecomments-ack.browser.mjs
// The office panel shows a declined and an answered page comment as waiting for the founder's OK (not done), with
// the reason or answer, OK and a send-back button; OK moves each to done. Scratch office: own free port, temporary
// HOME/data, no herdr, no integrations, headless only. Optional SCREENSHOT_DIR.
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "pagecomments-ack-browser-"));
const socket = createServer();
await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
const { port } = socket.address();
await new Promise((resolve) => socket.close(resolve));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const shots = process.env.SCREENSHOT_DIR ?? join(home, "screenshots");
await mkdir(shots, { recursive: true });

const call = async (method, path, body) => {
  const res = await fetch(url + path, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json();
  if (!res.ok) throw new Error(`${path}: ${out.error}`);
  return out;
};
const until = async (check, what) => { for (let i = 0; !(await check()); i++) { if (i === 100) throw new Error(what); await delay(100); } };

let office, browser;
try {
  office = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, stdio: "ignore",
  });
  await until(async () => { try { return (await fetch(`${url}/api/world`)).ok; } catch { return false; } }, "Scratch office did not start");
  const session = { harness: "claude", sessionId: "s-lead", cwd: join(home, "lead") };
  await call("POST", "/api/agent/items", { session, project: { name: "lessons" }, item: { type: "milestone", fixed: "Fixed.", title: "Lesson ready" } });
  const team = await call("POST", "/api/world/teams", { name: "Dispatch", standing: true });
  const lead = (await call("GET", "/api/world")).agents.find((a) => a.cwd === session.cwd);
  await call("PATCH", `/api/world/agents/${lead.id}`, { teamId: team.id, role: "lead" });
  const make = async (text) => {
    const c = await call("POST", `/api/page-comments/teams/${team.id}/comments`, { text, page: { url: "http://localhost:3000/lessons/orbits", title: "Orbits" } });
    await until(async () => !(await call("GET", `/api/page-comments/${c.id}`)).editable, "the comment never reached the lead");
    return c.id;
  };
  const declined = await make("Make the sun much bigger.");
  const answered = await make("Why is the orbit an ellipse?");
  await call("POST", `/api/page-comments/${declined}/status`, { status: "declined", note: "The sun is drawn to scale.", session });
  await call("POST", `/api/page-comments/${answered}/status`, { status: "answered", note: "Gravity falls off with distance squared.", session });

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${url}/#/world`);
    await page.locator(".world-top").waitFor();
    await page.getByText("Dispatch").first().click().catch(() => {});
    await page.getByText(/Page comments · 2 to check/).waitFor();
    assert.equal(await page.getByText("waiting for your OK").count(), 2, "both wait for the founder");
    assert.ok(await page.getByText("The sun is drawn to scale.").count(), "the reason is shown");
    // One conversation is open at a time (one field): the newest turn, the answer, with its own moves.
    const row = (text) => page.locator("li.order", { hasText: text });
    const ok = page.getByRole("button", { name: "OK", exact: true });
    await row("Why is the orbit an ellipse?").locator("details.comment-thread[open]").waitFor();
    assert.ok(await page.getByRole("button", { name: "Still unclear", exact: true }).count());
    assert.equal(await ok.count(), 1);
    assert.equal(await page.getByLabel("Message Dispatch").count(), 0, "the team's message box gives way to the comment's field");
    await page.getByText(/Page comments · 2 to check/).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, "01-waiting-for-ok.png") });
    // The OK closes that comment; the next one waiting on the founder opens with its moves.
    await ok.click();
    await row("Make the sun much bigger.").locator("details.comment-thread[open]").waitFor();
    await page.getByRole("button", { name: "Fix it after all", exact: true }).waitFor();
    assert.equal(await ok.count(), 1);
    await ok.click();
    await page.getByText("2 done").waitFor();
    // Nothing left to answer: the team's message box is back.
    await page.getByLabel("Message Dispatch").waitFor();
    for (const id of [declined, answered]) {
      const c = await call("GET", `/api/page-comments/${id}`);
      assert.deepEqual([c.state, c.awaitsAck, c.verification], ["done", null, "verified"], id);
    }
    assert.deepEqual((await call("GET", `/api/page-comments/awaiting?team=${team.id}`)).awaiting, []);
    await page.getByText("2 done").click();
    await page.getByText("2 done").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, "02-done.png") });
    assert.deepEqual(errors, []);
    console.log(`ok · screenshots in ${shots}`);
  } finally {
    await page.close();
  }
} finally {
  await browser?.close();
  await office?.stop();
}
