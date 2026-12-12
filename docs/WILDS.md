# Beyond the office

Use **Front door ↗**, then W to walk out (Shift runs). Walk back through the door to return. Hold **B** anywhere for the owl's jetpack (`jetpack.ts`, `jetpackMesh.tsx`): outdoors it eases up to 27 m/s, 3× Shift (B alone flies forward), widens the view a little, and folds the pack away on release. Indoors it tops out at 13.5 m/s (1.5× Shift: the 29 m hall in about 2 s, not 1), rising smoothly to 27 m/s over the first 12 m beyond the outside wall, so the door crossing never snaps. Below the wall tops a boost takes the owl (drawn 3.2 m ahead of the view) across the outside wall only through the front door, and otherwise slides it along the wall, 0.5 m clear; inner walls, furniture and agents behave as when walking (no collision), and lifted above the walls (zoomed out to the overview) it flies freely, as walking does. B also boosts after a desk jump (it cancels the flight) and gets the owl off the chairlift, as any movement key does. The pack is built once and hidden when off; boosting asks for the pacing tier walking asks for where the owl is: 60 fps outdoors, the office's 20 fps indoors. While boosting, the eye height also reads the ground 8 m ahead and never trails more than 1 m below its target, so steep climbs don't sink the view into the hillside. Measured headless (1440×1000, ANGLE Metal): a 19 s boost from the door to the summit crosses ~21 chunks; each new row is resident within 0.1 s (about 3 m of travel, versus 128 m of margin), and frame intervals stay at 18.5 / 26 ms median / max. The building's sliding door stays open. Building is the only office: there is no layout selector, saved layout choice or founder desk. Existing furniture, garden and agent routes are unchanged.

## Budgets

- Fixed seed `0x51a7d`; 32 m square chunks, 8×8 low-poly heightfield cells. Shared world-space vertex samples and triangle-interpolated walking heights prevent cracks and floating feet.
- Chebyshev radius 4: at most **81 resident chunks**, also the entire work list. No visited cache. One worker request in flight; obsolete replies after a teleport are discarded. One small chunk per worker message/main-thread installation slice. Hidden views request no more work.
- **81 reused terrain mesh slots**, **13 InstancedMesh batches**: five near scenery kinds, three mid kinds, four animal species and water. All geometry/materials/instance buffers are fixed-capacity and disposed on resize/unmount. Three uploads terrain slots lazily as they first enter the frustum; uploaded geometry count then plateaus.
- Near 3×3 chunks: baked multi-crown oaks, tiered pines, rocks, grass and shoreline reeds. The next ring: single-crown/cone trees and simpler rocks. Far: coloured terrain only. The same inexpensive terrain grid at all distances avoids cross-LOD cracks. Fog ends at 112 m outside, before the nearest chunk edge at 128 m.
- A flat opaque water quad for each wet chunk, in one instance batch, naturally clipped by the terrain's depth. No reflection, extra render target, texture or water animation.
- At most **12 animals within 36 m**, generated from local candidates only: deer, rabbits, lake ducks and birds. They wander within their habitat, flee nearby walkers and are dropped behind them. Low-poly coloured instances have rigid local limb pivots: deer swing their legs, rabbits tuck/kick their feet and hop, ducks paddle/bob, and birds flap. A distance-driven cycle and actual movement speed feed two floats per instance to a tiny vertex shader; blocked animals plant their feet. Rabbit cadence is capped while fleeing. No skeleton, skinned mesh, per-limb draw call or per-frame geometry rebuild.
- Trees and water never animate. Animals never request motion frames, and update at most 5 Hz if the camera is still, even if office avatars keep the canvas busy. Only the player's outdoor movement/turning requests 60 fps (with the existing short linger); indoor/office motion stays 20/10/5 fps. Wildlife cannot sustain that promotion, returning indoors immediately restores office pacing, and hidden tabs render nothing. The office's drawing/shadows are hidden outside when its conservative bounds leave the camera frustum or are fully behind fog, not destroyed; indoor off-camera shadow casters remain intact.

