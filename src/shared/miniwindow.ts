// The office's own small window (DESIGN "The small window"): what the service, the office's tabs and the window's page say
// to each other, and the address a click leads to. Every click enters the 3D office, never the inbox.

import type { Schema } from "./agent-protocol.ts";
import { boolean, list, nonempty, object, oneOf } from "./agent-protocol.ts";

export const MINI_KINDS = ["office", "item", "permission", "comment"] as const;
export type MiniKind = (typeof MINI_KINDS)[number];
/** What a click in the window opens; "office" (the counts, the empty window) has an empty id. */
export interface MiniTarget { kind: MiniKind; id: string }

export interface MiniWindowState {
  /** The office has a window of its own to show here; without it the page keeps the browser's. */
  offered: boolean;
  /** The founder's switch, kept over restarts. */
  on: boolean;
  state: "off" | "starting" | "running" | "failed";
  /** One line: why it is not running although it is on. */
  problem?: string;
}

/** An office tab's report: whether it can be seen, whether the founder is in it, and what it could open now. */
export interface MiniTab { tab: string; visible: boolean; viewing: boolean; takes: MiniKind[]; gone: boolean }
export const miniTabSchema: Schema<MiniTab> = object({ tab: nonempty, visible: boolean, viewing: boolean, takes: list(oneOf(MINI_KINDS)), gone: boolean });
/** The answer: what that tab, and no other, is to open. */
export interface MiniTabAnswer { on: boolean; open: MiniTarget | null }

/** The office's address with the target in it; the page opens it once it can, and takes it out again. */
export function miniHash({ kind, id }: MiniTarget): string {
  return `#/world${kind === "office" ? "" : `?${kind}=${encodeURIComponent(id)}`}`;
}
