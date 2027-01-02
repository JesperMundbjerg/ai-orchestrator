# The underwater world

Five lakes near the office are joined by tunnels under the land, with three worlds on the way: the glowing cavern, Atlantis and the deep. This page is what a world's builder needs. The swimmer's side is at the end.

## The shape: `regions/deep/network.ts`

The land is a height function and cannot hold a cave, so the caves are a space of their own under it: a signed distance, pure, in world metres (y up, the water's surface at -0.8).

| Use | For |
|---|---|
| `WORLDS["atlantis"]` | The hall: middle (`x`, `z`), `reach` (its widest radius), `floor`, `ceiling`. The same for `"glow-cavern"` and `"the-deep"` |
| `distance(x, y, z)` | Metres of free water to the nearest wall; negative in the rock. About 2 µs |
| `gradient(x, y, z, out)` | The way to open water, unit length: a wall's normal |
| `spaceAt(x, y, z)` | `"tunnels"` or the world a point is in |
| `arrivals(world)` | Where the tunnels come in: the point, the direction in, the radius. Keep `r` + 2 m round each free, and 8 m on |
| `LINES`, `onLine` | The tunnels' centre lines, and the nearest place on one. Long ones widen and narrow, and `pockets` are their side niches and blind shafts: places for a find or a light |
| `MOUTHS` | The seven mouths in the lakes' beds: place, radius, bed |

A hall is an ellipsoid cut flat at `floor`; at the floor its free radius is about 0.8 of `reach`, and it is widest a third of the way up. To stand something on the floor, step down from `floor + 3` until `distance` is 0 (the floor is rough by up to half a metre). To change a hall, ask deep-core: swimming, the camera and the walls all follow from this file.

## Your drawing: `regions/<id>/Draw.tsx`

1. Export `Draw({ office })`, and point your region's line in `regions/draw.ts` at it: `along("atlantis", () => import("./atlantis/Draw.tsx"))`.
2. It is mounted when the swimmer is within 75 m of your world *along the tunnels*, and unmounted beyond 130 m or 20 s after leaving the water. Nothing mounts from walking above. Dispose of everything on unmount.
3. Put it all in one group named `Deep — <id>` (`WORLD.byId(id).scene.root`), added to the scene, hidden while the camera is above the water. **The name must start with "Deep"**: deep in a cave, every object at the top of the scene that does not (or with "founder-", the animal and its gear) is left out of the render (the land, the forest, the office).
4. Compile off to the side (`gl.compileAsync`) before you show it. Add no three.js lights.
5. Your region's entry (bounds, Areas place, budget) is in `regions/deep/region.ts`. Your place in the Areas menu is written there too, and shows once you add your id to `BUILT` in that file. The budget is a ceiling for the whole drawing; the view's own is 120 calls and 250k triangles.

The walls, in your own stone ([UNDERWATER-LOOK.md](UNDERWATER-LOOK.md)), built in a worker and added one chunk a frame, nearest first, only as far ahead as you ask:

```ts
const walls = buildWalls("atlantis", rockMaterial({ life: 0.4 }, { baked: true }), { added: invalidate });
root.add(walls.group);                       // walls.done resolves when all that is near is in
walls.near(camera.position, sight.metres);   // each frame: builds ahead, and hides what the haze does
// on unmount: walls.dispose(), and your material
```

`cell` and `ledges` change the grain (`GRAIN` in `networkWalls.ts` has each space's own), `each(geometry, chunk)` adds an attribute of your own. The ledges stand at most 0.3 m into the water, and are nearly gone on a hall's floor and where a tunnel comes in. Until you have a drawing, `plain` in `regions/deep/Draw.tsx` shows the bare walls.

`Waters` (`regions/deep/Draw.tsx`, always mounted under water) runs the shared look for everyone: the openings, `stepLook`, `deep.inside`, `deep.eye`, `deepView` and the far water. Do none of these in yours; only make your materials from the look, and `await warmLook(gl)` before you compile them.

### Solid things

What the swimmer must not pass through is added from your drawing while it is mounted (`regions/deep/swimSolids.ts`):

```ts
const take = addSolid({ box: [x0, y0, z0, x1, y1, z1], distance: (x, y, z) => … });  // on unmount: take()
addSolid(capsules([{ a: [x, y, z], b: [x, y, z], r: 1.2 }, …]));                      // pillars, branches, arches
```

World metres, positive in the water, negative inside, never more than the truth (less is fine). One solid may be a whole city behind its own grid. It is asked some tens of times a frame, only when the animal or the camera is within 3 m of its box: allocate nothing. Swimming and the camera then slide along it as along the rock. A way through needs 1.8 m clear, better 3. The drawn walls know nothing of solids. Keep them out of the arrivals' room.

Daylight comes in by `LIGHTS` (`regions/deep/holes.ts`): the mouths, and a crack at the top of each blind shaft. A broken ceiling adds its own there, since the walls' baked light is worked out from the same list. `HALL_LIGHT` in the same file is the faint blue from above in each hall; set your world's `strength` to 0 once your own light makes it needless.

## Where the swimmer is: `regions/deep/route.ts`

- `eye`, written once a frame: `eye.at.in` (`"network"`, `"lake"` or `"out"`), `eye.at.space`, and `eye.buried` (far enough in that nothing of the land can be seen).
- `toRegion(eye.at, id)` and `toDay(eye.at)`: metres to swim to a world, and to the nearest mouth. `toDaylight(x, y, z)` for any point.
- Under water only what can be seen is drawn (`hideLand` in `regions/deep/Draw.tsx`): in a lake the land within the haze, the beach and the fishing spot; deep in a cave nothing of the land. Past the daylight the picture has at most 1.25 pixels to a point.
- An opening further than 60 m from the eye gives no light, so the dark tunnels have none to work out: the look's haze asks each one three times a pixel, which was the dearest part of a cave's frame. Keep openings few.
- The light, the darkness and the torch are deep-light's (`regions/deep/look/`).

Ask for frames (`usePace()?.moved(now)`) only while something of yours moves in view and the eye is under water.

## Swimming

`regions/deep/swim.ts`, asked by `Player.tsx`. The keys are as in the air ([WILDS.md](WILDS.md), Flying by keys). Nosing down at the surface of any lake at least 2.2 m deep takes the animal under. It is a sphere of 0.9 m that slides along rock and bed in steps of at most 0.4 m, and a step with no way out is not taken, so it cannot end up in the rock. Towards a shore the floor rises and lifts it out. The camera comes closer rather than stand in a wall, and goes under with the animal. From below 4 m, going to a place or a person is a jump behind the fade, as a flight would cross the rock.

Over the beach's reef, diving from above is the reef's own, as before (`regions/beach/dive.ts`), until the animal nears a mouth or leaves the reef's waters.

Mouths: each has a small region (`mouth-<id>`) that carves a basin into the bed, falling gently to the hole, and `holes.ts` leaves the land out there per pixel. The land's edge lies under a heap of broken rock (`rim` in `network.ts`), drawn with the tunnels' walls and solid to the swimmer.

## Checking

`node --test test/deep.test.ts` covers the shape, the route, swimming, the camera and the walls. `node test/deep.browser.mjs` (built, with Playwright) swims from the pond through Atlantis to the east lake with real keys, checks every frame against the walls, and films it. `node test/deep-cost.browser.mjs` gives the GPU's time for seven views, drawn flat out; compare it before and after any change to the look or a world.
