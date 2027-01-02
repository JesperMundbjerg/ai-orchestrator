// The caves' stone, drawn per pixel in world metres: beds of layered rock, broken faces, cracks, silt
// on whatever faces up, and living crusts that thicken towards the light and show their colours only
// in a torch's. All from two things made
// on the spot: the stone's picture (stone.ts) and the shared noise (noise.ts).
import { Color, MeshLambertMaterial } from "three";
import { SLOPE } from "./noise.ts";
import { DIP } from "./relief.ts";
import { STONE_SLOPE } from "./stone.ts";
import { deepMaterial, type DeepOptions } from "./material.ts";

/** A world's stone. */
export interface RockLook {
  /** Its pale and dark beds, the silt that lies on it, and the crusts that grow on it. */
  pale?: string; dark?: string; silt?: string; crust?: string;
  /** How much grows on it even in the dark (0 to 1), and how much silt lies (1 as usual). */
  life?: number; silted?: number;
  /** How strongly it is layered (1 as usual; 0 for smooth stone). */
  layered?: number;
}
const DEFAULT: Required<RockLook> = { pale: "#8d8272", dark: "#3a3632", silt: "#b3a78d", crust: "#b4543a", life: 0.35, silted: 1, layered: 1 };

const rockUniforms = (look: RockLook) => {
  const l = { ...DEFAULT, ...look };
  return {
    uRockPale: { value: new Color(l.pale) }, uRockDark: { value: new Color(l.dark) }, uRockSilt: { value: new Color(l.silt) }, uRockCrust: { value: new Color(l.crust) },
    uRockLife: { value: l.life }, uRockSilted: { value: l.silted }, uRockLayered: { value: l.layered },
  };
};
export interface Rock { uniforms: ReturnType<typeof rockUniforms> }

/** The stone's picture is this wide on the wall (metres), and its faces this deep. */
const ROCK_LARGE = 4.3, ROCK_DEEP = 0.75;

