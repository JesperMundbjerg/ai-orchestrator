// The office talk contract (agent-talk DESIGN §2, §7 step 8): what a session on talk v2 is served before any
// conversation. That is the rules, once (OFFICE_RULES, the tool server's instructions), and each office tool of its seat
// as the tool server lists it: name, words, schema. The `<office …>` tag on each turn carries only facts.
//
// Its version is counted, never written: talk v2, and one minor per revision file in `talk-revisions/`. Two changes
// open at once each add a file of their own and merge without touching each other. A revision says what changed and
// where each rule it adds lives (one home: the rules, one tool's description, one parameter, the tag, or a brief).
// Adapted from infinitary's orchestrator contract version (THIRD_PARTY_NOTICES.md).

import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { OFFICE_RULES, servedTool, toolsFor } from "../shared/office-tools.ts";
import type { TalkSeat } from "../shared/types.ts";

/** One Markdown file per revision of the contract, beside this module. Never delete one: the version counts them. */
export const TALK_REVISIONS_DIR = fileURLToPath(new URL("./talk-revisions/", import.meta.url));

const isRevision = (name: string) => name.endsWith(".md") && name !== "README.md";

export function talkRevisionFiles(dir = TALK_REVISIONS_DIR): string[] {
  return readdirSync(dir).filter(isRevision).sort();
}

/** `2.<n>`: talk protocol v2 and the number of revisions since its first served text. */
export function talkContractVersion(files: readonly string[] = talkRevisionFiles()): string {
  return `2.${files.filter(isRevision).length}`;
}

/** The contract the office serves now. */
export const TALK_CONTRACT_VERSION = talkContractVersion();

/**
 * What a seat is served before its first turn, as the model reads it: the rules and its tool list. Measured in
 * characters by the contract's budget test, so a rule said twice or a description that grows shows up as a number.
 */
export function fixedText(seat: TalkSeat): string {
  return `${OFFICE_RULES}\n${servedTools(seat)}`;
}

const servedTools = (seat: TalkSeat) => JSON.stringify(toolsFor(seat.role, seat.features).map((tool) => servedTool(tool, seat.role)));
const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

/**
 * What a seat was served, stamped: the contract version, a hash of the rules and a fingerprint of its tool list. A
 * session kept from an older stamp read other rules or tools, so a revival compares stamps before it resumes one.
 */
export function talkStamp(seat: TalkSeat): { version: string; rules: string; tools: string } {
  return { version: TALK_CONTRACT_VERSION, rules: fingerprint(OFFICE_RULES), tools: fingerprint(servedTools(seat)) };
}
