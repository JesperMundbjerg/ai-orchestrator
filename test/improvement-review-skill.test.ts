import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { piSkillArgs, projectSkills, stageProjectPlugin } from "../src/server/sdk/project-skills.ts";
import { tempDir } from "./helpers.ts";

// The founder typed /improvement-review in this repository and nothing answered (2026-12-21): the review was only
// docs/improvement-review.md. It is now this repository's own project skill, which only starts that document.

const ROOT = resolve(".");
const SKILL = join(ROOT, ".claude", "skills", "improvement-review", "SKILL.md");

test("this repository's improvement-review skill is handed to a crew session the office runs here, Claude and Pi alike", (t: TestContext) => {
  const found = projectSkills(ROOT);
  const skill = found.skills.find(s => s.name === "improvement-review");
  assert.ok(skill, "found among the checkout's skills");
  assert.deepEqual(found.refused.filter(r => r.name === "improvement-review"), [], "nothing in it acts by itself");
  const staged = stageProjectPlugin(found, join(tempDir(t, "improvement-review-skill"), "project-plugin"))!;
  assert.equal(readFileSync(join(staged, "skills", "improvement-review", "SKILL.md"), "utf8"), readFileSync(SKILL, "utf8"), "staged in the project plugin as it is");
  const pi = piSkillArgs(found); const at = pi.indexOf(skill.dir);
  assert.ok(at > 0 && pi[at - 1] === "--skill", "and a Pi session's --skill");
  assert.equal(realpathSync(skill.dir), realpathSync(join(ROOT, ".claude", "skills", "improvement-review")));
});

test("the skill only starts the review document, by the founder, with its arguments as scope and question", () => {
  const text = readFileSync(SKILL, "utf8");
  const head = text.split("\n---\n")[0]!;
  assert.match(head, /^---\nname: improvement-review\n/);
  assert.match(head, /\ndescription: .+founder asks for one in their own words/);
  assert.match(head, /\ndisable-model-invocation: true\b/, "no agent starts it on its own");
  assert.match(text, /\$ARGUMENTS as the review's scope and question/);
  assert.match(text, /read `docs\/improvement-review\.md` in this repository in full and follow it/);
  assert.ok(existsSync(join(ROOT, "docs", "improvement-review.md")));
  const doc = readFileSync(join(ROOT, "docs", "improvement-review.md"), "utf8").replace(/\s+/g, " ");
  assert.match(doc, /a project skill in this repository only \(`\.claude\/skills\/improvement-review\/SKILL\.md`/, "the document says what the skill is");
  assert.doesNotMatch(doc, /not a skill installed anywhere/);
});
