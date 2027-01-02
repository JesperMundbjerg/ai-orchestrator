// What swimming, the torch and the look tell each other under water: one small shared object, pure
// (no three.js, no React), so the office's own code can read it without loading the look.
// Swimming (Player.tsx) writes `inside`, `eye`, and calls `torch.press()` on F; the avatar's torch
// (avatars/torch.ts) works out `darkness` at the animal's head and writes where its light is; the
// look (look.ts) reads all of it once a frame.

export interface P3 { x: number; y: number; z: number }

export const deep = {
  /** How far the world is drawn under the shared look: 0 above water, 1 under it. Eased by whoever lets the swimmer in. */
  inside: 0,
  /** The camera, world metres. */
  eye: { x: 0, y: 0, z: 0 } as P3,
  /** How dark it is at the animal's head: 0 full daylight, 1 pitch dark. */
  darkness: 0,
  torch: {
    /** The lens, world metres, and the unit vector it points along. */
    at: { x: 0, y: 0, z: 0 } as P3,
    to: { x: 0, y: 0, z: -1 } as P3,
    /** How bright it burns now: 0 off, 1 full (eased). */
    power: 0,
    /** Counts presses of F; the torch acts on a change. */
    presses: 0,
    /** Key F: turns the torch on if it is off, off if it is on. */
    press(): void { deep.torch.presses++; },
  },
};
