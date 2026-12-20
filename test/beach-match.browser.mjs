// The beach match in the built office, headless: the first court's scoreboard close up at two
// scores (one in the first set, one in the second), and the side switch after the first set as
// frames and an MP4 (ffmpeg, if on the PATH). Moments come from the same script the court plays
// (makeRally(1), the first court's seed and outer side), reached on Playwright's fake clock.
// Build first.
//
//   BEACH_MATCH_OUTPUT=<dir> [PLAYWRIGHT_MODULE=<playwright/index.mjs>] node test/beach-match.browser.mjs
//
// As every browser script, it starts a free-port scratch office (temporary HOME and data
// directory, herdr disabled, the three integration opt-ins at 0) through
// scripts/lib/scratch-office.ts, and one headless Chromium (ANGLE Metal); both close in finally.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";
import { makeRally } from "../src/ui/world/regions/beach/rally.ts";
import { matchAt, newState } from "../src/ui/world/regions/beach/match.ts";
import { scoreboardPlace } from "../src/ui/world/regions/beach/scoreboard.ts";
import { COURTS } from "../src/ui/world/regions/beach/region.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = process.env.BEACH_MATCH_OUTPUT ?? join(await mkdtemp(join(tmpdir(), "beach-match-output-")), "frames");
await mkdir(out, { recursive: true });

// The first court: seed 1, outer side −1, turned −π/2 (court x runs along world z, court z along −x).
const OUTER = -1, court = COURTS[0];
const script = makeRally(1, { outer: OUTER });
const world = (x, z) => [court.x - z, court.z + x];
// The eagle is drawn at the middle of the view: each subject is framed beside it (turn).
const look = (from, to, pitch = -0.08, lift = 0, turn = 0) => ({ x: from[0], z: from[1], yaw: Math.atan2(to[0] - from[0], -(to[1] - from[1])) + turn, pitch, lift });
const board = scoreboardPlace(OUTER), boardAt = world(board.x, board.z);
const TURN = Number(process.env.BEACH_MATCH_TURN ?? 0.32);
const CLOSE = look(world(board.x, board.z - 4.2), boardAt, 0.04, 0, TURN);
const WIDE = look(world(OUTER * 10, -14), world(OUTER * 5, 0), -0.22, 0.2, TURN + 0.12);
const state = newState();
const scoreAt = (t) => { const s = matchAt(script, t, state); return `${s.score[0]}-${s.score[1]} sets ${s.sets[0]}-${s.sets[1]} (${["serve", "rally", "point", "celebrate", "switch"][s.phase]})`; };
// Two scores: a serve late in the first set, and one well into the second.
const set1 = script.points.filter((p) => p.set === 0), set2 = script.points.filter((p) => p.set === 1);
const sw = script.switches[0];
const MOMENTS = { "board-set1": set1[Math.floor(set1.length * 0.7)].tServe - 1, "board-set2": set2[Math.floor(set2.length * 0.5)].tServe - 1 };

const home = await mkdtemp(join(tmpdir(), "inbox-beach-match-"));
const socket = createServer();
await new Promise((r) => socket.listen(0, "127.0.0.1", r));
const port = socket.address().port;
await new Promise((r) => socket.close(r));
assert.notEqual(port, 4870);
const url = `http://localhost:${port}`;
const { child: office, stop } = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], {
  cwd: process.cwd(),
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port), HERDR_BIN_PATH: "/usr/bin/false", HERDR_SOCKET_PATH: "/nonexistent", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
office.stdout.on("data", (d) => { logs += d; });
office.stderr.on("data", (d) => { logs += d; });
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i > 100) throw new Error(`Scratch office failed: ${logs}`);
    await delay(100);
  }
  assert.equal((await (await fetch(`${url}/api/world`)).json()).agents.length, 0, "scratch office must not see any live agents");
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const start = new Date("2026-06-01T12:00:00Z").getTime();
  await page.clock.install({ time: start });
  await page.addInitScript(() => localStorage.setItem("review-inbox.office-layout", "building"));
  await page.goto(`${url}/?wildsMeasure=1#/world`);
  await page.waitForFunction(() => window.__wilds?.read().chunks === 81, null, { timeout: 30000 });
  await page.clock.pauseAt(start + 60_000);
  // The projects panel folded away, out of the frames.
  await page.getByRole("button", { name: "Hide Projects panel" }).click();
  const now = () => page.evaluate(() => performance.now() / 1000);
  /** The fake clock forward to the script's time t (the next time it comes round), then a few frames drawn. */
  const goTo = async (t) => {
    const ahead = (((t - (await now())) % script.duration) + script.duration) % script.duration;
    if (ahead > 0.3) await page.clock.fastForward(Math.round((ahead - 0.3) * 1000));
    for (let i = 0; i < 3; i++) { await page.clock.runFor(100); await delay(40); }
  };
  const pose = (p) => page.evaluate((detail) => dispatchEvent(new CustomEvent("wilds-measure-pose", { detail })), p);
  const settle = async () => { for (let i = 0; i < 60; i++) { await page.clock.runFor(100); await delay(25); } };
  const shots = {};
  // Land the camera and let the land and the beach build, then each moment.
  await pose(CLOSE); await settle();
  for (const [name, t] of Object.entries(MOMENTS)) {
    await goTo(t);
    const at = (await now()) % script.duration;
    await page.screenshot({ path: join(out, `${name}.png`) });
    shots[name] = { t: at, score: scoreAt(at) };
    console.log(name, JSON.stringify(shots[name]));
  }
  // The side switch after the first set, wide: from the set point's celebration to everyone on the far side.
  await pose(WIDE); await settle();
  const from = sw.t0 - 3, to = sw.t1 + 2.5, FPS = 10;
  await goTo(from);
  const frames = join(out, "switch");
  await mkdir(frames, { recursive: true });
  let n = 0;
  for (let t = from; t < to; t += 1 / FPS, n++) {
    await page.screenshot({ path: join(frames, `${String(n).padStart(4, "0")}.png`) });
    await page.clock.runFor(1000 / FPS);
    await delay(20);
  }
  for (const [k, f] of [["switch-before", 10], ["switch-round-post", Math.round((sw.mid - from) * FPS)], ["switch-after", n - 1]]) shots[k] = { frame: `switch/${String(f).padStart(4, "0")}.png`, t: from + f / FPS, score: scoreAt(from + f / FPS) };
  let video = null;
  try {
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", join(frames, "%04d.png"), "-pix_fmt", "yuv420p", "-vf", "scale=1280:-2", join(out, "switch.mp4")]);
    video = "switch.mp4";
  } catch (e) { console.log(`no video: ${e.message}`); }
  assert.deepEqual(errors, []);
  const result = { date: new Date().toISOString(), browser: await browser.version(), viewport: "1280x720 DPR 1", renderer: "Chromium headless, ANGLE Metal", clock: "fake; moments reached with fastForward, the switch stepped at 10 fps", duration: script.duration, switch: sw, shots, video };
  await writeFile(join(out, "frames.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result.shots, null, 2));
  console.log(`Frames: ${out}`);
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
