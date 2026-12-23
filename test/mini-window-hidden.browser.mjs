// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/mini-window-hidden.browser.mjs
// The small window while the office tab is really hidden, which is when it matters (ui/mini/, DESIGN "The small window").
// Chrome slows a hidden page's timers, after 5 minutes to about one round a minute for timers that chain. Checked, with
// another tab in front: how late a card shows in the small window, soon and after more than 5 minutes; with a second
// office tab that holds the shared change stream, and once that one closes; while an agent keeps the office busy, and
// quiet; and that the window goes on, with the right numbers, when the office restarts without a reload of the page.
// One browser, one case after the other: Chrome has one small window at a time. Playwright only starts Chrome, without the
// flags that turn the slowing down off; the tabs are opened over DevTools, since Playwright keeps its own pages visible.
// HIDDEN_MINUTES (default 6) is the wait, VIEW the office's view (default world; needs is the inbox), BROWSER_CHANNEL the
// browser (default: the installed Chrome).
// Scratch office only: own free port, temporary HOME and data, no herdr, no integrations, headless.
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const root = resolve(import.meta.dirname, "..");
const VIEW = process.env.VIEW ?? "world";
const MINUTES = Number(process.env.HIDDEN_MINUTES ?? 6);
/** The latest a card may show. */
const LATE_MS = 10_000;
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const until = async (check, what, ms) => {
  const end = Date.now() + ms;
  for (let last; ;) {
    try { last = await check(); if (last) return last; } catch (e) { last = e.message; }
    if (Date.now() > end) assert.fail(`${what} (last: ${JSON.stringify(last)})`);
    await delay(100);
  }
};
const freePort = () => new Promise((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => done(p)); }); });

/** Chrome's answer, or an error when it gives none. */
const answered = (promise, what, ms = 10_000) => {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`Chrome did not answer: ${what}`)), ms); })]).finally(() => clearTimeout(timer));
};

/** A headless Chrome that slows hidden pages down as the founder's does, and tabs that Playwright leaves alone. */
async function chrome() {
  const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL ?? "chrome", args: ["--use-angle=metal"],
    ignoreDefaultArgs: ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] });
  try {
    const cdp = await answered(browser.newBrowserCDPSession(), "a DevTools session");
    const asked = new Map();
    let n = 0;
    cdp.on("Target.receivedMessageFromTarget", ({ message }) => { const m = JSON.parse(message); const a = asked.get(m.id); if (!a) return; asked.delete(m.id); m.error ? a.no(new Error(m.error.message)) : a.yes(m.result); });
    /** A tab in the one window, in front of the others. */
    const tab = async (url) => {
      const { targetId } = await answered(cdp.send("Target.createTarget", { url }), "open a tab");
      const { sessionId } = await answered(cdp.send("Target.attachToTarget", { targetId, flatten: false }), "attach");
      const run = async (expression, userGesture = false) => {
        const out = await new Promise((yes, no) => {
          const id = ++n;
          asked.set(id, { yes, no });
          // A tab that changes process as it opens never answers what it was asked before.
          setTimeout(() => asked.delete(id) && no(new Error("the tab did not answer")), 5000).unref();
          cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true, userGesture } }) }).catch(no);
        });
        if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
        return out.result.value;
      };
      return { run, front: () => cdp.send("Target.activateTarget", { targetId }), close: () => cdp.send("Target.closeTarget", { targetId }) };
    };
    return { tab, stop: () => browser.close() };
  } catch (e) { await browser.close(); throw e; }
}

const home = await mkdtemp(join(tmpdir(), "mini-hidden-"));
const port = await freePort();
assert.notEqual(port, 4870);
const url = `http://127.0.0.1:${port}`;
const start = async () => {
  const office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
    cwd: root, stdio: "ignore",
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false", INBOX_LAUNCHAGENT: "0",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  });
  try { await until(async () => (await fetch(`${url}/api/world`)).ok, "the office did not start", 15_000); } catch (e) { await office.stop(); throw e; }
  return office;
};
const post = (path, body) => fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

