# The tunnels

What stands, hangs and grows in the tunnels under the land, in `src/ui/world/regions/tunnels/`. Their shape, swimming and loading are in [UNDERWATER.md](UNDERWATER.md), their light in [UNDERWATER-LOOK.md](UNDERWATER-LOOK.md).

## Where am I?

Each passage has a character of its own (`plan.ts`, `CHARACTER`):

| Character | Passages | What is there |
|---|---|---|
| roots | the pond's, the east lake's and the west lake's northern way in | Roots from the roof and along the walls, hanging weed |
| crystal | beach (east) to the glowing cavern | One seam that winds round the tunnel: violet, aqua, rose |
| coral | beach (west) to the grotto | Coral, sponges, sea fans, anemones |
| lights | the glowing cavern to the east fork | Stalks and anemones with lit tips |
| ruins | every way into Atlantis, the nearer the more | Arches, some fallen in, bronze lamps, paving, columns |
| bones | both steep ways down to the deep | Skeletons you swim through, a skull at the end of each |
| iron | the west lake to the deep, and the deep's end of the way to Atlantis | Ship's frames, chains, barrels, anchors, lanterns still lit |

**Signs.** Every fork, and every world's way out, has one sign for each goal, on the shortest way to it: a trident (Atlantis, amber), a jellyfish (the glowing cavern, green), a spiral (the deep, red), a sun (daylight, pale). Beads in the same colours lead in. Following one sign from fork to fork always arrives; a test checks it. At a mouth the signs are on the rim, for the two nearest worlds.

**Mouths** have a ring of broken stones, tall weed that shows from afar, lit life down the shaft, and bubbles that rise to the surface. The tall weed stands in four groves, with open water between them towards where the lake reaches furthest (`openWay`).

**Animals**: small fish that draw back from a swimmer, shrimps, and a moray in some of the niches, which slips into its hole when you come close.

## Files

| File | What |
|---|---|
| `plan.ts` | Where everything stands. Pure and seeded: it reads the caves' distance (`deep/network.ts`) and nothing else |
| `dressing.ts` | The plan as three batches (the tunnels, the mouths' rims, the animals), and the animals' movement |
| `stuff.ts` | The one material: the painted stuffs, silt and growth over them, the sway, and what shines |
| `kit.ts` | Loads `models/tunnels.glb`: one packed mesh and thirteen stuffs as one texture array |
| `bubbles.ts` | The bubbles over the mouths |
| `Draw.tsx` | Mounts it all with the walls, a slice at a time |

To change a passage, change its entry in `CHARACTER` or its part of `dress()`. To add a piece, add a function to `scripts/blender/tunnels_pieces.py` (it says how each kind is set), name it in `PIECES`, place it in the plan, and rebuild:

`/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/tunnels.py`

- **Nothing swaps.** Each kind has a distance (`reachOf`) over which it dissolves into the dark. Things that shine are seen to the end of the haze; what only the torch shows goes much sooner. Keep new pieces under about 1,000 triangles. The budget is 80,000 in a view; the heaviest of 142 tried, at the top of the east shaft, has 78,000, mostly roots.
- The rims stand in the lake's own light and fog, as the bed does. Everything else is under the shared look.
- Each lamp, sign and cluster of crystals also lights the rock round it (`lights` in the plan). The look lights with the 8 that matter most to the eye.

## Cost

- Draws: 2 in the tunnels, 4 by a mouth. Triangles in the views measured: 17,000 (ruins) to 80,000 (the pond's mouth). The model is 1.1 MB.
- GPU: 1.3 to 2.4 ms a frame on top of the walls (M1 Pro, 1728×1080, pixel ratio 1.5, in a test page on the real tunnels, with the Mac busy).
- It mounts and lets go with the tunnels' walls. The plan and the batches are worked out 3 ms at a time.

Checked by `test/tunnels.test.ts`; `window.__wilds.tunnels()` (`?wildsMeasure=1`) says how many pieces are shown.
