// A card back for its reply is drawn shut in a list: its thread is what marks a reply read once it is on screen
// (ItemThread), so the list draws none. Opened, it draws the thread. The cards are the real components, rendered.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import { answerHeading } from "../src/ui/world/chat.ts";
import { waitingOnFounder } from "../src/ui/mini/model.ts";
import type { ItemDetail } from "../src/shared/types.ts";
import { tempOffice } from "./helpers.ts";

let vite: ViteDevServer;
let ItemDetailView: FunctionComponent<{ detail: ItemDetail; onNext: null; listed?: boolean }>;
before(async () => {
  vite = await createServer({ configFile: false, appType: "custom", logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  ({ ItemDetailView } = await vite.ssrLoadModule("/src/ui/components/ItemDetail.tsx") as { ItemDetailView: typeof ItemDetailView });
});
after(() => vite.close());

const alma = { harness: "pi" as const, sessionId: "/sessions/alma.jsonl", cwd: "/repo/lantern" };
const long = "(this explanation is long enough for the founder to choose from the card alone)";

for (const closed of [false, true]) {
  test(`a listed card back for its reply draws both sides and no thread${closed ? ", also once the agent has closed it" : ""}`, (t) => {
    const clock = { t: Date.parse("2026-12-01T10:00:00Z") };
    const { inbox } = tempOffice(t, { now: () => new Date(clock.t += 1000) });
    const { itemId } = inbox.submit({ session: alma, project: { name: "lantern", root: "/repo" }, task: { title: "Search" },
      item: { type: "decide", key: "search", title: "Where should search sit?", options: [`Overlay: wide ${long}`, `Docked: visible ${long}`] } });
    inbox.answer(itemId, { revision: 1, action: "choose", choice: "b", text: "Does it fit a phone?" });
    inbox.replyOnItem(alma, { item: "search", text: "It folds under the title." });
    if (closed) inbox.closeItem(alma, itemId, "resolved");
    const detail = inbox.detail(itemId);

    const draw = (listed: boolean) => renderToStaticMarkup(createElement(ItemDetailView, { detail, onNext: null, listed }));
    const shut = draw(true);
    for (const words of ["Reply to read", "Nothing new to decide", "You chose Docked", "Does it fit a phone?", "It folds under the title."]) assert.ok(shut.includes(words), words);
    assert.ok(!shut.includes("item-thread"), "the thread, which marks the reply read, is not drawn");
    const open = draw(false);
    assert.ok(open.includes("item-thread"));
    assert.ok(open.includes("Reply to read"));
    assert.equal(inbox.detail(itemId).messages[0]!.seenAt, null, "drawing it changed nothing");

    const [entry] = waitingOnFounder(inbox.state(), [], [])!.entries;
    assert.deepEqual([entry!.label, entry!.since], ["Reply", detail.messages[0]!.createdAt]);
  });
}

test("the office says a reply was made, not that someone is asking", () => {
  const base = { inLine: true, item: null, owner: null, position: 1, of: 1 };
  assert.equal(answerHeading({ ...base, asker: "Alma", reply: true }).title, "Alma replied");
  assert.equal(answerHeading({ ...base, asker: null, reply: true }).title, "A reply to read");
});
