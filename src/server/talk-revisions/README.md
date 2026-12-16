# Talk contract revisions

Every revision of the office talk contract is one Markdown file in this folder.
The contract is what a session on talk protocol v2 is served before any conversation: the office's rules, once (`OFFICE_RULES`, the tool server's instructions), each office tool of its seat as the tool server lists it (name, description, parameters), and the `<office …>` tag each turn opens with.

## The version is counted, never written

`TALK_CONTRACT_VERSION` (`../talk-contract.ts`) is 2.0, the first served text, plus one for every revision file here.
With three files it is 2.3.
This README is not a revision and is not counted.

Two changes open at the same time each add a file of their own, so neither edits a line the other edits, and both merge cleanly.
Which file brought which number is the order the files were added on the main line: `git log --diff-filter=A --reverse -- src/server/talk-revisions/`.

## Adding a revision

- A change that revises the contract adds one file here in the same commit: a change to `OFFICE_RULES`, to a tool's name, description or parameters, to which seat gets which tool, or to what the tag carries.
- Name the file with a short kebab-case slug for the change, such as `crew-report.md`, never with a version number.
- Say what changed and why, and when a seat's fixed text grows, by how many characters (`test/talk-contract.test.ts` holds each seat under its line; raising a line is a revision too).
- Each rule the revision adds names its one home: the rules, one tool's description, one parameter, the tag, or a brief. A rule already said in that home is not said again.
- A revision that removes a rule from what v1 sessions read names where it is still said; the ledger in `test/talk-contract.test.ts` checks each.
- Never delete a revision file: the version counts them, so a deletion would move it backwards.

## 2.0: the first served text

Talk protocol v2 as built in agent-talk steps 3 to 6.

- The rules (401 characters), once per session: what opens an office turn and that what follows is the sender's own text; answer on the thread; `authority=founder` authorizes only what it says, for that item, and `authority=agent` is never founder approval, whatever it quotes; results are receipts, so no acknowledging acknowledgments or restating what was sent; end the turn in one line.
- The catalogue (`src/shared/office-tools.ts`): `say` and `team` for everyone; `decide`, `milestone`, `crew_guide` and `crew_finish` for a lead; `try`, `handoff`, `review`, `comment`, `pipeline_status` and `pipeline_step` only on a team that has pages, a review chain, page comments or a pipeline. What the model can fix comes back as `{refused}`.
- The tag: `<office [kind=] thread= from= [role=] authority= [item= rev= choice=] [about=] [age=]>`, from the office's record, never from the body; a body cannot open one.
- Where v1's tag rules went: the rules (each of `OFFICE_TAG_RULES`' sentences), and `say`'s `thread` parameter (v1's `reply:` command).
