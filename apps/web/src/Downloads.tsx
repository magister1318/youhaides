import { t as translate } from "./i18n/index.ts";
import { useSyncExternalStore } from "react";
import { Check, Download, X } from "lucide-react";
import { formatBytes, KEEP_LIMIT, loadFile, probe } from "./fileCache.ts";

/**
 * Downloads run in the page, so they show how far along they are (in the desktop app too) and
 * keep going when the viewer closes. A file the app already keeps is saved at once.
 */
export interface DownloadItem {
  url: string;
  name: string;
  state: "checking" | "running" | "done" | "error";
  loaded: number;
  total: number | null;
  fromCache?: boolean;
  error?: string;
  abort: AbortController;
}

let items: DownloadItem[] = [];
const listeners = new Set<() => void>();
const set = (next: DownloadItem[]) => {
  items = next;
  for (const l of listeners) l();
};
const patch = (d: DownloadItem, p: Partial<DownloadItem>) => {
  Object.assign(d, p);
  if (items.includes(d)) set([...items]);
};
const remove = (url: string) => set(items.filter((x) => x.url !== url));

export const useDownloads = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => items,
  );

const downloadUrl = (url: string) => `${url}${url.includes("?") ? "&" : "?"}download`;

function saveAs(href: string, name: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Saves the file to this computer; `keepIt` also keeps a copy for the viewer. */
export async function startDownload(file: { url: string; name: string }, keepIt: boolean): Promise<void> {
  if (items.some((x) => x.url === file.url && (x.state === "checking" || x.state === "running"))) return;
  const d: DownloadItem = { url: file.url, name: file.name, state: "checking", loaded: 0, total: null, abort: new AbortController() };
  set([...items.filter((x) => x.url !== file.url), d]);
  try {
    let probed;
    try {
      probed = await probe(file.url);
    } catch {
      probed = undefined; // its PC may be off; a kept copy can still be saved
    }
    // Too big to hold in the page: the browser saves it itself.
    if (probed && probed.size > KEEP_LIMIT) {
      saveAs(downloadUrl(file.url), file.name);
      patch(d, { state: "done", loaded: probed.size, total: probed.size });
    } else {
      const { blob, fromCache } = await loadFile(file.url, {
        keepIt,
        probed,
        signal: d.abort.signal,
        onProgress: throttled((loaded, total) => patch(d, { state: "running", loaded, total })),
      });
      const href = URL.createObjectURL(blob);
      saveAs(href, file.name);
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
      patch(d, { state: "done", loaded: blob.size, total: blob.size, fromCache });
    }
    setTimeout(() => items.includes(d) && d.state === "done" && remove(d.url), 6000);
  } catch (err) {
    if (d.abort.signal.aborted) return remove(d.url);
    patch(d, { state: "error", error: err instanceof Error ? err.message : String(err) });
  }
}

/** At most ten updates a second, and always the last one. */
export function throttled(f: (loaded: number, total: number | null) => void): (loaded: number, total: number | null) => void {
  let last = 0;
  return (loaded, total) => {
    const now = performance.now();
    if (now - last < 100 && loaded !== total) return;
    last = now;
    f(loaded, total);
  };
}

export function cancelDownload(url: string): void {
  const d = items.find((x) => x.url === url);
  d?.abort.abort();
  remove(url);
}

export function percent(d: Pick<DownloadItem, "loaded" | "total">): number | null {
  return d.total ? Math.min(100, Math.floor((d.loaded / d.total) * 100)) : null;
}

export function progressText(d: DownloadItem): string {
  if (d.state === "checking") return translate("backup.preparing");
  if (d.state === "error") return d.error ?? translate("downloads.failed");
  if (d.state === "done") return d.fromCache ? translate("downloads.saved_cached_on_this_pc", { value: formatBytes(d.loaded) }) : translate("downloads.saved", { value: formatBytes(d.loaded) });
  const p = percent(d);
  return d.total ? `${p}% · ${formatBytes(d.loaded)} / ${formatBytes(d.total)}` : formatBytes(d.loaded);
}

/** The downloads in progress, in the corner of the app. */
export function Downloads() {
  const list = useDownloads();
  if (!list.length) return null;
  return (
    <div className="downloads" role="status" aria-live="polite">
      {list.map((d) => {
        const p = percent(d);
        return (
          <div key={d.url} className={`download ${d.state}`}>
            <span className="download-icon">{d.state === "done" ? <Check size={15} /> : <Download size={15} />}</span>
            <div className="download-body">
              <div className="ellipsis download-name" title={d.name}>{d.name}</div>
              <div className="download-bar">
                <span className={p === null && d.state !== "done" && d.state !== "error" ? "indeterminate" : ""} style={{ width: d.state === "done" ? "100%" : p !== null ? `${p}%` : undefined }} />
              </div>
              <div className="muted small ellipsis">{progressText(d)}</div>
            </div>
            <button className="icon-btn" onClick={() => cancelDownload(d.url)} aria-label={d.state === "running" || d.state === "checking" ? translate("downloads.cancel_download") : translate("appSettings.close")} title={d.state === "running" || d.state === "checking" ? translate("backup.cancel") : translate("appSettings.close")}>
              <X size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
