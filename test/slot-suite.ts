// A tiny stand-in for `npm test` in test/test-slot.test.ts: `node slot-suite.ts QUEUE FOLDER COMMAND...` runs the command
// in the one-suite queue kept in QUEUE, a temporary folder. The real command has no such choice.
import { runInSlot } from "../scripts/lib/test-slot.ts";

const [queue, folder, ...command] = process.argv.slice(2);
process.exitCode = await runInSlot({ queue: queue!, folder: folder!, command, pollMs: 50, remindMs: 300 });
