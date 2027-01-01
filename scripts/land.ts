// `npm run land`: lands exact commits on review-inbox, pushes them to dev (never main: that is a release's) and puts them live, one landing at a time on this
// repository. lib/land/command.ts has what can be typed, lib/land/run.ts the steps. This file only says what this
// machine's repository, office and checks are.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { land } from "./lib/land/command.ts";
import { gitIn } from "./lib/land/git.ts";
import type { LandConfig } from "./lib/land/run.ts";
import { startOf } from "./lib/land/store.ts";
import { asTheOffice, dataDir } from "../src/server/datadir.ts";
import { answers, listener } from "./restart-office.ts";

const here = gitIn(process.cwd())(["rev-parse", "--show-toplevel"]).out;
const common = gitIn(here)(["rev-parse", "--path-format=absolute", "--git-common-dir"]).out;
const main = dirname(common);
// As restart-office reads them.
const port = Number(process.env.INBOX_PORT ?? 4870);
asTheOffice();
const data = dataDir();
const MINUTE = 60_000;

const config: LandConfig = {
  main, here, state: join(common, "land"),
  branch: "review-inbox", remote: "origin", remoteBranch: "dev", startBranch: "main",
  self: [process.execPath, fileURLToPath(import.meta.url)],
  typecheck: ["npm", "run", "-s", "typecheck"], build: ["npm", "run", "-s", "build"], test: ["npm", "test"],
  testAlone: (file) => [process.execPath, "--test", file],
  restart: [process.execPath, join(main, "scripts/restart-office.ts"), "--build"],
  awake: ["/usr/bin/caffeinate", "-s", "-w"],
  database: join(data, "inbox.sqlite"),
  office: () => { const pid = listener(port); return pid === null ? null : { pid, start: startOf(pid) }; },
  answers: () => answers(port),
  times: { quiet: 3 * MINUTE, look: 30_000, quietLimit: 30 * MINUTE, down: 10_000, lockPoll: 2000, lockSay: 5 * MINUTE, lockLimit: 60 * MINUTE },
};

process.exitCode = await land(config, process.argv.slice(2));
