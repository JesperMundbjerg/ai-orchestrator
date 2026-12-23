// Scratch-only office for the crafts' browser check (test/crafts.browser.mjs): the real HTTP service and UI over a
// made-up world, nothing read from herdr, sessions or accounts. Run only through scripts/lib/scratch-office.ts.
// Two teams: "studio" has a lead and no crew, so its eight places are free and nobody stands before a station;
// "makers" has a lead and eight crew, all at work. CRAFTS_TEAMS adds that many more busy teams, for measuring.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { createInboxServer } from "../src/server/http.ts";
import { craftsWorld } from "./crafts-world.fixture.ts";

const port = Number(process.env.INBOX_PORT);
const home = process.env.HOME!;
const state = { ...craftsWorld(Number(process.env.CRAFTS_TEAMS ?? 0), Number(process.env.CRAFTS_CREW ?? 9)), messages: [], withFounder: [], work: [], repositories: [], herdr: "unavailable" };
const world = { state: () => state, snapshot: () => state, reconcile: () => {}, invalidate: () => {}, react: async () => {}, onChange: (_reason: string) => {} };
mkdirSync(process.env.INBOX_DATA_DIR!, { recursive: true });
const db = openDatabase(join(process.env.INBOX_DATA_DIR!, "inbox.sqlite"));
const inbox = new Inbox(db, join(home, "files"), { available: () => false, forSession: () => null, resolvePane: () => null });
createInboxServer(inbox, null, { port, staticDir: resolve(process.env.CRAFTS_DIST ?? "dist"), world } as never).listen(port, "127.0.0.1");
