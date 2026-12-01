import type { Message, Thread } from "../../../packages/core/src/types.ts";
import type JSZip from "jszip";

export async function backupJson<T>(path: string, signal?: AbortSignal, method = "GET"): Promise<T> {
  const res = await fetch(path, { method, signal, cache: "no-store" });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}
export async function* exportPages<T>(id: string, table: string, signal: AbortSignal, threadId = ""): AsyncGenerator<T[]> {
  let after = "";
  do {
    signal.throwIfAborted();
    const page = await backupJson<{ rows: T[]; next: string | null }>(`/api/export/${id}/page?${new URLSearchParams({ table, after, threadId })}`, signal);
    yield page.rows;
    after = page.next ?? "";
  } while (after);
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
  const names = { user: "나", agent: "에이전트", coordinator: "코디네이터", thread: "전달", system: "안내" };
  const files = [...(m.attachments ?? []).map((a) => `- [${a.name.replace(/[\[\]\\]/g, "\\$&")}](${a.url}) (${a.mime}, ${a.size} bytes)`), ...(m.outputs ?? []).map((o) => `- [${o.path.replace(/[\[\]\\]/g, "\\$&")}](/thread-files/${o.threadId}/${o.path.split("/").map(encodeURIComponent).join("/")})`)];
  return `## ${names[m.author]} · ${new Date(m.ts).toISOString()}\n\n${m.text}\n\n${files.length ? `첨부 파일\n\n${files.join("\n")}\n\n` : ""}`;
}
export async function exportMarkdown(thread: Thread, signal: AbortSignal): Promise<void> {
  const start = await backupJson<{ id: string }>("/api/export/start", signal, "POST");
  try {
    const parts = [`# ${thread.title}\n\n`];
    for await (const page of exportPages<Message>(start.id, "messages", signal, thread.id)) for (const m of page) parts.push(markdownMessage(m));
    signal.throwIfAborted();
    saveBlob(new Blob(parts, { type: "text/markdown;charset=utf-8" }), `${thread.title.replace(/[\\/:*?"<>|]/g, "_")}.md`);
  } finally { await fetch(`/api/export/${start.id}/finish`, { method: "POST", keepalive: true }).catch(() => {}); }
}

export async function exportArchive(attachments: boolean, signal: AbortSignal, progress: (text: string) => void): Promise<void> {
  const { default: JSZip } = await import("jszip");
  const start = await backupJson<{ id: string; at: number; version: number; attachments: { bytes: number; count: number } }>("/api/export/start", signal, "POST");
  const zip = new JSZip();
  try {
    zip.file("manifest.json", JSON.stringify({ format: "youhaness-backup", version: start.version, at: start.at, attachments, consistency: "live-paged; messages capped at export start", attachmentScope: "available attachments" }, null, 2));
    const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r) + "\n").join("");
    for (const table of ["projects", "threads", "decisions", "prompts", "settings"]) {
      progress(`${table === "threads" ? "대화" : "설정과 목록"} 내보내는 중…`);
      const parts: string[] = [];
      for await (const rows of exportPages<Record<string, unknown>>(start.id, table, signal)) {
        parts.push(jsonl(rows));
        if (table === "threads") for (const t of rows) {
          const messages: string[] = [];
          for await (const page of exportPages<Message>(start.id, "messages", signal, String(t.id))) messages.push(jsonl(page));
          zip.file(`messages/${t.id}.jsonl`, messages.join(""));
        }
      }
      zip.file(`${table}.jsonl`, parts.join(""));
    }
    const fileIndex: string[] = [], missing: string[] = [];
    let count = 0, bytes = 0;
    for await (const files of exportPages<{ key: string; mime: string; size: number; mtime: number }>(start.id, "files", signal)) for (const f of files) {
      if (f.key.split("/").some((p) => p === ".." || p === "." || p.includes("\\"))) continue;
      fileIndex.push(jsonl([f]));
      if (!attachments) continue;
      progress(`첨부 ${++count}/${start.attachments.count} · ${Math.round(bytes / 1048576)}MB 받는 중…`);
      const res = await fetch(`/api/export/${start.id}/file?${new URLSearchParams({ key: f.key })}`, { signal, cache: "no-store" });
      if (res.status === 404) { missing.push(f.key); continue; }
      if (!res.ok) throw new Error(await res.text());
      // The export streams chunks; read exactly one file before requesting the next.
      const blob = await res.blob(); signal.throwIfAborted(); bytes += blob.size;
      zip.file(`attachments/${f.key}`, blob);
    }
    zip.file("files.jsonl", fileIndex.join(""));
    zip.file("missing-files.json", JSON.stringify(missing));
    progress("백업 파일 만드는 중…");
    const blob = await zipBlob(zip, signal);
    signal.throwIfAborted();
    saveBlob(blob, `youhaness-backup-${new Date(start.at).toISOString().slice(0, 10)}.zip`);
    progress(missing.length ? `완료 · 사본이 사라진 파일 ${missing.length}개는 목록에 남겼습니다.` : "백업을 내보냈습니다.");
  } finally { await fetch(`/api/export/${start.id}/finish`, { method: "POST", keepalive: true }).catch(() => {}); }
}
