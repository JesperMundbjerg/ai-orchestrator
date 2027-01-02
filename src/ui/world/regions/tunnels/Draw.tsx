// The tunnels: their walls (deep/Draw.tsx) and the dressing (dressing.ts), built a slice at a time once
// the region is mounted (regions/draw.ts, by the way to swim there), compiled aside, drawn only under
// water, and let go whole on unmount.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { WATER } from "../../wilds/land.ts";
import { plain } from "../deep/Draw.tsx";
import { uniforms, warmLook } from "../deep/look/uniforms.ts";
import { building, type Dressing } from "./dressing.ts";
import { loadKit, type Kit } from "./kit.ts";
import { planning } from "./plan.ts";

const Walls = plain("tunnels");
/** At most this long at a time, milliseconds, and then the frames go on. */
const SLICE = 3;
const shown: { now: Dressing | null } = { now: null };

/** Runs a generator to its end, `SLICE` at a time; null once `gone`. */
async function sliced<T>(steps: Generator<void, T, void>, gone: () => boolean): Promise<T | null> {
  for (let from = performance.now(); ;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (performance.now() - from < SLICE) continue;
    await new Promise((go) => setTimeout(go, 4));
    if (gone()) return null;
    from = performance.now();
  }
}

export function Draw() {
  const { scene, camera, gl, invalidate } = useThree();
  const made = useRef<{ dressing: Dressing; ready: boolean } | null>(null);
  useEffect(() => {
    let gone = false as boolean, kit: Kit | null = null;
    void (async () => {
      const loaded = await loadKit();
      if (gone) return loaded.dispose();
      kit = loaded;
      const plan = await sliced(planning(), () => gone);
      const dressing = plan && await sliced(building(kit, plan), () => gone);
      if (!dressing) return;
      if (gone) return dressing.dispose();
      const own: NonNullable<typeof made.current> = { dressing, ready: false };
      made.current = own;
      shown.now = dressing;
      dressing.group.name = "Deep — dressing";
      dressing.group.visible = false;
      scene.add(dressing.group);
      await warmLook(gl);
      await gl.compileAsync(dressing.group, camera, scene).catch(() => {});
      own.ready = true;
      invalidate();
    })().catch((e: unknown) => console.warn("The tunnels' dressing did not load", e));
    return () => {
      gone = true;
      made.current?.dressing.dispose();
      made.current = null; shown.now = null;
      kit?.dispose();
    };
  }, [scene, camera, gl, invalidate]);
  useFrame(() => {
    const d = made.current, under = camera.position.y < WATER;
    if (!d) return;
    d.dressing.group.visible = d.ready && under;
    if (d.dressing.group.visible) d.dressing.update(camera.position, uniforms.uDeepTime.value);
  });
  return <Walls />;
}

/** For the headless check: `__wilds.tunnels()`. */
export const measure = () => ({ tunnels: () => (shown.now ? { loaded: true, visible: shown.now.group.visible, ...shown.now.measure() } : { loaded: false }) });
