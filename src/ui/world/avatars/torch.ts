// The founder's dive torch: when it burns. It comes on by itself as it gets dark round the animal's
// head and goes off in the light; F turns it the other way. Pure: no three.js, no clock. torchMesh.ts
// draws the torch and says where its light is; what the light does is the shared look's
// (regions/deep/look/).

/** As dark as this (0 to 1, `deep.darkness`) it comes on; as light as this it goes off. Between them it stays as it is, so it never flickers at the edge. */
export const ON_AT = 0.62, OFF_AT = 0.36;
/** Seconds for the lamp to come up, and to die down. */
export const UP_S = 0.45, DOWN_S = 0.8;
/** The darkness is felt over about this long (seconds), so a passing shadow changes nothing. */
export const FEEL_S = 0.7;

export interface Torch {
  /** The darkness as felt, 0 to 1. */
  dark: number;
  /** What it would do by itself. */
  auto: boolean;
  /** What F said, until the dark or the light agrees with it again; null: by itself. */
  forced: boolean | null;
  /** How bright it burns, 0 to 1. */
  power: number;
  /** Presses of F seen. */
  presses: number;
}
export const torch = (presses = 0): Torch => ({ dark: 0, auto: false, forced: null, power: 0, presses });

/** Whether it is switched on. */
export const lit = (t: Torch) => t.forced ?? t.auto;

/**
 * One frame: `darkness` at the head now, `presses` of F so far, `worn` whether the torch is on the
 * animal. Off the animal it is out, and F's word is forgotten. The same at any frame rate.
 */
export function stepTorch(t: Torch, darkness: number, presses: number, worn: boolean, seconds: number): Torch {
  const dt = Math.max(0, Math.min(0.25, seconds)), pressed = (presses - t.presses) % 2 !== 0;
  t.presses = presses;
  t.dark += (Math.max(0, Math.min(1, darkness)) - t.dark) * (1 - Math.exp(-dt / FEEL_S));
  if (t.dark > ON_AT) t.auto = true;
  else if (t.dark < OFF_AT) t.auto = false;
  if (!worn) t.forced = null;
  else if (pressed) t.forced = !lit(t);
  // The water agrees with F's word: from here it minds itself again.
  if (t.forced === t.auto) t.forced = null;
  t.power = worn && lit(t) ? Math.min(1, t.power + dt / UP_S) : Math.max(0, t.power - dt / DOWN_S);
  return t;
}

/** The lamp's light at a power: it warms up quickly, then settles. */
export const glowOf = (power: number) => power * power * (3 - 2 * power);

/** What the torch adds to the drawing: the barrel, its window, and the glare when it shines at the eye. The beam is in the water's own shading. */
export const TORCH_BUDGET = { calls: 3, triangles: 4_000 + 2, glbBytes: 260 * 1024 } as const;
