// A tiny stand-in for `npm run land` in test/land.test.ts: `node land-stand-in.ts SCRATCH ...what is typed`. The command
// itself, on a scratch repository, with stand-ins for its checks, its office and its restart. The real one has no such choice.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { land } from "../scripts/lib/land/command.ts";

// A landing's worker outlives the command on purpose, and a test process that is killed cleans nothing up: without this the
// worker waited for its scratch folder's hold file for ever (one was found after 14 hours). The tools do the same (TOOL).
const test = Number(process.env.LAND_TEST_PID);
setInterval(() => { try { process.kill(test, 0); } catch { process.exit(1); } }, 500).unref();

const [scratch, ...typed] = process.argv.slice(2) as [string, ...string[]];
const at = (name: string) => join(scratch, name);
const tool = (name: string) => [process.execPath, at(`${name}.mjs`)];
const times = existsSync(at("times.json")) ? JSON.parse(readFileSync(at("times.json"), "utf8")) as object : {};

process.exitCode = await land({
  main: at("main"), here: process.cwd(), state: at("main/.git/land"),
  branch: "review-inbox", remote: "origin", remoteBranch: "main",
  self: [process.execPath, fileURLToPath(import.meta.url), scratch],
  typecheck: tool("typecheck"), build: tool("build"), test: tool("test"), testAlone: (file) => [...tool("alone"), file],
  restart: tool("restart"),
  database: at("inbox.sqlite"),
  office: () => existsSync(at("office.json")) ? JSON.parse(readFileSync(at("office.json"), "utf8")) as { pid: number; start: number } : null,
  answers: async () => !existsSync(at("silent")),
  leads: async () => ["Ann", "Bo"],
  warn: async (name, text) => { appendFileSync(at("calls"), `warn ${name}: ${text}\n`); },
  times: { quiet: 60_000, look: 100, quietLimit: 1500, warn: 1100, down: 1100, lockPoll: 50, lockSay: 300, lockLimit: 120_000, ...times },
}, typed);
