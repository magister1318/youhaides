import { t as translate } from "./i18n.ts";
import type { UploadThumbnail } from "./types.ts";

/** Local thumbnail storage. */
export interface FileStore {
  put(key: string, file: { mime: string; data: string; mtime: number }): Awaitable<void>;
  /** With `range`, only those bytes, and `size` is the whole file's; stores without ranges send it whole. */
  get(key: string, range?: { offset: number; length: number }): Awaitable<{ mime: string; data: string; mtime?: number; size?: number } | null>;
  remove(prefix: string): Awaitable<void>;
  /** Removes the one file at `key`, not others whose keys start with it. */
  removeOne(key: string): Awaitable<void>;
}

type Awaitable<T> = T | Promise<T>;

/** Large uploads come in pieces of this size. */
export const UPLOAD_CHUNK = 4 * 1024 * 1024;
/** The largest file one can attach. */
export const UPLOAD_LIMIT = 500 * 1024 * 1024;
export const MESSAGE_UPLOAD_LIMIT = 1024 * 1024 * 1024;
export function checkUploadSizes(sizes: number[]): void {
  if (sizes.some((n) => !Number.isSafeInteger(n) || n < 0 || n > UPLOAD_LIMIT)) throw new Error(translate("files.files_can_be_up_to_500_mb"));
  if (sizes.reduce((n, size) => n + size, 0) > MESSAGE_UPLOAD_LIMIT) throw new Error(translate("files.total_attachments_in_one_message_can_be"));
}

/** Does not decode the payload (large files must arrive through the chunk route). */
export const base64Size = (data: string) => Math.floor(data.length * 3 / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);

/** Ignore malformed/oversized optional thumbnails without rejecting the original upload. */
export function thumbnailOf(value: unknown): UploadThumbnail | undefined {
  if (!value || typeof value !== "object") return;
  const t = value as Partial<UploadThumbnail>;
  if ((t.mime !== "image/webp" && t.mime !== "image/jpeg") || typeof t.data !== "string" || t.data.length > 80_000) return;
  try {
    const size = atob(t.data).length;
    if (size > 0 && size < 60_000) return { mime: t.mime, data: t.data };
  } catch { /* The original file remains usable. */ }
}

/**
 * Base64 to bytes without the 20-plus bytes per input byte that `Uint8Array.from(atob(s), fn)`
 */
export function base64ToBytes(data: string): Uint8Array {
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
