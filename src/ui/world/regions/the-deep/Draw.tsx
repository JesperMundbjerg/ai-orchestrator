// The deep in the office: mounted as the swimmer nears it along the tunnels (regions/draw.ts), built
// aside, shown only under water and only from where it can be seen, let go on unmount.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import type { Rect } from "../../building.ts";
import { usePace } from "../../Pace.tsx";
import { WATER } from "../../wilds/land.ts";
import { sight } from "../deep/Draw.tsx";
import { openings } from "../deep/look/daylight.ts";
import { CLEAR, water, type Water } from "../deep/look/uniforms.ts";
import { eye, toRegion } from "../deep/route.ts";
import { WORLD } from "../index.ts";
import { buildAbyss, type Abyss } from "./abyss.ts";
import { daylight, WATER_HERE } from "./plan.ts";

/** Further than this along a tunnel nothing of the hall can be seen round its bends, metres. */
const SEEN = 55;
/** Seconds for the water to take the hall's colour, and to give it back. */
const WATER_S = 1.8;
const ease = (to: Readonly<Water>, k: number) => {
  for (const key of ["lit", "dark", "takes"] as const) for (let i = 0; i < 3; i++) water[key][i]! += (to[key][i]! - water[key][i]!) * k;
  water.milky += (to.milky - water.milky) * k;
};

export function Draw(_: { office: Rect }) {
  const { scene, camera, gl, invalidate } = useThree(), pace = usePace();
  const built = useRef<{ abyss: Abyss; ready: boolean } | null>(null), mine = useRef(false);
  useEffect(() => {
    const abyss = buildAbyss(gl, scene, camera, invalidate), b: NonNullable<typeof built.current> = { abyss, ready: false }, light = daylight();
    built.current = b;
    abyss.group.name = WORLD.byId("the-deep")!.scene!.root;
    abyss.group.visible = false;
    scene.add(abyss.group);
    openings.set([...openings.list, ...light]);
    abyss.ready.then(() => { b.ready = true; invalidate(); }, (e: unknown) => console.error("the deep did not load", e));
    return () => {
      built.current = null;
      openings.set(openings.list.filter((o) => !light.includes(o)));
      abyss.dispose();
      if (mine.current) ease(CLEAR, 1);
      mine.current = false;
    };
  }, [scene, camera, gl, invalidate]);
  useFrame((_, dt) => {
    const b = built.current;
    if (!b) return;
    const here = eye.at.space === "the-deep", k = 1 - Math.exp((-3 * Math.min(dt, 0.1)) / WATER_S);
    if (here) { mine.current = true; ease(WATER_HERE, k); }
    // Another world's water is its own to ease.
    else if (mine.current && (eye.at.space === null || eye.at.space === "tunnels")) ease(CLEAR, k);
    else mine.current = false;
    const seen = camera.position.y < WATER && toRegion(eye.at, "the-deep") < SEEN;
    b.abyss.group.visible = b.ready && seen;
    b.abyss.step(camera.position, b.ready && seen ? dt : 0, sight.metres);
    if (b.abyss.group.visible) pace?.moved(performance.now());
  });
  return null;
}
