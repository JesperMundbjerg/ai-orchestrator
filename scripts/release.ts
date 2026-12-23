// `npm run release`: what dev has that main does not, and the PR that brings it there. lib/release/command.ts has what can
// be typed. Works from any checkout of the repository and changes none.

import { release } from "./lib/release/command.ts";

process.exitCode = await release(process.cwd(), process.argv.slice(2));
