// Held groups have no team until they are sent: send takes the team to move everything still held to, in one
// transaction with the send; a sent group never moves.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createInboxServer } from "../src/server/http.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { type PageComment, type PageCommentEvent } from "../src/shared/pagecomments.ts";
import type { Message, WorldState } from "../src/shared/types.ts";
import { listenMade, tempOffice, waitFor } from "./helpers.ts";

/** An office of three teams, each with a lead; `told` is every message a team was given. */
async function office(t: TestContext) {
  const { dir, db, inbox } = tempOffice(t);
  const teams = [["t1", "Mission Control"], ["t2", "Electricity"], ["t3", "Health"]].map(([id, name]) => ({ id: id!, name: name!, path: null, worktrees: [] }));
  const state = { teams, agents: teams.map((x) => ({ id: `lead-${x.id}`, teamId: x.id, role: "lead", cwd: null, name: `Lead of ${x.name}`, status: "idle" })) } as unknown as WorldState;
  const told: Array<{ team: string; text: string; images: string[] }> = [];
  let clock = Date.parse("2026-12-30T10:00:00Z");
  const comments = new PageComments(db, {
    state: () => state,
    instruct: (team, input) => { told.push({ team, text: input.text ?? "", images: input.images ?? [] }); return { id: `m${told.length}` } as Message; },
    message: (id) => ({ id, deliveries: [{ state: "delivered", agentId: "lead-t1" }] }) as unknown as Message,
  }, join(dir, "page-comments.json"), () => new Date(clock += 1000), { landingPollMs: 0 });
  const { server } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, pageComments: comments }));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as { groupId: string; comments: PageComment[]; error?: string; code?: string } & PageComment };
  };
  const add = (team: string, body: Record<string, unknown>) => post(`/api/page-comments/teams/${team}/comments`, body);
  const hold = async (team: string, text: string, more: Record<string, unknown> = {}) => (await add(team, { text, hold: true, ...more })).body;
  const sendGroup = (group: string, body: unknown = {}) => post(`/api/page-comments/groups/${group}/send`, body);
  const rows = (...ids: string[]) => ids.map((id) => { const c = comments.get(id); return [c.teamId, c.status, c.groupId]; });
  const members = (group: string) => db.prepare("SELECT COUNT(*) AS n FROM page_comments WHERE group_id = ?").get(group)!.n;
  return { db, comments, base, told, post, add, hold, sendGroup, rows, members };
}

/** The events a stream has heard so far. */
function listen(t: TestContext, url: string): PageCommentEvent[] {
  const controller = new AbortController();
  const events: PageCommentEvent[] = [];
  const done = (async () => {
    const res = await fetch(url, { signal: controller.signal });
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let at = buffer.indexOf("\n\n"); at >= 0; at = buffer.indexOf("\n\n")) {
        const data = buffer.slice(0, at).split("\n").find((l) => l.startsWith("data: "));
        if (data) events.push(JSON.parse(data.slice(6)) as PageCommentEvent);
        buffer = buffer.slice(at + 2);
      }
    }
  })().catch(() => {});
  t.after(async () => { controller.abort(); await done; });
  return events;
}

test("sending a held group with a team moves what is still held there and gives that lead one message", async (t) => {
  const { comments, told, hold, sendGroup, rows, post } = await office(t);
  const first = await hold("t1", "Drop the word called");
  const second = await hold("t1", "Drop this beat", { groupId: first.groupId });
  const gone = await hold("t1", "Never mind", { groupId: first.groupId });
  await post(`/api/page-comments/${gone.id}/withdraw`, {});

  const sent = await sendGroup(first.groupId!, { teamId: "t2" });
  assert.equal(sent.status, 200);
  assert.deepEqual(Object.keys(sent.body).sort(), ["comments", "groupId"]);
  assert.equal(sent.body.groupId, first.groupId);
  assert.deepEqual(sent.body.comments.map((c) => [c.id, c.teamId, c.teamName, c.status]), [
    [first.id, "t2", "Electricity", "queued"], [second.id, "t2", "Electricity", "queued"], [gone.id, "t1", "Mission Control", "withdrawn"],
  ]);
  assert.deepEqual(told.map((m) => m.team), ["t2"]);
  assert.match(told[0]!.text, /\[Page comments: 2 in group[^]*Drop the word called[^]*Drop this beat/);
  assert.deepEqual(comments.list({ team: "t1" }).comments.map((c) => c.id), [gone.id], "the lists follow the move");
  assert.equal(comments.list({ team: "t2" }).comments.length, 2);
  assert.deepEqual(rows(first.id), [["t2", "queued", first.groupId]]);
});

test("a held group stays held and unmoved when the team is unknown, or when one of its moves fails", async (t) => {
  const { db, told, hold, sendGroup, rows, base } = await office(t);
  const first = await hold("t1", "One");
  const second = await hold("t1", "Two", { groupId: first.groupId });

  const unknown = await sendGroup(first.groupId!, { teamId: "nope" });
  assert.equal(unknown.status, 404);
  assert.match(unknown.body.error!, /no team nope/);
  assert.equal((await sendGroup(first.groupId!, { teamId: "" })).status, 400);

  const events = listen(t, `${base}/api/page-comments/events`);
  await waitFor(() => events.length === 2);
  db.exec(`CREATE TRIGGER refuse_second BEFORE UPDATE ON page_comments WHEN OLD.id = '${second.id}' BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`);
  assert.ok((await sendGroup(first.groupId!, { teamId: "t2" })).status >= 400);
  assert.deepEqual(rows(first.id, second.id), [["t1", "held", first.groupId], ["t1", "held", first.groupId]], "all or nothing");
  assert.equal(told.length, 0);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(events.length, 2, "nothing was announced");
});

test("a sent group never moves: the same team again answers the same, another is refused", async (t) => {
  const { told, hold, sendGroup, rows } = await office(t);
  const first = await hold("t1", "One");
  assert.equal((await sendGroup(first.groupId!, { teamId: "t2" })).status, 200);

  const retry = await sendGroup(first.groupId!, { teamId: "t2" });
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.body.comments.map((c) => [c.id, c.teamId]), [[first.id, "t2"]]);
  assert.equal((await sendGroup(first.groupId!)).status, 200);

  const other = await sendGroup(first.groupId!, { teamId: "t3" });
  assert.equal(other.status, 409);
  assert.equal(other.body.code, "group_sent");
  assert.match(other.body.error!, /already sent to Electricity/);
  assert.equal(rows(first.id)[0]![0], "t2");
  assert.equal(told.length, 1, "given once");
});

