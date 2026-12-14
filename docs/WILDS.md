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
  - The owl sits on the seat facing the way the chair goes (see **The owl's pose** below).
  - `test/ride.test.ts` covers boarding, staying on the chair and the top. With `?wildsMeasure=1`, `__wilds.boardable()` gives the screen point of a chair that can be boarded and that a click there reaches first (not the station in front of it), and `__wilds.ski().riding` says whether the owl is on the lift.
- **Skiing down** (`descent.ts`, pure; `liftRide.ts`; `Ski.tsx`; `Player.tsx`):
  - A pair of red skis, sized for the owl, stands upright in the snow at the top station, 3.2 m straight on up the line from the unload point, so it is in the middle of the view as the owl steps off the lift, just above its head, and 1.2 m clear of the chairs swinging round the bull wheel.
  - Outdoors, a click on the pair (same rules as the lift: a drag of more than 6 px is a look) puts the skis on the eagle's feet, standing at the pair and pointing straight down the run's first heading, and from that moment the founder steers it with **A** and **D** (`steer.ts`, pure) down the groomed run to a stop beside the base station, south of the queue. There is no scripted push-off and no glide: nothing turns it or moves it but the keys and gravity along its skis (standing still, a key pivots it). Before this it stood a moment, turned itself to face down and glided off on a scripted curve to the top of a lane 11.5 m out on the run's outer side, unless a key cut that short. Lift up, then skis down, then a click on a chair at the bottom chain without a step between.
  - **Steering**: A turns the skis left and D right, as the eagle faces down the hill (left and right on screen from the default ski camera, which looks over its back). Holding a key keeps carving the turn at up to 1.2 rad/s (0.8 rad/s pivoting at a standstill), easing into it over 0.2 s; let go, the turn eases out over 0.35 s and the skis keep the heading they were left at. The skis carve: they go where they point, never sideways. The eagle leans into the turn by the carve's own sideways pull (up to 0.85 rad), the pose's existing lean.
  - **Speed**: gravity along the skis, read from the drawn snow (`ground`, over 2 m, so the apron's few-centimetre bumps don't stop it), less the snow's friction, the air's drag and what a carve scrubs off. Pointing down the fall line speeds the eagle up; turning across it slows it; held round to point back up, it stops. Pointed back up the hill it never climbs on its own: standing still it only pivots, and moving uphill it slows every step. Hands off down the run it tops out at about 9.5 m/s; on the lower run 5–7 m/s. **The minimum push**: pointing anywhere from straight down the run to straight across it, the eagle is always pushed on to at least 1.5 m/s (`V_MIN`, 1.2 m/s² from standing) wherever gravity alone would slow it more (gentle or bumpy off-piste snow, across the hill, just up after a crash), so it is never stuck there. Pointed back up the hill there is no push: it slows to a stop and stays there until A or D turns it, as before. The push never overrides an edge's stop or the run-out's brake, and against an obstacle only its part past the obstacle counts (next section). The founder asked for it after skis got stuck after a crash ("there should be a minimum downforce anywhere"); measured, they got stuck pointing across gentle snow, where friction beat gravity: 28 of 200 one-minute random-key runs stood still at least 3 s that way, and none of 120 after the push. Pointing across the hill, the push can carry the eagle a little up a bump or across a slope that rises slightly, at its slow pace, until it turns or reaches an edge's stop. On the level apron, pointing down the run, it skates along at up to 3.2 m/s (only where the snow is within half a degree of level).
  - **Hands off**: the skis go straight. The heading is kept in the world, not against the run's centreline, and only A and D change it: no S-turns, and no straightening down the run. The eagle sets off from the pair pointing straight down the run's first heading and holds it. Nothing turns the skis without a key. The run bends under them (about 0.85 rad left over its first 130 m, back 0.35 rad, then about 1.5 rad round to the base over its last 60 m), so a founder who never touches A or D runs straight to the right side 45 to 55 m down and stops there (next item), about 10 s after clicking in. Before this the skis straightened down the run and fell back into S-turns hands off (`4a14996`).
  - **Bounds without walls**: the groomed band is 17.5 m either side of the centreline. Within 3.5 m of either side, skis pointing out of the band brake evenly to a stop 0.5 m inside it (gravity no longer pushes them on), and the eagle stands there until A or D points it back in; then gravity takes it on. The edge never turns the skis (the founder's choice, `ski-straight-edge`: stop at the edge rather than be steered round it). It never passes 17.5 m. Sliding aside from a skier, round the top station and the run-out's braking also move or slow the eagle and leave its heading as it was. From 175 m down to 255 m the band's left side moves across to 9 m right of the centreline, guiding the eagle to finish in its own lane, south of the skiers' line and the queue. 14 m before the run's end it brakes evenly to a stop within 6 m, its skis pointing the way they came in, and the skis come off by themselves. Standing still hands off for 1.6 s on the last 44 m (the flat apron) also ends the descent there. The left side moving in counts as an edge at its own angle (up to about 0.46 rad from the centreline's heading where it moves fastest): skis pointing left of that line stop at it too.
  - **The top station**: steering from the pair starts 11.5 m above the run's own start, so the run's frame carries on straight up its first heading to 13 m above it (the pair's level; the eagle never climbs on its own, so it never gets higher). The bull wheel, with the chairs swinging round it at knee height, and the line's first 6 m below it, where they still hang low, are kept 3.6 m clear: steered into them, the eagle slides round. The pair is 4.25 m from them; past 6 m down the line the seats are 2.4 m or more above the snow, over the eagle's head.
  - **Skiers**: within 8 m of a skier on the snow (now, or where both will be 0.6 s on) the eagle slides aside across the run, away from the skier, at up to 8 m/s. If a skier closes faster than that (one steered straight into), it is pushed straight back out to 3 m at that step: nudged aside, never through. From the pair on this is all that keeps it clear of them, a skier stepping off at the unload point 3.2 m away included. The skiers never notice: their motion is the same pure function of time as before, and the descent only reads it.
  - **Time**: the descent is fixed by the moment the skis go on and the keys held. Steering is stepped in fixed steps of 1/120 s of the skiers' clock (`stepRun`: state and steer to the next state), so the frame rate never changes the path; each frame takes the steps that fit and draws between the last two (1/120 s behind). A tab hidden mid-run pauses the descent: on its return it goes on from where it was, with the skiers where they are by then.
  - The camera follows as before: it stands back from the eagle along the view, and turns with the skis' heading smoothed over 0.8 s, so a carve doesn't whip the view and a drag to look around keeps its offset. Where standing back would put the camera in the snow (looking back up, or on the steepest pitches), the view tilts down round the eagle instead of lifting it off its skis. Skiing asks for the outdoor 60 fps tier.
  - Any other movement control (W/S, the arrows, Q/E, Shift, B), any jump to a place, or a click on a chair takes the skis off where the eagle is; it eases to its usual height. Walking and flying, A and D strafe as always. The pair at the top station hides while the eagle wears its own (drawn with the eagle, below), and is back the moment they come off; the same when they were put on elsewhere (**Putting the skis on anywhere**, below). The Controls help says "on skis A D steer, any other key takes them off".
  - `test/steer.test.ts` covers the steering: A and D turning opposite ways on screen, the turn easing out when let go and the heading then holding exactly, hands off setting off down the run's first heading and keeping its heading in the world everywhere, at the edges and beside skiers too, over a lift cycle of starts, and stopping at the first edge it points out of; at an edge an even brake to a stop just inside it, standing there hands off, and going on once pointed back in, speed down the fall line and across it, stopping pointed back up, never climbing on its own pointed up the hill, the minimum push from standing anywhere on the run pointed down or across it, staying on the run held hard left or right for a minute, never overlapping a skier over a lift cycle of starts with random keys, the skis going on at the pair, standing, pointing down the run's first heading, and A or D from that moment or a second or so later turning them its way with no jump, steering from the pair round the top station and the skiers and down to the bottom, stopping beside the base station clear of the queue, the same path at 30, 60, 120 and 144 fps, a hidden tab pausing, and a step being pure. Tests that need the bottom steer down the run afterwards as the founder would, towards the middle of the band a few metres on: hands off, skis stop at the first edge they point out of, or wherever they point back up the hill. `test/descent.test.ts` covers the pair's place, the start at the pair after the lift (steering from that moment), the stop at the bottom, staying on the snow, no jumps, the clearance from the skiers over a whole lift cycle, hands off and steered, and that the skiers are unchanged. With `?wildsMeasure=1`, `__wilds.skis()` gives the waiting pair's screen point, and `__wilds.ski()` adds `skiing`, the `descent` picked, the steered state `run` (`u` down the run, `s` across it, `a`, `v`) and the skis' `worn` pose.
- **Drawing** (`Ski.tsx`, `skiShapes.ts`): at most 8 draw calls. They are the massif, the lift structure, the cable, 26 instanced chairs, three instanced skier poses (carve, stand, sit) of 16 each, and the waiting pair of skis (frustum-culled, so it costs a call only in view, and hidden while worn); unused instances get a zero matrix. There are no per-frame allocations.
- **The eagle** (`models/eagle.glb`, made by `scripts/blender/eagle.py`; `eagleRig.ts`; `Bird.tsx`): the founder is a bald eagle, modelled for realism in Blender from reference photos (kept with their sources and licences outside the repo; no photo pixels are in the model, its textures are painted procedurally by `scripts/blender/eagle_paint.py`). A flat-topped white head with a heavy brow ridge over pale yellow eyes (glossy, a clear coat), a big yellow hooked beak with its cere and nostrils, a white hood ending in a ragged edge on the dark brown body; layered contour feathers on the body (cards over a lofted shell), broad wings with rows of coverts, 13 secondaries, 4 tertials and 10 primaries fingered at the tip, an alula, a white wedge tail of 12 rectrices with its coverts, feathered "trousers", yellow scaled feet and black talons. One skinned mesh, three materials (plumage, alpha-cut double-sided feather cards, eyes), 22.4k triangles, base colour, normal and roughness maps at 2048 px (WebP), 1.94 MB.
  - Regenerate it with `/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/eagle.py --` (headless, about 30 s): it writes `src/ui/world/models/eagle.glb`, the same bytes every run (a fixed seed). `-- --out file.glb` writes elsewhere; `-- --render DIR` also renders studio views with Cycles (`EAGLE_VIEWS`, `EAGLE_SAMPLES`). The script's joint positions (`HIP`, `KNEE`, `ANKLE`, `SHOULDER`, `ELBOW`, `WRIST`, `NECK_BASE`, `HEAD_PIVOT`, `TAIL_BASE`) must match `owlPose.ts`; `test/eagle-model.test.ts` checks that.
  - The rig: `body`, `neck`, `head`, `tail` with six `rectrix` bones a side; per wing `upperarm`, `forearm`, `hand` and a bone per primary, secondary and tertial; per leg `thigh`, `shin`, `foot` as free bones the pose places from its hip, knee and ankle. `eagleRig.ts` (pure) poses them from the `OwlPose` each frame, writing only bone transforms: each turn is given in the eagle's rest axes and the left side mirrors the right. The head holds itself level in the bird's frame whatever the body does (`nod`, `HEAD_LEVEL`), and turns (`look`): seated, it looks slowly about; on skis, a little into the turn. The tail lifts and fans (`tail`, `fan`); flying, the primaries spread their fingers on the downstroke and close as the wrist sweeps back.
  - Loading: `Bird.tsx` loads the model with three's `GLTFLoader` (no new dependency) in a top-level await, so the office's lazy chunk resolves only once the eagle is in: the office opens with the eagle in it and never draws a frame without it ("Opening the office…" shows meanwhile). If it cannot load, the office opens without the bird and logs why. Each mount gets its own skeleton (`SkeletonUtils.clone`); the geometry and textures are shared.
  - The usage meters' feeder birds (`Meters.tsx`) are not this eagle and keep their own sparrow, blue tit and robin look: small songbirds at a seed feeder, two instanced draws for every feeder together. Their code and cost are unchanged.
- **The eagle's pose** (`owlPose.ts`, pure, its name kept from the owl; `eagleRig.ts`; `Bird.tsx`; `Player.tsx`): the bird blends between flying, sitting and skiing. In older text in this file "the owl" is the founder's bird. Each weight eases in and out (`settle`, the same at any frame rate), so boarding, getting off by a movement key or a jump, the top station, clicking into the skis and taking them off never snap; the bird also glides the last few metres onto the seat or its skis. While on the chair or the skis it keeps its usual size whatever the zoom, so zooming in gives a close-up.
  - Flying: the body pitched nose-up by `BODY_PITCH` plus the flight's lean, wings flown as `flightPose` says, the feet drawn up back under the tail, toes closed, as an eagle carries them.
  - Sitting: wings folded and still along its flanks, the primaries lying back over the tail; sitting back (`SIT_LEAN`) with the tail lifted along the seat; the rump resting on the seat (within a few mm; nothing of it sinks into the seat or reaches the seat back), in from the chair's outer side, the trousered thighs along the seat, knees just past its front edge and the yellow feet hanging and swinging a little, a gentle sway, the head turning slowly. The chair casts no shadow, so neither does the seated eagle.
  - Skiing: wings folded the same way and held a little out from the flanks, tipping into the turn for balance; knees bent forward, a skier's crouch, sinking deeper and leaning with the skis into each carve as the skiers do. The legs stretch down into a white ski boot on each foot (red power strap, dark buckles; the foot is drawn into the boot), standing in the binding (toe and heel pieces, brake) of its own red ski. The skis lie on the snow along the fall line and across it (`SkiPose.pitch`, `.bank`, `.rise` read the snow under their tips, tails and outer edges), parallel, tilted onto their edges by a third of the lean, a ski's width and more apart; on a hard carve across a steep slope the eagle crouches (`stance`) so the lower foot still reaches its ski. The two-bone legs are solved every frame (`knee`) from hip to boot.
  - Drawing: the eagle is one skinned mesh, three draw calls (plumage, feather cards, eyes); the boots and skis (`owlShapes.ts`) are two instanced meshes, hidden until worn; the ground shadow's three soft lobes are one mesh, anchored to the body, tail and wing bones. Raycast is off on all of it (clicks pass through the bird), and it is never frustum-culled (a skinned bird's rest bounds say nothing of its pose). Flying: 4 calls (the eagle and its shadow); seated, 3; on skis, 6 (boots, skis and the shadow; the waiting pair's call is gone). No per-frame allocations: the pose writes into its own objects, and the rig into the bones'.
  - `test/owl-pose.test.ts` poses the committed model with the runtime's own rig and skins it on the CPU as the GPU does (`test/eagle.fixture.ts`). It covers the easing, flight unchanged at weight zero (wings spread, feet under the tail), the wing beat, the face level in every pose and the seated look about, the seated pose on the seat (the rump resting on it; nothing sinks into the seat or reaches the seat back; wings folded close in and below the shoulders; legs and feet over its edge), the boots exactly on their bindings and over their skis, each foot inside its boot with the shank reaching it, the wings held a little out on skis, parallel skis, the skis on the snow all the way down a descent, the knee solver and no allocation. `test/eagle-model.test.ts` checks the GLB: within budget (3 MB, textures at most 2048 px, 40k triangles, three primitives), its materials, every bone the rig drives, joints where `owlPose.ts` puts them, and its skin weights.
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

To check that the skis go straight, run `WILDS_SKI=straight node test/wilds.browser.mjs` with the same scratch-office environment. It clicks the skis at the top station twice in fresh recorded pages: once hands off until it has stood 4 s at the edge it stops at, once with A for 1 s, D for 2 s and A for 1 s (3, 7 and 12 s after steering starts), then steered down the run to the bottom. Each run saves a webm, a frame every 1.5 s and `steering.json` (the steered state every 100 ms), and asserts that with no key held the heading never changed; hands off, that the eagle set off pointing down the run's first heading and stopped at an edge still pointing that way; with the keys, that they turned the skis and it reached the bottom.

To check skiing down, run `WILDS_SKI=down node test/wilds.browser.mjs` with the same scratch-office environment. It checks the Controls help mentions steering, and measures fixed poses at the top station (as the lift lets you off), mid-run and at the bottom. It then rides the lift up from the base by a real click on a chair, clicks the waiting skis, and steers the eagle to the bottom with real A and D from 1.5 s after the click, just under way from the pair (A for 0.8 s, then D, A, D for 1.6 s each, so each swings the skis past straight down; then steered down the run as the founder would). It asserts steering began at the click, that each key swung the skis its way and moved the eagle across the run its way, and that it arrives; it shoots the first A from the pair, a left and a right carve from the default ski camera, and the stop at the bottom. Every 100 ms it checks that the skis are on the snow, the camera is out of it, and how near the nearest skier on the snow is. It then puts the skis on again, takes them off with W, and records a webm of a steered descent. The lift ride is sampled the same way, every 100 ms for the whole ride. Two more short webms show the owl up close, with screenshots: boarding a chair (mid-blend), seated from behind and the side and up close, getting off with W (mid-blend); clicking into the skis (mid-blend), boots, bindings and skis up close, carving from behind and the side and up close, and taking them off with W (mid-blend). `WILDS_OWL=0` leaves those two out, to measure the ride and descent of an older build with `WILDS_OFFICE_ROOT`; `WILDS_SKI=down-baseline` measures only the fixed poses.

Measured the same way as the table above (`489275c` before). Descending samples renderer.info and the last frame every 100 ms for the whole 63 s descent.

| Pose | Before: calls · triangles | After: calls · triangles | After: frame interval · CPU |
|---|---:|---:|---:|
| Top station, as the lift lets you off (the pair in view) | 51 · 52.2k | 52 · 52.3k | 53.3 / 55.3 · 0.8 / 2.5 ms |
| Mid-run / bottom, fixed poses (the pair out of view) | 56 · 59.8k / 54 · 73.2k | 56 · 59.8k / 54 · 73.2k | 53.2 / 55.3 · 0.8 / 2.2 ms |
| Descending, start to stop (median, p95, max) | — | 52, 57, 58 · 59k, 73k, 74k | 20.1 / 27.2 · 2.2 / 2.7 ms |

The pair adds one draw call and 144 triangles, and only while it is in view. Descending runs at the outdoor 60 fps tier, as walking and boosting do (18.5 / 26 ms there). Its calls stay within the outdoor poses' range. In that run the owl's nearest skier on the snow was 8.6 m away. The skis were never under the snow, the camera stayed at least 0.6 m above it, and the owl stopped 20 m from the base station.

The owl's pose (sitting, boots and its own skis), measured the same way against `2d240f0` (`WILDS_OWL=0` with `WILDS_OFFICE_ROOT` for before). The lift ride is sampled every 100 ms for the whole ride, like the descent. Values are median / p95 / max calls · median triangles · frame interval median / p95 · CPU median / p95.

| Pose | Before | After |
|---|---:|---:|
| Top station / mid-run / bottom, fixed poses (owl flying) | 52 · 56 · 54 calls | 54 · 58 · 56 calls (+0.2k triangles) |
| Riding the lift, boarding to the top | 50 / 54 / 55 · 52.6k · 20.9 / 28.1 · 2.4 / 4.4 ms | 50 / 53 / 56 · 54.8k · 21.3 / 28.7 · 2.6 / 4.4 ms |
| At the top after the lift, the skis waiting | 52 · 52.2k · 53.3 / 56.7 · 0.7 / 3.2 ms | 53 · 52.4k · 53.4 / 55.6 · 0.8 / 2.4 ms |
| Descending, start to stop | 52 / 57 / 58 · 58.7k · 21.7 / 28.4 · 2.8 / 4.4 ms | 54 / 59 / 60 · 59.1k · 21.4 / 28.3 · 2.5 / 4.2 ms |

Flying, the owl's legs and feet cost 2 calls; seated, the same 2 (the chairs hide the difference in the ride's median); on skis its legs, boots and skis cost 3, less the waiting pair's 1 now hidden. Frame times are unchanged within run-to-run noise. In that run the skis were never under the snow (the gap's minimum was 0.0 m), the camera stayed 0.6 m above it, the nearest skier was 8.6 m away, and the owl stopped 20 m from the base station.

