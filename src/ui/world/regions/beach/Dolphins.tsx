// A pod of bottlenose dolphins in the sea off the beach (docs/REGIONS.md: built once in fixed
// buffers, nothing allocated per frame, hidden and idle when not active, the tab hidden or out of
// view). Where they swim, breathe and leap is pure maths in dolphinPod.ts; their shape is
// dolphinShape.ts. Three draw calls: the dolphins (one instanced mesh whose vertex shader beats the
// tail), the spray and blows (soft instanced sprites) and the ripple rings on the surface.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Frustum, Group, InstancedBufferAttribute, InstancedMesh, Matrix4,
  MeshBasicMaterial, MeshPhysicalMaterial, Object3D, PlaneGeometry, RingGeometry, ShaderMaterial, Sphere, UniformsLib, UniformsUtils, Vector3,
} from "three";
import { hazed } from "../../wilds/haze.ts";
import { usePace } from "../../Pace.tsx";
import { buildDolphin, LENGTH, NOSE_X, TRIANGLES, WAVE } from "./dolphinShape.ts";
import { breaks, createPod, effectsAt, emptyEffects, LOOP, NEAR_SURFACE, newPose, POD, poseAt, RING_STRIDE, RINGS, SPRAY, SPRAY_STRIDE } from "./dolphinPod.ts";

const DROPLET_TRIANGLES = 2, RING_SEGMENTS = 40, RING_TRIANGLES = RING_SEGMENTS * 2 * 2;

/** What the pod costs at most: the dolphins, the spray and the rings, all in view at once. */
export const DOLPHINS_BUDGET = {
  calls: 3,
  triangles: POD * TRIANGLES + SPRAY * DROPLET_TRIANGLES + RINGS * RING_TRIANGLES,
  instances: POD + SPRAY + RINGS,
};

/** The scene object holding the pod (for a region's `scene.root` or a budget count). */
export const DOLPHINS_ROOT = "beach-dolphins";

// The tail beat, as dolphinShape.ts's `lift` and `flexAt`: each point is lifted with the body wave
// and turned with the centreline's slope, normals with it. aFlex is (phase, flukes' peak heave, arch).
const FLEX_VERTEX = `
attribute vec3 aFlex;
float dolphinLift(float u) {
  float t = clamp((u - 0.7) / 1.95, 0.0, 1.0);
  float arch = (u - ${NOSE_X.toFixed(4)}) / ${(LENGTH / 2).toFixed(4)};
  return aFlex.y * (0.06 + 0.94 * pow(t, 1.6)) * sin(aFlex.x - ${WAVE.toFixed(6)} * u) - aFlex.z * arch * arch;
}`;
const FLEX_NORMAL = `
float flexU = ${NOSE_X.toFixed(4)} - position.x;
float flexSlope = (dolphinLift(flexU + 0.02) - dolphinLift(flexU - 0.02)) / 0.04;
float flexAngle = atan(-flexSlope);
float flexC = cos(flexAngle), flexS = sin(flexAngle);
vec3 objectNormal = vec3(normal.x * flexC - normal.y * flexS, normal.x * flexS + normal.y * flexC, normal.z);
#ifdef USE_TANGENT
vec3 objectTangent = vec3(tangent.xyz);
#endif`;
const FLEX_BEGIN = `vec3 transformed = vec3(position.x - position.y * flexS, dolphinLift(flexU) + position.y * flexC, position.z);
#ifdef USE_ALPHAHASH
vPosition = vec3(position);
#endif`;

