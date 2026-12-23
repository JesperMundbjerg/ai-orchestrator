# The office's garden

The indoor garden in the hall's middle. `planting.ts` says what grows where (pure, seeded, tested); `Garden.tsx` puts it together and draws what lives there; `garden/` draws the ground, the paving, the pond, the low plants and the trees.

## How it is built

- **One atlas** (`models/garden.glb`): a colour map with alpha and a normal map, each 1024 square, painted by `scripts/blender/garden_paint.py` and `garden_leaves.py`. The bottom quarter is four tiling grounds (grass, mulch, gravel, stone), their alpha their height; the rest is for leaves and petals. The same file holds the fountain, the cobble and the plants (`garden_plants.py`). Rebuild it, the same bytes every run (about 15 s):
  `/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/garden.py` (`-- --atlas DIR` also writes the two maps as pictures, `-- --out FILE` writes elsewhere).
- **Ground** (`garden/ground.ts`): one grid over the garden. Each corner knows how many metres it is inside a bed, gravel and paving, and its shade; the shader turns that into ragged edges, the higher ground's chips and pebbles ending among the lower one's blades. Under the usage meters the lawn is mown pale, so their rings read. The pond's raised bank is part of the same mesh.
- **Low plants** (`garden/species.ts`, `garden/plantMesh.ts`): a planting's kind becomes a species by its own seed (`KINDS` has the shares: a third of the shrubs are hydrangeas, the rest boxwood and a few copper-leaved). Sixteen shapes, 2 to about 210 triangles each, merged into one mesh: one draw call, no JavaScript a frame, no shadows cast. Petals and grass blades are painted without a colour of their own and take the plant's (`DYES`).
- **Trees and rocks** (`garden/Trees.tsx`), those round the building too: drawn by the forest's `FloraGarden` with its one model ([WILDS](WILDS.md)), at their planned height, crown and lowest leaves. It is loaded with this module, so the office opens with its trees in it. They sway on this garden's clock and cast shadows with a few triangles each.
- **Leaf edges** are cut out with alphaToCoverage, never blended, and keep their alpha out of the canvas's (the `blending` in `materials.ts`): the canvas is see-through, and the page behind it would show as pale dots along every edge.
- **Paving** (`garden/paving.ts`): stones of mixed sizes fitted together, one instanced shape. The vertex shader cuts each to its size, wears its edge and lets the joints wander by place, so neighbours still fit. Edging and stepping stones are the same shape. Tops stay within 3 cm of the floor.
- **Water**: opaque, one pass. The shader bends the view through a few small waves, reads the pebbles at the depth there, dims them with depth and lays the sky over them by angle. No reflection pass and no render target. The hall's floor lies under the garden, so the pond's depth is drawn, not dug.
- **Moves on one clock** (`TIME` in `garden/materials.ts`), read in the shaders. Nothing here asks for a frame: a still office keeps its slow rate.

## Budget

At most one colour atlas and one normal map, 1024 each (10.7 MB on the GPU with mips), and about 25 draw calls; the trees share the forest's own atlas. The usual view stays at or under 177,000 triangles, all of the office included, as it was before. Ground, paving and pond take 5 draw calls (15 before), the low plants 1, the trees and rocks at most 14 (one for each shape in sight, near and far), about 13,000 triangles of the usual view more than the plain shapes they replaced.

## Checking it

`node --test test/garden-ground.test.ts test/garden-plants.test.ts test/building.test.ts test/meters.test.ts`, and for pictures and frame cost `npm run build && PLAYWRIGHT_MODULE=… node test/garden.browser.mjs --out DIR --name after` (isolated scratch office, headless; `--root` photographs another built checkout). It also reads a frame's time until the GPU has finished it, and shimmer: how much pixels jump when the camera slides by less than one, with and without the plants. `--film` adds eight seconds of the eagle flying over the beds, every picture of it whole, to judge the shimmer in motion.
