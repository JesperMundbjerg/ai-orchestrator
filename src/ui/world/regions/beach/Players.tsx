// One court's rally as drawn: four athletes and the ball over the sand, with blob shadows and a
// puff of sand where someone dives or lands. rally.ts says where everything is at each moment;
// this only draws it. Four draw calls at most (RALLY_BUDGET): the athletes are one instanced mesh
// (each vertex bound to one bone, every bone's matrix and each athlete's colours read from a small
// float texture written each frame), then the ball, the shadows and the sand.
//
// Mount it under the region's scene root so the region's budget counts it. `court` places the
// court's frame (rally.ts) in the parent's: its centre on the sand at (x, y, z), turned by yaw
// about y (three's rotation.y; local z is the court's length). While `active` is false it is
// hidden and does no work; while true it asks the pacer for frames, as the players always move.
//
// Sunbathers: up to twelve people lying on the region's loungers (athleteSun.ts poses them), one
// instanced mesh on the same bone texture and material, and soft shadows on the cushions; two
// draw calls (SUNBATHERS_BUDGET). Their idle motion is slow, so they ask only for ambling frames.
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { Color, DataTexture, FloatType, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, NearestFilter, Object3D, RGBAFormat, Vector3 } from "three";
import { usePace } from "../../Pace.tsx";
import { hazed } from "../../wilds/haze.ts";
import { BONE, BONES } from "./athlete.ts";
import { athleteGeometry, ballGeometry, clodGeometry, PAINT, PAINTS, shadowGeometry, sunbatherGeometry } from "./athleteShapes.ts";
import { LOUNGER_TOP, SUN_LOOKS, SUN_MAX, sunPose, SUNBATHERS_BUDGET as SUN_BUDGET } from "./athleteSun.ts";
import { CLODS, makeRally, newFrame, PLAYERS, PUFF_LIFE, PUFFS, rallyAt, RALLY_BUDGET as BUDGET, type RallyScript } from "./rally.ts";

export const RALLY_BUDGET = BUDGET;
export const SUNBATHERS_BUDGET = SUN_BUDGET;

export interface RallyProps {
  court: { x: number; y: number; z: number; yaw: number };
  seed: number;
  active: boolean;
}

/** Texels a row: four per bone, then one per paint (skin, kit, trim, hair, extra). */
const ROW = BONES * 4 + PAINTS;

// Shared by every rally: built on first use, kept for the page's life like the office's own shapes.
let shared: { athlete: ReturnType<typeof athleteGeometry>; ball: ReturnType<typeof ballGeometry>; shadow: ReturnType<typeof shadowGeometry>; clod: ReturnType<typeof clodGeometry> } | null = null;
const shapes = () => (shared ??= { athlete: athleteGeometry(), ball: ballGeometry(), shadow: shadowGeometry(), clod: clodGeometry() });
let sunShape: ReturnType<typeof sunbatherGeometry> | null = null;

/** The athletes' material: positions and normals from their bone, colours from their paint. */
function athleteMaterial(bones: DataTexture) {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.athleteBones = { value: bones };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
attribute float bone;
attribute float paint;
uniform highp sampler2D athleteBones;
mat4 athleteBone(int b) {
  int x = b * 4;
  return mat4(texelFetch(athleteBones, ivec2(x, gl_InstanceID), 0), texelFetch(athleteBones, ivec2(x + 1, gl_InstanceID), 0),
    texelFetch(athleteBones, ivec2(x + 2, gl_InstanceID), 0), texelFetch(athleteBones, ivec2(x + 3, gl_InstanceID), 0));
}`)
      .replace("#include <beginnormal_vertex>", `mat4 athleteM = athleteBone(int(bone + 0.5));
vec3 objectNormal = mat3(athleteM) * normal;
#ifdef USE_TANGENT
vec3 objectTangent = vec3(tangent.xyz);
#endif`)
      .replace("#include <begin_vertex>", "vec3 transformed = (athleteM * vec4(position, 1.0)).xyz;")
      .replace("#include <color_vertex>", `#include <color_vertex>
#ifdef USE_COLOR
if (paint > 0.5) vColor.rgb *= texelFetch(athleteBones, ivec2(${BONES * 4} + int(paint + 0.5) - 1, gl_InstanceID), 0).rgb;
#endif`);
  };
  material.customProgramCacheKey = () => "beach-athlete-bones";
  return hazed(material, "any");
}

