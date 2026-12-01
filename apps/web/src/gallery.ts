import type { Message } from "../../../packages/core/src/types.ts";
import { threadFileUrl } from "./filePaths.ts";
import type { ViewFile } from "./Outputs.tsx";

export const isGalleryImage = (name: string, mime?: string) => !!mime?.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|heif|tiff?)$/i.test(name);

/** Keep each occurrence, including a file attached again in a later message. */
export function galleryImages(messages: readonly Message[], threadId: string): ViewFile[] {
  return messages.filter((m) => m.threadId === threadId).flatMap((m) => [
    ...(m.attachments ?? []).flatMap((a, i) => isGalleryImage(a.name, a.mime) ? [{ name: a.name, mime: a.mime, url: a.url, galleryThreadId: threadId, galleryKey: `${m.id}:a${i}` }] : []),
    ...(m.outputs ?? []).flatMap((o, i) => isGalleryImage(o.path) ? [{ name: o.path.split("/").at(-1)!, path: o.path, threadId: o.threadId, url: threadFileUrl(o.threadId, o.path), galleryThreadId: threadId, galleryKey: `${m.id}:o${i}` }] : []),
  ]);
}

/** A library's general file list must not give an unowned image thread controls. */
export function imageGalleryFile(initial: ViewFile, images: readonly ViewFile[]): ViewFile {
  if (!isGalleryImage(initial.name, initial.mime)) return initial;
  const threadId = initial.galleryThreadId ?? initial.threadId;
  if (!threadId) return { ...initial, siblings: undefined };
  const match = images.find((file) => initial.galleryKey ? file.galleryKey === initial.galleryKey : file.url === initial.url);
  if (match) return { ...initial, ...match, siblings: [...images] };
  const siblings = initial.siblings?.filter((file) => isGalleryImage(file.name, file.mime));
  return { ...initial, siblings: siblings?.length ? siblings : undefined };
}

export function swipeStep(dx: number, dy: number, elapsed: number, zoomed: boolean): -1 | 0 | 1 {
  return !zoomed && elapsed <= 800 && Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.5 ? dx < 0 ? 1 : -1 : 0;
}
