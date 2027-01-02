// Bubbles that rise out of every mouth to the lake's surface, so that a mouth shows from far off: one
// draw, moved by the shader alone.
import { AdditiveBlending, BufferAttribute, BufferGeometry, Points, ShaderMaterial, Vector2, type Vector3, type WebGLRenderer } from "three";
import { uniforms } from "../deep/look/uniforms.ts";
import { MOUTHS } from "../deep/network.ts";
import { WATER } from "../../wilds/land.ts";
import { dice } from "./plan.ts";

/** Bubbles over each mouth, in a few strings, and how far down the shaft they start. */
export const BUBBLES = 90;
const DOWN = 9;

export function buildBubbles(): { points: Points; look(eye: Vector3): void; dispose(): void } {
  const roll = dice("bubbles"), at = new Float32Array(MOUTHS.length * BUBBLES * 3), own = new Float32Array(MOUTHS.length * BUBBLES * 4);
  let i = 0;
  for (const m of MOUTHS) {
    const strings = Array.from({ length: 6 }, () => { const a = roll() * 6.283, r = m.r * (0.35 + roll() * 0.5); return [Math.cos(a) * r, Math.sin(a) * r] as const; });
    for (let k = 0; k < BUBBLES; k++, i++) {
      const [x, z] = strings[k % strings.length]!;
      at.set([m.x + x + (roll() - 0.5) * 0.25, m.bed - DOWN, m.z + z + (roll() - 0.5) * 0.25], i * 3);
      own.set([roll(), 0.008 + 0.03 * roll() ** 3, 0.5 + roll() * 0.3, WATER - m.bed + DOWN], i * 4);
    }
  }
  const geometry = new BufferGeometry(), size = new Vector2();
  geometry.setAttribute("position", new BufferAttribute(at, 3));
  geometry.setAttribute("aOwn", new BufferAttribute(own, 4));
  const material = new ShaderMaterial({
    uniforms: { uDeepTime: uniforms.uDeepTime, uWaterTakes: uniforms.uWaterTakes, uPixels: { value: 1 } },
    transparent: true, depthWrite: false, blending: AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uDeepTime; uniform float uPixels; uniform vec3 uWaterTakes;
      attribute vec4 aOwn;
      varying vec3 vLight;
      void main() {
        float up = fract(aOwn.x + uDeepTime * aOwn.z / aOwn.w);
        vec3 p = position;
        p.y += up * aOwn.w;
        p.xz += vec2(sin(up * 31.0 + aOwn.x * 50.0), cos(up * 27.0 + aOwn.x * 70.0)) * 0.10 * up;
        float d = distance(p, cameraPosition), r = aOwn.y * (1.0 + up * 0.8);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        float px = 2.0 * r * uPixels / max(0.05, gl_Position.w), drawn = clamp(px, 2.6, 60.0);
        gl_PointSize = drawn;
        vLight = vec3(0.62, 0.95, 1.0) * mix(0.25, 0.8, up) * min(1.0, px / drawn) * exp(-uWaterTakes * d * 0.8) * smoothstep(0.0, 0.12, up) * smoothstep(1.0, 0.97, up) * smoothstep(0.3, 1.2, d);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vLight;
      void main() {
        vec2 q = gl_PointCoord * 2.0 - 1.0;
        float r = length(q), rim = smoothstep(0.5, 0.86, r) * (1.0 - smoothstep(0.86, 1.0, r));
        gl_FragColor = vec4(vLight * (rim + 0.12 * (1.0 - smoothstep(0.8, 1.0, r)) + 1.2 * exp(-dot(q - vec2(-0.32, -0.36), q - vec2(-0.32, -0.36)) * 22.0)), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const points = new Points(geometry, material);
  points.name = "Tunnels — bubbles";
  points.frustumCulled = false;
  points.renderOrder = 62;
  points.raycast = () => {};
  points.onBeforeRender = (gl: WebGLRenderer, _scene, camera) => { gl.getDrawingBufferSize(size); material.uniforms.uPixels!.value = size.y * camera.projectionMatrix.elements[5]! * 0.5; };
  return {
    points,
    /** Drawn only in sight of a mouth. */
    look(eye) { points.visible = MOUTHS.some((m) => Math.hypot(eye.x - m.x, eye.y - m.bed, eye.z - m.z) < 45); },
    dispose() { geometry.dispose(); material.dispose(); },
  };
}
