// `npm test`: the full suite, `node --test` with its own output and exit code, one at a time on this machine
// (lib/test-slot.ts). It waits its turn behind the suites of every other checkout, saying who runs. GitHub's machines are
// one job's own, so there it runs at once with node's own worker count. There is no way around the queue here on purpose.

import { availableParallelism, userInfo } from "node:os";
import { join } from "node:path";
import { runInSlot, runPlain } from "./lib/test-slot.ts";

/**
 * Test files at once, never more than node's own choice. Measured on 10 cores with other work beside it, a third of the
 * files, median of three: 3 took 276 s, 5 169 s, 7 113 s, 9 103 s. Nine is within a tenth of seven, so the lower.
 */
const WORKERS = Math.max(1, Math.min(7, availableParallelism() - 1));

const files = ["test/**/*.test.ts", ...process.argv.slice(2)];
process.exitCode = process.env.GITHUB_ACTIONS === "true"
  ? await runPlain([process.execPath, "--test", ...files])
  : await runInSlot({
    // The account's real home, not HOME: every checkout and every test's temporary home must meet in the same queue.
    queue: join(userInfo().homedir, ".cache", "review-inbox", "test-slot"),
    folder: process.cwd(),
    command: [process.execPath, "--test", `--test-concurrency=${WORKERS}`, ...files],
  });