The eagle-owl (`owlShapes.ts`), measured against `f96a3c8` with `test/owl-look.browser.mjs` (the same scratch-office environment; `WILDS_OFFICE_ROOT` for before). Per pose: renderer.info every 100 ms (median, with the maximum in brackets), the owl's own visible meshes, and frame interval / CPU median / p95 of the last 40 paced frames. It also saves the close-ups (face on, three-quarter, side, behind with the jetpack, by turning the drawn owl to face the camera from a test-only frame callback) and the in-app views: flying indoors at the default camera, the jetpack on, flying outdoors, seated on the lift and skiing.

| Pose | Before: owl calls · triangles | After: owl calls · triangles | Scene calls · triangles, before → after | Frame interval · CPU, before → after (ms) |
|---|---:|---:|---:|---:|
| Indoors, opening view, flying | 10 · 1,310 | 7 · 3,678 | 110 (269) · 147.2k → 107 (266) · 149.5k | 53.9 / 57.3 · 1.3 / 4.6 → 53.6 / 56.3 · 1.2 / 3.6 |
| Indoors, boosting (jetpack on) | 15 · 1,542 | 12 · 3,910 | — | — |
| Outdoors past the lawn, flying | 10 · 1,310 | 7 · 3,678 | 66 (225) · 103.2k → 63 (222) · 105.6k | 53.3 / 56.6 · 1.0 / 4.0 → 53.8 / 57.6 · 1.0 / 4.8 |
| Riding the lift | 10 · 1,310 | 8 · 4,216 | 51 (52) · 61.5k → 49 (50) · 64.4k | 18.7 / 26.0 · 0.8 / 0.9 → 19.2 / 25.4 · 0.7 / 2.9 |
| Descending on skis | 11 · 1,606 | 10 · 4,390 | 50 (51) · 51.9k → 49 (50) · 54.7k | 19.1 / 28.2 · 0.6 / 2.5 → 19.1 / 25.7 · 0.7 / 2.4 |

