// `npm run land`: lands exact commits on review-inbox, pushes them and puts them live, one landing at a time on this
// repository. lib/land/command.ts has what can be typed, lib/land/run.ts the steps. This file only says what this
// machine's repository, office and checks are.

import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { WorldAgent, WorldTeam } from "../src/shared/types.ts";
import { land } from "./lib/land/command.ts";
import { gitIn } from "./lib/land/git.ts";
import type { LandConfig } from "./lib/land/run.ts";
import { startOf } from "./lib/land/store.ts";
import { answers, listener } from "./restart-office.ts";

const here = gitIn(process.cwd())(["rev-parse", "--show-toplevel"]).out;
const common = gitIn(here)(["rev-parse", "--path-format=absolute", "--git-common-dir"]).out;
const main = dirname(common);
// As restart-office reads them.
const port = Number(process.env.INBOX_PORT ?? 4870);
const data = process.env.INBOX_DATA_DIR ?? join(homedir(), ".review-inbox");
const MINUTE = 60_000;

const config: LandConfig = {
  main, here, state: join(common, "land"),
  branch: "review-inbox", remote: "origin", remoteBranch: "main",
  self: [process.execPath, fileURLToPath(import.meta.url)],
  typecheck: ["npm", "run", "-s", "typecheck"], build: ["npm", "run", "-s", "build"], test: ["npm", "test"],
  testAlone: (file) => [process.execPath, "--test", file],
  restart: [process.execPath, join(main, "scripts/restart-office.ts"), "--build"],
  database: join(data, "inbox.sqlite"),
  office: () => { const pid = listener(port); return pid === null ? null : { pid, start: startOf(pid) }; },
  answers: () => answers(port),
  leads: async () => {
    const world = await (await fetch(`http://127.0.0.1:${port}/api/world`, { signal: AbortSignal.timeout(15_000) })).json() as { teams: WorldTeam[]; agents: WorldAgent[] };
    return world.teams.filter((t) => t.status === "working" && t.path !== here)
      .flatMap((t) => world.agents.filter((a) => a.teamId === t.id && a.role === "lead" && a.status !== "offline").map((a) => a.name));
  },
  // From the session that typed the command, as its environment names it.
  warn: async (name, text) => { await promisify(execFile)(join(main, "bin/inbox"), ["say", name, text], { cwd: here, timeout: 30_000 }); },
  times: { quiet: 3 * MINUTE, look: 30_000, quietLimit: 30 * MINUTE, warn: 45_000, down: 10_000, lockPoll: 2000, lockSay: 5 * MINUTE, lockLimit: 60 * MINUTE },
};

process.exitCode = await land(config, process.argv.slice(2));
