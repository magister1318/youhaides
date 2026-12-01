import { t as translate } from "./i18n.ts";
import { OfflineError, UploadGoneError, type Orchestrator } from "./orchestrator.ts";
import type { UploadThumbnail } from "./types.ts";

/**
 * Large attachments, sent in pieces ahead of their message:
 * `POST /api/uploads` {threadId | projectId, name, mime, size, thumb?} → {id, chunk}, then
 * `PUT /api/uploads/<id>?offset=N` with the bytes of each piece → {received, done}.
 * Null for any other path.
 */
export async function uploadRoute(orch: Orchestrator, req: Request): Promise<Response | null> {
  const url = new URL(req.url);
  const part = /^\/api\/uploads\/([\w-]+)$/.exec(url.pathname);
  if (url.pathname !== "/api/uploads" && !part) return null;
  try {
    if (!part && req.method === "POST") {
      const b = (await req.json()) as { threadId?: string; projectId?: string; name?: string; mime?: string; size?: number; thumb?: UploadThumbnail };
      const to = b.threadId ? { threadId: b.threadId } : { projectId: String(b.projectId ?? "") };
      return Response.json(await orch.beginUpload(to, String(b.name ?? "file"), String(b.mime ?? ""), Number(b.size), b.thumb));
    }
    if (part && req.method === "PUT") {
      if (Number(req.headers.get("content-length")) > 4 * 1024 * 1024) throw new Error(translate("uploads-http.upload_chunks_can_be_up_to_4"));
      const offset = Number(url.searchParams.get("offset"));
      const bytes = await uploadBytes(req);
      return Response.json(await orch.uploadPart(part[1]!, offset, bytes));
    }
    return new Response("method not allowed", { status: 405 });
  } catch (err) {
    const status = err instanceof UploadGoneError ? 410 : err instanceof OfflineError ? 503 : 400;
    return new Response(err instanceof Error ? err.message : String(err), { status });
  }
}

/** Bound a chunk even when the client omits Content-Length. */
async function uploadBytes(req: Request): Promise<Uint8Array> {
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4 * 1024 * 1024) {
        await reader.cancel();
        throw new Error(translate("uploads-http.upload_chunks_can_be_up_to_4"));
      }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}
