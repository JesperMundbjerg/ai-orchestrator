// The shared uniforms of everything under water: one object, written once a frame by `stepLook`, read
// by every patched material, the specks, the shafts and the water behind it all.
import { Vector3, Vector4, type Data3DTexture, type Texture, type WebGLRenderer } from "three";
import { nearestOpenings, OPENINGS, openings, type Opening } from "./daylight.ts";
import { chooseGlows, GLOWS, type Chosen } from "./glow.ts";
import { growNoise, noiseTexture } from "./noise.ts";
import { deep } from "./state.ts";
import { stoneTexture } from "./stone.ts";

const many = <T>(n: number, make: () => T) => Array.from({ length: n }, make);

/** The water's own colours, linear. A world may ease them towards its own (`water`). */
export interface Water {
  /** What the haze looks like in full daylight, and in none. */
  lit: [number, number, number];
  dark: [number, number, number];
  /** How much the water takes of each colour, per metre. */
  takes: [number, number, number];
  /** How much of a beam or a glow the water itself shows, and the silt's unevenness in it (0 to 1). */
  milky: number;
}
export const CLEAR: Readonly<Water> = { lit: [0.008, 0.15, 0.21], dark: [0.0004, 0.0024, 0.0042], takes: [0.085, 0.05, 0.044], milky: 1 };
/** The water now: written by the world the eye is in, eased by it. */
export const water: Water = { lit: [...CLEAR.lit], dark: [...CLEAR.dark], takes: [...CLEAR.takes], milky: CLEAR.milky };

export const uniforms = {
  uDeepTime: { value: 0 },
  uDeepInside: { value: 0 },
  uDeepWater: { value: -0.8 },
  uDeepNoise: { value: null as Data3DTexture | null },
  uDeepStone: { value: null as Texture | null },
  uOpenAt: { value: many(OPENINGS, () => new Vector4()) },
  uOpenDir: { value: many(OPENINGS, () => new Vector4()) },
  uOpenCount: { value: 0 },
  uGlowAt: { value: many(GLOWS, () => new Vector4(0, 0, 0, 1)) },
  uGlowColor: { value: many(GLOWS, () => new Vector3()) },
  uGlowCount: { value: 0 },
  /** The torch's lens and its power; where it points. */
  uTorchAt: { value: new Vector4() },
  uTorchTo: { value: new Vector3(0, 0, -1) },
  uWaterLit: { value: new Vector3(...CLEAR.lit) },
  uWaterDark: { value: new Vector3(...CLEAR.dark) },
  uWaterTakes: { value: new Vector3(...CLEAR.takes) },
  uMilky: { value: 1 },
};
export type DeepUniforms = typeof uniforms;

let growing: Promise<void> | null = null, stone: ReturnType<typeof stoneTexture> | null = null;
/** Makes the stone's noise and its picture, once; resolves when they are ready to draw with. Call it well before the first wall is seen. */
export function warmLook(gl: WebGLRenderer): Promise<void> {
  if (!growing) {
    const t = uniforms.uDeepNoise.value = noiseTexture();
    stone = stoneTexture(gl);
    uniforms.uDeepStone.value = stone.texture;
    growing = Promise.all([growNoise(t), stone.ready]).then(() => {});
  }
  return growing;
}
/** Lets them go (the swimmer is well away); `warmLook` makes them again. */
export function restLook(): void {
  uniforms.uDeepNoise.value?.dispose();
  stone?.dispose();
  uniforms.uDeepNoise.value = null; uniforms.uDeepStone.value = null;
  stone = null; growing = null;
}

const open: Opening[] = [], lit: Chosen[] = [];
/** One frame: everything the shaders read, from `deep`, the openings, the glows and `water`. `surface` is the lake's level. */
export function stepLook(seconds: number, surface: number): void {
  const u = uniforms;
  u.uDeepTime.value = (u.uDeepTime.value + Math.min(0.1, seconds)) % 3600;
  u.uDeepInside.value = deep.inside;
  u.uDeepWater.value = surface;
  nearestOpenings(deep.eye, open);
  u.uOpenCount.value = open.length;
  // None registered: open water everywhere (the shader's count is then -1).
  if (!openings.list.length) u.uOpenCount.value = -1;
  for (let i = 0; i < open.length; i++) {
    const o = open[i]!;
    u.uOpenAt.value[i]!.set(o.at.x, o.at.y, o.at.z, o.radius);
    u.uOpenDir.value[i]!.set(o.dir.x, o.dir.y, o.dir.z, o.strength ?? 1);
  }
  chooseGlows(deep.eye, lit);
  u.uGlowCount.value = lit.length;
  for (let i = 0; i < lit.length; i++) {
    const { glow: g, weight: w } = lit[i]!;
    u.uGlowAt.value[i]!.set(g.at.x, g.at.y, g.at.z, g.reach);
    u.uGlowColor.value[i]!.set(g.color[0]! * w, g.color[1]! * w, g.color[2]! * w);
  }
  const t = deep.torch;
  u.uTorchAt.value.set(t.at.x, t.at.y, t.at.z, t.power);
  u.uTorchTo.value.set(t.to.x, t.to.y, t.to.z);
  u.uWaterLit.value.set(...water.lit); u.uWaterDark.value.set(...water.dark); u.uWaterTakes.value.set(...water.takes);
  u.uMilky.value = water.milky;
}