export const ROCK_UNIFORMS_GLSL = /* glsl */ `
uniform vec3 uRockPale; uniform vec3 uRockDark; uniform vec3 uRockSilt; uniform vec3 uRockCrust;
uniform float uRockLife; uniform float uRockSilted; uniform float uRockLayered;
uniform sampler2D uDeepStone;
// The shared noise at p: slope (xyz, per unit of p) and height (w, about -0.7 to 0.7).
vec4 deepNoise(vec3 p) { vec4 t = texture(uDeepNoise, p) * 2.0 - 1.0; return vec4(t.xyz * ${SLOPE.toFixed(1)}, t.w); }
// Turned apart from each other and from the beds, so the noise's own tiling never lines up with itself.
const mat3 ROCK_A = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);
const mat3 ROCK_B = mat3(0.7071, -0.5, 0.5, 0.0, 0.7071, 0.7071, -0.7071, -0.5, 0.5);

// The stone's picture laid on the wall from the two sides it faces most, so no face is ever stretched.
// Which sides, and how much of each, is settled once a pixel (rockSides) and shared by every read.
ivec3 rockMain, rockNext; vec2 rockShare; vec3 rockX, rockY;
void rockSides(vec3 p, vec3 n) {
  n = abs(n); rockX = dFdx(p); rockY = dFdy(p);
  rockMain = n.x > n.y && n.x > n.z ? ivec3(0, 2, 1) : n.y > n.z ? ivec3(1, 0, 2) : ivec3(2, 0, 1);
  ivec3 least = n.x < n.y && n.x < n.z ? ivec3(0, 2, 1) : n.y < n.z ? ivec3(1, 0, 2) : ivec3(2, 0, 1);
  int k = 3 - rockMain.x - least.x;
  rockNext = k == 0 ? ivec3(0, 2, 1) : k == 1 ? ivec3(1, 0, 2) : ivec3(2, 0, 1);
  vec2 w = clamp((vec2(n[rockMain.x], n[rockNext.x]) - 0.5773) / 0.4227, 0.0, 1.0);
  w = pow(w, vec2(0.7)); rockShare = w / max(w.x + w.y, 1e-4);
  if (w.x + w.y < 1e-3) rockShare = vec2(0.5);
}
// One side's read: slope in world metres (xyz) and height (w, about -0.5 to 0.5); speck its minerals.
vec4 rockSide(vec3 p, ivec3 s, float size, out float speck) {
  vec2 off = vec2(float(s.x) * 0.37 + 0.11, float(s.x) * 0.61);
  vec4 t = textureGrad(uDeepStone, vec2(p[s.y], p[s.z]) / size + off, vec2(rockX[s.y], rockX[s.z]) / size, vec2(rockY[s.y], rockY[s.z]) / size);
  vec3 g = vec3(0.0); vec2 slope = (t.rg - 0.5) * ${(STONE_SLOPE * 2).toFixed(1)};
  g[s.y] = slope.x; g[s.z] = slope.y; speck = t.a;
  return vec4(g, t.b - 0.5);
}
float rockFirst;
vec4 rockStone(vec3 p, float size, out float speck) {
  float a = 0.5, b = 0.5; vec4 sum = vec4(0.0);
  vec4 first = rockSide(p, rockMain, size, a); rockFirst = first.w; sum += first * rockShare.x;
  if (rockShare.y > 0.02) sum += rockSide(p, rockNext, size, b) * rockShare.y;
  speck = a * rockShare.x + b * rockShare.y;
  return sum;
}
// Whether the stone's own faces stand between p and a light along "to": a soft 0 to 1.
float rockHere; // the height here on the side it faces most
float rockShade(vec3 p, vec3 up, vec3 to) {
  float rise = dot(to, up); vec3 along = to - up * rise; float flat0 = length(along);
  if (flat0 < 0.05) return 1.0;
  along /= flat0; rise = max(rise, 0.0) / flat0; float none, dark = 0.0;
  // Two steps towards the light over the large faces: 15 and 45 cm.
  for (int i = 0; i < 2; i++) {
    float go = i == 0 ? 0.15 : 0.45;
    dark = max(dark, (rockSide(p + along * go, rockMain, ${ROCK_LARGE.toFixed(1)}, none).w - rockHere) * ${ROCK_DEEP.toFixed(2)} - go * rise);
  }
  // Gone where the two sides change places, so the change never shows.
  return 1.0 - 0.9 * smoothstep(0.0, 0.14, dark) * smoothstep(0.5, 0.68, rockShare.x);
}
`;

