import { useEffect, useMemo, type RefObject } from "react";
import { createPortal, useFrame, useThree } from "@react-three/fiber";
import { BufferAttribute, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Quaternion, SkinnedMesh, Vector3, type Material, type Object3D } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import type { OwlPose } from "../owlPose.ts";
import { skiWithBinding } from "../owlShapes.ts";
import type { Rect } from "../building.ts";
import { walkingHeight } from "../wilds/land.ts";
import { lobes, softShadow } from "../Bird.tsx";
import type { AvatarMotion } from "./registry.ts";
import { butterflyPose, flutter, poseButterfly, stepFlutter } from "./butterflyPose.ts";
import { butterflyRig, poseButterflyRig } from "./butterflyRig.ts";
import { diveGear } from "./diveGearMesh.ts";

const ZERO = new Matrix4().makeScale(0, 0, 0);
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const passThrough = () => {};

/**
 * The peacock butterfly (scripts/blender/butterfly.py makes it), loaded with this module, which
 * Player imports only once the butterfly is chosen: the eagle stays the office's only download until
 * then. Its materials come as made: the wings' velvet sheen and the structural blue scales' strong blue
 * specular (KHR_materials_specular), which flashes as a beat tilts them through the sun's reflection.
 */
const model = await new GLTFLoader().loadAsync(new URL("../models/butterfly.glb", import.meta.url).href).then((gltf) => {
  gltf.scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    o.raycast = passThrough;
    o.frustumCulled = false;
    const list: Material[] = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of list) {
      if (m.alphaTest > 0) m.alphaToCoverage = true;
    }
  });
  return gltf.scene;
}, (error: unknown) => {
  console.error("the butterfly model did not load", error);
  return null;
});

interface Anchor { bone: Object3D | undefined; inverse: Matrix4 | undefined; rest: Vector3 }

/**
 * The butterfly, drawn where the eagle would be: one skinned model (three draw calls: wings, body,
 * fur) posed by butterflyPose and butterflyRig from the eagle's pose and Player's motion, the eagle's
 * skis as one small instanced mesh (no boots: it stands on the bindings), and the same soft shadow.
 * Ref-driven: nothing created per frame, nothing takes a click.
 */
export function Butterfly({ pose, motion, bounds }: { pose: RefObject<OwlPose>; motion: RefObject<AvatarMotion>; bounds: Rect }) {
  const scene = useThree((s) => s.scene);
  const parts = useMemo(() => {
    const body = model ? clone(model) : null;
    const rig = body ? butterflyRig(body) : null;
    let skeleton: SkinnedMesh["skeleton"] | undefined;
    body?.traverse((o) => { if (o instanceof SkinnedMesh) skeleton ??= o.skeleton; });
    const plastic = new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, flatShading: true });
    const skis = new InstancedMesh(skiWithBinding(), plastic, 2);
    skis.name = "founder-butterfly-skis";
    skis.frustumCulled = false;
    skis.raycast = passThrough;
    skis.setMatrixAt(0, ZERO); skis.setMatrixAt(1, ZERO);
    skis.visible = false;
    const anchor = (bone: string, x: number, y: number, z: number): Anchor => {
      const index = skeleton ? skeleton.bones.findIndex((b) => b.name === bone) : -1;
      return { bone: skeleton?.bones[index], inverse: skeleton?.boneInverses[index], rest: new Vector3(x, y, z) };
    };
    return {
      body, rig, plastic, skis,
      spine: [anchor("head", 0, 0, -0.2), anchor("abdomen", 0, 0, 0.38)] as const,
      head: anchor("head", 0, 0, 0), torso: anchor("body", 0, 0, 0),
      wings: [[anchor("forewing_L", -0.05, 0.03, -0.05), anchor("forewing_L", -0.68, 0.03, 0.02)], [anchor("forewing_R", 0.05, 0.03, -0.05), anchor("forewing_R", 0.68, 0.03, 0.02)]] as const,
      flutter: flutter(), pose: butterflyPose(),
      m: new Matrix4(), m2: new Matrix4(), q: new Quaternion(), qa: new Quaternion(), at: new Vector3(), one: new Vector3(1, 1, 1),
    };
  }, []);
  const shadow = useMemo(() => {
    const material = softShadow();
    const mesh = new Mesh(lobes(), material);
    mesh.name = "founder-butterfly-shadow";
    mesh.frustumCulled = false;
    mesh.raycast = passThrough;
    return { mesh, material, a: new Vector3(), b: new Vector3() };
  }, []);
  // The dive gear under the beach sea (diveGearMesh.ts): a small mask over its eyes, the tank between its wings.
  const gear = useMemo(() => diveGear("butterfly"), []);
  useEffect(() => () => gear.dispose(), [gear]);
  useEffect(() => () => {
    parts.skis.geometry.dispose(); parts.skis.dispose(); parts.plastic.dispose();
    shadow.mesh.geometry.dispose(); shadow.material.dispose();
  }, [parts, shadow]);
  useFrame(() => {
    const { rig, body, skis, m, q, qa, at, one } = parts, owl = pose.current, move = motion.current;
    if (!rig || !body) return;
    stepFlutter(parts.flutter, move, move.step);
    const p = poseButterfly(parts.pose, parts.flutter, move, owl);
    poseButterflyRig(rig, p);
    // The skis, as the eagle's (Bird.tsx): Rz(roll)·Rx(pitch)·Rz(edge)·Ry(yaw) at the binding's point.
    if (p.worn) for (let i = 0; i < 2; i++) {
      const s = p.skis[i]!;
      q.setFromAxisAngle(Z, s.roll).multiply(qa.setFromAxisAngle(X, s.pitch)).multiply(qa.setFromAxisAngle(Z, s.edge)).multiply(qa.setFromAxisAngle(Y, s.yaw));
      skis.setMatrixAt(i, m.compose(at.set(s.x, s.y, s.z), q, one));
    }
    skis.visible = p.worn;
    if (p.worn) skis.instanceMatrix.needsUpdate = true;
    body.updateWorldMatrix(true, true);
    const { head, torso } = parts;
    if (head.bone && head.inverse && torso.bone && torso.inverse) {
      gear.update(m.multiplyMatrices(head.bone.matrixWorld, head.inverse), parts.m2.multiplyMatrices(torso.bone.matrixWorld, torso.inverse), move.under, move.step);
    }
    const { a, b } = shadow;
    const carried = (out: Vector3, k: Anchor) => k.bone && k.inverse ? out.copy(k.rest).applyMatrix4(k.inverse).applyMatrix4(k.bone.matrixWorld) : out.set(0, 0, 0);
    const scale = a.setFromMatrixScale(body.matrixWorld).x;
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
    carried(a, parts.spine[0]);
    carried(b, parts.spine[1]);
    const altitude = a.y - walkingHeight(a.x, a.z, bounds);
    const opacity = 0.2 * p.shadow * Math.max(0, Math.min(1, (10 - altitude) / 7));
    shadow.material.uniforms.opacity!.value = opacity;
    shadow.mesh.visible = opacity > 0.002;
    if (!shadow.mesh.visible) return;
    project(0, 0.14);
    for (let i = 0; i < 2; i++) {
      carried(a, parts.wings[i]![0]);
      carried(b, parts.wings[i]![1]);
      project(1 + i, 0.36);
    }
    vertices.needsUpdate = true;
  });
  return <>
    {parts.body && <primitive object={parts.body} />}
    <primitive object={parts.skis} />
    {createPortal(<primitive object={shadow.mesh} />, scene)}
    {createPortal(<primitive object={gear.group} />, scene)}
  </>;
}