First-version limitations: no obstacle collision/navigation was added (the previous walker also had none); lakes can be crossed at water height rather than swimming. Wildlife has no persistent history beyond the resident population. Chunk LOD changes are discrete, not cross-faded. Large-coordinate floating-origin rendering is not yet implemented.

## Checking

Pure behaviour and a fully generated 10 km resident-memory walk:

```sh
node --test test/wilds.test.ts
npm run typecheck
npm test
npm run build
```

Production-browser check:

```sh
scratch_home=$(mktemp -d)
HOME="$scratch_home" WILDS_OUTPUT="$scratch_home/artifacts/wilds" \
  node test/wilds.browser.mjs
```

It starts only a free-port scratch service with a temporary HOME/data directory, `HERDR_SOCKET_PATH=/nonexistent` and `HERDR_BIN_PATH=/usr/bin/false`, and asserts that no live agents are visible. Chromium is headless with ANGLE Metal, and both processes close in `finally`. It walks about 1 km with **real Shift+W**, samples renderer.info, CDP JS heap before/after GC, paced frame intervals and CPU frame submission times at start/middle/end, checks the still rate, and captures near/far/lake/animals/front-door screenshots in Building only. The command above sends evidence to the temporary artifact directory via `WILDS_OUTPUT`; without an override the script uses its caller HOME. Keep the temporary HOME override so no artifacts go into your real inbox data. `PLAYWRIGHT_MODULE` may point to an installed module if normal `playwright` resolution is unavailable. It does not open or modify the live inbox database or port 4870.

`?wildsMeasure=1` enables a bounded read-only `window.__wilds.read()` sample ring (including sequential per-frame samples, instance-rebuild and worker-install CPU time) and a `wilds-measure-pose` event for reproducible screenshot poses. Pose events are used only *after* the measured walk. Neither hook is active in the ordinary office view. CPU times are not GPU frame timings; intentional pacing is included in the separate frame-interval numbers.

## Smooth-walk investigation

`test/wilds-fix.browser.mjs` captures **every rendered frame over a real 1 km Shift+W walk**, not just three small windows. It polls the bounded sample ring, asserts no missing frames, and does no forced GC, screenshot or teleport during the measured kilometre. Run against a production build:

```sh
scratch_home=$(mktemp -d)
HOME="$scratch_home" PLAYWRIGHT_MODULE="$(pwd)/node_modules/playwright/index.mjs" \
  WILDS_RUN=final WILDS_VIDEO=1 node test/wilds-fix.browser.mjs
```

With the command above, evidence stays under the temporary HOME's `.review-inbox/handoffs/agent-office/wilds-fix/`: full frame traces and before/after summaries, screenshots, and timestamped animal clips. The current investigation script requires `PLAYWRIGHT_MODULE`; use the installed dependency's absolute path, not a personal checkout path. Preserve wanted artifacts before deleting the temporary HOME. The scratch-service restrictions above still apply. Post-walk checks cover all four species, looking back at the office, turning away, returning home, and the still rate. The before run used `55b9dff` with only the same measurement hooks added.

The dominant observed problem was **pacing**, not a chunk-generation stall: almost every before frame took over 33 ms, with CPU submission p95 below 1 ms. Chunk swaps, instance rebuilds, fogged far terrain and small terrain-buffer uploads did not produce long hitches in this walk. The wilds already neither cast nor receive shadows. However, the office behind the camera still contributed shadow-map submissions until the player was 112 m beyond its bounds. Frustum-gating that intact group removed those early extra draws. Fixed GPU pools and the worker/sliced installation remain unchanged rather than adding an unproven streaming rewrite.

Measured in headless Chromium 149, ANGLE Metal, **1440×1000 DPR 1**, empty Building office. Frame intervals are presentation/submission intervals; the CPU column starts in the Wilds callback and ends after rendering, not GPU duration. Main-thread installation time is summed between frames. Hardware/browser scheduling can change absolute timings; a populated office's avatar-update cost is not represented by this empty scratch office.