Three fewer calls flying (the shadow lobes are one mesh, the tucked legs and feet are not drawn), two fewer seated (and no invisible shadow), one fewer on skis; the head is the one new mesh. The owl's triangles rise by about 2.4k flying (the body 1.3k, the head 1.2k, both wings with their tips 1.2k), about 1.6% of the indoor scene. Frame interval and CPU stay within run-to-run noise (single p95 CPU spikes move either way between runs).

The bald eagle (`models/eagle.glb`), measured against `96be9b2` (the eagle-owl) with `test/owl-look.browser.mjs` the same way. The script now also saves the eagle flying outdoors from below, and two night views. The office has no night: for those it dims the scene's own sky and lights to moonlight from the page, test-only, then puts them back.

| Pose | Before: owl calls · triangles | After: eagle calls · triangles | Scene calls · triangles, before → after | Frame interval · CPU, before → after (ms) |
|---|---:|---:|---:|---:|
| Indoors, opening view, flying | 7 · 3,678 | 4 · 22,432 | 107 (266) · 149.5k → 104 (263) · 168.3k | 52.6 / 53.3 · 1.0 / 1.4 → 52.6 / 54.0 · 1.2 / 1.7 |
| Indoors, boosting (jetpack on) | 12 · 3,910 | 9 · 22,664 | — | — |
| Outdoors past the lawn, flying | 7 · 3,678 | 4 · 22,432 | 63 (222) · 105.6k → 60 (219) · 124.3k | 52.7 / 53.9 · 1.1 / 1.6 → 52.8 / 53.6 · 1.2 / 1.6 |
| Riding the lift | 8 · 4,216 | 3 · 22,426 | 49 (50) · 64.4k → 42 (45) · 78.3k | 18.4 / 25.4 · 1.0 / 1.3 → 18.8 / 25.7 · 1.1 / 1.2 |
| Descending on skis | 10 · 4,390 | 6 · 23,048 | 49 (50) · 54.7k → 45 (46) · 73.4k | 18.2 / 26.0 · 0.9 / 1.2 → 18.6 / 26.3 · 1.1 / 1.3 |

