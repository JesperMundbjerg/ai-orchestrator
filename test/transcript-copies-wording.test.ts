// What Settings' transcript copies section says (src/ui/transcriptCopies.ts): a session's copy comes with its helpers'
// (subagent) transcripts, so the size line, a session's size and both purge confirms say so, with the size the office
// counts for them. Every session here is a fake file in a temporary folder; no test reads a real transcript.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { encodeClaudeProjectDir, Transcripts } from "../src/server/records/transcripts.ts";
import { heldLine, purgeAllQuestion, purgeOneQuestion, SESSION_SIZE_TITLE, size } from "../src/ui/transcriptCopies.ts";
import { tempDir } from "./helpers.ts";

const ID = "0b9c2f4e-6d1a-4c3b-9e8f-7a6b5c4d3e2f";

test("the size and the purge confirms say a session's copy comes with its helpers' transcripts, with the size the office counts for them", async (t) => {
  const dir = tempDir(t, "copies-wording");
  const projects = join(dir, "home/.claude/projects");
  const cwd = join(dir, "work/shuttle");
  const folder = join(projects, encodeClaudeProjectDir(cwd));
  mkdirSync(join(folder, ID, "subagents"), { recursive: true });
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const transcripts = new Transcripts({ db, dir: join(dir, "data/transcripts"), claudeProjects: projects, now: () => new Date(), log: () => {} });
  const source = join(folder, `${ID}.jsonl`);
  writeFileSync(source, `${JSON.stringify({ type: "user", cwd, message: { role: "user", content: "go" } })}\n`);
  const helper = join(folder, ID, "subagents", "agent-aaa.jsonl");
  writeFileSync(helper, `${JSON.stringify({ type: "assistant", message: { id: "c1", content: [] } })}\n`.repeat(40));
  transcripts.seen({ harness: "claude", sessionId: ID, cwd, source });
  await transcripts.copy("claude", ID);

  const held = await transcripts.holdings();
  const session = held.sessions[0]!;
  assert.ok(session.bytes >= statSync(source).size + statSync(helper).size, "the office's size counts the helper's copy");
  assert.equal(heldLine(held), `1 session with its helpers · ${size(held.bytes)}`);
  assert.match(SESSION_SIZE_TITLE, /its helpers' \(subagent\) transcripts/);

  const one = purgeOneQuestion(session);
  assert.ok(one.startsWith("Purge the office's copy of this session's transcript and its helpers' (subagent) transcripts (shuttle): "), one);
  assert.ok(one.includes(`: ${size(session.bytes)}?`), "the size it purges, helpers included");
  assert.match(one, /They are deleted and never copied again; Claude's own files are left alone\.$/);
  assert.match(purgeOneQuestion({ ...session, agent: "Ida", folder: null }), /^Purge the office's copy of Ida's transcript and its helpers' \(subagent\) transcripts: /);

  assert.ok(purgeAllQuestion(held).startsWith(`Purge the one transcript copy the office keeps, with its helpers' (subagent) transcripts: ${size(held.bytes)} in all?`));
  const many = { count: 3, bytes: 4_200_000 };
  assert.equal(heldLine(many), "3 sessions with their helpers · 4.2 MB");
  assert.ok(purgeAllQuestion(many).startsWith("Purge all 3 transcript copies the office keeps, with their helpers' (subagent) transcripts: 4.2 MB in all?"));
});
