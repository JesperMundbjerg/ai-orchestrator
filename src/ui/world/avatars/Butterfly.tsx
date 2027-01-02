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
import { HAND_TIP } from "../eagleRig.ts";
import { lift } from "../regions/mountain/liftRide.ts";
import { benchOf, benchSit, WING, type BenchRide } from "../regions/beach/benchSit.ts";
import { BRIDGE, HINGE } from "../regions/beach/sunglasses.ts";
import { sunglassesMaterial } from "../regions/beach/sunglassesLook.ts";
import { butterflyGlassesGeometry, fetchAt, fetchPose, FRONT, gripAt, HANDOVER, HOLD, hoverOver, seatPairFrame, SLIP, TAKEN, wornFrame, type Fetch } from "./butterflyGlasses.ts";
import type { AvatarMotion } from "./registry.ts";
import { butterflyPose, flutter, poseButterfly, stepFlutter } from "./butterflyPose.ts";
import { butterflyRig, poseButterflyRig } from "./butterflyRig.ts";
import { diveGear } from "./diveGearMesh.ts";
import { deepSkin } from "./deepSkin.ts";

const ZERO = new Matrix4().makeScale(0, 0, 0);
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const passThrough = () => {};
/** The eagle's wing tip in its model frame (Bench.tsx carries the seat's pair by its hinge there): the butterfly's "hand" is placed so this lands where it holds the pair. */
const TIP = new Vector3(HAND_TIP[0] * WING, HAND_TIP[1], HAND_TIP[2]);
/** The seat pair's hinge worn at the hand-over fit, and slipped off its face, in the butterfly's model frame. */
const WORN_HINGE = new Vector3(...HINGE).sub(new Vector3(...BRIDGE)).multiplyScalar(HANDOVER.scale).add(new Vector3(...HANDOVER.at));
const SLIPPED = WORN_HINGE.clone().add(new Vector3(...SLIP));
const unit = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v);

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
  const scene = useThree((s) => s.scene), gl = useThree((s) => s.gl), camera = useThree((s) => s.camera);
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
  // Under water the shared look lights it (deepSkin.ts).
  const skin = useMemo(() => deepSkin([...(parts.body ? [parts.body] : []), gear.group]), [parts, gear]);
  useEffect(() => () => skin.dispose(), [skin]);
  // On a beach seat: its own small sunglasses, and the seat's moment (butterflyGlasses.ts).
  const glasses = useMemo(() => {
    // The eagle pair's own look (gold wire, mirrored violet-to-ice-blue lenses), so the two pairs match.
    const material = sunglassesMaterial();
    const mesh = new Mesh(butterflyGlassesGeometry(), material);
    mesh.name = "founder-butterfly-sunglasses";
    mesh.frustumCulled = false;
    mesh.raycast = passThrough;
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    const p3 = () => ({ x: 0, y: 0, z: 0 });
    return {
      mesh, material, ride: null as BenchRide | null, since: 0, hinge: false,
      fetch: { fly: 0, air: 0, carry: 0, on: 0, worn: false } as Fetch,
      H: new Matrix4(), h: new Matrix4(), hand: new Matrix4(), inv: new Matrix4(),
      hingeW: new Vector3(), target: new Vector3(), legs: new Vector3(), front: new Vector3(), face: new Vector3(), grip: p3(), local: new Vector3(), hover: p3(),
    };
  }, []);
  useEffect(() => () => {
    parts.skis.geometry.dispose(); parts.skis.dispose(); parts.plastic.dispose();
    shadow.mesh.geometry.dispose(); shadow.material.dispose();
    glasses.mesh.geometry.dispose(); glasses.material.envMap?.dispose(); glasses.material.dispose();
  }, [parts, shadow, glasses]);
  useFrame(() => {
    const { rig, body, skis, m, q, qa, at, one } = parts, owl = pose.current, move = motion.current;
    if (!rig || !body) return;
    stepFlutter(parts.flutter, move, move.step);
    const p = poseButterfly(parts.pose, parts.flutter, move, owl);
    // A beach seat's moment, from when it sat (Bench.tsx starts its own clock the same frame).
    const G = glasses, now = performance.now() / 1000, ride = benchOf(lift.riding);
    if (ride !== G.ride) { G.ride = ride; G.since = now; G.hinge = false; }
    const seat = now - G.since, f = fetchAt(ride ? seat : -1, G.fetch);
    const parent = rig.body.bone.parent;
    parent?.updateWorldMatrix(true, false);
    if (ride && G.hinge && parent) {
      // Over to the pair: its legs' point on the lying pair's hinge (root frame).
      G.local.copy(G.hingeW).applyMatrix4(G.inv.copy(parent.matrixWorld).invert()).sub(rig.body.at);
      fetchPose(p, f, hoverOver(G.local, G.hover), parts.flutter.phase, unit(move.sit));
    }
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
      skin.update(gl, scene, camera, move.under);
    }
    // The glasses, from the head's final frame this frame, so they never lag.
    const headBone = parts.spine[0];
    // Never both: the sunglasses only on a beach seat, the dive gear only under the sea.
    const worn = Boolean(ride) && f.worn && !move.under;
    if (headBone.bone && headBone.inverse) {
      G.H.multiplyMatrices(headBone.bone.matrixWorld, headBone.inverse);
      if (benchSit.head) {
        // The seat's pair, moved as for the eagle: given the butterfly's head at the hand-over fit (at
        // nothing once its own pair is on), and a "hand" that holds the pair's hinge at the grip.
        seatPairFrame(G.h, G.H, worn);
        const reach = benchSit.reach?.(G.h, G.target) ?? 0;
        if (ride && reach > 0 && seat < TAKEN - 0.1) { G.hingeW.copy(G.target); G.hinge = true; }
        if (ride && parent) {
          G.legs.set(rig.body.at.x + p.at.x + HOLD[0], rig.body.at.y + p.at.y + HOLD[1], rig.body.at.z + p.at.z + HOLD[2]).applyMatrix4(parent.matrixWorld);
          G.front.set(FRONT[0], FRONT[1], FRONT[2]).applyMatrix4(G.H);
          G.face.copy(WORN_HINGE).applyMatrix4(G.H);
          gripAt(f, G.legs, G.front, G.face, G.grip);
        }
        else { G.face.copy(SLIPPED).applyMatrix4(G.H); G.grip.x = G.face.x; G.grip.y = G.face.y; G.grip.z = G.face.z; }
        G.hand.makeTranslation(G.grip.x - TIP.x, G.grip.y - TIP.y, G.grip.z - TIP.z);
        benchSit.head(G.h, G.hand);
      }
      if (worn) { wornFrame(G.mesh.matrix, G.H); G.mesh.matrixWorldNeedsUpdate = true; }
    }
    G.mesh.visible = worn;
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
    {createPortal(<><primitive object={shadow.mesh} /><primitive object={glasses.mesh} /></>, scene)}
    {createPortal(<primitive object={gear.group} />, scene)}
  </>;
}
