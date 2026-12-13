import { useEffect, useMemo, useRef, type RefObject } from "react";
import { createPortal, useFrame, useThree } from "@react-three/fiber";
import { Color, InstancedMesh, Matrix4, MeshStandardMaterial, PlaneGeometry, Quaternion, ShaderMaterial, Vector3, type Group } from "three";
import type { OwlPose, P3 } from "./owlPose.ts";
import { birdBody, birdFoot, birdWing, birdWingTip, legSegment, skiBoot, skiWithBinding, SHIN_COLOR, SHIN_RADIUS, THIGH_COLOR, THIGH_RADIUS } from "./owlShapes.ts";
import type { Rect } from "./building.ts";
import { walkingHeight } from "./wilds/land.ts";

const ZERO = new Matrix4().makeScale(0, 0, 0);
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);

/**
 * Ref-driven animation: no React updates, textures, skeleton, or per-frame mesh creation. The legs,
 * bare feet, ski boots and skis are four small instanced meshes, built once; boots and skis are
 * hidden (no draw call) until the owl wears them, and their pose comes from owlPose.ts.
 */
export function Bird({ pose, bounds }: { pose: RefObject<OwlPose>; bounds: Rect }) {
  const scene = useThree(s => s.scene);
  const parts = useMemo(() => {
    const feathers = new MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true });
    const plastic = new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, flatShading: true });
    const instanced = (geometry: ConstructorParameters<typeof InstancedMesh>[0], material: MeshStandardMaterial, count: number, name: string) => {
      const mesh = new InstancedMesh(geometry, material, count);
      mesh.name = name;
      mesh.frustumCulled = false;
      mesh.raycast = () => {};
      for (let i = 0; i < count; i++) mesh.setMatrixAt(i, ZERO);
      return mesh;
    };
    const legs = instanced(legSegment(), new MeshStandardMaterial({ roughness: 1, flatShading: true }), 4, "founder-bird-legs");
    // Thighs feathered, shins bare.
    for (let i = 0; i < 4; i++) legs.setColorAt(i, new Color(i < 2 ? THIGH_COLOR : SHIN_COLOR));
    return {
      body: birdBody(), wing: birdWing(), tip: birdWingTip(), feathers, plastic, legs,
      feet: instanced(birdFoot(), feathers, 2, "founder-bird-feet"),
      boots: instanced(skiBoot(), plastic, 2, "founder-bird-boots"),
      skis: instanced(skiWithBinding(), plastic, 2, "founder-bird-skis"),
      m: new Matrix4(), q: new Quaternion(), qa: new Quaternion(), at: new Vector3(), dir: new Vector3(), size: new Vector3(),
    };
  }, []);
  // The office shadow map is deliberately only 5 Hz. Do not cast into it: these
  // three soft lobes project the actual animated transforms on EVERY drawn frame.
  // No second clock, shadow camera, render target or office-wide shadow refresh.
  const shadow = useMemo(() => ({
    lobes: [new PlaneGeometry(1, 1), new PlaneGeometry(1, 1), new PlaneGeometry(1, 1)],
    a: new Vector3(), b: new Vector3(),
    material: new ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { opacity: { value: 0.2 } },
      vertexShader: `varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec2 vUv; uniform float opacity;
        void main() { float r = length(vUv * 2.0 - 1.0);
          gl_FragColor = vec4(0.16, 0.12, 0.08, opacity * (1.0 - smoothstep(0.2, 1.0, r))); }`,
    }),
  }), []);
  const body = useRef<Group>(null), left = useRef<Group>(null), right = useRef<Group>(null);
  const leftTip = useRef<Group>(null), rightTip = useRef<Group>(null);
  useEffect(() => () => {
    for (const g of [parts.body, parts.wing, parts.tip, parts.legs.geometry, parts.feet.geometry, parts.boots.geometry, parts.skis.geometry]) g.dispose();
    for (const m of [parts.legs, parts.feet, parts.boots, parts.skis]) m.dispose();
    for (const m of [parts.feathers, parts.plastic, parts.legs.material as MeshStandardMaterial]) m.dispose();
    shadow.lobes.forEach(part => part.dispose());
    shadow.material.dispose();
  }, [parts, shadow]);
  useFrame(() => {
    if (!body.current || !left.current || !right.current || !leftTip.current || !rightTip.current) return;
    const p = pose.current;
    body.current.position.y = p.bob;
    body.current.rotation.set(p.lean, 0, p.roll);
    for (const [wing, side] of [[left.current, -1], [right.current, 1]] as const) {
      // Sweep back (Y), turn about its length (X), then raise or lower (Z); mirrored per side.
      wing.position.set(side * p.shoulder, 0.08, 0);
      wing.rotation.set(-p.twist, -side * p.sweep, side * p.flap - p.tilt, "YXZ");
    }
    // Mirroring the left wing also mirrors its wrist: both tips sweep back on recovery.
    leftTip.current.rotation.y = rightTip.current.rotation.y = -p.fold;
    const { legs, feet, boots, skis, m, q, qa, at, dir, size } = parts;
    const segment = (index: number, from: P3, to: P3, radius: number) => {
      dir.set(to.x - from.x, to.y - from.y, to.z - from.z);
      const length = dir.length();
      dir.divideScalar(length || 1);
      // Each end runs on into the joint a little, so a bent knee never shows a gap.
      const lap = radius * 0.7;
      at.set(from.x, from.y, from.z).addScaledVector(dir, -lap);
      q.setFromUnitVectors(Y, dir);
      legs.setMatrixAt(index, m.compose(at, q, size.set(radius, length + lap * 2, radius)));
    };
    const turn = (a: number, b: number, c: number) => q.setFromAxisAngle(Z, a).multiply(qa.setFromAxisAngle(X, b)).multiply(qa.setFromAxisAngle(Z, c));
    const booted = p.boot > 0.01, bare = p.boot < 0.98;
    for (let i = 0; i < 2; i++) {
      const leg = p.legs[i]!;
      segment(i, leg.hip, leg.knee, THIGH_RADIUS);
      segment(2 + i, leg.knee, leg.ankle, SHIN_RADIUS);
      turn(leg.roll, leg.pitch, leg.edge);
      at.set(leg.ankle.x, leg.ankle.y, leg.ankle.z);
      feet.setMatrixAt(i, m.compose(at, q, size.setScalar(1)));
      // The boot closes round the foot as the skis go on, and opens away as they come off.
      boots.setMatrixAt(i, booted ? m.compose(at, q, size.setScalar(p.boot)) : ZERO);
      turn(leg.skiRoll, leg.skiPitch, leg.skiEdge);
      skis.setMatrixAt(i, p.skis ? m.compose(at.set(leg.ski.x, leg.ski.y, leg.ski.z), q, size.setScalar(1)) : ZERO);
    }
    feet.visible = bare; boots.visible = booted; skis.visible = p.skis;
    for (const mesh of [legs, feet, boots, skis]) mesh.instanceMatrix.needsUpdate = true;
    body.current.updateWorldMatrix(true, true);
    const scale = shadow.a.setFromMatrixScale(body.current.matrixWorld).x;
    const project = (index: number, width: number) => {
      const { a, b } = shadow;
      const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
      const ux = length > 0.00001 ? dx / length : 1, uz = length > 0.00001 ? dz / length : 0;
      const lobe = shadow.lobes[index]!, vertices = lobe.getAttribute("position"), uv = lobe.getAttribute("uv");
      for (let i = 0; i < vertices.count; i++) {
        const along = (uv.getX(i) - 0.5) * (length + width * scale);
        const across = (0.5 - uv.getY(i)) * width * scale;
        const x = (a.x + b.x) / 2 + along * ux - across * uz;
        const z = (a.z + b.z) / 2 + along * uz + across * ux;
        vertices.setXYZ(i, x, walkingHeight(x, z, bounds) + 0.065, z);
      }
      vertices.needsUpdate = true;
    };
    body.current.localToWorld(shadow.a.set(0, 0, -0.2));
    body.current.localToWorld(shadow.b.set(0, 0, 0.26));
    const altitude = shadow.a.y - walkingHeight(shadow.a.x, shadow.a.z, bounds);
    // No giant aerial shadow at overview height; softly disappear instead. None on the chair, which casts none either.
    shadow.material.uniforms.opacity!.value = 0.22 * p.shadow * Math.max(0, Math.min(1, (10 - altitude) / 7));
    project(0, 0.55);
    left.current.localToWorld(shadow.a.set(0, 0, 0));
    leftTip.current.localToWorld(shadow.b.set(0.36, 0, 0));
    project(1, 0.3);
    right.current.localToWorld(shadow.a.set(0, 0, 0));
    rightTip.current.localToWorld(shadow.b.set(0.36, 0, 0));
    project(2, 0.3);
  });
  return <><group ref={body}>
    <mesh geometry={parts.body} material={parts.feathers} />
    {([-1, 1] as const).map(side => <group key={side} ref={side < 0 ? left : right} position={[side * 0.19, 0.08, 0]} scale={[side, 1, 1]}>
      <mesh geometry={parts.wing} material={parts.feathers} />
      <group ref={side < 0 ? leftTip : rightTip} position={[0.43, 0, 0]}>
        <mesh geometry={parts.tip} material={parts.feathers} />
      </group>
    </group>)}
  </group>
    <primitive object={parts.legs} />
    <primitive object={parts.feet} />
    <primitive object={parts.boots} />
    <primitive object={parts.skis} />
    {createPortal(<group name="founder-bird-shadow">
      {shadow.lobes.map((lobe, i) => <mesh key={i} geometry={lobe} material={shadow.material} frustumCulled={false} raycast={() => {}} />)}
    </group>, scene)}
  </>;
}
