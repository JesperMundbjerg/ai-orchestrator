import { randomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/**
 * A new thread's id: `t` and eight base-36 characters, used by no message and no founder item. Opaque: nothing is
 * parsed from it, and a thread is found only by looking it up.
 */
export function mintThread(db: DatabaseSync): string {
  const used = db.prepare("SELECT 1 FROM messages WHERE thread_id = ? UNION ALL SELECT 1 FROM items WHERE thread_id = ? LIMIT 1");
  for (;;) {
    let id = "t";
    for (let i = 0; i < 8; i++) id += "0123456789abcdefghijklmnopqrstuvwxyz"[randomInt(36)];
    if (!used.get(id, id)) return id;
  }
}
