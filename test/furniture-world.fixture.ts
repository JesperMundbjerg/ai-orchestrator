// The made-up world of the furniture's browser check, shared by its office and the check, which plans the same building
// to know where everything stands. Nobody is idle but the leads, so few sit on what is photographed.
import type { UsageView } from "../src/shared/types.ts";
import { craftsWorld } from "./crafts-world.fixture.ts";

export function furnitureWorld() {
  const world = craftsWorld(0, 9);
  // FURNITURE_IDLE people of no team, who go and sit about, to see that they fit what they sit on.
  for (let i = 0; i < Number(process.env.FURNITURE_IDLE ?? 0); i++) world.agents.push({ ...world.agents[0]!, id: `guest-${i}`, identity: `guest-${i}`, name: `Guest ${i + 1}`, teamId: null, role: "member" });
  const meter = (id: string, label: string, usedPercent: number, window: "week" | "five_hour") => ({ id, label, usedPercent, resetsAt: null, asOf: "2027-01-01T00:00:00Z", stale: false, window });
  const share = (tokens: number) => ({ tokens, parts: [{ meter: "a-week", share: 0.3, tokens: tokens * 0.7 }, { meter: "b-week", share: 0.2, tokens: tokens * 0.3 }] });
  const usage = {
    meters: [meter("a-week", "Claude week", 35, "week"), meter("b-week", "Codex week", 60, "week"), meter("a-5h", "Claude 5 h", 20, "five_hour")],
    agents: {}, teams: Object.fromEntries(world.teams.map((t, i) => [t.id, share(4e6 * (i + 1))])),
  } as unknown as UsageView;
  return { ...world, usage };
}
