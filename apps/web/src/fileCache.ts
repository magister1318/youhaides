import { t as translate } from "./i18n/index.ts";
import { useSyncExternalStore } from "react";
import { appFetch } from "./phone/transport.ts";

/**
 * Files the app keeps on this computer so a large video or PDF opens at once the next time:
 * Cache Storage, keyed by the file's URL. Each copy remembers the server’s etag for the file
 * (its size and when it changed), and is used only while the file still has that etag.
 */
const CACHE = "youhaness-files-v1";
/** Larger files play straight from the PC instead of being kept. */
export const KEEP_LIMIT = 1024 * 1024 * 1024;
/** When the kept files pass this, the ones opened longest ago go first. */
const BUDGET = 3 * 1024 * 1024 * 1024;
const USED_KEY = "youhaness.fileCache.used";

const supported = () => typeof caches !== "undefined";
const abs = (url: string) => new URL(url, location.href).href;
const open = () => caches.open(CACHE);

/** When each kept file was last opened; only for choosing what to drop. */
function usedTimes(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(USED_KEY) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
}
function setUsed(f: (m: Record<string, number>) => void): void {
  try {
    const m = usedTimes();
    f(m);
    localStorage.setItem(USED_KEY, JSON.stringify(m));
  } catch {
    /* only affects which files are dropped first */
  }
}

export interface Probe {
  size: number;
  etag: string;
}

/** The file's size and etag, from its first byte; throws with the server’s error when it can't be read. */
export async function probe(url: string): Promise<Probe> {
  const res = await appFetch(url, { headers: { range: "bytes=0-0" }, cache: "no-store" });
  if (!res.ok) throw new HttpError(res.status, await res.text());
  void res.body?.cancel();
  const size = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1] ?? res.headers.get("content-length") ?? 0);
  return { size, etag: res.headers.get("etag") ?? `"${size}"` };
}

export class HttpError extends Error {
  constructor(readonly status: number, body: string) {
    super(status === 404 ? translate("fileCache.file_not_found_it_may_have_been") : body || `HTTP ${status}`);
  }
}

/** The kept copy of `url`, if it is still the file with `etag` (any copy when `etag` is null). */
export async function kept(url: string, etag: string | null): Promise<Blob | null> {
  if (!supported()) return null;
  url = abs(url);
  try {
    const res = await (await open()).match(url);
    if (!res || (etag !== null && res.headers.get("x-youhaness-etag") !== etag)) return null;
    setUsed((m) => (m[url] = Date.now()));
    return await res.blob();
  } catch {
    return null;
  }
}

/** Keeps `blob` as the copy of `url`, then drops old copies past the budget. */
export async function keep(url: string, etag: string, blob: Blob): Promise<void> {
  if (!supported() || blob.size > KEEP_LIMIT) return;
  url = abs(url);
  try {
    const cache = await open();
    await cache.put(url, new Response(blob, { headers: { "content-type": blob.type, "x-youhaness-etag": etag, "x-youhaness-size": String(blob.size) } }));
    setUsed((m) => (m[url] = Date.now()));
    const files = await keptFiles();
    let total = files.reduce((n, f) => n + f.size, 0);
    const used = usedTimes();
    for (const f of files.sort((a, b) => (used[a.url] ?? 0) - (used[b.url] ?? 0))) {
      if (total <= BUDGET || f.url === url) break;
      await cache.delete(f.url);
      total -= f.size;
    }
  } catch {
    /* a full disk or a private window: the file just isn't kept */
  }
  notify();
}

async function keptFiles(): Promise<Array<{ url: string; size: number }>> {
  const cache = await open();
  const out: Array<{ url: string; size: number }> = [];
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    out.push({ url: req.url, size: Number(res?.headers.get("x-youhaness-size") ?? 0) });
  }
  return out;
}

/** How many files are kept and how much room they take. */
export async function keptUsage(): Promise<{ count: number; bytes: number } | null> {
  if (!supported()) return null;
  const files = await keptFiles();
  return { count: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
}

export async function clearKept(): Promise<void> {
  if (!supported()) return;
  await caches.delete(CACHE);
  setUsed((m) => Object.keys(m).forEach((k) => delete m[k]));
  notify();
}

let generation = 0;
const listeners = new Set<() => void>();
function notify(): void {
  generation++;
  for (const l of listeners) l();
}
/** Changes whenever a file is kept or the copies are cleared. */
export const useKeptGeneration = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => generation,
  );

/**
 * Reads a response's body, reporting bytes as they arrive. `size`: the file's size when known
 * from elsewhere (a probe), since a streamed response may come without a content-length.
 */
export async function readWithProgress(res: Response, onProgress: (loaded: number, total: number | null) => void, signal?: AbortSignal, size?: number): Promise<Blob> {
  const total = Number(res.headers.get("content-length")) || Number(res.headers.get("x-file-size")) || size || null;
  const type = res.headers.get("content-type") ?? "";
  if (!res.body) return res.blob();
  const reader = res.body.getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  onProgress(0, total);
  const onAbort = () => void reader.cancel();
  signal?.addEventListener("abort", onAbort);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw new DOMException(translate("backup.canceled"), "AbortError");
      if (done) break;
      parts.push(value as Uint8Array<ArrayBuffer>);
      loaded += value.length;
      onProgress(loaded, total);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  if (total !== null && loaded < total) throw new Error(translate("fileCache.the_connection_dropped_before_the_download_finished"));
  return new Blob(parts, { type });
}

/**
 * The whole file: the kept copy when it is still current, otherwise fetched with progress
 * (and kept when `keepIt`). When the file can't be checked (its PC is off), a kept copy of
 * any age is used. `fromCache` tells which happened.
 */
export async function loadFile(url: string, opts: { keepIt: boolean; probed?: Probe; onProgress?: (loaded: number, total: number | null) => void; signal?: AbortSignal }): Promise<{ blob: Blob; fromCache: boolean; stale?: boolean }> {
  let p: Probe;
  try {
    p = opts.probed ?? (await probe(url));
  } catch (err) {
    const any = await kept(url, null);
    if (any) return { blob: any, fromCache: true, stale: true };
    throw err;
  }
  const copy = await kept(url, p.etag);
  if (copy) return { blob: copy, fromCache: true };
  const res = await appFetch(url, { signal: opts.signal, cache: "no-store" });
  if (!res.ok) throw new HttpError(res.status, await res.text());
  const blob = await readWithProgress(res, opts.onProgress ?? (() => {}), opts.signal, p.size || undefined);
  if (opts.keepIt) await keep(url, p.etag, blob);
  return { blob, fromCache: false };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)}KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)}GB`;
}