Three fewer calls flying and boosting, five fewer seated, four fewer on skis: the eagle is one skinned mesh of three materials where the owl had a mesh per part. It draws about 18.8k more triangles, 11% of the indoor scene. Skinning runs on the GPU; the CPU poses 82 bones a frame, about 0.1 to 0.2 ms of frame CPU. Frame intervals stay within 0.4 ms of before (the tiers pace them). The model is 1,936,488 bytes, emitted as its own asset that the office's chunk loads, so `dist` grew by 1.9 MB (1864 → 3800 KB). `GLTFLoader` and `SkeletonUtils` add 45 kB to the `three` chunk (749.8 → 795.2 kB, 204.7 kB gzipped); `WorldView` is unchanged (423.1 → 423.3 kB).


### Steering the skis with A and D

Measured the same way (`WILDS_SKI=down`, headless Chromium, ANGLE Metal, 1440×1000 DPR 1; `c81084f` before). Before, the descent is the scripted one, hands off; after, it is steered with real A and D (left, right, left, right, 1.2–1.8 s each) and then hands off to the stop. Descending samples renderer.info and the last frame every 100 ms from the skis going on to the stop.

| Descending | Before | After |
| --- | --- | --- |
| Draw calls p50 / p95 / max | 49 / 54 / 55 | 49 / 54 / 56 |
| Triangles p50 | 80.6k | 81.2k |
| Frame interval p50 / p95 / worst | 20.2 / 27.3 / 29.9 ms | 20.1 / 27.7 / 31.3 ms |
| Frame CPU p50 / p95 / worst | 2.5 / 3.7 / 10.5 ms | 2.2 / 3.9 / 7.0 ms |
| Skis on to stop | 63.2 s | 76.6 s |
| Nearest skier on the snow | 8.68 m | 2.93 m (steered across the run) |
| Camera above the snow, least | 0.60 m | 0.60 m |
| Stop from the base station | 20.3 m | 20.6 m |

