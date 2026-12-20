// Green sea turtles in the beach sea round the reef (docs/REGIONS.md: built once in fixed buffers,
// nothing allocated per frame, hidden and idle when not active, the tab hidden or out of view). Where
// they swim, rest and breathe is pure maths in turtleSwim.ts; their shape is turtleShape.ts. One draw
// call: one instanced mesh whose vertex shader strokes the front flippers, steers with the rear ones
// and turns the head about their pivots, and whose fragment shader paints the carapace's scutes
// (vertebrals, costals, marginals, each with rays from its growth centre and dark seams), the pale
// plastron's plates, and the darker mottled scaled skin with pale scale edges.
//
// Fully under the water a turtle is drawn only while `submerged` (the eye under the water at the
// reef's dive site); one at the surface, breathing, is drawn from above too.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Frustum, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial, Object3D, Sphere, Vector3 } from "three";
import { ground } from "../../wilds/land.ts";
import type { Rect } from "../../building.ts";
import { hazed } from "../../wilds/haze.ts";
import { usePace } from "../../Pace.tsx";
import { buildTurtle, CARAPACE, PIVOTS, TURTLES, TURTLES_BUDGET } from "./turtleShape.ts";
import { createTurtles, LOOP, nearSurface, newPose, poseAt } from "./turtleSwim.ts";

export { TURTLES_BUDGET };

/** The scene object holding the turtles (for a budget count). */
export const TURTLES_ROOT = "beach-turtles";

/** The office's plan rectangle for the seabed (land.ts): the reef lies far from the office, where only the meadow's hills matter. */
const NO_OFFICE: Rect = { minX: -20, maxX: 20, minZ: -20, maxZ: 20 };

const f = (v: number) => v.toFixed(4);
const vec = (p: readonly number[]) => `vec3(${p.map(f).join(", ")})`;

// The limbs' turns, as turtleShape.ts lays them out: aLimb is (limb, weight); aStroke is (phase,
// amplitude, steer, tuck); aHead is (yaw, pitch, tint). Front flippers fly: up and down, sweeping
// back on the downstroke and forward on the upstroke, feathering about their span; rear flippers
// steer (yaw) with a little paddle; the head turns about the neck's root.
const VERTEX = `
attribute float aPart;
attribute vec2 aLimb;
attribute vec3 aPlan;
attribute vec4 aStroke;
attribute vec3 aHead;
varying float vPart;
varying vec3 vObj;
varying vec3 vObjN;
varying vec3 vPlan;
varying float vTint;
mat3 tRotX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 tRotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 tRotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }
vec3 turtlePivot(float k) {
  if (k < 0.5) return vec3(0.0);
  if (k < 1.5) return ${vec(PIVOTS[1]!)};
  if (k < 2.5) return ${vec(PIVOTS[2]!)};
  if (k < 3.5) return ${vec(PIVOTS[3]!)};
  if (k < 4.5) return ${vec(PIVOTS[4]!)};
  return ${vec(PIVOTS[5]!)};
}
mat3 turtleLimb(float k, float w) {
  if (k < 0.5 || w <= 0.0) return mat3(1.0);
  if (k > 4.5) return tRotY(aHead.x * w) * tRotZ(aHead.y * w);
  float ph = aStroke.x, amp = aStroke.y, steer = aStroke.z, tuck = aStroke.w;
  float side = (k < 1.5 || (k > 2.5 && k < 3.5)) ? 1.0 : -1.0;
  if (k < 2.5) {
    float elev = amp * sin(ph) + 0.05 - 0.2 * tuck;
    float sweep = amp * 0.42 * sin(ph - 0.7) - 0.06 - 0.75 * tuck;
    float feather = -amp * 0.55 * cos(ph) - 0.1 * tuck;
    return tRotX(-side * elev * w) * tRotY(side * sweep * w) * tRotZ(feather * w);
  }
  float yaw = side * (0.12 + 0.16 * amp * sin(ph + 1.3)) - 0.1 * tuck * side + steer;
  float elev = 0.14 * amp * sin(ph + 2.0) - 0.1 * tuck;
  return tRotX(-side * elev * w) * tRotY(yaw * w);
}`;
const NORMAL = `
mat3 tR = turtleLimb(aLimb.x, aLimb.y);
vec3 tPivot = turtlePivot(aLimb.x);
vec3 objectNormal = tR * normal;
#ifdef USE_TANGENT
vec3 objectTangent = tR * vec3(tangent.xyz);
#endif`;
const BEGIN = `vec3 transformed = tPivot + tR * (position - tPivot);
vPart = aPart; vObj = position; vObjN = normal; vPlan = aPlan; vTint = aHead.z;
#ifdef USE_ALPHAHASH
vPosition = vec3(position);
#endif`;

