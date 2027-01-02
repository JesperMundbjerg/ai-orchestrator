// Scratch-only office for the furniture's browser check (test/furniture.browser.mjs): the real HTTP service and UI
// over the crafts' made-up teams, with made-up usage so the jars and feeders stand there too. Nothing is read from herdr,
// sessions or accounts. Run only through scripts/lib/scratch-office.ts.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { createInboxServer } from "../src/server/http.ts";
import { furnitureWorld } from "./furniture-world.fixture.ts";

const port = Number(process.env.INBOX_PORT);
const state = { ...furnitureWorld(), messages: [], withFounder: [], work: [], repositories: [], herdr: "unavailable" };
const world = { state: () => state, snapshot: () => state, reconcile: () => {}, invalidate: () => {}, react: async () => {}, onChange: (_reason: string) => {} };
mkdirSync(process.env.INBOX_DATA_DIR!, { recursive: true });
const db = openDatabase(join(process.env.INBOX_DATA_DIR!, "inbox.sqlite"));
const inbox = new Inbox(db, join(process.env.HOME!, "files"), { available: () => false, forSession: () => null, resolvePane: () => null });
createInboxServer(inbox, null, { port, staticDir: resolve(process.env.FURNITURE_DIST ?? "dist"), world } as never).listen(port, "127.0.0.1");
