import { t as translate } from "./i18n/index.ts";
export const SHARE_CACHE = "youhaness-shares-v1";
export const SHARE_PREFIX = "/__youhaness_share__/";

export interface SharedDraft {
  id: string;
  title: string;
  text: string;
  files: File[];
}

interface SharedMeta {
  id: string;
  title: string;
  text: string;
  files: Array<{ name: string; type: string; lastModified: number }>;
}

/** A share stays on this device until a composer has accepted all its files. */
export async function loadShare(id?: string | null): Promise<SharedDraft | null> {
  if (!("caches" in window)) return null;
  const cache = await caches.open(SHARE_CACHE);
  const keys = await cache.keys();
  const key = id ? `${SHARE_PREFIX}${encodeURIComponent(id)}/meta` : keys.find((k) => new URL(k.url).pathname.endsWith("/meta"));
  if (!key) return null;
  const response = await cache.match(key);
  if (!response) return null;
  const meta = await response.json() as SharedMeta;
  const files = await Promise.all(meta.files.map(async (file, i) => {
    const stored = await cache.match(`${SHARE_PREFIX}${encodeURIComponent(meta.id)}/${i}`);
    if (!stored) throw new Error(translate("share.shared_files_were_not_found_share_them"));
    return new File([await stored.blob()], file.name, { type: file.type, lastModified: file.lastModified });
  }));
  return { id: meta.id, title: meta.title, text: meta.text, files };
}

export async function removeShare(id: string): Promise<void> {
  const cache = await caches.open(SHARE_CACHE);
  const prefix = `${SHARE_PREFIX}${encodeURIComponent(id)}/`;
  for (const key of await cache.keys()) if (new URL(key.url).pathname.startsWith(prefix)) await cache.delete(key);
}

export function startupIntent(href: string) {
  const url = new URL(href);
  const instruction = url.searchParams.get("new") === "1";
  const board = url.searchParams.get("board") === "1";
  const digest = url.searchParams.get("digest") === "1";
  const inbox = url.searchParams.get("inbox") === "1";
  const shared = url.searchParams.get("shared") === "1";
  const shareId = shared ? url.searchParams.get("share") : null;
  for (const key of ["new", "inbox", "board", "digest", "shared", "share"]) url.searchParams.delete(key);
  return { instruction, board, digest, inbox, shared, shareId, cleanUrl: url.pathname + url.search + url.hash };
}
