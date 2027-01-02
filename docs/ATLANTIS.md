# Atlantis

The largest hall of [the underwater world](UNDERWATER.md): a drowned town on two rings of land and three terraces round a hill, with a temple under a great shell, a king and a queen at the gate, and a treasure room under the hill. Code in `src/ui/world/regions/atlantis/`, its look on top of [the shared one](UNDERWATER-LOOK.md).

## Files

| File | What |
|---|---|
| `plan.ts` | The whole town as numbers, pure: rings, terraces, stairs, temple, and `PIECES`, every house, lamp, coral and broken column with its place. Metres from the hall's middle on its floor (`ORIGIN`), x east, z south, angles by `atan2(z, x)` |
| `cracks.ts` | The four cracks in the roof as the look's openings, in world metres, for the list in `deep/holes.ts`. Without imports that run, as the walls' worker reads it |
| `solids.ts` | `solidDistance(x, y, z)`: what a swimmer and the camera cannot pass. Lamps, corals and weed give way |
| `kit.ts` | Loads `models/atlantis.glb`: pieces by name, and nineteen painted stuffs as one texture array |
| `city.ts` | The town as two batches over one geometry, and which form of each piece is shown |
| `stone.ts` | The town's one material: the stuffs, and over them silt, stains and growth per pixel; windows, lamps, crystals, the pearl |
| `lamplight.ts` | The light of every lamp together, as a small map from above, for one texture read a pixel |
| `swimmers.ts` | Fish, rays and turtles, each on a closed way that the vertex shader works out from the clock |
| `glints.ts` | The glow round each lamp |
| `Draw.tsx` | Puts it together, loads and lets go, and eases the hall's clear water in over a tunnel's last metres |

## The kit

```sh
/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/atlantis.py
```

It is made by code alone (`scripts/blender/atlantis*.py`): nothing is downloaded, and the GLB is never edited by hand. The rings, terraces, stairs and temple take their measures from `plan.ts`, so run it again after changing those. Moving or adding a piece in `PIECES` needs no new kit. `--quick` leaves out how open each vertex lies, for a first look.

Each piece that stands in many places has a simple form too. A new kind needs: a maker in one of the scripts, its name in `plan.ts` (`Kind`), and its shapes in `solids.ts` if it is not to be swum through.

## Rules that keep it fast

- **No `discard` in what is whole.** One in a shader makes an Apple GPU shade everything behind everything. Only `cut` has it: the lace of the sea fans, the rims of the sand banks, and a piece in the 0.9 s it takes to change its form.
- **No `flat` varyings in a batch.** Chrome on a Mac then rewrites the indices of every single draw in it, 0.2 ms each: 100 ms for this town. Three equal corners and a rounding do the same.
- **The batches' lists go to the GPU before the frame is drawn** (`City.ready`). In the middle of it an upload breaks the GPU's work in two, 5 ms.
- The pictures are decoded off the page's thread and sent one layer a frame; the decoded ones are let go.

Nothing pops: a piece and its simple form dissolve into each other, and what grows dissolves away at 64 m.

## Checks

`node --test test/atlantis.test.ts`: everything stands in the water and on ground, the grand canal and the tunnels' mouths are free, and a swimmer gets from the balcony through the gate, up the stairs, down the temple's shaft and out by the passage, and round both canals, with the town solid.
