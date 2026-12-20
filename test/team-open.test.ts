import { test } from "node:test";
import assert from "node:assert/strict";
import type { Team, WorldAgent } from "../src/shared/types.ts";
import { planBuilding, viewIn } from "../src/ui/world/building.ts";
import { openingTeam, teamView } from "../src/ui/world/teamOpen.ts";

const agent = (id: string, teamId: string, role: "lead" | "member" = "member"): WorldAgent => ({
  id, identity: id, name: id, harness: "pi", cwd: null, project: null, branch: null, status: "idle", title: null, paneId: null, taskIds: [], teamId, role, waitingOnYou: false, doing: null, helpers: [], model: null, sessionName: null, ran: true,
});
const team = (id: string): Team => ({ id, name: id, purpose: "", handsTo: null, path: `/repo-${id}`, branch: `worktree-${id}`, standing: false, worktrees: [], createdAt: "" });

const teams = [team("a"), team("b")];
const plan = planBuilding([agent("a-lead", "a", "lead"), agent("b-lead", "b", "lead")], teams, []);

test("opening a team opens its panel and never asks the eagle to fly", () => {
  const next = openingTeam("b");
  assert.equal(next.openTeam, "b");
  assert.equal(next.selected, null);
  assert.equal(next.fly, null);
});

test("Go there is the one way to a team's bay: the hall view of that team", () => {
  const corner = plan.corners.find((c) => c.team.id === "b")!;
  assert.deepEqual(teamView(plan, "b"), viewIn(plan, corner));
  assert.notDeepEqual(teamView(plan, "a"), teamView(plan, "b"));
  assert.equal(teamView(plan, "missing"), null);
});
