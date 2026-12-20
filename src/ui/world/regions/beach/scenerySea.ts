// The lake's surface off the beach, laid just over the wilds' flat water: coloured by the depth
// below it (pale turquoise over the sand shallows, blue-green over the reef, deep blue beyond),
// with a light ripple bump that drifts, and a band of surf that runs up the sand at the waterline.
// Single-sided, facing up (FrontSide): seen from below, the reef's underwater mode draws the
// underside. Its alpha fades it out at its edges, so it melts into the wilds' water round it.
import { BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, RepeatWrapping, type MeshStandardMaterial } from "three";
import { CENTRE } from "./region.ts";

const WATER = -0.8;
/** The surface's extent in the region's frame: the water off the beach, over the reef and the dolphins. */
export const SEA = { minX: -140, maxX: -14, minZ: -56, maxZ: 44, cell: 2 };
/** Just over the wilds' water, so it is drawn instead of it where it is. */
export const SEA_LIFT = 0.03;

const SHALLOW = new Color("#7fd6cc"), MID = new Color("#2e9fb0"), DEEP = new Color("#1c5f86");

/** The surface's mesh: positions in the region's frame, colour and alpha by depth, `aDepth` for the surf. */
export function seaGeometry(ground: (x: number, z: number) => number): BufferGeometry {
  const nx = (SEA.maxX - SEA.minX) / SEA.cell, nz = (SEA.maxZ - SEA.minZ) / SEA.cell, W = nx + 1, n = W * (nz + 1);
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 4), depth = new Float32Array(n), uv = new Float32Array(n * 2);
  const c = new Color();
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = SEA.minX + i * SEA.cell, z = SEA.minZ + j * SEA.cell, k = j * W + i, d = WATER - ground(x, z);
    pos.set([x, WATER + SEA_LIFT, z], k * 3);
    uv.set([(CENTRE.x + x) / 6, (CENTRE.z + z) / 6], k * 2);
    depth[k] = d;
    if (d < 2.5) c.copy(SHALLOW).lerp(MID, Math.max(0, d) / 2.5); else c.copy(MID).lerp(DEEP, Math.min(1, (d - 2.5) / 6));
    // Faded out over the last 16 m of the extent (into the wilds' water), and clearer in the shallows.
    const edge = Math.min(1, Math.min(i, nx - i, j, nz - j) * SEA.cell / 16);
    const a = edge * (0.55 + 0.35 * Math.min(1, Math.max(0, d) / 3));
    col.set([c.r, c.g, c.b, a], k * 4);
  }
  const index: number[] = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * W + i, b = a + 1, cc = a + W, d = cc + 1;
    index.push(a, cc, b, b, cc, d);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new Float32BufferAttribute(col, 4));
  g.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  g.setAttribute("aDepth", new Float32BufferAttribute(depth, 1));
  g.setAttribute("normal", new Float32BufferAttribute(new Float32Array(n * 3).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setIndex(index);
  g.computeBoundingSphere();
  return g;
}

/** A soft, tiling ripple height map for the surface's bump. */
export function rippleTexture(): CanvasTexture {
  const S = 256, canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const g = canvas.getContext("2d")!, img = g.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = (x / S) * Math.PI * 2, v = (y / S) * Math.PI * 2;
    const h = Math.sin(u * 3 + Math.sin(v * 2) * 1.5) * 0.4 + Math.sin(v * 5 + u * 2) * 0.3 + Math.sin((u - v) * 7) * 0.15 + Math.sin(u * 11 + v * 4) * 0.08;
    const b = 128 + h * 110, i = (y * S + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = b; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new CanvasTexture(canvas);
  t.wrapS = t.wrapT = RepeatWrapping;
  return t;
}

/**
 * Adds the surf to the surface's material: where the water is under 22 cm deep, bands of white foam
 * run in towards the sand with `uTime`, thickest at the waterline. Call before `hazed`, which keeps
 * this onBeforeCompile and adds its own after it.
 */
export function withSurf(material: MeshStandardMaterial, time: { value: number }): MeshStandardMaterial {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aDepth;\nvarying float vDepth;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvDepth = aDepth;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;\nvarying float vDepth;")
      .replace("#include <color_fragment>", `#include <color_fragment>
{
  float shore = 1.0 - smoothstep(0.0, 0.22, vDepth);
  float band = smoothstep(0.55, 1.0, 0.5 + 0.5 * sin(vDepth * 26.0 + uTime * 1.7));
  float foam = shore * (0.15 + 0.7 * band) + (1.0 - smoothstep(0.0, 0.04, vDepth)) * 0.45;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.96, 0.97, 0.95), clamp(foam, 0.0, 1.0));
  diffuseColor.a = max(diffuseColor.a, clamp(foam, 0.0, 1.0) * 0.9);
}`);
  };
  material.customProgramCacheKey = () => "beach-surf";
  return material;
}
