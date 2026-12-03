// A definite refusal before typing, unlike a timeout or interrupted confirmation which may
// already have submitted the prompt. Only this failure is safe to queue automatically.
// Which herdr refusal it is: upstream/herdr-refusal.ts.
export class AgentStartingError extends Error {}
