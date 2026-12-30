// Scratch-only: an office as src/server/main.ts starts it, and one SDK session in it against the fake claude CLI, for the
// browser check of the conversation view and the permission card (sdk-ui.browser.mjs). No start path chooses the SDK
// backend yet (that is the crew tree's), so this opens one itself. It runs only as a scratch office's child
// (scratch-office.ts) and refuses a real HOME, data directory or port; it finds `claude` where the office looks first: the scratch HOME's ~/.local/bin, where the
// browser check puts the fake. On SIGTERM it closes the session (its keeper exits with it) before it goes.

import { existsSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { dataDir } from "../src/server/datadir.ts";
import { createInboxServer } from "../src/server/http.ts";
import { createOffice } from "../src/server/office.ts";
import { findClaude } from "../src/server/sdk/claude-env.ts";
import { startupConfig } from "../src/server/startup-config.ts";

// spawnScratchOffice checked the environment before it started this; inside, HOME is already the scratch one, so the
// account's own home is what it must not be.
const port = Number(process.env.INBOX_PORT);
const real = realpathSync(userInfo().homedir);
if (!Number.isInteger(port) || port === 4870) throw new Error("a scratch port, never 4870");
if (!process.env.HOME || realpathSync(process.env.HOME) === real) throw new Error("an isolated HOME");
if (!process.env.INBOX_DATA_DIR || realpathSync(join(process.env.INBOX_DATA_DIR, "..")).startsWith(join(real, ".review-inbox"))) throw new Error("a scratch data directory");
if (process.env.HERDR_BIN_PATH !== "/usr/bin/false" || process.env.INBOX_PRESENCE_DISCOVERY !== "0") throw new Error("no herdr, no integrations");
const cwd = process.env.SDK_UI_CWD;
if (!cwd || !existsSync(cwd)) throw new Error("SDK_UI_CWD must name the scratch project folder");
const fake = join(process.env.HOME!, ".local", "bin", "claude");
if (findClaude(process.env) !== fake) throw new Error(`the office would not find the fake claude first (${findClaude(process.env)})`);

const office = createOffice({ dir: dataDir(), startup: startupConfig(), stallWatch: false });
const dist = join(import.meta.dirname, "..", "dist");
office.start();
const server = createInboxServer(office.inbox, office.herdr, { ...office, port, staticDir: existsSync(dist) ? dist : null });
await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

const handle = office.sdk.open(cwd);
await office.sdk.startAgent(handle, "Ada", "claude", ["--model", "claude-haiku-5-5"]);
console.log(`sdk-ui: office on ${port}, session ${handle}`);

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await office.sdk.closePane(handle).catch((err: Error) => console.error(`sdk-ui: close: ${err.message}`));
  office.stop();
  server.close();
  process.exit(0);
};
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
