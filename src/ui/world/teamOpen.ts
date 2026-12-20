import { viewIn, type BuildingPlan } from "./building.ts";
import type { Vec2 } from "./spatial.ts";

/** Where the founder's eagle is asked to fly: a spot on the ground and the way to face. */
export type View = { pos: Vec2; yaw: number };

/** What clicking a team changes: the agent panel closes, the team's panel opens, and the eagle is not asked to go anywhere. */
export function openingTeam(teamId: string): { selected: null; openTeam: string; fly: View | null } {
  return { selected: null, openTeam: teamId, fly: null };
}

/** The deliberate "Go there": where to stand in the hall to see a team's bay, or nowhere when the team has none. */
export function teamView(plan: BuildingPlan, teamId: string): View | null {
  const corner = plan.corners.find((c) => c.team.id === teamId);
  return corner ? viewIn(plan, corner) : null;
}