// The paint: linear-space colours. Scute layout in the carapace's plan (u along it, -1 behind to +1
// ahead; v across it, -1 to 1; s from the apex to the rim), measured in metres for the seams.
const FRAGMENT = `
varying float vPart;
varying vec3 vObj;
varying vec3 vObjN;
varying vec3 vPlan;
varying float vTint;
float tRough;
float tH1(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
vec3 tH3(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
float tNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = tH3(i).x, b = tH3(i + vec3(1, 0, 0)).x, c = tH3(i + vec3(0, 1, 0)).x, d = tH3(i + vec3(1, 1, 0)).x;
  float e = tH3(i + vec3(0, 0, 1)).x, g = tH3(i + vec3(1, 0, 1)).x, h = tH3(i + vec3(0, 1, 1)).x, k = tH3(i + vec3(1, 1, 1)).x;
  return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y), mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z);
}
vec2 tCells(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  float d1 = 9.0, d2 = 9.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 g = vec3(float(x), float(y), float(z));
    vec3 r = g + 0.15 + 0.7 * tH3(i + g) - f;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return sqrt(vec2(d1, d2));
}
// The scute under a carapace point: its id, its growth centre (u, v) and the distance to its nearest seam, metres.
const float HL = ${f(CARAPACE.half)}, HW = ${f(CARAPACE.halfWidth)};
float vertebralHalf(float u, float lo, float hi) { float m = (u - lo) / (hi - lo); return 0.085 + 0.035 * (1.0 - abs(2.0 * m - 1.0)); }
vec3 tScute(vec3 pl, out vec2 centre) {
  float u = pl.x, v = pl.y, s = pl.z, av = abs(v), sv = v < 0.0 ? -1.0 : 1.0;
  const float RIM = 0.855;
  if (s > RIM) {
    // Marginals: a ring of plates, 12 a side, split by the angle round the shell.
    float a = atan(av * HW, (u - 0.1) * HL);
    float k = a / 3.14159 * 12.0, fk = floor(k), fr = fract(k);
    float seam = min(min(fr, 1.0 - fr) * 3.14159 / 12.0 * 0.42, (s - RIM) * 0.42);
    float am = (fk + 0.5) / 12.0 * 3.14159;
    centre = vec2(0.1 + cos(am) * 0.9, sv * sin(am) * 0.98);
    return vec3(40.0 + fk + (sv < 0.0 ? 20.0 : 0.0), seam, 1.0);
  }
  float rimGap = (RIM - s) * 0.42;
  // Vertebrals: five down the middle, hexagons, their seams across u.
  float b0 = 0.5, b1 = 0.17, b2 = -0.15, b3 = -0.46;
  float lo = 1.2, hi = 0.5, id = 0.0;
  if (u < b0) { lo = b0; hi = b1; id = 1.0; }
  if (u < b1) { lo = b1; hi = b2; id = 2.0; }
  if (u < b2) { lo = b2; hi = b3; id = 3.0; }
  if (u < b3) { lo = b3; hi = -1.2; id = 4.0; }
  float vh = vertebralHalf(u, lo, hi);
  float across = av * HW;
  if (across < vh) {
    float seam = min(min(abs(u - lo), abs(u - hi)) * HL, vh - across);
    if (id < 0.5) seam = min(abs(u - hi) * HL, vh - across);
    if (id > 3.5) seam = min(abs(u - lo) * HL, vh - across);
    seam = min(seam, rimGap);
    centre = vec2(mix(lo, hi, 0.62), 0.0);
    return vec3(id, seam, 0.0);
  }
  // Costals: four a side, their seams slanting back towards the rim, meeting the vertebrals' middles.
  float off = (across - vh) / HW;
  float c0 = 0.36 - 0.3 * off, c1 = 0.02 - 0.22 * off, c2 = -0.31 - 0.12 * off;
  float clo = 1.3, chi = c0, cid = 10.0;
  if (u < c0) { clo = c0; chi = c1; cid = 11.0; }
  if (u < c1) { clo = c1; chi = c2; cid = 12.0; }
  if (u < c2) { clo = c2; chi = -1.3; cid = 13.0; }
  float seam = min(min(abs(u - clo), abs(u - chi)) * HL * 0.95, across - vh);
  seam = min(seam, rimGap);
  centre = vec2(mix(clo, chi, 0.62) + (cid < 10.5 ? -0.1 : 0.0) + (cid > 12.5 ? 0.15 : 0.0), sv * (vh / HW + 0.28));
  return vec3(cid + (sv < 0.0 ? 20.0 : 0.0), seam, 0.0);
}
vec3 turtleCarapace(vec3 pl) {
  vec2 centre;
  vec3 sc = tScute(pl, centre);
  float id = sc.x, seam = sc.y;
  vec2 d = vec2((pl.x - centre.x) * HL, (pl.y - centre.y) * HW);
  float r = length(d), ang = atan(d.y, d.x);
  float h = tH1(id + 3.1), h2 = tH1(id + 8.7);
  // Each scute olive to warm brown, mottled, with irregular streaks of amber-olive and dark brown
  // fanning from its growth centre (warped, so they wander and break like the real plates').
  vec3 base = mix(vec3(0.09, 0.075, 0.03), vec3(0.15, 0.1, 0.038), h);
  float warp = tNoise(vec3(d * 26.0, id * 1.3));
  float rays = tNoise(vec3(ang * 3.2 + warp * 1.6 + id * 7.0, r * 3.5, id));
  float rays2 = tNoise(vec3(ang * 7.5 + warp * 2.4 + id * 3.0, r * 7.0, id * 1.7 + 4.0));
  float blot = tNoise(vec3(pl.xy * vec2(9.0, 7.0), id * 0.3));
  float fan = smoothstep(0.0, 0.07, r);
  vec3 col = mix(base, vec3(0.32, 0.24, 0.08), smoothstep(0.55, 0.95, rays * 0.65 + rays2 * 0.45) * (0.3 + 0.45 * h2) * fan);
  col = mix(col, vec3(0.028, 0.02, 0.012), smoothstep(0.5, 0.9, (1.0 - rays) * 0.6 + blot * 0.5) * (0.25 + 0.4 * fan));
  col *= 0.86 + 0.28 * tNoise(vec3(d * 60.0, id));
  // Fine growth rings near each plate's edge, the edge itself a little paler.
  col *= 1.0 + 0.06 * sin(seam * 1100.0) * smoothstep(0.025, 0.004, seam);
  col = mix(col, col * 1.3 + vec3(0.015, 0.012, 0.004), smoothstep(0.012, 0.004, seam) * 0.5);
  // The seams: thin dark lines.
  float line = 1.0 - smoothstep(0.0015, 0.0038, seam);
  col = mix(col, vec3(0.03, 0.022, 0.014), line * 0.85);
  // Marginals a little paler and yellower at their outer edge.
  col = mix(col, col * vec3(1.35, 1.3, 1.0), sc.z * smoothstep(0.94, 1.0, pl.z) * 0.6);
  tRough = mix(0.58, 0.85, line);
  return col;
}
vec3 turtlePlastron(vec3 pl) {
  // Cream-yellow plates in pairs either side of the middle; the seams faint.
  float u = pl.x, av = abs(pl.y);
  float seam = av * HW;
  seam = min(seam, min(min(abs(u - 0.52), abs(u - 0.24)), min(abs(u + 0.06), abs(u + 0.36))) * HL);
  vec3 col = vec3(0.78, 0.64, 0.33) * (0.9 + 0.16 * tNoise(vObj * 22.0));
  col = mix(col, vec3(0.45, 0.36, 0.18), 1.0 - smoothstep(0.0015, 0.004, seam));
  col = mix(col, vec3(0.32, 0.26, 0.16), smoothstep(0.7, 1.0, -pl.z) * 0.35);
  tRough = 0.62;
  return col;
}
vec3 turtleSkin() {
  // Polygonal scales, smaller on the neck and the flippers' trailing edges, larger on the head's
  // crown; dark brown centres with pale yellowish edges, mottled, paler under the flippers and chin.
  float head = smoothstep(0.42, 0.5, vObj.x);
  float freq = mix(46.0, 34.0, head);
  if (vObj.x > 0.33 && vObj.x < 0.47 && abs(vObj.z) < 0.09) freq = 78.0;
  vec2 c = tCells(vObj * freq);
  float edge = smoothstep(0.03, 0.14, c.y - c.x);
  float mott = 0.55 + 0.9 * tNoise(vObj * 7.0 + 3.0);
  vec3 dark = vec3(0.04, 0.03, 0.016) * mott;
  vec3 scale = mix(vec3(0.3, 0.24, 0.1), dark, 0.7 + 0.3 * tNoise(vObj * freq * 0.5));
  vec3 col = mix(vec3(0.42, 0.34, 0.16), scale, edge);
  col = mix(col, vec3(0.5, 0.42, 0.25) * (0.75 + 0.35 * edge), smoothstep(0.1, -0.7, vObjN.y) * 0.75);
  // The mouth's line along the jaw.
  float mouth = head * smoothstep(0.004, 0.0, abs(vObj.y - (-0.03 + 0.045 * smoothstep(0.1, 0.8, (vObj.x - 0.33) / 0.37) - 0.012))) * step(0.6, vObj.x);
  col = mix(col, vec3(0.02, 0.015, 0.01), mouth);
  tRough = 0.62 - 0.12 * edge;
  return col;
}
vec3 turtlePaint() {
  if (vPart < 0.5) return turtleCarapace(vPlan);
  if (vPart < 1.5) return turtlePlastron(vPlan);
  if (vPart < 2.5) return turtleSkin();
  if (vPart > 3.5) { tRough = 0.12; return vec3(0.012, 0.009, 0.007); }
  // The beak: horn, pale at its base, darker to its cutting edge.
  tRough = 0.38;
  return mix(vec3(0.24, 0.19, 0.09), vec3(0.08, 0.06, 0.032), smoothstep(0.65, 0.7, vObj.x)) * (0.9 + 0.2 * tNoise(vObj * 90.0));
}`;