/** A soft round shadow: a radial falloff baked into a small alpha texture. */
function shadowMaterial() {
  const size = 32, data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2), a = Math.max(0, 1 - r);
    data.set([255, 255, 255, Math.round(255 * a * a * (3 - 2 * a))], (y * size + x) * 4);
  }
  const alpha = new DataTexture(data, size, size, RGBAFormat);
  alpha.needsUpdate = true;
  const material = new MeshBasicMaterial({ color: "#3a2a18", alphaMap: alpha, transparent: true, opacity: 0.3, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  return { material, alpha };
}

interface Drawing { group: Group; athletes: InstancedMesh; ball: Mesh; shadows: InstancedMesh; puff: InstancedMesh; bones: DataTexture; dispose: () => void }

function build(script: RallyScript): Drawing {
  const geo = shapes();
  const texels = new Float32Array(ROW * PLAYERS * 4);
  const bones = new DataTexture(texels, ROW, PLAYERS, RGBAFormat, FloatType);
  bones.magFilter = bones.minFilter = NearestFilter;
  bones.generateMipmaps = false;
  // Each athlete's paints, once.
  const c = new Color();
  script.looks.forEach((look, p) => {
    for (const [paint, hex] of [[PAINT.skin, look.skin], [PAINT.kit, look.kit], [PAINT.trim, look.trim], [PAINT.hair, look.hairColor]] as const) {
      c.set(hex);
      texels.set([c.r, c.g, c.b, 1], (p * ROW + BONES * 4 + paint - 1) * 4);
    }
  });
  bones.needsUpdate = true;
  const group = new Group();
  group.name = "Beach rally";
  group.visible = false;
  const material = athleteMaterial(bones);
  const athletes = new InstancedMesh(geo.athlete, material, PLAYERS);
  athletes.name = "Beach rally — athletes";
  athletes.frustumCulled = false;
  const ballMaterial = hazed(new MeshStandardMaterial({ vertexColors: true, roughness: 0.45 }), "any");
  const ball = new Mesh(geo.ball, ballMaterial);
  ball.name = "Beach rally — ball";
  ball.frustumCulled = false;
  const shadow = shadowMaterial();
  const shadows = new InstancedMesh(geo.shadow, shadow.material, PLAYERS + 1);
  shadows.name = "Beach rally — shadows";
  shadows.frustumCulled = false;
  shadows.renderOrder = 1;
  const sandMaterial = hazed(new MeshStandardMaterial({ color: "#d9bd8c", roughness: 1, flatShading: true }), "any");
  const puff = new InstancedMesh(geo.clod, sandMaterial, PUFFS * CLODS);
  puff.name = "Beach rally — sand";
  puff.frustumCulled = false;
  puff.visible = false;
  group.add(athletes, ball, shadows, puff);
  return {
    group, athletes, ball, shadows, puff, bones,
    dispose: () => { material.dispose(); ballMaterial.dispose(); shadow.material.dispose(); shadow.alpha.dispose(); sandMaterial.dispose(); bones.dispose(); athletes.dispose(); shadows.dispose(); puff.dispose(); },
  };
}

/** Four athletes playing 2 vs 2 on one court, and the ball. */
export function Rally({ court, seed, active }: RallyProps) {
  const pace = usePace();
  const script = useMemo(() => makeRally(seed), [seed]);
  const drawing = useMemo(() => build(script), [script]);
  useEffect(() => () => drawing.dispose(), [drawing]);
  const scratch = useMemo(() => ({ frame: newFrame(), o: new Object3D(), axis: new Vector3(), zero: new Matrix4().makeScale(0, 0, 0) }), []);
  useFrame(() => {
    const d = drawing;
    d.group.visible = active;
    if (!active) return;
    const now = performance.now();
    const { frame, o, axis, zero } = scratch;
    rallyAt(script, now / 1000, frame);
    // The bones into the texture, row by row (the paints after them stay).
    const texels = d.bones.image.data as Float32Array;
    for (let p = 0; p < PLAYERS; p++) texels.set(frame.bones.subarray(p * BONES * 16, (p + 1) * BONES * 16), p * ROW * 4);
    d.bones.needsUpdate = true;
    // The ball and its spin.
    d.ball.position.set(frame.ball[0]!, frame.ball[1]!, frame.ball[2]!);
    axis.set(frame.spin[0]!, frame.spin[1]!, frame.spin[2]!);
    d.ball.quaternion.setFromAxisAngle(axis, frame.spin[3]!);
    // Shadows under each athlete's pelvis and under the ball, wider and fainter the higher they are.
    for (let p = 0; p <= PLAYERS; p++) {
      const at = p * BONES * 16 + BONE.pelvis * 16;
      const x = p < PLAYERS ? frame.bones[at + 12]! : frame.ball[0]!, z = p < PLAYERS ? frame.bones[at + 14]! : frame.ball[2]!;
      const h = p < PLAYERS ? Math.max(0, frame.bones[at + 13]! - 0.9) : frame.ball[1]!;
      const r = p < PLAYERS ? 0.36 + h * 0.2 : 0.1 + h * 0.03;
      o.position.set(x, 0.012, z); o.rotation.set(0, 0, 0); o.scale.set(r, 1, r * (p < PLAYERS ? 1.15 : 1)); o.updateMatrix();
      d.shadows.setMatrixAt(p, o.matrix);
    }
    d.shadows.instanceMatrix.needsUpdate = true;
    // The sand puffs: clods thrown out and falling back.
    let any = false;
    for (let j = 0; j < PUFFS; j++) {
      const age = frame.puffs[j * 4 + 2]!, size = frame.puffs[j * 4 + 3]!;
      for (let c = 0; c < CLODS; c++) {
        const i = j * CLODS + c;
        if (age < 0) { d.puff.setMatrixAt(i, zero); continue; }
        any = true;
        const a = (c / CLODS) * Math.PI * 2 + j * 0.9, v = (0.9 + (c % 3) * 0.45) * size, up = (1.4 + (c % 2) * 0.9) * size;
        const y = Math.max(0.02, up * age - 4.9 * age * age);
        o.position.set(frame.puffs[j * 4]! + Math.cos(a) * v * age, y, frame.puffs[j * 4 + 1]! + Math.sin(a) * v * age);
        o.rotation.set(age * 6 + c, c, 0);
        const s = 0.07 * (0.6 + size * 0.6) * (1 - age / PUFF_LIFE);
        o.scale.set(s, s * 0.7, s); o.updateMatrix();
        d.puff.setMatrixAt(i, o.matrix);
      }
    }
    d.puff.visible = any;
    d.puff.instanceMatrix.needsUpdate = true;
    pace?.moved(now);
  });
  return <primitive object={drawing.group} position={[court.x, court.y, court.z]} rotation={[0, court.yaw, 0]} />;
}

export interface SunbathersProps {
  /** Loungers, in the parent's frame: each figure lies along local z, head towards +z, on a surface at y + 0.4. */
  spots: { x: number; y: number; z: number; yaw: number }[];
  active: boolean;
}

interface SunDrawing { group: Group; figures: InstancedMesh; shadows: InstancedMesh; bones: DataTexture; dispose: () => void }

function buildSun(): SunDrawing {
  const geo = (sunShape ??= sunbatherGeometry());
  const texels = new Float32Array(ROW * SUN_MAX * 4);
  const bones = new DataTexture(texels, ROW, SUN_MAX, RGBAFormat, FloatType);
  bones.magFilter = bones.minFilter = NearestFilter;
  bones.generateMipmaps = false;
  const c = new Color();
  SUN_LOOKS.forEach((look, i) => {
    for (const [paint, hex] of [[PAINT.skin, look.skin], [PAINT.kit, look.suit], [PAINT.trim, look.legs], [PAINT.hair, look.hairColor], [PAINT.extra, look.cover]] as const) {
      c.set(hex);
      texels.set([c.r, c.g, c.b, 1], (i * ROW + BONES * 4 + paint - 1) * 4);
    }
  });
  bones.needsUpdate = true;
  const group = new Group();
  group.name = "Beach sunbathers";
  group.visible = false;
  const material = athleteMaterial(bones);
  const figures = new InstancedMesh(geo, material, SUN_MAX);
  figures.name = "Beach sunbathers — figures";
  figures.frustumCulled = false;
  const shadow = shadowMaterial();
  shadow.material.opacity = 0.14;
  const shadows = new InstancedMesh(shapes().shadow, shadow.material, SUN_MAX);
  shadows.name = "Beach sunbathers — shadows";
  shadows.frustumCulled = false;
  shadows.renderOrder = 1;
  group.add(figures, shadows);
  return { group, figures, shadows, bones, dispose: () => { material.dispose(); shadow.material.dispose(); shadow.alpha.dispose(); bones.dispose(); figures.dispose(); shadows.dispose(); } };
}

/** Up to twelve people lying on sun loungers, one on each spot, idling in the sun. */
export function Sunbathers({ spots, active }: SunbathersProps) {
  const pace = usePace();
  const drawing = useMemo(buildSun, []);
  useEffect(() => () => drawing.dispose(), [drawing]);
  const count = Math.min(spots.length, SUN_MAX);
  // The shadows on the loungers only move with the spots.
  useEffect(() => {
    const o = new Object3D();
    for (let i = 0; i < count; i++) {
      const s = spots[i]!;
      o.position.set(s.x, s.y + LOUNGER_TOP + 0.004, s.z); o.rotation.set(0, s.yaw, 0); o.scale.set(0.24, 1, 0.85); o.updateMatrix();
      drawing.shadows.setMatrixAt(i, o.matrix);
    }
    drawing.shadows.count = count;
    drawing.shadows.instanceMatrix.needsUpdate = true;
    drawing.figures.count = count;
  }, [drawing, spots, count]);
  useFrame(() => {
    drawing.group.visible = active && count > 0;
    if (!drawing.group.visible) return;
    const now = performance.now(), t = now / 1000, texels = drawing.bones.image.data as Float32Array;
    for (let i = 0; i < count; i++) {
      const s = spots[i]!;
      sunPose(SUN_LOOKS[i]!, t, s.x, s.y, s.z, s.yaw, texels, i * ROW * 4);
    }
    drawing.bones.needsUpdate = true;
    pace?.ambled(now);
  });
  return <primitive object={drawing.group} />;
}
