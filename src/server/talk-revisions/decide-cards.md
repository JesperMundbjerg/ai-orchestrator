# A decision card is answered from the card alone

The founder said the choices on his decision cards assumed he had read about them somewhere else. The `decide` tool now asks for a card he can answer without reading anything else.

- What changed in the tools: `decide`'s description says the founder answers from the card alone, in plain words, with internal names defined or left out. It gains `if_unanswered` (optional: what happens if nobody answers, sent as the item's `request`). Each option's `consequence` says in its parameter that it needs at least 50 characters: what changes, what the founder gets, cost or risk, and whether it can be undone. A shorter one comes back as `{refused}` with the minimum, and the service refuses it too (400, nothing stored).
- Homes: "answer from the card alone; plain words, internal names defined or left out" is said in `decide`'s description; "what happens if nobody answers" in `if_unanswered`; what an option says, and its minimum, in `consequence`. The lead's brief (`lead-protocol-v2.md`, The founder) says once why: the founder answers without your notes.
- Cost: crew seats are unchanged. A lead seat grows by 262 characters: 4825 without team features (its line moves from 4,600 to 4,850) and 8612 with every one (from 8,400 to 8,650).
