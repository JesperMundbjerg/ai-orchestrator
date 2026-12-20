import { useEffect } from "react";
import { lift } from "../regions/mountain/liftRide.ts";
import { LiftMusic } from "./liftMusic.ts";
import { liftSettings } from "./liftSettings.ts";
import { tuneFor } from "./tunes.ts";

/**
 * Plays the ride's tune while the founder's eagle rides (liftMusic.ts): the chairlift's on a chair,
 * the beach's on a bench or the stand (tunes.ts). Draws nothing.
 * With `?wildsMeasure=1`, `window.__liftMusic()` says whether the AudioContext runs.
 */
export function LiftMusicPlayer() {
  useEffect(() => {
    const music = new LiftMusic(() => tuneFor(lift.riding), liftSettings);
    music.start();
    const measure = new URLSearchParams(location.search).has("wildsMeasure");
    if (measure) (window as unknown as { __liftMusic?: () => unknown }).__liftMusic = () => music.probe();
    return () => {
      music.stop();
      if (measure) delete (window as unknown as { __liftMusic?: unknown }).__liftMusic;
    };
  }, []);
  return null;
}
