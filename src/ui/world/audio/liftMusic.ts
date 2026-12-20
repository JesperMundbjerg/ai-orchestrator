// Plays the ride's tune while the founder's eagle rides (`lift.riding`): the chairlift's on a chair,
// the beach's on a bench or the stand (tunes.ts), and is silent and costs nothing otherwise. A short
// timer (not the frame loop, which the office slows or stops) watches the ride; while it lasts, it
// schedules the tune a little ahead on the AudioContext clock.
//
// - The AudioContext is made the first time a ride begins, and only once the browser says the page
//   has had a click (the click that boards the chair is one): never before, so there is nothing
//   to warn about when audio is blocked, and a blocked resume is simply tried again.
// - Each tune is a track with its own fade, mixing desk and place in its loop, made the first time
//   it is wanted. Boarding fades its tune in over FADE_IN, getting off fades it out over FADE_OUT;
//   a ride on the other tune's seat crossfades (one fades out as the other fades in). Once every
//   track is silent the context is suspended: no node plays, nothing is scheduled, the timer only
//   looks. A tune that comes back goes on where it left off.
// - Muted, it is never made, or fades out and suspends.

import { Fade } from "./liftFade.ts";
import { gainFor, type SettingsStore } from "./liftSettings.ts";
import { makeBus, playNote, type Bus } from "./liftSynth.ts";
import { Sequencer, type TuneId } from "./tune.ts";
import { TUNES } from "./tunes.ts";

/** How often the ride is looked at, and how far ahead the tune is scheduled, in seconds. */
const LOOK = 0.1;
const AHEAD = 0.7;
/** A note this late (a stalled timer) is dropped rather than all played at once. */
const LATE = 0.15;

export interface Probe {
  state: AudioContextState | "none";
  /** The loudest track's fade level, whether one is fading in, and which tune is wanted (null for none). */
  level: number;
  playing: boolean;
  tune: TuneId | null;
  /** Each made track's fade level. */
  levels: Partial<Record<TuneId, number>>;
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

/** One tune on the context: its fade, its gain into the volume, its desk, and its place in its loop. */
interface Track {
  fade: Fade;
  gain: GainNode;
  bus: Bus;
  sequence: Sequencer;
  /** The context's time at the tune's first beat (moved on by however long the track was silent). */
  origin: number;
  /** Silent and not scheduled since this context time, or null while it sounds. */
  held: number | null;
}

export class LiftMusic {
  private ctx: AudioContext | null = null;
  private volume: GainNode | null = null;
  private readonly tracks = new Map<TuneId, Track>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private resuming = false;
  private suspended = false;
  private offSettings: (() => void) | null = null;
  private made = 0;

  private readonly which: () => TuneId | null;
  private readonly settings: SettingsStore;
  private readonly seconds: () => number;
  private readonly activated: () => boolean;
  private readonly make: () => AudioContext | null;

  /** `which`: the tune for the ride the eagle is on (tunes.ts tuneFor), null for none. The rest are the browser's, replaceable for a test. */
  constructor(which: () => TuneId | null, settings: SettingsStore, env: Partial<Env> = {}) {
    this.which = which;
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
    this.ctx = null; this.volume = null; this.tracks.clear();
    ctx?.close().catch(() => {});
  }

  /** What the page can read to see whether the music runs, and which. */
  probe(): Probe {
    const now = this.seconds();
    const levels: Partial<Record<TuneId, number>> = {};
    let level = 0, playing = false;
    for (const [id, track] of this.tracks) {
      levels[id] = track.fade.level(now);
      level = Math.max(level, levels[id]!);
      playing ||= track.fade.target === 1;
    }
    return { state: this.ctx?.state ?? "none", level, playing, tune: this.want(), levels, time: this.ctx?.currentTime ?? 0, made: this.made };
  }

  private want(): TuneId | null {
    return this.settings.get().muted ? null : this.which();
  }

  /** One look at the ride. */
  look(): void {
    const now = this.seconds();
    const wanted = this.want();
    if (wanted) {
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
      if (!this.tracks.has(wanted)) this.addTrack(ctx, wanted);
      for (const [id, track] of this.tracks) this.ramp(track, id === wanted ? 1 : 0, now);
      this.play(ctx, now);
    } else if (this.ctx) {
      for (const track of this.tracks.values()) this.ramp(track, 0, now);
      if (this.ctx.state === "running" && !this.suspended) {
        if (this.play(this.ctx, now)) { this.suspended = true; this.ctx.suspend().catch(() => {}); }
      }
    }
  }

  private build(): void {
    let ctx: AudioContext | null = null;
    try { ctx = this.make(); } catch { ctx = null; }
    if (!ctx) return;
    this.made++;
    const volume = ctx.createGain();
    volume.gain.value = gainFor(this.settings.get());
    volume.connect(ctx.destination);
    this.volume = volume; this.ctx = ctx;
  }

  private addTrack(ctx: AudioContext, id: TuneId): void {
    const tune = TUNES[id];
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(this.volume!);
    this.tracks.set(id, { fade: new Fade(), gain, bus: makeBus(ctx, gain, tune), sequence: new Sequencer(tune.build(), tune.loop), origin: ctx.currentTime + 0.1, held: null });
  }

  /** Head for `goal` from `now`, on the audio clock as well as the pure fade's; the same goal again changes nothing. */
  private ramp(track: Track, goal: 0 | 1, now: number): void {
    if (track.fade.target === goal) return;
    track.fade.to(goal, now);
    const ctx = this.ctx, gain = track.gain.gain;
    if (!ctx) return;
    const at = ctx.currentTime;
    if (goal === 1 && track.held !== null) {
      // Back after a silence: carry on in the loop from where it went quiet.
      track.origin += at - track.held;
      track.held = null;
    }
    gain.cancelScheduledValues(at);
    gain.setValueAtTime(track.fade.level(now), at);
    gain.linearRampToValueAtTime(goal, at + track.fade.remaining(now));
  }

  /** Mute and the slider take hold at once, smoothly. */
  private volumeNow(): void {
    const ctx = this.ctx, gain = this.volume?.gain;
    if (!ctx || !gain) return;
    gain.cancelScheduledValues(ctx.currentTime);
    gain.setTargetAtTime(gainFor(this.settings.get()), ctx.currentTime, 0.04);
  }

  /** Schedule every track still sounding; a track that has faded to nothing stops being scheduled. True when all are silent. */
  private play(ctx: AudioContext, now: number): boolean {
    let silent = true;
    for (const track of this.tracks.values()) {
      if (track.held !== null) continue;
      if (track.fade.silent(now)) { track.held = ctx.currentTime; continue; }
      silent = false;
      const at = ctx.currentTime;
      for (const note of track.sequence.take(at + AHEAD - track.origin)) {
        const when = track.origin + note.t;
        if (when >= at - LATE) playNote(ctx, track.bus, note, Math.max(when, at));
      }
    }
    return silent;
  }
}