| Full kilometre | Before | After |
|---|---:|---:|
| Frame interval p50 / p95 / worst | 52.3 / 53.1 / 62.0 ms | 17.9 / 25.3 / 28.8 ms |
| CPU submission p95 / worst | 0.9 / 2.0 ms | 0.6 / 1.0 ms |
| Chunk-swap frame p95 / worst | 53.7 / 53.7 ms | 21.1 / 25.2 ms |
| Instance rebuild p95 / worst | 0.4 / 0.4 ms | 0.3 / 0.4 ms |
| Main-thread installation p95 / worst | 1.1 / 2.2 ms | 0.6 / 0.7 ms |
| Draw calls p95 / worst | 42 / 102 | 42 / 44 |
| Triangles p95 / worst | 53,058 / 131,330 | 53,050 / 53,618 |
| Frames over 33.3 ms | 2,122 / 2,131 | 0 / 6,015 |
| Frames over 100 ms | 0 | 0 |

Resident chunks remain 81, terrain slots 81, instance batches 13. Geometry allocation plateaus at 193 by about 225 m in both runs. Still frames remain about 202 ms; leg animation adds no draw calls. A post-walk turn at the same position, 60 m from the origin, restored the office facing it (282 calls with shadows) and culled it facing away (35 calls); reopening the office restores its indoor view as well. Final animal screenshots and timestamp-preserving MP4s cover deer, rabbit, duck and bird.

## The ski mountain

A snowy massif rises north-west of the office (summit about 146 m at (-270, 520), ~580 m away; about 25 s of flight). One chairlift runs from a base station at (-138, 200) to (-244, 456). A groomed run of about 320 m, with orange piste poles, comes back down beside it. Sixteen skiers ride up, glide off, carve S-turns down, skate into the queue and board their own chair again. A tree-free trail leads from the front door to the base, so the mountain is in view as soon as you step out.

- **Terrain** (`mountain.ts`): `onMountain` adds a smooth-max of concave cones with domain-warped ridges to the meadow height. Because it goes through the one `height()`, chunk edges, walking height, planting and the far mesh all agree. The base is raised dry, the run and the apron are calmed, snow comes from height plus the run, rock from steepness and summit crests, and forest thins out above about 40–95 m.
- **Far massif** (`massif.ts`, `massifWorker.ts`): one 8 m-cell mesh of about 14k triangles, built once in a worker the first time anyone goes outside. It is never built indoors.
- **Hand-over** (`haze.ts`): chunks draw within 124 m radial distance and the massif beyond it. The massif's depth beyond 124 m is squeezed into the sliver below the far plane, so the camera's far plane, the fog and the office's depth precision are untouched. A height-weighted haze softens high ground with distance but never whites it out.
- **Lift and skiers** (`ski.ts`, pure): every chair and skier is a function of `performance.now()`, so nothing accumulates and there is nothing to catch up on after being out of view. Towers are raised until every span clears the snow by 7 m (3.35 m at the stations).
- **Riding the lift** (`ride.ts`, pure; `liftRide.ts`; `Ski.tsx`; `Player.tsx`):
  - Outdoors, a click on a chair or on the lift's towers and stations puts the founder's owl on a chair going up with a seat no skier takes. That is the chair clicked if it can be ridden, otherwise the one nearest the point clicked, and always with at least 15 m of line left. A drag of more than 6 px is still a look, not a click. The cable is too thin to hit, so it does not count.
  - The ride is fixed when it starts: which chair, which side, where on the loop and when. The seat is worked out every frame from the same `SkiArea.gripAt` loop as the chairs, so the owl stays on its chair. A tab hidden for minutes still ends the ride at the top.
  - While riding, the camera stands back from the owl along the view and never goes into the snow, so dragging to look around keeps the owl on its seat. The view moves at the outdoor rate.
  - Any movement control (W/A/S/D, the arrows, Q/E, Shift, B) and any jump to a place (a panel, Front door) gets the owl off where it is. It then eases down to its usual height over the ground below, using the walking height, so never under the snow.
  - At the top station the owl steps off by itself at the unload point, the seat at the station floor.
  - The ride adds no draw calls and no per-frame allocations. The office chunk only gets `liftRide.ts` (the shared handle), and the ride logic stays in the lazily loaded wilds chunk.
  - `test/ride.test.ts` covers boarding, staying on the chair and the top. With `?wildsMeasure=1`, `__wilds.boardable()` gives the screen point of a chair that can be boarded, and `__wilds.ski().riding` says whether the owl is on the lift.