test("a comment held under another team joins the group, and a retry naming yet another adds nothing", async (t) => {
  const { told, add, hold, members, sendGroup } = await office(t);
  const first = await hold("t1", "One");
  const body = { text: "Two", hold: true, groupId: first.groupId, clientId: "c-2" };
  const second = await add("t3", body);
  assert.equal(second.status, 200);
  assert.deepEqual([second.body.groupId, second.body.status, second.body.teamId], [first.groupId, "held", "t1"]);
  assert.equal((await add("t2", body)).body.id, second.body.id);
  assert.equal(members(first.groupId!), 2);
  assert.equal(told.length, 0);

  // The first of a group too: it has no team to differ by.
  const opening = { text: "New group", hold: true, clientId: "c-3" };
  const opened = await add("t1", opening);
  assert.equal((await add("t2", opening)).body.id, opened.body.id);
  assert.equal((await sendGroup(first.groupId!, { teamId: "t3" })).body.comments.length, 2);
});

test("sending a comment into a held group takes the whole group to the team picked then, safely retried", async (t) => {
  const { told, add, hold, members, rows, post } = await office(t);
  const first = await hold("t1", "One");
  const withdrawn = await hold("t1", "Never mind", { groupId: first.groupId });
  await post(`/api/page-comments/${withdrawn.id}/withdraw`, {});
  const body = { text: "Two", groupId: first.groupId, clientId: "send-1" };

  const unknown = await add("nope", body);
  assert.equal(unknown.status, 404);
  assert.deepEqual(rows(first.id), [["t1", "held", first.groupId]]);

  const sent = await add("t2", body);
  assert.equal(sent.status, 200);
  assert.deepEqual(rows(first.id, sent.body.id), [["t2", "queued", first.groupId], ["t2", "queued", first.groupId]]);
  assert.equal(rows(withdrawn.id)[0]![0], "t1", "a withdrawn comment stays where it was");
  assert.deepEqual(told.map((m) => m.team), ["t2"]);
  assert.match(told[0]!.text, /2 in group[^]*One[^]*Two/);

  // The answer was lost: the same again, and again with another team picked, is the same comment.
  for (const team of ["t2", "t3"]) {
    const again = await add(team, body);
    assert.deepEqual([again.status, again.body.id, again.body.teamId], [200, sent.body.id, "t2"]);
  }
  assert.equal(members(first.groupId!), 3);
  assert.equal(told.length, 1, "given once");
  assert.equal((await add("t2", { ...body, clientId: "send-2" })).status, 409, "a sent group takes no more");
});

test("a comment in no group still belongs to the team it was sent to: the client id is not reused for another", async (t) => {
  const { add, told } = await office(t);
  assert.equal((await add("t1", { text: "Alone", clientId: "a-1" })).status, 200);
  const other = await add("t2", { text: "Alone", clientId: "a-1" });
  assert.deepEqual([other.status, other.body.code], [409, "replay_conflict"]);
  assert.equal(told.length, 1);
});

test("a stream of one team hears a held comment leave it", async (t) => {
  const { hold, sendGroup, base } = await office(t);
  const first = await hold("t1", "One");
  const from = listen(t, `${base}/api/page-comments/events?team=t1`);
  const to = listen(t, `${base}/api/page-comments/events?team=t2`);
  const unrelated = listen(t, `${base}/api/page-comments/events?team=t3`);
  await waitFor(() => from.length === 1);
  await new Promise((r) => setTimeout(r, 50));
  await sendGroup(first.groupId!, { teamId: "t2" });
  await waitFor(() => from.length > 1 && to.length > 0);
  for (const heard of [from.at(-1)!, to.at(-1)!]) assert.deepEqual([heard.id, heard.teamId, heard.teamName], [first.id, "t2", "Electricity"]);
  assert.equal(unrelated.length, 0);
});
