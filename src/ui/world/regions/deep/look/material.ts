// The patch that puts any of three.js's materials under the shared look: the scene's lights give way
// to the day falling in through the openings, the glows and the torch, and the water lies between it
// and the eye. `deepMaterial(new MeshStandardMaterial(…))` and it belongs under water.
import { AdditiveBlending, ShaderChunk, type Material, type WebGLProgramParametersWithUniforms } from "three";
import { DEEP_LIGHT_GLSL, DEEP_UNIFORMS_GLSL } from "./light.ts";
import { ROCK_GLSL, ROCK_UNIFORMS_GLSL, type Rock } from "./rock.ts";
import { uniforms } from "./uniforms.ts";

export interface DeepOptions {
  /** Goes between the air and the water (the avatar): keeps the scene's lights above and eases to the look by `deep.inside`. Without it a thing is always under water, and cheaper. */
  both?: boolean;
  /** Its geometry has `aDeep`, a vec2: the daylight that reaches it and how open it lies, 0 to 1 each (bake.ts). Without it the daylight is worked out from the openings. */
  baked?: boolean;
  /**
   * The same two numbers worked out per pixel instead: a GLSL expression for vec2(daylight, openness), 0 to 1
   * each, for geometry that stands in many places (batched, instanced). It replaces the openings' daylight on the
   * surface. `vDeepWorld` is there; its own varyings go in `openHead`, and are set from `moveHead` and `move`.
   */
  open?: string;
  /** Declarations and functions `open` needs in the fragment shader. */
  openHead?: string;
  /** Drawn as rock: layered stone, silt, growth (rock.ts). */
  rock?: Rock;
  /** Light from behind shows through it this much (0 to 1): leaves, fins, a jellyfish's bell. */
  through?: number;
  /** A change to the vertex `transformed` of its own (GLSL, after <begin_vertex>; `uDeepTime` is there): a sway, a swim. Name it in `key`. */
  move?: string;
  /** Declarations `move` needs (attributes). */
  moveHead?: string;
  /** What sets its program apart when it has `move` or its own `onBeforeCompile`. */
  key?: string;
}

const LIGHT = (o: DeepOptions) => /* glsl */ `
{
  vec3 deepN = inverseTransformDirection(normal, viewMatrix), deepFrom, deepTo;
  float deepDayHere = deepDayFrom(vDeepWorld, deepFrom);
  ${o.open ? `vec2 deepGiven = clamp(${o.open}, 0.0, 1.0); deepDayHere = deepGiven.x; float deepOpen = deepGiven.y;` : o.baked ? "deepDayHere = mix(deepDayHere, vDeepBaked.x, 0.75); float deepOpen = vDeepBaked.y;" : "const float deepOpen = 1.0;"}
  ${o.rock ? "// Sand that lies on rock out in the lake is lit from above and all alike, as the bed beside it.\n  deepFrom = mix(deepFrom, vec3(0.0, 1.0, 0.0), deepCalm); deepDayHere = mix(deepDayHere, 1.0, deepCalm);" : ""}${o.rock && o.baked ? " deepOpen = mix(deepOpen, 0.75, deepCalm);" : ""}
  // (Out by a mouth the day is as good as white, as on the lake's own bed; further in only the blue of it is left.)
  vec3 deepSky = deepFade(vDeepWorld.y) * deepDayHere * mix(vec3(1.1, 2.0, 2.15), vec3(2.3, 1.75, 1.5), smoothstep(0.72, 1.0, deepDayHere));
  float deepAim = length(deepFrom); deepFrom /= max(deepAim, 1e-3);
  // All round: from the opening's side more than from behind, and a breath of it where no light comes.
  float deepWrap = dot(deepN, deepFrom) * 0.5 + 0.5, deepThrough = ${(o.through ?? 0).toFixed(3)};
  vec3 deepAround = deepSky * mix(0.25, 1.9, max(deepWrap * deepWrap, deepThrough * 0.6)) + uWaterDark * 2.2;
  deepAround += glowAt(vDeepWorld, deepN) * PI;
  vec3 deepTorch = uTorchAt.w > 0.001 ? torchAt(vDeepWorld, deepTo) : vec3(0.0);
  // Caustics: where the day is strong, on what faces up.
  float deepCaustic = deepDayHere * smoothstep(-0.1, 0.7, deepN.y) * exp(-max(0.0, uDeepWater - vDeepWorld.y) * 0.1);
  if (deepCaustic > 0.01) deepAround += deepSky * reefCaustic(vDeepWorld.xz, uDeepTime) * deepCaustic * (1.0 - deepCalm) * 7.0;
  ${o.rock ? "float deepShade = rockShade(vDeepWorld, normalize(vDeepNormal), uTorchAt.w > 0.001 ? deepTo : deepFrom); deepTorch *= deepShade; deepAim *= uTorchAt.w > 0.001 ? 1.0 : deepShade;" : ""}
  ${o.both ? "deepSky *= uDeepInside; deepTorch *= uDeepInside;" : ""}
  IncidentLight deepLight;
  deepLight.visible = true;
  deepLight.direction = normalize((viewMatrix * vec4(deepFrom, 0.0)).xyz);
  deepLight.color = deepSky * deepAim * 2.6 * deepOpen;
  RE_Direct(deepLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  if (uTorchAt.w > 0.001) {
    deepLight.direction = normalize((viewMatrix * vec4(deepTo, 0.0)).xyz);
    deepLight.color = deepTorch * mix(0.25, 1.0, deepOpen);
    RE_Direct(deepLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
    ${o.through ? "deepAround += deepTorch * deepThrough * max(0.0, -dot(deepN, deepTo));" : ""}
    // Off the walls it lights comes a little light back.
    deepAround += TORCH * uTorchAt.w * 0.6 * exp(-length(vDeepWorld - uTorchAt.xyz - uTorchTo * 5.0) * 0.28);
  }
  deepAround *= deepOpen${o.both ? " * uDeepInside" : ""};
  RE_IndirectDiffuse(deepAround, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  #ifdef STANDARD
  // Water against a wet face hardly mirrors; metal still does.
  reflectedLight.directSpecular *= mix(0.14, 1.0, metalnessFactor);
  reflectedLight.indirectSpecular += deepAround * RECIPROCAL_PI * material.specularColor * mix(0.2, 0.7, metalnessFactor);
  #endif
}`;