Steering adds no draw calls or meshes; its fixed 1/120 s steps cost about 13 µs each in Node (two a frame at 60 fps, about 0.03 ms; most of it reading the 16 skiers twice a step). Frame intervals and CPU stay within run-to-run noise. In the measured run A turned the skis 1.32 and 1.29 rad left and carried the eagle 10.6 and 7.4 m left across the run; D turned them 1.59 and 1.69 rad right and carried it 9.1 m right each time; it reached 8.0 m/s.

Steering from the pair (A 1.5 s after the click, while the eagle still stood or glided off; then D, A, D and hands off), measured the same way, before the glide was taken out: steering began 1.59 s after the click, 3.5 s before the top of the lane. Descending calls 49 / 54 / 57, 80.8k triangles, frame interval 21.0 / 28.0 / 31.7 ms, frame CPU 2.4 / 4.2 / 13.7 ms (one CPU spike; an earlier run had 14.8 ms and 67 ms once each, and other runs none, so they look like scheduling rather than the steering). Each key swung the skis 1.55–2.28 rad its way; the eagle went 8.2 m left on the first A, 6.2 and 7.2 m right on the two Ds; the second A carried it only 0.8 m, with a skier alongside. 82 s from the click to the stop, 20.5 m from the base station, the nearest skier 5.3 m, the camera at least 0.60 m above the snow.