let office, browser, busy = true, changes = 0;
let work = Promise.resolve();
try {
  office = await start();
  const cwd = join(home, "lead");
  await mkdir(cwd);
  const session = { harness: "claude", sessionId: "s-lead", cwd };
  let cards = 0;
  const card = async () => {
    const title = `Question ${++cards}`;
    const res = await post("/api/agent/items", { session, project: { name: "lessons" }, task: { title: "Planets" }, item: { key: title, type: "milestone", title, fixed: "Drafted." } });
    assert.ok(res.ok, await res.text());
    return title;
  };
  browser = await chrome();
  // The tab opened first holds the change stream (sharedStream.ts); the one with the small window hears of changes from it.
  const officeTab = async (which) => {
    const t = await browser.tab(`${url}/#/${VIEW}`);
    await until(() => t.run(`!!document.querySelector(".mini-button")`), `${which} did not open`, 40_000);
    return t;
  };
  let other = await officeTab("the first office tab");
  const tab = await officeTab("the second office tab");
  await tab.run(`document.querySelector(".mini-button").click()`, true);
  const text = () => tab.run(`documentPictureInPicture.window?.document.body.innerText ?? null`);
  await until(async () => (await text())?.includes("Nothing waits"), "the small window did not open", 5000);
  // When the window's words change, by the page's own clock, so asking for them does not count.
  await tab.run(`(() => { window.seen = []; const doc = documentPictureInPicture.window.document;
    new MutationObserver(() => window.seen.push([Date.now(), doc.body.innerText])).observe(doc.body, { childList: true, subtree: true, characterData: true }); })()`);
  // A chain of timers in a page of its own, since they would count against the office page's: it shows Chrome slows them.
  const control = await browser.tab("about:blank");
  await control.run(`window.chain = []; (function tick() { window.chain.push(Date.now()); setTimeout(tick, 100); })()`);
  const front = await browser.tab("about:blank");
  await front.front();
  const hidden = async () => { for (const t of [tab, other]) if (t) assert.equal(await t.run("document.visibilityState"), "hidden", "the office tab is really hidden"); };
  await until(async () => (await tab.run("document.visibilityState")) === "hidden", "the tab did not go behind", 5000);
  const since = Date.now();

  const late = [];
  /** A new card, and how long until the small window shows it with the right number. */
  const arrives = async (when, from = Date.now()) => {
    await hidden();
    const title = await card();
    const shown = await until(() => tab.run(`window.seen.find(([, s]) => s.includes(${JSON.stringify(title)}) && s.includes("${cards} card"))?.[0]`), `${title} did not show ${when}`, 75_000);
    late.push(shown - from);
    console.log(`  ${((Date.now() - since) / 60_000).toFixed(1)} min hidden, ${when}: the card shows after ${shown - from} ms`);
  };
  /** At different points of Chrome's minute. */
  const several = async (when) => { for (let i = 0; i < 3; i++) { await arrives(when); await delay(6000 + i * 1000); } };

  // An agent says what it does twice a second, and the page hears and reads each time.
  work = (async () => { for (let n = 0; busy; n++) { await post("/api/agent/activity", { session, activity: `Step ${n}` }).then((r) => { if (r.ok) changes++; }, () => {}); await delay(500); } })();
  await delay(15_000);
  await arrives("two tabs, busy");
  await delay(Math.max(0, since + MINUTES * 60_000 - Date.now()));
  console.log(`  a chain of 100 ms timers ran ${await control.run("window.chain.filter((t) => t > Date.now() - 60000).length")} times in the last minute (600 when visible)`);
  await several("two tabs, busy");
  busy = false;
  await work;
  assert.ok(changes > 20, "the office was busy");
  console.log(`  ${changes} changes of other work so far; now it is quiet`);
  await delay(5000);
  await several("two tabs, quiet");

  await tab.run("window.samePage = true");
  await office.stop();
  await delay(8000);
  office = await start();
  await arrives("the office restarted without a reload", Date.now());
  assert.equal(await tab.run("window.samePage"), true);
  await arrives("after the restart");

  await other.close();
  other = null;
  await delay(3000);
  await arrives("the tab that held the stream closed, one tab left");

  const { items } = await (await fetch(`${url}/api/state`)).json();
  assert.equal(items.filter((i) => i.state === "needs_attention").length, cards);
  assert.match(await text(), new RegExp(`${cards} cards`), "the small window's number is the office's");
  assert.ok(Math.max(...late) < LATE_MS, `everything shows within ${LATE_MS} ms`);
  console.log("ok");
} finally {
  busy = false;
  await work;
  await browser?.stop();
  await office?.stop();
}
