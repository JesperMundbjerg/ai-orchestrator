// A definite refusal before typing, unlike a timeout or interrupted confirmation which may
// already have submitted the prompt. Only this failure is safe to queue automatically.
// Which herdr refusal it is: upstream/herdr-refusal.ts.
export class AgentStartingError extends Error {}

/** Written into a session the office runs, and not confirmed in time: it may be read yet, so it is followed (`taken`), not failed. */
export class UnconfirmedError extends Error {}

/**
 * How long after its start the office may tell a caller it is still picking up its sessions. After that a session it has not
 * joined, or a herdr that never answers, gets the answer any unknown caller gets: nobody is asked to try again for ever.
 */
export const PICKING_UP_MS = 30_000;
