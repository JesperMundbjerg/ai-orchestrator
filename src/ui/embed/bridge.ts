// The thread view's own messages with the page that frames it (/embed/thread), beside the shared embed contract: 📷 (the
// view asks the page for a screenshot of itself, the page answers with one image), and hide (the page closed the view's
// panel: the view stops following its comment and says nothing until it is shown again). It rides the same postMessage contract as the rest of the embed
// (shared/pagecomments.ts): the view takes these only from its parent, only from an allowed page origin, and only from
// the host it already has; it posts only to that host. Pure, so it is tested without a browser.
//
//   view → page  office-comment:screenshot-request {requestId}
//   page → view  office-comment:capture {available}            whether the page takes screenshots on request (the
//                                                               loader's officeComment.onScreenshot(capture))
//   page → view  office-comment:screenshot {requestId, image}   a PNG/JPEG/GIF/WebP data: URL, or
//                office-comment:screenshot {requestId, error}   why there is none (the founder sees it), or
//                office-comment:screenshot {requestId, cancelled: true}   the founder cancelled the page's shot
//   page → view  office-comment:hide {}                         the panel was closed (the loader's ✕ or closeThread)

import { EMBED_VERSION, pageOriginAllowed } from "../../shared/pagecomments.ts";
import { IMAGE_DATA_URL, MAX_IMAGE_BYTES } from "./images.ts";

export interface ShotRequestMessage { type: "office-comment:screenshot-request"; version: 1; requestId: string }
export interface CaptureMessage { type: "office-comment:capture"; version: 1; available: boolean }
export interface HideMessage { type: "office-comment:hide"; version: 1 }
export interface ShotMessage { type: "office-comment:screenshot"; version: 1; requestId: string; image?: string; error?: string; cancelled?: true }

export type AcceptedBridgeMessage =
  | { type: "hide" }
  | { type: "capture"; available: boolean }
  | { type: "screenshot"; requestId: string; image: string }
  | { type: "screenshot"; requestId: string; error: string }
  | { type: "screenshot"; requestId: string; cancelled: true };

/** The longest data: URL a screenshot may be: the upload limit, base64-encoded, with room for its header. */
export const SHOT_URL_MAX = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 100;
const REQUEST_ID = /^[\w-]{1,100}$/;

export function shotRequest(requestId: string): ShotRequestMessage {
  return { type: "office-comment:screenshot-request", version: EMBED_VERSION, requestId };
}

/** A page's 📷 or hide message the view takes: from an allowed origin and well formed; null otherwise. */
export function acceptBridgeMessage(origin: string, data: unknown, allowlist: readonly string[]): AcceptedBridgeMessage | null {
  if (!pageOriginAllowed(origin, allowlist)) return null;
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.version !== EMBED_VERSION) return null;
  if (d.type === "office-comment:hide") return { type: "hide" };
  if (d.type === "office-comment:capture") return { type: "capture", available: d.available === true };
  if (d.type !== "office-comment:screenshot") return null;
  if (typeof d.requestId !== "string" || !REQUEST_ID.test(d.requestId)) return null;
  if (typeof d.image === "string") {
    if (!IMAGE_DATA_URL.test(d.image) || d.image.length > SHOT_URL_MAX) return { type: "screenshot", requestId: d.requestId, error: "The page's screenshot is not a PNG, JPEG, GIF or WebP image of at most 10 MB." };
    return { type: "screenshot", requestId: d.requestId, image: d.image };
  }
  if (d.cancelled === true) return { type: "screenshot", requestId: d.requestId, cancelled: true };
  const error = typeof d.error === "string" && d.error.trim() ? d.error.trim().slice(0, 300) : "The page took no screenshot.";
  return { type: "screenshot", requestId: d.requestId, error };
}
