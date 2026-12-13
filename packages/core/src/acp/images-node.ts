import { readFileSync, statSync } from "node:fs";
import { mimeOf } from "../mime.ts";
import type { AcpContentBlock, AcpPromptParams } from "./protocol.ts";

/** Maximum number of attached images forwarded as inline ACP image blocks per prompt. */
export const AGY_IMAGE_MAX_COUNT = 8;
/** Maximum byte size per image file read from disk (5 MiB). Larger files remain as path text only. */
export const AGY_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const EXTRA_IMAGE_MIME: Record<string, string> = {
  ".bmp": "image/bmp",
  ".avif": "image/avif",
};

const SUPPORTED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/avif",
  "image/heic",
  "image/heif",
  "image/tiff",
]);

function sniffImageMime(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (buf.length >= 6 && (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a")) {
    return "image/gif";
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return null;
}

function imageMimeOf(filePath: string, buf: Buffer): string | null {
  const ext = /\.[^./\\]+$/.exec(filePath.toLowerCase())?.[0] ?? "";
  const byExt = EXTRA_IMAGE_MIME[ext] ?? mimeOf(filePath, "");
  if (SUPPORTED_IMAGE_MIMES.has(byExt)) return byExt;
  return sniffImageMime(buf);
}

/**
 * Turns PC-local image paths carried in `_meta.youhaness.images` into standard ACP image content
 * blocks (`{ type: "image", mimeType, data }`) and strips `_meta.youhaness` before sending `session/prompt`
 * to `agy acp`. Images that are missing, unreadable, unsupported, over `AGY_IMAGE_MAX_BYTES`,
 * or past `AGY_IMAGE_MAX_COUNT` are skipped silently so the `<attachments>` text still reaches agy.
 */
export function expandAcpPromptImages<T>(rawParams: T): T {
  if (!rawParams || typeof rawParams !== "object") return rawParams;
  const params = rawParams as unknown as AcpPromptParams & { _meta?: Record<string, any> };
  const youhaness = params._meta?.youhaness;
  if (!youhaness || typeof youhaness !== "object") return rawParams;

  const rawImages: unknown[] = Array.isArray(youhaness.images) ? youhaness.images : [];
  const prompt: AcpContentBlock[] = Array.isArray(params.prompt) ? [...params.prompt] : [];
  let added = 0;

  for (const entry of rawImages) {
    if (added >= AGY_IMAGE_MAX_COUNT) break;
    if (typeof entry !== "string" || !entry) continue;
    try {
      const st = statSync(entry);
      if (!st.isFile() || st.size <= 0 || st.size > AGY_IMAGE_MAX_BYTES) continue;
      const buf = readFileSync(entry);
      if (buf.length <= 0 || buf.length > AGY_IMAGE_MAX_BYTES) continue;
      const mimeType = imageMimeOf(entry, buf);
      if (!mimeType) continue;
      prompt.push({ type: "image", mimeType, data: buf.toString("base64") });
      added++;
    } catch {
      // Missing/unreadable file stays referenced by its path in `<attachments>`.
    }
  }

  const restMeta = { ...params._meta };
  delete restMeta.youhaness;
  const next: Record<string, unknown> = { ...params, prompt };
  if (Object.keys(restMeta).length) next._meta = restMeta;
  else delete next._meta;
  return next as T;
}
