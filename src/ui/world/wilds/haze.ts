// Distance haze for the mountain, and a far depth range so it can be seen past the camera's far
// plane without changing the camera, the fog or the office's depth precision.
import type { Material } from "three";

/** Haze on high ground: never fully white, so the massif reads as a landmark from the office door. */
export const HAZE_RANGE = 900;
export const HAZE_MAX = 0.72;
/** Below this the scene's own fog applies; above the second height, the mountain's haze. */
export const HAZE_LOW = 12;
export const HAZE_HIGH = 40;
/**
 * Radial distance where the near terrain chunks hand over to the far massif. The resident chunks
 * reach at least 128 m from the camera in plan, so they cover everything nearer than this.
 */
export const HAND_OVER = 124;

/** Matches `hazeAmount` in the shader; for tests and docs. */
export function hazeAmount(distance: number, height: number, fog: number): number {
  const t = Math.min(1, Math.max(0, (height - HAZE_LOW) / (HAZE_HIGH - HAZE_LOW)));
  const m = t * t * (3 - 2 * t);
  return fog + (HAZE_MAX * (1 - Math.exp(-distance / HAZE_RANGE)) - fog) * m;
}

/**
 * Patch a material for the mountain: `near` draws only within HAND_OVER (the chunked terrain and
 * its plants), `far` only beyond it (the coarse massif), `any` everywhere (lift and skiers).
 * Beyond HAND_OVER, depth is remapped into the sliver behind everything nearer, so nothing is
 * clipped by the camera's far plane and nearer things still hide what is behind them.
 */
export function hazed<T extends Material>(material: T, mode: "near" | "far" | "any"): T {
  const before = material.onBeforeCompile.bind(material), key = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    before(shader, renderer);
    const varyings = "varying float vHazeDist;\nvarying float vHazeY;\n";
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${varyings}`).replace("#include <project_vertex>", `#include <project_vertex>
{
  vec4 hazeWorld = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
  hazeWorld = instanceMatrix * hazeWorld;
  #endif
  vHazeY = (modelMatrix * hazeWorld).y;
  vHazeDist = length(mvPosition.xyz);
  ${mode === "near" ? "" : `if (vHazeDist > ${HAND_OVER.toFixed(1)}) {
    // Standard depth at the hand-over (on this ray it is never more than this), then a hyperbolic
    // squeeze of everything beyond into the remaining sliver below the far plane.
    float handOver = -projectionMatrix[2][2] + projectionMatrix[3][2] / ${HAND_OVER.toFixed(1)};
    gl_Position.z = (handOver + (0.999999 - handOver) * (1.0 - ${HAND_OVER.toFixed(1)} / vHazeDist)) * gl_Position.w;
  }`}
}`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\n${varyings}`).replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
${mode === "near" ? `if (vHazeDist > ${HAND_OVER.toFixed(1)}) discard;` : mode === "far" ? `if (vHazeDist < ${HAND_OVER.toFixed(1)}) discard;` : ""}`).replace("#include <fog_fragment>", `#ifdef USE_FOG
  float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
  float hazeHigh = smoothstep(${HAZE_LOW.toFixed(1)}, ${HAZE_HIGH.toFixed(1)}, vHazeY);
  fogFactor = mix(fogFactor, ${HAZE_MAX.toFixed(2)} * (1.0 - exp(-vHazeDist / ${HAZE_RANGE.toFixed(1)})), hazeHigh);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
#endif`);
  };
  material.customProgramCacheKey = () => `${key()}|wilds-haze-${mode}`;
  return material;
}
