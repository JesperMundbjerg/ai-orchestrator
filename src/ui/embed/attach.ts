// Images in the office's embedded views (the composer, comment.ts; the thread view, thread.ts): pasted or dropped into a
// field, picked from a file input, or a 📷 screenshot, each uploaded at once (POST /api/uploads, same-origin) and shown as
// a thumbnail that can be removed before sending. The rules are the office's own (images.ts), as in its React fields
// (components/Attach.tsx); this is the same thing without React, for views that have none.

import { api } from "./actions.ts";
import { IMAGE_DATA_URL, MAX_IMAGES, dataUrlFile, pastedFiles, pickImages, readAsDataUrl } from "./images.ts";

interface Attached { key: string; preview: string; id: string | null }

export interface EmbedAttachments {
  /** The thumbnails, each with its remove button: put it where the images should show. */
  readonly list: HTMLUListElement;
  /** The stored ids, in the order attached. */
  ids(): string[];
  uploading(): boolean;
  count(): number;
  /** Attaches files as a paste or a drop does; resolves once each is stored or refused. */
  add(files: File[]): Promise<void>;
  /** Attaches a data: URL (a host page's screenshot). */
  addDataUrl(url: string): Promise<void>;
  /** Takes pasted images in `field`, and dropped ones anywhere on `area` (outlined while one is dragged over it). */
  wire(field: HTMLElement, area?: HTMLElement): void;
  clear(): void;
}

/** `onChange` hears every change of the set (added, stored, removed, cleared); `onError` what could not be attached. */
export function embedAttachments(onChange: () => void, onError: (message: string) => void): EmbedAttachments {
  let items: Attached[] = [];
  const list = Object.assign(document.createElement("ul"), { className: "thumbs" });
  list.setAttribute("aria-label", "Images to send");

  const draw = () => {
    list.hidden = !items.length;
    list.replaceChildren(...items.map((a, i) => {
      const li = Object.assign(document.createElement("li"), { className: a.id ? "" : "uploading" });
      const img = Object.assign(document.createElement("img"), { src: a.preview, alt: `Image ${i + 1}` });
      const remove = Object.assign(document.createElement("button"), { type: "button", textContent: "×", title: "Remove" });
      remove.setAttribute("aria-label", `Remove image ${i + 1}`);
      remove.addEventListener("click", () => drop(a.key));
      li.append(img, remove);
      return li;
    }));
    onChange();
  };
  const drop = (key: string) => {
    const gone = items.find((a) => a.key === key);
    if (gone) URL.revokeObjectURL(gone.preview);
    items = items.filter((a) => a.key !== key);
    draw();
  };

  const add = async (files: File[]) => {
    const { take, error } = pickImages(files, items.length);
    if (error) onError(error);
    await Promise.all(take.map(async (file) => {
      const a: Attached = { key: crypto.randomUUID(), preview: URL.createObjectURL(file), id: null };
      items = [...items, a];
      draw();
      try {
        const { id } = await api<{ id: string }>("/api/uploads", { method: "POST", body: { data: await readAsDataUrl(file) } });
        if (!items.some((x) => x.key === a.key)) return;
        // The same image twice is one attachment.
        if (items.some((x) => x.id === id)) return drop(a.key);
        items = items.map((x) => (x.key === a.key ? { ...x, id } : x));
        draw();
      } catch (err) {
        drop(a.key);
        onError((err as Error).message);
      }
    }));
  };

  list.hidden = true;
  return {
    list,
    ids: () => items.flatMap((a) => (a.id ? [a.id] : [])),
    uploading: () => items.some((a) => !a.id),
    count: () => items.length,
    add,
    addDataUrl: async (url) => {
      if (!IMAGE_DATA_URL.test(url)) return onError("The page's screenshot is not a PNG, JPEG, GIF or WebP image.");
      if (items.length >= MAX_IMAGES) return onError(`At most ${MAX_IMAGES} images at a time.`);
      await add([await dataUrlFile(url)]);
    },
    wire: (field, area = field) => {
      field.addEventListener("paste", (e) => {
        const { files, keepText } = pastedFiles(e.clipboardData);
        if (!files.length) return;
        if (!keepText) e.preventDefault();
        void add(files);
      });
      const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
      area.addEventListener("dragover", (e) => { if (!hasFiles(e)) return; e.preventDefault(); area.classList.add("dropping"); });
      area.addEventListener("dragleave", () => area.classList.remove("dropping"));
      area.addEventListener("drop", (e) => {
        area.classList.remove("dropping");
        if (!hasFiles(e)) return;
        e.preventDefault();
        void add(Array.from(e.dataTransfer!.files));
      });
    },
    clear: () => {
      for (const a of items) URL.revokeObjectURL(a.preview);
      items = [];
      draw();
    },
  };
}
