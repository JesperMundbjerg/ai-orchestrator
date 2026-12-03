// Starts the inbox service: the office built in its data directory (office.ts), then the HTTP surface on loopback.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dataDir } from "./db.ts";
import { createInboxServer } from "./http.ts";
import { createOffice } from "./office.ts";
import { startupConfig } from "./startup-config.ts";

export const DEFAULT_PORT = 4870;

const port = Number(process.env.INBOX_PORT ?? DEFAULT_PORT);
const office = createOffice({ dir: dataDir(), startup: startupConfig(), stallWatch: process.env.INBOX_STALL_WATCH !== "0" });
const dist = fileURLToPath(new URL("../../dist", import.meta.url));
office.start();
createInboxServer(office.inbox, office.herdr, { ...office, port, staticDir: existsSync(dist) ? dist : null }).listen(port, "127.0.0.1", () => {
  office.autoApprove.sweep();
  console.log(`Review inbox on http://localhost:${port}  (data: ${office.dir})`);
});
