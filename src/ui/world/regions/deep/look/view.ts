// What the water itself shows, in three draws: the water behind everything (so a view past the last
// wall is haze, not a hole), the specks drifting in it that flare in the beam, and the shafts of
// daylight hanging from the openings. The beam and the glows' halos are in every material already (light.ts).
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, DoubleSide, Group, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, PlaneGeometry, Points, ShaderMaterial, Vector2,
  type WebGLRenderer,
} from "three";
import { OPENINGS } from "./daylight.ts";
import { DEEP_LIGHT_GLSL, DEEP_UNIFORMS_GLSL } from "./light.ts";
import { uniforms } from "./uniforms.ts";

/** Specks in the water: most in a box round the eye, the rest close together ahead of the torch, where they are seen; the boxes' sides (metres). */
export const SPECKS = 3000, AHEAD = 1300, BOX = 15, NEAR_BOX = 6;
/** Shafts hanging from each opening. */
export const SHAFTS = 12;
/** An opening no further under the surface than this is a mouth in a lake's bed (the worlds' own openings lie deeper). */
const LAKE_BED = 10;
export const VIEW_BUDGET = { calls: 3, triangles: 2 * SHAFTS * OPENINGS + 1 } as const;

const random = (n: number) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

/** Everything of the view; put it in the scene, drawn while the eye is under the water. */
export interface DeepView { group: Group; dispose(): void }

