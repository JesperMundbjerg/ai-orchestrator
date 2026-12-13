import { useEffect, useMemo, type RefObject } from "react";
import { createPortal, useFrame, useThree } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, Color, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Quaternion, ShaderMaterial, Vector3 } from "three";
import type { OwlPose, P3 } from "./owlPose.ts";
import { legSegment, owlBody, owlFoot, owlHead, owlRig, owlWing, owlWingTip, poseRig, skiBoot, skiWithBinding, SHIN_COLOR, SHIN_RADIUS, THIGH_COLOR, THIGH_RADIUS } from "./owlShapes.ts";
import type { Rect } from "./building.ts";
import { walkingHeight } from "./wilds/land.ts";

const ZERO = new Matrix4().makeScale(0, 0, 0);
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const passThrough = () => {};

/** Three soft lobes (body, each wing) as one mesh: four corners each, rewritten in world space every frame. */
function lobes(): BufferGeometry {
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

/**
 * Ref-driven animation: no React updates, textures, skeleton, or per-frame mesh creation. The body,
 * head, wings and wing tips are posed by owlShapes.poseRig; the legs, feet, ski boots and skis are four
 * small instanced meshes, built once. Fully flying, the legs are tucked in and nothing of them is drawn;
 * boots and skis are hidden until the owl wears them. Nothing of the owl takes a click.
 */
export function Bird({ pose, bounds }: { pose: RefObject<OwlPose>; bounds: Rect }) {
  const scene = useThree(s => s.scene);
  const parts = useMemo(() => {
    const feathers = new MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true });
    const plastic = new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, flatShading: true });
    const rig = owlRig();
    const mesh = (geometry: BufferGeometry) => {
      const m = new Mesh(geometry, feathers);
      m.raycast = passThrough;
      return m;
    };
    const body = owlBody(), head = owlHead(), wing = owlWing(), tip = owlWingTip();
    rig.body.add(mesh(body));
    rig.head.add(mesh(head));
    for (let i = 0; i < 2; i++) { rig.wings[i]!.add(mesh(wing)); rig.tips[i]!.add(mesh(tip)); }
    const instanced = (geometry: ConstructorParameters<typeof InstancedMesh>[0], material: MeshStandardMaterial, count: number, name: string) => {
      const m = new InstancedMesh(geometry, material, count);
      m.name = name;
      m.frustumCulled = false;
      m.raycast = passThrough;
      for (let i = 0; i < count; i++) m.setMatrixAt(i, ZERO);
      m.visible = false;
      return m;
    };
    const legs = instanced(legSegment(), new MeshStandardMaterial({ roughness: 1, flatShading: true }), 4, "founder-bird-legs");
    // Feathered thighs, and feathered (paler) shins.
    for (let i = 0; i < 4; i++) legs.setColorAt(i, new Color(i < 2 ? THIGH_COLOR : SHIN_COLOR));
    return {
      rig, geometries: [body, head, wing, tip], feathers, plastic, legs,
      feet: instanced(owlFoot(), feathers, 2, "founder-bird-feet"),
      boots: instanced(skiBoot(), plastic, 2, "founder-bird-boots"),
      skis: instanced(skiWithBinding(), plastic, 2, "founder-bird-skis"),
      m: new Matrix4(), q: new Quaternion(), qa: new Quaternion(), at: new Vector3(), dir: new Vector3(), size: new Vector3(),
    };
  }, []);
  // The office shadow map is deliberately only 5 Hz. Do not cast into it: these
  // three soft lobes project the actual animated transforms on EVERY drawn frame.
  // No second clock, shadow camera, render target or office-wide shadow refresh.
  const shadow = useMemo(() => {
    const material = new ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { opacity: { value: 0.2 } },
      vertexShader: `varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec2 vUv; uniform float opacity;
        void main() { float r = length(vUv * 2.0 - 1.0);
          gl_FragColor = vec4(0.16, 0.12, 0.08, opacity * (1.0 - smoothstep(0.2, 1.0, r))); }`,
    });
    const mesh = new Mesh(lobes(), material);
    mesh.name = "founder-bird-shadow";
    mesh.frustumCulled = false;
    mesh.raycast = passThrough;
    return { mesh, material, a: new Vector3(), b: new Vector3() };
  }, []);
  useEffect(() => () => {
    for (const g of [...parts.geometries, parts.legs.geometry, parts.feet.geometry, parts.boots.geometry, parts.skis.geometry]) g.dispose();
    for (const m of [parts.legs, parts.feet, parts.boots, parts.skis]) m.dispose();
    for (const m of [parts.feathers, parts.plastic, parts.legs.material as MeshStandardMaterial]) m.dispose();
    shadow.mesh.geometry.dispose();
    shadow.material.dispose();
  }, [parts, shadow]);
  useFrame(() => {
    const p = pose.current, { rig } = parts;
    poseRig(rig, p);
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
    const shown = !p.tucked, booted = p.boot > 0.01, bare = shown && p.boot < 0.98;
    if (shown) for (let i = 0; i < 2; i++) {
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
    legs.visible = shown; feet.visible = bare; boots.visible = shown && booted; skis.visible = shown && p.skis;
    if (shown) for (const mesh of [legs, feet, boots, skis]) mesh.instanceMatrix.needsUpdate = true;
    rig.body.updateWorldMatrix(true, true);
    const { a, b } = shadow;
    const scale = a.setFromMatrixScale(rig.body.matrixWorld).x;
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
    rig.body.localToWorld(a.set(0, 0, -0.18));
    rig.body.localToWorld(b.set(0, 0, 0.22));
    const altitude = a.y - walkingHeight(a.x, a.z, bounds);
    // No giant aerial shadow at overview height; softly disappear instead. None on the chair, which casts none either.
    const opacity = 0.22 * p.shadow * Math.max(0, Math.min(1, (10 - altitude) / 7));
    shadow.material.uniforms.opacity!.value = opacity;
    shadow.mesh.visible = opacity > 0.002;
    if (!shadow.mesh.visible) return;
    project(0, 0.52);
    for (let i = 0; i < 2; i++) {
      rig.wings[i]!.localToWorld(a.set(0, 0, 0));
      rig.tips[i]!.localToWorld(b.set(0.36, 0, 0));
      project(1 + i, 0.3);
    }
    vertices.needsUpdate = true;
  });
  return <>
    <primitive object={parts.rig.root} />
    <primitive object={parts.legs} />
    <primitive object={parts.feet} />
    <primitive object={parts.boots} />
    <primitive object={parts.skis} />
    {createPortal(<primitive object={shadow.mesh} />, scene)}
  </>;
}
