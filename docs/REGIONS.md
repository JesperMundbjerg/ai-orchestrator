# Regions

The world past the office is a meadow (`src/ui/world/wilds/land.ts`) with **regions** laid over it. A region is one self-contained module: its bounds, its share of the terrain (height, colour, snow, scenery rules, where deer and rabbits may go), its far mesh, its drawing and animation, its entries in the Areas menu and its budget. The registry (`src/ui/world/regions/index.ts`, `WORLD`) lists them. The one `height()`, chunk generation, far meshes and the Areas menu all read from it. On the land there are three: the office, the hub at the origin, the ski mountain, and the beach-volleyball courts on the lake behind the office. Under it lie the tunnels between the lakes and three worlds (`regions/deep/`, [UNDERWATER.md](UNDERWATER.md)); these have no terrain, and load by the way to swim there (`along` in `regions/draw.ts`), not by distance on the map.

Read [WILDS.md](WILDS.md) for the landscape, its budgets and the mountain itself, and [ARCHITECTURE.md](ARCHITECTURE.md) for where the world sits in the app.

## Where things are

| Path | What |
|---|---|
| `regions/types.ts` | The interface: `Region`, `Terrain`, `Far`, `Budget`, `Area`, `Bounds`, `Candidate` |
| `regions/registry.ts` | `createRegistry`: the static checks, the spatial lookup and the composition of terrain |
| `regions/index.ts` | `WORLD`, the world's regions in order. Adding a region is one line here |
| `regions/draw.ts` | The regions' drawings by id. Only the lazily loaded wilds import it |
| `regions/cost.ts` | What a drawing costs at most, counted from its scene root |
| `regions/place.ts` | `look` and `toward`, for Areas entries |
| `regions/far.ts`, `farWorker.ts` | A region's far mesh (`Region.far`), and the worker that builds it off-thread |
| `regions/<slug>/region.ts`, `Draw.tsx` | One region: its pure definition, and its drawing. A large region keeps its other files beside them (the mountain, below) |
| `regions/_template/` | A small region to copy (not registered), with `test/region-template.test.ts` |
| `test/regions.test.ts`, `region-contract.fixture.ts` | The registry's tests, and the contract every registered region is checked against |
| `test/regions.browser.mjs` | Frames at fixed camera spots (before/after), and each region's drawing against its budget |

All paths under `regions/` are in `src/ui/world/`.

## How the world is composed

