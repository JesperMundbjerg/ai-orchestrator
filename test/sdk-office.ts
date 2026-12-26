// An office in a process of its own, for the reattach tests: it starts a session in the keeper whose record it is given,
// delivers one message, says "ready <uuid>" once claude has taken it in, and exits the way a restarted office does
// (process.exit, which runs every exit handler, the Agent SDK's included). Not a test file: sdk-reattach.test.ts runs it.
//   node test/sdk-office.ts '<json: { record, where, text }>'

import { WAIT_MS } from "./patient.ts";
import type { KeeperRecord } from "../src/keeper/protocol.ts";
import { hold, say, type Where } from "./sdk-hold.ts";

const { record, where, text } = JSON.parse(process.argv[2] ?? "{}") as { record: KeeperRecord; where: Where; text: string };
const office = await hold(where, record, "start");
const message = say(text);
if (!office.driver.deliver(message)) throw new Error("the delivery was not written");
const deadline = Date.now() + WAIT_MS;
while (!office.receipts().includes(message.uuid)) {
  if (Date.now() > deadline) throw new Error("no receipt");
  await new Promise((resolve) => setTimeout(resolve, 10));
}
process.stdout.write(`ready ${message.uuid}\n`);
process.exit(0);
