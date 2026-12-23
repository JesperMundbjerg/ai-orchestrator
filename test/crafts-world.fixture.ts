// The made-up teams and agents of the crafts' browser check, shared by its office (crafts-office.fixture.ts) and the
// check itself, which plans the same building to know where each station stands.
import type { WorldAgent, WorldTeam } from "../src/shared/types.ts";

const NAMES = ["Ada", "Bo", "Clara", "Dara", "Eli", "Finn", "Gia", "Hugo", "Iris"];

/** Teams of one quiet lead, whose names give them the crafts with a lead's larger version: wood turning, woodwork, painting. */
const QUIET = ["studio", "painters", "gallery"];

/** `more` busy teams beside the makers; `crew` people in the makers' own. */
export function craftsWorld(more: number, crew = 9): { teams: WorldTeam[]; agents: WorldAgent[] } {
  const team = (id: string) => ({ id, name: id, purpose: "", standing: true, path: null, worktrees: [], branch: null, handsTo: null, createdAt: "", status: "idle", blockedBy: [] }) as unknown as WorldTeam;
  const agent = (teamId: string, i: number, status: WorldAgent["status"]): WorldAgent => ({
    id: `${teamId}-${i}`, identity: `${teamId}-${i}`, name: NAMES[i % NAMES.length]!, harness: "manual", cwd: null, project: null, branch: null, status, title: null, paneId: null,
    taskIds: [], teamId, role: i ? "member" : "lead", waitingOnYou: false, doing: null, helpers: [], model: null, sessionName: null, ran: true,
  });
  const busy = ["makers", ...Array.from({ length: more }, (_, i) => `crew-${i}`)];
  return {
    teams: [...QUIET, ...busy].map(team),
    agents: [...QUIET.map((t) => agent(t, 0, "idle")), ...busy.flatMap((t) => Array.from({ length: t === "makers" ? crew : 9 }, (_, i) => agent(t, i, "working")))],
  };
}
