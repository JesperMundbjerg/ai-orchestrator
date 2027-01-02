// Atlantis's one material: the painted stuffs (kit.ts) with the years laid over them per pixel in world metres (silt on
// what faces up, growth, stains running down walls, patches of crust), and everything in the city that shines: windows,
// lamps, crystals, the pearl. Under the shared look (../deep/look), which brings the light and the water.
import { MeshStandardMaterial, type DataArrayTexture, type Texture } from "three";
import { deepMaterial } from "../deep/look/material.ts";
import { LAMPLIGHT } from "./lamplight.ts";

/** What each instance carries beside its tint, in one number: how far this form of it has dissolved (0 whole to 1 gone), whether it is the simple form, and its own seed. */
export const instanceCode = (gone: number, far: boolean, seed: number): number => Math.round(gone * 255) + (far ? 256 : 0) + Math.min(0.998, seed);

const VARYINGS = /* glsl */ `
varying vec2 vCityUv;
varying vec4 vCityTint;
varying vec3 vCityNormal;
flat varying vec3 vCityStuff;
varying float vCityGone;
flat varying float vCityUnder;
`;

export function cityMaterial(stuffs: DataArrayTexture, lamps: Texture, uvScale: number, tintScale: number): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ roughness: 1, metalness: 0 });
  m.name = "Atlantis";
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uStuffs = { value: stuffs };
    shader.uniforms.uLamps = { value: lamps };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nattribute vec4 aTint;\nattribute vec4 aStuff;\n${VARYINGS}`)
      .replace("#include <begin_vertex>", /* glsl */ `#include <begin_vertex>
{
  vec4 own = getBatchingColor(getIndirectIndex(gl_DrawID));
  mat4 stand = modelMatrix * batchingMatrix;
  float code = floor(own.a);
  vCityUv = vec2(uv.x, -uv.y) * ${uvScale.toFixed(1)};
  vCityTint = vec4(aTint.rgb * ${tintScale.toFixed(1)} * own.rgb, aTint.a);
  vCityNormal = normalize(mat3(stand) * objectNormal);
  vCityStuff = vec3(aStuff.x, aStuff.y, fract(own.a));
  vCityUnder = aStuff.z;
  // Of the near form the pixels under it are gone; of the simple form (negative) those over it: together they are whole.
  vCityGone = code >= 256.0 ? (256.0 - code) / 255.0 : code / 255.0;
}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform highp sampler2DArray uStuffs;\nuniform sampler2D uLamps;\n${VARYINGS}${GLSL}`)
      .replace("#include <map_fragment>", CITY)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = cityRough;")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = cityMetal;")
      .replace("#include <normal_fragment_maps>", "normal = cityBump(-vViewPosition, normal, cityRise, faceDirection);")
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance += cityShine(cityColor.rgb, normal, normalize(vViewPosition)) + diffuseColor.rgb * cityLamps(vDeepWorld, normalize(vCityNormal) + (inverseTransformDirection(normal, viewMatrix) - normalize(vCityNormal)) * 1.5);");
  };
  return deepMaterial(m, {
    key: `atlantis:${uvScale}:${tintScale}`,
    // Daylight as the openings give it, over the little that the whole hall is filled with; none under the hill; openness as Blender worked it out.
    open: "vec2(vCityUnder > 0.5 ? 0.0 : max(deepDay(vDeepWorld), 0.3), 0.25 + 0.75 * vCityTint.a)",
  });
}

const GLSL = /* glsl */ `
// The height's rise across the pixel, in metres, and the normal it bends.
vec3 cityBump(vec3 at, vec3 n, vec2 rise, float face) {
  vec3 dx = dFdx(at), dy = dFdy(at);
  vec3 r1 = cross(dy, n), r2 = cross(n, dx);
  float det = dot(dx, r1) * face;
  return normalize(abs(det) * n - sign(det) * (rise.x * r1 + rise.y * r2));
}
vec4 cityNoise(vec3 p) { return texture(uDeepNoise, p) * 2.0 - 1.0; }
float cityHash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
const vec3 AMBER = vec3(1.0, 0.5, 0.16);
const vec3 TEAL = vec3(0.16, 0.9, 0.78);

