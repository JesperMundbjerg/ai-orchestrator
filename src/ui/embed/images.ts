// Images the founder attaches to what they write: the one set of rules the office's own fields (components/Attach.tsx)
// and the office's embedded views (embed/attach.ts: the composer and the thread view) both follow, so a pasted image,
// a dropped one and a 📷 screenshot are taken the same way everywhere. The office checks the bytes again when they
// arrive (uploads.ts); these only spare the founder an upload it would refuse.

export const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** As uploads.ts: MAX_UPLOAD_BYTES. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** As uploads.ts: MAX_IMAGES, what one message, answer or thread entry carries. */
export const MAX_IMAGES = 8;

/** A data: URL of an image type the office takes. */
export const IMAGE_DATA_URL = /^data:image\/(png|jpeg|gif|webp);base64,/;

/** Which of these files can be attached next to `have` already there, and what to say about the rest. */
export function pickImages(files: readonly File[], have: number): { take: File[]; error: string | null } {
  const images = files.filter((f) => IMAGE_TYPES.has(f.type));
  if (!images.length) return { take: [], error: files.length ? "Only PNG, JPEG, GIF and WebP images can be attached." : null };
  const room = Math.max(0, MAX_IMAGES - have);
  let error: string | null = images.length > room ? `At most ${MAX_IMAGES} images at a time.` : null;
  const take: File[] = [];
  for (const f of images.slice(0, room)) {
    if (f.size > MAX_IMAGE_BYTES) error = `${f.name || "That image"} is over 10 MB.`;
    else take.push(f);
  }
  return { take, error };
}

/** The files a paste carries, and whether its text should still be pasted (a copied image may come with its address). */
export function pastedFiles(data: DataTransfer | null): { files: File[]; keepText: boolean } {
  const files = Array.from(data?.files ?? []);
  return { files, keepText: !!data?.getData("text/plain") };
}

export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("could not read the image"));
    reader.readAsDataURL(file);
  });
}

/** A data: URL as a file, so a screenshot is attached like a pasted image. */
export async function dataUrlFile(url: string, name = "screenshot.png"): Promise<File> {
  const blob = await (await fetch(url)).blob();
  return new File([blob], name, { type: blob.type || "image/png" });
}

/** Whether this browser can capture a screen, a window or a tab (the browser asks the founder which). */
export function canCaptureScreen(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";
}

/**
 * One still of a screen, a window or a tab the founder picks in the browser's own prompt, as a PNG file. The capture is
 * stopped as soon as the frame is taken, so nothing keeps recording. Rejects when they cancel.
 */
export async function captureScreen(): Promise<File> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    // The first frame can still be blank while the capture starts.
    if (!video.videoWidth) await new Promise((r) => video.addEventListener("resize", r, { once: true }));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")!.drawImage(video, 0, 0);
    const encode = (type: string, quality?: number) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, quality));
    // A large screen can make a PNG over the upload limit; then it goes as a JPEG.
    let blob = await encode("image/png");
    if (blob && blob.size > MAX_IMAGE_BYTES) blob = await encode("image/jpeg", 0.85);
    if (!blob) throw new Error("the screenshot could not be taken");
    return new File([blob], blob.type === "image/jpeg" ? "screenshot.jpg" : "screenshot.png", { type: blob.type });
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}
