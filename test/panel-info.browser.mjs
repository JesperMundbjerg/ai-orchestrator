// npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/panel-info.browser.mjs
// The team and agent panels keep their details and their chat in two scroll areas, at desktop and phone width, with long
// and short content in each; the agent panel names model, version and effort, or says they are not known yet.
// Scratch office: free port, temporary HOME/data, no herdr, no integrations, headless only. The members, the messages,
// and the model and effort are made up in the page's /api/world answers. Screenshots go to EVIDENCE_DIR.
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { seedTeam } from "../scripts/demo-assets/marker-cards/scene.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const home = await mkdtemp(join(tmpdir(), "panel-info-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const { port } = socket.address();
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const out = process.env.EVIDENCE_DIR ?? join(home, "evidence");
await mkdir(out, { recursive: true });

const NAMES = ["Bo", "Cleo", "Dag", "Eir", "Finn", "Gro", "Hal", "Ida", "Jon", "Kaj", "Liv", "Mio", "Nor"];
const size = { members: 13, messages: 40 };
/** The scratch office's world with `size` made-up members and messages: Ada's model and effort known, Bo's not. */
function dress(world, teamId) {
  const ada = world.agents.find((a) => a.name === "Ada");
  Object.assign(ada, { model: { id: "claude-opus-5-6", label: "Opus 5.6" }, effort: { current: "medium", request: null } });
  const crew = NAMES.slice(0, size.members).map((name, i) => ({ ...ada, id: `made-up-${i}`, name, role: "member", taskIds: [], model: null, effort: undefined, doing: `Drafting lesson ${i + 1}` }));
  world.agents.push(...crew);
  const now = Date.now();
  world.messages = Array.from({ length: size.messages }, (_, i) => {
    const mine = i % 2 === 0;
    return {
      id: `m-${i}`, kind: mine ? "instruction" : "message", fromAgentId: mine ? null : ada.id, teamId: mine ? teamId : null, toFounder: !mine,
      text: `${mine ? "Please look at" : "Done with"} page ${i + 1} of the planets lesson.${i % 5 ? "" : " The label sits over the orbit, and on a small screen it covers the planet when it passes behind the star."}`,
      images: [], workId: null, createdAt: new Date(now - (size.messages - i) * 60_000).toISOString(),
      deliveries: mine ? [{ agentId: ada.id, state: "delivered", error: null }] : [],
    };
  }).reverse();
  world.withFounder = world.messages;
  return world;
}

