# The comment tool carries pictures, video, choices and the longer explanation

A fix is shown on its page comment only (`comments-show-fixes.md`), so whoever marks it must be able to put what it looks like there. The command could; the tool could not.

- What changed in the tools: `comment` gains `media` (images and videos by absolute path, each with an optional caption), `title`, `explain`, and for `ask` `options` and `recommend`. They go to the routes `inbox comment` uses, with its refusals, all said before anything is uploaded. A reply with nothing but images keeps them as plain images; anything else makes a card. A comment is marked, answered and asked on by its own team only: another team's agent is refused, by tool and by command.
- Homes: each is said in its own parameter. No rule and no brief changed.
- Cost: nothing at a Claude session's start, where the tool is read by name. The whole list grows by 489 characters on a team with page comments: crew 4619 with every feature (its line moves from 4,200 to 4,700), a lead 9451 (from 9,000 to 9,500).
