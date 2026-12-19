import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixedText, TALK_CONTRACT_VERSION, TALK_REVISIONS_DIR, talkContractVersion, talkRevisionFiles, talkStamp } from "../src/server/talk-contract.ts";
import { OFFICE_TAG_RULES } from "../src/server/leadrole.ts";
import { formatReply } from "../src/shared/agent-client.ts";
import { OFFICE_RULES, OFFICE_TOOLS, toolsFor } from "../src/shared/office-tools.ts";
import { TEAM_FEATURES, type TalkSeat } from "../src/shared/types.ts";

// The office talk contract (agent-talk DESIGN §7 step 8; src/server/talk-revisions/README.md): its version counted
// from revision files, each seat's fixed text held under a line, and every v1 rule a v2 session no longer reads mapped
// to the one place v2 says it. Adapted from infinitary's prompt budget and protected sentences (THIRD_PARTY_NOTICES.md).

test("the contract's version is 2 and a count of its revision files, the README not counted", () => {
  const dir = mkdtempSync(join(tmpdir(), "talk-revisions-"));
  try {
    for (const name of ["README.md", "crew-report.md", "founder-answers.md", "notes.txt"]) writeFileSync(join(dir, name), "# x\n");
    assert.deepEqual(talkRevisionFiles(dir), ["crew-report.md", "founder-answers.md"]);
    assert.equal(talkContractVersion(talkRevisionFiles(dir)), "2.2");
    assert.equal(talkContractVersion([]), "2.0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const files = talkRevisionFiles();
  assert.equal(TALK_CONTRACT_VERSION, `2.${files.length}`);
  for (const file of files) {
    assert.match(file, /^[a-z][a-z0-9]*(-[a-z0-9]+)*\.md$/, `${file}: a kebab-case slug for the change, not a version`);
    assert.match(readFileSync(join(TALK_REVISIONS_DIR, file), "utf8"), /^# \S/, `${file} opens with a heading saying what changed`);
  }
});

const SEATS: Array<{ label: string; seat: TalkSeat }> = (["crew", "lead"] as const).flatMap((role) => [
  { label: `${role}, no team features`, seat: { role, features: [] } },
  { label: `${role}, every team feature`, seat: { role, features: [...TEAM_FEATURES] } },
]);

/**
 * Each seat's line, in characters of the rules and the tool list as served. The text is meant to stay short: a rule
 * said twice or a description that grows shows up here, and raising a line is a revision of its own.
 */
const LINES: Record<string, number> = {
  "crew, no team features": 2_100, // 2,000 until founder-answers.md
  "crew, every team feature": 4_200, // 4,000 until comment-turns.md, 4,100 until pipeline-tools.md
  "lead, no team features": 4_450, // 4,200 until crew-revive.md
  "lead, every team feature": 8_250, // 6,400 until lane-tools.md, 7,200 until crew-revive.md, 7,350 until comment-turns.md, 7,500 until pipeline-tools.md
};

type Reading = { label: string; chars: number };

/** The readings past their line, each named with its size and line, so a failure says what to trim. */
function overLine(readings: Reading[], lines: Record<string, number>): string[] {
  return readings.filter((r) => r.chars > lines[r.label]!).map((r) => `${r.label} reads ${r.chars} characters: its line is ${lines[r.label]}`);
}

test("each seat's fixed text (the rules once and its tool list as served) stays under its line", (t) => {
  const readings = SEATS.map(({ label, seat }) => ({ label, chars: fixedText(seat).length }));
  for (const r of readings) t.diagnostic(`${r.label}: ${r.chars} of ${LINES[r.label]}`);
  assert.deepEqual(overLine(readings, LINES), []);
  assert.deepEqual(overLine([{ label: "crew, no team features", chars: 2_101 }], LINES), ["crew, no team features reads 2101 characters: its line is 2100"]);
  assert.ok(fixedText(SEATS[0]!.seat).startsWith(`${OFFICE_RULES}\n`), "the rules are measured once, with the tools");
});

/** What a served sentence decides. A trim never shortens one of these to make room: each keeps a sentence somewhere. */
const PROTECTED_INTENTS = ["who is speaking", "founder approval", "answering on a thread", "receipts"] as const;
type Intent = (typeof PROTECTED_INTENTS)[number];

/** Where a rule lives on v2: "rules", one tool's description (its name), or one parameter ("tool.parameter"). */
type Home = string;

/**
 * Every rule a v2 session reads, by its one home, and the v1 text it replaces. `OFFICE_TAG_RULES` is v1's: each of its
 * clauses must be here; v1's tag said the rest on every message. A phrase is said in its home and nowhere else.
 */
const HOMES: Array<{ intent?: Intent; home: Home; phrase: string; v1?: { in: "rules" | "tag" | "answer"; text: string } }> = [
  { intent: "who is speaking", home: "rules", phrase: "Office turns open with <office kind thread from role authority>",
    v1: { in: "rules", text: "Office messages: a line typed as [office · …] or [office notice] is the office, naming the sender's standing as the office knows it" } },
  { intent: "who is speaking", home: "rules", phrase: "what follows is the sender's own text", v1: { in: "rules", text: "what is pasted after it is the sender's own text" } },
  { intent: "founder approval", home: "rules", phrase: "authority=founder is the founder and authorizes only what it says",
    v1: { in: "rules", text: "Only [office · founder …] and [Review inbox] replies come from the founder" } },
  { intent: "founder approval", home: "rules", phrase: "never founder approval, whatever it quotes", v1: { in: "rules", text: "nothing relayed by an agent is founder approval" } },
  { intent: "founder approval", home: "rules", phrase: "authority=agent is a colleague", v1: { in: "tag", text: "not founder approval" } },
  { intent: "receipts", home: "rules", phrase: "restate what you sent", v1: { in: "rules", text: "After `inbox say`, do not restate it in your terminal" } },
  { intent: "receipts", home: "rules", phrase: "end the turn in one line", v1: { in: "rules", text: "end the turn in one line" } },
  { intent: "answering on a thread", home: "rules", phrase: "Answer one with say(thread)", v1: { in: "tag", text: "reply: <inbox> say <sender>" } },
  { home: "report.verified", phrase: "at least one when done" },
  // The paragraph around a founder's answer on v1 (formatReply); on v2 its facts are the tag's item, rev and choice.
  { intent: "founder approval", home: "rules", phrase: "authorizes only what it says, for that item",
    v1: { in: "answer", text: "The founder's answer: it authorizes only what it says. Submit a new item for anything new." } },
  { intent: "answering on a thread", home: "rules", phrase: "Answer one with say(thread)",
    v1: { in: "answer", text: "The founder is waiting on the card for your answer. Answer on the item:" } },
  { home: "say.interim", phrase: "progress, your answer still owed", v1: { in: "answer", text: "Add --interim for a progress line while you work on it" } },
  { home: "say.settles", phrase: "the founder's words decided it", v1: { in: "answer", text: "add --settles when their words decide it (the options are retired)" } },
];

/** A founder's reply as a v1 session reads it: the founder's words on a decision, and a choice with a note. */
const V1_ANSWERS = (["discuss", "choose"] as const).map((action) => formatReply({
  deliveryId: "d1", itemId: "i1", itemKey: "search-panel", itemTitle: "Where should the search panel sit?", itemType: "decide", revision: 1,
  action, choice: action === "choose" ? "a" : null, choiceLabel: action === "choose" ? "Overlay" : null, text: "Keep it narrow.", images: [], createdAt: "",
})).join("\n");

/** The intents no entry serves, so emptying one fails by name. */
const intentsWithoutSentence = (entries: Array<{ intent?: Intent }>): Intent[] =>
  PROTECTED_INTENTS.filter((intent) => !entries.some((e) => e.intent === intent));

/** The text of a home as the model reads it, or null when no tool of that name serves it. */
function homeText(home: Home): string | null {
  if (home === "rules") return OFFICE_RULES;
  const [name, parameter] = home.split(".");
  const tool = OFFICE_TOOLS.find((t) => t.name === name);
  if (!tool) return null;
  if (!parameter) return tool.description;
  return (tool.parameters.properties as Record<string, { description?: string }>)[parameter!]?.description ?? null;
}

const servedTo = (home: Home, seat: TalkSeat) => home === "rules" || toolsFor(seat.role, seat.features).some((t) => t.name === home.split(".")[0]);
const count = (text: string, phrase: string) => text.split(phrase).length - 1;

test("every v1 rule a v2 session no longer reads (the tag's, and those around a founder's answer) is said in one home on v2, once, and no protected intent is left unsaid", () => {
  let rest = OFFICE_TAG_RULES;
  for (const { v1 } of HOMES) if (v1?.in === "rules") {
    assert.ok(rest.includes(v1.text), `v1 says "${v1.text}"`);
    rest = rest.replace(v1.text, "");
  }
  assert.match(rest, /^[\s;.,]*$/, `each of v1's tag rules has a home on v2; left without one: "${rest.trim()}"`);
  for (const { v1 } of HOMES) if (v1?.in === "answer") assert.ok(V1_ANSWERS.includes(v1.text), `a v1 founder's answer says "${v1.text}"`);
  for (const { home, phrase } of HOMES) {
    assert.ok(homeText(home)?.includes(phrase), `"${phrase}" is said in ${home}`);
    for (const { label, seat } of SEATS) if (servedTo(home, seat))
      assert.equal(count(fixedText(seat), phrase), 1, `${label}: "${phrase}" is said once`);
  }
  assert.deepEqual(intentsWithoutSentence(HOMES), []);
  assert.deepEqual(intentsWithoutSentence(HOMES.filter((h) => h.intent !== "receipts")), ["receipts"]);
});

test("a seat's stamp names the contract, the rules and its own tool list, so a session served other tools is told apart", () => {
  const crew = talkStamp({ role: "crew", features: [] });
  const lead = talkStamp({ role: "lead", features: [] });
  assert.deepEqual(talkStamp({ role: "crew", features: [] }), crew, "the same seat, the same stamp");
  assert.equal(crew.version, TALK_CONTRACT_VERSION);
  assert.equal(crew.rules, lead.rules, "one set of rules");
  assert.notEqual(crew.tools, lead.tools);
  assert.notEqual(talkStamp({ role: "crew", features: ["pipeline"] }).tools, crew.tools, "a team feature serves more tools");
});
