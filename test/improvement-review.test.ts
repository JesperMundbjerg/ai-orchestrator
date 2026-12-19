import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { detailFor, REVIEW_DOC } from "../src/cli/help.ts";

// The improvement review (docs/improvement-review.md) is a procedure a lead reads when the founder asks for one: help
// points to it, it says so in its first lines, and nothing in the office's code starts it (founder decision on run
// metrics: "started only by the founder and never on a schedule").

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) return [];
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx|mjs|js|json|sh)$/.test(name) ? [path] : [];
  });
}

test("help points to the review's procedure, whose first lines say a lead runs it only when the founder asks, never on a schedule", () => {
  const help = detailFor("improvement-review") ?? "";
  assert.ok(help.includes(REVIEW_DOC), "the help names the document's path");
  assert.match(detailFor("metrics") ?? "", /inbox help improvement-review/);
  const opening = readFileSync(REVIEW_DOC, "utf8").split("\n\n").slice(0, 2).join(" ").replace(/\s+/g, " ");
  assert.match(opening, /only when the founder asks for one in their own words/);
  assert.match(opening, /Never on a schedule, never as a step of anything else/);
  assert.match(opening, /Nothing in the office starts it/);
});

test("nothing in the office's code starts the review: only the help names it", () => {
  const mentions = ["src", "integrations", "scripts", "bin"].flatMap((dir) => files(join(ROOT, dir)))
    .filter((path) => /improvement[- ]review/i.test(readFileSync(path, "utf8"))).map((path) => relative(ROOT, path));
  assert.deepEqual(mentions, ["src/cli/help.ts"]);
});
