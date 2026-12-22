// The check of the page a comment is on (GET /api/page-comments/:id/page-check), which the comments queue asks for before
// it shows the page in a frame: it fetches only the address kept on that comment, only on an origin the founder takes page
// comments from, and never follows a redirect that leaves them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { World } from "../src/server/world.ts";
import type { PageCheck } from "../src/shared/types.ts";
import { listenFree, listenMade, noPresence } from "./helpers.ts";

interface Site { origin: string; hits: string[] }

/** An office that takes comments from `site` only, `site` itself, and `other`, an app of somebody else's. Both keep what they were asked. */
async function withPages(fn: (o: { base: string; site: Site; other: Site; comments: PageComments; on: (url: string, openUrl?: string) => string; check: (id: string, query?: string) => Promise<{ status: number; body: PageCheck & { code?: string } }> }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "inbox-comment-page-check-"));
  const inbox = new Inbox(openDatabase(":memory:"), join(dir, "files"), noPresence);
  const db = openDatabase(":memory:");
  const none = async () => { throw new Error("not in this test"); };
  const world = new World(db, {
    available: () => true, live: () => [], prompt: async () => {}, notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  }, () => inbox.state(), undefined, undefined, { uploads: inbox.uploads });
  const comments = new PageComments(db, {
    state: () => world.state(), instruct: (id, input) => world.messages.instruct(id, input),
    message: (id) => world.messages.message(id), resolve: (session) => world.resolve({ ...session, cwd: session.cwd ?? undefined }),
  }, join(dir, "page-comments.json"));
  const team = await world.createTeam({ name: "Cosmology", standing: true });
  const { server: office } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world, pageComments: comments }));
  const base = `http://127.0.0.1:${(office.address() as AddressInfo).port}`;
  const servers = [office];
  const serve = async (answer: (site: Site) => RequestListener): Promise<Site> => {
    const site: Site = { origin: "", hits: [] };
    const server = createServer((req, res) => { site.hits.push(req.url!); answer(site)(req, res); });
    await listenFree(server);
    servers.push(server);
    site.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return site;
  };
  try {
    const other = await serve(() => (_req, res) => res.end("somebody else's"));
    const site = await serve((self) => (req, res) => {
      const to = (location: string) => { res.writeHead(307, { location }); res.end(); };
      switch (req.url) {
        case "/refuses": res.writeHead(200, { "content-security-policy": "frame-ancestors 'none'" }); return res.end("no frames");
        case "/broken": res.writeHead(503); return res.end();
        case "/moved": return to("/moved-again");
        case "/moved-again": return to(`${self.origin}/page`);
        case "/leaves": return to(`${other.origin}/secret`);
        case "/leaves-later": return to("/leaves");
        case "/round": return to("/round");
        default: return res.end("a page");
      }
    });
    comments.setOrigins({ origins: [site.origin] });
    await fn({
      base, site, other, comments,
      on: (url, openUrl) => comments.enqueue(team.id, { text: "Look here", page: { url }, ...(openUrl ? { openUrl } : {}) }).id,
      check: async (id, query = "") => {
        const res = await fetch(`${base}/api/page-comments/${id}/page-check${query}`);
        return { status: res.status, body: await res.json() as PageCheck & { code?: string } };
      },
    });
  } finally {
    for (const s of servers) { s.closeAllConnections(); s.close(); }
  }
}

test("a commented page is said to answer, to refuse the frame, or to be down", async () => {
  await withPages(async ({ site, on, check }) => {
    const said = async (path: string) => { const { reachable, status, framable, own } = (await check(on(`${site.origin}${path}`))).body; return { reachable, status, framable, own }; };
    assert.deepEqual(await said("/page#part"), { reachable: true, status: 200, framable: true, own: false });
    assert.deepEqual(await said("/refuses"), { reachable: true, status: 200, framable: false, own: false });
    assert.deepEqual(await said("/broken"), { reachable: false, status: 503, framable: true, own: false });
  });
});

test("only the address kept on the comment is fetched, where its fix shows first, whatever the request says", async () => {
  await withPages(async ({ base, site, other, on, check }) => {
    const id = on(`${site.origin}/written`, `${site.origin}/fixed`);
    const { status } = await check(id, `?url=${encodeURIComponent(`${other.origin}/asked-for`)}&openUrl=${encodeURIComponent(`${site.origin}/asked-for`)}`);
    assert.equal(status, 200);
    assert.deepEqual(site.hits, ["/fixed"]);
    assert.deepEqual(other.hits, []);
    assert.equal((await fetch(`${base}/api/page-comments/pc-0123456789/page-check`)).status, 404, "no such comment");
  });
});

test("an address on an origin the founder takes no comments from is never fetched", async () => {
  await withPages(async ({ site, other, comments, on, check }) => {
    const elsewhere = await check(on(`${other.origin}/page`));
    assert.deepEqual([elsewhere.status, elsewhere.body.code], [403, "origin_not_allowed"]);
    assert.deepEqual(other.hits, []);
    // The list as it is now decides, not as it was when the comment came in.
    const id = on(`${site.origin}/page`);
    comments.setOrigins({ origins: [other.origin] });
    assert.equal((await check(id)).status, 403);
    assert.deepEqual(site.hits, []);
  });
});

test("a redirect is followed from one allowed address to the next, and never to one that is not", async () => {
  await withPages(async ({ site, other, on, check }) => {
    const moved = (await check(on(`${site.origin}/moved`))).body;
    assert.deepEqual([moved.reachable, moved.status, moved.framable], [true, 200, true]);
    assert.deepEqual(site.hits.splice(0), ["/moved", "/moved-again", "/page"]);

    // It ends on the redirect: the page answers, and is not one to show in the frame.
    for (const path of ["/leaves", "/leaves-later"]) {
      const { reachable, status, framable } = (await check(on(`${site.origin}${path}`))).body;
      assert.deepEqual([reachable, status, framable], [true, 307, false], path);
    }
    assert.deepEqual(other.hits, [], "the address outside was never asked");

    site.hits.length = 0;
    assert.equal((await check(on(`${site.origin}/round`))).body.framable, false, "a redirect to itself ends");
    assert.ok(site.hits.length <= 6, `${site.hits.length} fetches`);
  });
});
