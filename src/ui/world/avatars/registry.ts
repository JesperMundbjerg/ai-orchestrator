// The founder's avatar animals: a small typed registry, the choice remembered per browser, and the
// follow camera each animal wants. Pure apart from `avatarChoice`, the one shared store (localStorage
// behind a try/catch: blocked storage falls back to the eagle and still switches for the session).
// Player.tsx draws the chosen animal; AvatarMenu.tsx picks it. Adding an animal: an entry here, its
// model (scripts/blender/), and its drawer in Player's `DRAWERS`.
import { birdFraming } from "../flight.ts";

export type AvatarId = "eagle" | "butterfly";

export interface AvatarSpec {
  readonly id: AvatarId;
  /** As the picker shows it, and as the Controls help names it ("the way the eagle points"). */
  readonly label: string;
  readonly noun: string;
  /** On the dropdown's button, the current animal: "Avatar: Eagle ▾". */
  readonly short: string;
  /** One line under the label in the picker. */
  readonly blurb: string;
  /** Its model, from src/ui/world/ (made by scripts/blender/; loaded only once the animal is chosen). */
  readonly model: string;
  /**
   * The follow camera, as shares of the eagle's (flight.birdFraming): how far behind the animal the
   * view stands, and how far below the sightline the animal is drawn. Its drawn size is the eagle's
   * scale, so the chair, the skis and the jetpack keep their sizes; a smaller animal brings the camera in.
   */
  readonly camera: { readonly distance: number; readonly drop: number };
  /** The jetpack's size on its back and where it is strapped (its own units, from its middle). */
  readonly jetpack: { readonly scale: number; readonly at: readonly [number, number, number] };
  /**
   * How it flies, sits and skis, said plainly for the docs and the picker's title: every animal goes
   * everywhere the eagle goes (flying, the lift, the skis, the beach bench).
   */
  readonly moves: string;
}

export const AVATARS: readonly AvatarSpec[] = [
  {
    id: "eagle", label: "Bald eagle", noun: "eagle", short: "Eagle", blurb: "Broad wings, glides when still",
    model: "models/eagle.glb",
    camera: { distance: 1, drop: 1 },
    jetpack: { scale: 1, at: [0, 0, 0] },
    moves: "Flies on slow, deep beats and glides when still; sits on the chair; skis in boots.",
  },
  {
    id: "butterfly", label: "Peacock butterfly", noun: "butterfly", short: "Butterfly", blurb: "Red, blue and yellow eyespots, flutters",
    model: "models/butterfly.glb",
    camera: { distance: 0.78, drop: 0.85 },
    jetpack: { scale: 0.5, at: [0, 0.035, 0.02] },
    moves: "Flutters in bursts with glides, hops low over the ground, basks with slow wing beats when still; perches on the chair; rides the same skis standing on them.",
  },
];

export const DEFAULT_AVATAR: AvatarId = "eagle";

/** The animal with this id, or the eagle for anything else (an old or unknown stored value). */
export function avatarById(id: unknown): AvatarSpec {
  return AVATARS.find((a) => a.id === id) ?? AVATARS[0]!;
}

export interface Framing { distance: number; drop: number; scale: number }
/** The follow camera for this animal at this field of view, into `out`: the eagle's, scaled by its spec. */
export function avatarFraming(spec: AvatarSpec, fov: number, out: Framing = { distance: 0, drop: 0, scale: 0 }): Framing {
  const f = birdFraming(fov);
  out.distance = f.distance * spec.camera.distance;
  out.drop = f.drop * spec.camera.drop;
  out.scale = f.scale;
  return out;
}

/**
 * How the founder's animal moves this frame, as Player works it out for whichever animal is drawn
 * (the eagle reads its own pose; others pose themselves from this and the eagle's pose).
 */
export interface AvatarMotion {
  /** The clock (seconds), and this frame's step. */
  seconds: number;
  step: number;
  /** Moving (0 to 1, eased), and settled still (0 to 1: flight.glideWeight). */
  moving: number;
  still: number;
  /** Flying low over the ground (following it) rather than holding a height in the air. */
  grounded: boolean;
  /** Shift held: flying faster. */
  fast: boolean;
  /** The roll into a turn (flyControls.bank: positive rolls its right side down). */
  bank: number;
  /** On a chair (or bench) and on skis, eased 0 to 1 (owlPose's weights); how far the skis are on (0 to 1). */
  sit: number;
  ski: number;
  worn: number;
  /** Seated on the chairlift (1) rather than a beach bench (0). */
  rail: number;
  /** On skis (owlPose.Lie): the lean into the turn, pushing on (0 to 1) and where in the stride, standing still on purpose, the skid. */
  skiRoll: number;
  push: number;
  stride: number;
  standStill: number;
  skid: number;
  /** Dived below the beach sea's surface (regions/beach/dive.ts): the dive gear goes on (avatars/diveGear.ts). */
  under: boolean;
}
export const avatarMotion = (): AvatarMotion => ({ seconds: 0, step: 0, moving: 0, still: 0, grounded: true, fast: false, bank: 0, sit: 0, ski: 0, worn: 0, rail: 0, skiRoll: 0, push: 0, stride: 0, standStill: 0, skid: 0, under: false });

/** Where the choice is kept, per browser. */
export const AVATAR_KEY = "review-inbox.avatar";

type Readable = { getItem(key: string): string | null };
type Writable = { setItem(key: string, value: string): void };

/** The stored choice, or the eagle when there is none, it is unknown, or storage is blocked or missing. */
export function readAvatar(storage: Readable | null | undefined): AvatarId {
  try {
    return avatarById(storage?.getItem(AVATAR_KEY)).id;
  } catch {
    return DEFAULT_AVATAR;
  }
}

/** Remembers the choice; false if storage is blocked or missing (the choice still holds for this page). */
export function writeAvatar(storage: Writable | null | undefined, id: AvatarId): boolean {
  try {
    if (!storage) return false;
    storage.setItem(AVATAR_KEY, avatarById(id).id);
    return true;
  } catch {
    return false;
  }
}

/** The page's storage, or null where even touching `localStorage` throws (a sandboxed frame). */
function pageStorage(): (Readable & Writable) | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A tiny store of the chosen animal: read once from storage, changed by the picker, watched by Player. */
export function choiceStore(storage: () => (Readable & Writable) | null = pageStorage) {
  let current: AvatarId | null = null;
  const listeners = new Set<() => void>();
  return {
    get(): AvatarId {
      return (current ??= readAvatar(storage()));
    },
    set(id: AvatarId): void {
      const next = avatarById(id).id;
      writeAvatar(storage(), next);
      if (next === current) return;
      current = next;
      for (const l of listeners) l();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const avatarChoice = choiceStore();
