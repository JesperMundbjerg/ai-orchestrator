// What an office its LaunchAgent started does once it has reattached every session whose keeper still runs (founder
// decision 9): the sessions a reboot or a logout cut start again in the office, each on its conversation as it ran
// (Moves.resumeCut). One cut mid-turn is told once, by the office, to check what its turn finished and carry on; one cut
// mid-turn again before any turn of its ended is started again without being told, so a turn that takes the Mac down does
// not run at every login. A session whose harness exited by itself stays cut, as before. The founder hears, in one office
// notice, what was started again, told, held and left, and why. An office started any other way starts nothing.
//
// A crew member gets one automatic try per cut, kept on its record (sessions.ts CutTry): after it, or when a check says no,
// its work may have gone to someone else, so only its lead brings it back (`crew revive`), and the lead is told who stayed
// down. A lead has nobody to ask for it, so a login tries it again, without repeating to the founder that it did not start.
//
// Adapted from infinitary @97945c37 src/core/bootRecovery.ts (recoverAtBoot: what the last run left is said and carried on,
// once each, before anything new arrives) and docs/inbox.md, "A turn the app stops under twice" (a lane whose turn the app
// stopped under twice in a row is held, its count cleared when a turn ends). Its run note, provider holds and phone views
// had no counterpart: a keeper's exit report says how a session ended, and a held session needs no unsticking, since any
// message to it carries on.

import { SDK_HANDLE } from "./sdk-source.ts";
import type { CutAway, SdkSessionRecord, UsageStop } from "./sessions.ts";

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
  /** Keeps the usage limit the cut session stood on for the new one, which then carries on by itself (limit-resume.ts). */
  stopped?: (handle: string, stop: UsageStop) => void;
  /** The office's notice to an agent (Messages.notice). */
  tell: (agentId: string, text: string) => void;
  /** The office's notice to the founder (OfficeNotices.record). */
  founder: (title: string, body: string, agentIds: string[]) => void;
  /** Crew that had their one try and stay down, for their leads (`stayedDownText`). */
  down?: (down: StayedDown[]) => void;
  /** Writes that a session had its automatic try (SdkSessions.tried). */
  tried?: (id: string) => void;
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

/** A crew member's cut session the office will not start again by itself, and why. */
export interface StayedDown {
  record: SdkSessionRecord;
  name: string;
  why: string;
}

/** Their lead's one line about them. */
export function stayedDownText(down: readonly Pick<StayedDown, "name" | "why">[]): string {
  const one = down.length === 1;
  return `Not running since the restart: ${down.map((d) => `${d.name} (${d.why})`).join("; ")}. The office does not start ${one ? "it" : "them"} again by itself. crew_revive NAME (\`inbox crew revive NAME\`) brings one back with its own conversation in its worktree; crew_finish NAME (\`inbox crew finish NAME\`) closes one you no longer need.`;
}

const crew = (record: SdkSessionRecord) => record.seat !== "lead";

/** An office not started at login starts nothing it finds cut; crew have had their try with that, and their leads are told. */
export function leaveCut(away: readonly CutAway[], o: Pick<LoginResumeOptions, "tried" | "down">): void {
  const down: StayedDown[] = [];
  for (const { record } of away) {
    if (!crew(record) || record.cutTry === "done") continue;
    o.tried?.(record.id);
    down.push({ record, name: record.name ?? `session ${record.id}`, why: "it was cut, and this office was not started at login" });
  }
  if (down.length) o.down?.(down);
}

const BUSY: ReadonlySet<string> = new Set(["working", "needs-you"]);

export async function resumeAtLogin(found: readonly CutAway[], o: LoginResumeOptions): Promise<LoginResumed> {
  const away = found.filter(({ record }) => !crew(record) || record.cutTry !== "done");
  const out: LoginResumed = { resumed: [], told: [], held: [], left: [], ownEnd: [] };
  const agents = new Set<string>();
  const down: StayedDown[] = [];
  /** It stays down: whether the founder is still to hear of it (once per cut). */
  const stays = (record: SdkSessionRecord, name: string, why: string): boolean => {
    const first = record.cutTry !== "done";
    o.tried?.(record.id);
    if (crew(record)) down.push({ record, name, why });
    return first;
  };
  for (const { record, was, ownEnd } of away) {
    const name = record.name ?? `session ${record.id}`;
    const about = () => { if (record.agentId) agents.add(record.agentId); };
    if (ownEnd) {
      if (stays(record, name, "its harness had exited by itself")) { about(); out.ownEnd.push(name); }
      continue;
    }
    let handle: string;
    try {
      handle = await o.resume(record);
    } catch (err) {
      const why = (err as Error).message;
      if (stays(record, name, why)) { about(); out.left.push({ name, why }); }
      else o.log(`sdk: ${name} did not start again at this login either: ${why}`);
      continue;
    }
    about();
    out.resumed.push(name);
    const id = handle.slice(SDK_HANDLE.length);
    if (!BUSY.has(was)) {
      // Idle when it was cut: nothing to carry on; a count still standing (its told turn not yet ended) goes with it.
      if (record.carryOns > 0) o.carriedOn(id, record.carryOns);
      if (was === "error" && record.usageStop) o.stopped?.(handle, record.usageStop);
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
  if (down.length) o.down?.(down);
  if (!out.resumed.length && !out.left.length && !out.ownEnd.length) return out;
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
