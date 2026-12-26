// How long the office waits for a program or a call that usually answers at once. The limits stay where they are used, each
// read through `limit`. On a Mac busy with other work the tests hit them without being about them, so a test process may ask
// for more patience, for itself only: nothing outside test/ calls `testPatience` (test/patience.test.ts), and there is no
// setting, flag or environment variable for it, so no office and no command a person runs can have it.

let least = 0;

/** The limit in ms: as given, except in a test process that asked for more patience. */
export const limit = (ms: number): number => Math.max(ms, least);

/** Tests only (test/patient.ts): no limit read through `limit` is shorter than this in this process. Returns what it was. */
export function testPatience(ms: number): number {
  const was = least;
  least = ms;
  return was;
}
