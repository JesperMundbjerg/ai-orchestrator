// The glow round every lamp of the city, so the town twinkles from across the hall: one soft point of light each, added
// over the water, shimmering a little in its own time. One call.
import { AdditiveBlending, BufferAttribute, BufferGeometry, Points, PointsMaterial } from "three";
import { deepMaterial } from "../deep/look/material.ts";
import { ORIGIN, PEARL, PIECES } from "./plan.ts";

/** Every light with a glow of its own: place (local metres), how wide the glow is, its colour. */
export function glints(): { at: [number, number, number]; wide: number; color: [number, number, number] }[] {
  const out: ReturnType<typeof glints> = [];
  for (const p of PIECES) {
    if (p.kind === "lamp") out.push({ at: [p.x, p.y + 1.56, p.z], wide: 2.7, color: [0.5, 0.19, 0.04] });
    else if (p.kind === "statue" || p.kind === "statue-queen") {
      // The lamp in the guardian's hand (atlantis_statue.py), turned as the guardian stands.
      const side = p.kind === "statue" ? 1 : -1, x = -0.28 * side, z = -1.75, c = Math.cos(p.yaw), s = Math.sin(p.yaw);
      out.push({ at: [p.x + c * x + s * z, p.y + 2.2 + 9.42, p.z - s * x + c * z], wide: 4.2, color: [0.5, 0.21, 0.055] });
    }
  }
  out.push({ at: [PEARL.x, PEARL.y, PEARL.z], wide: 11, color: [0.16, 0.13, 0.13] });
  return out;
}

export function buildGlints(): { points: Points; dispose(): void } {
  const all = glints(), g = new BufferGeometry(), wide = new Float32Array(all.length * 2);
  all.forEach((o, i) => wide.set([o.wide, (i * 0.61803) % 1], i * 2));
  g.setAttribute("position", new BufferAttribute(new Float32Array(all.flatMap((o) => o.at)), 3));
  g.setAttribute("color", new BufferAttribute(new Float32Array(all.flatMap((o) => o.color)), 3));
  g.setAttribute("aWide", new BufferAttribute(wide, 2));
  const m = new PointsMaterial({ size: 1, vertexColors: true, transparent: true, depthWrite: false, blending: AdditiveBlending });
  m.name = "Atlantis glints";
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aWide;")
      .replace("gl_PointSize = size;", "gl_PointSize = size * aWide.x;")
      // (never so small that it flickers away far off)
      .replace("#include <logdepthbuf_vertex>", "gl_PointSize = max(gl_PointSize, 10.0);\n#include <logdepthbuf_vertex>")
      // (towards the eye, clear of the lamp and its bowl; each shimmers in its own time)
      .replace("#include <begin_vertex>", "vec3 transformed = position + normalize((inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz - position) * aWide.x * 0.17;\nvColor *= 0.82 + 0.18 * sin(uDeepTime * (1.1 + aWide.y * 1.7) + aWide.y * 60.0);");
    shader.fragmentShader = shader.fragmentShader.replace("#include <map_particle_fragment>", "float glintAway = length(gl_PointCoord * 2.0 - 1.0);\nif (glintAway > 1.0) discard;\ndiffuseColor.rgb *= pow(1.0 - glintAway, 2.6);");
  };
  const points = new Points(g, deepMaterial(m, { key: "atlantis glints" }));
  points.name = "Atlantis — glints"; points.position.set(ORIGIN.x, ORIGIN.y, ORIGIN.z); points.frustumCulled = false; points.renderOrder = 59; points.raycast = () => {};
  return { points, dispose() { g.dispose(); m.dispose(); points.removeFromParent(); } };
}
