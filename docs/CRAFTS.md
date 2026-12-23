# Crafts

What team members make at their stations instead of sitting at desks. `src/ui/world/crafts.ts` decides (pure): which craft a place gets, the stages and their timing, and which models stand there. `Crafts.tsx` puts in the makers' time; `crafts/batch.ts` draws.

- **Models**: `scripts/blender/craft.py` builds `src/ui/world/models/crafts.glb` (headless Blender; the same build gives the same bytes; nothing downloaded or edited by hand). Each `craft_<craft>.py` yields its models by name, built twice: in full, and simple. `craft_build.py` has the building blocks, `craft_paint.py` paints the atlas. All models share one vertex buffer; the mesh's extras list each one's part of it.
- **Drawing**: one `BatchedMesh` with one material: one draw call for every station and piece in the office, and one for their shadows. A piece that grows a stage changes which part of the buffer it draws. Up to 11 m the full models are drawn, beyond it the simple ones, which also cast all shadows.
- **Material**: colour 1024 px and normal map 512 px. Each vertex carries its tint, how open it is to the light, roughness, metalness, and how far the piece's own colour (its clay, glaze or stone) tints it. Shine reflects a room worked out in the shader: the world has no environment map.
- **Stand-ins**: until the file is here, and for a craft without models, the plain shapes of `stationParts` and `pieceParts` are drawn.

Budget (`test/crafts-model.test.ts`): the file 800 KB; a station 4,000 triangles, simple 1,000; a piece 1,700, simple 450. Nothing asks for frames.

Look at it with `test/crafts.browser.mjs`: every craft at every stage, in an isolated office of made-up teams.
