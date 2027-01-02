# What the 3D office costs

How much memory, CPU and drawing the office takes in the browser, how that is measured, and what has been saved.

## Measuring

```sh
npm run build
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/world-cost.browser.mjs --out DIR
#   --ref REF     builds that commit in a temporary folder and measures it, for a before
#   --root DIR    measures another checkout that is already built
#   --views garden,forest    only those views      --scale 2    device pixel ratio (1 by default)
```

One page in an isolated scratch office with four made-up teams (16 agents, all at their stations), headless Chromium on ANGLE Metal, 1440×900. It goes through six fixed views in one visit: over the garden, at a team's stations, just outside the front door, in the forest, at the ski lift, and the garden again. The first view is also what is loaded before the founder has gone outside; the last shows what stays after a trip. Each gives a screenshot and a JSON line; `cost.json` also names the big textures.

- **textureMB, targetMB, bufferMB**: what the page has asked WebGL to allocate, less what it has deleted, counted at the calls themselves: textures with their mipmaps (the shadow map is one of them), renderbuffers, and vertex, index and uniform buffers. An estimate of what the driver holds: no padding, and not the canvas's own multisampled buffers.
- **decodedImageMB**: decoded images (`ImageBitmap`) still held in memory beside their copy on the GPU.
- **heapMB, arrayBufferMB**: JavaScript's heap and its array buffers after a forced collection. **keptArrayMB**: the part of them that is the scene's geometry and instance arrays.
- **drawCalls, triangles**: an average frame's, the shadow pass included.
- **cpuMsPerFrame, cpuMsPerSecond**: the main thread's own CPU time over 4 s, 8.5 s after the view last moved. **stillFps**: the frames drawn then.
- **downloadedMB**: every file under `/assets/` so far.

Memory, draw calls and downloads repeat from run to run. CPU does not on a busy machine: the same build has given 6.6 and 6.2 ms a frame, or 4.8 and 2.8, so only a large difference there means anything.

## Baseline

`23866bb`, 2026-12-23, before any saving. The triangles are from a second run of the same build, as the script first miscounted instanced ones:

| View | Draw calls | Triangles | Textures MB | Buffers MB | Decoded images MB | JS heap MB | Array buffers MB | CPU ms/frame | CPU ms/s | Still fps | Downloaded MB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Garden, never been outside | 653 | 331,833 | 254.1 | 3.9 | 192 | 24.6 | 17.2 | 6.2 | 107 | 17.1 | 9.6 |
| A team's stations | 529 | 300,304 | 254.1 | 4.0 | 192 | 24.9 | 17.2 | 4.2 | 73 | 17.5 | 9.6 |
| Just outside the front door | 152 | 241,304 | 254.9 | 7.9 | 240 | 26.3 | 19.0 | 3.8 | 67 | 17.8 | 11.5 |
| Forest | 47 | 151,215 | 254.5 | 7.2 | 240 | 24.4 | 16.8 | 2.8 | 14 | 4.8 | 11.5 |
| Ski lift | 52 | 129,265 | 318.7 | 8.0 | 240 | 24.5 | 16.8 | 2.8 | 50 | 18.0 | 11.5 |
| Garden again | 653 | 336,749 | 318.7 | 8.1 | 240 | 26.8 | 21.6 | 3.9 | 69 | 17.8 | 11.5 |

- Memory is the animals' textures. Each animal has three (colour, normal, roughness): 64 MB on the GPU for the eagle, the deer, the rabbit and the moose, 32 MB for the ducks and for the woodland birds, and three quarters of that again as decoded images. Geometry is small.
- The deer, rabbits and woodland birds are uploaded before the founder has gone outside: animals live within 36 m of the view, indoors too, and each herd is drawn whether or not it is in view.
- The office does not come to rest with everyone working: it draws about 17 frames a second, not 5, as the regulars at the gym and the ping pong table keep moving.

## Savings

### Animals' models only when they are about to be seen