// The light of every lamp and lit front together (lamplight.ts), for a face n at p: from the side it is strongest on.
vec3 cityLamps(vec3 p, vec3 n) {
  vec2 at = (p.xz - vec2(${LAMPLIGHT.x.toFixed(1)}, ${LAMPLIGHT.z.toFixed(1)})) / ${LAMPLIGHT.side.toFixed(1)} + 0.5;
  vec4 here = texture2D(uLamps, at);
  float strong = here.r;
  if (vCityUnder > 0.5) {
    // The treasure room's own four lamps, and what of them finds its way down the passage.
    vec3 mid = vec3(${LAMPLIGHT.x.toFixed(1)}, ${(LAMPLIGHT.y + 2.6).toFixed(1)}, ${LAMPLIGHT.z.toFixed(1)}) - p;
    float d2 = dot(mid, mid);
    return vec3(1.0, 0.6, 0.27) * (0.25 + 0.75 * clamp(dot(n, normalize(mid)) * 0.6 + 0.5, 0.0, 1.0)) * (0.3 + 0.7 * vCityTint.a) * 0.95 / (1.0 + d2 * 0.012);
  }
  if (strong < 0.004) return vec3(0.0);
  float e = 1.5 / ${LAMPLIGHT.cells.toFixed(1)};
  vec2 to = vec2(texture2D(uLamps, at + vec2(e, 0.0)).r - texture2D(uLamps, at - vec2(e, 0.0)).r, texture2D(uLamps, at + vec2(0.0, e)).r - texture2D(uLamps, at - vec2(0.0, e)).r);
  // (a: how high the lamps hereabouts burn, over the hall's floor)
  float up = (here.a * ${LAMPLIGHT.high.toFixed(1)} + ${LAMPLIGHT.y.toFixed(1)}) - p.y, away = up / 3.4;
  vec3 dir = normalize(vec3(to.x * 9.0, clamp(up * 0.3, -1.0, 1.0) * 0.5 + 0.12, to.y * 9.0));
  float wrap = clamp(dot(n, dir) * 0.6 + 0.5, 0.0, 1.0);
  return vec3(1.0, 0.56, 0.24) * strong * strong * 7.5 * (0.35 + 0.65 * vCityTint.a) * wrap * wrap / (1.0 + away * away);
}

