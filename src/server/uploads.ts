// Images you paste or drop into the office or the inbox, and the videos a team's card shows (marker cards). Each is
// stored once under the data directory, named by a random id and the type its bytes show, and served back at
// /uploads/ID (videos with byte ranges, so they seek). An agent gets an image's absolute path in the text it is typed
// or handed, never the bytes. A video is copied from a path on this machine, which only a local process may name: its
// route refuses any request that carries an Origin, the office's own page included.

import { randomUUID } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { nonempty, object } from "../shared/agent-protocol.ts";
import { VIDEO_ID } from "../shared/pagecomments.ts";
import { InboxError } from "./errors.ts";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** A message or an answer carries at most this many images. */
export const MAX_IMAGES = 8;
/** The JSON body that carries one upload as base64, with room for the encoding. */
export const UPLOAD_BODY_LIMIT = Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 64 * 1024;

/** The largest video a card may carry, as for item evidence. */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

const IMAGE_ID = /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/;

/** A video to copy in: an absolute or relative path on this machine (resolved against the office's directory). */
export const videoUploadSchema = object({ path: nonempty });

export interface Upload {
  id: string;
  url: string;
  size: number;
}

/** The image type the bytes themselves show; the name or declared type is never trusted. */
export function imageExtension(bytes: Buffer): "png" | "jpg" | "gif" | "webp" | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  const head = bytes.subarray(0, 12).toString("latin1");
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "webp";
  return null;
}

/** The video type the bytes show: MP4 or MOV by their ftyp brand, WebM by its EBML header; the name is never trusted. */
export function videoExtension(head: Buffer): "mp4" | "mov" | "webm" | null {
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "webm";
  if (head.length >= 12 && head.subarray(4, 8).toString("latin1") === "ftyp") return head.subarray(8, 12).toString("latin1") === "qt  " ? "mov" : "mp4";
  return null;
}

export class Uploads {
  readonly dir: string;

  constructor(dir: string) {
    // Absolute, since the path is what an agent reads the image from.
    this.dir = resolve(dir);
  }

  /** Stores one image sent as base64 (a data: URL is fine too). */
  save(input: { data?: unknown }): Upload {
    if (typeof input.data !== "string" || !input.data) throw new InboxError(400, "send the image as base64 in data");
    const base64 = input.data.replace(/^data:[^,]*,/, "");
    if (base64.length > UPLOAD_BODY_LIMIT) throw new InboxError(413, "images are limited to 10 MB");
    const bytes = Buffer.from(base64, "base64");
    if (!bytes.length) throw new InboxError(400, "the image is empty");
    if (bytes.length > MAX_UPLOAD_BYTES) throw new InboxError(413, "images are limited to 10 MB");
    const ext = imageExtension(bytes);
    if (!ext) throw new InboxError(415, "only PNG, JPEG, GIF and WebP images can be attached");
    const id = `${randomUUID()}.${ext}`;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, id), bytes, { flag: "wx" });
    return { id, url: `/uploads/${id}`, size: bytes.length };
  }

  /**
   * Copies a local video (MP4, MOV or WebM by its bytes; a regular file, not a link, not a dotfile; at most
   * MAX_VIDEO_BYTES) in, as item evidence copies an explicit attachment, and returns its id.
   */
  saveVideo(input: { path: string }): Upload {
    const path = resolve(input.path);
    let st;
    try { st = lstatSync(path); } catch { throw new InboxError(400, `no file ${basename(path)}`); }
    if (st.isSymbolicLink() || !st.isFile()) throw new InboxError(400, `${basename(path)} is not a regular file`);
    if (basename(path).startsWith(".")) throw new InboxError(400, "a dotfile cannot be attached");
    if (st.size > MAX_VIDEO_BYTES) throw new InboxError(413, "videos are limited to 200 MB");
    const head = Buffer.alloc(16);
    const fd = openSync(path, "r");
    try { readSync(fd, head, 0, 16, 0); } finally { closeSync(fd); }
    const ext = videoExtension(head);
    if (!ext) throw new InboxError(415, "only MP4, MOV and WebM videos can be attached (images go through POST /api/uploads)");
    const id = `${randomUUID()}.${ext}`;
    mkdirSync(this.dir, { recursive: true });
    copyFileSync(path, join(this.dir, id), constants.COPYFILE_EXCL);
    return { id, url: `/uploads/${id}`, size: st.size };
  }

  /** The stored image for an id, or null for anything that is not one (a message's images are images only). */
  path(id: string): string | null {
    if (!IMAGE_ID.test(id)) return null;
    const path = join(this.dir, id);
    return existsSync(path) ? path : null;
  }

  /** What a stored upload is, image or video, or null for anything that is not one (a card's media are both). */
  media(id: string): { kind: "image" | "video"; path: string } | null {
    const kind = IMAGE_ID.test(id) ? "image" : VIDEO_ID.test(id) ? "video" : null;
    if (!kind) return null;
    const path = join(this.dir, id);
    return existsSync(path) ? { kind, path } : null;
  }

  /** The ids a message or an answer names, each one checked to be a stored image. */
  check(ids: unknown): string[] {
    if (ids === undefined || ids === null) return [];
    if (!Array.isArray(ids)) throw new InboxError(400, "images must be a list of upload ids");
    if (ids.length > MAX_IMAGES) throw new InboxError(400, `attach at most ${MAX_IMAGES} images`);
    const out = [...new Set(ids.map(String))];
    for (const id of out) if (!this.path(id)) throw new InboxError(400, `no uploaded image ${id}`);
    return out;
  }
}
