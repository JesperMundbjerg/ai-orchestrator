// Atlantis's one material: the painted stuffs (kit.ts) with the years laid over them per pixel in world metres (silt on
// what faces up, growth, stains running down walls, patches of crust), and everything in the city that shines: windows,
// lamps, crystals, the pearl. Under the shared look (../deep/look), which brings the light and the water.
import { MeshStandardMaterial, type DataArrayTexture, type Texture } from "three";
import { deepMaterial } from "../deep/look/material.ts";
import { LAMPLIGHT, STEEP } from "./lamplight.ts";
import { ORIGIN, PEARL } from "./plan.ts";

/** What each instance carries beside its tint, in one number: how far this form of it has dissolved (0 whole to 1 gone), whether it is the simple form, and its own seed. */
export const instanceCode = (gone: number, far: boolean, seed: number): number => Math.round(gone * 255) + (far ? 256 : 0) + Math.min(0.998, seed);

// None of these is `flat`, though what a stuff is, how it shines and the seed are the same at a triangle's three corners:
// for a flat one Chrome on a Mac rewrites the indices of every single draw of the batch, 0.2 ms each. They are rounded instead.
const VARYINGS = /* glsl */ `
varying vec2 vCityUv;
varying vec4 vCityTint;
varying vec3 vCityNormal;
varying vec3 vCityStuff;
varying float vCityGone;
varying float vCityUnder;
`;

/**
 * `cut`: for lace, for sand that thins out over the bed, and for what is dissolving, the only pieces with holes in them. All the rest is drawn without a single
 * `discard`, since one in a shader makes the GPU shade everything behind everything.
 */
export function cityMaterial(stuffs: DataArrayTexture, lamps: Texture, uvScale: number, tintScale: number, reach: number, cut: boolean): MeshStandardMaterial {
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
  // (sand and broken stone keep their own colour)
  vCityTint = vec4(aTint.rgb * ${tintScale.toFixed(1)} * (aStuff.x == 14.0 || aStuff.x == 11.0 ? vec3(1.0) : own.rgb), aTint.a);
  vCityNormal = normalize(mat3(stand) * objectNormal);
  vCityStuff = vec3(aStuff.x, aStuff.y, floor(fract(own.a) * 512.0));
  vCityUnder = aStuff.z;
  if (aStuff.w > 0.0) {
    // What grows leans with the slow current and back, its tips furthest and last.
    vec3 root = (stand * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float bend = aStuff.w / 255.0, t = uDeepTime * 0.55 - bend * 1.3 + root.x * 0.13 + root.z * 0.11;
    vec2 lean = vec2(sin(t) + 0.45 * sin(t * 2.3 + root.z), cos(t * 0.83 + root.x * 0.2) + 0.4 * sin(t * 1.9 + position.x * 400.0)) * 0.19 * bend;
    transformed.xz += lean / ${reach.toFixed(1)};
  }
  // Of the near form the pixels under it are gone; of the simple form (negative) those over it: together they are whole.
  vCityGone = code >= 256.0 ? (256.0 - code) / 255.0 : code / 255.0;
}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform highp sampler2DArray uStuffs;\nuniform sampler2D uLamps;\n${VARYINGS}${GLSL}`)
      .replace("#include <map_fragment>", city(cut))
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = cityRough;")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = cityMetal;")
      .replace("#include <normal_fragment_maps>", "normal = cityBump(-vViewPosition, normal, cityRise, faceDirection);")
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance += cityShine(cityColor.rgb, normal, normalize(vViewPosition)) + diffuseColor.rgb * cityLamps(vDeepWorld, normalize(vCityNormal) + (inverseTransformDirection(normal, viewMatrix) - normalize(vCityNormal)) * 1.5);");
  };
  return deepMaterial(m, {
    key: `atlantis:${uvScale}:${tintScale}:${reach}:${cut}`,
    // Daylight as the openings give it, over the little that the whole hall is filled with; none under the hill; openness as Blender worked it out.
    open: "vec2(vCityUnder > 0.5 ? 0.0 : max(deepDayHere, 0.46), 0.25 + 0.75 * vCityTint.a)",
  });
}

const GLSL = /* glsl */ `
// Which stuff, how it shines, and the piece's own seed.
vec3 cityKind() { return floor(vCityStuff + 0.5) * vec3(1.0, 1.0, 1.0 / 512.0); }
// The height's rise across the pixel, in metres, and the normal it bends.
vec3 cityBump(vec3 at, vec3 n, vec2 rise, float face) {
  vec3 dx = dFdx(at), dy = dFdy(at);
  vec3 r1 = cross(dy, n), r2 = cross(n, dx);
  float det = dot(dx, r1) * face;
  return normalize(abs(det) * n - sign(det) * (rise.x * r1 + rise.y * r2));
}
vec4 cityNoise(vec3 p) { return texture(uDeepNoise, p) * 2.0 - 1.0; }
float cityHash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
const vec3 AMBER = vec3(1.0, 0.4, 0.085);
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
  vec2 to = (here.gb * 2.0 - 1.0) * ${STEEP.toFixed(1)};
  // (a: how high the lamps hereabouts burn, over the hall's floor)
  float up = (here.a * ${LAMPLIGHT.high.toFixed(1)} + ${LAMPLIGHT.y.toFixed(1)}) - p.y, away = up / 3.4;
  vec3 dir = normalize(vec3(to.x * 9.0, clamp(up * 0.3, -1.0, 1.0) * 0.5 + 0.12, to.y * 9.0));
  float wrap = clamp(dot(n, dir) * 0.6 + 0.5, 0.0, 1.0);
  return vec3(1.0, 0.56, 0.24) * strong * strong * 7.5 * (0.35 + 0.65 * vCityTint.a) * wrap * wrap / (1.0 + away * away);
}

