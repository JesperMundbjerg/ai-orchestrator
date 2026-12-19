// The talk switch on a crew guide choice (CrewGuide.tsx, each main and backup): whether a session started on the choice
// talks through the office's tools and reads typed office turns (talk protocol v2), and what ticking it makes of the
// choice. A session already running keeps the talk it started on; the switch decides only new starts.

import type { CrewChoice } from "../shared/crewtree.ts";

export const TALK_LABEL = "With the office's tools (talk 2)";

/**
 * What the checkbox shows for a choice. A lead's choice that runs in the office is held on: its seat talks only through
 * the office's tools, so the office refuses that choice without talk 2 (`validateCrewTree`).
 */
export function talkSwitch(choice: CrewChoice, lead: boolean): { checked: boolean; locked: boolean; title: string } {
  const checked = choice.talk === 2;
  if (lead && choice.backend === "sdk") {
    return { checked, locked: true, title: "A lead runs in the office only with the office's tools: clear Runs in the office to change this" };
  }
  const who = lead ? "A new lead started on this" : "A crew member started on this";
  return { checked, locked: false, title: `${who} talks through the office's tools and reads typed office turns (talk 2). Sessions already running keep the talk they started on.` };
}

/** The choice with the switch ticked (talk 2) or cleared (no talk, today's protocol), the rest as it was. */
export function withTalk(choice: CrewChoice, on: boolean): CrewChoice {
  const { talk: _, ...rest } = choice;
  return on ? { ...rest, talk: 2 } : rest;
}
