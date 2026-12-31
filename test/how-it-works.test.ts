// The founder's page about how the setup works (src/ui/public/how-it-works.html): Vite copies it as it is, and the office
// serves it at one fixed address. This repository is public, so the page may name no private path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { listenMade, noPresence } from "./helpers.ts";

const folder = resolve(import.meta.dirname, "../src/ui/public");
const page = readFileSync(join(folder, "how-it-works.html"), "utf8");

test("the office serves the page as HTML at /how-it-works.html", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "how-it-works-"));
  const db = openDatabase(join(dir, "inbox.sqlite"));
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: folder }));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const res = await fetch(`http://127.0.0.1:${port}/how-it-works.html`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
  assert.equal(await res.text(), page);
});

test("the page loads nothing from anywhere and runs nothing", () => {
  assert.doesNotMatch(page, /<(?:script|link|iframe|img|object|embed)\b|\bsrc\s*=|@import|url\(|https?:\/\//i);
});

test("the page names no private path, address or session", () => {
  assert.doesNotMatch(page, /\/Users\/|\/home\/|\.review-inbox|[\w.+-]+@[\w-]+\.[a-z]{2,}|[0-9a-f]{8}-[0-9a-f]{4}-/i);
});
