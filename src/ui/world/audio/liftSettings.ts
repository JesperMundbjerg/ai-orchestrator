// The founder's choice for the office's sound: muted or not, and how loud, remembered per browser
// in localStorage (which can be missing or blocked, so every touch is guarded). The default is on
// at a modest volume.

export interface Settings {
  muted: boolean;
  /** 0 to 1 on the slider; `gainFor` turns it into a level. */
  volume: number;
}

export const DEFAULTS: Settings = { muted: false, volume: 0.6 };
export const KEY = "review-inbox.lift-music";

/** The slider's position as the master gain: squared, so the low half of the slider is still gentle. The tune renders at about -22 dBFS RMS with peaks under 0.8, so the slider's top is that, and the default is about -29 dBFS: background level. */
export const gainFor = (settings: Settings): number => (settings.muted ? 0 : settings.volume * settings.volume);

/** What is kept in `storage`, or the defaults when nothing usable is. */
export function readSettings(storage: Pick<Storage, "getItem"> | null): Settings {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const found = JSON.parse(raw) as Partial<Settings>;
    const volume = typeof found.volume === "number" && Number.isFinite(found.volume) ? Math.min(1, Math.max(0, found.volume)) : DEFAULTS.volume;
    return { muted: found.muted === true, volume };
  } catch {
    return { ...DEFAULTS };
  }
}

export interface SettingsStore {
  get(): Settings;
  set(change: Partial<Settings>): void;
  subscribe(watch: () => void): () => void;
}

/** The settings as one store: read once, written on every change, watchers told. `get` returns the same object until something changes. */
export function createSettings(storage: Pick<Storage, "getItem" | "setItem"> | null): SettingsStore {
  let now = readSettings(storage);
  const watchers = new Set<() => void>();
  return {
    get: () => now,
    set(change) {
      const next = { muted: change.muted ?? now.muted, volume: Math.min(1, Math.max(0, change.volume ?? now.volume)) };
      if (next.muted === now.muted && next.volume === now.volume) return;
      now = next;
      try { storage?.setItem(KEY, JSON.stringify(now)); } catch { /* Storage can be full or blocked. */ }
      for (const watch of watchers) watch();
    },
    subscribe: (watch) => (watchers.add(watch), () => void watchers.delete(watch)),
  };
}

const browserStorage = (): Storage | null => { try { return localStorage; } catch { return null; } };
/** The office's own: shared by the music and the Controls menu. */
export const liftSettings: SettingsStore = createSettings(browserStorage());
