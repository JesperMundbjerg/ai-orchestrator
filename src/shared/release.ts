// The Release button's view of this office's own code: GET and POST /api/release (server/release.ts).

/** The pull request's checks in one word; `none` before GitHub lists any. */
export type ReleaseChecks = "running" | "failing" | "green" | "none";

export interface ReleasePr {
  number: number;
  url: string;
  checks: ReleaseChecks;
  /** How many checks have not finished, and how many failed. */
  running: number;
  failing: number;
}

export interface ReleaseView {
  /** Commits on origin/dev that main lacks; null while that cannot be counted. */
  waiting: number | null;
  /** Why the button cannot be pressed, in a few words and in full; null when it can. */
  blocked: { label: string; detail: string } | null;
  /** The open pull request from main-pr to main, or null when none is open or it cannot be read. */
  pr: ReleasePr | null;
  /** Why the pull request and its checks cannot be read; null when they can. The button works all the same. */
  prProblem: string | null;
  /** Comments on the awaiting list whose team's repository the office cannot tell, so they hold nothing back. */
  unplaced: number;
}

export interface ReleasePressed {
  /** True when the press made the release project; false when its lead was told to release again. */
  started: boolean;
  note: string;
}
