// The images and videos a team puts on a page comment, from its own files: uploaded first, named by id after. The CLI's
// --image and --video and the comment tool's `media` both come here, so both have the office's checks: an image goes as
// bytes the office reads itself, a video as a path only a local call may name (server/uploads.ts).
import { readFileSync } from "node:fs";

/** One request to the office, as the CLI's `call` and a tool's own request both make it. */
export type Post = <T>(path: string, body: unknown, timeoutMs: number) => Promise<T>;
export type MediaFile = { kind: "image" | "video"; path: string; caption?: string };

/** Whether a file is given as a video, by its name; the office reads what it is from its bytes. */
export const isVideoFile = (path: string): boolean => /\.(mp4|webm|mov|m4v)$/i.test(path);

/** Uploads one file and returns its id. A file that cannot be read is said by `name`, how the caller gave it. */
export async function uploadMedia(post: Post, file: MediaFile, name: string): Promise<string> {
  if (file.kind === "video") return (await post<{ id: string }>("/api/uploads/video", { path: file.path }, 60_000)).id;
  let bytes: Buffer;
  try { bytes = readFileSync(file.path); } catch (err) { throw new Error(`cannot read ${name}: ${(err as Error).message}`); }
  return (await post<{ id: string }>("/api/uploads", { data: bytes.toString("base64") }, 30_000)).id;
}
