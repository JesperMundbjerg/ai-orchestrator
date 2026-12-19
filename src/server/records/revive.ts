// What a revived project's lead is told first, built from the office's records with no model call (founder decision 10;
// sdk-host DESIGN §12.5). Two cases:
// - its conversation came back (`claude --resume`): a note saying it was finished and is revived, where its worktree is
//   now, what landed since, who its crew were, and that its brief may have changed;
// - it could not (no token, no transcript anywhere, another harness): a fresh lead gets its brief and a handoff from the
//   records: the purpose, the project's commits, what landed since, the messages it sent and received (newest first,
//   bounded) and its crew. Never a session id or a transcript's path: a note a lead cannot take at once is queued as an
//   office message, which routes serve.
//
// The logic (say what happened, carry what the old conversation knew, point at the saved transcript) adapts infinitary's
// carryRestart/recordRestart (src/core/orchestrator/crewSessions.ts 353-420), commit 97945c37, MIT © 2026 Infinitary Labs,
// Inc. (THIRD_PARTY_NOTICES.md); the wording is ours.

import type { Message } from "../../shared/types.ts";
import { git } from "../worktrees.ts";
import type { FinishedProject, FinishedSession } from "./finished.ts";

/** At most this many landed commits and messages are listed; the rest are counted. */
const LISTED = 12;
/** A message longer than this is cut, with an ellipsis. */
const MESSAGE_CHARS = 300;

/** What a revive did, which the note reports. */
export interface RevivedPlace {
  path: string;
  branch: string;
  /** The landing branch the worktree was made from, and its head then. */
  landing: string;
  startSha: string | null;
  /** The recorded branch, kept with unlanded work, that the revived worktree did not reuse. */
  keptBranch: string | null;
}

const short = (sha: string | null): string => (sha ? sha.slice(0, 7) : "an unknown commit");
const day = (iso: string): string => iso.slice(0, 10);
const clip = (text: string): string => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > MESSAGE_CHARS ? `${one.slice(0, MESSAGE_CHARS - 1)}…` : one;
};

/** Commits on the landing branch since the project's tip (or base), newest first, one line each. */
export function landedSince(repoRoot: string | null, from: string | null, to: string | null): { lines: string[]; total: number } {
  if (!repoRoot || !from || !to) return { lines: [], total: 0 };
  try {
    const all = git(repoRoot, ["log", "--format=%h %s", `${from}..${to}`]).split("\n").filter(Boolean);
    return { lines: all.slice(0, LISTED), total: all.length };
  } catch {
    return { lines: [], total: 0 };
  }
}

/**
 * The project's own commits, base..tip, the newest `LISTED` oldest first, and whether they are only its branch's last
 * commits: a branch landed by fast-forward has its tip as the merge base, and where it forked is not kept.
 */
export function projectCommits(repoRoot: string | null, base: string | null, tip: string | null): { lines: string[]; total: number; lastOnly: boolean } {
  if (!repoRoot || !tip) return { lines: [], total: 0, lastOnly: false };
  const lastOnly = !base || base === tip;
  try {
    const all = git(repoRoot, ["log", "--format=%h %s", "-n", lastOnly ? String(LISTED) : "200", lastOnly ? tip : `${base}..${tip}`]).split("\n").filter(Boolean);
    return { lines: all.slice(0, LISTED).reverse(), total: all.length, lastOnly };
  } catch {
    return { lines: [], total: 0, lastOnly };
  }
}

function crewLine(project: FinishedProject): string {
  const crew = project.sessions.filter((s) => s.agentId !== project.leadAgentId);
  if (!crew.length) return "You had no crew.";
  const one = (s: FinishedSession) => `${s.name} (${s.harness}${s.branch ? `, ${s.branch}` : ""})`;
  return `Your crew then: ${crew.map(one).join(", ")}. They are not back. Bring one back with its own conversation, in a fresh worktree, by crew_revive NAME (\`inbox crew revive NAME\`), or start new crew as usual and give them what they need.`;
}

/** Where a revived crew member works now. */
export interface CrewRevivedPlace {
  cwd: string;
  /** Its new crew worktree's branch and what it was made from; null when it works in its lead's checkout. */
  worktree: { branch: string; base: string | null } | null;
  lead: string;
}

