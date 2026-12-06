import assert from "node:assert/strict";
import { test } from "node:test";
import { atBottom, chatOrder, chatSide } from "../src/ui/talk/chat.ts";

test("your messages go right, an agent's left, the office's in the middle", () => {
  assert.equal(chatSide({ fromAgentId: null }), "you");
  assert.equal(chatSide({ fromAgentId: "clara" }), "them");
  assert.equal(chatSide({ fromAgentId: null, fromOffice: true }), "office");
  // The sender line names the agent when both are set, so the side follows it.
  assert.equal(chatSide({ fromAgentId: "clara", fromOffice: true }), "them");
});

test("a chat shows the newest messages, oldest at the top and newest next to the input", () => {
  const newestFirst = ["m5", "m4", "m3", "m2", "m1"];
  assert.deepEqual(chatOrder(newestFirst, 3), ["m3", "m4", "m5"]);
  assert.deepEqual(chatOrder(newestFirst, 10), ["m1", "m2", "m3", "m4", "m5"]);
  assert.deepEqual(chatOrder(newestFirst, 0), []);
  assert.deepEqual(newestFirst, ["m5", "m4", "m3", "m2", "m1"], "the thread passed in is left as it was");
});

test("a box at its bottom follows new messages; one scrolled up to read stays put", () => {
  assert.equal(atBottom({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 }), true);
  assert.equal(atBottom({ scrollTop: 580, scrollHeight: 1000, clientHeight: 400 }), true, "a few pixels short still counts");
  assert.equal(atBottom({ scrollTop: 200, scrollHeight: 1000, clientHeight: 400 }), false);
  assert.equal(atBottom({ scrollTop: 0, scrollHeight: 300, clientHeight: 400 }), true, "nothing to scroll is at the bottom");
});
