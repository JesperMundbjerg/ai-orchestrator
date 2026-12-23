// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/comments-frame.browser.mjs
// The comments queue's page frame (.cq-frame) and the office's pixels beside it, in a real browser: a framed page that
// reaches for them with backdrop filters gets only white, and does get them once the frame's own line is taken away, so
// the check can fail. Then what a picture of the page relies on, in a wide and a narrow window and both themes: the frame is a direct one
// of the office's document, nothing lies over it, and nothing changes how it or what it is in is drawn.
// Scratch office: own free ports, temporary HOME and data, no herdr, no integrations, headless only. Screenshots go to
// EVIDENCE_DIR (default: a temporary folder). BROWSER_CHANNEL=chrome runs the installed Chrome.
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { seedTeam } from "../scripts/demo-assets/marker-cards/scene.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const home = await mkdtemp(join(tmpdir(), "comments-frame-browser-"));
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const { port } = probe.address();
await new Promise((r) => probe.close(r));
assert.notEqual(port, 4870);
const url = `http://127.0.0.1:${port}`;

// White everywhere, with one large element over it that reaches far past the frame and draws what is behind it: moved in
// from the side, or blurred.
const REACHES = {
  moved: `<svg width="0" height="0"><filter id="o" x="-1" y="-1" width="3" height="3"><feOffset dx="200" dy="0"/></filter></svg><div style="position:fixed;left:-400px;top:-50px;width:1800px;height:1000px;backdrop-filter:url(#o)"></div>`,
  blurred: `<div style="position:fixed;inset:-300px;backdrop-filter:blur(60px)"></div>`,
};
const pageThat = (reaches) => `<!doctype html><title>Reaching page</title><style>body{margin:0;overflow:hidden;background:#fff}</style><body>${REACHES[reaches] ?? ""}`;