/** The first message to a crew member whose own conversation its lead brought back. */
export function crewRevivedNote(project: FinishedProject, member: FinishedSession, place: CrewRevivedPlace, landed: { lines: string[]; total: number }, now: Date): string {
  const where = place.worktree
    ? `Your old worktree is gone; you work now in a new crew worktree, ${place.cwd}, on ${place.worktree.branch}${place.worktree.base ? `, made from ${place.worktree.base}` : ""}. Your old branch's work is there only where it landed.`
    : `You work now in ${place.lead}'s checkout, ${place.cwd}, beside your lead, as you did.`;
  const since = landed.total ? `Since then ${landed.total} ${landed.total === 1 ? "commit" : "commits"} landed:\n${landed.lines.map((l) => `  ${l}`).join("\n")}${landed.total > landed.lines.length ? `\n  … and ${landed.total - landed.lines.length} more` : ""}` : "";
  return [
    `You were ${member.name}, on the crew of ${project.name}, which was finished on ${day(project.finishedAt)}. ${place.lead}, its lead, has brought you back now (${day(now.toISOString())}); this is your conversation from then.`,
    where,
    since,
    `Wait for ${place.lead}'s task, and report to ${place.lead} as before.`,
  ].filter(Boolean).join("\n\n");
}

function placeLine(project: FinishedProject, place: RevivedPlace): string {
  const landed = project.tipSha ? ` Your branch had landed as ${short(project.tipSha)}${project.ref ? ` (kept as ${project.ref})` : ""}.` : "";
  const kept = place.keptBranch ? ` Your old branch ${place.keptBranch} is kept as it was; this worktree is on ${place.branch}.` : "";
  return `Your worktree is back at ${place.path} on ${place.branch}, made from ${place.landing} at ${short(place.startSha)}.${landed}${kept}`;
}

function landedLine(project: FinishedProject, place: RevivedPlace, landed: { lines: string[]; total: number }): string {
  if (!landed.total) return `Nothing landed on ${place.landing} since.`;
  const more = landed.total > landed.lines.length ? `\n  … and ${landed.total - landed.lines.length} more` : "";
  return `Since then ${landed.total} ${landed.total === 1 ? "commit" : "commits"} landed on ${place.landing}:\n${landed.lines.map((l) => `  ${l}`).join("\n")}${more}`;
}

/** The first message to a lead whose own conversation was resumed. */
export function revivedNote(project: FinishedProject, place: RevivedPlace, landed: { lines: string[]; total: number }, now: Date): string {
  return [
    `This project, ${project.name}, was finished on ${day(project.finishedAt)} and is revived now (${day(now.toISOString())}); this is your conversation from then.`,
    placeLine(project, place),
    landedLine(project, place, landed),
    crewLine(project),
    "Your brief may have changed since: read it again with `inbox team --brief` before you go on.",
  ].join("\n\n");
}

/** The first message to a lead that starts fresh: what the records kept of the project and its old conversation. */
export function handoffNote(
  project: FinishedProject,
  place: RevivedPlace,
  why: string,
  facts: { landed: { lines: string[]; total: number }; own: { lines: string[]; total: number; lastOnly: boolean }; messages: Message[]; names: (agentId: string | null) => string },
  now: Date,
): string {
  const listed = facts.own.lines.map((l) => `  ${l}`).join("\n");
  const own = !facts.own.total ? ""
    : facts.own.lastOnly ? `Its branch ended with:\n${listed}`
    : `What it did (${facts.own.total} ${facts.own.total === 1 ? "commit" : "commits"}${facts.own.total > facts.own.lines.length ? `, the newest ${facts.own.lines.length} shown` : ""}):\n${listed}`;
  const said = facts.messages.slice(0, LISTED).map((m) => `  ${m.createdAt.slice(0, 16).replace("T", " ")} ${m.fromAgentId === project.leadAgentId ? `you → ${m.toFounder ? "the founder" : "the team"}` : `${facts.names(m.fromAgentId)} → you`}: ${clip(m.text)}`);
  const messages = said.length ? `What was said with its lead, newest first:\n${said.join("\n")}${facts.messages.length > said.length ? `\n  … and ${facts.messages.length - said.length} earlier` : ""}` : "";
  return [
    `This project, ${project.name}, was finished on ${day(project.finishedAt)} and is revived now (${day(now.toISOString())}). Its lead's conversation could not come back (${why}), so you start fresh with what the office kept.`,
    project.purpose ? `The project: ${project.purpose}` : "",
    placeLine(project, place),
    own,
    landedLine(project, place, facts.landed),
    messages,
    crewLine(project),
  ].filter(Boolean).join("\n\n");
}
