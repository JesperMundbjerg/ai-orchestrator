# The founder's tools say the limits they enforce

2026-12-22. A lead's milestone was refused for a `fixed` over 280 characters, and the refusal was the first place the limit was said. `milestone` and `decide` now say their limits before the call.

- What changed in the tools, only the wording of limits: `milestone`'s description says context and fixed are at most 280 characters each, and its `title` says at most 100. `decide`'s `question` says "at most 100", where it said "under 100" although exactly 100 is taken. An option's 50 characters were already said in `consequence`.
- What did not change: the limits themselves, the rules, and every tool a crew member is served.
- One number each: the words are built from the constants the refusals use (`MILESTONE_LIMIT`, `SOFT_CAPS.title`, `MIN_CONSEQUENCE` in `src/shared/decision.ts`). `test/office-tools.test.ts` reads each number from the served words and holds the office to it: that many characters are taken, one past it is refused.
- Homes: context and fixed in `milestone`'s description; a milestone's title in `title`; the question in `question`; an option's minimum in `consequence`.
- Cost: crew seats are unchanged (1941, and 4060 with every team feature). A lead seat grows by 65 characters: 4890 without team features (its line moves from 4,850 to 4,900) and 8677 with every one (from 8,650 to 8,700).