### Off the piste

The founder wanted "more obstacles I can crash into": an off-piste that is less normal. It opens off the groomed run's **right** side (looking down), from 62 m to 190 m down the run, away from the lift and the skiers, who keep to the groomed band. From 78 m to 130 m it is 40 m wide past the band; above that it opens over 16 m, and below 130 m it funnels back onto the run over 60 m. Where it doesn't open, the run's edges are as they were: the skis stop at the edge they point out of and wait for A or D. Its outer side and the funnel stop the eagle the same way (`steer.rightAt`, which is `mountain.outerAt`).

- **The snow** (`mountain.ts`): ungroomed (`offPisteWeight`, 4 m soft sides), with ±0.5 m bumps over about 7 m. The world's own trees and rocks are kept out of it (`clearOfRuns`), so the only things standing in it are its own obstacles.
- **The obstacles** (`offPiste.ts`): 78 fixed ones on a jittered 5 m lattice: 36 pines, 24 rocks and 18 stumps, each a plan circle (pine trunk-and-branches 1.05 m, rock 1.1 m, stump 0.32 m, scaled 0.7–1.35). They stay 3.5 m clear of the groomed band (the way in is open) and 1.5 m inside the outer side, with at least 1.2 m between any two, so there is always a line through. They are one merged mesh (`skiShapes.offPisteObstacles`), snow on their tops, frustum-culled: one draw call when in view.
- **Hitting one** (`steer.ts`): the eagle is a 0.45 m circle (`EAGLE_R`), tested each 1/120 s step against an 8 m grid (`offPiste.touching`, no allocation). It never goes into an obstacle: it is held at its side. Straight at it faster than 3 m/s (`CRASH_V`, the speed into it) is a **crash**. The eagle stops dead, falls over onto its side, downhill, with a puff of snow, lies there, and gets up after 1.8 s (`FALL`) where it fell, skis on, its heading as it was. While down, no key does anything. Up again, the minimum push takes it on: a little off the obstacle's middle it slides round it (aimed 5% of the contact distance off its middle, it is clear in 4 to 7 s; 15% off, 2 to 3.5 s; 30% off, about 1.5 s) and on. Pointed squarely at it, the push is all into the obstacle and it stands against it until A or D turn it off; then it goes on. Slower than `CRASH_V`, or glancing, there is no fall: it is held at the side and keeps only the speed that carries it past, so a glancing touch slides round. The founder chose this ("Fall and get up", `offpiste-crash`) over the skis coming off or bouncing off.
- **Drawn** (`descent.runPose`): the fall is a roll onto the side (1.3 rad) and a twist, eased in over 0.3 s and out over 0.6 s. The eagle is lifted while it lies so its skis rest on their edges, never in the snow (`test/owl-pose.test.ts`). The puff is 10 instanced snow clods for 1.1 s after a crash: one more draw call, only then.

