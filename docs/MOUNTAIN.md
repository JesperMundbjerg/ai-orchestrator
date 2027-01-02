# The land's surface: snow, rock and grass

How the ground past the office is drawn, on the ski mountain and in the meadow alike. The mountain itself (its shape, the lift, skiing) is in [WILDS.md](WILDS.md); regions and their colours are in [REGIONS.md](REGIONS.md).

## Where things are

| Path (`src/ui/world/`) | What |
|---|---|
| `wilds/terrainMesh.ts` | The surface as data, 28 bytes a vertex. Pure; the workers use it |
| `wilds/land.ts` `generate` | A near chunk: 9×9 shared vertices over the same 4 m cells as before |
| `regions/far.ts` `farMesh` | The far massif: 8 m cells, the same vertex, written the same way |
| `wilds/terrain.ts` | The one material (near and far), the chunks' shared index, `showSurface` |
| `regions/mountain/mountain.ts` `mountainGround` | How much snow, rock, groomed snow and forest floor lies at a point |

## How it works

- **Same ground, smoother light.** The triangles are exactly the ones `ground()` interpolates, so feet, skis, trees and animals meet the snow as they did. Only the light changed: each vertex carries the height function's own slope, read over ±4 m, so neighbouring chunks agree along their edge and the far mountain is lit like the near one.
- **What lies there is decided per pixel.** A vertex carries weights, not a mixed colour. The shader puts the edge of snow and rock where the weight passes a half, along a ragged, soft line. A half is also where the skis stop (`skiableSnow`).
- **Relief** is noise in world metres: drifts and wind ripples on loose snow, corduroy and the groomer's passes down the run, broken stone, a fine grain in the grass, a few sparkling crystals within some metres. There are no textures. Stone's noise is in space, not in plan, so steep faces don't smear. Snow's colour follows the land's forms only; ribs and ripples are shade.
- **No shimmer.** Each layer fades out before it gets finer than a pixel. The corduroy and the ripples fade by how fast their own phase changes per pixel. A new layer must do the same.
- **Cost.** One draw call a chunk and one for the massif, as before. Nothing runs per frame in JavaScript. The chunks share one index, and the worker's arrays become the buffers without a copy.

- **GPU.** The shader costs about 1 ms a frame more than the flat facets did, filling a 1728×1080 window at pixel ratio 1.5 (headless Chromium, ANGLE Metal, Apple GPU). Each noise layer is worked out only where it can show; keep it so, and measure (`SNOW_GPU=1`) before adding one.

## Checking

`node --test test/snow.test.ts` covers the seams, the drawn triangles against `ground()`, far against near, the corduroy and the bytes. `test/snow.browser.mjs` (build first) writes a frame at each fixed spot with its draw calls, triangles and live GPU buffer bytes. `SNOW_SKI=1`, `SNOW_VIDEO=1` (exact frames of the way down), `SNOW_CREEP=1` (flicker) and `SNOW_GPU=1` (GPU time; run it alone) add more; `WILDS_OFFICE_ROOT` points it at another build to compare with.

## The skiers

They are the world's people ([PEOPLE.md](PEOPLE.md)), all sixteen in one draw call and their shadows in another. `ski.ts` alone says where each is (`skierAt`) and what they are about to do (`stanceAt`: sitting, carving, pushing along, planting a pole, each coming and going over about a second). `skiPose.ts` turns that into a body: boots on the skis, the inner leg bent and the outer one long in a turn, hands at the poles. `test/people.test.ts` holds them to it round a whole lap.
