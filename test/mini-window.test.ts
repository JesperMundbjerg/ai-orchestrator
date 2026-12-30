// The small always-on-top window (ui/mini/): it counts what the office counts, and what it says when nothing, one card,
// one comment or many wait, and when something new comes. In a real browser: test/mini-window.browser.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PageComment } from "../src/shared/pagecomments.ts";
import type { InboxState, PermissionItem } from "../src/shared/types.ts";
import { queueSections } from "../src/ui/components/queueOrder.ts";
import { lookedAt, miniView, NO_ARRIVALS, noteArrivals, waitingOnFounder, type Waiting } from "../src/ui/mini/model.ts";
import { waitingPermissions } from "../src/ui/permissions.ts";
import { needsYou } from "../src/ui/queue.ts";
import { miniHash } from "../src/ui/mini/target.ts";
import { takes } from "../src/ui/mini/unsent.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 9, minute)).toISOString();
const project = (id: string, pinned = false) => ({ id, name: `Project ${id}`, root: null, pinned });
const task = (id: string, projectId: string, extra: object = {}) =>
  ({ id, projectId, title: id, parked: false, binding: { harness: "claude", sessionId: id }, presence: null, agent: { name: `Agent ${id}`, status: "idle", doing: null }, ...extra });
const card = (id: string, minute: number, extra: object = {}) =>
  ({ id, taskId: "t1", type: "decide", state: "needs_attention", title: `Card ${id}`, blocking: false, backedAt: null, updatedAt: at(minute), ...extra });
const office = (items: object[], tasks: object[] = [task("t1", "p1"), task("t2", "p2")]) =>
  ({ projects: [project("p1"), project("p2", true)], tasks, items, herdr: "unavailable" }) as unknown as InboxState;
const comment = (id: string, minute: number, extra: object = {}) =>
  ({ id, teamId: "team", teamName: "Cosmology", text: `Comment ${id}`, state: "fixed", status: "fixed", by: "Ada", note: null, question: null, answer: null, verification: null,
    awaitsAck: null, history: [], createdAt: at(0), lastEntryAt: at(minute), lastEntryFrom: "team", page: {}, meta: null, images: [], ...extra }) as unknown as PageComment;
const ask = (id: string, minute: number, state = "waiting") =>
  ({ id, state, title: null, displayName: null, toolName: "Bash", subagent: null, agent: { id: "a", name: "Dylan" }, createdAt: at(minute) }) as unknown as PermissionItem;
const read = (state: InboxState, permissions: PermissionItem[] = [], comments: PageComment[] = []): Waiting => waitingOnFounder(state, permissions, comments)!;

test("it counts exactly what Needs you and the comments queue list, over every project", () => {
  const state = office([
    card("a", 5), card("b", 3, { taskId: "t2", type: "try" }), card("backed", 1, { backedAt: at(6) }),
    card("answered", 1, { state: "delivered" }), card("snoozed", 1, { state: "snoozed" }), card("orphan", 1, { taskId: "gone" }),
  ]);
  const permissions = [ask("p", 4), ask("done", 1, "answered")];
  const comments = [comment("x", 2), comment("team's", 1, { state: "working", status: "working" }), comment("draft", 1, { state: "draft", status: "draft", editable: true })];
  const waiting = read(state, permissions, comments);
  assert.equal(waiting.cards, needsYou(state, "all", null).length + waitingPermissions(permissions).length);
  assert.equal(waiting.cards, 4);
  assert.equal(waiting.comments, queueSections(comments).waiting.length);
  assert.equal(waiting.comments, 1);
  // The longest wait first, whatever kind it is; what the founder sent to the back is last.
  assert.deepEqual(waiting.entries.map((e) => e.key), ["comment:x", "item:b", "permission:p", "item:a", "item:backed"]);
});

test("it says nothing until both lists are read, rather than a part as the whole", () => {
  assert.equal(waitingOnFounder(null, [], []), null);
  assert.equal(waitingOnFounder(office([card("a", 1)]), [], null), null);
});

