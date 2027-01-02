# The office's furniture

Couches, chairs and the other things that stand in the office, all from one model file, drawn in one draw call.

- **Model**: `scripts/blender/furniture.py` builds `src/ui/world/models/furniture.glb` (headless Blender; the same build gives the same bytes; nothing downloaded or edited by hand):
  `/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/furniture.py` (`-- --only couch-oak` builds one piece, `--out FILE` writes elsewhere, `--sheets DIR` keeps the two sheets of stuffs).
  `furniture_seats.py` has the couches, chairs and stools, `furniture_build.py` the building blocks, `furniture_paint.py` the stuffs.
- **Soft things are cloth**: a cushion is sewn from panels cut a little larger than its filling, and Blender's cloth blows it up, so its creases, crown and seams are real ones. Pillows are two squares sewn together and stuffed; the blanket is dropped over the couch's arm. What settles is then thinned to a few hundred triangles that keep the heavy cloth's normals, so folds finer than the triangles still catch the light.
- **Stuffs**: twelve squares of 512 px that repeat without a seam: weave, bouclé, velvet, leather, knit, oak, walnut, plaster, carpet, metal, speckled stone, rubber. They travel as two sheets and become two texture arrays (`furniture/model.ts`), so each repeats at its own size in metres and stays sharp close up, which an atlas cannot do. Cloth, leather and metal are near-neutral and take their colour from the mesh.
- **Material** (`furniture/material.ts`): one for everything. A vertex carries its tint, how open it is to the light, and its stuff (layer, roughness, metalness, relief). Part of a piece may take the instance's own colour, so one model makes chairs of several colours. Cloth is lighter where seen along its surface; what shines reflects a room worked out in the shader, as the crafts do.
- **Drawing** (`furniture/batch.ts`, `Pieces.tsx`): one `BatchedMesh`: one draw call for all pieces, one for their shadows, which simple stand-ins cast. A piece has one version at every distance, so nothing swaps as you come closer. What is in view is worked out again only when the view moves.
- **Loading**: with the office, as the garden is, so it opens furnished. Once the stuffs are on the GPU their decoded images and bytes are let go; they are read again from the browser's cache when the office is opened anew or the browser loses the GPU's memory.
- **Where things stand**: `BuildingOffice.tsx` (`Kit.put`). Where people sit is fixed by `lounge.ts`, `building.ts` and `seats.ts`; the test holds the cushions to it: hips at 0.47 m, the back 0.15 m behind the place, pillows and blankets beside it.

## Checking it

`node --test test/furniture-model.test.ts`, and for pictures and cost `npm run build && PLAYWRIGHT_MODULE=… node test/furniture.browser.mjs --out DIR --name after` (isolated scratch office, headless; `--dist` photographs another build, `--cost` measures, `FURNITURE_IDLE=24` has people sit down).
