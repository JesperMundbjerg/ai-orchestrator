# The underwater look

How everything under water is lit and drawn: one small set of uniforms and one material patch, in `src/ui/world/regions/deep/look/`. It adds no three.js lights. The caves' space, swimming and loading are in [UNDERWATER.md](UNDERWATER.md).

## For a world builder

```ts
// Before the first wall is seen (about 100 ms, in slices; shared, so call it from every world):
await warmLook(gl);                                            // uniforms.ts

// Walls, models, plants, animals: any lit three.js material, patched once.
const walls = rockMaterial({ pale: "#8d8272", life: 0.5 }, { baked: true });   // rock.ts
const statue = deepMaterial(new MeshLambertMaterial({ map }));                 // material.ts
const leaf = deepMaterial(new MeshLambertMaterial(), { through: 0.5, moveHead: "attribute float aSway;\n", move: "transformed.x += aSway * sin(uDeepTime);", key: "leaf" });

// Something that glows: `emissive` makes it bright itself, a glow lights what is round it.
const glow = glows.add({ at: { x, y, z }, color: [0.1, 0.95, 0.85], reach: 11 });  // glow.ts
glow.at.y += 0.1;      // move or dim it in place
glows.remove(glow);    // as the world leaves
```

- **Patch every material you draw under water**, also unlit ones (`MeshBasicMaterial`). One left out stands lit by the sun in a dark cave, with no water before it.
- Use `MeshLambertMaterial` unless the thing is metal: wet things hardly shine under water, and it is cheaper.
- **Glow points**: as many as you like, but 8 light a view, strongest for their distance first. One about to be replaced has already faded to nothing, so none pops. Give a cluster of plants one glow, not one each. `color` is linear, about 1 for a strong plant.
- **The water's colour** is `water` (`uniforms.ts`: `lit`, `dark`, `takes`, `milky`). Ease it to your world's as the eye comes in, and back to `CLEAR` as it leaves.
- **Rock**: `pale`, `dark`, `silt` and `crust` are colours; `life` how much grows in the dark, `silted` how much silt lies, `layered` how strong the beds are. It needs positions and smooth normals, no uv.
- **Daylight of your own**: `aDeep` baked per vertex (`baked`), or `open`, a GLSL expression for `vec2(daylight, openness)` worked out per pixel, for geometry that stands in many places. It lights the surface only; the haze in front still goes by the openings.
- Additive materials only lose light to the water. Instancing, skinning and alpha cut-outs work as usual.

## How it works

| File | What |
|---|---|
| `state.ts` | `deep`: what swimming, the torch and the look tell each other (`inside`, `eye`, `darkness`, `torch`). Pure and tiny; the office imports it |
| `daylight.ts` | `openings` (mouths and windows), how much day reaches a point, and how dark that is. Pure, and the twin of `deepLobe` in `light.ts`: change both |
| `light.ts` | The GLSL: day, glows, torch, and what the water adds and takes between a point and the eye |
| `material.ts`, `rock.ts` | The patch, and the stone |
| `stone.ts`, `noise.ts` | The stone's picture (1024², drawn on the GPU) and the shared noise (64³). Nothing to download; about 7 MB on the GPU |
| `relief.ts`, `bake.ts` | For the walls' worker: ledges and blocks to add to the distance, and `aDeep`, how much day reaches a vertex and how open it lies |
| `view.ts` | The water behind everything, the specks and the shafts: three draws |

- **By a lake's mouth** (an opening of strength 1) everything above its plane, and the heap beside it, counts as out in the lake (`outside` in `daylight.ts`): full, nearly white daylight and clearer water, so the rock matches the lake's bed. The lake's sand lies over the heap's foot (`rock.ts`), lit as the bed is. The blue begins down the mouth.
- **Each frame under water** the owner of the view writes `deep.inside` and `deep.eye` and calls `stepLook(seconds, surface)`. Openings are registered once with `openings.set`.
- **The beam and the glows' halos are not objects.** Every material works out what the water shows along its own line of sight, up to what it hits. So they stop at the rock, and need no depth picture and no draw.
- **Relief** stays within `IN` and `OUT` of the smooth wall, which is what swimming and the camera are kept off. It needs cells of about 0.45 m times its `size`.
- **No stretching, no shimmer.** The stone's picture is laid on from the two sides a face turns to most, with mips and anisotropic filtering. A new layer must be read the same way (`rockStone`).

## The torch

`avatars/torch.ts` says when it burns, `avatars/torchMesh.ts` draws it and writes `deep.torch`; the model is `models/torch.glb`, on the mask's strap of both animals. It comes on by itself above 0.62 of darkness and goes off below 0.36, felt over 0.7 s. F (`deep.torch.press()`) turns it the other way until the water agrees with it again. `avatars/deepSkin.ts` puts the animal and its gear under the look while `deep.inside` is above 0. Rebuild the model with:

`/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/torch.py` (`-- --render DIR` also renders it on both animals).

## Cost

Measured headless on an M1 Pro at 1728×1080, pixel ratio 1.5, in a test tunnel, each frame waited for: the whole frame takes about 5.5 ms with the torch on. With the walls in one flat colour it takes about 1.8, and the water's own three draws are about 0.4 of that, so the look costs about 4 ms, the whole of its budget. The torch takes two draws, three when it shines at the eye. Draw walls in chunks, so that three.js can draw the nearest first: the pixel work is what costs.
Checked by `test/deep-look.test.ts` and `test/torch.test.ts`, and by `test/divegear.browser.mjs` for the gear in the office.
