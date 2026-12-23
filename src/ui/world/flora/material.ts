// The flora's one material: bark, leaves and rock from one atlas, cut by alpha with the edge given to
// the multisample mask (no blending, no sorting). `_flora` (scripts/blender/flora.py) holds, per
// vertex, the light that reaches it, how much of the instance's tint it takes, how far it moves in
// the wind, and how much moss may grow there; `_pivot` the point it is taken in to as a tree is thinned
// from afar, and when (0: it stays; -1: all along, a leaf card losing its bend); `_face` the way a flat card faces;
// `floraSnow`, per instance, the snow lying on what faces up. Lambert: nothing here shines.
import { THIN, WAIST } from "./stand.ts";
import { AddEquation, CustomBlending, DoubleSide, MeshLambertMaterial, OneFactor, ZeroFactor, type IUniform, type Texture } from "three";

/** Sway in the vertex shader on the caller's clock (the garden); without it nothing moves and nothing asks for frames. */
export interface Wind { time: IUniform<number>; reach: number }

/** Leaves nearer the eye than the first are not drawn, further than the second whole. */
export const NEAR_CLEAR: readonly [number, number] = [1.6, 3.4];

/** Bark and leaves lose the normal map's relief between these distances. */
const RELIEF = [20, 45] as const;
/** How many metres one leaf card takes to draw in. */
const TAKEN = 12;

/**
 * The light on a leaf or stone outside, where nothing casts a real shadow: three's own Lambert sum.
 * From afar it is worked out per vertex, which on a round crown looks the same and is most of what a
 * pixel of forest costs; nearer, per pixel with the relief, blended over RELIEF.
 */
const LIGHT = `
vec3 floraLight(vec3 n) {
  vec3 light = ambientLightColor;
  #if NUM_HEMI_LIGHTS > 0
  for (int i = 0; i < NUM_HEMI_LIGHTS; i++) light += getHemisphereLightIrradiance(hemisphereLights[i], n);
  #endif
  #if NUM_DIR_LIGHTS > 0
  for (int i = 0; i < NUM_DIR_LIGHTS; i++) light += directionalLights[i].color * clamp(dot(n, directionalLights[i].direction), 0.0, 1.0);
  #endif
  return light;
}
`;