`wilds/herd.ts` (`OnDemand`, `warm`), `Wilds.tsx` (`wantModels`), `avianWilds.ts`. The deer, rabbits, ducks and small birds no longer load with the office:

- Outside, the deer, the rabbits and the small birds load at once (they live everywhere), the ducks once one is among the animals round the view, about 30 m off.
- Indoors, a kind loads only when one of its animals is out there within 120° of the way the view faces, well past the screen's edge, so it is in by the time the view has turned to it. The low-poly stand-in draws meanwhile, as before.
- A model nobody could have seen for 5 minutes is let go, and loads again from the browser's cache.
- A model's textures go to the GPU one at a time and its shaders compile beside the page before it is first drawn.

| Garden, never been outside | Before | After |
|---|---:|---:|
| Textures on the GPU | 254.1 MB | 114.7 MB |
| Decoded images | 192 MB | 48 MB |
| Array buffers | 17.2 MB | 14.1 MB |
| Downloaded | 9.6 MB | 3.8 MB |

Outside, away from the lakes, the ducks are not there either: 10.7 MB downloaded instead of 11.5, and 216 MB of decoded images instead of 240. The other models and the frames are the same.

### The moose only near the mountain

`regions/mountain/MooseHerd.tsx`. The moose loaded as soon as the founder was outside, although the nearest lives some 270 m from the front door and none is drawn beyond 190 m. Their model now loads within 220 m of one, is let go like the others, and, having no stand-in, dissolves in over 0.6 s if it comes in late.

| Just outside the front door, and in the forest | Before | After |
|---|---:|---:|
| Decoded images | 216 MB | 168 MB |
| Downloaded | 10.7 MB | 8.9 MB |

At the lift nothing changes.

### No decoded copies once the GPU has them

`wilds/herd.ts` (`warm`). three.js keeps every texture's decoded image after uploading it, for the case that the browser loses the GPU's memory. The wild animals' images are now closed as soon as they are up (and the rabbit's roughness map, which its fur does not use, before); if the GPU's memory is lost, the animals' models load again (`OnDemand.reload`).

| Decoded images | Before | After |
|---|---:|---:|
| Front door, forest | 168 MB | 48 MB |
| Ski lift | 216 MB | 48 MB |

### The wild animals' textures at 1024 px

`scripts/blender/cervid_paint.py` (`halved`), `cervid.py`, `avian.py`. The deer's, moose's and rabbit's maps are 1024×1024 instead of 2048×2048, the ducks' and small birds' 1024×512 instead of 2048×1024. They are painted at the old size and halved last, the way the GPU makes its own next mip level, so only a view near enough to need the full size could differ. The models are rebuilt from the scripts; the eagle, which is seen close, is as it was.

| | Before | After |
|---|---:|---:|
| Textures on the GPU, front door and forest | 254.9 MB | 150.9 MB |
| Textures on the GPU, ski lift | 318.7 MB | 166.7 MB |
| Downloaded, front door | 8.9 MB | 6.3 MB |
| Downloaded, ski lift | 10.7 MB | 7.1 MB |

Old and new were rendered side by side from the founder's lens at 1.5 device pixels, at about the distance where each animal flees or nearer, and all but the rabbit again at half of that or less (the moose and the deer at 4 m, as from the chairlift): 1 step of 255 apart on average, 11 at most, but for 0.02 % of the rabbit's pixels.

### The eagle's roughness map at 1024 px

`scripts/blender/eagle.py`. Its colour and normal maps stay at 2048 px, as it is always close. Rendered from 2.2 m and 1.2 m, old and new are 0.1 steps of 255 apart on average and 7 at most.

| Every view | Before | After |
|---|---:|---:|
| Eagle's textures on the GPU | 64 MB | 48 MB |
| Eagle's decoded images | 48 MB | 36 MB |

### The eagle's decoded copies

`Bird.tsx`. The eagle's 36 MB of decoded images go too once they are on the GPU, so no model keeps any. The eagle lives as long as the page, so its images load again (from the browser's cache) when the office is left and opened anew, which makes a new renderer, and when the browser loses the GPU's memory.

