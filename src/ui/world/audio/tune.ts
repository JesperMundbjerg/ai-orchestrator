// What every tune the office plays has in common, as data: its notes, its voices, its loop, and
// the sequencer that hands the notes out a window at a time and wraps round at the loop's end.
// Pure: no Web Audio, no clock. The chairlift's tune is liftTune.ts, the beach's beachTune.ts;
// tunes.ts picks one by the ride.

/** The lift's voices, then the beach's. */
export type Voice =
  | "kick" | "shaker" | "click" | "jingle" | "bass" | "keys" | "pad" | "pluck" | "bell"
  | "punch" | "clap" | "hat" | "sub" | "stab" | "marimba" | "steel";

/** One note: when (seconds from the loop's start), what plays it, its MIDI pitch (0 for the drums), how long, and how hard (0 to 1). */
export interface Note {
  t: number;
  voice: Voice;
  midi: number;
  dur: number;
  vel: number;
}

export type TuneId = "lift" | "beach";

/** A tune: its tempo, its loop's length in seconds, and every note of one loop in time order. */
export interface Tune {
  id: TuneId;
  bpm: number;
  /** Seconds in a beat (the echo on the lead is timed by it). */
  beat: number;
  loop: number;
  /** How loud its desk mixes the voices before the compressor: the tunes match in loudness. */
  mix: number;
  build: () => Note[];
}

/** A small seeded generator: a loop's few chance details (a soft ghost note, a nudge in time) are the same every time. */
export function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hands a loop's notes out a window of time at a time, wrapping at its end. Deterministic: how the windows are cut changes nothing. */
export class Sequencer {
  private readonly notes: readonly Note[];
  private readonly length: number;
  /** The loop (0 first) and note within it that are next. */
  private loop = 0;
  private next = 0;

  constructor(notes: readonly Note[], loop: number) {
    this.notes = notes;
    this.length = loop;
  }

  /** Where the next note starts, in seconds from the tune's first beat, counting every pass of the loop. */
  get cursor(): number {
    return this.loop * this.length + this.notes[this.next]!.t;
  }

  /** The notes that start before `until` (seconds from the tune's first beat, counting passes), not yet handed out; each carries its own start time on that long clock. */
  take(until: number): Note[] {
    const out: Note[] = [];
    for (;;) {
      const note = this.notes[this.next]!;
      const t = this.loop * this.length + note.t;
      if (t >= until) return out;
      out.push({ ...note, t });
      if (++this.next === this.notes.length) { this.next = 0; this.loop++; }
    }
  }
}