// What shines by itself.
vec3 cityShine(vec3 stuff, vec3 n, vec3 eye) {
  float kind = vCityStuff.y;
  if (kind < 0.5) return vec3(0.0);
  float facing = clamp(dot(n, eye), 0.0, 1.0);
  if (kind < 251.0) {
    // A window: somebody left the light on in about half of them, each at its own strength, breathing a little.
    float own = cityHash(kind + vCityStuff.z * 311.0), lit = step(own, 0.5) * (0.45 + own);
    float breath = 0.88 + 0.12 * sin(uDeepTime * (0.5 + own) + own * 40.0);
    return stuff * stuff * mix(AMBER, vec3(1.0, 0.66, 0.34), own) * (lit * breath * 5.5 + 0.02);
  }
  if (kind > 254.5) return mix(AMBER * vec3(1.0, 0.72, 0.5), vec3(1.0, 0.78, 0.46) * 1.5, facing * facing) * (0.9 + 0.1 * sin(uDeepTime * 1.3 + vCityStuff.z * 60.0)) * 1.9;
  // The day itself, seen through a crack in the roof.
  if (kind < 252.5) return vec3(0.16, 0.72, 0.9) * (1.1 + 0.9 * cityNoise(vec3(vDeepWorld.xz * 0.16, uDeepTime * 0.02)).w);
  if (kind > 253.5) {
    float vein = cityNoise(vDeepWorld * 1.1).w;
    return TEAL * (0.07 + 0.42 * pow(1.0 - facing, 1.5) + 0.25 * smoothstep(0.0, 0.5, vein));
  }
  // The pearl: lit from inside, slow milk turning in it, the colours of shell towards its rim.
  vec3 p = vDeepWorld * 0.055 + vec3(0.0, uDeepTime * 0.0022, 0.0);
  vec4 a = textureLod(uDeepNoise, p, 1.0) * 2.0 - 1.0;
  vec4 b = textureLod(uDeepNoise, p * vec3(1.0, 2.6, 1.0) + a.xyz * 0.16 + vec3(0.0, -uDeepTime * 0.003, 0.3), 1.5) * 2.0 - 1.0;
  float milk = smoothstep(-0.4, 0.4, b.w + a.w * 0.5), rim = pow(1.0 - facing, 1.6);
  vec3 sheen = mix(vec3(1.0, 0.8, 0.62), vec3(1.0, 0.62, 0.66), smoothstep(-0.2, 0.3, a.x));
  sheen = mix(sheen, vec3(0.5, 0.86, 0.9), smoothstep(0.25, 0.95, rim + b.y * 0.25));
  return sheen * mix(0.3, 1.0, milk) * mix(1.05, 0.34, rim);
}
`;

/** In place of <map_fragment>: the stuff, its height, and what has come over it. Layers by number: atlantis_paint.py LAYERS. */
const CITY = /* glsl */ `
if (vCityGone != 0.0) {
  float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (vCityGone > 0.0 ? dither < vCityGone : dither >= 1.0 + vCityGone) discard;
}
float cityLayer = floor(vCityStuff.x + 0.5), cityGlow = vCityStuff.y, cityEye = distance(vDeepWorld, cameraPosition);
vec2 cityDx = dFdx(vCityUv), cityDy = dFdy(vCityUv);
vec4 cityColor = texture(uStuffs, vec3(vCityUv, cityLayer));
vec2 cityRise = vec2(0.0);
float cityDeep = 0.075 * (1.0 - smoothstep(22.0, 60.0, cityEye));
if (cityDeep > 0.0) cityRise = (vec2(texture(uStuffs, vec3(vCityUv + cityDx, cityLayer)).a, texture(uStuffs, vec3(vCityUv + cityDy, cityLayer)).a) - cityColor.a) * cityDeep;
float cityMetal = cityLayer == 5.0 ? 0.55 : cityLayer == 13.0 ? 0.75 : 0.0;
float cityRough = cityLayer == 5.0 ? 0.48 : cityLayer == 6.0 ? 0.42 : cityLayer == 7.0 || cityLayer == 15.0 ? 0.5 : cityLayer == 10.0 ? 0.38 : cityLayer == 13.0 ? 0.32 : 0.86;
{
  vec3 P = vDeepWorld, N = normalize(vCityNormal) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 color = cityColor.rgb * vCityTint.rgb;
  float open = vCityTint.a;
  if (cityGlow < 0.5 || cityGlow > 250.5) {
    vec4 broad = cityNoise(P / 13.0), mid = cityNoise(P.zxy / 3.1 + 0.37);
    float streak = cityNoise(vec3(P.x * 0.55, P.y * 0.045, P.z * 0.55) + 0.7).w, wall = 1.0 - smoothstep(0.35, 0.75, abs(N.y));
    bool soft = cityLayer == 14.0;
    // Stains down the walls, and the whole stone paler and darker in clouds.
    // Statues, carvings and shell keep their shapes: the years lie thinner on them.
    float fine = cityLayer == 8.0 || cityLayer == 10.0 || cityLayer == 4.0 ? 0.45 : cityLayer == 9.0 ? 0.7 : 1.0;
    vec4 grit = cityEye < 40.0 ? cityNoise(P / 0.47) * (1.0 - smoothstep(25.0, 40.0, cityEye)) : vec4(0.0);
    color *= 1.0 + broad.w * 0.45 * fine;
    color *= mix(1.0, mix(1.0, 0.52, fine), wall * smoothstep(0.02, 0.45, streak + mid.w * 0.25));
    // Growth: a dark olive felt in the damp corners, brighter crusts here and there.
    float felt = smoothstep(0.06, 0.5, broad.w * 0.7 + mid.w * 0.65 + (1.0 - open) * 0.25 + grit.w * 0.3) * (soft || cityGlow > 0.5 ? 0.0 : 0.62 * fine);
    color = mix(color, vec3(0.085, 0.105, 0.045) * (0.7 + cityColor.a), felt);
    float crust = smoothstep(0.4, 0.5, mid.w * 0.9 + broad.y * 0.3 + grit.w * 0.55) * (soft || cityGlow > 0.5 || vCityUnder > 0.5 ? 0.0 : 0.7 * fine);
    color = mix(color, mix(vec3(0.5, 0.17, 0.1), vec3(0.55, 0.32, 0.36), smoothstep(-0.2, 0.3, broad.x)) * (0.35 + cityColor.a * 0.6 + grit.w * 0.9), crust);
    // Silt where things face up, thickest out of the current's way; more in the hollows of the stone.
    float lies = smoothstep(0.5, 0.95, N.y + mid.w * 0.3 + broad.w * 0.3 - cityColor.a * 0.35 + (1.0 - open) * 0.3) * (soft || cityGlow > 0.5 ? 0.0 : cityLayer == 15.0 || cityLayer == 13.0 || vCityUnder > 0.5 ? 0.12 : 0.86);
    color = mix(color, vec3(0.46, 0.4, 0.29) * (0.85 + mid.w * 0.4), lies);
    cityRough = mix(cityRough, 0.95, max(lies, max(felt, crust)));
    cityMetal *= 1.0 - max(lies, max(felt, crust));
    cityRise *= 1.0 - lies * 0.75;
  }
  // What shines is not lit by its own light as well.
  diffuseColor.rgb = cityGlow > 250.5 ? color * 0.06 : color * mix(0.55, 1.0, open);
}
`;
