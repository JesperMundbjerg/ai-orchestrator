import { useEffect, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type { Object3D } from "three";
import { layerAt, turnOf } from "./frame.ts";
import { here, tell } from "./here.ts";

/** At most this often, in ms. */
const EVERY = 100;

/** Inside the office's canvas: tells the map where the animal is (Player.tsx's "founder-bird"), on frames drawn anyway. */
export function Here() {
  const animal = useRef<Object3D | null>(null), last = useRef(-Infinity);
  useEffect(() => () => { animal.current = null; }, []);
  useFrame(({ scene }) => {
    const now = performance.now();
    if (now - last.current < EVERY) return;
    last.current = now;
    const a = (animal.current ??= scene.getObjectByName("founder-bird") ?? null);
    if (!a) return;
    const { x, y, z } = a.position, turn = turnOf(a.quaternion);
    if (Math.abs(x - here.x) + Math.abs(y - here.y) + Math.abs(z - here.z) < 0.05 && Math.abs(turn - here.turn) < 0.01) return;
    here.x = x; here.y = y; here.z = z; here.turn = turn; here.layer = layerAt(y, here.layer);
    tell();
  });
  return null;
}
