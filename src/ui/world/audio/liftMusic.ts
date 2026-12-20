// Plays the chairlift tune while the founder's eagle rides a chair (`lift.riding`), and is silent
// and costs nothing otherwise. A short timer (not the frame loop, which the office slows or stops)
// watches the ride; while it lasts, it schedules the tune a little ahead on the AudioContext clock.
//
// - The AudioContext is made the first time a ride begins, and only once the browser says the page
//   has had a click (the click that boards the chair is one): never before, so there is nothing
//   to warn about when audio is blocked, and a blocked resume is simply tried again.
// - Boarding fades in over FADE_IN, getting off fades out over FADE_OUT and then suspends the
//   context: no node plays, nothing is scheduled, the timer only looks. The next ride resumes the
//   tune where it left off.
// - Muted, it is never made, or fades out and suspends.

import { Fade } from "./liftFade.ts";
import { gainFor, type SettingsStore } from "./liftSettings.ts";
import { makeBus, playNote, type Bus } from "./liftSynth.ts";
import { Sequencer } from "./liftTune.ts";

/** How often the ride is looked at, and how far ahead the tune is scheduled, in seconds. */
const LOOK = 0.1;
const AHEAD = 0.7;
/** A note this late (a stalled timer) is dropped rather than all played at once. */
const LATE = 0.15;

export interface Probe {
  state: AudioContextState | "none";
  level: number;
  playing: boolean;
  /** The context's own clock (frozen while suspended), and how many contexts were ever made. */
  time: number;
  made: number;
}

/** What the music asks of the page: the clock, whether the page has had a click, and a new AudioContext. */
export interface Env {
  seconds: () => number;
  activated: () => boolean;
  make: () => AudioContext | null;
}

export class LiftMusic {
  private ctx: AudioContext | null = null;
  private bus: Bus | null = null;
  private fadeGain: GainNode | null = null;
  private volume: GainNode | null = null;
  private readonly fade = new Fade();
  private readonly sequence = new Sequencer();
  /** The context's time at the tune's first beat. */
  private origin = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private resuming = false;
  private suspended = false;
  private offSettings: (() => void) | null = null;
  private made = 0;

  private readonly riding: () => boolean;
  private readonly settings: SettingsStore;
  private readonly seconds: () => number;
  private readonly activated: () => boolean;
  private readonly make: () => AudioContext | null;

  /** `riding`: whether the eagle is on a chair. The rest are the browser's, replaceable for a test. */
  constructor(riding: () => boolean, settings: SettingsStore, env: Partial<Env> = {}) {
    this.riding = riding;
    this.settings = settings;
    this.seconds = env.seconds ?? (() => performance.now() / 1000);
    this.activated = env.activated ?? (() => (typeof navigator === "undefined" ? false : navigator.userActivation?.hasBeenActive ?? true));
    this.make = env.make ?? (() => (typeof AudioContext === "undefined" ? null : new AudioContext({ latencyHint: "playback" })));
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.look(), LOOK * 1000);
    this.offSettings = this.settings.subscribe(() => this.volumeNow());
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.offSettings?.(); this.offSettings = null;
    const ctx = this.ctx;
    this.ctx = null; this.bus = null; this.fadeGain = null; this.volume = null;
    ctx?.close().catch(() => {});
  }

  /** What the page can read to see whether the music runs. */
  probe(): Probe {
    return { state: this.ctx?.state ?? "none", level: this.fade.level(this.seconds()), playing: this.fade.target === 1, time: this.ctx?.currentTime ?? 0, made: this.made };
  }

  private want(): boolean {
    return this.riding() && !this.settings.get().muted;
  }

  /** One look at the ride. */
  look(): void {
    const now = this.seconds();
    if (this.want()) {
      if (!this.ctx) {
        if (!this.activated()) return;
        this.build();
      }
      const ctx = this.ctx;
      if (!ctx) return;
      if (ctx.state !== "running") {
        // A blocked or slow resume is not an error: try again at the next look.
        if (!this.resuming) {
          this.resuming = true;
          ctx.resume().then(() => { this.resuming = false; }, () => { this.resuming = false; });
        }
        return;
      }
      this.suspended = false;
      if (this.fade.target !== 1) this.ramp(1, now);
      this.schedule(ctx);
    } else if (this.ctx) {
      if (this.fade.target !== 0) this.ramp(0, now);
      if (this.ctx.state === "running" && !this.suspended) {
        if (this.fade.silent(now)) { this.suspended = true; this.ctx.suspend().catch(() => {}); }
        else this.schedule(this.ctx);
      }
    }
  }

  private build(): void {
    let ctx: AudioContext | null = null;
    try { ctx = this.make(); } catch { ctx = null; }
    if (!ctx) return;
    this.made++;
    const fadeGain = ctx.createGain(), volume = ctx.createGain();
    fadeGain.gain.value = 0;
    volume.gain.value = gainFor(this.settings.get());
    fadeGain.connect(volume); volume.connect(ctx.destination);
    this.bus = makeBus(ctx, fadeGain);
    this.fadeGain = fadeGain; this.volume = volume; this.ctx = ctx;
    this.origin = ctx.currentTime + 0.1;
  }

  /** Head for `goal` from `now`, on the audio clock as well as the pure fade's. */
  private ramp(goal: 0 | 1, now: number): void {
    this.fade.to(goal, now);
    const ctx = this.ctx, gain = this.fadeGain?.gain;
    if (!ctx || !gain) return;
    const at = ctx.currentTime;
    gain.cancelScheduledValues(at);
    gain.setValueAtTime(this.fade.level(now), at);
    gain.linearRampToValueAtTime(goal, at + this.fade.remaining(now));
  }

  /** Mute and the slider take hold at once, smoothly. */
  private volumeNow(): void {
    const ctx = this.ctx, gain = this.volume?.gain;
    if (!ctx || !gain) return;
    gain.cancelScheduledValues(ctx.currentTime);
    gain.setTargetAtTime(gainFor(this.settings.get()), ctx.currentTime, 0.04);
  }

  private schedule(ctx: AudioContext): void {
    const bus = this.bus;
    if (!bus) return;
    const now = ctx.currentTime;
    for (const note of this.sequence.take(now + AHEAD - this.origin)) {
      const when = this.origin + note.t;
      if (when >= now - LATE) playNote(ctx, bus, note, Math.max(when, now));
    }
  }
}
