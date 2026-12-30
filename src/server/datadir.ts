// Where the office keeps its data, and who may use the real folder: the office itself (main.ts) and the two commands that
// land and restart it. Every other program, a test or a script above all, names a folder of its own or is refused, so a
// wrong command cannot write made-up agents and messages into the founder's office (it happened on 2026-12-30).

import { existsSync, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";

const canonical = (path: string): string => (existsSync(path) ? realpathSync(path) : resolve(path));

let office = false;
/** Said once, first thing, by the programs that are the real office's own. */
export function asTheOffice(): void { office = true; }

/** The folder as given, unless it is the real one (the account's own, whatever HOME says) and this program is not the office's. */
export function mayUse(dir: string): string {
  if (canonical(dir) !== canonical(join(userInfo().homedir, ".review-inbox"))) return dir;
  // Set by `node --test` in every file it runs, and handed on to what they start.
  if (process.env.NODE_TEST_CONTEXT) throw new Error("A test never uses the real office's data (~/.review-inbox): give it a temporary folder");
  if (!office) throw new Error("Only the office itself uses ~/.review-inbox: set INBOX_DATA_DIR to a scratch folder");
  return dir;
}

export function dataDir(): string {
  return mayUse(process.env.INBOX_DATA_DIR ?? join(homedir(), ".review-inbox"));
}
