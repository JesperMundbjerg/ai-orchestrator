// Marker cards: the CLI is how an agent posts cards. `inbox comment reply|ask|fixed` read the card flags (--title, --image,
// --video, --caption, --option, --recommend) into one card, refuse misplaced ones before anything is uploaded, `inbox help
// cards` (and `inbox comment --help`) document them, and `inbox comment show` prints a card entry's type, title, media and
// options, and the founder's choice. A plan has no flag: it is the comment's kind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardFlagsFromArgs, COMMENT_HELP, threadLines } from "../src/cli/inbox.ts";
import { detailFor, HELP, topicNames } from "../src/cli/help.ts";
import type { ThreadEntry } from "../src/shared/pagecomments.ts";

const entry = (n: number, e: Partial<ThreadEntry>): ThreadEntry => ({
  n, kind: "reply", from: "team", by: "Ada", text: "", explain: null, images: [], commit: null, url: null, verdict: null, ref: null, card: null, at: `2026-12-01T10:0${n}:00.000Z`, ...e,
});

test("the CLI shows cards: a finding's media, a question's options with the recommended one, and the founder's choice", () => {
  const lines = threadLines([
    entry(1, { kind: "comment", from: "founder", by: null, text: "The orbit looks wrong." }),
    entry(2, { text: "The ellipse has the wrong focus.", card: { type: "finding", title: "Finding: the focus is off", recommend: null, choice: null, options: [],
      media: [{ id: "11111111-2222-3333-4444-555555555555.png", type: "image", caption: "Now" }, { id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.webm", type: "video", caption: null }] } }),
    entry(3, { kind: "question", text: "Where should the star go?", card: { type: "question", title: null, media: [], choice: null, recommend: "a",
      options: [{ id: "a", label: "Real eccentricity", consequence: "the true focus" }, { id: "b", label: "Gentler orbit", consequence: null }] } }),
    entry(4, { kind: "answer", from: "founder", by: null, text: "", card: { type: "choice", title: null, media: [], options: [], recommend: null, choice: { id: "a", label: "Real eccentricity", consequence: "the true focus" } } }),
  ]).join("\n");
  assert.match(lines, /2\. .* Ada replied \(finding card "Finding: the focus is off", image Now, video aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\.webm\): The ellipse/);
  assert.match(lines, /3\. .* Ada asked \(question card\): Where should the star go\?\n {7}a\) Real eccentricity \(recommended\): the true focus\n {7}b\) Gentler orbit/);
  assert.match(lines, /4\. .* founder answered \(chose a \(Real eccentricity\)\)/);
});

const ID = "pc-abc1234567";
const flags = (...args: string[]) => cardFlagsFromArgs(["comment", ...args]);

test("a finding: --title, then each --caption names the --image or --video just before it, in the order given", () => {
  assert.deepEqual(flags("reply", ID, "Found it", "--title", "Finding: the focus", "--image", "now.png", "--caption", "Now", "--video", "orbit.webm", "--image", "after.png", "--caption", "After", "--harness", "claude", "--session", "s"), {
    title: "Finding: the focus", options: [],
    media: [{ kind: "image", file: "now.png", caption: "Now" }, { kind: "video", file: "orbit.webm" }, { kind: "image", file: "after.png", caption: "After" }],
  });
  assert.deepEqual(flags("reply", ID, "The plan", "--title", "Plan: chapter 3"), { title: "Plan: chapter 3", options: [], media: [] });
  assert.equal(flags("reply", ID, "See this", "--image", "a.png"), null, "a plain reply keeps --image as a plain image");
  assert.equal(flags("reply", ID, "Just words"), null);
  assert.deepEqual(flags("reply", ID, "", "--video", "orbit.mp4")?.media, [{ kind: "video", file: "orbit.mp4" }], "a video alone makes a card");
});

test("a question: --option makes a card, --recommend goes with it; --image alone makes one on ask", () => {
  assert.deepEqual(flags("ask", ID, "Where?", "--option", "Focus: the true one", "--option", "Rounder: easier on phones", "--recommend", "Focus", "--title", "Where should the star go?"), {
    title: "Where should the star go?", media: [], options: ["Focus: the true one", "Rounder: easier on phones"], recommend: "Focus",
  });
  assert.deepEqual(flags("ask", ID, "Show, formula or game?", "--option", "Show", "--option", "Formula", "--option", "Game")?.options, ["Show", "Formula", "Game"]);
  assert.deepEqual(flags("ask", ID, "Is this the label?", "--image", "label.png"), { options: [], media: [{ kind: "image", file: "label.png" }] });
  assert.equal(flags("ask", ID, "Which orbit?"), null, "a plain question stays plain");
});

test("fixed, please check: --title and media make a check card; there is no --plan: a plan is the comment's kind", () => {
  assert.deepEqual(flags("fixed", ID, "--commit", "abc1234", "--note", "Moved", "--title", "Fixed: please check", "--image", "after.png", "--caption", "After"), {
    title: "Fixed: please check", options: [], media: [{ kind: "image", file: "after.png", caption: "After" }],
  });
  assert.equal(flags("fixed", ID, "--commit", "abc1234", "--note", "Moved"), null);
  assert.throws(() => flags("fixed", ID, "--commit", "abc1234", "--note", "Moved", "--plan"), /Unknown option '--plan'/);
  assert.throws(() => flags("reply", ID, "The plan", "--plan"), /Unknown option '--plan'/);
});

test("misplaced card flags are refused before anything is uploaded, naming the command that takes them", () => {
  assert.throws(() => flags("reply", ID, "x", "--option", "A", "--option", "B"), /options belong on a question: inbox comment ask/);
  assert.throws(() => flags("fixed", ID, "--commit", "abc", "--note", "n", "--option", "A", "--option", "B"), /options belong on a question/);
  assert.throws(() => flags("ask", ID, "Q?", "--recommend", "A"), /--recommend names one of the --option given to ask/);
  assert.throws(() => flags("reply", ID, "x", "--recommend", "A"), /--recommend names one of the --option/);
  assert.throws(() => flags("ask", ID, "Q?", "--option", "Only"), /one option is not a choice/);
  assert.throws(() => flags("ask", ID, "Q?", ...["1", "2", "3", "4", "5", "6", "7"].flatMap((o) => ["--option", o])), /at most 6 options, not 7/);
  assert.throws(() => flags("reply", ID, "x", "--caption", "Lost", "--image", "a.png"), /each --caption names the --image or --video just before it/);
  assert.throws(() => flags("reply", ID, "x", "--image", "a.png", "--caption", "One", "--caption", "Two"), /each --caption names/);
  assert.throws(() => flags("reply", ID, "x", "--title", "T", ...Array.from({ length: 9 }, (_, i) => ["--image", `${i}.png`]).flat()), /at most 8 images and videos, not 9/);
});

test("inbox help cards documents every card flag, inbox comment --help includes it, and the command list names it", () => {
  const cards = detailFor("cards")!;
  for (const flag of ["--title", "--image", "--video", "--caption", "--option", "--recommend"]) assert.ok(cards.includes(flag), `${flag} is documented`);
  assert.ok(!cards.includes("--plan"), "there is no --plan");
  assert.match(cards, /on a comment of kind "plan" .* every reply and question of yours is a plan card/s, "it says where plans come from");
  assert.match(cards, /The founder chose: Label \(what happens\)/, "it says how a choice comes back");
  assert.ok(COMMENT_HELP.includes(cards), "inbox comment --help shows the same text");
  assert.ok(topicNames().includes("cards"));
  assert.match(HELP, /comment {2}cards {2}pane/);
});
