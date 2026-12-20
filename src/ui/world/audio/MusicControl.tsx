import { useSyncExternalStore } from "react";
import { liftSettings } from "./liftSettings.ts";

/** The ride music's mute button and volume (the chairlift's tune and the beach seats' alike), for the Controls menu. */
export function MusicControl() {
  const settings = useSyncExternalStore(liftSettings.subscribe, liftSettings.get);
  return (
    <div className="world-music" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
      <button
        type="button"
        className="ghost small"
        aria-pressed={settings.muted}
        title={settings.muted ? "Turn the chairlift music on" : "Turn the chairlift music off"}
        onClick={() => liftSettings.set({ muted: !settings.muted })}
      >
        {settings.muted ? "🔇 Lift music off" : "🔊 Lift music on"}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={Math.round(settings.volume * 100)}
        disabled={settings.muted}
        aria-label="Chairlift music volume"
        onChange={(e) => liftSettings.set({ volume: Number(e.currentTarget.value) / 100 })}
      />
      <span className="muted">plays on the chairlift and the beach seats</span>
    </div>
  );
}
