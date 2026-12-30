// What a click in the small window opens, and the address it has: always in the 3D office, never the inbox (DESIGN "The small window").

export type MiniKind = "office" | "item" | "permission" | "comment";
/** "office" (the counts, the empty window) has an empty id. */
export interface MiniTarget { kind: MiniKind; id: string }

/** The office's address with the target in it; the page opens it once it can, and takes it out again. */
export function miniHash({ kind, id }: MiniTarget): string {
  return `#/world${kind === "office" ? "" : `?${kind}=${encodeURIComponent(id)}`}`;
}