Checks: `node --test test/offpiste.test.ts` (the zone, the obstacles' placement, `touching`, crashes and getting up, slow and glancing touches, the outer side and the funnel, random keys never into an obstacle or past a side and never standing still hands off but at an edge's stop or against an obstacle, the minimum push from standing anywhere on its rough snow, getting up after a crash pointed at, 15% and 30% off an obstacle's middle, the same crashes at 30, 60 or 144 fps). `test/ski-pilot.fixture.ts` steers as a careful founder would: round obstacles, off one it stands against, downhill on the bumps. Careless, it skis into them.

Measured with `WILDS_SKI=offpiste` (headless Chromium, ANGLE Metal, 1280×720 DPR 1), and `WILDS_SKI=offpiste-baseline WILDS_OFFICE_ROOT=<built 67ac289>` for before, at the same fixed poses:

| Pose | Before (67ac289) | After |
| --- | ---: | ---: |
| Top station (off-piste out of view) | 51 | 51 |
| Over the off-piste from the run | 40 | 41 |
| Over the off-piste from inside it | 42 | 43 |

The obstacles add one draw call where they are in view, and the puff one more for the 1.1 s after a crash. In the recorded run (skis clicked at the top station, carelessly at the trees, then carefully through and back onto the run), the eagle crashed into a pine at 8.8 m/s 84 m down the run, lay there, and was moving again 2.4 s later. On the way through, with ~100 ms between the script's reads and its keys, it crashed five more times. It was back on the run 205 m down after 72 s. Draw calls while skiing were 52 / 58 / 61 (p50 / p95 / max), along a route that has the forest and the off-piste in view.

### Putting the skis on anywhere

The founder asked for a button to put the skis on wherever the eagle is on the mountain, so it doesn't have to fly to the pair first.

- **The button** (`WorldView.tsx`, `SkisHere`): **Put on skis** shows on screen just under the eagle, but only while the eagle is on the mountain: on foot or flying over the ski area, not on its skis and not on the lift. It sits where the eye already is, and the toolbar never shifts as it comes and goes. **K** does the same (it was free in the office; the Controls help lists it). The button is hidden indoors, at the base station and lift base, on the lift, while skiing and during an Areas jump. Only the button re-renders as the eagle moves: it reads a snapshot (`liftRide.skisSnapshot`) that changes only when the button would.
- **Where it goes on** (`anywhere.ts`, pure: `skiSpot`). It goes on on the snow right below the eagle, if that is skiable snow. Skiable snow is the groomed band and the off-piste, 1 m inside their sides (`INSIDE`), from the pair's level at the top (`U_TOP`) down to the top of the flat apron (`START_LAST`, 30 m above the run-out). It must be clear of the top station's bull wheel and low chairs, and of every off-piste obstacle. Over anything else (forest, rock, the lift line, just past an edge, an obstacle, the station keep-out) the skis go on at the nearest skiable snow, as long as that is within 25 m (`REACH`). Further away, the eagle is not on the mountain and there is no button. **The choice: nearest snow, not a disabled button.** The founder asked not to have to fly to the skis, and a disabled button over a tree or a rock would mean flying again. The tooltip says when the skis will go on somewhere else, and how far ("at the nearest skiable snow, 14 m away").
- **Which way they point**: they point the eagle's current facing, as long as the snow falls that way by at least 0.08 (`FALLS`, about 4.6°). The founder picks the line by looking down it. Facing up or across the hill, where the eagle would only stand there, they point down the fall line instead. On the flat they point down the run.
- **The start** (`descent.descendHere`, `steer.startOn`, `steer.runFrom`): the descent starts at that spot in the run's frame. The eagle stands there and steers from that moment, by the same rules as from the pair: the heading holds hands off, only A and D turn it, the edges stop it, and the off-piste, crashes, skiers and the run-out work as before. `runFrom` maps any plan point on the run, the off-piste or above the start to (u, s) and back to within 0.1 mm. The eagle glides down onto its skis from up to 40 m (`LAND_FAR`, against the pair's 12 m), so from high up it lands on the snow below rather than appearing there.
- **The pair**: there is one pair of skis. Put on anywhere, the pair at the top station is the pair on the eagle's feet, so it hides there, as when it is clicked. Taken off (any other key, the bottom, Areas, Front door, a chair), they are back at the top station. Clicking the pair works as before, from `descend` (`from: null`).
- **Cost**: no draw calls, meshes or per-frame allocations. Each outdoor frame, `skiSpot` runs once for the eagle's position, about 17 µs in Node. Outside a plan box round the ski area it returns at once.

Checks: `node --test test/anywhere.test.ts` covers:
- the frame's round trip;
- every spot on a 4 m plan grid over the ski area being skiable, within reach, and unmoved where the eagle is already over skiable snow;
- mid-mountain on the run, beside it (on at its edge), and 40 m off it (none);
- every obstacle (on just clear of it) and the bull wheel (just out of its keep-out);
- no spot at the office, front door, lift base or base station, and one at the mountain's view and the pair;
- facing kept when downhill, and the fall line when facing up;
- standing at the spot, the 40 m landing glide, and the heading held hands off to a stop;
- steered on to the bottom from mid-run and the off-piste;
- random keys never into an obstacle or past a side;
- a crash and getting up after a start in the off-piste;
- the same path at 30, 60 and 144 fps;
- the pair's start unchanged.