- **Height**: `height(x, z)` is the meadow there (low hills, flat under the office's lawn), then every region whose bounds hold the point, in the registry's order: `h = region.terrain.height(x, z, h)`. Chunks, walking and planting heights, animals, the skiers and the far meshes all read this one function, so they always agree.
- **Colour**: each facet starts as moss, or sand near the water, and every region holding its centre mixes its own colour in, in order.
- **Snow**: the most any region holding the point says. No grass or reeds where it is over 0.5.
- **Scenery**: the ground offers 80 spots a chunk: 16 trees on a jittered lattice, 8 rocks and 56 grass tufts or reeds. It drops those near the office, under water, and grass or reeds on snow. Then every region holding a spot may keep it out, or change its kind or size (the mountain: pines only and bigger rocks high up, trees thinning out with height, nothing on the runs, a clear trail from the front door). The kinds are the wilds' fixed batches. A region's own objects (the mountain's off-piste obstacles) belong in its drawing.
- **Lookup**: generating a chunk asks the registry once for the regions overlapping it (`WORLD.inChunk`) and only asks those, for every vertex, facet and spot. A single point (`height()` from anywhere else) uses a 256 m grid (`WORLD.near`), with no allocation. Every hook is called only where the region's bounds hold the point.

## The interface, field by field

`Region` (`regions/types.ts`):

| Field | Meaning |
|---|---|
| `id` | A slug, unique; also its folder, `regions/<id>/`. |
| `name` | For people: docs, logs, errors. |
| `bounds` | `{ minX, maxX, minZ, maxZ }` in world metres, closed. Outside it nothing of the region is asked. |
| `terrain?` | Its share of the terrain (below). Without it the region adds none, like the office. |
| `far?` | Its far mesh, if it must be seen beyond the resident chunks. |
| `areas` | Its Areas entries, in order. It may be empty. |
| `budget` | The most its drawing may cost: `{ calls, triangles, instances }`. |
| `scene?` | `{ root, ready? }`: the scene object holding all of its drawing (the budget is measured there), and the objects that must be drawn before a jump anywhere outdoors fades back in (`landReady` in `Player.tsx`; a mesh once it has geometry). Name in `ready` only what is seen from everywhere and built as soon as the founder is outside, such as a far mesh. |

`Terrain`: every hook is optional, pure, and called per vertex or per spot.

| Hook | Meaning |
|---|---|
| `height(x, z, below, office)` | The height here, given `below` (the meadow plus every earlier region). Return `below` where you add nothing. |
| `color(out, x, z, y, steep)` | Mix your bare ground's colour into `out[0..2]` (linear RGB, already the colour below) for a vertex here, `steep` its rise over run. Snow, rock, groomed snow and forest floor go in `out[3..6]`, 0 to 1 each, and are drawn per pixel ([MOUNTAIN.md](MOUNTAIN.md)). Return false and leave `out` alone where you add nothing. |
| `snow(x, z, y)` | Snow cover, 0 to 1. |
| `scenery(c, office)` | `c` is a `Candidate` (`kind`, `x`, `y`, `z`, `size`, `yaw`, and `chance`, a seeded random in [0, 1) for thinning). Return false to keep it out, or change `c.kind` / `c.size`. |
| `grazers(kind, x, z)` | Optional. Return false to keep deer and rabbits (`kind`) off this point: none is placed there (`wilds/animals.ts` `populate`) and none steps onto it (`stepAnimals`). Every region holding the point must allow it (`WORLD.grazers`). Without it, animals are as they always were. |

`office` is the building's plan rectangle, which grows with the number of teams. Use it only for rules about the hub, such as the mountain's trail from the front door (`office.maxZ`).

`Far`: `bounds` (the box the mesh spans), `cell` (metres), `drop` (lowered by this so it meets the chunks from below at the hand-over) and `covers(x, z)` (draw a cell with a corner here). `regions/far.ts` `farMesh(region, office)` builds it from the world's height and colours, with positions relative to its bounds' (minX, 0, minZ) corner: place the mesh there. The drawing asks `regions/farWorker.ts` for it once, off-thread (`postMessage({ office, region: id })`). The drawing shows it beyond `HAND_OVER` (124 m) with a `hazed(material, "far")` material.

`Budget`: `calls`, `triangles` (each instance counted, at full capacity) and `instances` (the capacity of its instanced meshes), with everything of it in view at once.

`Area`: `id` (unique in the world), `label`, `hint` (one short line: what you can do there) and `place(office)` → `{ pos: [x, z], yaw, pitch?, lift? }`. Yaw 0 looks to −z. `look(from, to, pitch)` builds one.

`Drawing` (`regions/draw.ts`): `id`, `Draw` (a component mounted under the wilds, given `office`) and `measure?`, its part of the opt-in `?wildsMeasure=1` hook, merged into `window.__wilds`.

## Rules

1. **Pure terrain.** Terrain hooks are deterministic functions of their arguments. No `Math.random`, `Date` or `performance.now`, no state kept between calls, and no allocation: they run per vertex, in the land worker, in the far-mesh worker and on the main thread. For randomness, use a seeded integer hash with a salt of your own (`hash(x, z, salt)` in `land.ts`, or your own as `mountain.ts` has), so your noise doesn't follow the meadow's.
2. **Coordinates and seed.** World metres from the office's centre. y is up, the front door faces +z, and the mountain stands at −x, +z (its summit at (−270, 520)). The seed is fixed (`SEED` in `land.ts`), and chunks are 32 m with 8×8 cells. Build meshes relative to a point of your own (such as your bounds' corner) and place the mesh there, rather than baking large world coordinates into vertex buffers. Floating origin will then only have to move `mesh.position` (see below). The mountain's `Ski.tsx` builds everything round its bounds' corner and places its root there, and the template does the same round its centre. Keep the rules and clicks in world metres: raycast hits come back in world space.
3. **Bounds and edges.** Keep them tight: every chunk that overlaps them asks your hooks for every vertex. Whatever you do must fade to nothing at the edge. On the edge, `height` is exactly `below` and `color` leaves `out` alone, so there is no seam. Snow stays at 0.5 or under there, so grass doesn't stop in a straight line. `test/region-contract.fixture.ts` checks this along all four edges.
4. **Overlap and blending.** Regions may overlap. They blend in the registry's order: each is laid over every one before it, and receives their result as `below`. Choose how you lay yourself over: add (`below + bump * w`), raise to at least a level (a smooth max), or flatten towards a level (`below + (level - below) * w`, like the mountain's base area). Here `w` is your own weight, falling to 0 at your edge. Colours mix over what is there, in order. Snow takes the most. For scenery, every region holding a spot must accept it, and a later region sees what an earlier one made of it. Check what you overlap with `WORLD.overlapping(bounds)`.
5. **A declared budget.** Declare what your drawing costs at most. Build everything once, in fixed-capacity buffers and instanced meshes, and dispose of it on unmount. Nothing is allocated per frame. Hide the drawing and do no work indoors (`away(office, x, z) <= 4`), with the tab hidden, and when it is far away or out of the frustum. Call `usePace()?.moved(now)` only while something of yours visibly moves; that asks for the normal 20 fps tier, never the 60 fps flight tier. The office's indoor pacing and the inbox must never pay for a region.
6. **A headless check.** Add a camera spot for your region to `SPOTS` in `test/regions.browser.mjs`. Run it before and after your change, compare the frames, and see the budget assertion pass (below).
7. **An Areas entry.** Give at least one place inside your bounds, with a hint that says what you can do there. The menu lists entries in the registry's order. A place further than 60 m from the view is a jump behind a short fade, not a flight.
8. **Pure definition, separate drawing.** `region.ts` must not import three.js, React or any drawing code. The land worker, the far-mesh worker and the office's chunk all import the registry. The drawing goes in `Draw.tsx`, listed in `regions/draw.ts`.

