import assert from "node:assert/strict";
import { test } from "node:test";
import type { ItemDetail, Option, Reply } from "../src/shared/types.ts";
import { answerWords, decisionAnswer, recommendedOption } from "../src/ui/components/decision.ts";

const options: Option[] = [
  { id: "a", label: "Overlay", consequence: "Covers the slider" },
  { id: "b", label: "Docked", consequence: "Keeps the slider visible" },
];
test("recommendation marks only an unambiguous leading option, preserving prose", () => {
  assert.equal(recommendedOption(options, "Docked, because the slider stays visible"), "b");
  assert.equal(recommendedOption(options, "B: keeps the slider visible"), "b");
  assert.equal(recommendedOption(options, "Option B — keeps the slider visible"), "b");
  assert.equal(recommendedOption(options, "I recommend Docked: keeps it visible"), "b");
  assert.equal(recommendedOption(options, "Keep it visible rather than use Overlay"), null);
  assert.equal(recommendedOption(options, "A docked stage would work best"), null);
  assert.equal(recommendedOption(options, "Overlaying the controls is a risk"), null);
  assert.equal(recommendedOption(options, ""), null);
  assert.equal(recommendedOption([...options, { id: "c", label: "Docked column", consequence: "" }], "Docked column: more space"), null);
});

function detail(state: ItemDetail["item"]["state"], replies: Partial<Reply>[], revision = 1): ItemDetail {
  return { item: { state, revision, options }, replies: replies.map((r) => ({ revision: 1, state: "queued", text: "", ...r })) } as ItemDetail;
}
test("a sheet receipt names the chosen label or open answer, not subsequent discussion", () => {
  assert.equal(decisionAnswer(detail("answer_queued", [{ action: "choose", choice: "b" }, { action: "discuss", text: "Also check mobile" }])), "Docked");
  assert.equal(decisionAnswer(detail("delivered", [{ action: "answer", text: "Make room for discovery." }])), "Make room for discovery.");
  assert.equal(decisionAnswer(detail("needs_attention", [{ action: "discuss", text: "Something else?" }])), null);
  assert.equal(decisionAnswer(detail("answer_queued", [{ action: "discuss", text: "Use a separate page instead." }])), "Use a separate page instead.");
});
test("failed, stale and earlier-revision answers never collapse a waiting question", () => {
  assert.equal(decisionAnswer(detail("needs_attention", [{ action: "choose", choice: "b", state: "failed" }])), null);
  assert.equal(decisionAnswer(detail("answer_queued", [{ action: "choose", choice: "b", state: "stale" }])), null);
  assert.equal(decisionAnswer(detail("answer_queued", [{ action: "choose", choice: "b" }], 2)), null);
  assert.equal(decisionAnswer(detail("snoozed", [{ action: "answer", text: "Tomorrow" }])), null);
});

const words = (over: Partial<Parameters<typeof answerWords>[0]>) =>
  answerWords({ type: "decide", open: false, answered: false, said: false, name: "Clara", acceptLabel: "Approve", changesLabel: "Needs changes", ...over });
test("a waiting decision labels its field for a question or a comment and says where written words go", () => {
  const empty = words({});
  assert.equal(empty.labelShown, true);
  assert.equal(empty.label, "Ask a question, or add a comment to your choice");
  assert.equal(empty.ask, "Ask question");
  assert.match(empty.askTitle, /without choosing\. The card stays with you until you choose/);
  assert.equal(empty.hint, "Enter asks Clara · Shift+Enter for a new line");
  // With words written, before any click: each option and the line under the field say the words go with a choice.
  const written = words({ said: true });
  assert.equal(written.optionNote, "sends your comment");
  assert.match(written.hint, /^Choose an option to send this as your comment with it, or Ask question to send it to Clara now without choosing\.$/);
});
test("an open question, an answered card and a verdict keep their own words", () => {
  const open = words({ open: true });
  assert.equal(open.labelShown, false);
  assert.equal(open.label, "Your answer");
  assert.equal(open.hint, "Enter to answer · Shift+Enter for a new line");
  assert.equal(open.ask, "Ask a question instead");
  const answered = words({ answered: true, said: true });
  assert.equal(answered.ask, "Send message");
  assert.equal(answered.hint, "Enter sends it to Clara · Shift+Enter for a new line");
  const milestone = words({ type: "milestone", said: true, acceptLabel: "Accept milestone", changesLabel: "Request changes" });
  assert.equal(milestone.labelShown, false);
  assert.equal(milestone.ask, "Send message");
  assert.equal(milestone.optionNote, "with your note");
  assert.match(milestone.hint, /Accept milestone \/ Request changes with it as your note/);
});
