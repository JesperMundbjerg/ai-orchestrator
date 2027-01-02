import { use, useEffect, useMemo, type RefObject } from "react";
import { createPortal, useFrame, useThree } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, CustomBlending, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, OneFactor, Quaternion, ShaderMaterial, SkinnedMesh, Texture, Vector3, ZeroFactor, type Object3D, type WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { SHIN, THIGH, type OwlPose } from "./owlPose.ts";
import { eagleRig, poseEagle, reachWing } from "./eagleRig.ts";
import { skiBoot, skiWithBinding } from "./owlShapes.ts";
import type { Rect } from "./building.ts";
import { walkingHeight } from "./wilds/land.ts";
import { benchSit, WING } from "./regions/beach/benchSit.ts";
import type { AvatarMotion } from "./avatars/registry.ts";
import { diveGear } from "./avatars/diveGearMesh.ts";
import { deepSkin } from "./avatars/deepSkin.ts";

const ZERO = new Matrix4().makeScale(0, 0, 0);
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const passThrough = () => {};

const loadEagle = () => new GLTFLoader().loadAsync(new URL("./models/eagle.glb", import.meta.url).href);

/**
 * The eagle (scripts/blender/eagle.py makes it), loaded with this module: the office's chunk waits
 * for it (a top-level await), so the office opens with the eagle in it and never draws a frame
 * without the bird. If it cannot load, the office opens all the same, without the bird.
 */
const model = await loadEagle().then((gltf) => {
  gltf.scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    o.raycast = passThrough;
    // Skinned: the bounds at rest say nothing of the posed bird, so never cull it.
    o.frustumCulled = false;
    // Feather cards: cut out at their edge, softened by the canvas's multisampling. The alpha only says how
    // much of a pixel an edge covers. Kept out of the canvas's own alpha, or the page behind the canvas
    // shines through the edges as pale specks (as garden/materials.ts does for its leaves).
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m.alphaTest > 0) Object.assign(m, {
      alphaToCoverage: true,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: ZeroFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
    });
  });
  return gltf.scene;
}, (error: unknown) => {
  console.error("the eagle model did not load", error);
  return null;
});

// The eagle's decoded images (36 MB) are let go once its textures are on the GPU. They are needed again
// by another renderer (the office left and opened again) and when the browser has lost the GPU's memory:
// then the same file, from the browser's cache, gives them back to the same textures.
const texturesIn = (root: Object3D | null): Set<Texture> => {
  const found = new Set<Texture>();
  root?.traverse((o) => { if (o instanceof Mesh) for (const m of [o.material].flat()) for (const v of Object.values(m)) if (v instanceof Texture) found.add(v); });
  return found;
};
const textures = texturesIn(model);
/** The renderer whose GPU memory has the textures, once their images have been let go; null while the images are here. */
let holder: WebGLRenderer | null = null;
let filling: Promise<void> | null = null;
/** The images back in the textures, to be uploaded anew. If the file cannot be had, the eagle is drawn without them. */
const refill = (): Promise<void> => filling ??= loadEagle().then((gltf) => {
  const fresh = new Map([...texturesIn(gltf.scene)].map((t) => [t.name, t.image as unknown]));
  for (const t of textures) { t.source.data = fresh.get(t.name); t.needsUpdate = true; }
  holder = null;
}, (error: unknown) => {
  console.error("the eagle's textures did not load again", error);
  for (const t of textures) t.version = 0; // nothing to upload
  holder = null;
}).finally(() => { filling = null; });
/** Uploads the textures and lets their images go. */
function upload(gl: WebGLRenderer): void {
  if (holder) return;
  for (const t of textures) gl.initTexture(t);
  for (const t of textures) if (typeof ImageBitmap !== "undefined" && t.image instanceof ImageBitmap) t.image.close();
  holder = gl;
}

/** Three soft lobes (body, each wing) as one mesh: four corners each, rewritten in world space every frame. */
export function lobes(): BufferGeometry {
  const g = new BufferGeometry(), uv = new Float32Array(24), index: number[] = [];
  for (let k = 0; k < 3; k++) {
    uv.set([0, 1, 1, 1, 0, 0, 1, 0], k * 8);
    const o = k * 4;
    index.push(o, o + 2, o + 1, o + 2, o + 3, o + 1);
  }
  g.setAttribute("position", new BufferAttribute(new Float32Array(36), 3));
  g.setAttribute("uv", new BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

/** The lobes' material: a soft brown blot, its opacity a uniform. */
export function softShadow(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { opacity: { value: 0.2 } },
    vertexShader: `varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 vUv; uniform float opacity;
      void main() { float r = length(vUv * 2.0 - 1.0);
        gl_FragColor = vec4(0.16, 0.12, 0.08, opacity * (1.0 - smoothstep(0.2, 1.0, r))); }`,
  });
}

interface Anchor { bone: Object3D | undefined; inverse: Matrix4 | undefined; rest: Vector3 }

