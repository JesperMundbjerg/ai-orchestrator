// Whether a message written into a running turn was taken in. Claude reads such a message when the tool calls that run
// have ended, which may be many minutes later, so nothing here gives up while the turn runs. Two signs say it arrived and
// count once: the harness's own receipt, and the conversation's record. A session cut in between is decided by the record.

import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/** How a message handed to a session ended. `again`: it never arrived, so it can be given again without coming twice. */
export type Taken = { taken: true } | { taken: false; again: boolean; why: string };

/** Longer than either sign, so one that was half written at the last look is found at the next. */
const OVERLAP = 128;
const CHUNK = 1024 * 1024;

/**
 * Looks for a message in claude's transcript, reading only what was added since the last look: a transcript is many
 * megabytes, and a long tool call is looked at many times. A message that began a turn is recorded under its uuid; one
 * read in the middle of a turn as an attachment that names it `source_uuid`.
 */
export class RecordWatch {
  private readonly signs: string[];
  private at = 0;
  private found = false;

  constructor(uuid: string) {
    this.signs = [`"uuid":"${uuid}"`, `"source_uuid":"${uuid}"`];
  }

  look(path: string | null): boolean {
    if (this.found || !path) return this.found;
    let fd: number;
    try { fd = openSync(path, "r"); } catch { return false; }
    try {
      const size = fstatSync(fd).size;
      // Shorter than before: another file under the same name, read from its start.
      if (size < this.at) this.at = 0;
      const buffer = Buffer.alloc(Math.min(CHUNK, size - Math.max(0, this.at - OVERLAP)));
      for (let from = Math.max(0, this.at - OVERLAP); from < size && this.at < size;) {
        const read = readSync(fd, buffer, 0, buffer.length, from);
        if (!read) break;
        const text = buffer.toString("latin1", 0, read);
        if (this.signs.some((sign) => text.includes(sign))) return (this.found = true);
        this.at = from + read;
        from = Math.max(from + 1, this.at - OVERLAP);
      }
      return false;
    } catch {
      return false;
    } finally {
      closeSync(fd);
    }
  }
}

export interface Look {
  /** The harness's own word on it, once given. */
  said: Taken | null;
  /** The conversation's record has it. */
  recorded: boolean;
  /** `running`: its turn goes on, or the office has not joined it yet; `free`: no turn runs; `gone`: cut or ended. */
  session: "running" | "free" | "gone";
}

export interface FollowOptions {
  look: () => Look | Promise<Look>;
  /** Resolves after `ms`, or sooner when something was heard from the session. */
  pause: (ms: number) => Promise<void>;
  /** The office is going: the message stays handed over, and the next office follows it. */
  halted: () => boolean;
  everyMs?: number;
  /** The record may be written a moment after the session went. */
  goneMs?: number;
  /** A session that is free and still has not recorded it never took it in. */
  freeMs?: number;
}

/** Follows one message to its end; null when the office stopped first. */
export async function follow({ look, pause, halted, everyMs = 2_000, goneMs = 2_000, freeMs = 60_000 }: FollowOptions): Promise<Taken | null> {
  let since = { session: "running" as Look["session"], at: Date.now() };
  for (;;) {
    if (halted()) return null;
    const { said, recorded, session } = await look();
    if (halted()) return null;
    if (recorded || said?.taken) return { taken: true };
    if (said) return said;
    if (since.session !== session) since = { session, at: Date.now() };
    const waited = Date.now() - since.at;
    if (session === "gone" && waited >= goneMs) return { taken: false, again: true, why: "the session stopped before taking the message in" };
    if (session === "free" && waited >= freeMs) return { taken: false, again: true, why: "the turn ended without taking the message in" };
    await pause(session === "running" ? everyMs : Math.min(everyMs, goneMs, freeMs));
  }
}
