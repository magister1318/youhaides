import type { Message } from "../../../packages/core/src/types.ts";
import { relativeThreadFile, threadFileUrl } from "./filePaths.ts";
import type { ViewFile } from "./Outputs.tsx";

export const isGalleryImage = (name: string, mime?: string) => !!mime?.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|heif|tiff?)$/i.test(name);

/** Keep each occurrence, including a file attached again in a later message. */
export function galleryImages(messages: readonly Message[], threadId: string): ViewFile[] {
  return messages.filter((m) => m.threadId === threadId).flatMap((m) => [
    ...(m.attachments ?? []).flatMap((a, i) => isGalleryImage(a.name, a.mime) ? [{ name: a.name, mime: a.mime, url: a.url, galleryThreadId: threadId, galleryKey: `${m.id}:a${i}` }] : []),
    ...(m.outputs ?? []).flatMap((o, i) => isGalleryImage(o.path) ? [{ name: o.path.split("/").at(-1)!, path: o.path, threadId: o.threadId, url: threadFileUrl(o.threadId, o.path), galleryThreadId: threadId, galleryKey: `${m.id}:o${i}` }] : []),
  ]);
}

/**
 * Every file of a conversation, of any kind, for the viewer's file list: in conversation order,
 * with a file made again (same output path, same attachment) listed once, at its latest place.
 */
export function threadFiles(messages: readonly Message[], threadId: string): ViewFile[] {
  const files = new Map<string, ViewFile>();
  const ordered = messages.filter((m) => m.threadId === threadId).sort((a, b) => a.ts - b.ts);
  for (const m of ordered) {
    (m.attachments ?? []).forEach((a, i) => {
      const key = "a:" + a.url;
      files.delete(key);
      files.set(key, { name: a.name, mime: a.mime, url: a.url, galleryThreadId: threadId, galleryKey: `${m.id}:a${i}`, at: m.ts, origin: "attachment" });
    });
    (m.outputs ?? []).forEach((o, i) => {
      const key = `o:${o.threadId}/${o.path}`;
      const parts = o.path.split("/");
      files.delete(key);
      files.set(key, { name: parts.at(-1)!, path: o.path, threadId: o.threadId, url: threadFileUrl(o.threadId, o.path), where: parts.length > 1 ? parts.slice(0, -1).join("/") : undefined, galleryThreadId: threadId, galleryKey: `${m.id}:o${i}`, at: m.ts, origin: "output" });
    });
  }
  return [...files.values()];
}

/**
 * The opened file stepping through its whole conversation. The opened file keeps its own identity
 * (so a playing video is not reloaded when the list arrives); null when it is not in that list.
 */
export function threadFileView(initial: ViewFile, files: readonly ViewFile[], threadId: string): ViewFile | null {
  const same = (f: ViewFile) => initial.galleryKey && f.galleryKey === initial.galleryKey
    || (initial.path && f.path === initial.path && (f.threadId ?? threadId) === (initial.threadId ?? threadId))
    || f.url === initial.url;
  const match = files.find(same);
  if (!match) return null;
  const siblings = files.map((f) => f === match ? { ...f, galleryKey: initial.galleryKey ?? f.galleryKey, url: initial.url } : f);
  return { ...initial, galleryThreadId: threadId, at: initial.at ?? match.at, origin: initial.origin ?? match.origin, siblings };
}

/** Which chip of the viewer's file list a file belongs to. */
export type FileGroup = "video" | "image" | "doc" | "other";
export function fileGroup(name: string, mime?: string): FileGroup {
  if (isGalleryImage(name, mime)) return "image";
  if (mime?.startsWith("video/") || mime?.startsWith("audio/") || /\.(mp4|m4v|webm|mov|ogv|mp3|m4a|wav|ogg|oga|opus|flac|aac)$/i.test(name)) return "video";
  return /\.(pdf|docx?|xlsx?|pptx?|csv|html?|txt|md|json|tsx?|js)$/i.test(name) || mime?.startsWith("text/") ? "doc":"other";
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

export function siblingIndex(file: ViewFile): number {
  const list = file.siblings ?? [];
  const keyed = file.galleryKey ? list.findIndex(f => f.galleryKey === file.galleryKey) : -1;
  return keyed >= 0 ? keyed : list.findIndex(f => f.url === file.url);
}

export function swipeStep(dx: number, dy: number, elapsed: number, zoomed: boolean): -1 | 0 | 1 {
  return !zoomed && elapsed <= 800 && Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.5 ? dx < 0 ? 1 : -1 : 0;
}

// Resolve only images belonging to this message. A forwarded output retains its source thread.
export function messageImageUrl(message: Message, src: string): string | null {
  const relative = relativeThreadFile(src, message.threadId, "");
  if (!relative) return src;
  const images = galleryImages([message], message.threadId);
  const exact = images.filter(file => (file.path ?? file.name) === relative.path);
  const matches = exact.length || relative.path.includes("/") ? exact : images.filter(file => file.name === relative.name);
  const urls = new Set(matches.map(file => file.url));
  return urls.size > 1 ? null : matches[0]?.url ?? src;
}
