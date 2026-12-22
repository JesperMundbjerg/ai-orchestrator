// A trial: at most 4 scripts with a browser open at once, for the commands started through it (CONTRIBUTING.md, "Browser
// limit"). It touches nothing outside its own folder. The parts are in lib/browser-slot.ts.
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { BrowserQueue, folder, measure, nameOf, processes, setUp, speak, status, step, takeAway } from "./lib/browser-slot.ts";
import { runPlain } from "./lib/test-slot.ts";

// The step runs in the launcher, with no environment and the folder as an argument.
const [what, ...rest] = process.argv.slice(2);
if (what === "step") {
  const [root, browser, script] = rest;
  try { process.exitCode = await step(root!, Number(browser), Number(script)); } catch (err) { console.error(`browser limit: ${(err as Error).message}`); process.exitCode = 70; }
} else {
  const root = process.env.BROWSER_LIMIT_FOLDER ?? join(homedir(), ".cache", "review-inbox", "browser-limit");
  const source = process.env.BROWSER_LIMIT_SOURCE ?? join(homedir(), "Library", "Caches", "ms-playwright");
  const say = (line: string) => console.error(`browser limit: ${line}`);
  const command = rest[0] === "--" ? rest.slice(1) : rest;
  try {
    if (what === "run" && command.length) {
      const { left } = setUp(root, source, import.meta.filename);
      if (left.length) say(`these browsers have no launcher, so a script cannot open them here: ${left.join(", ")}`);
      const name = nameOf(command.map((a) => basename(a)).join(" "), process.cwd());
      let queue: BrowserQueue | null = null;
      try { queue = new BrowserQueue(root); queue.addRun(processes(), name); } catch (err) { say(`the queue cannot be used, so browsers start WITHOUT the limit: ${(err as Error).message}`); }
      const quiet = speak(root, process.pid, say);
      process.env.PLAYWRIGHT_BROWSERS_PATH = folder(root).browsers;
      try { process.exitCode = await runPlain(command); } finally { quiet(); try { queue?.endRun(); queue?.close(); } catch { /* a run that is gone counts no more */ } }
    } else if (what === "status") console.log(status(root));
    else if (what === "measure" && Number(rest[0]) > 0) console.log(await measure(root, source, Number(rest[0])));
    else if (what === "remove") console.log(takeAway(root));
    else { console.error("usage: node scripts/browser-limit.ts run -- <command…> | status | measure <seconds> | remove"); process.exitCode = 2; }
  } catch (err) { say((err as Error).message); process.exitCode = 1; }
}
