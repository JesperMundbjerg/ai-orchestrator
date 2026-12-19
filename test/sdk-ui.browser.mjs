// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/sdk-ui.browser.mjs
// A session the office runs itself, as the founder sees it: what it asks before a tool call as a permission card in Needs
// you (the command; Allow), the conversation view (what reached it, what it said, its calls with their results; a message
// sent from its box), an edit it asks for as a diff against the file on disk (Deny with a note, which the session is
// told), Stop on a running turn, and the preview switch in Settings. Checked at desktop width, at phone width (390 px) and in
// the dark scheme.
// Scratch office: own free port, temporary HOME and data, no herdr, no integrations, headless only. The session is the
// fake claude CLI (test/fake-claude.mjs, no model), put where the office looks for `claude` first: the scratch HOME's
// ~/.local/bin. The launcher (sdk-ui.office.ts) closes the session before it goes; this checks its keeper went too.
// Screenshots go to EVIDENCE_DIR (default: a folder in the scratch HOME, kept).
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
// Short: a keeper's socket (<data>/sessions/<id>/keeper.sock) must fit macOS's 104-byte limit.
const home = await mkdtemp(join(tmpdir(), "su-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const { port } = socket.address();
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });
const shot = async (target, name) => { await target.screenshot({ path: join(out, name) }); console.log(`  ${name}`); };

// The fake claude where the office finds `claude` first; the project it works in.
await mkdir(join(home, ".local", "bin"), { recursive: true });
const shim = join(home, ".local", "bin", "claude");
await writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${join(root, "test", "fake-claude.mjs")}" "$@"\n`);
await chmod(shim, 0o755);
const project = join(home, "search");
await mkdir(project, { recursive: true });
await writeFile(join(project, "notes.md"), "# Search\n\nThe search page lists results by date.\nSearch is slow.\nIt reads the whole index.\n");

