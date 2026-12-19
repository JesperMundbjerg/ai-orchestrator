// The small mark on an agent whose session reads talk protocol v2 (`WorldAgent.talk`): shown beside its model on its
// Projects row (TeamBoard.tsx) and in its panel in the office (world/Panels.tsx). An agent on today's protocol shows none.

import type { WorldAgent } from "../shared/types.ts";

export function talkMark(agent: Pick<WorldAgent, "talk">): { label: string; title: string } | null {
  return agent.talk === 2 ? { label: "talk 2", title: "Talks through the office's tools and reads typed office turns (talk 2)" } : null;
}