/**
 * Ref-driven animation: no React updates, nothing created per frame. The eagle is one skinned model
 * (three draw calls: plumage, feather cards, eyes) whose bones eagleRig poses; the ski boots and skis
 * are two small instanced meshes, hidden until worn. Nothing of the bird takes a click.
 */
export function Bird({ pose, motion, bounds }: { pose: RefObject<OwlPose>; motion?: RefObject<AvatarMotion>; bounds: Rect }) {
  const scene = useThree(s => s.scene), gl = useThree(s => s.gl), camera = useThree(s => s.camera);
  // Another renderer than the one that has the textures: the office opens once the images are back.
  if (holder && holder !== gl) use(refill());
  useEffect(() => {
    upload(gl);
    const restored = () => {
      // Until the images are back, no texture has anything to upload.
      for (const t of textures) t.version = 0;
      void refill().then(() => upload(gl));
    };
    gl.domElement.addEventListener("webglcontextrestored", restored);
    return () => gl.domElement.removeEventListener("webglcontextrestored", restored);
  }, [gl]);
  const parts = useMemo(() => {
    // Its own skeleton per mount; the geometry, materials and textures are shared and live with the module.
    const eagle = model ? clone(model) : null;
    const rig = eagle ? eagleRig(eagle) : null;
    const skinned: SkinnedMesh[] = [];
    eagle?.traverse((o) => { if (o instanceof SkinnedMesh) skinned.push(o); });
    const skeleton = skinned[0]?.skeleton;
    const plastic = new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, flatShading: true });
    const instanced = (geometry: BufferGeometry, count: number, name: string) => {
      const m = new InstancedMesh(geometry, plastic, count);
      m.name = name;
      m.frustumCulled = false;
      m.raycast = passThrough;
      for (let i = 0; i < count; i++) m.setMatrixAt(i, ZERO);
      m.visible = false;
      return m;
    };
    // Shadow anchors: rest points in the eagle's frame, carried by the bones that move them.
    const anchor = (bone: string, x: number, y: number, z: number): Anchor => {
      const index = skeleton ? skeleton.bones.findIndex((b) => b.name === bone) : -1;
      return { bone: skeleton?.bones[index], inverse: skeleton?.boneInverses[index], rest: new Vector3(x, y, z) };
    };
    return {
      eagle, rig, plastic,
      boots: instanced(skiBoot(), 2, "founder-bird-boots"),
      skis: instanced(skiWithBinding(), 2, "founder-bird-skis"),
      body: [anchor("body", 0, 0.03, -0.32), anchor("tail", 0, 0.03, 0.45)] as const,
      head: anchor("head", 0, 0, 0),
      torso: anchor("body", 0, 0, 0),
      // The beach's sunglasses: the wing that takes them, by its hand.
      hand: anchor(WING < 0 ? "hand_L" : "hand_R", 0, 0, 0),
      wings: [[anchor("upperarm_L", -0.14, 0.075, -0.06), anchor("primary_L_08", -1.0, 0.06, 0.1)], [anchor("upperarm_R", 0.14, 0.075, -0.06), anchor("primary_R_08", 1.0, 0.06, 0.1)]] as const,
      m: new Matrix4(), m2: new Matrix4(), inverse: new Matrix4(), q: new Quaternion(), qa: new Quaternion(), at: new Vector3(), size: new Vector3(),
    };
  }, []);
  // The office shadow map is deliberately only 5 Hz. Do not cast into it: these
  // three soft lobes project the actual animated transforms on EVERY drawn frame.
  // No second clock, shadow camera, render target or office-wide shadow refresh.
  const shadow = useMemo(() => {
    const material = softShadow();
    const mesh = new Mesh(lobes(), material);
    mesh.name = "founder-bird-shadow";
    mesh.frustumCulled = false;
    mesh.raycast = passThrough;
    return { mesh, material, a: new Vector3(), b: new Vector3() };
  }, []);
  // The dive gear under the beach sea (avatars/diveGearMesh.ts): its model is fetched only nearing the sea.
  const gear = useMemo(() => diveGear("eagle"), []);
  useEffect(() => () => gear.dispose(), [gear]);
  // Under water the shared look lights it (avatars/deepSkin.ts).
  const skin = useMemo(() => deepSkin([...(parts.eagle ? [parts.eagle] : []), gear.group]), [parts, gear]);
  useEffect(() => () => skin.dispose(), [skin]);
  useEffect(() => () => {
    for (const m of [parts.boots, parts.skis]) { m.geometry.dispose(); m.dispose(); }
    parts.plastic.dispose();
    shadow.mesh.geometry.dispose();
    shadow.material.dispose();
  }, [parts, shadow]);
  useFrame(() => {
    const p = pose.current, { rig, eagle, boots, skis, m, q, qa, at, size } = parts;
    if (!rig || !eagle) return;
    poseEagle(rig, p, THIGH, SHIN);
    const turn = (a: number, b: number, yaw: number, c: number) => q.setFromAxisAngle(Z, a).multiply(qa.setFromAxisAngle(X, b)).multiply(qa.setFromAxisAngle(Z, c)).multiply(qa.setFromAxisAngle(Y, yaw));
    const shown = !p.tucked, booted = p.boot > 0.01;
    if (shown) for (let i = 0; i < 2; i++) {
      const leg = p.legs[i]!;
      turn(leg.roll, leg.pitch, leg.yaw, leg.edge);
      at.set(leg.ankle.x, leg.ankle.y, leg.ankle.z);
      // The boot closes round the foot as the skis go on, and opens away as they come off.
      boots.setMatrixAt(i, booted ? m.compose(at, q, size.setScalar(p.boot)) : ZERO);
      turn(leg.skiRoll, leg.skiPitch, leg.skiYaw, leg.skiEdge);
      skis.setMatrixAt(i, p.skis ? m.compose(at.set(leg.ski.x, leg.ski.y, leg.ski.z), q, size.setScalar(1)) : ZERO);
    }
    boots.visible = shown && booted; skis.visible = shown && p.skis;
    if (shown) for (const mesh of [boots, skis]) mesh.instanceMatrix.needsUpdate = true;
    eagle.updateWorldMatrix(true, true);
    // The beach's sunglasses: a wing reaching for them, taking them to its face or off it, where the
    // seat says from the head's frame now (the model's own coordinates to the world); then the head's
    // and the hand's frames in the eagle's final pose, which carry the glasses.
    const { head, hand } = parts;
    if (head.bone && head.inverse && hand.bone && hand.inverse) {
      if (benchSit.reach) {
        const weight = benchSit.reach(m.multiplyMatrices(head.bone.matrixWorld, head.inverse), at);
        if (weight > 0) {
          reachWing(rig, WING, at.applyMatrix4(parts.inverse.copy(eagle.matrixWorld).invert()), weight);
          eagle.updateWorldMatrix(false, true);
        }
      }
      if (benchSit.head) benchSit.head(m.multiplyMatrices(head.bone.matrixWorld, head.inverse), parts.m2.multiplyMatrices(hand.bone.matrixWorld, hand.inverse));
    }
    // The dive gear, from the head's and the body's frames in this final pose (no lag).
    const { torso } = parts;
    if (head.bone && head.inverse && torso.bone && torso.inverse) {
      gear.update(m.multiplyMatrices(head.bone.matrixWorld, head.inverse), parts.m2.multiplyMatrices(torso.bone.matrixWorld, torso.inverse), motion?.current.under ?? false, motion?.current.step ?? 0);
      skin.update(gl, scene, camera, motion?.current.under ?? false);
    }
    const { a, b } = shadow;
    // A rest point carried by its bone, in the world: bone · its inverse bind · point.
    const carried = (out: Vector3, k: Anchor) => k.bone && k.inverse ? out.copy(k.rest).applyMatrix4(k.inverse).applyMatrix4(k.bone.matrixWorld) : out.set(0, 0, 0);
    const scale = a.setFromMatrixScale(eagle.matrixWorld).x;
    const vertices = shadow.mesh.geometry.getAttribute("position") as BufferAttribute;
    const project = (index: number, width: number) => {
      const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
      const ux = length > 0.00001 ? dx / length : 1, uz = length > 0.00001 ? dz / length : 0;
      for (let i = 0; i < 4; i++) {
        const along = ((i & 1) - 0.5) * (length + width * scale);
        const across = ((i >> 1) - 0.5) * width * scale;
        const x = (a.x + b.x) / 2 + along * ux - across * uz;
        const z = (a.z + b.z) / 2 + along * uz + across * ux;
        vertices.setXYZ(index * 4 + i, x, walkingHeight(x, z, bounds) + 0.065, z);
      }
    };
    carried(a, parts.body[0]);
    carried(b, parts.body[1]);
    const altitude = a.y - walkingHeight(a.x, a.z, bounds);
    // No giant aerial shadow at overview height; softly disappear instead. None on the chair, which casts none either.
    const opacity = 0.22 * p.shadow * Math.max(0, Math.min(1, (10 - altitude) / 7));
    shadow.material.uniforms.opacity!.value = opacity;
    shadow.mesh.visible = opacity > 0.002;
    if (!shadow.mesh.visible) return;
    project(0, 0.34);
    for (let i = 0; i < 2; i++) {
      carried(a, parts.wings[i]![0]);
      carried(b, parts.wings[i]![1]);
      project(1 + i, 0.3);
    }
    vertices.needsUpdate = true;
  });
  return <>
    {parts.eagle && <primitive object={parts.eagle} />}
    <primitive object={parts.boots} />
    <primitive object={parts.skis} />
    {createPortal(<primitive object={shadow.mesh} />, scene)}
    {createPortal(<primitive object={gear.group} />, scene)}
  </>;
}
