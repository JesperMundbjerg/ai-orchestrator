import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { createAgentClient, createAgentRequest, formatReply } from "../src/shared/agent-client.ts";
import { OFFICE_TOOLS, runTool } from "../src/shared/office-tools.ts";
import type { PendingReply, SessionInput, SubmitInput } from "../src/shared/types.ts";
import { listenMade } from "./helpers.ts";

// Founder answers on talk v2 (agent-talk DESIGN §3.3, §7 step 9): the founder's reply on an item is one typed turn,
// `kind=answer` with the item, revision and choice in its tag and the founder's own words after it, with no paragraph
// around them; `say` on the item's thread answers on the item, with `interim` and `settles` as `inbox reply` has them.

const emil: SessionInput = { harness: "claude", sessionId: "uuid-emil", cwd: "/repo/cosmology" };
const alma: SessionInput = { harness: "pi", sessionId: "/sessions/alma.jsonl", cwd: "/repo/lantern" };

/** An office whose herdr runs Emil's session in w3:p1, and records what the office types there. */
async function office(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "founder-answers-"));
  const db = openDatabase(":memory:");
  const live: LiveAgent[] = [{ paneId: "w3:p1", harness: "claude", sessionId: emil.sessionId!, cwd: emil.cwd!, status: "working", title: null, name: null }];
  const presence: PresenceSource = {
    available: () => true,
    forSession: (harness, sessionId) => {
      const a = live.find((x) => x.harness === harness && x.sessionId === sessionId);
      return a ? { source: "herdr", paneId: a.paneId, status: a.status, name: null, title: null, seenAt: "" } : null;
    },
    resolvePane: () => null,
  };
  const inbox = new Inbox(db, join(dir, "files"), presence);
  const typed: string[] = [];
  const none = async () => { throw new Error("not in this test"); };
  const source: AgentSource = {
    available: () => true, live: () => live, prompt: async (_pane, text) => void typed.push(text), notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  };
  const world = new World(db, source, () => inbox.state(), undefined, undefined, { replies: inbox });
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world })) as { server: Server; port: number };
  t.after(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const replies = async (session: SessionInput) => {
    const response = await fetch(`${baseUrl}/api/agent/replies`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session, mode: "pull" }) });
    return await response.json() as PendingReply[];
  };
  let call = 0;
  const say = async (session: SessionInput, args: Record<string, unknown>) => {
    const options = { baseUrl, session };
    const out = await runTool(OFFICE_TOOLS.find((x) => x.name === "say")!, args, { client: createAgentClient(options), request: createAgentRequest(options), session, callId: `toolu_${++call}` });
    return { ...JSON.parse(out.text) as { message?: string; thread?: string; item?: string; refused?: string }, isError: out.isError === true };
  };
  const onV2 = (session: SessionInput) => void world.messages.setTalk(world.resolve(session), 2);
  return { inbox, world, live, typed, replies, say, onV2 };
}

const submission = (session: SessionInput, item: Partial<SubmitInput["item"]>): SubmitInput => ({
  session, project: { name: "lantern", root: "/repo" }, task: { title: "Search" },
  item: { type: "decide", key: "search-panel", title: "Where should the search panel sit?", options: ["Overlay: keep the editor wide (this explanation is long enough for the founder to choose from the card alone)", "Docked: keep every control visible (this explanation is long enough for the founder to choose from the card alone)"], ...item },
});

const V1_TAIL = /authorizes only what it says|Submit a new item|inbox reply|\/bin\//;

