# Founder answers

Agent-talk step 9. A founder's reply on an item reaches a session on talk v2 as one typed turn, and the session answers on the item with `say`.

- What changed in the turn: `<office kind=answer thread= from=founder authority=founder item= rev= choice=>` and the founder's own words, and nothing else. The founder's words on an item still open (Discuss) are a message on the item: the same tag without `kind`. v1's paragraph around them goes: the request's title and key (the tag's `item` and `rev`), "Decision: …" (`choice`), "The founder is waiting on the card for your answer. Answer on the item: inbox reply KEY", "Add --interim … add --settles …" and "The founder's answer: it authorizes only what it says. Submit a new item for anything new." That was 237 to 523 characters on every answer.
- What changed in the tools: an item has a thread, and `say` on it answers on the item as `inbox reply` does. `say` gains `interim` and `settles`. `settles` is still refused for a try, a milestone or a pipeline approval, whose Accept is the founder's to give.
- Homes: "it authorizes only what it says, for that item" is the rules; "answer on the item" is the rules' "Answer one with say(thread)"; `interim` and `settles` are said by those parameters. The ledger in `test/talk-contract.test.ts` maps each v1 sentence to these.
- Cost: every seat's fixed text grows by 188 characters (the two parameters). A crew seat without team features reads 2017, so its line moves from 2,000 to 2,100. Every other seat stays under its line.
