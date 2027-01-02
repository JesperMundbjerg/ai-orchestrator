// How the land is drawn: the terrain's one material and its buffers, for the near chunks (Wilds.tsx)
// and the far massif (mountain/Ski.tsx). The surface comes from the workers (terrainMesh.ts); the
// shader lights it by the height function's own slopes and decides per pixel where snow, rock and
// grass meet and what fine relief lies on them. No textures and nothing per frame in JavaScript.
import { BufferAttribute, BufferGeometry, MeshLambertMaterial } from "three";
import { GRID } from "./land.ts";
import { hazed } from "./haze.ts";
import { holeGlsl } from "../regions/deep/holes.ts";
import { ACROSS, gridIndex, type Surface } from "./terrainMesh.ts";

/**
 * Every layer of relief is noise in world metres, and fades out as it nears a pixel's size (its own
 * footprint, or its phase's change per pixel), so nothing finer than a pixel is ever drawn: no
 * shimmer, and the far massif shows the same land with only its broad layers left.
 */
const VERTEX = `
attribute vec4 aForm;
attribute vec4 aColor;
attribute vec4 aCovers;
varying vec3 vLand;
varying vec3 vLandNormal;
varying vec3 vBare;
varying vec4 vCover;
varying vec2 vLie;`;
const FRAGMENT = `
varying vec3 vLand;
varying vec3 vLandNormal;
varying vec3 vBare;
varying vec4 vCover;
varying vec2 vLie;
// A lattice point's own random, from its coordinates already multiplied by LAND_K (so a cell's
// corners share those products: whole-number products are what noise costs most of).
const uvec3 LAND_K = uvec3(374761393u, 668265263u, 2246822519u);
float landRandom(uint h) { h = (h ^ (h >> 13)) * 1274126177u; return float((h ^ (h >> 16)) >> 8) / 16777216.0; }
// Smooth noise from -0.5 to 0.5 (x), and its slope along both axes (yz).
vec3 landNoise(vec2 p) {
  vec2 i = floor(p), f = p - i, u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0), du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  uvec2 h = uvec2(ivec2(i)) * LAND_K.xy, n = h + LAND_K.xy;
  float a = landRandom(h.x ^ h.y), b = landRandom(n.x ^ h.y), c = landRandom(h.x ^ n.y), d = landRandom(n.x ^ n.y);
  float k = a - b - c + d;
  return vec3(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y - 0.5, du * (vec2(b - a, c - a) + k * u.yx));
}
// The same in space (x), and its slope along all three axes (yzw), for stone: no face of it is stretched.
vec4 landNoise3(vec3 p) {
  vec3 i = floor(p), f = p - i, u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0), du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  uvec3 h = uvec3(ivec3(i)) * LAND_K, n = h + LAND_K;
  uint hh = h.x ^ h.y, nh = n.x ^ h.y, hn = h.x ^ n.y, nn = n.x ^ n.y;
  float a = landRandom(hh ^ h.z), b = landRandom(nh ^ h.z), c = landRandom(hn ^ h.z), d = landRandom(hh ^ n.z);
  float ab = landRandom(nn ^ h.z), bd = landRandom(nh ^ n.z), cd = landRandom(hn ^ n.z), all = landRandom(nn ^ n.z);
  float k1 = b - a, k2 = c - a, k3 = d - a, k4 = a - b - c + ab, k5 = a - c - d + cd, k6 = a - b - d + bd, k7 = b + c + d - a - ab - cd - bd + all;
  return vec4(a + k1 * u.x + k2 * u.y + k3 * u.z + k4 * u.x * u.y + k5 * u.y * u.z + k6 * u.z * u.x + k7 * u.x * u.y * u.z - 0.5,
    du * (vec3(k1, k2, k3) + vec3(k4 * u.y + k6 * u.z, k5 * u.z + k4 * u.x, k6 * u.x + k5 * u.y) + k7 * u.yzx * u.zxy));
}
// A wave's slope at this phase, gone before it is finer than the pixels it is drawn on.
float landWave(float phase) { return cos(phase) * (1.0 - smoothstep(0.9, 2.4, fwidth(phase))); }`;
const SURFACE = `
{
  // Where a tunnel opens in a lake's bed there is no land (regions/deep/holes.ts).
  ${holeGlsl("vLand")}
  vec2 at = vLand.xz;
  float size = max(length(dFdx(at)), length(dFdy(at)));
  vec3 up = normalize(vLandNormal);
  // Broad, middle and small forms: drifts, humps and lumps; and the finest grain. Each is worked out
  // only where it can show: not under stone, on the groomed run, or finer than the pixels here.
  float open = (1.0 - smoothstep(0.75, 0.9, vCover.y)) * (1.0 - smoothstep(0.85, 0.98, vCover.z));
  float broad = 1.0 - smoothstep(2.0, 6.0, size), middle = (1.0 - smoothstep(0.5, 1.6, size)) * open;
  float small = (1.0 - smoothstep(0.08, 0.25, size)) * open * (1.0 - smoothstep(0.8, 0.95, vCover.x)), fine = (1.0 - smoothstep(0.008, 0.03, size)) * open;
  vec3 n1 = broad > 0.0 ? landNoise(at / 7.3) * broad : vec3(0.0);
  vec3 n2 = middle > 0.0 ? landNoise(at.yx / 1.9 + 7.0) * middle : vec3(0.0);
  vec3 n3 = small > 0.0 ? landNoise(at / 0.41 + 3.0) * small : vec3(0.0);
  vec3 n4 = fine > 0.0 ? landNoise(at.yx / 0.045 + 5.0) * fine : vec3(0.0);
  vec2 g1 = n1.yz / 7.3, g2 = n2.zy / 1.9, g3 = n3.yz / 0.41;
  float ragged = n1.x * 0.45 + n2.x * 0.3 + n3.x * 0.16 + n4.x * 0.1;

  // Stone is broken in space, not in plan, so steep faces are as crisp as flat ones.
  vec4 r1 = vec4(0.0), r2 = vec4(0.0);
  if (vCover.y > 0.12) {
    if (size < 1.1) r1 = landNoise3(vLand / 1.1) * (1.0 - smoothstep(0.3, 1.1, size));
    if (size < 0.14) r2 = landNoise3(vLand.yzx / 0.13 + 9.0) * (1.0 - smoothstep(0.035, 0.14, size));
  }

  // Where one gives way to the other: at half their weight, along a ragged line, over a soft edge.
  float snowAt = vCover.x + ragged * 0.55, rockAt = vCover.y + n1.x * 0.2 + r1.x * 0.32 + r2.x * 0.16;
  float snow = smoothstep(0.5 - 0.13 - fwidth(snowAt), 0.5 + 0.13 + fwidth(snowAt), snowAt);
  float rock = snow * smoothstep(0.5 - 0.08 - fwidth(rockAt), 0.5 + 0.08 + fwidth(rockAt), rockAt);
  float groomed = vCover.z * snow * (1.0 - rock);
  float loose = snow * (1.0 - rock) - groomed;

  // Meadow: broad soft patches of lusher and drier grass, and only a fine quiet grain close by. Sand keeps its own colour.
  float green = clamp((vBare.g - vBare.r) * 9.0, 0.0, 1.0);
  float patches = snow < 1.0 ? landNoise(at / 27.0 + 11.0).x + n1.x * 0.45 : 0.0;
  vec3 bare = vBare * (1.0 + patches * 0.16 + n2.x * 0.03 + n3.x * 0.015 + n4.x * 0.13);
  bare = mix(bare, bare * vec3(1.24, 1.07, 0.86), green * smoothstep(-0.05, 0.6, patches));
  // Stone: broken, banded a little by height.
  float strata = sin(vLand.y * 1.7 + n1.x * 5.0) * middle;
  vec3 stone = mix(vec3(0.27, 0.265, 0.26), vec3(0.45, 0.44, 0.425), clamp(0.5 + n1.x * 0.4 + r1.x * 0.16 + r2.x * 0.2 + strata * 0.05, 0.0, 1.0));
  // Snow: bluer in hollows and on the forest floor's shade, whitest on the groomed run.
  vec3 white = mix(vec3(0.93, 0.96, 1.0), vec3(0.98, 0.985, 1.0), vCover.z);
  white = mix(white, vec3(0.5, 0.57, 0.6), vCover.w * 0.55 * smoothstep(-0.35, 0.35, n1.x + n2.x * 0.6 + vCover.w - 0.5));
  vec3 land = mix(mix(bare, white, snow), stone, rock);

  // Relief, as slopes along x, y and z.
  vec2 relief = (g1 * 0.5 + g2 * 0.1) * loose + (g1 * 0.12 + g2 * 0.02) * groomed + (g2 * 0.03 + g3 * 0.002) * (1.0 - snow);
  if (loose > 0.0 && size < 0.3) {
    // Wind ripples in patches, across a wind that wavers.
    vec2 wind = vec2(0.86, 0.51);
    float phase = dot(at, wind) * 15.0 + n1.x * 11.0 + n2.x * 4.0;
    relief += (wind * landWave(phase) * 0.03 * smoothstep(-0.12, 0.25, n1.x + 0.5 * n2.x) + g3 * 0.008 + n4.zy * 0.02) * loose;
  }
  vec3 broken = (r1.yzw * 0.08 + r2.wyz * 0.05) * rock;
  if (groomed > 0.0) {
    // Corduroy down the run, and the seams between the groomer's passes.
    float across = vLie.x * ${ACROSS.toFixed(1)};
    vec2 slope = vec2(dFdx(across), dFdy(across));
    vec2 ax = dFdx(at), ay = dFdy(at);
    float det = ax.x * ay.y - ax.y * ay.x;
    vec2 over = abs(det) > 1e-12 ? vec2(slope.x * ay.y - slope.y * ax.y, slope.y * ax.x - slope.x * ay.x) / det : vec2(0.0);
    over /= max(length(over), 1e-3);
    float pass = across / 4.6, seam = (abs(fract(pass) - 0.5) - 0.46) * 4.6;
    relief += over * landWave(across * 125.0) * 0.045 * (1.0 - smoothstep(0.006, 0.024, size)) * groomed;
    land *= 1.0 - groomed * (0.03 * (1.0 - smoothstep(0.0, 0.16 + size * 2.0, abs(seam))) / (1.0 + size * 8.0) + 0.012 * step(0.5, fract(pass * 0.5)) * (1.0 - smoothstep(0.4, 1.6, size)));
  }
  vec3 tilt = vec3(relief.x, 0.0, relief.y) + broken;
  vec3 lit = normalize(up - (tilt - up * dot(tilt, up)));
  normal = normalize((viewMatrix * vec4(lit, 0.0)).xyz);

  // Light under the snow's skin fills its shade blue; hollows take a little less, crests a little more.
  land *= 1.0 - clamp(vLie.y, -0.35, 0.8) * mix(0.16, 0.24, snow);
#if NUM_DIR_LIGHTS > 0
  // By the land's own forms, not the fine relief on them: ribs and ripples are shade, not colour.
  float sun = dot(normalize((viewMatrix * vec4(up, 0.0)).xyz), directionalLights[0].direction);
  land *= mix(vec3(1.0), mix(vec3(0.7, 0.8, 0.98), vec3(1.16, 1.14, 1.1), smoothstep(0.35, 0.98, sun)), snow * (1.0 - rock));
  // Sparkle: a few crystals close by, a pixel or so each and each lit from its own direction, so they turn as the view moves.
  float near = (1.0 - smoothstep(0.012, 0.03, size)) * snow * (1.0 - rock);
  if (near > 0.0) {
    vec2 cell = floor(at / 0.045), in01 = fract(at / 0.045) - 0.5;
    uvec2 k = uvec2(ivec2(cell)) * LAND_K.xy;
    float h = landRandom(k.x ^ k.y);
    float turn = sin(h * 917.0 + dot(normalize(cameraPosition - vLand), vec3(23.0, 17.0, 29.0) * (0.5 + h)));
    totalEmissiveRadiance += vec3(0.75, 0.8, 0.9) * near * step(0.93, h) * smoothstep(0.86, 1.0, turn) * (1.0 - smoothstep(0.6, 1.6, length(in01) * 0.045 / clamp(size, 0.002, 0.012)));
  }
#endif
  diffuseColor.rgb = land;
}`;