## Adding a region in 6 steps

The worked example registers the template knoll, a heather hill with a ring of standing stones east of the office, as `knoll`.

1. **Copy the template.**
   ```sh
   cp -r src/ui/world/regions/_template src/ui/world/regions/knoll
   cp test/region-template.test.ts test/region-knoll.test.ts
   ```
   In both, rename `template` to `knoll`: the id, the exported constant, the Areas entry's id, the scene root's name ("Knoll") and the imports (`../src/ui/world/regions/knoll/region.ts`).
2. **Place it and shape it.** Set `CENTRE`, `REACH` and `RISE`. Make sure nothing else is there, or that you mean to lay yourself over it: `WORLD.overlapping(knoll.bounds)` should list only the regions you expect. Write the terrain hooks. The template's `weight` falls smoothly to 0 at `REACH`, and every hook is scaled by it, so the edge rules hold by construction.
   ```ts
   height: (x, z, below) => below + RISE * weight(x, z),
   scenery: (c) => !((c.kind === "pine" || c.kind === "oak") && Math.hypot(c.x - CENTRE.x, c.z - CENTRE.z) < RING + 6),
   ```
3. **Draw it.** `Draw.tsx` builds one instanced mesh of 12 stones on `height()` once, names its group after `scene.root`, hides it indoors and beyond `NEAR`, and never asks for frames, because the stones don't move. List it in `regions/draw.ts`:
   ```ts
   import { Draw as KnollDraw } from "./knoll/Draw.tsx";
   // …
   { id: "knoll", Draw: KnollDraw },
   ```