/** Patches a lit or unlit three.js material in place and returns it. Runs the material's own `onBeforeCompile` first. */
export function deepMaterial<T extends Material>(material: T, options: DeepOptions = {}): T {
  const custom = Object.hasOwn(material, "onBeforeCompile"), own = material.onBeforeCompile, o = options;
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms, renderer) => {
    own.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms, o.rock?.uniforms);
    const baked = o.baked ? "varying vec2 vDeepBaked;\n" : "";
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nuniform float uDeepTime;\nvarying vec3 vDeepWorld;\n${baked}${o.baked ? "attribute vec2 aDeep;\n" : ""}${o.rock ? "varying vec3 vDeepNormal;\n" : ""}${o.moveHead ?? ""}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>\n${o.move ? `{ ${o.move} }` : ""}${o.baked ? "\nvDeepBaked = aDeep;" : ""}`)
      .replace("#include <project_vertex>", `#include <project_vertex>
{
  vec4 deepW = vec4(transformed, 1.0);
  #ifdef USE_BATCHING
  deepW = batchingMatrix * deepW;
  #endif
  #ifdef USE_INSTANCING
  deepW = instanceMatrix * deepW;
  #endif
  vDeepWorld = (modelMatrix * deepW).xyz;
  ${o.rock ? "vDeepNormal = mat3(modelMatrix) * objectNormal;" : ""}
}`);
    // The scene's lights: left out altogether, or kept to fade into the look.
    const head = ShaderChunk.lights_fragment_begin.split("IncidentLight directLight;")[0]!;
    let s = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vDeepWorld;\n${baked}${DEEP_UNIFORMS_GLSL}${DEEP_LIGHT_GLSL}${o.openHead ?? ""}\n${o.rock ? `varying vec3 vDeepNormal;\n${ROCK_UNIFORMS_GLSL}` : ""}`);
    if (o.both) s = s.replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
reflectedLight.directDiffuse *= 1.0 - uDeepInside; reflectedLight.indirectDiffuse *= 1.0 - uDeepInside;
reflectedLight.directSpecular *= 1.0 - uDeepInside; reflectedLight.indirectSpecular *= 1.0 - uDeepInside;
if (uDeepInside > 0.0) ${LIGHT(o)}`);
    else s = s.replace("#include <lights_fragment_begin>", `${head}${LIGHT(o)}`).replace("#include <lights_fragment_maps>", "").replace("#include <lights_fragment_end>", "");
    if (o.rock) s = s.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${ROCK_GLSL}`);
    // The water between: over an additive thing it only takes.
    const inside = o.both ? " * uDeepInside" : "";
    s = s.replace("#include <opaque_fragment>", `#include <opaque_fragment>
{
  vec3 deepRay = vDeepWorld - cameraPosition; float deepDist = length(deepRay); deepRay /= max(deepDist, 1e-4);
  ${material.blending === AdditiveBlending ? `gl_FragColor.rgb *= exp(-uWaterTakes * deepDist${inside});` : `vec3 deepAdds = deepHaze(cameraPosition, deepRay, deepDist)${inside};
  gl_FragColor.rgb = gl_FragColor.rgb * exp(-uWaterTakes * deepWay${inside}) + deepAdds;`}
}`);
    if (!o.both) s = s.replace("#include <fog_fragment>", "");
    shader.fragmentShader = s;
  };
  // three would key it by the source of onBeforeCompile, which is the same for every option: say what sets it apart.
  const apart = `deep:${o.both ? "b" : ""}${o.baked ? "k" : ""}${o.rock ? "r" : ""}${material.blending === AdditiveBlending ? "a" : ""}:${o.through ?? 0}:${o.key ?? ""}:${o.move ?? ""}:${o.open ?? ""}:${o.openHead ?? ""}:${custom ? own.toString() : ""}`;
  material.customProgramCacheKey = () => apart;
  return material;
}
