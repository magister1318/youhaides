import { t as translate } from "./i18n/index.ts";
import { appFetch } from "./phone/transport.ts";
import type { Message, Thread } from "../../../packages/core/src/types.ts";
import type JSZip from "jszip";

export async function backupJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await appFetch(path, { ...init, cache: "no-store" });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}
export async function* exportPages<T>(threadId: string, signal: AbortSignal): AsyncGenerator<T[]> {
  let before = "";
  do {
    signal.throwIfAborted();
    const page = await backupJson<{ rows: T[]; next: string | null }>(`/api/backup/messages?${new URLSearchParams({ before, threadId })}`, { signal });
    yield page.rows;
    before = page.next ?? "";
  } while (before);
}
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
/** Pause JSZip's public stream on cancellation. Throwing inside generateAsync's
 * update callback escapes its async worker instead of reliably rejecting it. */
export function zipBlob(zip: Pick<JSZip, "generateInternalStream">, signal: AbortSignal): Promise<Blob> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const stream = zip.generateInternalStream({ type: "uint8array", streamFiles: true, compression: "STORE" });
    let chunks: ArrayBuffer[] = [], finished = false;
    const cleanup = () => signal.removeEventListener("abort", cancel);
    const cancel = () => { if (finished) return; finished = true; stream.pause(); chunks = []; cleanup(); reject(signal.reason); };
    signal.addEventListener("abort", cancel, { once: true });
    stream.on("data", (chunk: Uint8Array) => { if (!finished) chunks.push(chunk.slice().buffer as ArrayBuffer); });
    stream.on("error", (error: Error) => { if (finished) return; finished = true; chunks = []; cleanup(); reject(error); });
    stream.on("end", () => { if (finished) return; finished = true; cleanup(); resolve(new Blob(chunks, { type: "application/zip" })); chunks = []; });
    stream.resume();
  });
}
export function markdownMessage(m: Message): string {
  if (m.activity || m.cancelled) return "";
  const names = { user: translate("backup.me"), agent: translate("backup.agent"), coordinator: translate("appDialogs.coordinator"), thread: translate("conversation.forwarded"), system: translate("backup.notice") };
  const files = [...(m.attachments ?? []).map((a) => `- [${a.name.replace(/[\[\]\\]/g, "\\$&")}](${a.url}) (${a.mime}, ${a.size} bytes)`), ...(m.outputs ?? []).map((o) => `- [${o.path.replace(/[\[\]\\]/g, "\\$&")}](/thread-files/${o.threadId}/${o.path.split("/").map(encodeURIComponent).join("/")})`)];
  return `## ${names[m.author]} · ${new Date(m.ts).toISOString()}\n\n${m.text}\n\n${files.length ? translate("backup.attachments", { value: files.join("\n") }) : ""}`;
}
export async function exportMarkdown(thread: Thread, signal: AbortSignal): Promise<void> {
  const pages: string[] = [];
  for await (const page of exportPages<Message>(thread.id, signal)) pages.push(page.map(markdownMessage).join(""));
  signal.throwIfAborted();
  const parts = [`# ${thread.title}\n\n`, ...pages.reverse()];
  saveBlob(new Blob(parts, { type: "text/markdown;charset=utf-8" }), `${thread.title.replace(/[\\/:*?"<>|]/g, "_")}.md`);
}

export async function exportArchive(signal?: AbortSignal): Promise<void> {
  const response = await fetch("/api/backup/zip", { signal, cache: "no-store" });
  if (!response.ok) throw new Error(await response.text());
  const blob = await response.blob();
  signal?.throwIfAborted();
  const filename = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "youhaness-backup.zip";
  saveBlob(blob, filename);
}