export function deepView(): DeepView {
  const group = new Group();
  group.name = "Deep — water";
  const head = `${DEEP_UNIFORMS_GLSL}${DEEP_LIGHT_GLSL}`;
  const finish = "#include <tonemapping_fragment>\n#include <colorspace_fragment>";

  // Behind everything: one triangle over the screen at the far end of the depth, so only what is left open is filled.
  const backGeometry = new BufferGeometry();
  backGeometry.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const backMaterial = new ShaderMaterial({
    uniforms, depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vRay;
      void main() {
        vec4 v = inverse(projectionMatrix) * vec4(position.xy, 1.0, 1.0);
        vRay = transpose(mat3(viewMatrix)) * (v.xyz / v.w);
        gl_Position = vec4(position.xy, 1.0, 1.0);
      }`,
    fragmentShader: `${head}
      varying vec3 vRay;
      void main() {
        vec3 ray = normalize(vRay);
        // From a lake (over a mouth's bed) it is only what lies down a mouth; round it the lake has its own far water.
        bool lake = false, down = false;
        for (int k = 0; k < uOpenCount; k++) {
          vec3 to = uOpenAt[k].xyz - cameraPosition;
          if (to.y > 0.0 || uOpenAt[k].y < uDeepWater - ${LAKE_BED.toFixed(1)}) continue;
          lake = true;
          if (ray.y < 0.0 && length(ray.xz * (to.y / ray.y) - to.xz) < uOpenAt[k].w) down = true;
        }
        if (lake && !down) discard;
        gl_FragColor = vec4(deepHaze(cameraPosition, ray, 160.0), 1.0);
      ${finish} }`,
  });
  const back = new Mesh(backGeometry, backMaterial);
  back.name = "Deep — far water";
  back.renderOrder = 50;

  // Specks: silt and small life, drifting, wrapped round the eye. Lit where they are, per speck.
  const speckGeometry = new BufferGeometry();
  const at = new Float32Array(SPECKS * 3), seed = new Float32Array(SPECKS * 2);
  for (let i = 0; i < SPECKS; i++) { for (let k = 0; k < 3; k++) at[i * 3 + k] = random(i * 3 + k) * BOX; seed[i * 2] = random(i + 9000); seed[i * 2 + 1] = i < AHEAD ? 1 : 0; }
  speckGeometry.setAttribute("position", new BufferAttribute(at, 3));
  speckGeometry.setAttribute("aSpeck", new BufferAttribute(seed, 2));
  const size = new Vector2();
  const speckMaterial = new ShaderMaterial({
    uniforms: { ...uniforms, uPixels: { value: 1 } },
    transparent: true, depthWrite: false, blending: AdditiveBlending,
    vertexShader: `${head}
      uniform float uPixels;
      attribute vec2 aSpeck;
      varying vec3 vLight;
      varying float vSoft;
      varying vec2 vShape;
      void main() {
        float t = uDeepTime, aSeed = aSpeck.x, box = aSpeck.y > 0.5 ? ${NEAR_BOX}.0 : ${BOX}.0;
        // Each box moves with the eye, or with the torch; the specks in it stay where they are in the water.
        vec3 middle = aSpeck.y > 0.5 ? uTorchAt.xyz + uTorchTo * ${(NEAR_BOX * 0.5).toFixed(1)} : cameraPosition;
        vec3 p = position + vec3(sin(t * 0.13 + aSeed * 40.0) * 0.5 + t * 0.03, -t * 0.02 + sin(t * 0.21 + aSeed * 71.0) * 0.25, cos(t * 0.11 + aSeed * 23.0) * 0.5);
        vec3 rel = mod(p - middle, box) - box * 0.5;
        vec3 world = middle + rel, to;
        float d = distance(world, cameraPosition), edge = 1.0 - smoothstep(box * 0.36, box * 0.5, length(rel));
        float mm = 0.0025 + 0.015 * pow(aSeed, 4.0);
        vec3 light = torchAt(world, to) * 7.0 + glowAt(world, normalize(cameraPosition - world)) * 0.35;
        light += deepFade(world.y) * deepDay(world) * vec3(0.5, 0.95, 1.0) * 0.28;
        // A flake turning over catches the light now and then.
        light *= 0.55 + 0.9 * pow(0.5 + 0.5 * sin(t * (0.6 + aSeed * 1.7) + aSeed * 90.0), 3.0);
        // However close the torch, none burns out to white.
        light *= (0.16 + 0.84 * aSeed * aSeed) * 0.62 / (0.62 + max(light.r, max(light.g, light.b)));
        gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
        // Close to the eye it goes out of focus: larger and fainter. Never a bare pixel: a small one is a soft dot, and fainter.
        float blur = 0.016 * max(0.0, 2.2 - d), scale = uPixels / max(0.05, gl_Position.w), own = mm * scale, drawn = clamp((mm * 2.6 + blur) * scale, 4.5, 60.0);
        gl_PointSize = drawn;
        // A flake, not a dot: longer one way, turned as it tumbles.
        vShape = vec2(aSeed * 50.0 + t * 0.2, 1.0 + 1.1 * fract(aSeed * 13.7));
        vSoft = smoothstep(0.0, 0.02, blur);
        vLight = light * min(1.0, pow(own * 3.4 / drawn, 1.2)) * exp(-uWaterTakes * d - d * 0.07) * smoothstep(0.18, 0.6, d) * edge * (aSpeck.y > 0.5 ? uTorchAt.w : 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vLight;
      varying float vSoft;
      varying vec2 vShape;
      void main() {
        vec2 q = gl_PointCoord * 2.0 - 1.0; float c = cos(vShape.x), s = sin(vShape.x);
        q = vec2(q.x * c - q.y * s, (q.x * s + q.y * c) * vShape.y);
        float r = length(q);
        float a = mix(exp(-r * r * 3.6) * (1.0 - smoothstep(0.7, 1.0, r)), (1.0 - smoothstep(0.45, 1.0, r)) * 0.6, vSoft);
        gl_FragColor = vec4(vLight * a, 1.0);
        ${finish} }`,
  });
  const specks = new Points(speckGeometry, speckMaterial);
  specks.name = "Deep — specks";
  specks.onBeforeRender = (gl: WebGLRenderer, _scene, camera) => {
    gl.getDrawingBufferSize(size);
    speckMaterial.uniforms.uPixels!.value = size.y * camera.projectionMatrix.elements[5]! * 0.5;
  };
  specks.renderOrder = 61;

  // Shafts: long soft blades from each opening along its light, each turned to the eye about its own length.
  const plane = new PlaneGeometry(1, 1, 1, 1).translate(0, 0.5, 0);
  const shaftGeometry = new InstancedBufferGeometry();
  shaftGeometry.index = plane.index;
  shaftGeometry.setAttribute("position", plane.getAttribute("position"));
  const n = SHAFTS * OPENINGS, which = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const a = random(i * 5 + 1) * Math.PI * 2, r = Math.sqrt(random(i * 5 + 2)) * 0.82;
    which.set([Math.cos(a) * r, Math.sin(a) * r, random(i * 5 + 3), Math.floor(i / SHAFTS)], i * 4);
  }
  shaftGeometry.setAttribute("aShaft", new InstancedBufferAttribute(which, 4));
  shaftGeometry.instanceCount = n;
  const shaftMaterial = new ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide,
    vertexShader: `${head}
      attribute vec4 aShaft;
      varying vec2 vAt;
      varying vec3 vLight;
      varying float vSeed;
      void main() {
        int k = int(aShaft.w + 0.5);
        vAt = vec2(position.x * 2.0, position.y); vSeed = aShaft.z; vLight = vec3(0.0);
        if (k >= uOpenCount) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        vec3 at = uOpenAt[k].xyz, dir = uOpenDir[k].xyz; float r = uOpenAt[k].w;
        vec3 side = normalize(abs(dir.y) < 0.9 ? cross(dir, vec3(0.0, 1.0, 0.0)) : cross(dir, vec3(1.0, 0.0, 0.0))), over = cross(side, dir);
        // The sun's own slant, bent towards the vertical by the surface, leaning into the cave.
        vec3 along = normalize(dir + vec3(-0.16, -0.34, -0.1));
        vec3 from = at + (side * aShaft.x + over * aShaft.y) * r - along * r * 0.5;
        float len = r * (3.0 + aShaft.z * 3.2), wide = r * (0.16 + 0.34 * fract(aShaft.z * 7.3)) * mix(0.35, 1.7, position.y);
        vec3 p = from + along * len * position.y;
        vec3 flank = normalize(cross(along, cameraPosition - p) + 1e-4);
        p += flank * position.x * wide;
        float facing = length(cross(along, normalize(cameraPosition - p)));
        float sway = 0.45 + 0.55 * (0.5 + 0.5 * sin(uDeepTime * (0.16 + aShaft.z * 0.23) + aShaft.z * 50.0));
        float d = distance(cameraPosition, p);
        vLight = vec3(0.55, 0.98, 1.0) * deepFade(p.y) * uOpenDir[k].w * sway * smoothstep(0.12, 0.5, facing) * smoothstep(1.0, 5.0, d) * exp(-uWaterTakes * 0.7 * d) * 0.42;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `${head}
      varying vec2 vAt;
      varying vec3 vLight;
      varying float vSeed;
      void main() {
        float edge = 1.0 - vAt.x * vAt.x; edge *= edge;
        float stripes = 0.55 + 0.9 * texture(uDeepNoise, vec3(vAt.x * 0.17 + vSeed * 9.0, vAt.y * 0.05, uDeepTime * 0.012 + vSeed)).w;
        float a = edge * stripes * smoothstep(0.0, 0.3 + 0.2 * vSeed, vAt.y) * pow(1.0 - vAt.y, 1.6);
        gl_FragColor = vec4(vLight * a, 1.0);
        ${finish} }`,
  });
  const shafts = new Mesh(shaftGeometry, shaftMaterial);
  shafts.name = "Deep — shafts";
  shafts.renderOrder = 60;

  for (const o of [back, specks, shafts]) { o.frustumCulled = false; o.raycast = () => {}; group.add(o); }
  return {
    group,
    dispose() {
      for (const g of [backGeometry, speckGeometry, shaftGeometry, plane]) g.dispose();
      for (const m of [backMaterial, speckMaterial, shaftMaterial]) m.dispose();
    },
  };
}