4. **Register it.** Add it to `WORLD` in `regions/index.ts`, after the regions it may lie over:
   ```ts
   export const WORLD = createRegistry([office, mountain, knoll]);
   ```
   Its entry appears in the Areas menu ("The knoll") with nothing else to change. `test/regions.test.ts` now checks it against the contract with every other region. Add it to the lists of registered ids there and of Areas entries in `test/areas.test.ts`. Leave the before/after comparison alone: it skips what your region touches. Your copied test switches to the world itself once the region is registered.
5. **Declare its budget.** Build, add a spot for it to `SPOTS` in `test/regions.browser.mjs`, run it, and read `regions` in its output. Declare at least what it measured. For the knoll that is 1 call, 144 triangles and 12 instances.
6. **Check it.** `npm run typecheck`, `npm test` and `npm run build`. Then run the headless frames and budgets (below) and look at your spot's frame. Describe the new region in [WILDS.md](WILDS.md).

### Why a template folder, not a `new-region` script

The template is compiled by `npm run typecheck` and its test runs in `npm test`, so it can't drift from the interface without failing. A generator script would only save a rename, would need tests of its own, and would hide the code an agent should read anyway. Registering stays a deliberate, one-line edit to `regions/index.ts` and `regions/draw.ts`.

## Checking

```sh
node --test test/regions.test.ts test/region-template.test.ts
npm run typecheck && npm test && npm run build
```

`test/regions.test.ts`:
- **No visible change**: every chunk over the mountain's bounds and two beyond, the office and far away, generated for three office sizes, is byte for byte what the composition before the registry made (`test/land-before.fixture.ts`). The same holds for 40,000 heights, the mountain's bounds' edges and the far massif. The test skips chunks and points that any newer region touches, so it stays valid.
- Lookup by chunk and by point.
- Blending order, where overlapping regions give different results in different orders.
- Unknown areas and regions, and the registrations it refuses.
- The budgets.
- Every registered region against the contract.

Headless, with the scratch-office rules of [AGENTS.md](../AGENTS.md) (`test/regions.browser.mjs` starts its own):

```sh
npm run build
scratch_home=$(mktemp -d)
HOME="$scratch_home" REGIONS_OUTPUT="$scratch_home/after" node test/regions.browser.mjs
# the same with WILDS_OFFICE_ROOT=<a built checkout of the base> and REGIONS_OUTPUT=…/before, then:
REGIONS_COMPARE="$scratch_home/before,$scratch_home/after" REGIONS_OUTPUT="$scratch_home/diff" node test/regions.browser.mjs
```

The script stands at each spot on Playwright's fake clock, paused and stepped the same way in every run, so skiers, chairs and animals are where they were in the other run. It writes a frame per spot and `frames.json`, and asserts that each region's drawing (`window.__wilds.regions()`: what its scene root costs at most, beside what it declares) is within its budget. The compare mode writes a diff image per spot, with changed pixels in red, and `compare.json`. The eagle you fly as differs between any two runs, even of the same build, so judge the rest. `WILDS_SKI=1 node test/wilds.browser.mjs` checks the budgets too. With a temporary HOME, Playwright may need `PLAYWRIGHT_BROWSERS_PATH` (its browser cache) and `PLAYWRIGHT_MODULE` (an installed `playwright/index.mjs`).

## How the next steps fit

