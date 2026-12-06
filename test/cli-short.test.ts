import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { sayAnswer, teamText } from "../src/cli/inbox.ts";

const inbox = (...args: string[]) => execFileSync(process.execPath, ["bin/inbox", ...args], { encoding: "utf8", env: { PATH: process.env.PATH } });
const fails = (...args: string[]) => { try { inbox(...args); } catch (err) { return String((err as { stderr?: string }).stderr); } throw new Error("expected a failure"); };

test("inbox --help is a compact command list that names every command and where the detail is", () => {
  const help = inbox("--help");
  assert.ok(help.length < 900, `${help.length} characters`);
  for (const command of ["decide", "try", "milestone", "replies", "ack", "messages", "team", "crew", "say", "handoff", "review", "unlanded", "switch", "lane", "comment", "pane", "pipeline", "lease", "surface-check", "hook", "statusline"]) {
    assert.match(help, new RegExp(`\\b${command}\\b`), `the list names ${command}`);
  }
  assert.match(help, /inbox help COMMAND/);
  assert.equal(inbox("help"), help, "`inbox help` is the same list");
  assert.equal(inbox(), help, "bare `inbox` too");
});

test("inbox help COMMAND and inbox COMMAND --help give the same detail, and every listed command has some", () => {
  for (const command of ["decide", "try", "milestone", "replies", "ack", "messages", "withdraw", "team", "crew", "say", "handoff", "review", "unlanded", "switch", "lane", "comment", "pane", "pipeline", "surface-check", "hook", "statusline", "hello"]) {
    const detail = inbox("help", command);
    assert.ok(detail.trim().length > 100, `${command} has detail`);
    assert.equal(inbox(command, "--help"), detail, `${command} --help is its help`);
  }
  const lease = inbox("lease", "--help");
  assert.match(lease, /RESOURCE is one of capture, land/);
  assert.match(lease, /lease acquire RESOURCE/);
  assert.match(fails("help", "nope"), /no help for "nope"/);
});

test("inbox decide's detail teaches What / Why / Gain / Architecture, with the example and the answer rules", () => {
  for (const detail of [inbox("help", "decide"), inbox("decide", "--help")]) {
    assert.match(detail, /state four things so the founder can judge/);
    assert.match(detail, /what the change is, why, the gain .* and the architecture/s);
    assert.match(detail, /What \/ Why \/ Gain \/ Architecture/);
    assert.match(detail, /--context "What: tutor overlays the stage[^"]*Why: [^"]*Gain: [^"]*Architecture: /);
    assert.match(detail, /--recommend "Docked, because/);
    assert.match(detail, /One option is refused/);
    assert.match(detail, /the answer is the approval, never your recommendation/);
    assert.doesNotMatch(detail, /A milestone is read in seconds/, "the milestone rules are in its own detail");
  }
});

test("each submit command's detail keeps its own rules", () => {
  const milestone = inbox("help", "milestone");
  assert.match(milestone, /--fixed "what changed, in a sentence or two"/);
  assert.match(milestone, /at most 280 characters/);
  assert.match(milestone, /--video copies MP4, WebM or MOV files up to 200 MB/);
  const tryDetail = inbox("help", "try");
  assert.match(tryDetail, /line up the pages to go through in order/);
  assert.match(tryDetail, /Needs changes/);
});

test("inbox say answers in one short line, and the long explanation only with --verbose", () => {
  const sent = { toFounder: false, deliveries: [{ offline: [] }, { offline: [] }] } as never;
  const queued = { toFounder: false, deliveries: [{ offline: ["Samir"] }] } as never;
  const founder = { toFounder: true, deliveries: [] } as never;
  assert.equal(sayAnswer(sent, "Samir", false), "Sent to Samir.");
  assert.equal(sayAnswer(queued, "Samir", false), "Queued: Samir is offline.");
  assert.equal(sayAnswer({ toFounder: false, deliveries: [{ offline: ["Samir", "Kim"] }] } as never, "Alpha", false), "Queued: Samir and Kim are offline.");
  assert.equal(sayAnswer(founder, "founder", false), "Shown to the founder.");
  assert.match(sayAnswer(queued, "Samir", true), /^Queued: Samir is offline\. It waits until they are back\. .*never replaced\.$/);
  assert.match(sayAnswer(sent, "Samir", true), /^Sent to Samir\. It is typed into their terminal once they are free \(2 agents\)\.$/);
  assert.match(sayAnswer(founder, "founder", true), /^Shown to the founder: .*panel/);
});

test("inbox team prints the state, --brief the rest, and an older service's whole text either way", () => {
  const split = { agentId: "a", text: "state\nbody", state: "state", brief: "body" };
  assert.equal(teamText(split, false), "state");
  assert.equal(teamText(split, true), "body");
  const older = { agentId: "a", text: "everything" };
  assert.equal(teamText(older, false), "everything");
  assert.equal(teamText(older, true), "everything");
});
