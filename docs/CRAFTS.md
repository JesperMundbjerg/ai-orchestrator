# Crafts

What team members make at their stations instead of sitting at desks. `src/ui/world/crafts.ts` decides (pure): which craft a place gets, the stages and their timing, and which models stand there. `Crafts.tsx` puts in the makers' time; `crafts/batch.ts` draws.

- **Models**: `scripts/blender/craft.py` builds `src/ui/world/models/crafts.glb` (headless Blender; the same build gives the same bytes; nothing downloaded or edited by hand). Each `craft_<craft>.py` yields its models by name, built twice: in full, and simple. `craft_build.py` has the building blocks, `craft_paint.py` paints the atlas (its pictures: `craft_pictures.py`), `craft_tools.py` makes what makers hold, `craft_pack.py` packs it all (meshopt, through this repository's node modules). All models share one vertex buffer; the mesh's extras list each one's part of it.
- **Drawing**: one `BatchedMesh` with one material: one draw call for every station and piece in the office, and one for their shadows. A piece that grows a stage changes which part of the buffer it draws. Up to 11 m the full models are drawn, beyond it the simple ones, which also cast all shadows. What is in view, and how near, is only worked out again when the view moves or a station is added.
- **Material**: colour 1024 px and normal map 512 px. Each vertex carries its tint, how open it is to the light, roughness, metalness, and how far the piece's own colour (its clay, glaze or stone) tints it. Shine reflects a room worked out in the shader: the world has no environment map.
- **Paintings**: the atlas holds four finished pictures side by side; a station's seed picks one. The shader paints a picture's stages from the finished one: primed, drawn in charcoal, laid in with broad dabs, then smaller ones.
- **Turned work**: a candlestick, a vase or a bowl by the seed, a column for a lead, in one of four timbers (the piece's own colour). Its last stage is the detailed model again with the oil's colour and shine. While its maker works, the piece and the lathe's spindle turn round the lathe's line (`LATHE` in `crafts.ts`, `AXIS_Y`, `AXIS_Z` in `craft_turning.py`), as the potter's wheel and pot turn round theirs: a new matrix for those instances in the frames the office draws anyway.
- **Tools** in makers' hands (`HandTool`) come from the same file and atlas, one mesh each.
- **Stand-ins**: until the file is here, or if it does not arrive, the plain shapes of `stationParts` and `pieceParts` are drawn. Leaving the office lets go of everything.

Budget (`test/crafts-model.test.ts`): the file 800 KB; a station 4,000 triangles, simple 1,000; a piece 1,700, simple 450. Nothing asks for frames.

Look at it with `test/crafts.browser.mjs`: every craft at every stage, in an isolated office of made-up teams; `CRAFTS_COST=1` measures frames and memory instead, `CRAFTS_FILM=1` films a maker. Compare two builds by turns, several times: the milliseconds follow whatever else the machine is doing.
