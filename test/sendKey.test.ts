import { test } from "node:test";
import assert from "node:assert/strict";
import { enterPlan } from "../src/ui/sendKey.ts";

test("Enter sends the field as a message on the item, and never chooses or approves", () => {
  assert.equal(enterPlan({ openQuestion: false, text: "Why overlay?", said: true }).action, "discuss");
  assert.equal(enterPlan({ openQuestion: false, text: "", said: true }).action, "discuss", "pasted images alone are something to say");
  assert.equal(enterPlan({ openQuestion: false, text: "", said: false }).action, null, "an empty field sends nothing; Accept is a click");
});

test("an open question is answered in words, so there Enter answers once something is written", () => {
  assert.equal(enterPlan({ openQuestion: true, text: " ", said: false }).action, null);
  assert.equal(enterPlan({ openQuestion: true, text: "Make room for discovery.", said: true }).action, "answer");
});
