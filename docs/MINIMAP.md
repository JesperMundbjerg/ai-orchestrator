# The map

A small map in the office's bottom left corner shows where the founder's animal is and which way it faces: the land round it, or the lakes' beds and the caves once it is under water. Clicked (or Enter), the whole world opens over the office with the names of the places and two layers, "Over water" and "Under water". A place that is in the Areas menu can be clicked to go there, by that menu's own `goTo` (`WorldView.tsx`). There is no other travel from the map.

All of it is in `src/ui/world/minimap/`:

| File | What |
|---|---|
| `frame.ts` | Pure: world to map, tiles, which layer, his depth, the depth colours, the arrow's turn, what the large map has to show (`EXTENT`) |
| `places.ts` | Pure: the names, read from the registry, and where each is laid so none lies on another |
| `paint.ts`, `worker.ts` | Paint one tile of 512 x 512 pixels, in a worker |
| `painter.ts` | Asks the worker for one tile at a time, the small map's first |
| `here.ts`, `Here.tsx` | Where the animal is, read in the canvas from the animal itself ("founder-bird"), never from the camera |
| `MiniMap.tsx`, `WorldMap.tsx` | The small map; the large one, a chunk of its own loaded when first opened |

## What is drawn, and what a new region gets

The shores, hills, snow, rock, sand and every tree come from the world's own functions (`wilds/land.ts` `height`, `groundAt`, `generate`), so **a new region's terrain, its Areas entries and its bounds are on the map without a change here**. A region's ground is drawn by how far its colour is from the meadow's moss. The building is drawn from the office's plan, and painted again when the plan changes. Under water the passages, rooms and halls come from `regions/deep/network.ts`, the deepest first, so a passage that crosses over another covers it; darker is deeper. A hall without an Areas entry has its name but is not clickable, until `BUILT` lists it.

What people have built has no common description, so it is drawn by hand in `paint.ts`: `made` (the trail, the run and lift, the courts, the boardwalk, the jetty) and `INSIDE` (what lies in each hall; a hall with nothing there is drawn empty).

## Cost

- A tile is painted once, off the main thread. The small map holds a sheet of two by two tiles and moves it under the arrow by `transform`, outside React, at most ten times a second and only when the animal has moved.
- `Here.tsx` reads the animal on frames that are drawn anyway. Nothing here may ask for a frame (`Pace.tsx`).
- The large map is a modal dialog, so the office behind it is held still while it is open (`Pace.tsx`), his arrow too. Its pictures are kept until the window's size or the building changes.

## Where it sits

The projects panel leaves the map its room (`.world:has(> .minimap) .world-panel.teams`). Where a panel takes the whole width (900 px and under), or the window is low, it is a round button under that panel, and on a phone the sign-in warning stands beside it.

## Checking

`node --test test/minimap.test.ts` covers the pure parts. `test/minimap.browser.mjs` (build first; its header has the command) checks in an isolated office that the map follows and stands still, opens, switches, closes three ways with focus back, goes to a place, keeps the flying keys working, and lies on no panel with all of them open, on a desktop and a phone.
