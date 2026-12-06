// What the office shows from a page comment's `meta` (sent by FysikLab's scene editor and any
// page that fills the same keys). Pure and forgiving: a field of the wrong type is skipped, and
// anything that is not an object shows nothing, so odd meta never breaks the comment view.

export const CANVAS_SNAPSHOT_CAPTION = "canvas snapshot";
const OWNERS_MAX = 20;
const LINE_MAX = 200;

export interface CommentMetaView {
  /** "chapter.step.beat · 12.4 s": the position, the time into the beat, or both. */
  where?: string;
  viewport?: string;
  /** Record keys or `file:line`, kept as plain text. */
  owners: string[];
  /** The picked record's fields, pretty-printed JSON. */
  values?: string;
  /** The upload id of the canvas snapshot, if meta names one. */
  canvasShot?: string;
}

const line = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s ? s.slice(0, LINE_MAX) : undefined;
};

/** Seconds as one decimal at most: 12.4 → "12.4 s", 3 → "3 s". */
export function formatSeconds(n: number): string {
  return `${Number(n.toFixed(1))} s`;
}

/** The fields the office shows, or null when meta has none of them (or is not an object). */
export function commentMetaView(meta: unknown): CommentMetaView | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const m = meta as Record<string, unknown>;
  const at = line(m.at);
  const seconds = typeof m.beatSeconds === "number" && Number.isFinite(m.beatSeconds) && m.beatSeconds >= 0 ? formatSeconds(m.beatSeconds) : undefined;
  const where = [at, seconds].filter(Boolean).join(" · ") || undefined;
  const viewport = line(m.viewport);
  const owners = Array.isArray(m.owners) ? m.owners.map(line).filter((o): o is string => !!o).slice(0, OWNERS_MAX) : [];
  const values = m.values && typeof m.values === "object" && !Array.isArray(m.values) && Object.keys(m.values).length ? JSON.stringify(m.values, null, 2) : undefined;
  const canvasShot = line(m.canvasShot);
  if (!where && !viewport && !owners.length && !values && !canvasShot) return null;
  return { ...(where ? { where } : {}), ...(viewport ? { viewport } : {}), owners, ...(values ? { values } : {}), ...(canvasShot ? { canvasShot } : {}) };
}

/** Captions for the comment's attached images, by upload id: only the one meta names as the canvas snapshot, and only if it is attached. */
export function imageCaptions(images: readonly string[], meta: unknown): Record<string, string> {
  const shot = commentMetaView(meta)?.canvasShot;
  return shot && images.includes(shot) ? { [shot]: CANVAS_SNAPSHOT_CAPTION } : {};
}