/** Runs after <normal_fragment_maps>: sets diffuseColor and normal. */
export const ROCK_GLSL = /* glsl */ `
{
  vec3 P = vDeepWorld, up = normalize(vDeepNormal);
  rockSides(P, up);
  vec4 broad = deepNoise(ROCK_A * P / 31.7), mid = deepNoise(ROCK_B * P / 7.9 + broad.w * 0.3);
  float speckA, speckB;
  vec4 large = rockStone(P, ${ROCK_LARGE.toFixed(1)}, speckA);
  rockHere = rockFirst;
  // The same picture again, smaller and turned half round, for the last metres.
  vec4 close = rockStone(3.7 - P, 1.37, speckB);
  close.xyz = -close.xyz;

  // Beds: bands of paler and darker stone, dipping as the ledges do (relief.ts), bent by the broad forms.
  float bedY = dot(P, vec3(${DIP.map((v) => v.toFixed(2)).join(", ")})) + broad.w * 2.4 + large.w * 0.25;
  float band = deepNoise(vec3(P.x * 0.03, bedY * 0.16, P.z * 0.03) + 0.31).w;

  vec3 slope = large.xyz * (${(ROCK_DEEP).toFixed(2)} / ${ROCK_LARGE.toFixed(1)}) + close.xyz * (0.13 / 1.37);
  float cavity = clamp(0.72 + large.w * 1.25 + close.w * 0.7, 0.1, 1.3);
  vec3 stone = mix(uRockDark, uRockPale, clamp(0.5 + band * 1.5 * uRockLayered + mid.w * 0.35 + (speckA - 0.5) * 0.5 + (speckB - 0.5) * 0.45, 0.0, 1.0));
  // Iron stains along some beds.
  stone = mix(stone, stone * vec3(1.4, 0.8, 0.5), smoothstep(0.05, 0.4, band + broad.w * 0.9 + mid.w * 0.3) * 0.7);
  stone *= cavity;
  vec3 rough = normalize(up - (slope - up * dot(slope, up)));

  // Silt on what faces up: it fills the hollows first, and the higher stone stands out of it.
  float lies = clamp(smoothstep(0.5, 0.86, up.y * 0.85 + rough.y * 0.25 + mid.w * 0.2 - large.w * 0.55 - close.w * 0.12) * uRockSilted, 0.0, 1.0);
  vec3 silt = uRockSilt * (0.82 + mid.w * 0.3 + (speckB - 0.5) * 0.3);
  // Round a lake's mouth the bed's own sand (wilds/land.ts SAND, as it looks in the lake's light) has drifted up over the heap's foot, higher in the hollows, so no edge shows where the rock meets it.
  float sand = 0.0;
  for (int i = 0; i < uOpenCount; i++) {
    vec3 v = P - uOpenAt[i].xyz; float off = length(v.xz) - uOpenAt[i].w;
    if (uOpenDir[i].w < 1.0 || off < 0.6 || off > 9.0 || v.y < -3.0) continue;
    // (Over the basin's own slope: the bed lies about this high where the heap ends, 2 to 4 m out.)
    float over = v.y - 0.25 * (off - 1.5);
    sand = max(sand, smoothstep(0.6, 1.5, off) * (1.0 - smoothstep(0.15, 0.6, over + mid.w * 0.55 + large.w * 0.5)));
  }
  silt = mix(silt, vec3(0.265, 0.165, 0.118) * (1.0 + (speckB - 0.5) * 0.14), sand); lies = max(lies, sand); deepCalm = sand;
  vec3 soft = normalize(mix(up, vec3(0.0, 1.0, 0.0), sand * 0.9) - (mid.xyz * 0.035 + slope * 0.07) * (1.0 - sand * 0.8));

  // Living crusts: patches on the stone, thicker towards the light, each patch its own colour; they keep to the faces that stand out.
  float day = deepDay(P);
  float where = mid.w * 0.9 + large.w * 0.55 + close.w * 0.35 + (speckB - 0.5) * 0.35 + broad.w * 0.4;
  float life = clamp(uRockLife + day * 0.9, 0.0, 1.0), lo = mix(0.66, 0.02, life);
  float crust = smoothstep(lo, lo + 0.12, where) * (1.0 - lies);
  float kind = clamp(0.5 + broad.w * 1.3 + band * 0.6, 0.0, 1.0);
  vec3 living = mix(uRockCrust, mix(vec3(0.36, 0.13, 0.2), vec3(0.5, 0.32, 0.09), smoothstep(0.45, 0.75, kind)), smoothstep(0.3, 0.55, kind));
  living = mix(living, vec3(0.13, 0.2, 0.06), smoothstep(0.25, 0.8, day) * 0.8) * (0.35 + 0.9 * cavity * (0.5 + speckB));

  diffuseColor.rgb = mix(mix(stone, living, crust * 0.8), silt, lies);
  vec3 lit = normalize(mix(rough, soft, max(lies * 0.8, sand)));
  normal = normalize((viewMatrix * vec4(lit, 0.0)).xyz);
}`;

/** The caves' wall material. The geometry needs positions and smooth normals; with \`baked\` also \`aDeep\` (bake.ts). */
export function rockMaterial(look: RockLook = {}, options: Omit<DeepOptions, "rock" | "both"> = {}): MeshLambertMaterial {
  const m = new MeshLambertMaterial();
  m.name = "Deep rock";
  return deepMaterial(m, { ...options, rock: { uniforms: rockUniforms(look) } });
}
