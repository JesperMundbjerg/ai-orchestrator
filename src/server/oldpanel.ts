// From 26 to 30 December 2026 the office compiled a small Mac program of its own into its data folder (`mini-window/`) and ran
// it. The founder chose Chrome's window again (DESIGN "The small window"), so an office that starts ends one still running
// and takes away what the office made: the program, its lock and its two settings. Anything else in that folder stays.

import { execFile } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const OURS = /^small-window-[0-9a-f]{12}(?:\.lock|\.\d+\.tmp)?$/;
const PROGRAM = /^small-window-[0-9a-f]{12}$/;

/** This user's programs: pid and whole command line. */
const listed = () => new Promise<string>((resolve) => execFile("/bin/ps", ["-xww", "-o", "pid=,command="], { timeout: 10_000, maxBuffer: 16 << 20 }, (err, out) => resolve(err ? "" : out)));

export async function clearOldPanel(dataDir: string, db: DatabaseSync, list = listed, end = (pid: number) => { process.kill(pid, "SIGTERM"); }): Promise<void> {
  db.prepare("DELETE FROM office_settings WHERE key IN ('mini-window.on', 'mini-window.places')").run();
  const dir = join(dataDir, "mini-window");
  if (!existsSync(dir)) return;
  const made = readdirSync(dir).filter((name) => OURS.test(name));
  const programs = made.filter((name) => PROGRAM.test(name)).map((name) => join(dir, name));
  if (programs.length) {
    for (const line of (await list()).split("\n")) {
      const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
      // Only one started from this very file, by the arguments the office gave it.
      if (pid && programs.some((p) => command!.startsWith(`${p} screen `) || command!.startsWith(`${p} offscreen `))) {
        try { end(Number(pid)); } catch { /* gone by itself: it ends with the office that ran it */ }
      }
    }
  }
  for (const name of made) rmSync(join(dir, name), { force: true });
  if (!readdirSync(dir).length) rmdirSync(dir);
}
