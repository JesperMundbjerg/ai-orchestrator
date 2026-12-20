// How the sunglasses shine (sunglasses.ts builds their shape and colours): one material for the
// frame and the lenses, so every pair stays one draw call. Everything is metal, its vertex colour
// the reflectance: a gold wire and a coloured mirror coating. A metal shows only what it reflects
// and the office has no environment map, so the material carries its own: a small beach sky made
// here once (blue overhead, a pale horizon with a dark shoreline under it, warm sand below and a hot
// sun), which the renderer prefilters on first use. The lenses (the geometry's `lens` attribute)
// are near-mirror smooth and turn from blue-violet to gold and pink towards their edges, as a
// thin-film coating does; the frame is brushed a little rougher. Both sides are drawn (no extra
// triangles): a pair lying on its seat shows the inside of a lens, and the wire's open ends their insides.
import { DataTexture, DataUtils, DoubleSide, EquirectangularReflectionMapping, HalfFloatType, LinearFilter, LinearSRGBColorSpace, MeshStandardMaterial, RGBAFormat } from "three";
import { hazed } from "../../wilds/haze.ts";

/** Roughness of the frame and of the lenses. */
export const FRAME_ROUGH = 0.2, LENS_ROUGH = 0.05;
/** The sun in the glasses' sky: its direction (world, up y) and how bright it is against the sky's 1. */
const SUN = { azimuth: 0.9, elevation: 0.62, power: 40 } as const;
const ENV_W = 128, ENV_H = 64;

/**
 * The sky the glasses reflect, linear RGB in an equirectangular direction: `elevation` −π/2 (down)
 * to π/2 (up), `azimuth` round the horizon. Pure, for the test.
 */
export function beachSky(azimuth: number, elevation: number): [number, number, number] {
  let r: number, g: number, b: number;
  if (elevation >= 0) {
    // Pale and warm at the horizon to deep blue overhead; a dark shoreline just above the horizon.
    const t = Math.min(1, elevation / (Math.PI / 2)) ** 0.45;
    r = 0.85 + (0.07 - 0.85) * t; g = 0.8 + (0.2 - 0.8) * t; b = 0.72 + (0.66 - 0.72) * t;
    if (elevation < 0.05) { const d = 0.16 + 0.84 * (elevation / 0.05) ** 2; r *= d * 0.7; g *= d * 0.85; b *= d * 0.75; }
  } else {
    // Warm sand, darker straight down.
    const t = Math.min(1, -elevation / (Math.PI / 2));
    r = 0.62 - 0.42 * t; g = 0.5 - 0.36 * t; b = 0.33 - 0.25 * t;
  }
  // The sun: a hot disc and a soft glow round it.
  const cos = Math.cos(elevation) * Math.cos(SUN.elevation) * Math.cos(azimuth - SUN.azimuth) + Math.sin(elevation) * Math.sin(SUN.elevation);
  const angle = Math.acos(Math.max(-1, Math.min(1, cos)));
  const sun = SUN.power * Math.exp(-((angle / 0.05) ** 2)) + 1.2 * Math.exp(-((angle / 0.35) ** 2));
  return [r + sun, g + sun * 0.95, b + sun * 0.8];
}

/** The sky as an equirectangular half-float texture (row 0 straight down, as three samples it). */
function skyTexture(): DataTexture {
  const data = new Uint16Array(ENV_W * ENV_H * 4);
  for (let j = 0; j < ENV_H; j++) {
    const elevation = ((j + 0.5) / ENV_H - 0.5) * Math.PI;
    for (let i = 0; i < ENV_W; i++) {
      // three's equirectangular: u 0.5 looks down −z; the azimuth here is just round the horizon.
      const rgb = beachSky(((i + 0.5) / ENV_W) * Math.PI * 2, elevation), o = (j * ENV_W + i) * 4;
      for (let k = 0; k < 3; k++) data[o + k] = DataUtils.toHalfFloat(rgb[k]!);
      data[o + 3] = DataUtils.toHalfFloat(1);
    }
  }
  const texture = new DataTexture(data, ENV_W, ENV_H, RGBAFormat, HalfFloatType);
  texture.mapping = EquirectangularReflectionMapping;
  texture.colorSpace = LinearSRGBColorSpace;
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** The sunglasses' material (hazed as the beach's near things are); dispose its envMap with it. */
export function sunglassesMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true, metalness: 1, roughness: FRAME_ROUGH, envMap: skyTexture(), envMapIntensity: 1.1, side: DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float lens;\nvarying float vLens;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLens = lens;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vLens;")
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, ${LENS_ROUGH.toFixed(3)}, vLens);`)
      // The coating's colour slides round the hue wheel towards the lens's edge-on parts (violet to gold, blue to pink).
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
{
  float edge = 1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.brg * 1.05, vLens * smoothstep(0.25, 0.95, edge));
}`);
  };
  material.customProgramCacheKey = () => "beach-sunglasses";
  return hazed(material, "near");
}
