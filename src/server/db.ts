// The inbox's SQLite store (Node's built-in driver). It lives in the application's data
// directory, never in a project worktree, so switching or deleting a worktree keeps history.

import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS } from "./schema/migrations.ts";

export function dataDir(): string {
  return process.env.INBOX_DATA_DIR ?? join(homedir(), ".review-inbox");
}

/** Opens the database and runs every migration it has not had, one transaction per step (src/server/schema/migrations.ts). */
export function openDatabase(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(join(file, ".."), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    // Refuse a newer schema before even changing journal mode.
    const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
    if (version > MIGRATIONS.length) throw new Error(`database schema ${version} is newer than supported schema ${MIGRATIONS.length}`);
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
    for (let next = version + 1; next <= MIGRATIONS.length; next++) {
      db.exec("BEGIN IMMEDIATE");
      try {
        MIGRATIONS[next - 1]!(db);
        db.exec(`PRAGMA user_version = ${next}; COMMIT;`);
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    }
    db.exec("PRAGMA journal_mode = WAL;");
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/**
 * One harness session, as the office may store and show it: a hash of harness plus session id. The raw
 * session id routes an owner's replies (DESIGN "Only the owner reads its replies"), so it is never stored
 * beside an agent id or put in a run (the exceptions, which no route serves: a finished project's records,
 * records/finished.ts, and an SDK session's own record, sdk_sessions, which reattach and resume need); equal keys mean the
 * same harness and the same session id.
 */
export function sessionKey(harness: string, sessionId: string): string {
  return createHash("sha256").update(`${harness}\0${sessionId}`).digest("hex");
}