test("a founder's answer reaches a session on talk v2 as one typed turn, the item's facts in its tag and the founder's words after it, and no paragraph", async (t) => {
  const o = await office(t);
  const decision = o.inbox.submit(submission(alma, {}));
  const cut = o.inbox.submit(submission(alma, { type: "milestone", key: "cut", title: "The cut is ready", fixed: "Fixed the search.", options: undefined }));
  o.inbox.submit(submission(emil, { key: "prior", title: "Which prior?", options: ["Flat: simple (this explanation is long enough for the founder to choose from the card alone)", "Informative: faster (this explanation is long enough for the founder to choose from the card alone)"] }));

  // Nobody in the office reads v2: replies are today's, untouched.
  o.inbox.answer(decision.itemId, { revision: 1, action: "choose", choice: "b", text: "Docked, and keep it narrow." });
  const [today] = await o.replies(alma);
  assert.equal(today!.turn, undefined);
  assert.match(formatReply(today!), /^\[Review inbox\] Reply to your decide request/);
  o.inbox.acknowledge(alma, today!.deliveryId);

  o.onV2(alma);
  o.inbox.answer(cut.itemId, { revision: 1, action: "accept" });
  o.inbox.answer(decision.itemId, { revision: 1, action: "discuss", text: "Could it slide in from the right?" });
  const collected = await o.replies(alma); // made in the same millisecond, they come in either order
  const accepted = collected.find((r) => r.itemId === cut.itemId), words = collected.find((r) => r.itemId === decision.itemId);
  assert.match(accepted!.thread!, /^t[0-9a-z]{8}$/, "an item has a thread of its own");
  assert.equal(accepted!.turn, `<office kind=answer thread=${accepted!.thread} from=founder authority=founder item=cut rev=1 choice=accept>`);
  assert.equal(words!.turn, `<office thread=${words!.thread} from=founder authority=founder item=search-panel rev=1>\nCould it slide in from the right?`,
    "the founder's words on an open item are a message on it, waiting on the agent");
  assert.notEqual(words!.thread, accepted!.thread);
  for (const r of [accepted!, words!]) assert.doesNotMatch(r.turn!, V1_TAIL);

  // A session on v1 in the same office still gets today's reply, and the office types today's text into its pane.
  const [emils] = await o.replies(emil);
  assert.equal(emils, undefined, "Emil's reply is typed, not pulled, once there is one");
  const prior = o.inbox.state().items.find((i) => i.key === "prior")!;
  o.inbox.answer(prior.id, { revision: 1, action: "choose", choice: "a" });
  o.live[0]!.status = "idle";
  await o.world.react();
  assert.match(o.typed.at(-1)!, /^\[Review inbox\] Reply to your decide request "Which prior\?"[^]*it authorizes only what it says/);

  // On v2 the office types the turn instead.
  o.onV2(emil);
  o.inbox.answer(prior.id, { revision: 1, action: "discuss", text: "Flat it is; say why in the paper." });
  await o.world.react();
  assert.match(o.typed.at(-1)!, /^<office thread=t[0-9a-z]{8} from=founder authority=founder item=prior rev=1>\nFlat it is; say why in the paper\.$/);
});

test("say on a founder item's thread answers on the item: interim is progress, settles retires a decision's options and is refused for a milestone", async (t) => {
  const o = await office(t);
  const decision = o.inbox.submit(submission(alma, {}));
  const cut = o.inbox.submit(submission(alma, { type: "milestone", key: "cut", title: "The cut is ready", fixed: "Fixed the search.", options: undefined }));
  o.onV2(alma);
  o.inbox.answer(decision.itemId, { revision: 1, action: "discuss", text: "Neither: put it in the toolbar." });
  o.inbox.answer(cut.itemId, { revision: 1, action: "discuss", text: "Looks right to me." });
  const collected = await o.replies(alma);
  const asked = collected.find((r) => r.itemId === decision.itemId), looks = collected.find((r) => r.itemId === cut.itemId);
  for (const r of [asked!, looks!]) o.inbox.acknowledge(alma, r.deliveryId);

  const progress = await o.say(alma, { thread: asked!.thread, text: "Checking the toolbar's room.", interim: true });
  assert.deepEqual(progress, { message: o.inbox.detail(decision.itemId).messages.at(-1)!.id, thread: asked!.thread, item: "progress", isError: false });
  const refused = await o.say(alma, { thread: looks!.thread, text: "Settled.", settles: true });
  assert.equal(refused.isError, true);
  assert.match(refused.refused!, /founder's own Accept/, "a milestone's Accept is the founder's to give");
  assert.equal(o.inbox.item(cut.itemId).state, "needs_attention");

  assert.equal((await o.say(alma, { thread: asked!.thread, text: "Toolbar it is.", settles: true })).item, "settled");
  const detail = o.inbox.detail(decision.itemId);
  assert.equal(detail.item.state, "delivered", "answered, by the founder's words");
  assert.deepEqual(detail.messages.map((m) => m.text).slice(-2), ["Checking the toolbar's room.", "Toolbar it is."]);

  const elsewhere = await o.say(alma, { to: "founder", text: "A new question.", interim: true });
  assert.match(elsewhere.refused!, /answer on a founder item/, "interim and settles belong on an item's thread");
});
