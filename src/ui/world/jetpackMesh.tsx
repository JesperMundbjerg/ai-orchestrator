import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, BoxGeometry, Color, ConeGeometry, CylinderGeometry, Float32BufferAttribute, MeshBasicMaterial, MeshStandardMaterial, type BufferGeometry, type Group, type Mesh } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { FlightPose } from "./flight.ts";
import { BODY_PITCH } from "./owlPose.ts";
import { BOOST_OFF, flameLength, packScale } from "./jetpack.ts";

type V3 = [number, number, number];
/** The pack is built upright (tanks along +Y, nozzles firing down -Y, its back plate towards -Z),
 * then laid along the eagle's back, tanks forward and a little up, so they show in profile from the
 * chase camera and the exhaust fires back and down past the tail, not at the viewer. */
const TILT = -1.2;
/** Where the pack sits on the eagle's body (it faces -Z, its back up +Y): between the wings' roots. */
const MOUNT: V3 = [0, 0.17, 0.02];
const NOZZLES: V3[] = [[-0.085, -0.22, 0], [0.085, -0.22, 0]];

/** Two faceted tanks with flared nozzles on a back plate, baked into one vertex-coloured geometry. */
function packGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const add = (source: BufferGeometry, hex: string, at: V3) => {
    const part = source.index ? source.toNonIndexed() : source;
    if (part !== source) source.dispose();
    part.deleteAttribute("uv");
    part.translate(...at);
    const color = new Color(hex), colors = new Float32Array(part.getAttribute("position").count * 3);
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i);
    part.setAttribute("color", new Float32BufferAttribute(colors, 3));
    parts.push(part);
  };
  add(new BoxGeometry(0.2, 0.3, 0.035), "#4b4440", [0, -0.01, -0.06]);
  for (const side of [-1, 1]) {
    const x = side * 0.085;
    add(new CylinderGeometry(0.06, 0.06, 0.3, 7), "#c4472f", [x, 0, 0]);
    add(new ConeGeometry(0.06, 0.07, 7), "#dc6a45", [x, 0.185, 0]);
    add(new CylinderGeometry(0.064, 0.064, 0.03, 7), "#e9d5a1", [x, 0.08, 0]);
    add(new CylinderGeometry(0.034, 0.05, 0.07, 7), "#5d656c", [x, -0.185, 0]);
  }
  const geometry = mergeGeometries(parts)!;
  parts.forEach(part => part.dispose());
  return geometry;
}

/**
 * The jetpack on the bird's back, built once and hidden (no draw calls) while the boost is off.
 * It follows the bird's body bob and lean, unfolds with the boost, and its two flames flicker.
 */
export function Jetpack({ pose, level, clock }: { pose: RefObject<FlightPose>; level: RefObject<number>; clock: RefObject<{ time: number }> }) {
  const parts = useMemo(() => {
    const pack = packGeometry();
    // Cones with their base on the nozzle and the tip down -Y: scaling Y stretches the flame out.
    const outer = new ConeGeometry(0.056, 1, 6, 1, true).rotateX(Math.PI).translate(0, -0.5, 0);
    const inner = new ConeGeometry(0.03, 1, 6, 1, true).rotateX(Math.PI).translate(0, -0.5, 0);
    const flame = { transparent: true, depthWrite: false, blending: AdditiveBlending, toneMapped: false, fog: false } as const;
    return {
      pack, outer, inner,
      packMaterial: new MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.15, flatShading: true }),
      outerMaterial: new MeshBasicMaterial({ ...flame, color: "#ff6a1a", opacity: 0.75 }),
      innerMaterial: new MeshBasicMaterial({ ...flame, color: "#ffe9a8", opacity: 0.95 }),
    };
  }, []);
  useEffect(() => () => Object.values(parts).forEach(part => part.dispose()), [parts]);
  const root = useRef<Group>(null), pack = useRef<Group>(null);
  const flames = useRef<(Mesh | null)[]>([]);

  useFrame(() => {
    const g = root.current, p = pack.current;
    if (!g || !p) return;
    const l = level.current;
    g.visible = l > BOOST_OFF;
    if (!g.visible) return;
    // Same transform as the bird's body, which rides on its bob and pitches with its lean.
    g.position.y = pose.current.bob;
    g.rotation.x = BODY_PITCH + pose.current.lean;
    const s = packScale(l);
    p.scale.setScalar(Math.max(0.001, s));
    // Unfolds up off the back rather than popping in place.
    p.rotation.x = (1 - s) * -0.9;
    for (let i = 0; i < flames.current.length; i++) {
      const f = flames.current[i];
      if (!f) continue;
      const length = flameLength(l, clock.current.time, i >> 1);
      f.visible = length > 0.02;
      const inner = i % 2 === 1;
      f.scale.set(inner ? 1 : 0.9 + 0.2 * length, (inner ? 0.34 : 0.56) * length, inner ? 1 : 0.9 + 0.2 * length);
    }
  });

  return <group ref={root} name="founder-jetpack" visible={false}>
    <group position={MOUNT} rotation={[TILT, 0, 0]}>
      <group ref={pack}>
        <mesh geometry={parts.pack} material={parts.packMaterial} raycast={() => {}} />
        {NOZZLES.map((at, n) => <group key={n} position={at}>
          {[parts.outer, parts.inner].map((geometry, k) => <mesh key={k} ref={m => void (flames.current[n * 2 + k] = m)} geometry={geometry}
            material={k ? parts.innerMaterial : parts.outerMaterial} renderOrder={k ? 3 : 2} frustumCulled={false} raycast={() => {}} />)}
        </group>)}
      </group>
    </group>
  </group>;
}