// What shines by itself.
vec3 cityShine(vec3 stuff, vec3 n, vec3 eye) {
  float kind = cityKind().y;
  if (kind < 0.5) return vec3(0.0);
  float facing = clamp(dot(n, eye), 0.0, 1.0);
  if (kind < 251.0) {
    // A window: somebody left the light on in about half of them, each at its own strength, breathing a little.
    float own = cityHash(kind + cityKind().z * 311.0), lit = step(own, 0.66) * (0.5 + own);
    float breath = 0.88 + 0.12 * sin(uDeepTime * (0.5 + own) + own * 40.0);
    // Redder the further off it stands: the water takes the red first, and a window is to read warm from across the town.
    float off = distance(vDeepWorld, cameraPosition);
    return stuff * stuff * mix(AMBER, vec3(1.0, 0.52, 0.17), own) * vec3(1.0 + off * 0.012, 1.0, 1.0 - min(0.6, off * 0.01)) * (lit * breath * 9.5 + 0.02);
  }
  if (kind > 254.5) return mix(AMBER * vec3(1.0, 0.72, 0.5), vec3(1.0, 0.78, 0.46) * 1.5, facing * facing) * (0.9 + 0.1 * sin(uDeepTime * 1.3 + cityKind().z * 60.0)) * 1.9;
  // The day itself, seen through a crack in the roof.
  if (kind < 252.5) return vec3(0.12, 0.6, 0.78) * vCityTint.r * vCityTint.r * (0.55 + 0.6 * cityNoise(vec3(vDeepWorld.xz * 0.16, uDeepTime * 0.02)).w);
  if (kind > 253.5) {
    float vein = cityNoise(vDeepWorld * 1.1).w;
    return TEAL * (0.07 + 0.42 * pow(1.0 - facing, 1.5) + 0.25 * smoothstep(0.0, 0.5, vein));
  }
  // The pearl: lit from inside, slow milk turning in it, the colours of shell towards its rim.
  vec3 p = vDeepWorld - vec3(${[ORIGIN.x + PEARL.x, ORIGIN.y + PEARL.y, ORIGIN.z + PEARL.z].map((v) => v.toFixed(2)).join(", ")});
  // (turned about its own middle, faster near the poles, so the milk winds up into a swirl)
  float turn = uDeepTime * 0.05 + p.y * 0.9, c = cos(turn), t = sin(turn);
  p = vec3(c * p.x - t * p.z, p.y, t * p.x + c * p.z);
  vec4 a = textureLod(uDeepNoise, p * 0.085 + vec3(0.0, uDeepTime * 0.003, 0.0), 0.0) * 2.0 - 1.0;
  vec4 b = textureLod(uDeepNoise, p * vec3(0.1, 0.26, 0.1) + a.xyz * 0.24 + 0.3, 0.0) * 2.0 - 1.0;
  float milk = smoothstep(-0.28, 0.32, b.w + a.w * 0.5), rim = pow(1.0 - facing, 1.6);
  vec3 sheen = mix(vec3(1.0, 0.74, 0.5), vec3(1.0, 0.5, 0.52), smoothstep(-0.15, 0.25, a.x));
  sheen = mix(sheen, vec3(0.36, 0.8, 0.9), smoothstep(0.3, 0.95, rim + b.y * 0.35));
  return sheen * mix(0.13, 1.0, milk) * mix(1.1, 0.4, rim);
}
`;

/** In place of <map_fragment>: the stuff, its height, and what has come over it. Layers by number: atlantis_paint.py LAYERS. */
const city = (cut: boolean) => /* glsl */ `
${cut ? `if (vCityGone != 0.0) {
  float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (vCityGone > 0.0 ? dither < vCityGone : dither >= 1.0 + vCityGone) discard;
}` : ""}
float cityLayer = floor(cityKind().x + 0.5), cityGlow = cityKind().y, cityEye = distance(vDeepWorld, cameraPosition);
vec2 cityDx = dFdx(vCityUv), cityDy = dFdy(vCityUv);
vec4 cityColor = texture(uStuffs, vec3(vCityUv, cityLayer));
${cut ? `if (cityLayer == 18.0) {
  // Lace: only the net is there; far off, where its holes are smaller than a pixel, a part of the pixels.
  float fine = clamp(length(vec2(length(cityDx), length(cityDy))) * 60.0, 0.0, 1.0);
  if (cityColor.a < mix(0.42, 0.3 + 0.35 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))), fine)) discard;
}` : ""}
vec2 cityRise = vec2(0.0);
float cityDeep = (cityLayer > 15.5 ? 0.02 : 0.075) * (1.0 - smoothstep(16.0, 34.0, cityEye));
if (cityDeep > 0.0) cityRise = (vec2(texture(uStuffs, vec3(vCityUv + cityDx, cityLayer)).a, texture(uStuffs, vec3(vCityUv + cityDy, cityLayer)).a) - cityColor.a) * cityDeep;
float cityMetal = cityLayer == 5.0 ? 0.55 : cityLayer == 13.0 ? 0.75 : 0.0;
float cityRough = cityLayer == 5.0 ? 0.48 : cityLayer == 6.0 ? 0.42 : cityLayer == 7.0 || cityLayer == 15.0 ? 0.5 : cityLayer == 10.0 ? 0.38 : cityLayer == 13.0 ? 0.32 : 0.86;
{
  vec3 P = vDeepWorld, N = normalize(vCityNormal) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 color = cityColor.rgb * vCityTint.rgb;
  float open = vCityTint.a;
  if (cityLayer < 15.5 && (cityGlow < 0.5 || cityGlow > 250.5)) {
    vec4 broad = cityNoise(P / 13.0), mid = cityNoise(P.zxy / 3.1 + 0.37);
    float streak = cityNoise(vec3(P.x * 0.55, P.y * 0.045, P.z * 0.55) + 0.7).w, wall = 1.0 - smoothstep(0.35, 0.75, abs(N.y));
    bool soft = cityLayer == 14.0;
    // Stains down the walls, and the whole stone paler and darker in clouds.
    // Statues, carvings and shell keep their shapes: the years lie thinner on them.
    float fine = cityLayer == 8.0 || cityLayer == 10.0 || cityLayer == 4.0 ? 0.45 : cityLayer == 9.0 ? 0.7 : 1.0;
    vec4 grit = cityEye < 28.0 ? cityNoise(P / 0.47) * (1.0 - smoothstep(16.0, 28.0, cityEye)) : vec4(0.0);
    // Sand thins out at a bank's rim (blue over red, atlantis_growth.py): it lies longest in the bed's hollows, then single grains.
    float thin = soft ? clamp(vCityTint.b - vCityTint.r, 0.0, 1.0) : 0.0;
    if (soft) color.b = cityColor.b * min(vCityTint.b, vCityTint.r);
${cut ? `    if (thin > 0.0) {
      // (grains that lie still in the sand, fewer and fewer; a smoother edge by alpha to coverage costs the whole batch 0.9 ms)
      float lie = 0.5 + (0.62 + mid.w * 0.5 + grit.w * 0.14 - thin) / 0.5;
      if (lie < 0.5 + cityNoise(P / 0.11).w * 0.7 + 0.5 * (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5)) discard;
    }` : ""}
    color *= 1.0 - thin * 0.45;
    color *= 1.0 + broad.w * 0.45 * fine;
    color *= mix(1.0, mix(1.0, 0.52, fine), wall * smoothstep(0.02, 0.45, streak + mid.w * 0.25));
    // Growth: a dark olive felt in the damp corners, brighter crusts here and there.
    float felt = smoothstep(0.06, 0.5, broad.w * 0.7 + mid.w * 0.65 + (1.0 - open) * 0.25 + grit.w * 0.3) * (soft || cityGlow > 0.5 ? 0.0 : 0.62 * fine);
    color = mix(color, vec3(0.085, 0.105, 0.045) * (0.7 + cityColor.a), felt);
    float crust = smoothstep(0.4, 0.5, mid.w * 0.9 + broad.y * 0.3 + grit.w * 0.55) * (soft || cityGlow > 0.5 || vCityUnder > 0.5 ? 0.0 : 0.7 * fine);
    color = mix(color, mix(vec3(0.44, 0.3, 0.13), vec3(0.42, 0.34, 0.42), smoothstep(-0.2, 0.3, broad.x)) * (0.35 + cityColor.a * 0.6 + grit.w * 0.9), crust);
    // Silt where things face up, thickest out of the current's way; more in the hollows of the stone.
    float lies = smoothstep(0.5, 0.95, N.y + mid.w * 0.3 + broad.w * 0.3 - cityColor.a * 0.35 + (1.0 - open) * 0.3) * (soft || cityGlow > 0.5 ? 0.0 : cityLayer == 15.0 || cityLayer == 13.0 || vCityUnder > 0.5 ? 0.12 : 0.86);
    color = mix(color, vec3(0.46, 0.4, 0.29) * (0.85 + mid.w * 0.4), lies);
    cityRough = mix(cityRough, 0.95, max(lies, max(felt, crust)));
    cityMetal *= 1.0 - max(lies, max(felt, crust));
    cityRise *= 1.0 - lies * 0.75;
  }
  // What shines is not lit by its own light as well.
  diffuseColor.rgb = cityGlow > 250.5 ? color * 0.06 : color * mix(0.55, 1.0, open);
  // The torch is as strong as dark rock asks: pale stone takes the most of it softly, and keeps its courses and carving.
  if (uTorchAt.w > 0.001) { vec3 cityTo; diffuseColor.rgb /= 1.0 + torchAt(P, cityTo).g * 0.2; }
}
`;
