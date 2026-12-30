// Starts the inbox service (an office its LaunchAgent started takes office.env and PATH first), then HTTP on loopback.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { asTheOffice, dataDir } from "./datadir.ts";
import { createInboxServer } from "./http.ts";
import { fromLaunchAgent } from "./launchagent.ts";
import { createOffice } from "./office.ts";
import { startupConfig } from "./startup-config.ts";

export const DEFAULT_PORT = 4870;
asTheOffice(); const startedByAgent = await fromLaunchAgent(process.env, dataDir()), port = Number(process.env.INBOX_PORT ?? DEFAULT_PORT);
const office = createOffice({ dir: dataDir(), startup: startupConfig(), stallWatch: process.env.INBOX_STALL_WATCH !== "0", launchAgent: { port, startedByAgent }, miniWindow: { port, offscreen: process.env.INBOX_MINI_WINDOW === "offscreen" } });
const dist = fileURLToPath(new URL("../../dist", import.meta.url));
office.start();
createInboxServer(office.inbox, office.herdr, { ...office, port, staticDir: existsSync(dist) ? dist : null }).listen(port, "127.0.0.1", () => {
  office.autoApprove.sweep();
  console.log(`Review inbox on http://localhost:${port}  (data: ${office.dir})`);
});