const until = async (check, what, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await delay(100);
  }
};
const json = async (path, init) => {
  const res = await fetch(url + path, init);
  assert.ok(res.ok, `${path}: ${res.status} ${await res.clone().text()}`);
  return res.json();
};
const post = (path, body) => json(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

let office, browser;
const errors = [];
const data = join(home, "d");
try {
  office = await spawnScratchOffice(process.execPath, ["test/sdk-ui.office.ts"], {
    cwd: root,
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: data, INBOX_PORT: String(port), SDK_UI_CWD: project,
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const ada = await until(async () => {
    try { return (await json("/api/world")).agents.find((a) => a.capabilities?.conversation); } catch { return null; }
  }, "the SDK session in the office", 20_000).catch(async (err) => {
    const seen = await json("/api/world").then((w) => w.agents.map((a) => ({ name: a.name, status: a.status, paneId: a.paneId, capabilities: a.capabilities })), (e) => e.message);
    throw new Error(`${err.message}; the office shows ${JSON.stringify(seen)}`);
  });
  assert.equal(ada.capabilities.interrupt, true);
  const waiting = async () => (await json("/api/permissions")).filter((p) => p.state === "waiting");

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));

  // 1. It asks to run a command: a card in Needs you, first, with the command; Allow lets it go on.
  await post(`/api/world/agents/${ada.id}/messages`, { text: "run npm test", images: [], clientId: crypto.randomUUID() });
  const [run] = await until(async () => { const w = await waiting(); return w.length ? w : null; }, "the Bash request").catch(async (err) => {
    const messages = (await json("/api/world")).messages.map((m) => ({ text: m.text, deliveries: m.deliveries }));
    const said = await json(`/api/world/agents/${ada.id}/conversation`).then((c) => c.entries, (e) => e.message);
    throw new Error(`${err.message}; messages: ${JSON.stringify(messages)}; conversation: ${JSON.stringify(said)}; permissions: ${JSON.stringify(await json("/api/permissions"))}`);
  });
  await page.goto(`${url}/#/needs`);
  const card = page.locator(`[data-permission-id="${run.id}"]`);
  await card.waitFor();
  assert.match(await card.locator("h2").innerText(), /Claude wants to use Bash/);
  assert.equal(await card.locator(".permission-command").innerText(), "npm test");
  assert.match(await page.locator(".sidebar .count.hot").first().innerText(), /^1$/, "Needs you counts it");
  await shot(page, "1-needs-you-permission.png");
  await card.getByRole("button", { name: "Allow", exact: true }).click();
  await until(async () => (await waiting()).length === 0, "answered");
  await until(async () => (await json(`/api/world/agents/${ada.id}/conversation`)).entries.some((e) => e.text === "The tests pass."), "the turn finished");
  await page.locator(`[data-permission-id="${run.id}"]`).waitFor({ state: "detached" });

  // 2. The conversation view: its prompt (from you), its call with the result under it, its words.
  await page.goto(`${url}/#/conversation?agent=${ada.id}`);
  const view = page.getByRole("main", { name: `Conversation with ${ada.name}` });
  await view.waitFor();
  await view.locator(".conversation-say", { hasText: "The tests pass." }).waitFor();
  assert.match(await view.locator(".conversation-prompt").first().innerText(), new RegExp(`You to ${ada.name}[\\s\\S]*run npm test`));
  assert.doesNotMatch(await view.innerText(), /<office/, "the office's tag line is not shown");
  const call = view.locator(".conversation-call").first();
  assert.match(await call.innerText(), /Bash\s+npm test/);
  await call.locator("summary").click();
  assert.equal(await call.locator("pre").innerText(), "2 tests passing");
  assert.equal(await view.getByRole("button", { name: "Stop" }).isDisabled(), true, "nothing to stop while it is idle");

  // 3. Written from its own box: it asks to edit a file, shown inline as the diff against the file on disk; Deny with a note.
  await view.getByRole("textbox", { name: `Message ${ada.name}` }).fill("edit");
  await view.getByRole("button", { name: "Send" }).click();
  const [edit] = await until(async () => { const w = await waiting(); return w.length ? w : null; }, "the Edit request");
  const inline = view.locator(`[data-permission-id="${edit.id}"]`);
  await inline.waitFor();
  assert.equal(await inline.locator(".diff-remove").innerText(), "-Search is slow.");
  assert.equal(await inline.locator(".diff-add").innerText(), "+Search is fast: results are cached for a minute.");
  const [removed, added] = [await inline.locator(".diff-remove").boundingBox(), await inline.locator(".diff-add").boundingBox()];
  assert.ok(added.y >= removed.y + removed.height - 1, "the added line under the removed one, not beside it");
  assert.equal(await inline.locator(".diff-context").count(), 4, "the three lines before the change and the one after it");
  await shot(page, "2-conversation-edit-permission.png");
  await inline.getByRole("button", { name: "Deny" }).click();
  await inline.getByRole("textbox").fill("Keep the note as it is; measure first.");
  await shot(page, "3-deny-with-note.png");
  await inline.getByRole("button", { name: "Deny" }).click();
  await view.locator(".conversation-say", { hasText: "I will not change the file: Keep the note as it is; measure first." }).waitFor();
  assert.match(await readFile(join(project, "notes.md"), "utf8"), /Search is slow\./, "the file is as it was");
  await inline.waitFor({ state: "detached" });

  // 4. Stop on a running turn: it stops, and stays.
  await view.getByRole("textbox", { name: `Message ${ada.name}` }).fill("slow 30000");
  await view.getByRole("button", { name: "Send" }).click();
  const stop = view.getByRole("button", { name: "Stop" });
  await until(async () => !(await stop.isDisabled()), "Stop offered while it works");
  await shot(page, "4-working-stop.png");
  await stop.click();
  await until(async () => (await json("/api/world")).agents.find((a) => a.id === ada.id)?.status === "idle", "idle after Stop");
  await until(async () => await stop.isDisabled(), "Stop not offered once idle");

  // 5. At phone width, and in the dark scheme.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" });
  const small = await phone.newPage();
  small.on("pageerror", (e) => errors.push(e.message));
  await post(`/api/world/agents/${ada.id}/messages`, { text: "edit", images: [], clientId: crypto.randomUUID() });
  const [again] = await until(async () => { const w = await waiting(); return w.length ? w : null; }, "a second Edit request");
  await small.goto(`${url}/#/conversation?agent=${ada.id}`);
  await small.locator(`[data-permission-id="${again.id}"]`).waitFor();
  await shot(small, "5-phone-dark-conversation.png");
  const overflow = await small.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll("body *")].filter((el) => el.getBoundingClientRect().right > width + 1).map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}`);
    return { by: document.documentElement.scrollWidth - width, wide: wide.slice(0, 8) };
  });
  assert.ok(overflow.by <= 0, `nothing wider than the phone (${overflow.by}px: ${overflow.wide.join(", ")})`);
  await small.goto(`${url}/#/needs?permission=${again.id}`);
  await small.locator(`[data-permission-id="${again.id}"]`).first().waitFor();
  await shot(small, "6-phone-dark-needs-you.png");
  assert.match(await small.getByRole("tab", { name: /^All/ }).innerText(), /All\s+1/, "All counts the waiting request");
  await small.locator(`[data-permission-id="${again.id}"]`).first().getByRole("button", { name: "Allow", exact: true }).click();
  await until(async () => (await readFile(join(project, "notes.md"), "utf8")).includes("Search is fast"), "the edit made once allowed");

  // 6. Settings: Claude sessions in the office, a preview, off by default; turned on, it stays on across a reload. A scratch
  // office has no herdr, so no session is offered a move either way: only a terminal herdr runs is moved in, or back to.
  await page.goto(`${url}/#/settings`);
  const previewSwitch = (target) => target.getByRole("switch", { name: "Claude sessions in the office" });
  await previewSwitch(page).waitFor();
  assert.equal(await previewSwitch(page).getAttribute("aria-checked"), "false", "off by default");
  assert.deepEqual(await json("/api/settings/sdk-preview"), { enabled: false });
  await previewSwitch(page).click();
  await until(async () => (await previewSwitch(page).getAttribute("aria-checked")) === "true", "turned on");
  assert.deepEqual(await json("/api/settings/sdk-preview"), { enabled: true });
  await page.reload();
  await until(async () => (await previewSwitch(page).getAttribute("aria-checked")) === "true", "still on after a reload");
  await shot(page, "7-settings-preview-on.png");
  assert.equal((await json("/api/world")).agents.find((a) => a.id === ada.id).capabilities.move, undefined, "no herdr: nowhere to move it");
  await page.goto(`${url}/#/conversation?agent=${ada.id}`);
  await view.waitFor();
  assert.equal(await view.getByRole("button", { name: /^Move to/ }).count(), 0, "no Move offered");
  await small.goto(`${url}/#/settings`);
  await previewSwitch(small).waitFor();
  await shot(small, "8-phone-dark-settings.png");
  const settingsOverflow = await small.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(settingsOverflow <= 0, `Settings fits the phone (${settingsOverflow}px)`);
  await previewSwitch(small).click();
  await until(async () => (await previewSwitch(small).getAttribute("aria-checked")) === "false", "turned off from the phone");
  assert.deepEqual(await json("/api/settings/sdk-preview"), { enabled: false });

  // 7. The crew guide: a crew member's choice on a harness that can run in the office offers "Runs in the office", the
  // lead's never; set while the preview is off, it says the member starts in a terminal; saved, crew_start follows it.
  await page.goto(`${url}/#/crew`);
  const officeBox = (target) => target.locator(".crew-office");
  await officeBox(page).first().waitFor();
  assert.equal(await page.locator(".crew-lead .crew-office").count(), 0, "not on the lead's choice");
  const firstRule = page.locator(".crew-rule:not(.crew-lead)").first();
  const main = firstRule.locator(".crew-pick").first();
  const backup = firstRule.locator(".crew-pick").nth(1);
  assert.equal(await backup.locator(".crew-office").count(), 0, "not on the other harness, which runs only in a terminal");
  const box = main.getByRole("checkbox", { name: /Runs in the office/ });
  assert.equal(await box.isChecked(), false, "off until the founder sets it");
  await box.check();
  await main.getByText(/sessions in the office are off in Settings, so it starts in a terminal/).waitFor();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText(/^Saved\./).waitFor();
  assert.equal((await json("/api/world/crew-tree")).tree.rules[0].use.backend, "sdk", "saved on the rule's choice");
  await main.scrollIntoViewIfNeeded();
  await shot(page, "9-crew-guide-in-the-office.png");
  await post("/api/settings/sdk-preview", { enabled: true });
  await page.reload();
  await box.waitFor();
  assert.equal(await box.isChecked(), true, "kept");
  assert.equal(await main.getByText(/off in Settings/).count(), 0, "no note while the preview is on");
  await small.goto(`${url}/#/crew`);
  await officeBox(small).first().waitFor();
  await officeBox(small).first().scrollIntoViewIfNeeded();
  await shot(small, "10-phone-dark-crew-guide.png");
  const crewOverflow = await small.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(crewOverflow <= 0, `the crew guide fits the phone (${crewOverflow}px)`);
  await post("/api/settings/sdk-preview", { enabled: false });

  assert.deepEqual(errors, [], "no page errors");
  console.log(`sdk ui: permission card (command, diff, allow, deny with note), conversation view, composer, Stop, the preview switch in Settings, "Runs in the office" in the crew guide, phone and dark ok; evidence in ${out}`);
} finally {
  await browser?.close();
  await office?.stop();
  // The launcher closed the session: its keeper went with it. One left behind is reported, never signalled from here.
  const sessions = await readdir(join(data, "sessions")).catch(() => []);
  for (const id of sessions) {
    const record = JSON.parse(await readFile(join(data, "sessions", id, "keeper.json"), "utf8").catch(() => "{}"));
    let alive = false;
    try { if (record.pid) { process.kill(record.pid, 0); alive = true; } } catch {}
    if (alive) console.error(`keeper ${record.pid} of session ${id} is still running`), (process.exitCode = 1);
  }
  if (process.env.EVIDENCE_DIR) await rm(home, { recursive: true, force: true });
  else console.log(`(evidence kept in ${out})`);
  if (errors.length) console.error(errors.join("\n"));
}
