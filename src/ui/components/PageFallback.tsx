// What a live page in a frame says when it is not there to see, and what the frame may do: shared by an item's pages
// (PageWalk.tsx) and the page beside a page comment (CommentPage.tsx).

import type { ReactNode } from "react";
import { onOfficeServer } from "../../shared/pages.ts";
import type { PageCheck } from "../../shared/types.ts";

/** How long a page may take to load before you are offered the tab instead. */
export const SLOW_MS = 12_000;

/** When the check itself fails nothing is known, and the frame is tried anyway. */
export const UNCHECKED: PageCheck = { reachable: true, status: null, framable: null, own: false, checkedAt: "" };

/** Why a checked page is not shown in the frame, or null when it can be tried. */
export function pageProblem(check: PageCheck): string | null {
  return !check.reachable ? `This page is not answering${check.status ? ` (${check.status})` : ""}; the server may be stopped.`
    : check.framable === false ? "This page does not allow being shown inside another page."
    : null;
}

export function OpenInTab({ url }: { url: string }) {
  return <a href={url} target="_blank" rel="noreferrer">Open in a new tab ↗</a>;
}

/** Over the frame until its page has loaded. */
export function PageLoading({ slow, open }: { slow: boolean; open: ReactNode }) {
  return <p className="walk-fallback over">{slow ? <>This page has not loaded yet. {open}</> : "Loading the page…"}</p>;
}

/** The frame's sandbox. A page the office serves itself (an upload, a file) gets no same-origin rights, so it cannot reach the office. */
export const pageSandbox = (url: string) =>
  `allow-scripts allow-forms allow-popups allow-modals allow-downloads${onOfficeServer(url, location.origin) ? "" : " allow-same-origin"}`;