/** With `wind` the garden's, which also takes shadows; without it the forest's. */
export function floraMaterial(map: Texture, normalMap: Texture, wind?: Wind): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ map, normalMap, side: DoubleSide });
  material.alphaToCoverage = true;
  // The colour is written as is and the alpha already there kept (the scene clears opaque), or the
  // page behind the canvas would show through the leaves' edges.
  material.blending = CustomBlending;
  material.blendEquation = material.blendEquationAlpha = AddEquation;
  material.blendSrc = OneFactor; material.blendDst = ZeroFactor;
  material.blendSrcAlpha = ZeroFactor; material.blendDstAlpha = OneFactor;
  material.onBeforeCompile = (shader) => {
    if (wind) shader.uniforms.floraTime = wind.time;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
attribute vec4 _flora;
attribute vec4 _pivot;
attribute vec4 _face;
attribute vec4 floraReach;
${wind ? "" : "attribute float floraSnow;\nvarying float vSnow;"}
varying vec4 vFlora;
varying float vCome;
varying float vRelief;
varying float vOpen;
${wind ? "uniform float floraTime;" : `#include <lights_pars_begin>
${LIGHT}varying vec3 vLight;`}`).replace("#include <begin_vertex>", `#include <begin_vertex>
vFlora = _flora;
#ifdef USE_INSTANCING
vec3 foot = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
#else
vec3 foot = modelMatrix[3].xyz;
#endif
float far = distance(cameraPosition, foot + vec3(0.0, ${WAIST.toFixed(1)}, 0.0));
{
  // One by one some of a tree's leaf cards draw in, each over TAKEN metres, and the others grow to cover for them.
  float when = mix(${THIN[0].toFixed(1)}, ${(THIN[1] - TAKEN).toFixed(1)}, _pivot.w);
  float all = smoothstep(${THIN[0].toFixed(1)}, ${THIN[1].toFixed(1)}, far);
  float size = _pivot.w < 0.0 ? 1.0 - all : _pivot.w > 0.0 ? 1.0 - smoothstep(when, when + ${TAKEN.toFixed(1)}, far) : mix(1.0, floraReach.z, all);
  transformed += (position - _pivot.xyz * floraReach.w) * (size - 1.0);
}
${wind ? "" : `vLight = floraLight(normalize(vNormal));
vSnow = 0.0;
if (floraSnow > 0.0) {
  // On what faces up: a leaf by the crown's shape, none on a card on edge, none on bark.
  float up = dot(normalize(vNormal), normalize(viewMatrix[1].xyz));
  vSnow = 0.85 * floraSnow * (_flora.y < 0.6 ? smoothstep(0.05, 0.25, _flora.y) * smoothstep(0.45, 0.9, up)
    : smoothstep(0.4, 0.9, up) * (dot(_face.xyz, _face.xyz) > 0.1 ? smoothstep(0.2, 0.7, abs(_face.y)) : 1.0));
}`}
${wind ? `{
  #ifdef USE_INSTANCING
  vec3 root = instanceMatrix[3].xyz;
  #else
  vec3 root = vec3(0.0);
  #endif
  float phase = root.x * 0.63 + root.z * 0.41 + dot(position, vec3(0.5, 0.3, 0.4));
  float bend = _flora.z * ${wind.reach.toFixed(4)};
  transformed.x += (sin(floraTime * 1.6 + phase) * 0.65 + sin(floraTime * 0.7 + phase * 1.7) * 0.35) * bend;
  transformed.z += cos(floraTime * 1.3 + phase) * bend * 0.5;
}` : ""}
// Far out the whole thing comes in softly, by its own distance.
vOpen = 1.0;
if (_flora.y > 0.6) {
  // Nothing stops the eye from going into a crown: leaves between it and the eagle (3.2 m ahead) are not drawn.
  vec4 seen = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
  seen = instanceMatrix * seen;
  #endif
  seen = modelViewMatrix * seen;
  float off = length(seen.xyz);
  vOpen = smoothstep(${NEAR_CLEAR[0].toFixed(1)}, ${NEAR_CLEAR[1].toFixed(1)}, off);
  // A card seen edge-on would be a stray line: it thins out instead.
  if (dot(_face.xyz, _face.xyz) > 0.1) {
    vec3 facing = _face.xyz;
    #ifdef USE_INSTANCING
    mat3 turned = mat3(instanceMatrix);
    facing = turned * (facing / vec3(dot(turned[0], turned[0]), dot(turned[1], turned[1]), dot(turned[2], turned[2])));
    #endif
    vOpen *= smoothstep(0.04, 0.24, abs(dot(normalize(normalMatrix * facing), seen.xyz / off)));
  }
}
vRelief = 1.0 - smoothstep(${RELIEF[0].toFixed(1)}, ${RELIEF[1].toFixed(1)}, far);
vCome = 1.0 - smoothstep(floraReach.x, floraReach.y, far);
if (vCome <= 0.0) transformed = vec3(0.0);`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec4 vFlora;\nvarying float vCome;\nvarying float vRelief;\nvarying float vOpen;")
      .replace("#include <color_fragment>", `
#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
  diffuseColor.rgb *= mix(vec3(1.0), vColor.rgb, vFlora.y);
#endif
  if (vFlora.y <= 0.4) {
    float grain = dot(diffuseColor.rgb, vec3(0.33)), moss = smoothstep(0.45, 0.75, vFlora.w + (0.32 - grain) * 0.9);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.11, 0.155, 0.04) * (0.6 + grain * 1.6), moss * 0.9);
  }
  ${wind ? "diffuseColor.rgb *= vFlora.x;" : `// Light snow, on the lighter needles only: the green shows through, and a tree still stands out against the snow.
  float snow = vSnow * clamp(dot(diffuseColor.rgb, vec3(2.7)) - 0.55, 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.85, 0.92), snow) * mix(vFlora.x, 1.0, snow * 0.5);`}`)
      // Smaller mips average the leaves away: the cover grows with the mip so a far tree stays full.
      .replace("#include <alphatest_fragment>", `{
  vec2 dx = dFdx(vMapUv) * 1024.0, dy = dFdy(vMapUv) * 1024.0;
  float mip = clamp(0.5 * log2(max(dot(dx, dx), dot(dy, dy)) + 1e-6), 0.0, 3.0);
  float cover = diffuseColor.a * (1.0 + mip * 0.22) * vOpen;
  #ifdef ALPHA_TO_COVERAGE
  diffuseColor.a = clamp((cover - 0.5) / max(fwidth(cover), 1e-3) + 0.5, 0.0, 1.0);
  if (vCome < 1.0) {
    // Four samples make four steps; a fine fixed pattern within a step makes them a slope.
    vec2 cell = mod(floor(gl_FragCoord.xy), 2.0);
    float order = (mod(2.0 * cell.x + 3.0 * cell.y, 4.0) + 0.5) / 4.0;
    diffuseColor.a *= clamp(floor(vCome * 4.0 + order) / 4.0, 0.0, 1.0);
  }
  if (diffuseColor.a < 0.05) discard;
  #else
  if (cover < 0.5 || vCome < 0.5) discard;
  diffuseColor.a = 1.0;
  #endif
}`)
      // Coming in, a tree or rock also comes out of the haze, so the mask's steps hardly show. Grass and reeds (tint
      // one half) come in much nearer, where they would only turn pale.
      .replace("#include <fog_fragment>", `#include <fog_fragment>
#ifdef USE_FOG
  if (vCome < 1.0 && abs(vFlora.y - 0.5) > 0.05) gl_FragColor.rgb = mix(fogColor, gl_FragColor.rgb, 0.3 + 0.7 * vCome);
#endif`)
      // A leaf is lit by where it is on the crown, from either side; bark and rock show no backs.
      .replace("#include <normal_fragment_begin>", `
vec3 normal = normalize(vNormal);
float faceDirection = 1.0;
vec3 nonPerturbedNormal = normal;`)
      // Past RELIEF, where its mips are flat anyway, the normal map is not read.
      .replace("#include <normal_fragment_maps>", `
if (vRelief > 0.001) {
  vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
  mapN.xy *= normalScale * vRelief;
  normal = normalize(getTangentFrame(-vViewPosition, normal, vNormalMapUv) * mapN);
}`);
    if (!wind) {
      shader.fragmentShader = shader.fragmentShader.replace("void main() {", `varying vec3 vLight;\nvarying float vSnow;\n${LIGHT}void main() {`)
        .replace("#include <lights_fragment_begin>", "reflectedLight.directDiffuse = diffuseColor.rgb * RECIPROCAL_PI * (vRelief > 0.001 ? mix(vLight, floraLight(normal), vRelief) : vLight);");
      for (const part of ["lights_lambert_fragment", "lights_fragment_maps", "lights_fragment_end"]) shader.fragmentShader = shader.fragmentShader.replace(`#include <${part}>`, "");
    }
  };
  material.customProgramCacheKey = () => `flora-v16${wind ? `:${wind.reach}` : ""}`;
  return material;
}
