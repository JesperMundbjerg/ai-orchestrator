// What stands in the office (regulars at the gym and the ping-pong table, agents walking, the ball)
// asks the pacer for motion frames as it moves. Once the office is hidden (OfficeEdge: behind the
// fog or out of view), nobody can see it move, so its asks must not keep the canvas at the motion
// rate: the founder standing still a kilometre out should get the still rate.
import type { Pacer } from "../pace.ts";

/**
 * The pacer as seen from inside the office: `moved` and `ambled` reach `pacer` only while `shown()`
 * says the office can be seen; everything else is the pacer itself (reads, and every other method,
 * on the same object, so nothing is shadowed on the gate).
 */
export function officePacer(pacer: Pacer, shown: () => boolean): Pacer {
  const moved = (now: number) => { if (shown()) pacer.moved(now); };
  const ambled = (now: number) => { if (shown()) pacer.ambled(now); };
  return new Proxy(pacer, {
    get(target, key) {
      if (key === "moved") return moved;
      if (key === "ambled") return ambled;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set: (target, key, value) => Reflect.set(target, key, value, target),
  });
}