test("nothing waits: no count and no entry", () => {
  assert.deepEqual(miniView(read(office([])), []), { counts: { cards: null, comments: null }, first: null, fresh: null, freshCount: 0 });
});

test("one card: its count, title and who it is from", () => {
  const view = miniView(read(office([card("a", 1)])), []);
  assert.deepEqual(view.counts, { cards: "1 card", comments: null });
  assert.deepEqual([view.first?.label, view.first?.title, view.first?.from], ["Decide", "Card a", "Agent t1 · Project p1"]);
  // An agent the office does not know by name goes by its harness.
  const unnamed = miniView(read(office([card("a", 1)], [task("t1", "p1", { agent: null })])), []);
  assert.equal(unnamed.first?.from, "Claude Code · Project p1");
});

test("one comment: its count, words and who it is from, also when its team is gone", () => {
  const view = miniView(read(office([]), [], [comment("x", 1)]), []);
  assert.deepEqual(view.counts, { cards: null, comments: "1 page comment" });
  assert.deepEqual([view.first?.label, view.first?.title, view.first?.from], ["Comment", "Comment x", "Ada · Cosmology"]);
  assert.equal(miniView(read(office([]), [], [comment("x", 1, { teamName: "", by: null })]), []).first?.from, "No team");
});

test("many: both counts, and the one that has waited longest", () => {
  const view = miniView(read(office([card("a", 5), card("b", 3)]), [], [comment("x", 4), comment("y", 2)]), []);
  assert.deepEqual(view.counts, { cards: "2 cards", comments: "2 page comments" });
  assert.equal(view.first?.key, "comment:y");
  assert.equal(view.fresh, null);
});

test("a new arrival shows beside the longest wait until it is looked at", () => {
  const before = read(office([card("a", 1)]));
  let arrivals = noteArrivals(NO_ARRIVALS, null);
  assert.equal(arrivals, NO_ARRIVALS);
  arrivals = noteArrivals(arrivals, before);
  assert.deepEqual(arrivals.fresh, [], "what waited when the window opened is not new");

  const after = read(office([card("a", 1), card("b", 5)]), [], [comment("x", 6)]);
  arrivals = noteArrivals(arrivals, after);
  const view = miniView(after, arrivals.fresh);
  assert.deepEqual([view.first?.key, view.fresh?.key, view.freshCount], ["item:a", "comment:x", 2]);
  assert.equal(noteArrivals(arrivals, after), arrivals, "the same list again changes nothing");

  arrivals = lookedAt(arrivals);
  assert.equal(miniView(after, arrivals.fresh).fresh, null);
  assert.equal(noteArrivals(arrivals, after), arrivals, "looked at stays looked at");
});

test("the only one waiting, just come, is shown once; answered elsewhere it is gone; asked again it is new again", () => {
  const one = read(office([card("a", 1)]));
  const none = read(office([]));
  let arrivals = noteArrivals(noteArrivals(NO_ARRIVALS, none), one);
  const view = miniView(one, arrivals.fresh);
  assert.deepEqual([view.first, view.fresh?.key], [null, "item:a"]);
  arrivals = noteArrivals(arrivals, none);
  assert.deepEqual(arrivals.fresh, []);
  assert.deepEqual(noteArrivals(arrivals, one).fresh, ["item:a"]);
});

test("every click leads into the 3D office, and a page gives up nothing the founder is writing", () => {
  assert.equal(miniHash({ kind: "office", id: "" }), "#/world");
  assert.equal(miniHash({ kind: "item", id: "a b" }), "#/world?item=a%20b");
  const all = (kinds: string[]) => [...kinds].sort();
  assert.deepEqual(all(takes(false, false, false)), ["comment", "item", "office", "permission"]);
  assert.deepEqual(takes(false, true, false), [], "the inbox does not change under unsent words");
  assert.deepEqual(takes(false, false, true), [], "nor under unsent images");
  assert.deepEqual(all(takes(true, true, false)), ["comment", "item", "office"], "in the office a card opens over them; another panel would take their place");
  assert.deepEqual(takes(true, false, true), ["office"]);
});
