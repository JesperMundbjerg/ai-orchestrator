// The marker-cards demo, to look at by hand: npm run build && node scripts/demo-assets/marker-cards/run.ts
// Starts an isolated scratch office (temporary HOME and data, a free port that is never 4870, no herdr, every
// integration off) through scripts/lib/scratch-office.ts, serves the stand-in lesson page on another port, seeds a team
// whose lead the CLI speaks for, two founder markers and the agent's first cards, then prints the URLs and the agent's
// next CLI lines. Ctrl-C stops only what it started. PROTOTYPE: nothing here touches FysikLab or the real office.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnScratchOffice } from "../../lib/scratch-office.ts";
import { agent, founderMarker, LESSON_PATH, seedTeam, serveLesson, type Inbox } from "./scene.ts";

const root = resolve(import.meta.dirname, "../../..");
if (!existsSync(join(root, "dist/embed/comment.html"))) throw new Error("build the UI first: npm run build");
const freePort = async (): Promise<number> => {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as { port: number };
  await new Promise<void>((r) => s.close(() => r()));
  if (port === 4870) return freePort();
  return port;
};
const home = mkdtempSync(join(tmpdir(), "marker-cards-demo-"));
const port = await freePort();
const pagePort = await freePort();
const url = `http://localhost:${port}`;
const pageOrigin = `http://localhost:${pagePort}`;

const office = await spawnScratchOffice(process.execPath, [join(root, "src/server/main.ts")], {
  env: { ...process.env, HOME: home, INBOX_DATA_DIR: join(home, "data"), INBOX_PORT: String(port),
    HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false",
    INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }, stdio: "ignore",
});
const lesson = await serveLesson(pagePort);
const stop = async () => { lesson.close(); await office.stop(); rmSync(home, { recursive: true, force: true }); };
process.once("SIGINT", () => void stop().then(() => process.exit(0)));
process.once("SIGTERM", () => void stop().then(() => process.exit(0)));

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/world`)).ok) break; } catch {}
    if (i === 100) throw new Error("the scratch office did not start");
    await delay(100);
  }
  const { teamId, leadCwd } = await seedTeam(url, home);
  // The agent's CLI: the real bin/inbox against the scratch office, in the lead's checkout, with a clean environment.
  const cliEnv = { PATH: process.env.PATH ?? "", HOME: home, INBOX_URL: url };
  const inbox: Inbox = (args) => execFileSync(join(root, "bin/inbox"), args, { cwd: leadCwd, env: cliEnv, encoding: "utf8" });

  const bug = await founderMarker(url, teamId, pageOrigin, { text: "The planet's speed looks wrong here: it races around nothing.", kind: "bug", meta: { lesson: "kepler-1", pin: { screen: { x: 0.5, y: 0.47 }, world: null } } });
  await delay(400);
  agent.finding(inbox, bug);

  const line = (args: string[]) => `  (cd ${leadCwd} && INBOX_URL=${url} HOME=${home} ${join(root, "bin/inbox")} ${args.map((a) => (/^[\w./:=-]+$/.test(a) ? a : JSON.stringify(a))).join(" ")})`;
  console.log(`
Marker cards demo, isolated scratch office:
  Page (stand-in lesson):  ${pageOrigin}${LESSON_PATH}?office=${encodeURIComponent(url)}
  Office:                  ${url}/#/world  → Cosmology → Page comments
  Marker 1 (${bug}) has the agent's finding with an image and a video.

Founder: open marker 1 on the page, reply; press "Plan this chapter" beside chapter 3 to start a planning thread.
Agent (scripted CLI, no model): after the founder's reply on marker 1,
${line(["comment", "ask", bug, "Where should the star go?", "--option", "Real eccentricity: true focus", "--option", "Gentler orbit: rounder ellipse", "--recommend", "Real eccentricity", "--harness", "claude", "--session", "s-lead"])}
  then after the choice, what you had not read first (it ends with code 3 when there was something), and then the fix:
${line(["comment", "unread", bug, "--harness", "claude", "--session", "s-lead"])}
${line(["comment", "fixed", bug, "--commit", "4c1d2e9a7b", "--note", "The star now sits at the left focus.", "--title", "Fixed: please check", "--image", join(import.meta.dirname, "orbit-focus.png"), "--harness", "claude", "--session", "s-lead"])}
  Any comment: inbox comment show ID (same prefix).
Ctrl-C stops this office and page and deletes ${home}.`);
} catch (err) {
  console.error((err as Error).message);
  await stop();
  process.exit(1);
}
