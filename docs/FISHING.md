# The fishing spot

Three people fish at the lake straight out from the front door, a little left of the way to the mountain: one on a worn jetty, one in waders in the shallows, one in a rowing boat. They really catch fish, one at a time and never twice the same. It is a region of its own ([REGIONS.md](REGIONS.md)); the lake itself is the meadow's, untouched, and the region adds no height.

## Where things are

| Path | What |
|---|---|
| `regions/fishing/region.ts` | Where everything stands, the trodden ground, what may grow there, the Areas entry "The fishing lake", the budget. Pure |
| `regions/fishing/party.ts` | The three together: whose turn it is, the boat on its waves, rings and drops |
| `regions/fishing/angler.ts` | One person fishing: the steps of a catch, the line, the float, the fish, the net |
| `people/figure.ts`, `people/maths.ts` | A body from a pose: feet, pelvis, hands and eyes to bones. Shared by everybody in the world ([PEOPLE.md](PEOPLE.md)) |
| `regions/fishing/tackle.ts` | The rod (how it bends, its reel's crank) and the fish's body |
| `regions/fishing/people.ts` | Who the three are: what each wears, and their colours |
| `regions/fishing/Bodies.ts` | The three drawn as a `Crowd` of the shared people, and the wader's legs under water |
| `regions/fishing/Scene.ts`, `Draw.tsx` | The drawing, and when it loads, runs and is let go |
| `scripts/blender/fishing.py`, `fishing_things.py` | Build `models/fishing.glb`: `blender -b --factory-startup -P scripts/blender/fishing.py` |
| `scripts/blender/people_fishing.py`, `people_fishing_wear.py`, `people_fishing_paint.py` | Build `models/people_fishing.glb`: who they are, their clothes' shapes, their clothes' colours |
| `scripts/blender/fishing_pack.py` | Packs `fishing.glb` after Blender has written it |
| `test/fishing.test.ts` | Half an hour of fishing, three times over; what the people cost |
| `test/fishing.browser.mjs` | Pictures of chosen moments, a film and measurements, in a scratch office |

All under `src/ui/world/` unless they say otherwise. Sizes that both the model and the code need (deck, rods, crank, fish joints, buckets) are written in both, and a test holds them equal.

## A catch

`wait` → `bite` (the float nods, then goes under) → `strike` → `fight` (pumping and winding, runs to either side, one or more jumps) → `land` (the rod goes back past upright until the line hangs within reach) → `show` → `bucket` (small ones) or `letgo` → `bait` → `back` → `throw` → `fly` → `settle` → `wait`. The wader has a net in the belt: `net` takes the place of `land` and `show`. `retrieve` is bringing an empty line in to cast again.

- **One fish at a time.** `Party` gives the next bite to someone waiting, other than last time if it can, 2 to 6 s after the last catch is over. So there is always something to see, and one trout and one perch are enough to draw.
- **Nothing jumps.** A step says only where things should go; springs take the body, the rod and the hands there. A hand called away half way starts from where it is. What hangs on the line is a weight on a string from the rod's tip.
- **Hands hold what they hold.** The rod is placed from the right hand, the line from the rod, the fish and the net from the left hand. A reel the left hand cannot quite reach is brought to it.
- **The pull on the rod is taken a moment late.** The tip moves the line and the line moves the tip; without that delay they shake.

- **The head turns no faster than a head does**, even when what it looks at passes close by the face.

## The three

An old man in a soft hat with flies in its band, a checked shirt, a vest with four pockets, jeans and leather boots; a woman in a cap, a blue shirt and chest waders with a belt; a younger man in a knitted hat, a striped jersey and rubber boots. Head, hair, hands, skeleton and the way they are drawn are the shared people's; only the clothes and the three builds are made here. `people_fishing.py` gives `people.py` its parts and lets it build: a change to the shared bodies reaches the fishermen when it is run again, which takes about ten minutes.

```
/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/people_fishing.py -- [--fast] [--out FILE]
```

- **What is covered is cut away**: the body under the clothes, hair under a hat, the shirt under the bib. The bare body is in the file only as the source of the clothes' bone weights.
- **No place shares its paint with another.** An island of the unwrapping that folds over itself is cut apart (`unfolded`); before that, dark slashes lay across the waders.
- **What they cost**: at most 58,700 triangles with all three near, and under 120,000 with the jetty, the boat and the reeds. The region's budget is higher because the file holds everybody at three sizes and `cost.ts` counts all of them.

## Drawing

- **One skinned mesh for all that moves** (boat, rods, cranks, floats, hooks, net, fish) on loose bones written each frame.
- **The model's material says it is see-through** (the net's holes), and three.js then stops writing depth. `Scene.ts` turns that back on and cuts the holes out instead; without it the far side of the boat is drawn over the near one.
- **Lines** are ribbons. The thread is drawn a pixel wide but as much clearer as it is thinner than that, and is gone by 48 m. Each rod has a dark ribbon that is never thinner than 1.7 pixels, so from afar the rod is what shows.
- **Legs in the water**: the lake is opaque, so the wader is drawn once more, only what is under the surface, at the surface's own depth, tinted and fading with depth. Only from above.
- **Rings** are soft round the wader and the boat all the time, sharper where something breaks the water, and never drawn inside the hull.
- **The boat floats high enough** that the lake never comes over its boards when it heels; a test holds that.

## When it runs

It loads when the founder is outside within 150 m, or within 14 m of the front door, and dissolves in. Nothing moves and no frame is asked for indoors, with the tab hidden, out of view or further off than 150 m. Past 220 m it is let go, textures and all.

## Checks

`node --test test/fishing.test.ts`, and after `npm run build`:

```
PLAYWRIGHT_MODULE=… node test/fishing.browser.mjs --out DIR --spots area,jettyNear --phases fight:3,show:1.5 --who jetty --from jettyNear
PLAYWRIGHT_MODULE=… node test/fishing.browser.mjs --out DIR --film --film-from jettyNear --film-who jetty --film-at bite --seconds 28
PLAYWRIGHT_MODULE=… node test/fishing.browser.mjs --out DIR --measure
```
