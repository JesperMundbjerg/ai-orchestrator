// What an office its LaunchAgent started does once it has reattached every session whose keeper still runs (founder
// decision 9): the sessions a reboot or a logout cut start again in the office, each on its conversation as it ran
// (Moves.resumeCut). One cut mid-turn is told once, by the office, to check what its turn finished and carry on; one cut
// mid-turn again before any turn of its ended is started again without being told, so a turn that takes the Mac down does
// not run at every login. A session whose harness exited by itself stays cut, as before. The founder hears, in one office
// notice, what was started again, told, held and left, and why. Nothing here runs in an office started any other way.
//
// Adapted from infinitary @97945c37 src/core/bootRecovery.ts (recoverAtBoot: what the last run left is said and carried on,
// once each, before anything new arrives) and docs/inbox.md, "A turn the app stops under twice" (a lane whose turn the app
// stopped under twice in a row is held, its count cleared when a turn ends). Its run note, provider holds and phone views
// had no counterpart: a keeper's exit report says how a session ended, and a held session needs no unsticking, since any
// message to it carries on.

import { SDK_HANDLE } from "./sdk-source.ts";
import type { CutAway, SdkSessionRecord } from "./sessions.ts";

/** The office notice's kind, and its words to a session told to carry on. */
export const CARRY_ON_ABOUT = "resumed-after-restart";
export const CARRY_ON_TEXT = "The Mac restarted, or its user logged out, during your turn, so the office started your conversation again. That turn was cut where it stood: check what it finished (files, commands, messages sent) before you carry on.";

/** A session told this many times in a row, cut mid-turn again, is not told again. */
export const CARRY_ON_LIMIT = 1;

export interface LoginResumeOptions {
  /** Starts the session again in the office (Moves.resumeCut); throws, saying why, when it cannot. Returns its handle. */
  resume: (record: SdkSessionRecord) => Promise<string>;
  /** Writes the carry-on count on the new session's record (SdkSessions.carriedOn). */
  carriedOn: (id: string, count: number) => void;
  /** The office's notice to an agent (Messages.notice). */
  tell: (agentId: string, text: string) => void;
  /** The office's notice to the founder (OfficeNotices.record). */
  founder: (title: string, body: string, agentIds: string[]) => void;
  log: (line: string) => void;
}

export interface LoginResumed {
  resumed: string[];
  told: string[];
  held: string[];
  left: { name: string; why: string }[];
  /** Cut, but its harness exited by itself: left cut. */
  ownEnd: string[];
}

const BUSY: ReadonlySet<string> = new Set(["working", "needs-you"]);

export async function resumeAtLogin(away: readonly CutAway[], o: LoginResumeOptions): Promise<LoginResumed> {
  const out: LoginResumed = { resumed: [], told: [], held: [], left: [], ownEnd: [] };
  const agents = new Set<string>();
  for (const { record, was, ownEnd } of away) {
    const name = record.name ?? `session ${record.id}`;
    if (record.agentId) agents.add(record.agentId);
    if (ownEnd) {
      out.ownEnd.push(name);
      continue;
    }
    let handle: string;
    try {
      handle = await o.resume(record);
    } catch (err) {
      out.left.push({ name, why: (err as Error).message });
      continue;
    }
    out.resumed.push(name);
    const id = handle.slice(SDK_HANDLE.length);
    if (!BUSY.has(was)) {
      // Idle when it was cut: nothing to carry on; a count still standing (its told turn not yet ended) goes with it.
      if (record.carryOns > 0) o.carriedOn(id, record.carryOns);
      continue;
    }
    if (record.carryOns >= CARRY_ON_LIMIT) {
      o.carriedOn(id, record.carryOns);
      out.held.push(name);
      continue;
    }
    o.carriedOn(id, record.carryOns + 1);
    if (record.agentId) o.tell(record.agentId, CARRY_ON_TEXT);
    out.told.push(name);
  }
  if (away.length === 0) return out;
  const list = (names: string[]) => names.join(", ");
  const lines = [
    ...(out.resumed.length ? [`Started again in the office, each on its conversation: ${list(out.resumed)}.`] : []),
    ...(out.told.length ? [`Told to check what its cut turn finished and carry on: ${list(out.told)}.`] : []),
    ...(out.held.length ? [`Cut during its turn again after the office told it to carry on, so not told again: ${list(out.held)}. Its conversation is open in the office; a message to it carries on.`] : []),
    ...out.left.map((l) => `Not started again: ${l.name} (${l.why}).`),
    ...(out.ownEnd.length ? [`Left as it was, since its harness had exited by itself: ${list(out.ownEnd)}.`] : []),
  ];
  o.founder("Sessions after a restart", lines.join("\n"), [...agents]);
  o.log(`sdk: at login, ${out.resumed.length} of ${away.length} cut session(s) started again (${out.told.length} told to carry on, ${out.held.length} held, ${out.left.length} not started, ${out.ownEnd.length} ended by themselves)`);
  return out;
}
