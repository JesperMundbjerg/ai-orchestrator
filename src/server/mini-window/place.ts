// Where the small window stands: one remembered place per screen, always wholly in sight. Pure. Coordinates are macOS's own
// (the origin at the main screen's lower left, y upwards); a place is kept as the distance from its screen's lower left.

export interface Box { x: number; y: number; w: number; h: number }
/** A screen's part without the menu bar and the Dock. */
export interface Screen extends Box { id: string; main: boolean }
export interface Places { last: string | null; at: Record<string, { x: number; y: number }> }
export const NO_PLACES: Places = { last: null, at: {} };

const MARGIN = 24;
const KEPT = 20;
const between = (v: number, low: number, high: number) => Math.round(Math.max(low, Math.min(v, Math.max(low, high))));
const within = (s: Screen, x: number, y: number, size: { w: number; h: number }) =>
  ({ x: between(x, s.x, s.x + s.w - size.w), y: between(y, s.y, s.y + s.h - size.h) });

/** On the screen it was last put on, or the main one while that is away: where it was there, else the lower right corner. */
export function placeFor(screens: readonly Screen[], places: Places, size: { w: number; h: number }): { x: number; y: number } | null {
  const screen = screens.find((s) => s.id === places.last) ?? screens.find((s) => s.main) ?? screens[0];
  if (!screen) return null;
  const kept = places.at[screen.id];
  return kept ? within(screen, screen.x + kept.x, screen.y + kept.y, size) : within(screen, screen.x + screen.w - size.w - MARGIN, screen.y + MARGIN, size);
}

/** Put down by the founder: kept for the screen most of it is on. */
export function putDown(screens: readonly Screen[], places: Places, box: Box): Places {
  const shared = (s: Screen) => Math.max(0, Math.min(box.x + box.w, s.x + s.w) - Math.max(box.x, s.x)) * Math.max(0, Math.min(box.y + box.h, s.y + s.h) - Math.max(box.y, s.y));
  const screen = [...screens].sort((a, b) => shared(b) - shared(a))[0];
  if (!screen) return places;
  const at = within(screen, box.x, box.y, box);
  const { [screen.id]: _was, ...others } = places.at;
  return { last: screen.id, at: Object.fromEntries([...Object.entries(others).slice(-(KEPT - 1)), [screen.id, { x: at.x - screen.x, y: at.y - screen.y }]]) };
}