let office, pages, browser, leaks = 0;
try {
  office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
    cwd: root,
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false", INBOX_LAUNCHAGENT: "0",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, stdio: "ignore",
  });
  for (let i = 0; ; i++) { try { if ((await fetch(`${url}/api/world`)).ok) break; } catch { /* starting */ } assert.ok(i < 300, "scratch office did not start"); await delay(50); }
  pages = createHttp((req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(pageThat(new URL(req.url, url).searchParams.get("reach"))); });
  await new Promise((r) => pages.listen(0, "127.0.0.1", r));
  const { teamId } = await seedTeam(url, home);
  // On another host name than the office, as the founder's own pages are.
  const openUrl = `http://localhost:${pages.address().port}/`;
  const made = await fetch(`${url}/api/page-comments/teams/${teamId}/comments`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "A comment", kind: "bug", page: { url: openUrl, title: "A page", viewport: "1280x800" }, openUrl, meta: {} }) });
  assert.ok(made.ok, await made.text());

  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"], ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  console.log(`  browser ${browser.version()}`);
  for (const [width, height, colorScheme] of [[1280, 800, "light"], [1280, 800, "dark"], [390, 844, "light"], [390, 844, "dark"]]) {
    const where = `${width} ${colorScheme}`;
    const page = await browser.newPage({ viewport: { width, height }, colorScheme });
    await page.goto(`${url}/#/world`);
    await page.locator(".world-top").waitFor({ timeout: 30_000 });
    await page.locator(".world-top").getByRole("button", { name: /^Page comments/ }).click();
    await page.locator(".cq-pick").first().click();
    if (await page.locator(".cq-frame").count() === 0 || width < 900) { const turn = page.locator(".cq-switch").getByRole("button", { name: "Page", exact: true }); if (await turn.count()) await turn.click(); }
    const frame = page.locator(".cq-frame");
    await frame.waitFor();
    await page.locator(".cq-stage .walk-fallback").waitFor({ state: "detached" });

    const drawn = await frame.evaluate((el) => {
      const r = el.getBoundingClientRect(); const over = new Set(); const changed = [];
      for (let x = 0; x <= 20; x++) for (let y = 0; y <= 20; y++) {
        const [px, py] = [r.left + 12 + ((r.width - 24) * x) / 20, r.top + 12 + ((r.height - 24) * y) / 20];
        const top = document.elementsFromPoint(px, py)[0];
        if (top !== el) over.add(top?.outerHTML.slice(0, 80) ?? "nothing");
      }
      const plain = { transform: "none", scale: "none", rotate: "none", translate: "none", zoom: "1", opacity: "1", filter: "none", backdropFilter: "none", clipPath: "none", maskImage: "none", mixBlendMode: "normal", perspective: "none" };
      for (let at = el; at; at = at.parentElement) { const s = getComputedStyle(at); for (const [k, v] of Object.entries(plain)) if (s[k] !== v) changed.push(`${at.tagName}.${at.className} ${k}: ${s[k]}`); }
      const own = getComputedStyle(el);
      return { over: [...over], changed, line: own.willChange, back: own.backgroundColor, direct: el.ownerDocument === document && window.top === window && el.getRootNode() === document, whole: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
    });
    assert.deepEqual(drawn, { over: [], changed: [], line: "filter", back: "rgb(255, 255, 255)", direct: true, whole: true }, where);

    // The office beside the frame in a colour that is nowhere in the page. The frame's own hairline is part of the frame, so
    // the page can still draw that: it is white here, and what is not white is the office's.
    await page.addStyleTag({ content: ".cq-page, .cq-stage { background: rgb(255, 0, 0) !important; } .cq-frame { border-color: #fff !important; }" });
    /** How much of the page's own picture, inside the frame's border and round corners, is not white; and the reddest of it. */
    const leaked = async (name) => {
      await delay(300);
      const box = await frame.boundingBox();
      const png = await page.screenshot({ path: join(out, `${width}-${colorScheme}-${name}.png`) });
      return page.evaluate(async ({ data, box }) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d"); c.drawImage(bitmap, 0, 0);
        const { data: px, width: w } = c.getImageData(Math.ceil(box.x) + 2, Math.ceil(box.y) + 2, Math.floor(box.width) - 4, Math.floor(box.height) - 4);
        let n = 0, least = 255; const corner = 12; const h = px.length / 4 / w;
        for (let i = 0; i < px.length; i += 4) {
          const x = (i / 4) % w, y = Math.floor(i / 4 / w);
          if ((x < corner || x >= w - corner) && (y < corner || y >= h - corner)) continue;
          if (px[i] < 250 || px[i + 1] < 250 || px[i + 2] < 250) { n++; least = Math.min(least, px[i + 1]); }
        }
        return { pixels: n, greenAtLeast: least };
      }, { data: png.toString("base64"), box });
    };
    const line = (on) => page.evaluate((v) => { document.querySelector(".cq-frame").style.willChange = v; }, on ? "" : "auto");
    for (const reach of Object.keys(REACHES)) {
      await frame.evaluate((el, src) => new Promise((done) => { el.addEventListener("load", done, { once: true }); el.src = src; }), `${openUrl}?reach=${reach}`);
      const kept = await leaked(`${reach}-with-the-line`);
      await line(false);
      const open = await leaked(`${reach}-without-it`);
      await line(true);
      console.log(`  ${where}, ${reach}: with the line ${JSON.stringify(kept)}, without it ${JSON.stringify(open)}`);
      assert.equal(kept.pixels, 0, `${where}, ${reach}: the office shows in the page`);
      leaks = Math.max(leaks, open.pixels);
    }
    await page.close();
  }
  // Not in every size: Chrome 159 leaks at 390 px and not at 1280, Chromium 149 in both.
  assert.ok(leaks > 5000, "without the line the office should show in the page, or this checks nothing");
  console.log("comments frame: ok");
} finally {
  await browser?.close();
  pages?.close();
  await office?.stop?.();
}
