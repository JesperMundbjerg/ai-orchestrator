// The caves' stone, drawn per pixel in world metres: beds of layered rock, broken faces, cracks, silt
// on whatever faces up, and living crusts that thicken towards the light and show their colours only
// in a torch's. No textures but the shared noise, whose mips take out what is finer than a pixel.
import { Color, MeshStandardMaterial } from "three";
import { SLOPE } from "./noise.ts";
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

export const ROCK_UNIFORMS_GLSL = /* glsl */ `
uniform vec3 uRockPale; uniform vec3 uRockDark; uniform vec3 uRockSilt; uniform vec3 uRockCrust;
uniform float uRockLife; uniform float uRockSilted; uniform float uRockLayered;
// The stone's noise at p: slope (xyz, per unit of p) and height (w, about -0.7 to 0.7).
vec4 deepNoise(vec3 p) { vec4 t = texture(uDeepNoise, p, -0.6) * 2.0 - 1.0; return vec4(t.xyz * ${SLOPE.toFixed(1)}, t.w); }
// Turned apart from each other and from the beds, so the noise's own tiling never lines up with itself.
const mat3 ROCK_A = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);
const mat3 ROCK_B = mat3(0.7071, -0.5, 0.5, 0.0, 0.7071, 0.7071, -0.7071, -0.5, 0.5);
// Noise at p in metres, its volume "size" metres across, turned by m: slope back in world metres.
vec4 rockNoise(vec3 p, mat3 m, float size) { vec4 n = deepNoise(m * p / size); return vec4(n.xyz * m / size, n.w); }
`;

/** Runs after <normal_fragment_maps>: sets diffuseColor, roughnessFactor and normal. */
export const ROCK_GLSL = /* glsl */ `
{
  vec3 P = vDeepWorld, up = normalize(vDeepNormal);
  float eyeDist = length(P - cameraPosition);
  vec4 broad = rockNoise(P, ROCK_A, 31.7);
  vec4 mid = rockNoise(P + broad.w * vec3(2.3, -1.1, 1.7), ROCK_B, 7.3);
  vec4 small = rockNoise(P, ROCK_A, 1.63);
  vec4 fine = eyeDist < 14.0 ? rockNoise(P, ROCK_B, 0.31) * (1.0 - smoothstep(8.0, 14.0, eyeDist)) : vec4(0.0);

  // Beds: noise squeezed flat, dipping a little and bent by the broad forms, so they thin out and come back.
  vec3 bend = vec3(0.11, 1.0, -0.07) + broad.xyz * 2.2;
  float bedY = dot(P, vec3(0.11, 1.0, -0.07)) + broad.w * 2.2 + mid.w * 0.22;
  vec4 bedA = deepNoise(vec3(P.x * 0.045, bedY * 0.17, P.z * 0.045) + 0.31);
  vec4 bedB = deepNoise(vec3(P.x * 0.15, bedY * 0.55, P.z * 0.15) + 0.67);
  // Ledges: each bed's edge stands out, the seam under it cut back.
  float seam = 1.0 - smoothstep(0.0, 0.13, abs(bedA.w)), ledge = bedA.w * 0.9 + bedB.w * 0.38;
  vec3 slope = bend * (bedA.y * 0.17 * 0.9 * 0.36 + bedB.y * 0.55 * 0.38 * 0.17) * uRockLayered;
  slope += mid.xyz * 0.55 + small.xyz * 0.17 + fine.xyz * 0.032;
  // Seen along its face, a bump would hide behind the next one: less of it there, or the wall looks combed.
  slope *= mix(0.3, 1.0, smoothstep(0.05, 0.6, abs(dot(up, normalize(cameraPosition - P)))));
  // Cracks: where the middle noise passes through nothing, a thin dark line, only here and there.
  float crack = (1.0 - smoothstep(0.0, 0.035, abs(mid.w + small.w * 0.1))) * smoothstep(0.0, 0.25, broad.w + 0.1);

  float height = ledge * uRockLayered + mid.w * 0.5 + small.w * 0.35;
  float cavity = clamp(0.62 + height * 0.75 - crack * 0.35 - seam * 0.22 * uRockLayered + fine.w * 0.4, 0.12, 1.3);
  vec3 stone = mix(uRockDark, uRockPale, clamp(0.5 + bedA.w * 1.1 * uRockLayered + bedB.w * 0.7 * uRockLayered + mid.w * 0.35 + small.w * 0.25, 0.0, 1.0));
  // Iron stains along some beds.
  stone = mix(stone, stone * vec3(1.35, 0.82, 0.52), smoothstep(0.12, 0.45, bedB.w + broad.w * 0.8) * 0.75);
  stone *= cavity;

  vec3 rough = normalize(up - (slope - up * dot(slope, up)));
  // Silt on what faces up, its edge broken by the stone under it, its own surface soft.
  float lies = smoothstep(0.42, 0.74, rough.y * 0.6 + up.y * 0.45 + mid.w * 0.22 - height * 0.14) * min(uRockSilted, 1.5);
  lies = clamp(lies, 0.0, 1.0);
  vec3 soft = normalize(up - ((mid.xyz * 0.14 + small.xyz * 0.035 + fine.xyz * 0.006) - up * dot(mid.xyz * 0.14 + small.xyz * 0.035, up)));
  vec3 silt = uRockSilt * (0.78 + mid.w * 0.35 + small.w * 0.25 + fine.w * 0.3);

  // Living crusts: patches on the stone, thicker towards the light, each patch its own colour.
  float day = deepDay(P);
  float where = mid.w * 0.9 + small.w * 0.55 + fine.w * 0.15 + broad.w * 0.4;
  float life = clamp(uRockLife + day * 0.9, 0.0, 1.0), lo = mix(0.62, -0.05, life);
  float crust = smoothstep(lo, lo + 0.09, where) * (1.0 - lies * 0.85);
  float kind = clamp(0.5 + broad.w * 1.3 + bedB.w * 0.5, 0.0, 1.0);
  vec3 living = mix(uRockCrust, mix(vec3(0.42, 0.16, 0.24), vec3(0.62, 0.42, 0.12), smoothstep(0.45, 0.75, kind)), smoothstep(0.3, 0.55, kind));
  living = mix(living, vec3(0.16, 0.24, 0.07), smoothstep(0.25, 0.8, day) * 0.75) * (0.6 + 0.9 * clamp(0.5 + small.w + fine.w * 0.8, 0.0, 1.0));

  vec3 color = mix(stone, living, crust * 0.85);
  diffuseColor.rgb = mix(color, silt, lies);
  // Wet stone: some faces nearly polished, silt and crusts dull.
  roughnessFactor = mix(mix(clamp(0.5 - mid.w * 0.35 + small.w * 0.25, 0.26, 0.85), 0.85, crust), 0.95, lies);
  vec3 lit = normalize(mix(rough, soft, lies * 0.85));
  normal = normalize((viewMatrix * vec4(lit, 0.0)).xyz);
}`;

/** The caves' wall material. The geometry needs positions and smooth normals; with \`baked\` also \`aDeep\` (bake.ts). */
export function rockMaterial(look: RockLook = {}, options: Omit<DeepOptions, "rock" | "both"> = {}): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ roughness: 0.7, metalness: 0 });
  m.name = "Deep rock";
  return deepMaterial(m, { ...options, rock: { uniforms: rockUniforms(look) } });
}