## Where the CPU goes

A CPU profile of the still garden with 16 agents at work, 2026-12-23: 83 % of the main thread's time is three.js drawing the frame, about 12 % the office's own work each frame. The cost is the number of draw calls, not their triangles, so what saves CPU is fewer objects or fewer frames. One frame's calls without the shadow pass, by the component that makes them:

| | Garden | A team's stations |
|---|---:|---:|
| People (`Avatar.tsx`: `Body`, `AvatarView`, tools and accessories) | 387 | 319 |
| Jars (`Jars.tsx`) | 60 | 30 |
| Everything else | 121 | 99 |

`Body` alone is 317 and 259 of them, some 14 meshes a person.

Since 2027-01-02 everybody in the office (agents, helpers, regulars) is one draw call, plus one for their shadows when those are drawn ([PEOPLE](PEOPLE.md)); what they hold, their tags and their lamps are still drawn one by one. So the table and the shadow pass's count below are the record of their date. Measured in a made-up office of 46 agents (`PEOPLE_COST=1 node test/people-office.browser.mjs`, 1728 × 1080 at 2x), before → after, the whole view:

| | Draw calls | The page's time a second, still view |
|---|---:|---:|
| A team's room | 1,160 → 194 | 186 → 154 ms |
| The sofa | 850 → 159 | 178 → 149 ms |
| The ping pong table | 1,580 → 270 | 188 → 164 ms |

The GPU's time a frame stayed the same within the noise, 7.5 to 10 ms.

The shadow pass added 353 calls each time it is drawn, five times a second at most; 268 of them are `Body`.

### The regulars ask for frames only while in view

`Regulars.tsx`, `Gym.tsx` (`inSight`), `PingPong.tsx`. The gym's lifters and the ping pong rally asked for 20 frames a second wherever the founder looked. Now they ask only while they, or the shadow they cast, may be in view. Lifts and rallies go by the clock, so the first frame that shows them again has them where they should be; walks go by the frame, and keep their speed (1.6 m/s) at the still rate's longer steps. Agents who train or play do the same (`Avatar.tsx`). So do the lounge's pool and darts (`Games.tsx`).

| Still view, regulars out of it (two rounds) | Before | After |
|---|---:|---:|
| Garden, frames a second | 18.4, 17.7 | 6.2, 5.7 |
| Garden, main-thread CPU | 73, 100 ms/s | 29, 38 ms/s |
| A team's stations, frames a second | 18.0, 17.7 | 5.7, 5.5 |
| A team's stations, main-thread CPU | 62, 72 ms/s | 30, 31 ms/s |

Draw calls averaged over frames go up (648 to 841 in the garden), as nearly every one of the fewer frames now draws the shadows too. A test suite began on the machine during the measurement; the second round reads higher throughout.

The gym's three bars are two meshes each, the steel and the plates in their colours, instead of one a piece: 6 calls in the shadow pass instead of 17.

### Tried and left: everybody's bodies drawn one shape at a time

A trial of 2026-12-23 drew each body part's shape once for all 22 people, as instances with their own colours, while the parts themselves stayed in the scene for posing, hover and click. It looked the same (about 10 pixels of a frame differed) and drew far fewer calls, but saved little of the CPU: the parts' places are still worked out each frame. Two rounds each, still views, on top of the regulars' change:

| | Before | Trial |
|---|---:|---:|
| Garden, calls in the main pass and in the shadow pass | 567, 342 | 282, 89 |
| Garden, main-thread CPU a frame | 4.60, 6.48 ms | 4.01, 5.28 ms |
| Garden, main-thread CPU a second | 27.5, 37.2 ms | 23.0, 28.9 ms |
| A team's stations, main-thread CPU a frame | 4.17, 5.57 ms | 3.99, 5.62 ms |

It was left there: 4 to 8 ms a second in the garden is not worth a second way of drawing people.