/** The skin: countershaded vertex colours, a wet clearcoat sheen over a soft rubbery base. */
function skinMaterial() {
  const m = new MeshPhysicalMaterial({ vertexColors: true, roughness: 0.42, metalness: 0, clearcoat: 0.85, clearcoatRoughness: 0.18, specularIntensity: 0.6 });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${FLEX_VERTEX}`)
      .replace("#include <beginnormal_vertex>", FLEX_NORMAL)
      .replace("#include <begin_vertex>", FLEX_BEGIN);
  };
  m.customProgramCacheKey = () => "beach-dolphin-flex";
  return hazed(m, "near");
}

/** The ripple rings: light added to the water, each ring's opacity from aAlpha, soft at both edges (aFade). */
function ringMaterialOf() {
  const m = new MeshBasicMaterial({ color: "#ffffff", transparent: true, depthWrite: false, side: DoubleSide, blending: AdditiveBlending });
  m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -2;
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aAlpha;\nattribute float aFade;\nvarying float vAlpha;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvAlpha = aAlpha * aFade;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vAlpha;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.a *= vAlpha;");
  };
  m.customProgramCacheKey = () => "beach-dolphin-rings";
  return m;
}

/** Soft round sprites facing the camera, for spray and blows: size from the instance's scale, opacity from aAlpha. */
function sprayMaterialOf(color: string) {
  return new ShaderMaterial({
    uniforms: UniformsUtils.merge([UniformsLib.fog, { color: { value: new Color(color) } }]),
    fog: true, transparent: true, depthWrite: false,
    vertexShader: `
attribute float aAlpha;
varying float vAlpha;
varying vec2 vUv;
#include <fog_pars_vertex>
void main() {
  vUv = uv; vAlpha = aAlpha;
  vec4 centre = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec4 mvPosition = viewMatrix * centre;
  mvPosition.xy += position.xy * length(instanceMatrix[0].xyz);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: `
uniform vec3 color;
varying float vAlpha;
varying vec2 vUv;
#include <fog_pars_fragment>
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float a = vAlpha * (1.0 - smoothstep(0.35, 1.0, r));
  if (a < 0.004) discard;
  gl_FragColor = vec4(color, a);
  #include <colorspace_fragment>
  #include <fog_fragment>
}`,
  });
}

type Built = {
  group: Group; dolphins: InstancedMesh; flex: InstancedBufferAttribute;
  spray: InstancedMesh; sprayAlpha: InstancedBufferAttribute; rings: InstancedMesh; ringAlpha: InstancedBufferAttribute;
};

/**
 * The pod in the sea at `centre` (surface at `water`), within `radius` of it, drawn while `active`.
 * `submerged`: the eye is under the water (the eagle diving). Only then is a dolphin drawn when it
 * is deep; from above the water only those near the surface, breathing or leaping are.
 */
