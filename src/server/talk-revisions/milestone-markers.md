# A milestone names the markers it presents

The founder verifies a fix on the page (a marker) and then had to accept the team's milestone for the same fix in the office as well. A lead's milestone now names the page comments it presents, and once the founder has verified every one, the office settles the milestone from his verdicts.

- What changed in the tools: `milestone` gains `markers` (an optional list of the team's own page comment ids, `pc-…`), sent as the submission's `markers` (`inbox milestone --marker` on v1). A malformed id comes back as `{refused}`; another team's comment, a session on no team and an unknown id are the office's refusals, and nothing is stored.
- What a session reads afterwards: no new tool and no new rule. The settled reply is an office notice, `<office kind=notice … authority=office about=marker-verdicts>`: settled by the founder's verdicts on the markers it presents, the comment ids, and that it left his queue without an Accept and answers nothing else. It is never `kind=answer`, which only the founder's own reply is.
- Homes: "name the markers a milestone presents, so a marker verified on the page also settles the card" is said in the `markers` parameter and once in the lead's brief (`lead-protocol-v2.md`, its page comments section). That a settled milestone is no Accept is said in the notice itself.
- Cost: crew seats are unchanged (crew 1941, and 4060 with every team feature). A lead seat grows by 141 characters, the parameter: 4563 without team features (its line moves from 4,450 to 4,600) and 8350 with every one (from 8,250 to 8,400).