- **Lazy loading of code and models per region.** The pure definition (bounds, areas, budget, terrain) is apart from the drawing, and only the wilds import the drawings (`regions/draw.ts`). Lazy loading turns each entry there into `nearby(id, () => import("./<slug>/Draw.tsx"), hooks)`, mounted once the camera nears the region's bounds (the beach does so today). Its models load with its drawing. If terrain code ever grows large, `terrain` can move to its own module: the worker already knows which regions a chunk needs from bounds alone (`WORLD.inChunk`), so it can load them before generating, and the hot path still sees plain functions.
- **A coarse far terrain whose detail drops with distance.** `height()` and the colours are defined everywhere and pure. A far terrain built in a worker (rings or a quadtree round the camera) samples them, and asks `WORLD.overlapping(tile)` for the regions a tile needs. `Region.far` already says where a region must be seen from afar and at what cell size, so the mountain's massif can fold into it.
- **Floating origin.** Regions are functions of world metres and hold no camera-relative state. Chunks are already built relative to their own corner. Rule 2 keeps a region's meshes relative to a point of its own, so moving the origin only changes `mesh.position`: for the mountain, its root's, and far meshes are built round their far bounds' corner. What that step adds is the shift itself, and the camera, the eagle and the chunks moving with it.
- **Instances (interiors).** A registry is a value (`createRegistry`). An interior is a registry of its own, with its own regions, height and Areas entries in a space of its own, entered from an Area. The world keeps `WORLD`. Nothing in the interface assumes there is only one.

## The beach's files

Everything of the beach is in `regions/beach/`, described in [WILDS.md](WILDS.md) ("The beach"):

| File | What |
|---|---|
| `region.ts` | The region: its turned frame, bounds, the pad, the beach and the reef's seabed (terrain share), no deer or rabbits (`grazers`), the courts', loungers', reef's and dolphins' places, its Areas entry, its budget and the shares kept for the crew's parts |
| `Draw.tsx` | The drawing, loaded lazily (`regions/draw.ts`, `nearby`): builds the four meshes once, hides them, mounts the crew's parts and says when each may play |
| `court.ts` | One court in its own frame: tapes, posts, net and its mesh texture, referee's stand, scorer's table, scoreboard, benches |
| `scenery.ts`, `sceneryParts.ts` | Palms, stands, boardwalk, fence, bunting, the shore's things; the merged-geometry builder and the shadows it collects |
| `scenerySand.ts` | The draped sand and its painted texture |
| `scenerySea.ts` | The lake's surface off the beach: depth colour, ripples, surf |
| `Players.tsx`, `rally.ts`, `athlete*.ts` · `Dolphins.tsx`, `dolphin*.ts` · `Reef.tsx`, `reef.ts`, `dive.ts`, `Underwater*.ts` | The crew's parts, built apart and mounted by `Draw.tsx`: the rallies and the sunbathers, the dolphins, the reef and diving |
| `Bench.tsx`, `bench.ts`, `benchPlace.ts`, `benchSit.ts`, `standPlace.ts`, `sunglasses.ts` | Sitting on a bench or a stand's seat: the click on one, the seat and the moment on it, the wing's targets, the benches' placement and the sunglasses' budget (pure, shared with `court.ts` and `region.ts`), the small handle the office's `Player.tsx` and `Bird.tsx` read (as `liftRide.ts`), the stands' tiers (shared with `scenery.ts`), the sunglasses |

## The mountain's files

Everything of the mountain is in `regions/mountain/`, described in [WILDS.md](WILDS.md):

| File | What |
|---|---|
| `region.ts` | The region: bounds, terrain share, far mesh, Areas entries, budget. It wraps `mountain.ts` by import |
| `mountain.ts` | The terrain: height, colours, snow, tree and rock rules, the run and the stations |
| `massif.ts` | Its far mesh, the massif (`far.ts` at 8 m cells) |
| `Draw.tsx`, `Ski.tsx`, `skiShapes.ts` | The drawing: massif, lift, chairs, skiers, the founder's skis, the obstacles, the crash snow. `Draw.tsx` gives `Ski.tsx`'s component as `Draw` and adds the mountain's measurement hooks |
| `ski.ts`, `ride.ts`, `liftRide.ts` | The lift, its chairs and skiers, riding it. `liftRide.ts` is the small shared handle the office's `Player.tsx` reads |
| `descent.ts`, `steer.ts`, `offPiste.ts`, `anywhere.ts` | Skiing down: the descent, steering, the off-piste obstacles, putting the skis on anywhere |
