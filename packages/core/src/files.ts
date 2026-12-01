import type { UploadThumbnail } from "./types.ts";

/**
 * Copies of files kept by the hub, so they open while the PC that made them is off:
 * uploads (`u/<projectId>/<file>`), cloud thread output (`t/<threadId>/<path>`),
 * shared files (`s/<projectId>/<path>`) and thumbnails (`thumb/...`).
 */
export interface FileStore {
  put(key: string, file: { mime: string; data: string; mtime: number }): Awaitable<void>;
  /** With `range`, only those bytes, and `size` is the whole file's; stores without ranges send it whole. */
  get(key: string, range?: { offset: number; length: number }): Awaitable<{ mime: string; data: string; mtime?: number; size?: number } | null>;
  /** One piece of a large file, at `offset` (a multiple of UPLOAD_CHUNK; 0 starts it over). `mtime`: the file's, when copied from a PC. */
  write?(key: string, mime: string, offset: number, bytes: Uint8Array, mtime?: number): Awaitable<void>;
  /** Files under a prefix; `path` is relative to it. */
  list(prefix: string): Array<{ path: string; size: number; mtime: number }>;
  remove(prefix: string): Awaitable<void>;
  /** Removes the one file at `key`, not others whose keys start with it. */
  removeOne(key: string, cleaned?: boolean): Awaitable<void>;
  usage?(): StorageUsage;
  migrateLegacy?(): Promise<void>;
  migrationStatus?(): { remainingFiles: number; remainingBytes: number; migratedFiles: number; migratedBytes: number; pending?: number };
  /** Reserves the whole file before accepting bytes; survives a sleeping/rebuilt hub. */
  reserve?(key: string, size: number, budget: number): boolean;
  release?(key: string): void;
  confirm?(key: string, runnerId: string): void;
  copies?(key: string): string[];
  cleaned?(key: string): boolean;
  /** Files up to this size are kept (R2 takes large ones; the Durable Object's own storage does not). */
  readonly fileLimit?: number;
}

type Awaitable<T> = T | Promise<T>;

/** Thread output files larger than this are copied in pieces, if the store takes pieces; else they stay on the PC only. */
export const STORED_FILE_LIMIT = 20 * 1024 * 1024;
/** At most this many files of one thread are copied. */
export const STORED_FILES_PER_THREAD = 100;

/** Large uploads come in pieces of this size. */
export const UPLOAD_CHUNK = 4 * 1024 * 1024;
/** The largest file one can attach. */
export const UPLOAD_LIMIT = 500 * 1024 * 1024;
export const MESSAGE_UPLOAD_LIMIT = 1024 * 1024 * 1024;
// R2's free allowance uses decimal GB. Leave room below it, including at the maximum.
export const STORAGE_BUDGET = 8_000_000_000;
export const MAX_STORAGE_BUDGET = 9_500_000_000;
export const CLEANED_FILE_NOTE = "이 파일은 허브에서 정리되었습니다. PC가 켜지면 볼 수 있습니다.";
export interface StorageUsage { uploads: number; outputs: number; shared: number; thumbnails: number }

export function checkUploadSizes(sizes: number[]): void {
  if (sizes.some((n) => !Number.isSafeInteger(n) || n < 0 || n > UPLOAD_LIMIT)) throw new Error("파일은 500MB까지 보낼 수 있습니다.");
  if (sizes.reduce((n, size) => n + size, 0) > MESSAGE_UPLOAD_LIMIT) throw new Error("한 메시지의 첨부 파일은 모두 합쳐 1GB까지 보낼 수 있습니다.");
}

export function storageBudget(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1_000_000_000 || value > MAX_STORAGE_BUDGET) throw new Error("허브 저장 한도는 1GB부터 9.5GB까지 설정할 수 있습니다.");
  return value;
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

/** Files a PC pulls from the hub's copies whole, before a turn; larger ones open from the hub instead. */
export const SHARED_PULL_LIMIT = 8 * 1024 * 1024;

/**
 * Base64 to bytes without the 20-plus bytes per input byte that `Uint8Array.from(atob(s), fn)`
 * takes on the way: decoding a 17 MB video that way needed 450 MB and reset the hub's Durable
 * Object (128 MB), dropping every message sent while it ran.
 */
export function base64ToBytes(data: string): Uint8Array {
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
