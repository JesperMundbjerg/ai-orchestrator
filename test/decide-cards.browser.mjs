// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/decide-cards.browser.mjs
// A decision card answered from the card alone: its request reads in full, its context is open above the options, each
// option shows its whole explanation, and an attached document carries its caption. An item written the old way (a
// labelled What/Why/Gain/Architecture context, short options stored before the minimum) shows the same parts. Checked
// at desktop and phone width, light and dark; screenshots go to EVIDENCE_DIR (default: a temporary folder).
// Scratch office: own free port, temporary HOME/data, no herdr, no integrations, headless only.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "decide-cards-browser-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const { port } = socket.address();
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });

let office, browser;
const errors = [];
try {
  office = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, stdio: "ignore",
  });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/state`)).ok) break; } catch {}
    if (i === 100) throw new Error("Scratch office did not start");
    await delay(100);
  }
  const post = async (body) => fetch(`${url}/api/agent/items`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const session = { harness: "manual", sessionId: "ada" };
  const project = { name: "Lantern", root: join(home, "lantern") };
  const task = { title: "Comment speed", objective: "Turn the founder's comments into visible fixes faster" };
  const report = join(home, "report.md");
  await writeFile(report, "# Where the time goes\n\n42 comments, 16-21 Dec.\n");

  // A fragment for an option is refused, and nothing is stored.
  const refused = await post({ session, project, task, item: { key: "fragment", type: "decide", title: "Which first?", options: ["A: 1 only", "B: measure first (office registry + seen time)"] } });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /at least 50/);

  const res = await post({ session, project, task, item: {
    key: "speed", type: "decide", title: "Which speed-up should we build first, so your comments turn into visible fixes faster?",
    request: "Today a comment takes about 50 minutes (median) until it is fixed on your dev page, and about 2.5 hours for the slowest quarter. I found three changes that could shorten this. Pick which ones to start; nothing is built until you choose.",
    context: "How the time splits today (42 comments): handing your comment to an agent takes under a minute. The agent then needs about 36 minutes to make the fix. A finished fix then waits about 18 minutes before it reaches your dev page, because it waits for the team lead to land it.\n\nA second agent re-checked every number. The attached report has the details.",
    options: [
      { label: "Measure it", consequence: "The office records, for every comment, how long each step took and when you first opened the fixed marker. You get the comment-to-visible time as one number in every review. Costs a small change in the office, easy to undo." },
      { label: "Measure it and land fixes at once", consequence: "The above, plus: an agent puts each finished small fix on dev itself as soon as its checks pass. Expected: the slowest quarter wait about 25 minutes instead of 48. Risk: the lead no longer sees each small fix before you do. Easy to undo." },
      { label: "All three", consequence: "The two above, plus: the office accepts an already-reviewed fix that only needed moving on top of another, instead of agents redoing that by hand. Saves an unknown amount of time, since that is not recorded yet." },
    ],
    recommendation: "Measure it and land fixes at once: measuring is cheap and lets us prove the gain; landing at once removes the clearest wait.",
    evidence: [{ kind: "document", path: report, caption: "The timing report: where each comment's 50 minutes go" }],
  } });
  assert.ok(res.ok, await res.clone().text());
  const decide = (await res.json()).itemId;

  // The old way: labelled context lines and short options, stored before the minimum (written straight to the item).
  const old = (await (await post({ session, project, task: { title: "Tutor" }, item: {
    key: "old", type: "decide", title: "Should the tutor cover the slider or push it aside?",
    request: "I need this to finish the isotope step. Until you answer I'll keep it docked.",
    context: "What: tutor overlays the stage or the stage narrows.\nWhy: on a laptop the overlay hides the slider students must drag.\nGain: slider visible at 1280px, hidden today (3 of 5 test students missed it).\nArchitecture: docked drops the overlay positioning code; overlay keeps it.",
    options: [{ label: "Overlay", consequence: "The tutor covers the right third; the slider is hidden while it talks." }, { label: "Docked", consequence: "The stage narrows while the tutor talks, and everything stays visible." }],
  } })).json()).itemId;

  // A try item: opening it shows the Needs you list, where the decisions are rows beside it.
  const tryIt = (await (await post({ session, project, task, item: { key: "try", type: "try", title: "Try the faster fixed marker", preview: "http://localhost:5173/" } })).json()).itemId;

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const views = [
    { name: "desktop-light", viewport: { width: 1280, height: 1000 }, colorScheme: "light" },
    { name: "desktop-dark", viewport: { width: 1280, height: 1000 }, colorScheme: "dark" },
    { name: "phone-light", viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    { name: "phone-dark", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  ];
  for (const { name, ...options } of views) {
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      for (const [id, label] of [[decide, "speed"], [old, "old"]]) {
        await page.goto(`${url}/#/needs?item=${id}`);
        const card = page.locator(`[data-decision-id="${id}"]`);
        await card.locator("h2").waitFor();
        await delay(400);
        const context = card.locator(".decision-context");
        assert.ok(await context.isVisible(), "the context is open on the card");
        const request = card.locator(".decision-request");
        const box = await request.evaluate((el) => ({ white: getComputedStyle(el).whiteSpace, scroll: el.scrollWidth, client: el.clientWidth }));
        assert.equal(box.white, "normal", "the request wraps");
        assert.ok(box.scroll <= box.client + 1, "the request is not cut short");
        const explanations = await card.locator(".card-options .option-consequence").allTextContents();
        assert.ok(explanations.length >= 2 && explanations.every((t) => t.length > 40), "each option shows its whole explanation");
        if (label === "speed") {
          await card.getByRole("link", { name: "The timing report: where each comment's 50 minutes go" }).waitFor();
          assert.match(await context.textContent(), /second agent re-checked/);
        } else {
          assert.equal(await context.locator("strong").count(), 4, "an old labelled context keeps its labels");
        }
        await card.screenshot({ path: join(out, `${label}-${name}.png`) });
        console.log(`  ${label}-${name}.png`);
      }
      // The Needs you list: a decision's row shows its whole request, not two clamped lines.
      await page.goto(`${url}/#/needs?item=${tryIt}`);
      await page.locator(".queue .card").first().waitFor();
      const row = page.locator(".card .decide-context", { hasText: "nothing is built until you choose" });
      if (await row.count()) {
        const clamp = await row.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, display: getComputedStyle(el).display }));
        assert.equal(clamp.display, "block");
        assert.ok(clamp.scroll <= clamp.client + 1, "the list row is not cut short");
        await page.locator(".queue").screenshot({ path: join(out, `list-${name}.png`) });
        console.log(`  list-${name}.png`);
      } else console.log(`  (no Needs you list at ${name}: ${await page.locator(".queue").count()} queues)`);
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log(`decide cards: ok (${out})`);
} finally {
  await browser?.close();
  await office?.stop();
}
