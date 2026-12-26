// Imported by a test that runs real programs or a real server: in this process the product's short limits (git, ps, lsof, the
// agent client; src/shared/patience.ts) are two minutes, so a busy Mac fails no test that is not about a limit. A test of a
// limit gives its own, which this leaves alone. test/helpers.ts imports it, so a test that uses the helpers has it.

import { testPatience } from "../src/shared/patience.ts";

export const PATIENT_MS = 120_000;
testPatience(PATIENT_MS);
/** How long a test waits for something it expects: a program to start, a turn to end. Reached only when it never comes. */
export const WAIT_MS = 60_000;
