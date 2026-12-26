---
name: release
description: Release the office's own code from dev to main - open or update the one release PR with a text the founder learns the code from, and stay until its checks are green. Never merges.
---

One PR takes everything `dev` has to `main`. `npm run release` does what has to be exact; you write the text. Merging is
the founder's: never merge, never push `main`, never commit anything for a release.

## 1. See what is new

`npm run release` shows the range, the files by area, what is deleted, and an open PR. When it stops or says there is
nothing to release, tell the founder that in one sentence and end.

Keep the `dev:` commit it prints. You write about that commit, and release that commit, also when `dev` moves on meanwhile.

## 2. Read it

Read the diffs, not only the commit messages (`git log`, `git diff`, `git show`): a message says what was meant, the diff
what was done. For a large range, let a research subagent read an area each, and open the files you will name yourself.

## 3. Write the text

Write it to a `.md` file in your team's notes folder. The reader is the founder. They know the office by using it, not its
code, and want a feeling for what goes on in the code. So plain words, a code word explained when it first comes, short.
In this order:

1. **What you will notice.** What looks or works differently, one line each, most noticeable first. When it is nothing,
   say so.
2. **In the code.** One short part for each area that changed: how messages reach agents, the 3D office, the database.
   Name it by what it does, then its folder. Say what changed and why, in two to four sentences. Then the two or three
   files worth opening, each a link to the exact place and one line on what to look for there. Small changes go together
   in one last line.
3. **Risks.** Database migrations (`src/server/schema/`: what changes in the data, and that going back needs the backup),
   security (what the office accepts, runs, opens or sends), deletions, changed settings or packages. "None found" for
   each of the first three when so.
4. **Tested, and not tested.** What the checks cover, what someone looked at by hand, and what nobody has tried.
5. **Unfinished.** What is started and not done, or known not to work.

**Write it as if anyone can read it**, whatever the repository is set to; the title too. So none of these:

- personal data, or anything about what is in the founder's other projects;
- quotes from conversations, messages or cards: say what changed and why in your own words;
- screenshots of the real office, or paths into a home folder;
- secrets, or logs that could hold them: name the failed check and link it.

A security weakness that is not repaired yet goes to the founder directly, never into the PR, not even as a hint under
Risks or Unfinished. Read the text once more for all of this before you open the PR, and before each update: GitHub keeps
earlier versions of the text.

No list of every commit. No claim you have not read in the diff or a record: "not known" is an answer. Link files as
`npm run release` shows (`…/blob/<the dev commit>/PATH#L10`); a link to a file that is not there is refused.

The title is one line: what this release is, by its two or three largest changes.

## 4. Open it

`npm run release -- open --dev <the dev commit> --title "…" --body <the file>`. The same command updates an open PR. When
it stops, its last lines say what to do; never go around it with `git push` or `gh`.

## 5. Stay until the checks are green

`npm run release -- checks`, in the background with a timeout of two hours: it ends when they have finished.

- **Green:** put the result under "Tested", run the `open` command once more (this only updates the text), and tell the
  founder in one or two sentences, with the PR's link, that it is theirs to merge.
- **Failed:** send the lead of the Agent office team (Clara) the check's name, its link and the end of its log as the
  command shows it. Repair nothing yourself. Tell the founder in one sentence that the PR waits, and for what. When the
  repair is on `dev`, start again at step 1: the same PR is updated.