export function Dolphins({ centre, water, radius, active, submerged = false }: {
  centre: { x: number; z: number }; water: number; radius: number; active: boolean; submerged?: boolean;
}) {
  const { scene, camera } = useThree();
  const pace = usePace();
  const built = useRef<Built | null>(null);
  // The pod is made again only when its sea changes; the frame reads it and `active` from here.
  const pod = useMemo(() => createPod({ centre: { x: centre.x, z: centre.z }, water, radius }), [centre.x, centre.z, water, radius]);
  const live = useRef({ active, pod, submerged });
  live.current.active = active;
  live.current.submerged = submerged;
  live.current.pod = pod;

  useEffect(() => {
    const group = new Group();
    group.name = DOLPHINS_ROOT;
    group.visible = false;
    scene.add(group);

    const shape = buildDolphin();
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(shape.positions, 3));
    geometry.setAttribute("normal", new BufferAttribute(shape.normals, 3));
    geometry.setAttribute("color", new BufferAttribute(shape.colors, 3));
    geometry.setIndex(new BufferAttribute(shape.indices, 1));
    const flex = new InstancedBufferAttribute(new Float32Array(POD * 3), 3).setUsage(DynamicDrawUsage);
    geometry.setAttribute("aFlex", flex);
    const skin = skinMaterial();
    const dolphins = new InstancedMesh(geometry, skin, POD);
    dolphins.instanceMatrix.setUsage(DynamicDrawUsage);
    // Posed by hand every frame; the group is culled as a whole below.
    dolphins.frustumCulled = false;
    dolphins.count = 0;
    group.add(dolphins);

    const droplet = new PlaneGeometry(2, 2);
    const sprayAlpha = new InstancedBufferAttribute(new Float32Array(SPRAY), 1).setUsage(DynamicDrawUsage);
    droplet.setAttribute("aAlpha", sprayAlpha);
    const sprayMaterial = sprayMaterialOf("#f4f8fa");
    const spray = new InstancedMesh(droplet, sprayMaterial, SPRAY);
    spray.instanceMatrix.setUsage(DynamicDrawUsage);
    spray.frustumCulled = false; spray.count = 0; spray.renderOrder = 2;
    group.add(spray);

    // A ring ribbon, fading at its inner and outer edges (aFade), lying flat on the surface.
    const ring = new RingGeometry(0.82, 1, RING_SEGMENTS, 2).rotateX(-Math.PI / 2);
    const fade = new Float32Array(ring.getAttribute("position").count);
    // Its vertices are three rows round (inner, middle, outer): opaque only in the middle.
    for (let k = 0; k < fade.length; k++) fade[k] = Math.floor(k / (RING_SEGMENTS + 1)) === 1 ? 1 : 0;
    ring.setAttribute("aFade", new BufferAttribute(fade, 1));
    const ringAlpha = new InstancedBufferAttribute(new Float32Array(RINGS), 1).setUsage(DynamicDrawUsage);
    ring.setAttribute("aAlpha", ringAlpha);
    const ringMaterial = ringMaterialOf();
    const rings = new InstancedMesh(ring, ringMaterial, RINGS);
    rings.instanceMatrix.setUsage(DynamicDrawUsage);
    rings.frustumCulled = false; rings.count = 0; rings.renderOrder = 1;
    group.add(rings);

    built.current = { group, dolphins, flex, spray, sprayAlpha, rings, ringAlpha };
    return () => {
      scene.remove(group);
      for (const mesh of [dolphins, spray, rings]) mesh.dispose();
      geometry.dispose(); droplet.dispose(); ring.dispose(); skin.dispose(); sprayMaterial.dispose(); ringMaterial.dispose();
      built.current = null;
    };
  }, [scene]);

  // Kept between frames so nothing is allocated while drawing.
  const scratch = useRef({
    pose: newPose(),
    effects: emptyEffects(), o: new Object3D(), frustum: new Frustum(), m: new Matrix4(), sphere: new Sphere(new Vector3(), 1),
  });

  useFrame(() => {
    const b = built.current;
    if (!b) return;
    const { pod } = live.current, s = scratch.current;
    // In view: the sea's disc (with the leaps' height) against the camera's frustum.
    s.sphere.center.set(pod.centre.x, pod.water + 1, pod.centre.z);
    s.sphere.radius = pod.radius + 3;
    s.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    s.frustum.setFromProjectionMatrix(s.m);
    const visible = live.current.active && document.visibilityState === "visible" && s.frustum.intersectsSphere(s.sphere);
    b.group.visible = visible;
    if (!visible) return;
    const now = performance.now(), t = (now / 1000) % LOOP;

    // The dolphins drawn are packed into the first instances.
    let drawn = 0;
    for (let i = 0; i < pod.dolphins.length; i++) {
      poseAt(pod, i, t, s.pose);
      if (!live.current.submerged && !breaks(s.pose, pod.water - NEAR_SURFACE)) continue;
      s.o.position.set(s.pose.x, s.pose.y, s.pose.z);
      s.o.rotation.set(s.pose.roll, s.pose.yaw, s.pose.pitch, "YZX");
      s.o.scale.setScalar(s.pose.scale);
      s.o.updateMatrix();
      b.dolphins.setMatrixAt(drawn, s.o.matrix);
      b.flex.setXYZ(drawn++, s.pose.beat % (Math.PI * 2), s.pose.amp / s.pose.scale, s.pose.arch / s.pose.scale);
    }
    b.dolphins.count = drawn;
    b.dolphins.instanceMatrix.needsUpdate = true;
    b.flex.needsUpdate = true;

    const fx = effectsAt(pod, t, s.effects);
    s.o.rotation.set(0, 0, 0);
    for (let k = 0; k < fx.sprayCount; k++) {
      const o = k * SPRAY_STRIDE;
      s.o.position.set(fx.spray[o]!, fx.spray[o + 1]!, fx.spray[o + 2]!);
      s.o.scale.setScalar(fx.spray[o + 3]!);
      s.o.updateMatrix();
      b.spray.setMatrixAt(k, s.o.matrix);
      b.sprayAlpha.setX(k, fx.spray[o + 4]!);
    }
    b.spray.count = fx.sprayCount;
    b.spray.instanceMatrix.needsUpdate = true; b.sprayAlpha.needsUpdate = true;
    for (let k = 0; k < fx.ringCount; k++) {
      const o = k * RING_STRIDE;
      s.o.position.set(fx.rings[o]!, pod.water + 0.02, fx.rings[o + 1]!);
      s.o.scale.setScalar(fx.rings[o + 2]!);
      s.o.updateMatrix();
      b.rings.setMatrixAt(k, s.o.matrix);
      b.ringAlpha.setX(k, fx.rings[o + 3]!);
    }
    b.rings.count = fx.ringCount;
    b.rings.instanceMatrix.needsUpdate = true; b.ringAlpha.needsUpdate = true;

    // Ask for smooth frames only while something shows: a dolphin drawn (under water, any of them;
    // from above, one at or near the surface), spray or rings.
    if (drawn > 0 || fx.sprayCount > 0 || fx.ringCount > 0) pace?.moved(now);
  });
  return null;
}
