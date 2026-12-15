# Marker cards demo

A stand-in lesson page that plays the part of a FysikLab page, for the marker-cards demo and its browser test only. It is not FysikLab's
code, look or content. `lesson.html` draws its own markers from the office's status events, opens the office's card
conversation on a marker, passes its own theme tokens, and starts a planning conversation from a chapter heading.

- `run.ts` is for looking at it by hand: `npm run build && node scripts/demo-assets/marker-cards/run.ts`. It starts an
  isolated scratch office through `scripts/lib/scratch-office.ts` (temporary HOME and data, a free port that is never
  4870, no herdr, every integration off), serves the page on another port, seeds a team and the agent's first finding
  through the real CLI, and prints the URLs and the agent's next CLI lines. Ctrl-C stops only what it started.
- `test/marker-cards.browser.mjs` is the headless evidence run (screenshots, a side-by-side video, and both sides at
  390 px); `test/item-cards.browser.mjs` shows the office's own items in the same card look with these drawings.
- `scene.ts` holds what both share: the page server, the seeding, and the agent's scripted CLI lines. No model is used.

`orbit-centre.png`, `orbit-focus.png` and `orbit-centre.webm` are original drawings made by `generate.mjs` from
`orbit.js` (plain canvas, no third-party material, no downloaded fonts), covered by this repository's MIT license.
To regenerate them: `PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/demo-assets/marker-cards/generate.mjs`.