/** The land's material: `near` for the resident chunks, `far` for a region's far mesh (haze.ts). */
export function terrainMaterial(mode: "near" | "far"): MeshLambertMaterial {
  const material = new MeshLambertMaterial();
  material.name = `Terrain (${mode})`;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>${VERTEX}`)
      .replace("#include <beginnormal_vertex>", "vec3 objectNormal = vec3(aForm.x, sqrt(max(0.0, 1.0 - dot(aForm.xy, aForm.xy))), aForm.y);")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vLand = (modelMatrix * vec4(position, 1.0)).xyz;
vLandNormal = objectNormal;
vBare = aColor.rgb * aColor.rgb;
vCover = vec4(aColor.a, aCovers.xyz);
vLie = aForm.zw;`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>${FRAGMENT}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>${SURFACE}`);
  };
  material.customProgramCacheKey = () => "wilds-terrain";
  return hazed(material, mode);
}

/** The one index of every chunk: 8×8 cells of two triangles over 9×9 shared vertices. */
export const chunkIndex = () => new BufferAttribute(gridIndex(GRID, GRID), 1);

/**
 * Give a geometry a surface, taking its arrays over as they came from the worker (no copies). A
 * reused geometry keeps its GPU buffers: every chunk has the same number of vertices.
 */
export function showSurface(geometry: BufferGeometry, s: Surface, index: BufferAttribute | null = null): void {
  const put = (name: string, array: Float32Array | Int16Array | Uint8Array, size: number, normalized: boolean) => {
    const had = geometry.getAttribute(name) as BufferAttribute | undefined;
    if (had) { had.array = array; had.needsUpdate = true; } else geometry.setAttribute(name, new BufferAttribute(array, size, normalized));
  };
  put("position", s.positions, 3, false);
  put("aForm", s.form, 4, true);
  put("aColor", s.colors, 4, true);
  put("aCovers", s.covers, 4, true);
  if (index) geometry.setIndex(index);
  geometry.computeBoundingSphere();
}
