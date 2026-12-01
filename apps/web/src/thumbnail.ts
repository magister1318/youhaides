import { t as translate } from "./i18n/index.ts";
import type { UploadThumbnail } from "../../../packages/core/src/types.ts";
import { drawThumbnail } from "./thumbnailCanvas.ts";

/** A thumbnail is optional: failed/slow decoding, canvas, workers or encoding never reject an attachment. */
export async function makeThumbnail(file: File): Promise<UploadThumbnail | undefined> {
  if (!file.type.startsWith("image/")) return;
  let worker: Worker | undefined;
  let bitmap: ImageBitmap | undefined;
  let image: HTMLImageElement | undefined;
  let url: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const fallback = async () => {
    if (expired) return;
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(file);
        if (expired) { bitmap.close(); return; }
        return await drawThumbnail(bitmap, bitmap.width, bitmap.height);
      } catch { /* Some browsers decode more formats through an image element. */ }
    }
    if (expired) return;
    image = new Image();
    url = URL.createObjectURL(file);
    image.src = url;
    await image.decode();
    if (!expired) return drawThumbnail(image, image.naturalWidth, image.naturalHeight);
  };
  const generate = async () => {
    let blob: Blob | undefined;
    if (typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap === "function") {
      try {
        blob = await new Promise<Blob | undefined>((resolve, reject) => {
          worker = new Worker(new URL("./thumbnail.worker.ts", import.meta.url), { type: "module" });
          worker.onmessage = (event: MessageEvent<Blob | undefined>) => resolve(event.data);
          worker.onerror = () => reject(new Error(translate("thumbnail.worker_failed")));
          worker.onmessageerror = () => reject(new Error(translate("thumbnail.response_failed")));
          worker.postMessage(file);
        });
      } catch { /* A CSP or browser may disallow workers. */ }
    }
    blob ??= await fallback();
    if (!blob || expired) return;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return { mime: blob.type as UploadThumbnail["mime"], data: btoa(binary) };
  };
  try {
    return await Promise.race([
      generate().catch(() => undefined),
      new Promise<undefined>((resolve) => { timer = setTimeout(() => { expired = true; resolve(undefined); }, 5000); }),
    ]);
  } finally {
    expired = true;
    clearTimeout(timer);
    worker?.terminate();
    bitmap?.close();
    if (image) image.src = "";
    if (url) URL.revokeObjectURL(url);
  }
}