/** The turtles' material: MeshStandardMaterial with the limbs' turn and the paint patched in. */
function turtleMaterial() {
  const m = new MeshStandardMaterial({ roughness: 0.55, metalness: 0 });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VERTEX}`)
      .replace("#include <beginnormal_vertex>", NORMAL)
      .replace("#include <begin_vertex>", BEGIN);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${FRAGMENT}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= turtlePaint() * vTint;")
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = tRough;");
  };
  m.customProgramCacheKey = () => "beach-turtle";
  return hazed(m, "near");
}

type Built = { group: Group; mesh: InstancedMesh; stroke: InstancedBufferAttribute; head: InstancedBufferAttribute };

/**
 * The turtles in the sea round `centre` (the reef's middle; surface at `water`), within `radius` of
 * it, drawn while `active`. `submerged`: the eye is under the water (the eagle diving); only then is a
 * turtle drawn when it is deep; from above the water only one at the surface is.
 */
export function Turtles({ centre, radius, water, active, submerged }: { centre: { x: number; z: number }; radius: number; water: number; active: boolean; submerged: boolean }) {
  const { scene, camera } = useThree();
  const pace = usePace();
  const built = useRef<Built | null>(null);
  // Made again only when their sea changes; the frame reads it, `active` and `submerged` from here.
  const bale = useMemo(() => createTurtles({ centre: { x: centre.x, z: centre.z }, radius, water, floor: (x, z) => ground(x, z, NO_OFFICE) }), [centre.x, centre.z, radius, water]);
  const live = useRef({ active, submerged, bale });
  live.current.active = active;
  live.current.submerged = submerged;
  live.current.bale = bale;

  useEffect(() => {
    const group = new Group();
    group.name = TURTLES_ROOT;
    group.visible = false;
    scene.add(group);
    const shape = buildTurtle();
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(shape.positions, 3));
    geometry.setAttribute("normal", new BufferAttribute(shape.normals, 3));
    geometry.setAttribute("aPart", new BufferAttribute(shape.part, 1));
    geometry.setAttribute("aLimb", new BufferAttribute(shape.limb, 2));
    geometry.setAttribute("aPlan", new BufferAttribute(shape.plan, 3));
    geometry.setIndex(new BufferAttribute(shape.indices, 1));
    const stroke = new InstancedBufferAttribute(new Float32Array(TURTLES * 4), 4).setUsage(DynamicDrawUsage);
    const head = new InstancedBufferAttribute(new Float32Array(TURTLES * 3), 3).setUsage(DynamicDrawUsage);
    geometry.setAttribute("aStroke", stroke);
    geometry.setAttribute("aHead", head);
    const material = turtleMaterial();
    const mesh = new InstancedMesh(geometry, material, TURTLES);
    mesh.name = "Beach turtles";
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    // Posed by hand every frame; the group is culled as a whole below.
    mesh.frustumCulled = false;
    mesh.count = 0;
    group.add(mesh);
    built.current = { group, mesh, stroke, head };
    return () => {
      scene.remove(group);
      mesh.dispose(); geometry.dispose(); material.dispose();
      built.current = null;
    };
  }, [scene]);

  // Kept between frames so nothing is allocated while drawing.
  const scratch = useRef({ pose: newPose(), o: new Object3D(), frustum: new Frustum(), m: new Matrix4(), sphere: new Sphere(new Vector3(), 1) });

  useFrame(() => {
    const b = built.current;
    if (!b) return;
    const { bale, submerged } = live.current, s = scratch.current;
    // In view: the sea's disc, from the seabed to the surface, against the camera's frustum.
    s.sphere.center.set(bale.centre.x, bale.water - 4, bale.centre.z);
    s.sphere.radius = bale.radius + 4;
    s.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    s.frustum.setFromProjectionMatrix(s.m);
    const visible = live.current.active && document.visibilityState === "visible" && s.frustum.intersectsSphere(s.sphere);
    b.group.visible = visible;
    if (!visible) return;
    const now = performance.now(), t = (now / 1000) % LOOP;
    // The turtles drawn are packed into the first instances.
    let drawn = 0, moving = false;
    for (let i = 0; i < bale.turtles.length; i++) {
      const p = poseAt(bale, i, t, s.pose);
      if (!submerged && !nearSurface(p, bale.water)) continue;
      s.o.position.set(p.x, p.y, p.z);
      s.o.rotation.set(p.roll, p.yaw, p.pitch, "YZX");
      s.o.scale.setScalar(p.scale);
      s.o.updateMatrix();
      b.mesh.setMatrixAt(drawn, s.o.matrix);
      b.stroke.setXYZW(drawn, p.phase % (Math.PI * 2), p.amp, p.steer, p.tuck);
      b.head.setXYZ(drawn++, p.headYaw, p.headPitch, p.tint);
      moving ||= p.moving;
    }
    b.mesh.count = drawn;
    b.mesh.instanceMatrix.needsUpdate = true;
    b.stroke.needsUpdate = true; b.head.needsUpdate = true;
    // Smooth frames only while a turtle drawn visibly moves (the resting one between its shifts does not).
    if (moving) pace?.moved(now);
  });
  return null;
}
