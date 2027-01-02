# The deep

The lowest and darkest of the worlds under the lakes ([UNDERWATER](UNDERWATER.md)): a broken ship on a ledge over a trench with smoking chimneys. Region `the-deep`, drawn by `src/ui/world/regions/the-deep/`; loaded as the swimmer nears it, let go after.

## Where things are

`plan.ts` is the one place for every position, in metres along the trench (`u`), across it (`v`, positive on the ship's side) and above the hall's floor (`h`). The drawing, the solids and the tests all read it. Move something there and run `node --test test/thedeep.test.ts`: it checks that the ways in are free, the wreck can be swum through and nobody gets stuck in it, things stand on the floor, and the whale clears rock and masts.

| File | What |
| --- | --- |
| `abyss.ts`, `Draw.tsx` | The whole drawing, built in slices and shown when ready; the hall's own water |
| `wreck.ts` | The ship's two parts, and from where each of their meshes is drawn |
| `floor.ts` | Chimneys, bones, lost guns and anchors, chains, boulders, the lamps along the ways out |
| `smoke.ts` | The chimneys' smoke, embers and shimmer |
| `beasts.ts`, `life.ts` | How the animals move (pure), and their drawing |
| `stuff.ts` | Materials, all through the shared look ([UNDERWATER-LOOK](UNDERWATER-LOOK.md)) |
| `solids.ts` | What stops the swimmer: the ship as a grid of distances, the rest as round bars |

The daylight the look lights the hall by is `daylight()` in `plan.ts`, listed with the other worlds' in `regions/deep/holes.ts`.

## The models

One file, `models/thedeep.glb` (about 3 MB), made without a hand-edited scene:

```sh
/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/thedeep.py
```

`thedeep_ship.py` builds the ship plank by plank, `thedeep_life.py` everything else. The same file carries the ship's solids, so a changed ship always stops the swimmer where it is drawn. `--quick` leaves out the baked shade and the solids: for looking only.

## What it may cost

At most 120 draw calls and 250,000 triangles in any view, the animal and its gear (about 50,000) included. The ship has most of them, so:

- its decks, cargo, guns and carved stern are meshes of their own, drawn only from where they can be seen (`SEEN` in `wreck.ts`);
- crabs, coins and the squid are drawn only from near, and worms, chains and boulders by stretch of the floor;
- the walls are a little coarser than the space's own (`GRAIN` in `abyss.ts`).

`test/thedeep.browser.mjs` swims through it in the built office with real keys and fails on a view over the budget. `DEEP_GPU=1` adds the GPU's own time for each view; measure with nothing else running.
