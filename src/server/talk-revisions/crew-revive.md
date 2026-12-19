# Bringing back a finished crew member

Record lane, revive follow-up (founder decision 10: "crew on the lead's choice"). The lead of a revived project brings back one of its finished crew with that member's own conversation, which a v1 lead does with `inbox crew revive NAME`.

- What changed in the tools: a lead's seat gains `crew_revive` {member} over `POST /api/agent/crew/revive`. It resumes the member's recorded Claude conversation under its name, beside the lead when it worked in the project's own checkout, else in a fresh crew worktree, and answers with who is back and where. Its refusals (not a revived project, not on its crew, conversation not kept, already back) come back as `{refused}`.
- Homes: "only in a revived project" and "its own conversation" are `crew_revive`'s description. "Give it its task with say" is the result's note, said only when it applies; the revived lead's first note names the tool once, and no brief says it.
- Cost: without team features a lead seat reads 4421 (+248, crew_revive's words and schema), so its line moves from 4,200 to 4,450. With every team feature it reads 7330 (+248), so its line moves from 7,200 to 7,350. Crew seats are unchanged.