`WILDS_SKI=anywhere node test/wilds.browser.mjs`, with the same scratch-office environment, records two webms with frames and `anywhere.json`:
- **Mid-mountain**: there is no button indoors. From 30 m down the run, real Shift+W flies the eagle on until it is 100 m down. In the recorded run that took 9.9 s and ended in the off-piste, 31 m right of the centreline. The button shows ("Put on skis K", "right below you"). K puts the skis on exactly there (moved 0 m), standing, pointing the way the eagle faced, and with no button while skiing. The pair is gone from the top station. Hands off for 2.5 s the heading held. Then the pilot (`test/ski-pilot.fixture.ts`) steered it through the off-piste (1 crash) to the bottom in 61 s, at up to 9.3 m/s, with draw calls of 53 / 57 / 59 (p50 / p95 / max).
- **Beside the run**: hovering high (lift 0.55) over the lift line, 13 m past the run's left side and 150 m down, the button says "at the nearest skiable snow, 14 m away". A real click lands the eagle on the run's left side, 1 m in (frames at 0.15–3 s show the glide down). W takes the skis off and the button is back. At the lift base there is no button; on a chair going up there is none, and K does nothing.

## Areas

**Areas ▾**, beside **Front door ↗** in the office's toolbar, takes the eagle to a named place. The places are one list of data in `areas.ts` (`AREAS`): an id, a label, a one-line hint and where to stand and look. Adding an area is one more line there; `AreasMenu.tsx` lists whatever is in it.

- **The office**: the opening view at the clearing.
- **Front door**: 2.5 m inside the open door, facing out, as the Front door button has always done. The button stays, and goes the same way as the menu does.
- **The mountain**: the top station, where the founder's skis stand waiting. One click on them and the eagle skis down. The view stands 5 m down the line and 14 m out to its right, clear of the chairs swinging round the bull wheel. It looks across the slope at the skis, with the station and the lift beside them.
- **Lift base**: the bottom station from beside the queue. One click on a chair rides up.

**Getting there** (`Player.tsx`): a place within 60 m (`FLY_FAR`) is flown to, as before (1.1 s). A place further away is a jump instead. A flight that long would cross hills and walls faster than the land is drawn. For a jump:
1. The view fades to the sky's colour (200 ms).
2. The eagle is put there at the usual zoom, facing the place's way, off the lift or its skis.
3. The view fades back in once the land there is drawn: all 81 resident chunks round it and the far massif.

The wilds load lazily, and the massif is built only once someone is outside, so the first trip waits for both. The office chunk doesn't import the wilds, so it finds them by their scene names: `Wilds — bounded landscape` and `Ski mountain — far massif`. If either name changes, `landReady` in `Player.tsx` has to change with it. Whatever happens, the view comes back after 8 s. A jump into the office waits for nothing. Any other jump to a place cuts a jump short (a lead coming over, a panel's Go): it flies from where the eagle is.

**Using it**:
- It is a menu button. Enter, Space or the down arrow opens it on the first place, and the up arrow on the last. The arrows, Home and End move, Enter picks, and Escape or Tab closes. The keys it handles stop there, so the arrows don't also fly the eagle and Escape doesn't also close a panel.
- At phone width (≤600 px) the toolbar wraps, and the places open as a sheet the toolbar's width.
- It is disabled only during a jump. On the lift or on skis it works, as Front door does: any jump to a place gets the eagle off where it is. That makes it the quickest way back to the office from the mountain.

**Checking**: `test/areas.test.ts` covers the list and the places:
- the front door inside the door, looking out;
- the skis straight ahead of the mountain's view, 8–16 m away, clear of the line and the bull wheel, on snow;
- the bottom station ahead of the lift base, off the lift line and the run;
- flying near places and jumping far ones.

`WILDS_AREAS=1 node test/wilds.browser.mjs` (the same scratch-office environment as above) checks the menu in headless Chromium:
- Fresh page at 1440×1000, before the wilds have loaded. By keyboard: the menu opens on the first place, Escape closes it, and the arrows don't move the eagle. Enter on The mountain shows the view again only once all 81 chunks and the massif are drawn. A real click on the skis then skis down.
- While skiing, by mouse: Lift base. The skis come off, and a real click on a chair rides up.
- Front door from the lift gets the eagle off, inside the door.
- The office from the door flies, with no fade.
- At 390×844 by touch: the menu fits on screen and the mountain arrives.

It saves `areas-menu`, `arrive-mountain`, `mountain-skiing`, `arrive-lift-base`, `arrive-front-door`, `areas-menu-phone` and `arrive-mountain-phone` screenshots and `areas.json`. Measured there, from the choice to the view coming back: 0.80 s to the mountain on the first trip (the massif built meanwhile), 0.33 s to the lift base, 0.31 s back to the front door, 0.82 s to the mountain at phone width. The menu and the jump add no draw calls. The waiting asks for no faster frames: the view keeps the 20 fps motion tier it always has while the eagle hovers (the worker's chunk messages pump themselves, not the frames), and the outdoor 60 fps tier starts only once the founder moves.
