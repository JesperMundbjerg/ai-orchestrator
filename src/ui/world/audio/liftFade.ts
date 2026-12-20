// The fade of the chairlift music, as a pure curve of the clock: up over FADE_IN seconds when the
// founder's eagle boards a chair, down over FADE_OUT when it gets off. A change of mind half way
// carries on from where the level is, at the same rate, so boarding again while it fades out
// never jumps.

export const FADE_IN = 1.5;
export const FADE_OUT = 2;

export class Fade {
  private from = 0;
  private since = 0;
  private goal = 0;

  /** The level (0 to 1) at `now`, in seconds. */
  level(now: number): number {
    const rate = this.goal > this.from ? 1 / FADE_IN : 1 / FADE_OUT;
    const step = Math.max(0, now - this.since) * rate;
    return this.goal > this.from ? Math.min(this.goal, this.from + step) : Math.max(this.goal, this.from - step);
  }

  /** Head for `goal` (1 up, 0 down) from `now`; the same goal again changes nothing. */
  to(goal: 0 | 1, now: number): void {
    if (goal === this.goal) return;
    this.from = this.level(now);
    this.since = now;
    this.goal = goal;
  }

  get target(): 0 | 1 {
    return this.goal as 0 | 1;
  }

  /** Seconds from `now` until the level reaches the goal. */
  remaining(now: number): number {
    const gap = Math.abs(this.goal - this.level(now));
    return gap * (this.goal > this.from ? FADE_IN : FADE_OUT);
  }

  /** Down to nothing and staying there: the music can stop. */
  silent(now: number): boolean {
    return this.goal === 0 && this.level(now) === 0;
  }
}