- **Skiing down** (`descent.ts`, pure; `liftRide.ts`; `Ski.tsx`; `Player.tsx`):
  - A pair of red skis, sized for the owl, stands upright in the snow at the top station, 3.2 m straight on up the line from the unload point, so it is in the middle of the view as the owl steps off the lift, just above its head, and 1.2 m clear of the chairs swinging round the bull wheel.
  - Outdoors, a click on the pair (same rules as the lift: a drag of more than 6 px is a look) puts the skis on the owl's feet. The owl stands a moment, turning to face down, glides off and carves S-turns down the groomed run with the skiers' own carve (`SkiArea.carve`), then runs out to a stop beside the base station, south of the queue. Lift up, then skis down, then a click on a chair at the bottom chain without a step between.
  - The descent is fixed when it starts and every pose is a function of time, like the lift ride: a tab hidden for minutes still ends at the bottom. The skis sit on the drawn snow (`ground`, the chunk triangles), pitched with the slope and leaning into each turn.
  - Keeping out of the skiers' way: the skiers carve at most 8 m either side of the centreline and meet on it at the top and the bottom. The owl skis its own lane 11.5 m out on the run's outer side (north-east at the top, south at the bottom: away from the lift line and the queue) with smaller turns, glides from the pair straight into that lane and stops in it. Its push-off moment (0.6–3 s), pace and turn phase are then picked from 24 candidates, each checked against all sixteen skiers from push-off to the stop, keeping the one furthest from any skier on the snow (riders on chairs don't count). Over a full lift cycle of start times the skiing owl is never closer than 3.7 m to a skier; standing at the pair it may see one step off the chair 3.2 m away. The pick takes under 10 ms, once, on the click.
  - The camera follows as on the lift: it stands back from the owl along the view, and turns with the run (not with each turn), so a drag to look around keeps its offset. Where standing back would put the camera in the snow (looking back up, or on the steepest pitches), the view tilts down round the owl instead of lifting the owl off its skis. Skiing asks for the outdoor 60 fps tier.
  - Any movement control (W/A/S/D, the arrows, Q/E, Shift, B), any jump to a place, or a click on a chair takes the skis off where the owl is; it eases to its usual height. At the bottom the owl stops and the skis come off by themselves. The same pair is back at the top the moment it comes off: it is one mesh that moves from the top station to the owl's feet and back.
  - `test/descent.test.ts` covers the pair's place, the start at the pair after the lift, the stop at the bottom however late, staying on the snow, the S-turns, no jumps, the lane on the piste, the clearance from the skiers over a whole lift cycle, and that the skiers are unchanged. With `?wildsMeasure=1`, `__wilds.skis()` gives the waiting pair's screen point, and `__wilds.ski()` adds `skiing`, the `descent` picked and the skis' `worn` pose.
- **Drawing** (`Ski.tsx`, `skiShapes.ts`): at most 8 draw calls. They are the massif, the lift structure, the cable, 26 instanced chairs, three instanced skier poses (carve, stand, sit) of 16 each, and the founder's pair of skis (frustum-culled, so it costs a call only in view); unused instances get a zero matrix. There are no per-frame allocations.
- **Pacing**:
  - Indoors, or with the tab hidden, the group is invisible and the frame callback returns at once.
  - Outdoors, a 5 km probe frustum gates each part. The massif needs to be in view; the lift needs to be in view within 1,200 m; the chairs and skiers need to be in view within 420 m.
  - Only moving chairs and skiers call `pace.moved()`, and they ask for the normal 20 fps tier, never the 60 fps flight tier.

To check it, run `WILDS_SKI=1 node test/wilds.browser.mjs` with the same scratch-office environment as above. It measures before the founder goes outside, at the door, at the mountain and after returning, and saves screenshots, `measurements.json` and a webm video. `WILDS_SKI=baseline` with `WILDS_OFFICE_ROOT` set to an extracted older build gives before-numbers.

Measured in headless Chromium, ANGLE Metal, 1440×1000, empty office. Each value is the median, with the maximum in brackets; frame interval and CPU are median / p95.

| Pose | Before (`adcda83`): calls · triangles | After: calls · triangles | After: frame interval · CPU |
|---|---:|---:|---:|
| Indoors, opening view | 108 (265) · 149k | 108 (265) · 147k | 53.4 / 55.4 · 1.3 / 1.8 ms |
| Indoors at the front door | 93 (250) · 122k | 93 (250) · 120k | 53.5 / 54.5 · 1.2 / 1.8 ms |
| Outside the door, facing the mountain | 57 · 67k | 64 · 103k | 53.7 / 54.3 · 1.2 / 1.7 ms |
| Outside the door, facing away | 66 · 68k | 66 · 66k | 53.1 / 54.4 · 1.1 / 1.7 ms |
| At the base station | 44 · 26k | 51 · 72k | 53.3 / 55.5 · 0.9 / 1.1 ms |
| Beside the lift line / wide view of the area | — | 53 · 57k / 56 · 77k | 53.6 / 55.0 · 1.0 / 1.2 ms |
| Indoors again after the visit | — | 93 (250) · 120k, nothing of the mountain drawn | 53.5 / 54.6 · 1.1 / 1.5 ms |

Indoor draw calls and pacing are unchanged. The ~2k fewer triangles indoors are the trees the door trail removed from the view through the windows.

To check skiing down, run `WILDS_SKI=down node test/wilds.browser.mjs` with the same scratch-office environment. It measures fixed poses at the top station (as the lift lets you off), mid-run and at the bottom. It then rides the lift up from the base by a real click on a chair, clicks the waiting skis, and follows the owl to the bottom. Every 100 ms it checks that the skis are on the snow, the camera is out of it, and how near the nearest skier on the snow is. It then puts the skis on again, takes them off with W, and records a webm of a descent. `WILDS_SKI=down-baseline` with `WILDS_OFFICE_ROOT` measures only the fixed poses, for before-numbers.

Measured the same way as the table above (`489275c` before). Descending samples renderer.info and the last frame every 100 ms for the whole 63 s descent.

| Pose | Before: calls · triangles | After: calls · triangles | After: frame interval · CPU |
|---|---:|---:|---:|
| Top station, as the lift lets you off (the pair in view) | 51 · 52.2k | 52 · 52.3k | 53.3 / 55.3 · 0.8 / 2.5 ms |
| Mid-run / bottom, fixed poses (the pair out of view) | 56 · 59.8k / 54 · 73.2k | 56 · 59.8k / 54 · 73.2k | 53.2 / 55.3 · 0.8 / 2.2 ms |
| Descending, start to stop (median, p95, max) | — | 52, 57, 58 · 59k, 73k, 74k | 20.1 / 27.2 · 2.2 / 2.7 ms |

The pair adds one draw call and 144 triangles, and only while it is in view. Descending runs at the outdoor 60 fps tier, as walking and boosting do (18.5 / 26 ms there). Its calls stay within the outdoor poses' range. In that run the owl's nearest skier on the snow was 8.6 m away. The skis were never under the snow, the camera stayed at least 0.6 m above it, and the owl stopped 20 m from the base station.