let office, browser;
try {
  office = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
    cwd: resolve(import.meta.dirname, ".."), stdio: "ignore",
    env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
      HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
      INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i === 100) throw new Error("Scratch office did not start");
    await delay(100);
  }
  const { teamId } = await seedTeam(url, home);
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/world", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: dress(await res.json(), teamId) });
  });
  const panel = page.locator(".chat-panel");
  const info = panel.locator(".panel-info"), chat = panel.locator(".chat-scroll");
  const look = (l) => l.evaluate((el) => ({ top: el.scrollTop, shown: el.clientHeight, whole: el.scrollHeight }));
  /** Everything of the panel is on screen, in order, and nothing is wider than the panel. */
  const fits = async (what) => {
    const [p, i, c, box] = await Promise.all([panel, info, chat, panel.locator("form.instruct")].map((l) => l.boundingBox()));
    const { width, height } = page.viewportSize();
    assert.ok(p.x >= 0 && p.x + p.width <= width && p.y + p.height <= height, `${what}: the panel is on screen`);
    assert.ok(i.y + i.height <= c.y + 1 && c.y + c.height <= box.y + 1 && box.y + box.height <= p.y + p.height + 1, `${what}: details, chat, message box, in that order (${JSON.stringify({ p, i, c, box })})`);
    for (const l of [info, chat]) assert.ok(await l.evaluate((el) => el.scrollWidth <= el.clientWidth), `${what}: no sideways scroll`);
  };
  /** A long chat rests at its newest line; scrolling either area leaves the other where it was. */
  const apart = async (what) => {
    await fits(what);
    const c = await look(chat);
    assert.ok(c.whole > c.shown && c.shown >= 120, `${what}: the chat scrolls and keeps its room (${JSON.stringify(c)})`);
    assert.ok(c.top + c.shown >= c.whole - 2, `${what}: the chat rests at its newest message (${JSON.stringify(c)})`);
    const i = await look(info);
    assert.ok(i.shown >= 100, `${what}: the details keep their room (${JSON.stringify(i)})`);
    assert.equal(i.top, 0, `${what}: the details start at their top`);
    if (i.whole > i.shown) {
      await info.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      assert.equal((await look(chat)).top, c.top, `${what}: scrolling the details leaves the chat`);
      await info.evaluate((el) => { el.scrollTop = 0; });
    }
    await chat.evaluate((el) => { el.scrollTop = 0; });
    assert.equal((await look(info)).top, 0, `${what}: scrolling the chat leaves the details`);
    await chat.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    console.log(`  ${what}: details ${i.shown} of ${i.whole} px, chat ${c.shown} of ${c.whole} px`);
  };
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  const wide = () => page.setViewportSize({ width: 1280, height: 800 });
  // Below 900 px the Projects list is hidden, so the team is opened wide and the window then narrowed; panels opened from
  // there open at phone width, as on a phone.
  const phone = async () => { await page.setViewportSize({ width: 390, height: 844 }); await delay(400); };
  const openTeam = async () => {
    await wide();
    await page.goto("about:blank");
    await page.goto(`${url}/#/world`);
    await page.locator("button.team-go", { hasText: "Cosmology" }).click({ timeout: 30_000 });
    await panel.locator(".team-title", { hasText: "Cosmology" }).waitFor();
    await delay(600);
  };
  const openMember = async (name) => {
    await panel.locator("button.member", { hasText: name }).first().click();
    await panel.getByLabel("Name", { exact: true }).waitFor();
    await delay(400);
  };

  await openTeam();
  assert.equal(await panel.locator("button.member").count(), 14);
  await apart("team, desktop");
  await shot("1-team-desktop");
  // The window narrowed and widened again with the panel open: a chat at its newest message stays there, and one
  // scrolled up to read is not pulled down.
  const gap = async () => { const c = await look(chat); return c.whole - c.top - c.shown; };
  for (const [what, resize] of [["narrowed", phone], ["widened", async () => { await wide(); await delay(400); }], ["narrowed again", phone]]) {
    await resize();
    assert.ok(await gap() <= 2, `team, ${what}: the chat still rests at its newest message (${await gap()} px off)`);
  }
  await chat.evaluate((el) => { el.scrollTop = 300; });
  await delay(200);
  await wide();
  await delay(400);
  assert.ok(await gap() > 300, `team, widened while reading further up: the chat is not pulled down (${await gap()} px from the newest)`);
  await openMember("Ada");
  const status = panel.locator(".agent-status");
  assert.match(await status.innerText(), /Opus 5\.6 · medium effort/);
  await apart("agent, desktop");
  await shot("3-agent-known-desktop");
  await phone();
  await panel.getByRole("button", { name: "← Cosmology" }).click();
  await panel.locator(".team-title").waitFor();
  await delay(400);
  await apart("team, phone");
  await shot("2-team-phone");
  await openMember("Ada");
  await apart("agent, phone");
  await shot("4-agent-known-phone");

  await openTeam();
  await openMember("Bo");
  assert.match(await status.innerText(), /model not known yet · effort not known yet/);
  await fits("agent not known, desktop");
  await shot("5-agent-unknown-desktop");
  await phone();
  await fits("agent not known, phone");
  await shot("6-agent-unknown-phone");

  // Short chat under many members, then few members over a long chat, then little of either.
  for (const [members, messages, name] of [[13, 2, "7-team-many-members-short-chat"], [1, 40, "8-team-few-members-long-chat"], [1, 2, "9-team-short-both"]]) {
    Object.assign(size, { members, messages });
    await openTeam();
    await fits(`${name}, desktop`);
    await shot(`${name}-desktop`);
    await phone();
    await fits(`${name}, phone`);
    await shot(`${name}-phone`);
  }
  assert.deepEqual(errors, [], "no page errors");
  console.log(`panel info: ok; evidence in ${out}`);
} finally {
  await browser?.close();
  await office?.stop();
}
